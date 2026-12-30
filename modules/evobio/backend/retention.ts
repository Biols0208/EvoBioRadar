// Daily housekeeping hook for EvoBioRadar tables (called via AIHOT operations/retention.ts).
import { sql } from "@aihot/backend/db";

export const EVOBIO_RETENTION_POLICY = {
  preferenceHistoryKeep: 50,
  enrichmentCompactDays: 90,
  orphanSoftwareDays: 180,
} as const;

const DAY_MS = 86_400_000;

export async function pruneEvobioRetention(now = new Date()): Promise<Record<string, number>> {
  const cutoff90d = new Date(now.getTime() - EVOBIO_RETENTION_POLICY.enrichmentCompactDays * DAY_MS);
  const cutoff180d = new Date(now.getTime() - EVOBIO_RETENTION_POLICY.orphanSoftwareDays * DAY_MS);

  const prunedHistory = await sql`
    DELETE FROM evobio_preference_history
    WHERE id NOT IN (
      SELECT id FROM evobio_preference_history
      ORDER BY id DESC
      LIMIT ${EVOBIO_RETENTION_POLICY.preferenceHistoryKeep}
    )`;

  // Compact heavy excerpts / old error strings while keeping the article_id row so enrichPendingPapers
  // never loops back to re-fetch already settled or exhausted articles.
  const compactedEnrichment = await sql`
    UPDATE evobio_paper_enrichment SET
      oa_fulltext_excerpt = NULL,
      last_error = NULL
    WHERE updated_at < ${cutoff90d}
      AND (
        (enrichment_status IN ('error', 'not_found') AND attempts >= 3)
        OR enrichment_status IN ('enriched', 'done')
      )
      AND (oa_fulltext_excerpt IS NOT NULL OR last_error IS NOT NULL)`;

  const prunedZeroCooccurrence = await sql`
    DELETE FROM evobio_topic_cooccurrence
    WHERE weight_30d <= 0 AND weight_90d <= 0`;

  let prunedUnusedSoftware: { count: number };
  try {
    prunedUnusedSoftware = await sql`
      DELETE FROM evobio_software_packages
      WHERE watched = false
        AND mention_count = 0
        AND latest_release_at IS NULL
        AND coalesce(discovery_source, '') <> 'github_curated'
        AND coalesce(github_stars, 0) < 80
        AND updated_at < ${cutoff180d}`;
  } catch (err) {
    const code = err && typeof err === "object" ? (err as { code?: unknown }).code : undefined;
    if (code !== "42703") throw err;
    prunedUnusedSoftware = await sql`
      DELETE FROM evobio_software_packages
      WHERE watched = false
        AND mention_count = 0
        AND latest_release_at IS NULL
        AND updated_at < ${cutoff180d}`;
  }

  let prunedHotItems: { count: number };
  try {
    prunedHotItems = await sql`
      DELETE FROM evobio_hot_items
      WHERE published_at < ${new Date(now.getTime() - 30 * DAY_MS)}
        AND feedback_label IS NULL
        AND (feedback_note IS NULL OR btrim(feedback_note) = '')`;
  } catch (err) {
    const code = err && typeof err === "object" ? (err as { code?: unknown }).code : undefined;
    if (code !== "42703") throw err;
    prunedHotItems = await sql`
      DELETE FROM evobio_hot_items
      WHERE published_at < ${new Date(now.getTime() - 30 * DAY_MS)}`;
  }

  return {
    evobioPrunedPreferenceHistory: prunedHistory.count,
    evobioCompactedEnrichmentRows: compactedEnrichment.count,
    evobioPrunedZeroCooccurrence: prunedZeroCooccurrence.count,
    evobioPrunedUnusedSoftwareStubs: prunedUnusedSoftware.count,
    evobioPrunedHotItems: prunedHotItems.count,
  };
}
