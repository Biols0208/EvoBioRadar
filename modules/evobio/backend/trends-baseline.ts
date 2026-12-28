// Syncs 10-year OpenAlex historical publication baselines for curated research topics.
// Uses guardedFetch exclusively (never bare fetch) and respects shutdownSignal.
import { REPO_ROOT } from "@aihot/backend/config";
import { sql } from "@aihot/backend/db";
import { guardedFetch } from "@aihot/backend/lib/http-fetch";
import { shutdownSignal } from "@aihot/backend/lib/shutdown";
import { computeMultiHorizonMetrics, loadResearchTopicsConfig } from "./trends-math.ts";

function scholarlyHeaders(): Record<string, string> {
  const mailto = process.env.SCHOLARLY_MAILTO?.trim();
  return {
    accept: "application/json",
    "user-agent": mailto
      ? `EvoBioRadar/5.0 (mailto:${mailto})`
      : "EvoBioRadar/5.0 (https://github.com/KKKKhazix/AIHOT)",
  };
}

function distributeYearlyToMonthly(yearly: Record<string, number>, now: Date): Record<string, number> {
  const monthly: Record<string, number> = {};
  const curYear = now.getUTCFullYear();
  const curMonth = now.getUTCMonth();
  for (const [yearStr, total] of Object.entries(yearly)) {
    const y = Number(yearStr);
    if (!Number.isInteger(y)) continue;
    const monthsInYear = y === curYear ? Math.max(1, curMonth + 1) : 12;
    const avg = Math.round(total / monthsInYear);
    for (let m = 0; m < monthsInYear; m++) {
      monthly[`${y}-${String(m + 1).padStart(2, "0")}`] = avg;
    }
  }
  return monthly;
}

/** Parse OpenAlex group_by=publication_year response into { "2017": 120, ... }. */
export function parseOpenAlexYearlyGroupBy(payload: unknown): Record<string, number> {
  const out: Record<string, number> = {};
  if (!payload || typeof payload !== "object") return out;
  const groups = (payload as { group_by?: unknown }).group_by;
  if (!Array.isArray(groups)) return out;
  for (const g of groups) {
    if (!g || typeof g !== "object") continue;
    const key = String((g as { key?: unknown }).key ?? "").trim();
    const count = Number((g as { count?: unknown }).count ?? 0);
    if (/^\d{4}$/.test(key) && Number.isFinite(count) && count >= 0) {
      out[key] = Math.round(count);
    }
  }
  return out;
}

/** Sync 10-year OpenAlex baselines for research topics in config/research_topics.json. */
export async function syncOpenAlexTopicBaselines(limit = 25, years = 10): Promise<{
  synced: number;
  errors: number;
}> {
  const cfg = loadResearchTopicsConfig(REPO_ROOT);
  const now = new Date();
  const endYear = now.getUTCFullYear();
  const startYear = endYear - Math.max(4, Math.min(years, 15)) + 1;
  const mailto = process.env.SCHOLARLY_MAILTO?.trim();
  const headers = scholarlyHeaders();

  const existing = await sql<{ topic_slug: string; synced_at: Date }[]>`
    SELECT topic_slug, synced_at FROM evobio_topic_baselines`;
  const syncedMap = new Map(existing.map((r) => [r.topic_slug, r.synced_at.getTime()]));

  // Prioritize unsynced topics, then oldest synced topics.
  const targets = [...cfg.topics]
    .filter((t) => Boolean(t.openalexQuery?.trim()))
    .sort((a, b) => (syncedMap.get(a.slug) ?? 0) - (syncedMap.get(b.slug) ?? 0))
    .slice(0, Math.max(1, Math.min(limit, 40)));

  let synced = 0;
  let errors = 0;

  for (const topic of targets) {
    shutdownSignal.signal.throwIfAborted();
    const query = topic.openalexQuery!.trim();
    try {
      const qs = new URLSearchParams({
        search: query,
        filter: `publication_year:${startYear}-${endYear}`,
        group_by: "publication_year",
      });
      if (mailto) qs.set("mailto", mailto);
      const url = `https://api.openalex.org/works?${qs.toString()}`;
      const res = await guardedFetch(url, {
        headers,
        timeoutMs: 20_000,
        maxBytes: 2 * 1024 * 1024,
      });
      if (res.status < 200 || res.status >= 300) {
        errors++;
        continue;
      }
      const yearlyCounts = parseOpenAlexYearlyGroupBy(JSON.parse(res.text()));
      const total10y = Object.values(yearlyCounts).reduce((a, b) => a + b, 0);

      // Best-effort monthly counts via OpenAlex; fall back cleanly to yearly interpolation.
      let monthlyCounts: Record<string, number> = {};
      try {
        const mStart = endYear - 3;
        const mQs = new URLSearchParams({
          search: query,
          filter: `publication_year:${mStart}-${endYear}`,
          group_by: "publication_year_month",
        });
        if (mailto) mQs.set("mailto", mailto);
        const mRes = await guardedFetch(`https://api.openalex.org/works?${mQs.toString()}`, {
          headers,
          timeoutMs: 15_000,
          maxBytes: 2 * 1024 * 1024,
        });
        if (mRes.status >= 200 && mRes.status < 300) {
          const parsed = JSON.parse(mRes.text()) as { group_by?: Array<{ key?: unknown; count?: unknown }> };
          for (const g of parsed.group_by ?? []) {
            const key = String(g.key ?? "").trim();
            const count = Number(g.count ?? 0);
            if (/^\d{4}-\d{2}$/.test(key) && Number.isFinite(count) && count >= 0) {
              monthlyCounts[key] = Math.round(count);
            }
          }
        }
      } catch {
        // Fallback below if OpenAlex rejects group_by=publication_year_month.
      }
      if (Object.keys(monthlyCounts).length === 0) {
        monthlyCounts = distributeYearlyToMonthly(yearlyCounts, now);
      }

      const { horizons } = computeMultiHorizonMetrics({
        localDates: [],
        baselineMonthlyCounts: monthlyCounts,
        baselineYearlyCounts: yearlyCounts,
        now,
      });

      await sql`
        INSERT INTO evobio_topic_baselines (
          topic_slug, openalex_query, years_covered, yearly_counts, monthly_counts, period_metrics, total_10y, synced_at, updated_at
        )
        VALUES (
          ${topic.slug}, ${query}, ${endYear - startYear + 1},
          ${sql.json(yearlyCounts as never)},
          ${sql.json(monthlyCounts as never)},
          ${sql.json(horizons as never)},
          ${total10y}, now(), now()
        )
        ON CONFLICT (topic_slug) DO UPDATE SET
          openalex_query = EXCLUDED.openalex_query,
          years_covered = EXCLUDED.years_covered,
          yearly_counts = EXCLUDED.yearly_counts,
          monthly_counts = EXCLUDED.monthly_counts,
          period_metrics = EXCLUDED.period_metrics,
          total_10y = EXCLUDED.total_10y,
          synced_at = now(),
          updated_at = now()`;
      synced++;
    } catch {
      errors++;
    }
  }

  return { synced, errors };
}
