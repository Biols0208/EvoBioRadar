// Reading feedback persistence, calibration reporting, override application, and SelectBench JSONL export.
import { REPO_ROOT } from "@aihot/backend/config";
import { sql } from "@aihot/backend/db";
import { dispatchLocalCacheInvalidation, notifyPublicCache } from "@aihot/backend/lib/cache-notify";
import { loadPersonalProfile, scorePersonalRelevance } from "./extractors.ts";
import {
  applyWeightOverrides,
  computeCalibrationReport,
  formatSelectBenchGoldJsonl,
  labelToGoldDecision,
} from "./calibration-math.ts";
import { syncExistingBookmarkNote, upsertBookmark } from "./bookmarks.ts";
import { normalizeBookmarkInput } from "./bookmarks-math.ts";
import { classifyBookmarkContentKind, classifyHotContentKind } from "./content-kind.ts";
import type {
  ArchivedFeedbackResponse,
  CalibrationOverrides,
  CalibrationReportResponse,
  FeedbackLabel,
  GoldDecision,
  PositiveFeedbackResponse,
  ReadingFeedbackItem,
} from "../shared/types.ts";

const EMPTY_OVERRIDES: CalibrationOverrides = {
  topicWeightDeltas: {},
  focalTaxaDelta: 0,
  customKeywords: [],
  customTaxa: [],
  recommendedT1: null,
  recommendedT1_5: null,
  recommendedT2: null,
  feedbackCount: 0,
  appliedAt: null,
  updatedAt: null,
};

export async function loadActiveCalibrationOverrides(): Promise<CalibrationOverrides> {
  const [row] = await sql<{
    topic_weight_deltas: Record<string, number> | null;
    focal_taxa_delta: number;
    custom_keywords: string[] | null;
    custom_taxa: string[] | null;
    recommended_t1: number | null;
    recommended_t1_5: number | null;
    recommended_t2: number | null;
    feedback_count: number;
    applied_at: Date | null;
    updated_at: Date;
  }[]>`
    SELECT topic_weight_deltas, focal_taxa_delta, custom_keywords, custom_taxa,
           recommended_t1, recommended_t1_5, recommended_t2,
           feedback_count, applied_at, updated_at
    FROM evobio_calibration_overrides WHERE id = 'active'`;
  if (!row) return { ...EMPTY_OVERRIDES };
  return {
    topicWeightDeltas: row.topic_weight_deltas ?? {},
    focalTaxaDelta: Number(row.focal_taxa_delta ?? 0) || 0,
    customKeywords: row.custom_keywords ?? [],
    customTaxa: row.custom_taxa ?? [],
    recommendedT1: row.recommended_t1,
    recommendedT1_5: row.recommended_t1_5,
    recommendedT2: row.recommended_t2,
    feedbackCount: row.feedback_count,
    appliedAt: row.applied_at?.toISOString() ?? null,
    updatedAt: row.updated_at.toISOString(),
  };
}

export async function upsertReadingFeedback(input: {
  articleId: string;
  label: FeedbackLabel;
  note?: string | null;
}): Promise<{
  articleId: string;
  label: FeedbackLabel;
  goldDecision: GoldDecision;
  note: string | null;
  updatedAt: string;
} | null> {
  const [art] = await sql<{
    article_id: string;
    source_id: string;
    title: string;
    summary: string | null;
    source_name: string;
    published_at: Date | null;
    category: string | null;
    scientific_score: number | null;
    relevance_score: number | null;
    matched_topics: string[] | null;
  }[]>`
    SELECT
      a.id AS article_id,
      a.source_id,
      coalesce(p.title, a.title) AS title,
      p.summary,
      coalesce(s.name, a.source_id) AS source_name,
      coalesce(p.timeline_at, a.published_at, a.discovered_at) AS published_at,
      p.category,
      coalesce(r.scientific_score, p.score) AS scientific_score,
      r.relevance_score,
      r.matched_topics
    FROM articles a
    LEFT JOIN publications p ON p.article_id = a.id
    LEFT JOIN sources s ON s.id = coalesce(p.source_id, a.source_id)
    LEFT JOIN evobio_research_relevance r ON r.article_id = a.id
    WHERE a.id = ${input.articleId}`;
  if (!art) return null;

  const goldDecision = labelToGoldDecision(input.label);
  const hasNote = input.note !== undefined;
  const note = hasNote ? (input.note && input.note.trim() ? input.note.trim().slice(0, 600) : null) : null;
  const matchedTopics = art.matched_topics ?? [];

  const [saved] = await sql<{ note: string | null; updated_at: Date }[]>`
    INSERT INTO evobio_reading_feedback (
      article_id, label, gold_decision, note, matched_topics,
      scientific_score, relevance_score, source_id, category, created_at, updated_at
    )
    VALUES (
      ${art.article_id}, ${input.label}, ${goldDecision}, ${note}, ${matchedTopics},
      ${art.scientific_score}, ${art.relevance_score}, ${art.source_id}, ${art.category}, now(), now()
    )
    ON CONFLICT (article_id) DO UPDATE SET
      label = EXCLUDED.label,
      gold_decision = EXCLUDED.gold_decision,
      note = CASE WHEN ${hasNote} THEN EXCLUDED.note ELSE evobio_reading_feedback.note END,
      matched_topics = EXCLUDED.matched_topics,
      scientific_score = COALESCE(EXCLUDED.scientific_score, evobio_reading_feedback.scientific_score),
      relevance_score = COALESCE(EXCLUDED.relevance_score, evobio_reading_feedback.relevance_score),
      updated_at = now()
    RETURNING note, updated_at`;

  const savedNote = saved?.note ?? null;
  dispatchLocalCacheInvalidation("lists");
  await notifyPublicCache("lists");

  // Auto-star papers marked must_read (必读) into local bookmarks DB + JSON snapshot,
  // or keep existing bookmark note in sync when feedback note is explicitly changed.
  if (input.label === "must_read") {
    const bm = normalizeBookmarkInput({
      id: art.article_id,
      title: art.title,
      summary: art.summary,
      sourceName: art.source_name,
      publishedAt: art.published_at ? art.published_at.toISOString() : null,
      score: art.scientific_score,
      aiSelected: false,
      tags: ["必读"],
      note: savedNote,
    });
    if (bm) {
      await upsertBookmark(bm).catch(() => {});
    }
    if (hasNote) {
      await syncExistingBookmarkNote(art.article_id, savedNote).catch(() => {});
    }
  } else if (hasNote) {
    await syncExistingBookmarkNote(art.article_id, savedNote).catch(() => {});
  }

  return {
    articleId: art.article_id,
    label: input.label,
    goldDecision,
    note: savedNote,
    updatedAt: saved?.updated_at.toISOString() ?? new Date().toISOString(),
  };
}

/**
 * Save or clear an article's quick annotation without inventing a feedback label
 * (preserves SelectBench calibration purity). Updates feedback + bookmark if present;
 * creates a lightweight bookmark with tag "批注" only if neither exists and note is non-empty.
 */
export async function saveArticleQuickNote(
  articleId: string,
  rawNote: string | null,
): Promise<{ ok: true; articleId: string; note: string | null; synced: "updated" | "bookmarked" | "noop" }> {
  const cleanId = articleId.trim();
  const note = rawNote && rawNote.trim() ? rawNote.trim().slice(0, 600) : null;

  const [fbUpdated, bmUpdated] = await Promise.all([
    sql<{ article_id: string }[]>`
      UPDATE evobio_reading_feedback
      SET note = ${note}, updated_at = now()
      WHERE article_id = ${cleanId}
      RETURNING article_id`,
    syncExistingBookmarkNote(cleanId, note).catch(() => false),
  ]);

  let synced: "updated" | "bookmarked" | "noop" = "noop";
  if (fbUpdated.length > 0 || bmUpdated) {
    synced = "updated";
  } else if (note !== null) {
    const [art] = await sql<{
      article_id: string;
      title: string;
      summary: string | null;
      source_name: string;
      published_at: Date | null;
      scientific_score: number | null;
    }[]>`
      SELECT
        a.id AS article_id,
        coalesce(p.title, a.title) AS title,
        coalesce(p.summary, '') AS summary,
        coalesce(s.name, '') AS source_name,
        coalesce(p.timeline_at, a.published_at) AS published_at,
        r.scientific_score
      FROM articles a
      LEFT JOIN publications p ON p.article_id = a.id
      LEFT JOIN sources s ON s.id = coalesce(p.source_id, a.source_id)
      LEFT JOIN evobio_research_relevance r ON r.article_id = a.id
      WHERE a.id = ${cleanId}
      LIMIT 1`;
    if (art) {
      const bm = normalizeBookmarkInput({
        id: art.article_id,
        title: art.title,
        summary: art.summary || null,
        sourceName: art.source_name,
        publishedAt: art.published_at ? art.published_at.toISOString() : null,
        score: art.scientific_score,
        aiSelected: false,
        tags: ["批注"],
        note,
        readingStatus: "annotated",
      });
      if (bm) {
        await upsertBookmark(bm).catch(() => {});
        synced = "bookmarked";
      }
    }
  }

  dispatchLocalCacheInvalidation("lists");
  return { ok: true, articleId: cleanId, note, synced };
}

export async function deleteReadingFeedback(articleId: string): Promise<boolean> {
  const deleted = await sql`DELETE FROM evobio_reading_feedback WHERE article_id = ${articleId} RETURNING article_id`;
  if (deleted.length > 0) {
    dispatchLocalCacheInvalidation("lists");
    await notifyPublicCache("lists");
  }
  return deleted.length > 0;
}

export async function queryPositiveFeedback(opts: {
  label?: string;
  q?: string;
  limit?: number;
  offset?: number;
} = {}): Promise<PositiveFeedbackResponse> {
  const safeLimit = Math.max(1, Math.min(opts.limit ?? 60, 200));
  const safeOffset = Math.max(0, Math.min(Math.floor(opts.offset ?? 0), 5_000));
  const fetchCap = Math.min(safeLimit + safeOffset, 1000);
  const filterLabel: "all" | "must_read" | "useful" =
    opts.label === "must_read" || opts.label === "useful" ? opts.label : "all";
  const pattern = opts.q?.trim() ? `%${opts.q.trim()}%` : null;

  const [countRows, rows, hotRows] = await Promise.all([
    sql<{ must_read: number; useful: number }[]>`
      SELECT
        count(*) FILTER (WHERE label = 'must_read')::int AS must_read,
        count(*) FILTER (WHERE label = 'useful')::int AS useful
      FROM evobio_reading_feedback
      WHERE label IN ('must_read', 'useful')`,
    sql<{
      article_id: string;
      title: string;
      original_title: string | null;
      summary: string | null;
      url: string | null;
      source_id: string | null;
      source_tags: string[] | null;
      journal: string | null;
      doi: string | null;
      version_status: string | null;
      is_preprint: boolean | null;
      source_name: string;
      published_at: Date | null;
      label: "must_read" | "useful";
      note: string | null;
      scientific_score: number | null;
      relevance_score: number | null;
      updated_at: Date;
      is_starred: boolean;
    }[]>`
      SELECT
        fb.article_id,
        coalesce(p.title, a.title) AS title,
        p.original_title,
        p.summary,
        coalesce(p.url, a.url) AS url,
        a.source_id,
        s.tags AS source_tags,
        m.journal,
        m.doi,
        m.version_status,
        m.is_preprint,
        coalesce(s.name, fb.source_id, 'unknown') AS source_name,
        coalesce(p.timeline_at, a.published_at, a.discovered_at) AS published_at,
        fb.label,
        fb.note,
        fb.scientific_score,
        fb.relevance_score,
        fb.updated_at,
        (b.article_id IS NOT NULL) AS is_starred
      FROM evobio_reading_feedback fb
      JOIN articles a ON a.id = fb.article_id
      LEFT JOIN publications p ON p.article_id = fb.article_id
      LEFT JOIN sources s ON s.id = coalesce(p.source_id, a.source_id, fb.source_id)
      LEFT JOIN evobio_paper_metadata m ON m.article_id = fb.article_id
      LEFT JOIN evobio_bookmarks b ON b.article_id = fb.article_id
      WHERE fb.label IN ('must_read', 'useful')
        ${filterLabel !== "all" ? sql`AND fb.label = ${filterLabel}` : sql``}
        ${pattern ? sql`AND (
          coalesce(p.title, a.title) ILIKE ${pattern}
          OR coalesce(m.journal, '') ILIKE ${pattern}
          OR coalesce(fb.note, '') ILIKE ${pattern}
          OR coalesce(s.name, '') ILIKE ${pattern}
        )` : sql``}
      ORDER BY (fb.label = 'must_read') DESC, fb.updated_at DESC
      LIMIT ${fetchCap}`,
    sql<{
      id: string;
      feed_id: string;
      feed_name: string;
      title: string;
      title_zh: string | null;
      summary: string | null;
      url: string;
      published_at: Date;
      feedback_label: "must_read" | "useful";
      feedback_note: string | null;
      fetched_at: Date;
      is_starred: boolean;
    }[]>`
      SELECT
        h.id, h.feed_id, h.feed_name, h.title, h.title_zh, h.summary, h.url,
        h.published_at, h.feedback_label, h.feedback_note, h.fetched_at,
        (b.article_id IS NOT NULL) AS is_starred
      FROM evobio_hot_items h
      LEFT JOIN evobio_bookmarks b ON b.article_id = ('hot-item:' || h.id)
      WHERE h.feedback_label IN ('must_read', 'useful')
        ${filterLabel !== "all" ? sql`AND h.feedback_label = ${filterLabel}` : sql``}
        ${pattern ? sql`AND (
          h.title ILIKE ${pattern}
          OR coalesce(h.title_zh, '') ILIKE ${pattern}
          OR coalesce(h.feedback_note, '') ILIKE ${pattern}
          OR h.feed_name ILIKE ${pattern}
        )` : sql``}
      ORDER BY (h.feedback_label = 'must_read') DESC, h.published_at DESC
      LIMIT ${fetchCap}`,
  ]);

  const seenUrls = new Set(rows.map((r) => (r.url ?? "").trim().toLowerCase()).filter(Boolean));
  const articleItems = rows.map((r) => ({
    articleId: r.article_id,
    title: r.title,
    titleOriginal: r.original_title && r.original_title.trim().toLowerCase() !== r.title.trim().toLowerCase() ? r.original_title.trim() : null,
    summary: r.summary,
    url: r.url,
    journal: r.journal,
    sourceName: r.source_name,
    publishedAt: r.published_at ? r.published_at.toISOString() : null,
    label: r.label,
    note: r.note,
    scientificScore: r.scientific_score,
    relevanceScore: r.relevance_score,
    updatedAt: r.updated_at.toISOString(),
    isStarred: r.is_starred,
    origin: "article" as const,
    hotItemId: null,
    contentKind: classifyBookmarkContentKind({
      id: r.article_id,
      sourceName: r.source_name,
      sourceId: r.source_id,
      sourceTags: r.source_tags,
      url: r.url,
      doi: r.doi,
      journal: r.journal,
      versionStatus: r.version_status,
      isPreprint: r.is_preprint,
      title: r.title,
      summary: r.summary,
    }),
  }));

  const hotItems = hotRows
    .filter((h) => !seenUrls.has(h.url.trim().toLowerCase()))
    .map((h) => ({
      articleId: `hot-item:${h.id}`,
      title: h.title_zh?.trim() || h.title,
      titleOriginal: h.title_zh?.trim() && h.title_zh.trim().toLowerCase() !== h.title.trim().toLowerCase() ? h.title.trim() : null,
      summary: h.summary,
      url: h.url,
      journal: null,
      sourceName: h.feed_name,
      publishedAt: h.published_at ? h.published_at.toISOString() : null,
      label: h.feedback_label,
      note: h.feedback_note,
      scientificScore: null,
      relevanceScore: null,
      updatedAt: (h.fetched_at ?? h.published_at).toISOString(),
      isStarred: h.is_starred,
      origin: "hot" as const,
      hotItemId: h.id,
      contentKind: classifyHotContentKind({
        feedId: h.feed_id,
        feedName: h.feed_name,
        url: h.url,
        title: h.title,
        summary: h.summary,
      }),
    }));

  const merged = [...articleItems, ...hotItems].sort((a, b) => {
    if (a.label !== b.label) return a.label === "must_read" ? -1 : 1;
    return b.updatedAt.localeCompare(a.updatedAt);
  });
  const combined = merged.slice(safeOffset, safeOffset + safeLimit);

  const counts = countRows[0] ?? { must_read: 0, useful: 0 };
  const extraMust = hotItems.filter((h) => h.label === "must_read").length;
  const extraUseful = hotItems.filter((h) => h.label === "useful").length;
  const totalCount = Math.max(merged.length, filterLabel === "all" ? counts.must_read + counts.useful + extraMust + extraUseful : (filterLabel === "must_read" ? counts.must_read + extraMust : counts.useful + extraUseful));
  return {
    counts: {
      total: counts.must_read + counts.useful + extraMust + extraUseful,
      mustRead: counts.must_read + extraMust,
      useful: counts.useful + extraUseful,
    },
    total: totalCount,
    limit: safeLimit,
    offset: safeOffset,
    hasMore: safeOffset + combined.length < totalCount,
    items: combined,
  };
}

export async function queryArchivedFeedback(opts: {
  label?: string;
  q?: string;
  limit?: number;
  offset?: number;
} = {}): Promise<ArchivedFeedbackResponse> {
  const safeLimit = Math.max(1, Math.min(opts.limit ?? 48, 200));
  const safeOffset = Math.max(0, Math.min(Math.floor(opts.offset ?? 0), 20_000));
  const filterLabel: "all" | "neutral" | "noise" =
    opts.label === "neutral" || opts.label === "noise" ? opts.label : "all";
  const keyword = opts.q?.trim() ? opts.q.trim() : null;
  const pattern = keyword ? `%${keyword}%` : null;

  const [countRows, totalRows, rows] = await Promise.all([
    sql<{ neutral: number; noise: number }[]>`
      SELECT
        count(*) FILTER (WHERE label = 'neutral')::int AS neutral,
        count(*) FILTER (WHERE label = 'noise')::int AS noise
      FROM evobio_reading_feedback
      WHERE label IN ('neutral', 'noise')`,
    sql<{ n: number }[]>`
      SELECT count(*)::int AS n
      FROM evobio_reading_feedback fb
      JOIN articles a ON a.id = fb.article_id
      LEFT JOIN publications p ON p.article_id = fb.article_id
      LEFT JOIN sources s ON s.id = coalesce(p.source_id, a.source_id, fb.source_id)
      LEFT JOIN evobio_paper_metadata m ON m.article_id = fb.article_id
      WHERE fb.label IN ('neutral', 'noise')
        ${filterLabel !== "all" ? sql`AND fb.label = ${filterLabel}` : sql``}
        ${pattern ? sql`AND (
          coalesce(p.title, a.title) ILIKE ${pattern}
          OR coalesce(m.journal, '') ILIKE ${pattern}
          OR coalesce(fb.note, '') ILIKE ${pattern}
          OR coalesce(s.name, '') ILIKE ${pattern}
        )` : sql``}`,
    sql<{
      article_id: string;
      title: string;
      summary: string | null;
      url: string | null;
      journal: string | null;
      source_name: string;
      published_at: Date | null;
      label: "neutral" | "noise";
      note: string | null;
      scientific_score: number | null;
      relevance_score: number | null;
      updated_at: Date;
    }[]>`
      SELECT
        fb.article_id,
        coalesce(p.title, a.title) AS title,
        p.summary,
        coalesce(p.url, a.url) AS url,
        m.journal,
        coalesce(s.name, fb.source_id, 'unknown') AS source_name,
        coalesce(p.timeline_at, a.published_at, a.discovered_at) AS published_at,
        fb.label,
        fb.note,
        fb.scientific_score,
        fb.relevance_score,
        fb.updated_at
      FROM evobio_reading_feedback fb
      JOIN articles a ON a.id = fb.article_id
      LEFT JOIN publications p ON p.article_id = fb.article_id
      LEFT JOIN sources s ON s.id = coalesce(p.source_id, a.source_id, fb.source_id)
      LEFT JOIN evobio_paper_metadata m ON m.article_id = fb.article_id
      WHERE fb.label IN ('neutral', 'noise')
        ${filterLabel !== "all" ? sql`AND fb.label = ${filterLabel}` : sql``}
        ${pattern ? sql`AND (
          coalesce(p.title, a.title) ILIKE ${pattern}
          OR coalesce(m.journal, '') ILIKE ${pattern}
          OR coalesce(fb.note, '') ILIKE ${pattern}
          OR coalesce(s.name, '') ILIKE ${pattern}
        )` : sql``}
      ORDER BY fb.updated_at DESC
      LIMIT ${safeLimit}
      OFFSET ${safeOffset}`,
  ]);

  const counts = countRows[0] ?? { neutral: 0, noise: 0 };
  const total = totalRows[0]?.n ?? 0;
  return {
    filterLabel,
    counts: { total: counts.neutral + counts.noise, neutral: counts.neutral, noise: counts.noise },
    total,
    limit: safeLimit,
    offset: safeOffset,
    hasMore: safeOffset + rows.length < total,
    items: rows.map((r) => ({
      articleId: r.article_id,
      title: r.title,
      summary: r.summary,
      url: r.url,
      journal: r.journal,
      sourceName: r.source_name,
      publishedAt: r.published_at ? r.published_at.toISOString() : null,
      label: r.label,
      note: r.note,
      scientificScore: r.scientific_score,
      relevanceScore: r.relevance_score,
      updatedAt: r.updated_at.toISOString(),
    })),
  };
}

export async function queryCalibrationReport(opts: { label?: string; limit?: number } = {}): Promise<CalibrationReportResponse> {
  const limit = Math.max(1, Math.min(opts.limit ?? 30, 100));
  const filterLabel =
    opts.label && ["must_read", "useful", "neutral", "noise"].includes(opts.label)
      ? (opts.label as FeedbackLabel)
      : null;

  const [overrides, rows, [coverage]] = await Promise.all([
    loadActiveCalibrationOverrides(),
    sql<{
      article_id: string;
      title: string;
      url: string;
      source_id: string | null;
      source_name: string;
      label: FeedbackLabel;
      gold_decision: GoldDecision;
      note: string | null;
      scientific_score: number | null;
      relevance_score: number | null;
      matched_topics: string[];
      category: string | null;
      updated_at: Date;
    }[]>`
      SELECT
        fb.article_id,
        coalesce(p.title, a.title) AS title,
        coalesce(p.url, a.url) AS url,
        fb.source_id,
        coalesce(s.name, fb.source_id, 'unknown') AS source_name,
        fb.label,
        fb.gold_decision,
        fb.note,
        fb.scientific_score,
        fb.relevance_score,
        fb.matched_topics,
        fb.category,
        fb.updated_at
      FROM evobio_reading_feedback fb
      JOIN articles a ON a.id = fb.article_id
      LEFT JOIN publications p ON p.article_id = fb.article_id
      LEFT JOIN sources s ON s.id = coalesce(fb.source_id, a.source_id)
      ORDER BY fb.updated_at DESC
      LIMIT 1000`,
    sql<{ total_papers: number; enriched_count: number; oa_fulltext_count: number }[]>`
      SELECT
        count(*)::int AS total_papers,
        count(*) FILTER (WHERE e.enrichment_status = 'enriched')::int AS enriched_count,
        count(*) FILTER (WHERE e.oa_fulltext_excerpt IS NOT NULL)::int AS oa_fulltext_count
      FROM evobio_paper_metadata m
      LEFT JOIN evobio_paper_enrichment e ON e.article_id = m.article_id
      WHERE m.version_status IN ('preprint_only', 'published', 'preprint_and_published')`,
  ]);

  const baseProfile = loadPersonalProfile(REPO_ROOT);
  const activeProfile = applyWeightOverrides(baseProfile, overrides);
  const report = computeCalibrationReport(
    rows.map((r) => ({
      articleId: r.article_id,
      label: r.label,
      goldDecision: r.gold_decision,
      scientificScore: r.scientific_score,
      relevanceScore: r.relevance_score,
      matchedTopics: r.matched_topics ?? [],
      sourceId: r.source_id,
      sourceName: r.source_name,
    })),
    activeProfile,
  );

  const filtered = filterLabel ? rows.filter((r) => r.label === filterLabel) : rows;
  const recentFeedback: ReadingFeedbackItem[] = filtered.slice(0, limit).map((r) => ({
    articleId: r.article_id,
    title: r.title,
    url: r.url,
    sourceName: r.source_name,
    label: r.label,
    goldDecision: r.gold_decision,
    note: r.note,
    scientificScore: r.scientific_score,
    relevanceScore: r.relevance_score,
    matchedTopics: r.matched_topics ?? [],
    category: r.category,
    updatedAt: r.updated_at.toISOString(),
  }));

  return {
    ...report,
    activeOverrides: overrides,
    enrichmentCoverage: {
      totalPapers: coverage?.total_papers ?? 0,
      enrichedCount: coverage?.enriched_count ?? 0,
      oaFulltextCount: coverage?.oa_fulltext_count ?? 0,
    },
    recentFeedback,
  };
}

export async function exportSelectBenchGoldJsonl(): Promise<string> {
  const rows = await sql<{
    article_id: string;
    pub_title: string | null;
    orig_title: string;
    source_name: string;
    source_kind: string;
    source_tier: string | null;
    published_at: Date | null;
    body_zh: string | null;
    body_original: string | null;
    gold_decision: GoldDecision;
  }[]>`
    SELECT
      fb.article_id,
      p.title AS pub_title,
      a.title AS orig_title,
      s.name AS source_name,
      s.kind AS source_kind,
      s.tier AS source_tier,
      coalesce(a.published_at, a.discovered_at) AS published_at,
      p.summary AS body_zh,
      coalesce(a.body_text, a.excerpt) AS body_original,
      fb.gold_decision
    FROM evobio_reading_feedback fb
    JOIN articles a ON a.id = fb.article_id
    JOIN sources s ON s.id = a.source_id
    LEFT JOIN publications p ON p.article_id = fb.article_id
    ORDER BY fb.updated_at DESC
    LIMIT 1000`;

  return formatSelectBenchGoldJsonl(
    rows.map((r) => ({
      caseId: r.article_id,
      title: r.pub_title || r.orig_title,
      originalTitle: r.orig_title,
      sourceName: r.source_name,
      sourceKind: r.source_kind,
      sourceTier: r.source_tier,
      firstParty: false,
      language: null,
      publishedAt: r.published_at?.toISOString() ?? null,
      bodyZh: r.body_zh,
      bodyOriginal: r.body_original ? r.body_original.slice(0, 6000) : null,
      goldDecision: r.gold_decision,
    })),
  );
}

/**
 * Apply suggested weight deltas (computed against the base personal profile) or reset them to zero,
 * then re-score the most recent 120 evobio_research_relevance rows.
 */
export async function applyOrResetCalibration(mode: "apply" | "reset"): Promise<{
  mode: "apply" | "reset";
  overrides: CalibrationOverrides;
  rescored: number;
}> {
  const baseProfile = loadPersonalProfile(REPO_ROOT);
  let nextDeltas: Record<string, number> = {};
  let recommendedT1: number | null = null;
  let recommendedT1_5: number | null = null;
  let recommendedT2: number | null = null;
  let feedbackCount = 0;

  if (mode === "apply") {
    const fbRows = await sql<{
      article_id: string;
      label: FeedbackLabel;
      gold_decision: GoldDecision;
      scientific_score: number | null;
      relevance_score: number | null;
      matched_topics: string[];
      source_id: string | null;
      source_name: string;
    }[]>`
      SELECT
        fb.article_id, fb.label, fb.gold_decision, fb.scientific_score, fb.relevance_score,
        fb.matched_topics, fb.source_id, coalesce(s.name, fb.source_id, 'unknown') AS source_name
      FROM evobio_reading_feedback fb
      LEFT JOIN sources s ON s.id = fb.source_id`;
    const computed = computeCalibrationReport(
      fbRows.map((r) => ({
        articleId: r.article_id,
        label: r.label,
        goldDecision: r.gold_decision,
        scientificScore: r.scientific_score,
        relevanceScore: r.relevance_score,
        matchedTopics: r.matched_topics ?? [],
        sourceId: r.source_id,
        sourceName: r.source_name,
      })),
      baseProfile,
    );
    for (const s of computed.topicSuggestions) {
      if (s.suggestedDelta !== 0) nextDeltas[s.slug] = s.suggestedDelta;
    }
    if (computed.recommendedThresholds.ready) {
      recommendedT1 = computed.recommendedThresholds.T1;
      recommendedT1_5 = computed.recommendedThresholds.T1_5;
      recommendedT2 = computed.recommendedThresholds.T2;
    }
    feedbackCount = computed.totalFeedback;
  }

  await sql`
    INSERT INTO evobio_calibration_overrides (
      id, topic_weight_deltas, focal_taxa_delta, recommended_t1, recommended_t1_5, recommended_t2,
      feedback_count, applied_at, updated_at
    )
    VALUES (
      'active', ${sql.json(nextDeltas as never)}, 0, ${recommendedT1}, ${recommendedT1_5}, ${recommendedT2},
      ${feedbackCount}, ${mode === "apply" ? sql`now()` : null}, now()
    )
    ON CONFLICT (id) DO UPDATE SET
      topic_weight_deltas = EXCLUDED.topic_weight_deltas,
      focal_taxa_delta = EXCLUDED.focal_taxa_delta,
      recommended_t1 = EXCLUDED.recommended_t1,
      recommended_t1_5 = EXCLUDED.recommended_t1_5,
      recommended_t2 = EXCLUDED.recommended_t2,
      feedback_count = EXCLUDED.feedback_count,
      applied_at = EXCLUDED.applied_at,
      updated_at = now()`;

  const overrides = await loadActiveCalibrationOverrides();
  const activeProfile = applyWeightOverrides(baseProfile, overrides);

  const recentRows = await sql<{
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
      r.article_id,
      a.source_id,
      a.title,
      p.title AS pub_title,
      p.summary AS pub_summary,
      a.body_text,
      a.excerpt,
      p.category AS pub_category,
      p.tags AS pub_tags,
      p.score AS pub_score,
      EXISTS (SELECT 1 FROM evobio_data_resources d WHERE d.article_id = r.article_id) AS has_data
    FROM evobio_research_relevance r
    JOIN articles a ON a.id = r.article_id
    LEFT JOIN publications p ON p.article_id = r.article_id
    ORDER BY r.updated_at DESC
    LIMIT 120`;

  for (const row of recentRows) {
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

  return { mode, overrides, rescored: recentRows.length };
}
