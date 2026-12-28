// Read-only queries for EvoBioRadar V2.0 public pages, API endpoints and MCP tools.
import { REPO_ROOT } from "@aihot/backend/config";
import { sql } from "@aihot/backend/db";
import { loadWatchlistConfig } from "./extractors.ts";
import { translatePendingDatasetTitles } from "./datasets-figshare.ts";
import { listGithubStarAccounts, translatePendingSoftwareTexts } from "./github-stars.ts";
import { loadFocalLabsConfig } from "./labs-math.ts";
import { translateLabWorksTitles } from "./labs-sync.ts";
import { computeMultiHorizonMetrics } from "./trends-math.ts";
import { normalizeNoteType } from "./workspace-math.ts";
import type {
  CardScholarlyBadge,
  DataResourcesResponse,
  FeedbackLabel,
  FocalLabDetail,
  FocalLabDomain,
  FocalLabItem,
  FocalLabsResponse,
  GoldDecision,
  ItemIntelligenceResponse,
  LabEraItem,
  LabWorkItem,
  MethodDiffusionItem,
  MyResearchResponse,
  PaperVersionsResponse,
  RelevanceStrategy,
  ResearchInsights,
  ResearchNoteItem,
  ResearchTrendItem,
  SoftwareListResponse,
  TrendHorizonBlock,
  TrendHorizonKey,
  TrendHorizonMetric,
  TrendNetworkResponse,
  TrendsResponse,
  TrendStatus,
  VersionStatus,
} from "../shared/types.ts";

const ALL_STRATEGIES: readonly RelevanceStrategy[] = [
  "focus",
  "frontier",
  "method",
  "cross_disciplinary",
  "data_resource",
  "general",
];

export async function queryMyResearch(opts: { strategy?: string; limit?: number; offset?: number } = {}): Promise<MyResearchResponse> {
  const limit = Math.max(1, Math.min(opts.limit ?? 30, 100));
  const safeOffset = Math.max(0, Math.min(Math.floor(opts.offset ?? 0), 20_000));
  const strategy: RelevanceStrategy | "all" =
    opts.strategy && (ALL_STRATEGIES as readonly string[]).includes(opts.strategy)
      ? (opts.strategy as RelevanceStrategy)
      : "all";

  const countRows = await sql<{ strategy: RelevanceStrategy; n: number }[]>`
    SELECT r.strategy, count(*)::int AS n
    FROM evobio_research_relevance r
    JOIN publications p ON p.article_id = r.article_id
    WHERE p.visibility = 'public'
    GROUP BY r.strategy`;
  const counts: Record<RelevanceStrategy, number> = {
    focus: 0,
    frontier: 0,
    method: 0,
    cross_disciplinary: 0,
    data_resource: 0,
    general: 0,
  };
  for (const r of countRows) counts[r.strategy] = r.n;

  const rows = await sql<{
    article_id: string;
    title: string;
    summary: string | null;
    category: string | null;
    tags: string[];
    source_name: string;
    url: string;
    timeline_at: Date | null;
    scientific_score: number | null;
    relevance_score: number;
    strategy: RelevanceStrategy;
    matched_topics: string[];
    cross_domain_bridge: string | null;
    connection_note: string | null;
    is_preprint: boolean;
    doi: string | null;
    journal: string | null;
    has_insights: boolean;
    feedback_label: FeedbackLabel | null;
  }[]>`
    SELECT
      r.article_id,
      p.title,
      p.summary,
      p.category,
      p.tags,
      s.name AS source_name,
      p.url,
      p.timeline_at,
      r.scientific_score,
      r.relevance_score,
      r.strategy,
      r.matched_topics,
      r.cross_domain_bridge,
      r.connection_note,
      coalesce(m.is_preprint, false) AS is_preprint,
      m.doi,
      m.journal,
      (m.insights IS NOT NULL) AS has_insights,
      fb.label AS feedback_label
    FROM evobio_research_relevance r
    JOIN publications p ON p.article_id = r.article_id
    JOIN sources s ON s.id = p.source_id
    LEFT JOIN evobio_paper_metadata m ON m.article_id = r.article_id
    LEFT JOIN evobio_reading_feedback fb ON fb.article_id = r.article_id
    WHERE p.visibility = 'public'
      ${strategy === "all" ? sql`AND r.strategy <> 'general'` : sql`AND r.strategy = ${strategy}`}
    ORDER BY
      CASE r.strategy
        WHEN 'focus' THEN 1
        WHEN 'method' THEN 2
        WHEN 'cross_disciplinary' THEN 3
        WHEN 'frontier' THEN 4
        WHEN 'data_resource' THEN 5
        ELSE 6
      END,
      (r.relevance_score + coalesce(r.scientific_score, 0)) DESC,
      p.timeline_at DESC NULLS LAST
    LIMIT ${limit}
    OFFSET ${safeOffset}`;

  const total = strategy === "all"
    ? counts.focus + counts.frontier + counts.method + counts.cross_disciplinary + counts.data_resource
    : counts[strategy];

  return {
    strategy,
    counts,
    total,
    limit,
    offset: safeOffset,
    hasMore: safeOffset + rows.length < total,
    items: rows.map((r) => ({
      articleId: r.article_id,
      title: r.title,
      summary: r.summary,
      category: r.category,
      tags: r.tags ?? [],
      sourceName: r.source_name,
      url: r.url,
      publishedAt: r.timeline_at?.toISOString() ?? null,
      scientificScore: r.scientific_score,
      relevanceScore: r.relevance_score,
      strategy: r.strategy,
      matchedTopics: r.matched_topics ?? [],
      crossDomainBridge: r.cross_domain_bridge,
      connectionNote: r.connection_note,
      isPreprint: r.is_preprint,
      doi: r.doi,
      journal: r.journal,
      hasInsights: r.has_insights,
      feedbackLabel: r.feedback_label ?? null,
    })),
  };
}

let lastSoftwareTranslateTriggerAt = 0;

export async function querySoftware(opts: { mode?: string; category?: string; limit?: number; offset?: number } = {}): Promise<SoftwareListResponse> {
  const mode = opts.mode === "discovered" || opts.mode === "github_stars" || opts.mode === "all" ? opts.mode : "watched";
  const category = opts.category && opts.category !== "all" ? opts.category : "all";
  const limit = Math.max(1, Math.min(opts.limit ?? 48, 200));
  const safeOffset = Math.max(0, Math.min(Math.floor(opts.offset ?? 0), 20_000));
  const cfg = loadWatchlistConfig(REPO_ROOT);

  const [countRows, rows] = await Promise.all([
    sql<{ n: number }[]>`
      SELECT count(*)::int AS n
      FROM evobio_software_packages
      WHERE 1=1
        ${mode === "watched" ? sql`AND watched = true` : mode === "discovered" ? sql`AND watched = false` : mode === "github_stars" ? sql`AND cardinality(starred_by) > 0` : sql``}
        ${category !== "all" ? sql`AND category = ${category}` : sql``}`,
    sql<{
      slug: string;
      name: string;
      category: string;
      repo: string | null;
      homepage: string | null;
      ecosystem: string;
      description: string | null;
      description_zh: string | null;
      watched: boolean;
      source_id: string | null;
      latest_version: string | null;
      latest_release_at: Date | null;
      latest_release_url: string | null;
      latest_release_summary: string | null;
      latest_release_summary_zh: string | null;
      latest_article_id: string | null;
      discovered_from_article_id: string | null;
      mention_count: number;
      starred_by: string[] | null;
    }[]>`
      SELECT
        slug, name, category, repo, homepage, ecosystem, description, description_zh, watched, source_id,
        latest_version, latest_release_at, latest_release_url, latest_release_summary, latest_release_summary_zh,
        latest_article_id, discovered_from_article_id, mention_count, starred_by
      FROM evobio_software_packages
      WHERE 1=1
        ${mode === "watched" ? sql`AND watched = true` : mode === "discovered" ? sql`AND watched = false` : mode === "github_stars" ? sql`AND cardinality(starred_by) > 0` : sql``}
        ${category !== "all" ? sql`AND category = ${category}` : sql``}
      ORDER BY
        watched DESC,
        latest_release_at DESC NULLS LAST,
        mention_count DESC,
        name ASC
      LIMIT ${limit}
      OFFSET ${safeOffset}`,
  ]);

  const hasUntranslatedSw = rows.some((r) =>
    (r.description && (!r.description_zh || !r.description_zh.trim()) && !/[\u4e00-\u9fff]/.test(r.description))
    || (r.latest_release_summary && (!r.latest_release_summary_zh || !r.latest_release_summary_zh.trim()) && !/[\u4e00-\u9fff]/.test(r.latest_release_summary)),
  );
  if (hasUntranslatedSw && process.env.MODEL_CALLS_ENABLED === "true") {
    const now = Date.now();
    if (now - lastSoftwareTranslateTriggerAt > 60_000) {
      lastSoftwareTranslateTriggerAt = now;
      void translatePendingSoftwareTexts(20).catch(() => {});
    }
  }

  const total = countRows[0]?.n ?? 0;
  const githubAccounts = await listGithubStarAccounts().catch(() => []);

  return {
    mode,
    category,
    categories: [...cfg.categories, { key: "discovered", label: "论文新发现" }],
    githubAccounts,
    total,
    limit,
    offset: safeOffset,
    hasMore: safeOffset + rows.length < total,
    items: rows.map((r) => ({
      slug: r.slug,
      name: r.name,
      category: r.category,
      repo: r.repo,
      homepage: r.homepage,
      ecosystem: r.ecosystem,
      description: r.description,
      descriptionZh: r.description_zh,
      watched: r.watched,
      sourceId: r.source_id,
      latestVersion: r.latest_version,
      latestReleaseAt: r.latest_release_at?.toISOString() ?? null,
      latestReleaseUrl: r.latest_release_url,
      latestReleaseSummary: r.latest_release_summary,
      latestReleaseSummaryZh: r.latest_release_summary_zh,
      latestArticleId: r.latest_article_id,
      discoveredFromArticleId: r.discovered_from_article_id,
      mentionCount: r.mention_count,
      starredBy: Array.isArray(r.starred_by) ? r.starred_by : [],
    })),
  };
}

let lastDatasetTranslateTriggerAt = 0;

export async function queryDataResources(opts: { repository?: string; taxon?: string; type?: string; limit?: number; offset?: number } = {}): Promise<DataResourcesResponse> {
  const repository = opts.repository && opts.repository !== "all" ? opts.repository : "all";
  const taxon = opts.taxon && opts.taxon !== "all" ? opts.taxon : "all";
  const resourceType = opts.type && opts.type !== "all" ? opts.type : "all";
  const limit = Math.max(1, Math.min(opts.limit ?? 48, 200));
  const safeOffset = Math.max(0, Math.min(Math.floor(opts.offset ?? 0), 20_000));

  const [countRows, rows] = await Promise.all([
    sql<{ n: number }[]>`
      SELECT count(*)::int AS n
      FROM evobio_data_resources d
      LEFT JOIN publications p ON p.article_id = d.article_id
      WHERE (d.article_id IS NULL OR p.visibility IS NULL OR p.visibility = 'public')
        ${repository !== "all" ? sql`AND d.repository = ${repository}` : sql``}
        ${taxon !== "all" ? sql`AND d.taxon_group = ${taxon}` : sql``}
        ${resourceType !== "all" ? sql`AND d.resource_type = ${resourceType}` : sql``}`,
    sql<{
      id: string;
      article_id: string | null;
      accession: string | null;
      repository: string;
      resource_type: string;
      title: string;
      title_zh: string | null;
      organism: string | null;
      taxon_group: string;
      url: string;
      summary: string | null;
      relevance_note: string | null;
      published_at: Date | null;
      first_seen_at: Date;
    }[]>`
      SELECT
        d.id, d.article_id, d.accession, d.repository, d.resource_type, d.title, d.title_zh,
        d.organism, d.taxon_group, d.url, d.summary, d.relevance_note, d.published_at, d.first_seen_at
      FROM evobio_data_resources d
      LEFT JOIN publications p ON p.article_id = d.article_id
      WHERE (d.article_id IS NULL OR p.visibility IS NULL OR p.visibility = 'public')
        ${repository !== "all" ? sql`AND d.repository = ${repository}` : sql``}
        ${taxon !== "all" ? sql`AND d.taxon_group = ${taxon}` : sql``}
        ${resourceType !== "all" ? sql`AND d.resource_type = ${resourceType}` : sql``}
      ORDER BY coalesce(d.published_at, d.first_seen_at) DESC
      LIMIT ${limit}
      OFFSET ${safeOffset}`,
  ]);

  const total = countRows[0]?.n ?? 0;

  const hasUntranslated = rows.some((r) => (!r.title_zh || !r.title_zh.trim()) && !/[\u4e00-\u9fff]/.test(r.title));
  if (hasUntranslated && process.env.MODEL_CALLS_ENABLED === "true") {
    const now = Date.now();
    if (now - lastDatasetTranslateTriggerAt > 60_000) {
      lastDatasetTranslateTriggerAt = now;
      void translatePendingDatasetTitles(25).catch(() => {});
    }
  }

  return {
    repository,
    taxon,
    resourceType,
    total,
    limit,
    offset: safeOffset,
    hasMore: safeOffset + rows.length < total,
    items: rows.map((r) => ({
      id: r.id,
      articleId: r.article_id,
      accession: r.accession,
      repository: r.repository,
      resourceType: r.resource_type,
      title: r.title,
      titleZh: r.title_zh,
      organism: r.organism,
      taxonGroup: r.taxon_group,
      url: r.url,
      summary: r.summary,
      relevanceNote: r.relevance_note,
      publishedAt: r.published_at?.toISOString() ?? null,
      firstSeenAt: r.first_seen_at.toISOString(),
    })),
  };
}

export async function queryPaperVersions(opts: { status?: string; limit?: number; offset?: number } = {}): Promise<PaperVersionsResponse> {
  const status = opts.status || "all";
  const limit = Math.max(1, Math.min(opts.limit ?? 48, 200));
  const safeOffset = Math.max(0, Math.min(Math.floor(opts.offset ?? 0), 20_000));

  const countRows = await sql<{ version_status: string; n: number }[]>`
    SELECT m.version_status, count(*)::int AS n
    FROM evobio_paper_metadata m
    JOIN publications p ON p.article_id = m.article_id
    WHERE p.visibility = 'public'
      AND m.version_status IN ('preprint_only', 'published', 'preprint_and_published')
    GROUP BY m.version_status`;
  const counts: Record<string, number> = { preprint_only: 0, published: 0, preprint_and_published: 0, with_insights: 0 };
  for (const c of countRows) counts[c.version_status] = c.n;
  const [insCount] = await sql<{ n: number }[]>`
    SELECT count(*)::int AS n FROM evobio_paper_metadata m
    JOIN publications p ON p.article_id = m.article_id
    WHERE p.visibility = 'public' AND m.insights IS NOT NULL`;
  counts.with_insights = insCount?.n ?? 0;

  const rows = await sql<{
    article_id: string;
    title: string;
    source_name: string;
    url: string;
    doi: string | null;
    pmid: string | null;
    journal: string | null;
    version_status: VersionStatus;
    is_preprint: boolean;
    preprint_doi: string | null;
    published_doi: string | null;
    linked_article_id: string | null;
    linked_title: string | null;
    preprint_date: string | null;
    online_date: string | null;
    indexed_date: string | null;
    first_seen_at: Date;
    evidence_scope: string;
    has_insights: boolean;
  }[]>`
    SELECT
      m.article_id,
      p.title,
      s.name AS source_name,
      p.url,
      m.doi,
      m.pmid,
      m.journal,
      m.version_status,
      m.is_preprint,
      m.preprint_doi,
      m.published_doi,
      m.linked_article_id,
      lp.title AS linked_title,
      m.preprint_date::text,
      m.online_date::text,
      m.indexed_date::text,
      m.first_seen_at,
      m.evidence_scope,
      (m.insights IS NOT NULL) AS has_insights
    FROM evobio_paper_metadata m
    JOIN publications p ON p.article_id = m.article_id
    JOIN sources s ON s.id = p.source_id
    LEFT JOIN publications lp ON lp.article_id = m.linked_article_id AND lp.visibility = 'public'
    WHERE p.visibility = 'public'
      AND m.version_status IN ('preprint_only', 'published', 'preprint_and_published')
      ${status === "with_insights"
        ? sql`AND m.insights IS NOT NULL`
        : status !== "all"
          ? sql`AND m.version_status = ${status}`
          : sql``}
    ORDER BY m.first_seen_at DESC
    LIMIT ${limit}
    OFFSET ${safeOffset}`;

  const total = status === "all"
    ? (counts.preprint_only ?? 0) + (counts.published ?? 0) + (counts.preprint_and_published ?? 0)
    : (counts[status] ?? 0);

  return {
    status,
    counts,
    total,
    limit,
    offset: safeOffset,
    hasMore: safeOffset + rows.length < total,
    items: rows.map((r) => ({
      articleId: r.article_id,
      title: r.title,
      sourceName: r.source_name,
      url: r.url,
      doi: r.doi,
      pmid: r.pmid,
      journal: r.journal,
      versionStatus: r.version_status,
      isPreprint: r.is_preprint,
      preprintDoi: r.preprint_doi,
      publishedDoi: r.published_doi,
      linkedArticleId: r.linked_article_id,
      linkedTitle: r.linked_title,
      preprintDate: r.preprint_date,
      onlineDate: r.online_date,
      indexedDate: r.indexed_date,
      firstSeenAt: r.first_seen_at.toISOString(),
      evidenceScope: r.evidence_scope,
      hasInsights: r.has_insights,
    })),
  };
}

export async function queryItemIntelligence(articleId: string): Promise<ItemIntelligenceResponse | null> {
  const [pub] = await sql<{ article_id: string }[]>`
    SELECT article_id FROM publications WHERE article_id = ${articleId} AND visibility = 'public'`;
  if (!pub) return null;

  const [[meta], [rel], software, dataResources, topics, [enrichment], [feedback], noteRows] = await Promise.all([
    sql<{
      doi: string | null; pmid: string | null; journal: string | null; version_status: VersionStatus;
      is_preprint: boolean; preprint_doi: string | null; published_doi: string | null;
      linked_article_id: string | null; linked_title: string | null;
      preprint_date: string | null; online_date: string | null; indexed_date: string | null;
      first_seen_at: Date; evidence_scope: string; image_url: string | null; insights: ResearchInsights | null;
    }[]>`
      SELECT
        m.doi, m.pmid, m.journal, m.version_status, m.is_preprint, m.preprint_doi, m.published_doi,
        m.linked_article_id, lp.title AS linked_title,
        m.preprint_date::text, m.online_date::text, m.indexed_date::text,
        m.first_seen_at, m.evidence_scope, m.image_url, m.insights
      FROM evobio_paper_metadata m
      LEFT JOIN publications lp ON lp.article_id = m.linked_article_id AND lp.visibility = 'public'
      WHERE m.article_id = ${articleId}`,
    sql<{
      relevance_score: number; scientific_score: number | null; strategy: RelevanceStrategy;
      matched_topics: string[]; cross_domain_bridge: string | null; connection_note: string | null; profile_version: string;
    }[]>`
      SELECT relevance_score, scientific_score, strategy, matched_topics, cross_domain_bridge, connection_note, profile_version
      FROM evobio_research_relevance WHERE article_id = ${articleId}`,
    sql<{ slug: string; name: string; repo: string | null; homepage: string | null; latest_version: string | null; watched: boolean }[]>`
      SELECT slug, name, repo, homepage, latest_version, watched
      FROM evobio_software_packages
      WHERE latest_article_id = ${articleId} OR discovered_from_article_id = ${articleId}
      LIMIT 8`,
    sql<{ id: string; accession: string | null; repository: string; resource_type: string; url: string; organism: string | null }[]>`
      SELECT id, accession, repository, resource_type, url, organism
      FROM evobio_data_resources WHERE article_id = ${articleId}
      LIMIT 8`,
    sql<{ slug: string; name: string; status: TrendStatus }[]>`
      SELECT t.slug, t.name, t.status
      FROM evobio_article_topics et
      JOIN evobio_research_topics t ON t.slug = et.topic_slug
      WHERE et.article_id = ${articleId}
      ORDER BY et.confidence DESC, t.growth_g_adj DESC
      LIMIT 8`,
    sql<{
      enrichment_status: string;
      crossref_preprint_doi: string | null;
      crossref_published_doi: string | null;
      openalex_id: string | null;
      cited_by_count: number | null;
      referenced_works_count: number | null;
      corresponding_orcid: string | null;
      author_team_id: string | null;
      institution_name: string | null;
      institution_ror: string | null;
      institution_country: string | null;
      oa_topics: string[];
      pmcid: string | null;
      has_oa_fulltext: boolean;
      oa_sections_found: string[];
      enriched_at: Date | null;
    }[]>`
      SELECT
        enrichment_status, crossref_preprint_doi, crossref_published_doi,
        openalex_id, cited_by_count, referenced_works_count,
        corresponding_orcid, author_team_id, institution_name, institution_ror, institution_country,
        oa_topics, pmcid, (oa_fulltext_excerpt IS NOT NULL) AS has_oa_fulltext,
        oa_sections_found, enriched_at
      FROM evobio_paper_enrichment
      WHERE article_id = ${articleId}`,
    sql<{ label: FeedbackLabel; gold_decision: GoldDecision; note: string | null; updated_at: Date }[]>`
      SELECT label, gold_decision, note, updated_at
      FROM evobio_reading_feedback WHERE article_id = ${articleId}`,
    sql<{
      id: string;
      project_id: string | null;
      article_id: string | null;
      article_title: string | null;
      note_type: string;
      title: string;
      content: string;
      tags: string[] | null;
      pinned: boolean;
      created_at: Date;
      updated_at: Date;
    }[]>`
      SELECT id, project_id, article_id, article_title, note_type, title, content, tags, pinned, created_at, updated_at
      FROM evobio_research_notes
      WHERE article_id = ${articleId}
      ORDER BY pinned DESC, updated_at DESC
      LIMIT 30`,
  ]);

  if (!meta && !rel && software.length === 0 && dataResources.length === 0 && topics.length === 0 && !enrichment && !feedback && noteRows.length === 0) return null;
  return {
    articleId,
    metadata: meta
      ? {
          doi: meta.doi,
          pmid: meta.pmid,
          journal: meta.journal,
          versionStatus: meta.version_status,
          isPreprint: meta.is_preprint,
          preprintDoi: meta.preprint_doi,
          publishedDoi: meta.published_doi,
          linkedArticleId: meta.linked_article_id,
          linkedTitle: meta.linked_title,
          preprintDate: meta.preprint_date,
          onlineDate: meta.online_date,
          indexedDate: meta.indexed_date,
          firstSeenAt: meta.first_seen_at.toISOString(),
          evidenceScope: meta.evidence_scope,
          imageUrl: meta.image_url ?? null,
        }
      : null,
    relevance: rel
      ? {
          relevanceScore: rel.relevance_score,
          scientificScore: rel.scientific_score,
          strategy: rel.strategy,
          matchedTopics: rel.matched_topics ?? [],
          crossDomainBridge: rel.cross_domain_bridge,
          connectionNote: rel.connection_note,
          profileVersion: rel.profile_version,
        }
      : null,
    insights: meta?.insights ?? null,
    software,
    dataResources: dataResources.map((d) => ({
      id: d.id,
      accession: d.accession,
      repository: d.repository,
      resourceType: d.resource_type,
      url: d.url,
      organism: d.organism,
    })),
    topics,
    enrichment: enrichment
      ? {
          enrichmentStatus: enrichment.enrichment_status,
          crossrefPreprintDoi: enrichment.crossref_preprint_doi,
          crossrefPublishedDoi: enrichment.crossref_published_doi,
          openalexId: enrichment.openalex_id,
          citedByCount: enrichment.cited_by_count,
          referencedWorksCount: enrichment.referenced_works_count,
          correspondingOrcid: enrichment.corresponding_orcid,
          authorTeamId: enrichment.author_team_id,
          institutionName: enrichment.institution_name,
          institutionRor: enrichment.institution_ror,
          institutionCountry: enrichment.institution_country,
          oaTopics: enrichment.oa_topics ?? [],
          pmcid: enrichment.pmcid,
          hasOaFulltext: enrichment.has_oa_fulltext,
          oaSectionsFound: enrichment.oa_sections_found ?? [],
          enrichedAt: enrichment.enriched_at?.toISOString() ?? null,
        }
      : null,
    feedback: feedback
      ? {
          label: feedback.label,
          goldDecision: feedback.gold_decision,
          note: feedback.note,
          updatedAt: feedback.updated_at.toISOString(),
        }
      : null,
    notes: noteRows.map((n): ResearchNoteItem => ({
      id: n.id,
      projectId: n.project_id,
      articleId: n.article_id,
      articleTitle: n.article_title,
      noteType: normalizeNoteType(n.note_type),
      title: n.title,
      content: n.content,
      tags: Array.isArray(n.tags) ? n.tags : [],
      pinned: n.pinned,
      createdAt: n.created_at.toISOString(),
      updatedAt: n.updated_at.toISOString(),
    })),
  };
}

const ALL_TREND_STATUSES: readonly TrendStatus[] = [
  "surging",
  "growing",
  "emerging",
  "single_lab_spike",
  "stable",
  "cooling",
  "low_base",
];

interface TrendRow {
  slug: string;
  name: string;
  name_en: string | null;
  source: "curated" | "discovered";
  description: string | null;
  count_7d: number;
  count_30d: number;
  count_prev90: number;
  count_90d: number;
  count_365d: number;
  monthly_baseline: number;
  growth_fold: number;
  growth_g: number;
  growth_g_adj: number;
  burst_score: number;
  independent_teams_30d: number;
  taxon_spread_30d: number;
  taxa_30d: string[];
  status: TrendStatus;
  sample_article_ids: string[];
  updated_at: Date;
}

function mapTrendRow(r: TrendRow): ResearchTrendItem {
  return {
    slug: r.slug,
    name: r.name,
    nameEn: r.name_en,
    source: r.source,
    description: r.description,
    count7d: r.count_7d,
    count30d: r.count_30d,
    countPrev90: r.count_prev90,
    count90d: r.count_90d,
    count365d: r.count_365d,
    monthlyBaseline: Number(r.monthly_baseline),
    growthFold: Number(r.growth_fold),
    growthG: Number(r.growth_g),
    growthGAdj: Number(r.growth_g_adj),
    burstScore: Number(r.burst_score),
    independentTeams30d: r.independent_teams_30d,
    taxonSpread30d: r.taxon_spread_30d,
    taxa30d: r.taxa_30d ?? [],
    status: r.status,
    sampleArticleIds: r.sample_article_ids ?? [],
    updatedAt: r.updated_at.toISOString(),
  };
}

const ALL_HORIZONS: readonly TrendHorizonKey[] = ["1m", "6m", "1y", "2y"];
const HORIZON_BLOCK_META: Record<TrendHorizonKey, { label: string; windowLabel: string }> = {
  "1m": { label: "每月对比（1M）", windowLabel: "近 30 天 vs 前 30 天" },
  "6m": { label: "每半年对比（6M）", windowLabel: "近 6 个月 vs 前 6 个月" },
  "1y": { label: "每年对比（1Y）", windowLabel: "近 1 年 vs 前 1 年" },
  "2y": { label: "每两年对比（2Y）", windowLabel: "近 2 年 vs 前 2 年" },
};

export async function queryTrends(opts: {
  status?: string;
  source?: string;
  topic?: string;
  horizon?: string;
  limit?: number;
} = {}): Promise<TrendsResponse> {
  const limit = Math.max(1, Math.min(opts.limit ?? 60, 100));
  const status: TrendStatus | "all" =
    opts.status && (ALL_TREND_STATUSES as readonly string[]).includes(opts.status)
      ? (opts.status as TrendStatus)
      : "all";
  const source: "curated" | "discovered" | "all" =
    opts.source === "curated" || opts.source === "discovered" ? opts.source : "all";
  const horizon: TrendHorizonKey =
    opts.horizon && (ALL_HORIZONS as readonly string[]).includes(opts.horizon)
      ? (opts.horizon as TrendHorizonKey)
      : "1m";

  const [countRows, rows, baselineRows, localDateRows] = await Promise.all([
    sql<{ status: TrendStatus; n: number }[]>`
      SELECT status, count(*)::int AS n FROM evobio_research_topics GROUP BY status`,
    sql<TrendRow[]>`
      SELECT
        slug, name, name_en, source, description,
        count_7d, count_30d, count_prev90, count_90d, count_365d,
        monthly_baseline, growth_fold, growth_g, growth_g_adj, burst_score,
        independent_teams_30d, taxon_spread_30d, taxa_30d, status, sample_article_ids, updated_at
      FROM evobio_research_topics
      WHERE 1=1
        ${status !== "all" ? sql`AND status = ${status}` : sql``}
        ${source !== "all" ? sql`AND source = ${source}` : sql``}
      ORDER BY
        CASE status
          WHEN 'surging' THEN 1
          WHEN 'emerging' THEN 2
          WHEN 'growing' THEN 3
          WHEN 'single_lab_spike' THEN 4
          WHEN 'stable' THEN 5
          WHEN 'cooling' THEN 6
          ELSE 7
        END,
        growth_g_adj DESC,
        count_30d DESC,
        count_365d DESC
      LIMIT ${limit}`,
    sql<{
      topic_slug: string;
      yearly_counts: Record<string, number> | null;
      monthly_counts: Record<string, number> | null;
    }[]>`SELECT topic_slug, yearly_counts, monthly_counts FROM evobio_topic_baselines`,
    sql<{ topic_slug: string; observed_at: Date }[]>`
      SELECT topic_slug, observed_at
      FROM evobio_article_topics
      WHERE observed_at >= now() - interval '4 years'`,
  ]);

  const counts: Record<TrendStatus, number> = {
    surging: 0,
    growing: 0,
    emerging: 0,
    single_lab_spike: 0,
    stable: 0,
    cooling: 0,
    low_base: 0,
  };
  for (const c of countRows) counts[c.status] = c.n;

  const baseMap = new Map(baselineRows.map((b) => [b.topic_slug, b]));
  const localMap = new Map<string, Date[]>();
  for (const ld of localDateRows) {
    const arr = localMap.get(ld.topic_slug) ?? [];
    arr.push(ld.observed_at);
    localMap.set(ld.topic_slug, arr);
  }

  const now = new Date();
  const items: ResearchTrendItem[] = rows.map((r) => {
    const mapped = mapTrendRow(r);
    const base = baseMap.get(r.slug);
    const mh = computeMultiHorizonMetrics({
      localDates: localMap.get(r.slug) ?? [],
      baselineMonthlyCounts: base?.monthly_counts ?? null,
      baselineYearlyCounts: base?.yearly_counts ?? null,
      now,
    });
    return {
      ...mapped,
      horizons: mh.horizons,
      yearlyCounts: mh.yearlyCounts,
    };
  });

  // Sort by selected horizon growth when looking at 6M/1Y/2Y.
  if (horizon !== "1m") {
    items.sort((a, b) => {
      const ha = a.horizons?.[horizon];
      const hb = b.horizons?.[horizon];
      return (hb?.growthG ?? -99) - (ha?.growthG ?? -99) || (hb?.currentCount ?? 0) - (ha?.currentCount ?? 0);
    });
  }

  const horizonBlocks: TrendHorizonBlock[] = ALL_HORIZONS.map((hk) => {
    const topTopics = [...items]
      .filter((it) => (it.horizons?.[hk]?.currentCount ?? 0) > 0 || (it.horizons?.[hk]?.previousCount ?? 0) > 0)
      .sort((a, b) => {
        const ha = a.horizons![hk]!;
        const hb = b.horizons![hk]!;
        return hb.growthG - ha.growthG || hb.currentCount - ha.currentCount;
      })
      .slice(0, 5)
      .map((it) => {
        const h: TrendHorizonMetric = it.horizons![hk]!;
        return {
          slug: it.slug,
          name: it.name,
          status: it.status,
          currentCount: h.currentCount,
          previousCount: h.previousCount,
          growthFold: h.growthFold,
          growthPct: h.growthPct,
          growthG: h.growthG,
          dataSource: h.dataSource,
        };
      });
    return {
      horizon: hk,
      label: HORIZON_BLOCK_META[hk].label,
      windowLabel: HORIZON_BLOCK_META[hk].windowLabel,
      topTopics,
    };
  });

  const updatedAt = items.length > 0
    ? items.reduce((max, i) => (i.updatedAt > max ? i.updatedAt : max), items[0]!.updatedAt)
    : null;

  let selectedTopic: ResearchTrendItem | null = null;
  if (opts.topic) {
    const [selRow] = await sql<TrendRow[]>`
      SELECT
        slug, name, name_en, source, description,
        count_7d, count_30d, count_prev90, count_90d, count_365d,
        monthly_baseline, growth_fold, growth_g, growth_g_adj, burst_score,
        independent_teams_30d, taxon_spread_30d, taxa_30d, status, sample_article_ids, updated_at
      FROM evobio_research_topics WHERE slug = ${opts.topic}`;
    if (selRow) {
      selectedTopic = mapTrendRow(selRow);
      const base = baseMap.get(selRow.slug);
      const mh = computeMultiHorizonMetrics({
        localDates: localMap.get(selRow.slug) ?? [],
        baselineMonthlyCounts: base?.monthly_counts ?? null,
        baselineYearlyCounts: base?.yearly_counts ?? null,
        now,
      });
      selectedTopic.horizons = mh.horizons;
      selectedTopic.yearlyCounts = mh.yearlyCounts;
      const sampleRows = await sql<{
        article_id: string;
        title: string;
        url: string;
        timeline_at: Date | null;
        is_preprint: boolean;
        journal: string | null;
      }[]>`
        SELECT
          et.article_id,
          p.title,
          p.url,
          p.timeline_at,
          coalesce(m.is_preprint, false) AS is_preprint,
          m.journal
        FROM evobio_article_topics et
        JOIN publications p ON p.article_id = et.article_id
        LEFT JOIN evobio_paper_metadata m ON m.article_id = et.article_id
        WHERE et.topic_slug = ${opts.topic} AND p.visibility = 'public'
        ORDER BY et.observed_at DESC
        LIMIT 10`;
      selectedTopic.sampleArticles = sampleRows.map((s) => ({
        articleId: s.article_id,
        title: s.title,
        url: s.url,
        publishedAt: s.timeline_at?.toISOString() ?? null,
        isPreprint: s.is_preprint,
        journal: s.journal,
      }));
    }
  }

  return { status, source, horizon, horizonBlocks, selectedTopic, counts, updatedAt, items };
}

export async function queryTrendNetwork(opts: { limitNodes?: number; limitEdges?: number } = {}): Promise<TrendNetworkResponse> {
  const limitNodes = Math.max(4, Math.min(opts.limitNodes ?? 18, 40));
  const limitEdges = Math.max(4, Math.min(opts.limitEdges ?? 36, 100));

  const nodeRows = await sql<{
    slug: string;
    name: string;
    source: "curated" | "discovered";
    status: TrendStatus;
    count_30d: number;
    count_90d: number;
    growth_g_adj: number;
    taxon_spread_30d: number;
  }[]>`
    SELECT slug, name, source, status, count_30d, count_90d, growth_g_adj, taxon_spread_30d
    FROM evobio_research_topics
    ORDER BY count_90d DESC, growth_g_adj DESC, count_30d DESC
    LIMIT ${limitNodes}`;

  const nodeSet = new Set(nodeRows.map((n) => n.slug));
  const edgeRows = await sql<{
    topic_a: string;
    topic_b: string;
    weight_30d: number;
    weight_90d: number;
    weight_365d: number;
    shared_taxa: string[];
    sample_article_ids: string[];
  }[]>`
    SELECT topic_a, topic_b, weight_30d, weight_90d, weight_365d, shared_taxa, sample_article_ids
    FROM evobio_topic_cooccurrence
    ORDER BY weight_90d DESC, weight_30d DESC, weight_365d DESC
    LIMIT ${limitEdges * 2}`;

  const edges = edgeRows
    .filter((e) => nodeSet.has(e.topic_a) && nodeSet.has(e.topic_b))
    .slice(0, limitEdges)
    .map((e) => ({
      topicA: e.topic_a,
      topicB: e.topic_b,
      weight30d: e.weight_30d,
      weight90d: e.weight_90d,
      weight365d: e.weight_365d,
      sharedTaxa: e.shared_taxa ?? [],
      sampleArticleIds: e.sample_article_ids ?? [],
    }));

  // Method cross-taxon diffusion: software tools linked to studies spanning multiple taxon groups.
  const methodRows = await sql<{
    slug: string;
    name: string;
    category: string;
    repo: string | null;
    homepage: string | null;
    latest_version: string | null;
    mention_count: number;
    taxa: string[];
    topics: string[];
  }[]>`
    SELECT
      sw.slug,
      sw.name,
      sw.category,
      sw.repo,
      sw.homepage,
      sw.latest_version,
      sw.mention_count,
      coalesce(array_agg(DISTINCT et.taxon_group) FILTER (WHERE et.taxon_group IS NOT NULL AND et.taxon_group <> 'other'), '{}') AS taxa,
      coalesce(array_agg(DISTINCT t.name) FILTER (WHERE t.name IS NOT NULL), '{}') AS topics
    FROM evobio_software_packages sw
    LEFT JOIN evobio_article_topics et
      ON et.article_id = sw.latest_article_id OR et.article_id = sw.discovered_from_article_id
    LEFT JOIN evobio_research_topics t ON t.slug = et.topic_slug
    GROUP BY sw.slug, sw.name, sw.category, sw.repo, sw.homepage, sw.latest_version, sw.mention_count
    HAVING sw.mention_count > 0
       OR count(DISTINCT et.taxon_group) FILTER (WHERE et.taxon_group IS NOT NULL AND et.taxon_group <> 'other') > 0
    ORDER BY
      count(DISTINCT et.taxon_group) FILTER (WHERE et.taxon_group IS NOT NULL AND et.taxon_group <> 'other') DESC,
      sw.mention_count DESC,
      sw.name ASC
    LIMIT 12`;

  const methodDiffusion: MethodDiffusionItem[] = methodRows.map((m) => ({
    slug: m.slug,
    name: m.name,
    category: m.category,
    repo: m.repo,
    homepage: m.homepage,
    latestVersion: m.latest_version,
    mentionCount: m.mention_count,
    taxonCount: (m.taxa ?? []).length,
    taxa: m.taxa ?? [],
    topics: (m.topics ?? []).slice(0, 4),
  }));

  return {
    nodes: nodeRows.map((n) => ({
      slug: n.slug,
      name: n.name,
      source: n.source,
      status: n.status,
      count30d: n.count_30d,
      count90d: n.count_90d,
      growthGAdj: Number(n.growth_g_adj),
      taxonSpread30d: n.taxon_spread_30d,
    })),
    edges,
    methodDiffusion,
  };
}

interface LabRow {
  slug: string;
  pi_name: string;
  lab_name: string;
  institution: string;
  country: string | null;
  domain: FocalLabDomain;
  orcid: string | null;
  openalex_author_id: string | null;
  institution_ror: string | null;
  focus_areas: string[];
  relevance_to_me: string | null;
  key_tools: string[];
  works_count: number;
  cited_by_count: number;
  h_index: number | null;
  yearly_works: Record<string, number> | null;
  topic_evolution: LabEraItem[] | null;
  foundational_works: LabWorkItem[] | null;
  recent_works: LabWorkItem[] | null;
  sync_status: string;
  synced_at: Date | null;
}

function mapLabRow(r: LabRow): FocalLabItem {
  const recent = r.recent_works ?? [];
  return {
    slug: r.slug,
    piName: r.pi_name,
    labName: r.lab_name,
    institution: r.institution,
    country: r.country,
    domain: r.domain,
    orcid: r.orcid,
    openalexAuthorId: r.openalex_author_id,
    institutionRor: r.institution_ror,
    focusAreas: r.focus_areas ?? [],
    relevanceToMe: r.relevance_to_me,
    keyTools: r.key_tools ?? [],
    worksCount: r.works_count,
    citedByCount: r.cited_by_count,
    hIndex: r.h_index,
    yearlyWorks: r.yearly_works ?? {},
    syncStatus: r.sync_status,
    syncedAt: r.synced_at?.toISOString() ?? null,
    latestWork: recent[0] ?? null,
    recentWorksPreview: recent.slice(0, 3),
  };
}

const lastLabTranslateAttempt = new Map<string, number>();

export async function queryFocalLabs(opts: { domain?: string; lab?: string } = {}): Promise<FocalLabsResponse> {
  const cfg = loadFocalLabsConfig(REPO_ROOT);
  const validDomains = new Set<string>(cfg.domains.map((d) => d.key));
  const domain: FocalLabDomain | "all" = opts.domain && validDomains.has(opts.domain) ? (opts.domain as FocalLabDomain) : "all";

  const rows = await sql<LabRow[]>`
    SELECT
      slug, pi_name, lab_name, institution, country, domain, orcid, openalex_author_id,
      institution_ror, focus_areas, relevance_to_me, key_tools, works_count, cited_by_count,
      h_index, yearly_works, topic_evolution, foundational_works, recent_works, sync_status, synced_at
    FROM evobio_focal_labs
    ORDER BY cited_by_count DESC, pi_name ASC`;

  const domainCounts = new Map<FocalLabDomain, number>();
  for (const r of rows) domainCounts.set(r.domain, (domainCounts.get(r.domain) ?? 0) + 1);

  const filtered = domain === "all" ? rows : rows.filter((r) => r.domain === domain);
  let selectedLab: FocalLabDetail | null = null;
  if (opts.lab) {
    const row = rows.find((r) => r.slug === opts.lab);
    if (row) {
      const surname = (row.pi_name.split(/\s+/).filter(Boolean).pop() ?? row.pi_name).trim();
      const escRegex = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const authorFilter = surname.length <= 3
        ? sql`a.author ILIKE ${`%${row.pi_name.trim()}%`}`
        : sql`a.author ~* ${`\\m${escRegex(surname)}\\M`}`;
      const localRows = await sql<{
        article_id: string;
        title: string;
        url: string;
        timeline_at: Date | null;
        journal: string | null;
        is_preprint: boolean;
      }[]>`
        SELECT
          p.article_id,
          p.title,
          p.url,
          p.timeline_at,
          m.journal,
          coalesce(m.is_preprint, false) AS is_preprint
        FROM articles a
        JOIN publications p ON p.article_id = a.id
        LEFT JOIN evobio_paper_metadata m ON m.article_id = a.id
        LEFT JOIN evobio_paper_enrichment e ON e.article_id = a.id
        WHERE p.visibility = 'public'
          AND (
            ${authorFilter}
            OR (${row.orcid ?? null}::text IS NOT NULL AND e.corresponding_orcid = ${row.orcid ?? null})
            OR (${row.institution_ror ?? null}::text IS NOT NULL AND e.institution_ror = ${row.institution_ror ?? null})
          )
        ORDER BY p.timeline_at DESC NULLS LAST
        LIMIT 12`;

      const allWorks = [...(row.foundational_works ?? []), ...(row.recent_works ?? [])];
      const workDois = [...new Set(allWorks.map((w) => (w.doi ?? "").trim().toLowerCase().replace(/^https?:\/\/(?:dx\.)?doi\.org\//, "")).filter(Boolean))];
      const workUrls = [...new Set(allWorks.map((w) => (w.url ?? "").trim()).filter(Boolean))];
      const matchByDoi = new Map<string, { articleId: string; hasInsights: boolean }>();
      const matchByUrl = new Map<string, { articleId: string; hasInsights: boolean }>();
      if (workDois.length > 0 || workUrls.length > 0) {
        const matched = await sql<{
          article_id: string;
          doi: string | null;
          published_doi: string | null;
          preprint_doi: string | null;
          url: string;
          has_insights: boolean;
        }[]>`
          SELECT
            a.id AS article_id,
            lower(m.doi) AS doi,
            lower(m.published_doi) AS published_doi,
            lower(m.preprint_doi) AS preprint_doi,
            a.url,
            (m.insights IS NOT NULL) AS has_insights
          FROM articles a
          LEFT JOIN evobio_paper_metadata m ON m.article_id = a.id
          WHERE (${workDois.length > 0} AND (
                lower(coalesce(m.doi, '')) = ANY(${workDois}::text[])
                OR lower(coalesce(m.published_doi, '')) = ANY(${workDois}::text[])
                OR lower(coalesce(m.preprint_doi, '')) = ANY(${workDois}::text[])
              ))
             OR (${workUrls.length > 0} AND a.url = ANY(${workUrls}::text[]))`;
        for (const mr of matched) {
          const info = { articleId: mr.article_id, hasInsights: mr.has_insights };
          if (mr.doi) matchByDoi.set(mr.doi, info);
          if (mr.published_doi) matchByDoi.set(mr.published_doi, info);
          if (mr.preprint_doi) matchByDoi.set(mr.preprint_doi, info);
          if (mr.url) matchByUrl.set(mr.url, info);
        }
      }
      const enrichWork = (w: LabWorkItem): LabWorkItem => {
        const d = (w.doi ?? "").trim().toLowerCase().replace(/^https?:\/\/(?:dx\.)?doi\.org\//, "");
        const hit = (d ? matchByDoi.get(d) : undefined) ?? (w.url ? matchByUrl.get(w.url.trim()) : undefined);
        return hit ? { ...w, localArticleId: hit.articleId, hasInsights: hit.hasInsights } : w;
      };

      const hasUntranslated = [...(row.foundational_works ?? []), ...(row.recent_works ?? [])].some(
        (w) => w.title && (!w.titleZh || !w.titleZh.trim()) && !/[\u4e00-\u9fff]/.test(w.title),
      );
      if (hasUntranslated && process.env.MODEL_CALLS_ENABLED === "true") {
        const nowMs = Date.now();
        const prev = lastLabTranslateAttempt.get(row.slug) ?? 0;
        if (nowMs - prev > 10 * 60_000) {
          if (lastLabTranslateAttempt.size > 200) {
            for (const [k, ts] of lastLabTranslateAttempt) {
              if (nowMs - ts > 60 * 60_000) lastLabTranslateAttempt.delete(k);
            }
          }
          lastLabTranslateAttempt.set(row.slug, nowMs);
          void translateLabWorksTitles(row.slug, 1).catch(() => {});
        }
      }

      selectedLab = {
        ...mapLabRow(row),
        topicEvolution: row.topic_evolution ?? [],
        foundationalWorks: (row.foundational_works ?? []).map(enrichWork),
        recentWorks: (row.recent_works ?? []).map(enrichWork),
        localArticles: localRows.map((a) => ({
          articleId: a.article_id,
          title: a.title,
          url: a.url,
          publishedAt: a.timeline_at?.toISOString() ?? null,
          journal: a.journal,
          isPreprint: a.is_preprint,
        })),
      };
    }
  }

  return {
    domain,
    domains: cfg.domains.map((d) => ({ key: d.key, label: d.label, count: domainCounts.get(d.key) ?? 0 })),
    selectedLab,
    items: filtered.map(mapLabRow),
  };
}

export async function queryCardBadges(ids: readonly string[]): Promise<{ badges: Record<string, CardScholarlyBadge> }> {
  const uniqueIds = [...new Set(ids.map((s) => s.trim()).filter((s) => /^[A-Za-z0-9._:-]{1,120}$/.test(s)))].slice(0, 100);
  if (uniqueIds.length === 0) return { badges: {} };

  const rows = await sql<{
    article_id: string;
    journal: string | null;
    version_status: string | null;
    is_preprint: boolean | null;
    doi: string | null;
    relevance_score: number | null;
    strategy: RelevanceStrategy | null;
    has_code: boolean;
    has_data: boolean;
    cited_by_count: number | null;
    feedback_label: string | null;
    feedback_note: string | null;
    image_url: string | null;
    raw_title: string | null;
    pub_title: string | null;
    pub_original_title: string | null;
  }[]>`
    SELECT
      u.article_id,
      m.journal,
      m.version_status,
      m.is_preprint,
      m.doi,
      r.relevance_score,
      r.strategy,
      EXISTS(
        SELECT 1 FROM evobio_software_packages s
        WHERE s.latest_article_id = u.article_id OR s.discovered_from_article_id = u.article_id
      ) AS has_code,
      EXISTS(SELECT 1 FROM evobio_data_resources d WHERE d.article_id = u.article_id) AS has_data,
      e.cited_by_count,
      f.label AS feedback_label,
      f.note AS feedback_note,
      m.image_url,
      a.title AS raw_title,
      p.title AS pub_title,
      p.original_title AS pub_original_title
    FROM unnest(${uniqueIds}::text[]) AS u(article_id)
    LEFT JOIN articles a ON a.id = u.article_id
    LEFT JOIN publications p ON p.article_id = u.article_id
    LEFT JOIN evobio_paper_metadata m ON m.article_id = u.article_id
    LEFT JOIN evobio_research_relevance r ON r.article_id = u.article_id
    LEFT JOIN evobio_paper_enrichment e ON e.article_id = u.article_id
    LEFT JOIN evobio_reading_feedback f ON f.article_id = u.article_id
    WHERE m.article_id IS NOT NULL
       OR f.label IS NOT NULL
       OR p.original_title IS NOT NULL
       OR (a.title IS NOT NULL AND p.title IS NOT NULL AND lower(btrim(a.title)) <> lower(btrim(p.title)))`;

  const badges: Record<string, CardScholarlyBadge> = {};
  for (const r of rows) {
    badges[r.article_id] = {
      journal: r.journal,
      versionStatus: r.version_status ?? "unknown",
      isPreprint: Boolean(r.is_preprint),
      doi: r.doi,
      relevanceScore: r.relevance_score,
      strategy: r.strategy,
      hasCode: r.has_code,
      hasData: r.has_data,
      citedByCount: r.cited_by_count,
      feedbackLabel: (r.feedback_label as FeedbackLabel | null) ?? null,
      feedbackNote: r.feedback_note ?? null,
      imageUrl: r.image_url ?? null,
      originalTitle:
        r.pub_original_title?.trim()
        || (r.raw_title && r.pub_title && r.raw_title.trim().toLowerCase() !== r.pub_title.trim().toLowerCase()
          ? r.raw_title.trim()
          : null),
    };
  }
  return { badges };
}
