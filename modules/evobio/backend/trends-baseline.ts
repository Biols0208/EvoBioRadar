// Syncs 10-year OpenAlex yearly curves and exact rolling-window baselines for research topics.
// Uses guardedFetch exclusively (never bare fetch) and respects shutdownSignal.
import { REPO_ROOT } from "@aihot/backend/config";
import { sql } from "@aihot/backend/db";
import { guardedFetch } from "@aihot/backend/lib/http-fetch";
import { shutdownSignal } from "@aihot/backend/lib/shutdown";
import type { TrendRollingCounts } from "../shared/types.ts";
import { computeMultiHorizonMetrics, loadResearchTopicsConfig } from "./trends-math.ts";

export const MACRO_FIELD_BASELINE_SLUG = "__macro_evobio_field__";
export const MACRO_FIELD_OPENALEX_QUERY = '"evolutionary biology" OR "comparative genomics" OR "phylogenetics" OR "population genetics"';

const DAY_MS = 24 * 60 * 60 * 1000;

function scholarlyHeaders(): Record<string, string> {
  const mailto = process.env.SCHOLARLY_MAILTO?.trim();
  return {
    accept: "application/json",
    "user-agent": mailto
      ? `EvoBioRadar/5.0 (mailto:${mailto})`
      : "EvoBioRadar/5.0 (https://github.com/KKKKhazix/AIHOT)",
  };
}

function isoDateDaysAgo(now: Date, daysAgo: number): string {
  return new Date(now.getTime() - daysAgo * DAY_MS).toISOString().slice(0, 10);
}

async function fetchOpenAlexRangeCount(
  query: string,
  fromDate: string,
  toDate: string,
  headers: Record<string, string>,
  mailto: string | undefined,
): Promise<number> {
  const qs = new URLSearchParams({
    search: query,
    filter: `from_publication_date:${fromDate},to_publication_date:${toDate}`,
    per_page: "1",
    select: "id",
  });
  if (mailto) qs.set("mailto", mailto);
  const res = await guardedFetch(`https://api.openalex.org/works?${qs.toString()}`, {
    headers,
    timeoutMs: 15_000,
    maxBytes: 512 * 1024,
  });
  if (res.status < 200 || res.status >= 300) {
    throw new Error(`OpenAlex range query HTTP ${res.status}`);
  }
  const parsed = JSON.parse(res.text()) as { meta?: { count?: unknown } };
  const count = Number(parsed.meta?.count ?? 0);
  return Number.isFinite(count) && count >= 0 ? Math.round(count) : 0;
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

/** Sync 10-year OpenAlex yearly curves + exact rolling windows for curated topics and the macro field baseline. */
export async function syncOpenAlexTopicBaselines(limit = 35, years = 10): Promise<{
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

  const allTargets = [
    { slug: MACRO_FIELD_BASELINE_SLUG, openalexQuery: MACRO_FIELD_OPENALEX_QUERY },
    ...cfg.topics.filter((t) => Boolean(t.openalexQuery?.trim())).map((t) => ({ slug: t.slug, openalexQuery: t.openalexQuery!.trim() })),
  ];

  // Prioritize unsynced entries, then oldest synced entries.
  const targets = allTargets
    .sort((a, b) => (syncedMap.get(a.slug) ?? 0) - (syncedMap.get(b.slug) ?? 0))
    .slice(0, Math.max(1, Math.min(limit, 50)));

  const ranges = {
    w0: [isoDateDaysAgo(now, 30), isoDateDaysAgo(now, 0)] as const,
    w1: [isoDateDaysAgo(now, 120), isoDateDaysAgo(now, 31)] as const,
    w2: [isoDateDaysAgo(now, 180), isoDateDaysAgo(now, 121)] as const,
    w3: [isoDateDaysAgo(now, 365), isoDateDaysAgo(now, 181)] as const,
    w4: [isoDateDaysAgo(now, 730), isoDateDaysAgo(now, 366)] as const,
    w5: [isoDateDaysAgo(now, 1460), isoDateDaysAgo(now, 731)] as const,
  };

  let synced = 0;
  let errors = 0;

  for (const topic of targets) {
    shutdownSignal.signal.throwIfAborted();
    const query = topic.openalexQuery;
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

      let rolling: TrendRollingCounts | null = null;
      try {
        const [w0, w1, w2, w3, w4, w5] = await Promise.all([
          fetchOpenAlexRangeCount(query, ranges.w0[0], ranges.w0[1], headers, mailto),
          fetchOpenAlexRangeCount(query, ranges.w1[0], ranges.w1[1], headers, mailto),
          fetchOpenAlexRangeCount(query, ranges.w2[0], ranges.w2[1], headers, mailto),
          fetchOpenAlexRangeCount(query, ranges.w3[0], ranges.w3[1], headers, mailto),
          fetchOpenAlexRangeCount(query, ranges.w4[0], ranges.w4[1], headers, mailto),
          fetchOpenAlexRangeCount(query, ranges.w5[0], ranges.w5[1], headers, mailto),
        ]);
        const m6 = w0 + w1 + w2;
        const y1 = m6 + w3;
        const y2 = y1 + w4;
        const prev2y = w5;
        rolling = {
          d30: w0,
          prev90: w1,
          m6,
          prev6m: w3,
          y1,
          prev1y: w4,
          y2,
          prev2y,
          asOf: now.toISOString(),
        };
      } catch {
        rolling = null;
      }

      const { horizons } = computeMultiHorizonMetrics({
        localDates: [],
        baselineYearlyCounts: yearlyCounts,
        baselineRollingCounts: rolling,
        now,
      });
      const periodMetrics = rolling ? { rolling, horizons } : horizons;

      await sql`
        INSERT INTO evobio_topic_baselines (
          topic_slug, openalex_query, years_covered, yearly_counts, monthly_counts, period_metrics, total_10y, synced_at, updated_at
        )
        VALUES (
          ${topic.slug}, ${query}, ${endYear - startYear + 1},
          ${sql.json(yearlyCounts as never)},
          ${sql.json({} as never)},
          ${sql.json(periodMetrics as never)},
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
