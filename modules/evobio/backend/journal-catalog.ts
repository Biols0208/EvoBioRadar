// Database query for the EvoBioRadar tracked journals & preprints directory.
import { sql } from "@aihot/backend/db";
import type { CustomJournalMode, TrackedJournalCatalogResponse } from "../shared/types.ts";
import { buildTrackedJournalCatalog } from "./journal-catalog-math.ts";

export async function queryTrackedJournalCatalog(): Promise<TrackedJournalCatalogResponse> {
  const [sourceRows, customRows, journalStatRows, sourceStatRows] = await Promise.all([
    sql<{
      id: string;
      name: string;
      kind: string;
      tier: string;
      enabled: boolean;
      health: string;
      interval_minutes: number;
      config: Record<string, unknown> | null;
    }[]>`
      SELECT id, name, kind, tier, enabled, health, interval_minutes, config
      FROM sources
      WHERE id LIKE 'rss-%' OR id LIKE 'epmc-%' OR id LIKE 'custom-journal-%'
         OR id IN (SELECT source_id FROM evobio_custom_journals)
      ORDER BY id ASC`,
    sql<{
      id: string;
      source_id: string;
      name: string;
      issn: string | null;
      mode: CustomJournalMode;
    }[]>`
      SELECT id, source_id, name, issn, mode
      FROM evobio_custom_journals
      ORDER BY created_at DESC`,
    sql<{ journal: string; count_30d: number; count_total: number }[]>`
      SELECT
        m.journal,
        count(*) FILTER (WHERE coalesce(m.online_date::timestamptz, m.preprint_date::timestamptz, a.published_at, a.discovered_at) >= now() - interval '30 days')::int AS count_30d,
        count(*)::int AS count_total
      FROM evobio_paper_metadata m
      JOIN articles a ON a.id = m.article_id
      WHERE m.journal IS NOT NULL AND btrim(m.journal) <> ''
      GROUP BY m.journal`,
    sql<{ source_id: string; count_30d: number; count_total: number }[]>`
      SELECT
        source_id,
        count(*) FILTER (WHERE coalesce(published_at, discovered_at) >= now() - interval '30 days')::int AS count_30d,
        count(*)::int AS count_total
      FROM articles
      WHERE source_id LIKE 'rss-%' OR source_id LIKE 'epmc-%' OR source_id LIKE 'custom-journal-%'
         OR source_id IN (SELECT source_id FROM evobio_custom_journals)
      GROUP BY source_id`,
  ]);

  const journalStats: Record<string, { count30d: number; countTotal: number }> = {};
  for (const r of journalStatRows) {
    journalStats[r.journal] = { count30d: r.count_30d, countTotal: r.count_total };
  }
  const sourceStats: Record<string, { count30d: number; countTotal: number }> = {};
  for (const r of sourceStatRows) {
    sourceStats[r.source_id] = { count30d: r.count_30d, countTotal: r.count_total };
  }

  return buildTrackedJournalCatalog({
    sources: sourceRows.map((s) => ({
      id: s.id,
      name: s.name,
      kind: s.kind,
      tier: s.tier,
      enabled: s.enabled,
      health: s.health,
      intervalMinutes: s.interval_minutes,
      config: s.config,
    })),
    customJournals: customRows.map((c) => ({
      id: c.id,
      sourceId: c.source_id,
      name: c.name,
      issn: c.issn,
      mode: c.mode === "epmc_issn" || c.mode === "crossref_issn" || c.mode === "openalex_issn" ? c.mode : "rss",
    })),
    journalStats,
    sourceStats,
  });
}
