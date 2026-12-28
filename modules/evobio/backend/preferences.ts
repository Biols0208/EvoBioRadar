// Gradual preference adaptation from browser-starred items & custom keywords with rollback history.
import { REPO_ROOT } from "@aihot/backend/config";
import { sql } from "@aihot/backend/db";
import { detectTaxonGroup, loadPersonalProfile, scorePersonalRelevance } from "./extractors.ts";
import { applyWeightOverrides } from "./calibration-math.ts";
import { loadActiveCalibrationOverrides } from "./calibration.ts";
import { analyzeStarredPreferences } from "./preferences-math.ts";
import type {
  CalibrationOverrides,
  PreferenceHistoryEntry,
  PreferencesStateResponse,
  StarPreferenceAnalysisResponse,
} from "../shared/types.ts";

async function rescoreRecentRelevance(activeOverrides: CalibrationOverrides): Promise<number> {
  const baseProfile = loadPersonalProfile(REPO_ROOT);
  const activeProfile = applyWeightOverrides(baseProfile, activeOverrides);
  const rows = await sql<{
    article_id: string;
    source_id: string;
    title: string;
    pub_title: string | null;
    pub_summary: string | null;
    body_text: string | null;
    excerpt: string | null;
    pub_category: string | null;
    pub_tags: string[] | null;
    pub_score: number | null;
    has_data: boolean;
  }[]>`
    SELECT
      r.article_id, a.source_id, a.title, p.title AS pub_title, p.summary AS pub_summary,
      a.body_text, a.excerpt, p.category AS pub_category, p.tags AS pub_tags, p.score AS pub_score,
      EXISTS (SELECT 1 FROM evobio_data_resources d WHERE d.article_id = r.article_id) AS has_data
    FROM evobio_research_relevance r
    JOIN articles a ON a.id = r.article_id
    LEFT JOIN publications p ON p.article_id = r.article_id
    ORDER BY r.updated_at DESC
    LIMIT 120`;

  for (const row of rows) {
    const rel = scorePersonalRelevance(
      {
        title: row.pub_title ?? row.title,
        text: `${row.title}\n${row.pub_summary ?? ""}\n${(row.body_text ?? row.excerpt ?? "").slice(0, 4000)}`,
        category: row.pub_category,
        tags: row.pub_tags ?? [],
        scientificScore: row.pub_score,
        hasDataAccession: row.has_data || row.source_id === "external-ncbi-datasets",
      },
      activeProfile,
    );
    await sql`
      UPDATE evobio_research_relevance SET
        relevance_score = ${rel.relevanceScore},
        scientific_score = ${rel.scientificScore},
        strategy = ${rel.strategy},
        matched_topics = ${rel.matchedTopics},
        cross_domain_bridge = ${rel.crossDomainBridge},
        connection_note = ${rel.connectionNote},
        updated_at = now()
      WHERE article_id = ${row.article_id}`;
  }
  return rows.length;
}

export async function getPreferencesState(): Promise<PreferencesStateResponse> {
  const [overrides, historyRows] = await Promise.all([
    loadActiveCalibrationOverrides(),
    sql<{
      id: number;
      source: string;
      starred_count: number;
      applied_deltas: Record<string, number> | null;
      custom_keywords: string[] | null;
      custom_taxa: string[] | null;
      note: string | null;
      created_at: Date;
    }[]>`
      SELECT id, source, starred_count, applied_deltas, custom_keywords, custom_taxa, note, created_at
      FROM evobio_preference_history
      ORDER BY id DESC
      LIMIT 10`,
  ]);

  const history: PreferenceHistoryEntry[] = historyRows.map((h) => ({
    id: Number(h.id),
    source: h.source,
    starredCount: h.starred_count,
    appliedDeltas: h.applied_deltas ?? {},
    customKeywords: h.custom_keywords ?? [],
    customTaxa: h.custom_taxa ?? [],
    note: h.note,
    createdAt: h.created_at.toISOString(),
  }));

  return { overrides, history };
}

export async function analyzeStarredItems(articleIds: readonly string[]): Promise<StarPreferenceAnalysisResponse> {
  const cleanedIds = [...new Set(articleIds.map((id) => id.trim()).filter((id) => /^[A-Za-z0-9_-]{1,80}$/.test(id)))].slice(0, 300);

  // Merge positive reading feedback so even small star lists yield useful signals.
  const fbRows = await sql<{ article_id: string }[]>`
    SELECT article_id FROM evobio_reading_feedback
    WHERE label IN ('must_read', 'useful')
    ORDER BY updated_at DESC
    LIMIT 100`;
  const mergedIds = [...new Set([...cleanedIds, ...fbRows.map((r) => r.article_id)])].slice(0, 300);

  const [overrides, baseProfile, labRows] = await Promise.all([
    loadActiveCalibrationOverrides(),
    Promise.resolve(loadPersonalProfile(REPO_ROOT)),
    sql<{ pi_name: string; institution: string }[]>`SELECT pi_name, institution FROM evobio_focal_labs`,
  ]);

  if (mergedIds.length === 0) {
    return analyzeStarredPreferences([], baseProfile, overrides, [], cleanedIds.length);
  }

  const docRows = await sql<{
    article_id: string;
    title: string;
    summary: string | null;
    matched_topics: string[] | null;
    author: string | null;
    institution_name: string | null;
  }[]>`
    SELECT
      a.id AS article_id,
      coalesce(p.title, a.title) AS title,
      coalesce(p.summary, a.excerpt, left(a.body_text, 600)) AS summary,
      r.matched_topics,
      a.author,
      e.institution_name
    FROM articles a
    LEFT JOIN publications p ON p.article_id = a.id
    LEFT JOIN evobio_research_relevance r ON r.article_id = a.id
    LEFT JOIN evobio_paper_enrichment e ON e.article_id = a.id
    WHERE a.id = ANY(${mergedIds}::text[])`;

  const existingLabNames = labRows.flatMap((l) => [l.pi_name, l.institution]);
  return analyzeStarredPreferences(
    docRows.map((d) => ({
      articleId: d.article_id,
      title: d.title,
      text: d.summary ?? "",
      matchedTopics: d.matched_topics ?? [],
      taxonGroup: detectTaxonGroup(`${d.title}\n${d.summary ?? ""}`),
      author: d.author,
      institutionName: d.institution_name,
    })),
    baseProfile,
    overrides,
    existingLabNames,
    cleanedIds.length,
  );
}

export async function applyPreferenceUpdate(input: {
  topicWeightDeltas?: Record<string, number>;
  customKeywords?: string[];
  customTaxa?: string[];
  source: string;
  starredCount?: number;
  note?: string | null;
}): Promise<{ overrides: CalibrationOverrides; rescored: number }> {
  const prev = await loadActiveCalibrationOverrides();
  const nextDeltas: Record<string, number> = { ...(input.topicWeightDeltas ?? prev.topicWeightDeltas) };
  for (const [k, v] of Object.entries(nextDeltas)) {
    const n = Number(v);
    if (!Number.isFinite(n) || n === 0) delete nextDeltas[k];
    else nextDeltas[k] = Math.max(-12, Math.min(15, Math.round(n)));
  }
  const nextKeywords = input.customKeywords !== undefined
    ? [...new Set(input.customKeywords.map((k) => k.trim()).filter(Boolean))].slice(0, 40)
    : (prev.customKeywords ?? []);
  const nextTaxa = input.customTaxa !== undefined
    ? [...new Set(input.customTaxa.map((t) => t.trim()).filter(Boolean))].slice(0, 30)
    : (prev.customTaxa ?? []);

  await sql`
    INSERT INTO evobio_preference_history (
      source, starred_count, applied_deltas, custom_keywords, custom_taxa,
      previous_deltas, previous_keywords, previous_taxa, note, created_at
    )
    VALUES (
      ${input.source}, ${input.starredCount ?? 0},
      ${sql.json(nextDeltas as never)}, ${nextKeywords}, ${nextTaxa},
      ${sql.json(prev.topicWeightDeltas as never)}, ${prev.customKeywords ?? []}, ${prev.customTaxa ?? []},
      ${input.note?.trim() || null}, now()
    )`;

  await sql`
    INSERT INTO evobio_calibration_overrides (
      id, topic_weight_deltas, focal_taxa_delta, custom_keywords, custom_taxa,
      recommended_t1, recommended_t1_5, recommended_t2, feedback_count, applied_at, updated_at
    )
    VALUES (
      'active', ${sql.json(nextDeltas as never)}, ${prev.focalTaxaDelta},
      ${nextKeywords}, ${nextTaxa},
      ${prev.recommendedT1}, ${prev.recommendedT1_5}, ${prev.recommendedT2},
      ${prev.feedbackCount}, now(), now()
    )
    ON CONFLICT (id) DO UPDATE SET
      topic_weight_deltas = EXCLUDED.topic_weight_deltas,
      custom_keywords = EXCLUDED.custom_keywords,
      custom_taxa = EXCLUDED.custom_taxa,
      applied_at = now(),
      updated_at = now()`;

  const updated = await loadActiveCalibrationOverrides();
  const rescored = await rescoreRecentRelevance(updated);
  return { overrides: updated, rescored };
}

export async function rollbackLastPreferenceUpdate(): Promise<{ ok: boolean; overrides: CalibrationOverrides; rescored: number }> {
  const [latest] = await sql<{
    id: number;
    previous_deltas: Record<string, number> | null;
    previous_keywords: string[] | null;
    previous_taxa: string[] | null;
  }[]>`
    SELECT id, previous_deltas, previous_keywords, previous_taxa
    FROM evobio_preference_history
    ORDER BY id DESC
    LIMIT 1`;
  if (!latest) {
    return { ok: false, overrides: await loadActiveCalibrationOverrides(), rescored: 0 };
  }

  await sql`
    UPDATE evobio_calibration_overrides SET
      topic_weight_deltas = ${sql.json((latest.previous_deltas ?? {}) as never)},
      custom_keywords = ${latest.previous_keywords ?? []},
      custom_taxa = ${latest.previous_taxa ?? []},
      updated_at = now()
    WHERE id = 'active'`;
  await sql`DELETE FROM evobio_preference_history WHERE id = ${latest.id}`;

  const updated = await loadActiveCalibrationOverrides();
  const rescored = await rescoreRecentRelevance(updated);
  return { ok: true, overrides: updated, rescored };
}
