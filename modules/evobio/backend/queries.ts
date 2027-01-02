// Read-only queries for EvoBioRadar V2.0 public pages, API endpoints and MCP tools.
import { readFileSync } from "node:fs";
import path from "node:path";
import { REPO_ROOT } from "@aihot/backend/config";
import { sql } from "@aihot/backend/db";
import { TOPICS } from "@aihot/backend/publication/topics";
import { loadPersonalProfile, loadWatchlistConfig } from "./extractors.ts";
import { listGithubStarAccounts } from "./github-stars.ts";
import { computePiOverlapWithProfile, extractCorrespondingAuthorName, inferLabDomainFromTopics, loadFocalLabsConfig, matchArticleToPi } from "./labs-math.ts";
import { makePiWorkBookmarkId } from "../shared/labs-id.ts";
import { classifyCocoonSignal, computeMultiHorizonMetrics } from "./trends-math.ts";
import { MACRO_FIELD_BASELINE_SLUG } from "./trends-baseline.ts";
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
  LabMatchedTool,
  LabWorkItem,
  MatchedPiBadge,
  MethodDiffusionItem,
  MyResearchResponse,
  PaperVersionsResponse,
  RecommendedPiCandidate,
  RelevanceStrategy,
  ResearchInsights,
  ResearchNoteItem,
  ResearchTrendItem,
  SoftwareListResponse,
  TrendHorizonBlock,
  TrendHorizonKey,
  TrendHorizonMetric,
  TrendNetworkResponse,
  TrendRollingCounts,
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

function isMissingSoftwareV925ColError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const code = (err as { code?: unknown }).code;
  const msg = err instanceof Error ? err.message : String(err);
  return code === "42703" || /column .*(github_stars|language|discovery_source|pushed_at).* does not exist/i.test(msg);
}

const CORE_DOMAIN_SOFTWARE_RE = /assembly|hifi|t2t|hi-?c|scaffolding|synteny|comparative|phylogen|evolution|transpos|repeat|te\b|sex|single[- ]cell|scrna|spatial|pangenome|salmon|teleost|fish|aquaculture|polyploid|wgd|dsuite|orthofinder|hyphy|iq-?tree|hifiasm|verkko|minimap|yahs|haphic|hite|syri|slim|scanpy|bcftools/i;

function isSoftwareCoreDomain(row: { category: string; name: string; description: string | null; description_zh: string | null }): boolean {
  if (row.category === "general_tools") return false;
  if (["comparative_genomics", "phylogenetics", "population_evolution", "repeats_te", "single_cell"].includes(row.category)) {
    return true;
  }
  return CORE_DOMAIN_SOFTWARE_RE.test(`${row.name} ${row.description ?? ""} ${row.description_zh ?? ""}`);
}

export async function querySoftware(opts: {
  mode?: string;
  category?: string;
  q?: string;
  sort?: string;
  coreOnly?: boolean;
  limit?: number;
  offset?: number;
} = {}): Promise<SoftwareListResponse> {
  const mode = (
    opts.mode === "discovered"
    || opts.mode === "github_stars"
    || opts.mode === "github_top"
    || opts.mode === "recent_releases"
    || opts.mode === "all"
  ) ? opts.mode : "watched";
  const category = opts.category && opts.category !== "all" ? opts.category : "all";
  const sort = opts.sort === "stars" || opts.sort === "mentions" ? opts.sort : "release";
  const keyword = opts.q?.trim() ? `%${opts.q.trim()}%` : null;
  const limit = Math.max(1, Math.min(opts.limit ?? 48, 200));
  const safeOffset = Math.max(0, Math.min(Math.floor(opts.offset ?? 0), 20_000));
  const cfg = loadWatchlistConfig(REPO_ROOT);
  const archivedSwIds = (
    await sql<{ entity_id: string }[]>`
      SELECT entity_id FROM evobio_archive_entries WHERE entity_type = 'software' AND restored_at IS NULL`.catch(() => [])
  ).map((r) => r.entity_id);
  const notArchivedSwCond = archivedSwIds.length > 0 ? sql`AND NOT (slug = ANY(${archivedSwIds}::text[]))` : sql``;

  type SwRow = {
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
    github_stars: number | null;
    language: string | null;
    discovery_source: string | null;
    pushed_at: Date | null;
  };

  const mapSwRow = (r: SwRow) => ({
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
    githubStars: r.github_stars ?? null,
    language: r.language ?? null,
    discoverySource: r.discovery_source ?? (r.watched ? "watchlist" : "discovered"),
    pushedAt: r.pushed_at?.toISOString() ?? null,
    isCoreDomain: isSoftwareCoreDomain(r),
  });

  const runModern = async () => {
    const modeCond =
      mode === "watched"
        ? sql`AND watched = true`
        : mode === "recent_releases"
          ? sql`AND latest_release_at >= now() - interval '30 days'`
          : mode === "github_top"
            ? sql`AND (discovery_source = 'github_curated' OR coalesce(github_stars, 0) >= 80)`
            : mode === "github_stars"
              ? sql`AND cardinality(starred_by) > 0`
              : mode === "discovered"
                ? sql`AND watched = false AND discovery_source <> 'github_curated'`
                : sql``;
    const orderClause =
      sort === "stars" || mode === "github_top"
        ? sql`coalesce(github_stars, 0) DESC, watched DESC, latest_release_at DESC NULLS LAST, name ASC`
        : sort === "mentions"
          ? sql`mention_count DESC, watched DESC, coalesce(github_stars, 0) DESC, name ASC`
          : sql`latest_release_at DESC NULLS LAST, watched DESC, coalesce(github_stars, 0) DESC, mention_count DESC, name ASC`;

    const [modeCountsRows, recentRows, filteredRows, totalRows] = await Promise.all([
      sql<{
        watched: number;
        recent_releases: number;
        github_top: number;
        github_stars: number;
        discovered: number;
        all: number;
      }[]>`
        SELECT
          count(*) FILTER (WHERE watched = true)::int AS watched,
          count(*) FILTER (WHERE latest_release_at >= now() - interval '30 days')::int AS recent_releases,
          count(*) FILTER (WHERE discovery_source = 'github_curated' OR coalesce(github_stars, 0) >= 80)::int AS github_top,
          count(*) FILTER (WHERE cardinality(starred_by) > 0)::int AS github_stars,
          count(*) FILTER (WHERE watched = false AND discovery_source <> 'github_curated')::int AS discovered,
          count(*)::int AS all
        FROM evobio_software_packages
        WHERE 1=1 ${notArchivedSwCond}`,
      sql<SwRow[]>`
        SELECT
          slug, name, category, repo, homepage, ecosystem, description, description_zh, watched, source_id,
          latest_version, latest_release_at, latest_release_url, latest_release_summary, latest_release_summary_zh,
          latest_article_id, discovered_from_article_id, mention_count, starred_by,
          github_stars, language, discovery_source, pushed_at
        FROM evobio_software_packages
        WHERE latest_release_at >= now() - interval '30 days'
          ${notArchivedSwCond}
        ORDER BY latest_release_at DESC
        LIMIT 6`,
      sql<SwRow[]>`
        SELECT
          slug, name, category, repo, homepage, ecosystem, description, description_zh, watched, source_id,
          latest_version, latest_release_at, latest_release_url, latest_release_summary, latest_release_summary_zh,
          latest_article_id, discovered_from_article_id, mention_count, starred_by,
          github_stars, language, discovery_source, pushed_at
        FROM evobio_software_packages
        WHERE 1=1
          ${notArchivedSwCond}
          ${modeCond}
          ${category !== "all" ? sql`AND category = ${category}` : sql``}
          ${keyword ? sql`AND (name ILIKE ${keyword} OR coalesce(repo, '') ILIKE ${keyword} OR coalesce(description, '') ILIKE ${keyword} OR coalesce(description_zh, '') ILIKE ${keyword})` : sql``}
        ORDER BY ${orderClause}
        LIMIT ${opts.coreOnly ? 200 : limit}
        OFFSET ${opts.coreOnly ? 0 : safeOffset}`,
      sql<{ n: number }[]>`
        SELECT count(*)::int AS n
        FROM evobio_software_packages
        WHERE 1=1
          ${notArchivedSwCond}
          ${modeCond}
          ${category !== "all" ? sql`AND category = ${category}` : sql``}
          ${keyword ? sql`AND (name ILIKE ${keyword} OR coalesce(repo, '') ILIKE ${keyword} OR coalesce(description, '') ILIKE ${keyword} OR coalesce(description_zh, '') ILIKE ${keyword})` : sql``}`,
    ]);
    return {
      counts: modeCountsRows[0] ?? { watched: 0, recent_releases: 0, github_top: 0, github_stars: 0, discovered: 0, all: 0 },
      recentRows: [...recentRows],
      rows: [...filteredRows],
      total: totalRows[0]?.n ?? 0,
    };
  };

  let bundle: Awaited<ReturnType<typeof runModern>>;
  try {
    bundle = await runModern();
  } catch (err) {
    if (!isMissingSoftwareV925ColError(err)) throw err;
    const legacyModeCond =
      mode === "watched"
        ? sql`AND watched = true`
        : mode === "recent_releases"
          ? sql`AND latest_release_at >= now() - interval '30 days'`
          : mode === "github_stars"
            ? sql`AND cardinality(starred_by) > 0`
            : mode === "discovered"
              ? sql`AND watched = false`
              : sql``;
    const [countRows, rows, recentLegacy] = await Promise.all([
      sql<{ n: number }[]>`
        SELECT count(*)::int AS n FROM evobio_software_packages WHERE 1=1 ${legacyModeCond} ${category !== "all" ? sql`AND category = ${category}` : sql``}`,
      sql<Omit<SwRow, "github_stars" | "language" | "discovery_source" | "pushed_at">[]>`
        SELECT
          slug, name, category, repo, homepage, ecosystem, description, description_zh, watched, source_id,
          latest_version, latest_release_at, latest_release_url, latest_release_summary, latest_release_summary_zh,
          latest_article_id, discovered_from_article_id, mention_count, starred_by
        FROM evobio_software_packages
        WHERE 1=1
          ${legacyModeCond}
          ${category !== "all" ? sql`AND category = ${category}` : sql``}
          ${keyword ? sql`AND (name ILIKE ${keyword} OR coalesce(repo, '') ILIKE ${keyword} OR coalesce(description, '') ILIKE ${keyword} OR coalesce(description_zh, '') ILIKE ${keyword})` : sql``}
        ORDER BY watched DESC, latest_release_at DESC NULLS LAST, mention_count DESC, name ASC
        LIMIT ${limit} OFFSET ${safeOffset}`,
      sql<Omit<SwRow, "github_stars" | "language" | "discovery_source" | "pushed_at">[]>`
        SELECT
          slug, name, category, repo, homepage, ecosystem, description, description_zh, watched, source_id,
          latest_version, latest_release_at, latest_release_url, latest_release_summary, latest_release_summary_zh,
          latest_article_id, discovered_from_article_id, mention_count, starred_by
        FROM evobio_software_packages
        WHERE latest_release_at >= now() - interval '30 days'
        ORDER BY latest_release_at DESC LIMIT 6`,
    ]);
    const decorate = (r: Omit<SwRow, "github_stars" | "language" | "discovery_source" | "pushed_at">): SwRow => ({
      ...r, github_stars: null, language: null, discovery_source: r.watched ? "watchlist" : "discovered", pushed_at: null,
    });
    const tot = countRows[0]?.n ?? 0;
    bundle = {
      counts: { watched: mode === "watched" ? tot : 0, recent_releases: recentLegacy.length, github_top: 0, github_stars: mode === "github_stars" ? tot : 0, discovered: mode === "discovered" ? tot : 0, all: tot },
      recentRows: recentLegacy.map(decorate),
      rows: rows.map(decorate),
      total: tot,
    };
  }

  let mappedRows = bundle.rows.map(mapSwRow);
  let total = bundle.total;
  if (opts.coreOnly) {
    const core = mappedRows.filter((x) => x.isCoreDomain);
    total = core.length;
    mappedRows = core.slice(safeOffset, safeOffset + limit);
  }

  const githubAccounts = await listGithubStarAccounts().catch(() => []);

  return {
    mode,
    category,
    categories: [...cfg.categories, { key: "general_tools", label: "通用与效率工具" }, { key: "discovered", label: "论文新发现" }],
    githubAccounts,
    counts: bundle.counts,
    recentReleases: bundle.recentRows.map(mapSwRow),
    total,
    limit,
    offset: safeOffset,
    hasMore: safeOffset + mappedRows.length < total,
    items: mappedRows,
  };
}

export async function queryDataResources(opts: {
  repository?: string;
  taxon?: string;
  type?: string;
  q?: string;
  focusOnly?: boolean;
  sort?: string;
  limit?: number;
  offset?: number;
} = {}): Promise<DataResourcesResponse> {
  const repository = opts.repository && opts.repository !== "all" ? opts.repository : "all";
  const taxon = opts.taxon && opts.taxon !== "all" ? opts.taxon : "all";
  const resourceType = opts.type && opts.type !== "all" ? opts.type : "all";
  const keyword = opts.q?.trim() ? `%${opts.q.trim()}%` : null;
  const focusOnly = Boolean(opts.focusOnly);
  const sort = opts.sort === "relevance" ? "relevance" : "recent";
  const limit = Math.max(1, Math.min(opts.limit ?? 36, 200));
  const safeOffset = Math.max(0, Math.min(Math.floor(opts.offset ?? 0), 20_000));
  const archivedDsIds = (
    await sql<{ entity_id: string }[]>`
      SELECT entity_id FROM evobio_archive_entries WHERE entity_type = 'dataset' AND restored_at IS NULL`.catch(() => [])
  ).map((r) => r.entity_id);
  const notArchivedDsCond = archivedDsIds.length > 0 ? sql`AND NOT (d.id = ANY(${archivedDsIds}::text[]))` : sql``;

  const focusCond = focusOnly
    ? sql`AND (d.taxon_group = 'fish_aquatic' OR coalesce(rr.relevance_score, 0) >= 60)`
    : sql``;
  const searchCond = keyword
    ? sql`AND (d.title ILIKE ${keyword} OR coalesce(d.title_zh, '') ILIKE ${keyword} OR coalesce(d.accession, '') ILIKE ${keyword} OR coalesce(d.organism, '') ILIKE ${keyword} OR coalesce(d.summary, '') ILIKE ${keyword})`
    : sql``;
  const orderClause = sort === "relevance"
    ? sql`coalesce(rr.relevance_score, 0) DESC, (CASE WHEN d.taxon_group = 'fish_aquatic' THEN 1 ELSE 0 END) DESC, coalesce(d.published_at, d.first_seen_at) DESC`
    : sql`coalesce(d.published_at, d.first_seen_at) DESC`;

  const [countRows, summaryRows, repoRows, typeRows, rows] = await Promise.all([
    sql<{ n: number }[]>`
      SELECT count(*)::int AS n
      FROM evobio_data_resources d
      LEFT JOIN publications p ON p.article_id = d.article_id
      LEFT JOIN evobio_research_relevance rr ON rr.article_id = d.article_id
      WHERE (d.article_id IS NULL OR p.visibility IS NULL OR p.visibility = 'public')
        ${notArchivedDsCond}
        ${repository !== "all" ? sql`AND d.repository = ${repository}` : sql``}
        ${taxon !== "all" ? sql`AND d.taxon_group = ${taxon}` : sql``}
        ${resourceType !== "all" ? sql`AND d.resource_type = ${resourceType}` : sql``}
        ${focusCond}
        ${searchCond}`,
    sql<{ total: number; focus: number }[]>`
      SELECT
        count(*)::int AS total,
        count(*) FILTER (WHERE d.taxon_group = 'fish_aquatic' OR coalesce(rr.relevance_score, 0) >= 60)::int AS focus
      FROM evobio_data_resources d
      LEFT JOIN publications p ON p.article_id = d.article_id
      LEFT JOIN evobio_research_relevance rr ON rr.article_id = d.article_id
      WHERE (d.article_id IS NULL OR p.visibility IS NULL OR p.visibility = 'public')
        ${notArchivedDsCond}`,
    sql<{ repository: string; n: number }[]>`
      SELECT d.repository, count(*)::int AS n
      FROM evobio_data_resources d
      LEFT JOIN publications p ON p.article_id = d.article_id
      WHERE (d.article_id IS NULL OR p.visibility IS NULL OR p.visibility = 'public')
        ${notArchivedDsCond}
      GROUP BY d.repository`,
    sql<{ resource_type: string; n: number }[]>`
      SELECT d.resource_type, count(*)::int AS n
      FROM evobio_data_resources d
      LEFT JOIN publications p ON p.article_id = d.article_id
      WHERE (d.article_id IS NULL OR p.visibility IS NULL OR p.visibility = 'public')
        ${notArchivedDsCond}
      GROUP BY d.resource_type`,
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
      relevance_score: number | null;
      scientific_score: number | null;
      article_title: string | null;
    }[]>`
      SELECT
        d.id,
        CASE WHEN p.visibility = 'public' THEN p.article_id ELSE NULL END AS article_id,
        d.accession, d.repository, d.resource_type, d.title, d.title_zh,
        d.organism, d.taxon_group, d.url, d.summary, d.relevance_note, d.published_at, d.first_seen_at,
        rr.relevance_score, rr.scientific_score,
        CASE WHEN p.visibility = 'public' THEN p.title ELSE NULL END AS article_title
      FROM evobio_data_resources d
      LEFT JOIN publications p ON p.article_id = d.article_id
      LEFT JOIN evobio_research_relevance rr ON rr.article_id = d.article_id
      WHERE (d.article_id IS NULL OR p.visibility IS NULL OR p.visibility = 'public')
        ${notArchivedDsCond}
        ${repository !== "all" ? sql`AND d.repository = ${repository}` : sql``}
        ${taxon !== "all" ? sql`AND d.taxon_group = ${taxon}` : sql``}
        ${resourceType !== "all" ? sql`AND d.resource_type = ${resourceType}` : sql``}
        ${focusCond}
        ${searchCond}
      ORDER BY ${orderClause}
      LIMIT ${limit}
      OFFSET ${safeOffset}`,
  ]);

  const total = countRows[0]?.n ?? 0;
  const byRepo: Record<string, number> = {};
  for (const r of repoRows) byRepo[r.repository] = r.n;
  const byType: Record<string, number> = {};
  for (const t of typeRows) byType[t.resource_type] = t.n;

  return {
    repository,
    taxon,
    resourceType,
    counts: {
      total: summaryRows[0]?.total ?? total,
      focus: summaryRows[0]?.focus ?? 0,
      byRepo,
      byType,
    },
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
      relevanceScore: r.relevance_score ?? null,
      scientificScore: r.scientific_score ?? null,
      articleTitle: r.article_title ?? null,
    })),
  };
}

export async function queryPaperVersions(opts: {
  status?: string;
  q?: string;
  focusOnly?: boolean;
  sort?: string;
  limit?: number;
  offset?: number;
  includePrivate?: boolean;
} = {}): Promise<PaperVersionsResponse> {
  const includePrivate = opts.includePrivate ?? (process.env.EVOBIO_WRITE_PROTECT !== "true");
  const status = opts.status || "all";
  const keyword = opts.q?.trim() ? `%${opts.q.trim()}%` : null;
  const focusOnly = Boolean(opts.focusOnly);
  const sort = opts.sort === "upgrade" || opts.sort === "score" ? opts.sort : "recent";
  const limit = Math.max(1, Math.min(opts.limit ?? 36, 200));
  const safeOffset = Math.max(0, Math.min(Math.floor(opts.offset ?? 0), 20_000));

  const [countRows, insCountRow, radarRow] = await Promise.all([
    sql<{ version_status: string; n: number }[]>`
      SELECT m.version_status, count(*)::int AS n
      FROM evobio_paper_metadata m
      JOIN publications p ON p.article_id = m.article_id
      WHERE p.visibility = 'public'
        AND m.version_status IN ('preprint_only', 'published', 'preprint_and_published')
      GROUP BY m.version_status`,
    sql<{ n: number }[]>`
      SELECT count(*)::int AS n FROM evobio_paper_metadata m
      JOIN publications p ON p.article_id = m.article_id
      WHERE p.visibility = 'public' AND m.insights IS NOT NULL`,
    sql<{
      upgraded_recent_30d: number;
      starred_upgraded: number;
      avg_lag_days: number | null;
      tracked_preprints: number;
    }[]>`
      SELECT
        count(*) FILTER (WHERE m.version_status = 'preprint_and_published' AND coalesce(m.online_date, m.first_seen_at::date) >= current_date - 30)::int AS upgraded_recent_30d,
        ${includePrivate
          ? sql`count(*) FILTER (WHERE m.version_status = 'preprint_and_published' AND (bm.article_id IS NOT NULL OR fb.label IN ('must_read', 'useful')))::int`
          : sql`0::int`} AS starred_upgraded,
        round(avg(m.online_date - m.preprint_date) FILTER (WHERE m.version_status = 'preprint_and_published' AND m.online_date IS NOT NULL AND m.preprint_date IS NOT NULL AND m.online_date >= m.preprint_date))::int AS avg_lag_days,
        count(*) FILTER (WHERE m.version_status = 'preprint_only')::int AS tracked_preprints
      FROM evobio_paper_metadata m
      JOIN publications p ON p.article_id = m.article_id
      ${includePrivate ? sql`LEFT JOIN evobio_bookmarks bm ON bm.article_id = m.article_id LEFT JOIN evobio_reading_feedback fb ON fb.article_id = m.article_id` : sql``}
      WHERE p.visibility = 'public'`,
  ]);

  const counts: Record<string, number> = { preprint_only: 0, published: 0, preprint_and_published: 0, with_insights: insCountRow[0]?.n ?? 0 };
  for (const c of countRows) counts[c.version_status] = c.n;

  const statusCond = status === "with_insights"
    ? sql`AND m.insights IS NOT NULL`
    : status !== "all"
      ? sql`AND m.version_status = ${status}`
      : sql``;
  const focusCond = focusOnly
    ? includePrivate
      ? sql`AND (bm.article_id IS NOT NULL OR fb.label IN ('must_read', 'useful') OR coalesce(rr.relevance_score, 0) >= 65)`
      : sql`AND coalesce(rr.scientific_score, p.score, 0) >= 84`
    : sql``;
  const searchCond = keyword
    ? sql`AND (p.title ILIKE ${keyword} OR coalesce(p.original_title, '') ILIKE ${keyword} OR coalesce(m.doi, '') ILIKE ${keyword} OR coalesce(m.journal, '') ILIKE ${keyword})`
    : sql``;
  const orderClause = sort === "upgrade"
    ? sql`(CASE WHEN m.version_status = 'preprint_and_published' THEN 0 ELSE 1 END) ASC, coalesce(m.online_date, m.first_seen_at::date) DESC, m.first_seen_at DESC`
    : sort === "score"
      ? includePrivate
        ? sql`coalesce(rr.relevance_score, 0) + coalesce(rr.scientific_score, 0) DESC, m.first_seen_at DESC`
        : sql`coalesce(rr.scientific_score, p.score, 0) DESC, m.first_seen_at DESC`
      : sql`m.first_seen_at DESC`;

  const [filteredTotalRow, rows] = await Promise.all([
    sql<{ n: number }[]>`
      SELECT count(*)::int AS n
      FROM evobio_paper_metadata m
      JOIN publications p ON p.article_id = m.article_id
      LEFT JOIN evobio_research_relevance rr ON rr.article_id = m.article_id
      ${includePrivate ? sql`LEFT JOIN evobio_bookmarks bm ON bm.article_id = m.article_id LEFT JOIN evobio_reading_feedback fb ON fb.article_id = m.article_id` : sql``}
      WHERE p.visibility = 'public'
        AND m.version_status IN ('preprint_only', 'published', 'preprint_and_published')
        ${statusCond}
        ${focusCond}
        ${searchCond}`,
    sql<{
      article_id: string;
      title: string;
      original_title: string | null;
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
      scientific_score: number | null;
      relevance_score: number | null;
      is_starred: boolean;
      feedback_label: string | null;
      feedback_note: string | null;
      lag_days: number | null;
    }[]>`
      SELECT
        m.article_id,
        p.title,
        p.original_title,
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
        (m.insights IS NOT NULL) AS has_insights,
        coalesce(rr.scientific_score, p.score) AS scientific_score,
        ${includePrivate ? sql`rr.relevance_score` : sql`NULL::int`} AS relevance_score,
        ${includePrivate ? sql`(bm.article_id IS NOT NULL)` : sql`false`} AS is_starred,
        ${includePrivate ? sql`fb.label` : sql`NULL::text`} AS feedback_label,
        ${includePrivate ? sql`fb.note` : sql`NULL::text`} AS feedback_note,
        CASE WHEN m.online_date IS NOT NULL AND m.preprint_date IS NOT NULL AND m.online_date >= m.preprint_date
          THEN (m.online_date - m.preprint_date)::int ELSE NULL END AS lag_days
      FROM evobio_paper_metadata m
      JOIN publications p ON p.article_id = m.article_id
      JOIN sources s ON s.id = p.source_id
      LEFT JOIN publications lp ON lp.article_id = m.linked_article_id AND lp.visibility = 'public'
      LEFT JOIN evobio_research_relevance rr ON rr.article_id = m.article_id
      ${includePrivate ? sql`LEFT JOIN evobio_bookmarks bm ON bm.article_id = m.article_id LEFT JOIN evobio_reading_feedback fb ON fb.article_id = m.article_id` : sql``}
      WHERE p.visibility = 'public'
        AND m.version_status IN ('preprint_only', 'published', 'preprint_and_published')
        ${statusCond}
        ${focusCond}
        ${searchCond}
      ORDER BY ${orderClause}
      LIMIT ${limit}
      OFFSET ${safeOffset}`,
  ]);

  const total = filteredTotalRow[0]?.n ?? 0;
  const rd = radarRow[0];

  return {
    status,
    counts,
    radar: {
      upgradedRecent30d: rd?.upgraded_recent_30d ?? 0,
      starredUpgraded: rd?.starred_upgraded ?? 0,
      avgLagDays: rd?.avg_lag_days ?? null,
      trackedPreprints: rd?.tracked_preprints ?? 0,
    },
    total,
    limit,
    offset: safeOffset,
    hasMore: safeOffset + rows.length < total,
    items: rows.map((r) => ({
      articleId: r.article_id,
      title: r.title,
      originalTitle: r.original_title ?? null,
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
      scientificScore: r.scientific_score ?? null,
      relevanceScore: r.relevance_score ?? null,
      isStarred: Boolean(r.is_starred),
      feedbackLabel: (r.feedback_label as FeedbackLabel | null) ?? null,
      feedbackNote: r.feedback_note ?? null,
      lagDays: r.lag_days ?? null,
    })),
  };
}

export async function queryItemIntelligence(
  articleId: string,
  opts?: { includePrivate?: boolean },
): Promise<ItemIntelligenceResponse | null> {
  const includePrivate = opts?.includePrivate ?? (process.env.EVOBIO_WRITE_PROTECT !== "true");
  const [pub] = await sql<{ article_id: string }[]>`
    SELECT article_id FROM publications WHERE article_id = ${articleId} AND visibility = 'public'`;
  if (!pub) return null;

  const [[meta], [rel], software, dataResources, topics, [enrichment], [feedback], [bmRow], [artAuthorRow], noteRows, piMatchers] = await Promise.all([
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
    includePrivate
      ? sql<{
          relevance_score: number; scientific_score: number | null; strategy: RelevanceStrategy;
          matched_topics: string[]; cross_domain_bridge: string | null; connection_note: string | null; profile_version: string;
        }[]>`
          SELECT relevance_score, scientific_score, strategy, matched_topics, cross_domain_bridge, connection_note, profile_version
          FROM evobio_research_relevance WHERE article_id = ${articleId}`
      : Promise.resolve([]),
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
    includePrivate
      ? sql<{ label: FeedbackLabel; gold_decision: GoldDecision; note: string | null; updated_at: Date }[]>`
          SELECT label, gold_decision, note, updated_at
          FROM evobio_reading_feedback WHERE article_id = ${articleId}`
      : Promise.resolve([]),
    includePrivate
      ? sql<{ note: string | null }[]>`
          SELECT note FROM evobio_bookmarks WHERE article_id = ${articleId} LIMIT 1`.catch(() => [])
      : Promise.resolve([]),
    sql<{ author: string | null }[]>`
      SELECT author FROM articles WHERE id = ${articleId} LIMIT 1`.catch(() => []),
    includePrivate
      ? sql<{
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
          LIMIT 30`
      : Promise.resolve([]),
    loadActivePiMatchers().catch(() => []),
  ]);

  const matchedPis = matchPisForArticle(
    { author: artAuthorRow?.author ?? null, correspondingOrcid: enrichment?.corresponding_orcid ?? null, doi: meta?.doi ?? meta?.published_doi ?? meta?.preprint_doi ?? null },
    piMatchers,
  );
  const bookmarkNote = bmRow?.note && bmRow.note.trim() ? bmRow.note.trim() : null;
  if (!meta && !rel && software.length === 0 && dataResources.length === 0 && topics.length === 0 && !enrichment && !feedback && !bookmarkNote && noteRows.length === 0 && matchedPis.length === 0) return null;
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
    software: software.map((s) => ({
      slug: s.slug,
      name: s.name,
      repo: s.repo,
      homepage: s.homepage,
      latestVersion: s.latest_version,
      watched: s.watched,
    })),
    dataResources: dataResources.map((d) => ({
      id: d.id,
      accession: d.accession,
      repository: d.repository,
      resourceType: d.resource_type,
      url: d.url,
      organism: d.organism,
    })),
    topics: [...topics],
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
          note: feedback.note ?? bookmarkNote,
          updatedAt: feedback.updated_at.toISOString(),
        }
      : null,
    bookmarkNote,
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
    matchedPis,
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
  "1m": { label: "每月对比（1M）", windowLabel: "近 30 天 vs 前 90 天月均" },
  "6m": { label: "每半年对比（6M）", windowLabel: "近 6 个月 vs 前 6 个月" },
  "1y": { label: "每年对比（1Y）", windowLabel: "近 1 年 vs 前 1 年" },
  "2y": { label: "每两年对比（2Y）", windowLabel: "近 2 年 vs 前 2 年" },
};

const TREND_DAILY_CACHE_TTL_MS = 180_000;
interface TrendDailyBundle {
  map: Map<string, Array<{ day: string; count: number }>>;
  earliestMs: number | null;
}
let trendDailyCache: { at: number; bundle: TrendDailyBundle } | null = null;
let trendDailyInflight: Promise<TrendDailyBundle> | null = null;

async function loadTrendDailyCountsMap(): Promise<TrendDailyBundle> {
  const now = Date.now();
  if (trendDailyCache && now - trendDailyCache.at < TREND_DAILY_CACHE_TTL_MS) return trendDailyCache.bundle;
  if (!trendDailyInflight) {
    trendDailyInflight = sql<{ topic_slug: string; day: string; n: number }[]>`
      SELECT
        topic_slug,
        ((observed_at AT TIME ZONE 'UTC')::date)::text AS day,
        count(*)::int AS n
      FROM evobio_article_topics
      WHERE observed_at >= now() - interval '4 years'
      GROUP BY 1, 2`
      .then((rows) => {
        const map = new Map<string, Array<{ day: string; count: number }>>();
        let earliestMs: number | null = null;
        for (const r of rows) {
          const arr = map.get(r.topic_slug) ?? [];
          arr.push({ day: r.day, count: r.n });
          map.set(r.topic_slug, arr);
          const ms = Date.parse(`${r.day.slice(0, 10)}T00:00:00Z`);
          if (Number.isFinite(ms) && (earliestMs === null || ms < earliestMs)) {
            earliestMs = ms;
          }
        }
        const bundle: TrendDailyBundle = { map, earliestMs };
        trendDailyCache = { at: Date.now(), bundle };
        return bundle;
      })
      .finally(() => {
        trendDailyInflight = null;
      });
  }
  return trendDailyInflight;
}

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
      period_metrics: { rolling?: TrendRollingCounts | null } | null;
    }[]>`SELECT topic_slug, yearly_counts, monthly_counts, period_metrics FROM evobio_topic_baselines`,
    loadTrendDailyCountsMap(),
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
  const macroRolling = baseMap.get(MACRO_FIELD_BASELINE_SLUG)?.period_metrics?.rolling ?? null;

  const now = new Date();
  const items: ResearchTrendItem[] = rows.map((r) => {
    const mapped = mapTrendRow(r);
    const base = baseMap.get(r.slug);
    const rolling = base?.period_metrics?.rolling ?? null;
    const mh = computeMultiHorizonMetrics({
      localDailyCounts: localDateRows.map.get(r.slug) ?? [],
      baselineMonthlyCounts: base?.monthly_counts ?? null,
      baselineYearlyCounts: base?.yearly_counts ?? null,
      baselineRollingCounts: rolling,
      corpusEarliestMs: localDateRows.earliestMs,
      now,
    });
    const cocoon = classifyCocoonSignal({
      localCount30d: mapped.count30d,
      localGAdj: mapped.growthGAdj,
      globalRolling: rolling,
      macroFieldRolling: macroRolling,
    });
    return {
      ...mapped,
      horizons: mh.horizons,
      localHorizons: mh.localHorizons,
      globalHorizons: mh.globalHorizons,
      cocoon,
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
      const rolling = base?.period_metrics?.rolling ?? null;
      const mh = computeMultiHorizonMetrics({
        localDailyCounts: localDateRows.get(selRow.slug) ?? [],
        baselineMonthlyCounts: base?.monthly_counts ?? null,
        baselineYearlyCounts: base?.yearly_counts ?? null,
        baselineRollingCounts: rolling,
        now,
      });
      selectedTopic.horizons = mh.horizons;
      selectedTopic.localHorizons = mh.localHorizons;
      selectedTopic.globalHorizons = mh.globalHorizons;
      selectedTopic.cocoon = classifyCocoonSignal({
        localCount30d: selectedTopic.count30d,
        localGAdj: selectedTopic.growthGAdj,
        globalRolling: rolling,
        macroFieldRolling: macroRolling,
      });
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

  return { status, source, horizon, poolScope: "unbiased_core", horizonBlocks, selectedTopic, counts, updatedAt, items };
}

const METHOD_DIFFUSION_CACHE_TTL_MS = 300_000;
let methodDiffusionCache: { at: number; items: MethodDiffusionItem[] } | null = null;

async function computeMethodDiffusion(): Promise<MethodDiffusionItem[]> {
  const now = Date.now();
  if (methodDiffusionCache && now - methodDiffusionCache.at < METHOD_DIFFUSION_CACHE_TTL_MS) {
    return methodDiffusionCache.items;
  }

  const [swRows, topicDocs] = await Promise.all([
    sql<{
      slug: string;
      name: string;
      category: string;
      repo: string | null;
      homepage: string | null;
      latest_version: string | null;
      mention_count: number;
      latest_article_id: string | null;
      discovered_from_article_id: string | null;
    }[]>`
      SELECT slug, name, category, repo, homepage, latest_version, mention_count,
             latest_article_id, discovered_from_article_id
      FROM evobio_software_packages
      WHERE mention_count > 0 OR latest_article_id IS NOT NULL OR discovered_from_article_id IS NOT NULL
      ORDER BY mention_count DESC, name ASC
      LIMIT 80`,
    sql<{
      article_id: string;
      title: string;
      excerpt: string | null;
      taxon_group: string | null;
      topic_name: string | null;
    }[]>`
      SELECT et.article_id, a.title, a.excerpt, et.taxon_group, t.name AS topic_name
      FROM evobio_article_topics et
      JOIN articles a ON a.id = et.article_id
      LEFT JOIN evobio_research_topics t ON t.slug = et.topic_slug
      WHERE et.observed_at >= now() - interval '365 days'
      ORDER BY et.observed_at DESC
      LIMIT 4000`,
  ]);

  // Group topics/taxon once per article to avoid repeated regex tests across multi-topic rows.
  const docsByArticle = new Map<string, { hay: string; taxa: Set<string>; topics: Set<string> }>();
  for (const r of topicDocs) {
    let entry = docsByArticle.get(r.article_id);
    if (!entry) {
      entry = { hay: `${r.title}\n${r.excerpt ?? ""}`.toLowerCase(), taxa: new Set(), topics: new Set() };
      docsByArticle.set(r.article_id, entry);
    }
    if (r.taxon_group && r.taxon_group !== "other") entry.taxa.add(r.taxon_group);
    if (r.topic_name) entry.topics.add(r.topic_name);
  }

  const allDocs = Array.from(docsByArticle.entries());
  const items: MethodDiffusionItem[] = [];
  for (const sw of swRows) {
    const taxa = new Set<string>();
    const topics = new Set<string>();
    const matchedArticles = new Set<string>();
    const cleanName = sw.name.trim();
    const re = cleanName.length >= 3
      ? new RegExp(`(?<![a-z0-9])${cleanName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![a-z0-9])`, "i")
      : null;

    for (const linkedId of [sw.latest_article_id, sw.discovered_from_article_id]) {
      if (!linkedId) continue;
      const entry = docsByArticle.get(linkedId);
      if (!entry) continue;
      matchedArticles.add(linkedId);
      for (const tx of entry.taxa) taxa.add(tx);
      for (const tp of entry.topics) topics.add(tp);
    }
    if (re) {
      for (const [artId, entry] of allDocs) {
        if (matchedArticles.has(artId)) continue;
        if (re.test(entry.hay)) {
          matchedArticles.add(artId);
          for (const tx of entry.taxa) taxa.add(tx);
          for (const tp of entry.topics) topics.add(tp);
        }
      }
    }
    const mentionCount = Math.max(sw.mention_count, matchedArticles.size);
    if (mentionCount === 0 && taxa.size === 0) continue;
    items.push({
      slug: sw.slug,
      name: sw.name,
      category: sw.category,
      repo: sw.repo,
      homepage: sw.homepage,
      latestVersion: sw.latest_version,
      mentionCount,
      taxonCount: taxa.size,
      taxa: Array.from(taxa).sort(),
      topics: Array.from(topics).slice(0, 4),
    });
  }

  items.sort((a, b) => b.taxonCount - a.taxonCount || b.mentionCount - a.mentionCount || a.name.localeCompare(b.name));
  const result = items.slice(0, 12);
  methodDiffusionCache = { at: now, items: result };
  return result;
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

  // Method cross-taxon diffusion: software tools matched across 365d multi-taxon papers (cached 5m).
  const methodDiffusion = await computeMethodDiffusion();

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
  extra_openalex_ids: string[] | null;
  google_scholar_id: string | null;
  institution_ror: string | null;
  focus_areas: string[];
  relevance_to_me: string | null;
  key_tools: string[];
  works_count: number;
  cited_by_count: number;
  h_index: number | null;
  yearly_works: Record<string, number> | null;
  topic_evolution?: LabEraItem[] | null;
  foundational_works?: LabWorkItem[] | null;
  recent_works: LabWorkItem[] | null;
  sync_status: string;
  synced_at: Date | null;
}

const LAB_PREVIEW_WORKS_LIMIT = 4;
const LAB_PREVIEW_SNIPPET_CHARS = 180;

function trimPreviewWork(w: LabWorkItem): LabWorkItem {
  if (!w.abstractSnippet || w.abstractSnippet.length <= LAB_PREVIEW_SNIPPET_CHARS) return w;
  return { ...w, abstractSnippet: `${w.abstractSnippet.slice(0, LAB_PREVIEW_SNIPPET_CHARS)}…` };
}

function sortWorksNewest(works: readonly LabWorkItem[]): LabWorkItem[] {
  return [...works].sort(
    (a, b) =>
      (b.publishedDate || `${b.year ?? 0}-00-00`).localeCompare(a.publishedDate || `${a.year ?? 0}-00-00`)
      || b.citedByCount - a.citedByCount,
  );
}

function mapLabRow(r: LabRow): FocalLabItem {
  const recent = sortWorksNewest(r.recent_works ?? []);
  return {
    slug: r.slug,
    piName: r.pi_name,
    labName: r.lab_name,
    institution: r.institution,
    country: r.country,
    domain: r.domain,
    orcid: r.orcid,
    openalexAuthorId: r.openalex_author_id,
    extraOpenalexIds: r.extra_openalex_ids ?? [],
    googleScholarId: r.google_scholar_id ?? null,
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
    latestWork: recent[0] ? trimPreviewWork(recent[0]) : null,
    recentWorksPreview: recent.slice(0, LAB_PREVIEW_WORKS_LIMIT).map(trimPreviewWork),
  };
}

interface FocalLabsBaseCache {
  domains: Array<{ key: FocalLabDomain; label: string; count: number }>;
  items: FocalLabItem[];
  hiddenLabs: Array<{ slug: string; piName: string; institution: string }>;
  recommendedPis: RecommendedPiCandidate[];
  recent30dWorks: number;
  recent90dWorks: number;
}

const FOCAL_LABS_CACHE_TTL_MS = 180_000;
let focalLabsBaseCache: { at: number; data: FocalLabsBaseCache } | null = null;
let focalLabsBaseInflight: Promise<FocalLabsBaseCache> | null = null;

interface PiMatcherEntry {
  slug: string;
  piName: string;
  institution: string;
  orcid: string | null;
  knownDois: Set<string>;
}

let piMatcherCache: { at: number; list: PiMatcherEntry[] } | null = null;
let piMatcherInflight: Promise<PiMatcherEntry[]> | null = null;

export function invalidatePiMatcherCache(): void {
  piMatcherCache = null;
  focalLabsBaseCache = null;
}

function normWorkDoi(raw: string | null | undefined): string {
  if (!raw) return "";
  return raw.trim().toLowerCase().replace(/^https?:\/\/(?:dx\.)?doi\.org\//i, "").replace(/^doi:\s*/i, "");
}

async function loadActivePiMatchers(): Promise<PiMatcherEntry[]> {
  const now = Date.now();
  if (piMatcherCache && now - piMatcherCache.at < 60_000) return piMatcherCache.list;
  if (!piMatcherInflight) {
    piMatcherInflight = sql<{
      slug: string;
      pi_name: string;
      institution: string;
      orcid: string | null;
      recent_works: LabWorkItem[] | null;
      foundational_works: LabWorkItem[] | null;
    }[]>`
      SELECT slug, pi_name, institution, orcid, recent_works, foundational_works
      FROM evobio_focal_labs
      WHERE sync_status <> 'hidden'`
      .then((rows) => {
        const list: PiMatcherEntry[] = rows.map((r) => {
          const dois = new Set<string>();
          for (const w of [...(r.recent_works ?? []), ...(r.foundational_works ?? [])]) {
            const d = normWorkDoi(w.doi);
            if (d) dois.add(d);
          }
          return {
            slug: r.slug,
            piName: r.pi_name,
            institution: r.institution,
            orcid: r.orcid,
            knownDois: dois,
          };
        });
        piMatcherCache = { at: Date.now(), list };
        return list;
      })
      .finally(() => {
        piMatcherInflight = null;
      });
  }
  return piMatcherInflight;
}

function matchPisForArticle(
  article: { author?: string | null; correspondingOrcid?: string | null; doi?: string | null },
  matchers: readonly PiMatcherEntry[],
): MatchedPiBadge[] {
  if (matchers.length === 0) return [];
  const hits: MatchedPiBadge[] = [];
  for (const pi of matchers) {
    if (matchArticleToPi(article, pi)) {
      hits.push({ slug: pi.slug, piName: pi.piName, institution: pi.institution });
      if (hits.length >= 2) break;
    }
  }
  return hits;
}

let trendTagMapCache: Record<string, string> | null = null;
function loadTrendSlugByTag(): Record<string, string> {
  if (trendTagMapCache) return trendTagMapCache;
  const map: Record<string, string> = {};
  try {
    const parsed = JSON.parse(readFileSync(path.join(REPO_ROOT, "config", "research_topics.json"), "utf8")) as {
      topics?: Array<{ slug?: string; tags?: string[] }>;
    };
    for (const t of parsed.topics ?? []) {
      if (!t.slug || !Array.isArray(t.tags)) continue;
      for (const tg of t.tags) {
        if (tg && !map[tg]) map[tg] = t.slug;
      }
    }
  } catch {
    // Ignore optional config read failure.
  }
  trendTagMapCache = map;
  return map;
}

async function buildWorkEnricher(works: readonly LabWorkItem[]): Promise<(w: LabWorkItem) => LabWorkItem> {
  const workDois = [...new Set(works.map((w) => normWorkDoi(w.doi)).filter(Boolean))];
  const workUrls = [...new Set(works.map((w) => (w.url ?? "").trim()).filter(Boolean))];
  const workLegacyBmIds = [...new Set(works.map((w) => makePiWorkBookmarkId(w)))];

  const matchByDoi = new Map<string, { articleId: string; hasInsights: boolean; note: string | null }>();
  const matchByUrl = new Map<string, { articleId: string; hasInsights: boolean; note: string | null }>();
  const legacyBmNoteMap = new Map<string, string>();

  if (workDois.length > 0 || workUrls.length > 0 || workLegacyBmIds.length > 0) {
    const unionParts = [
      ...(workDois.length > 0
        ? [
            sql`SELECT article_id FROM evobio_paper_metadata WHERE doi = ANY(${workDois}::text[])`,
            sql`SELECT article_id FROM evobio_paper_metadata WHERE lower(doi) = ANY(${workDois}::text[])`,
            sql`SELECT article_id FROM evobio_paper_metadata WHERE lower(published_doi) = ANY(${workDois}::text[])`,
            sql`SELECT article_id FROM evobio_paper_metadata WHERE lower(preprint_doi) = ANY(${workDois}::text[])`,
          ]
        : []),
      ...(workUrls.length > 0 ? [sql`SELECT id AS article_id FROM articles WHERE url = ANY(${workUrls}::text[])`] : []),
    ];
    const [matched, legacyBms] = await Promise.all([
      unionParts.length > 0
        ? (() => {
            const unionQuery = unionParts.reduce((acc, part, idx) => (idx === 0 ? part : sql`${acc} UNION ${part}`));
            return sql<{
              article_id: string;
              doi: string | null;
              published_doi: string | null;
              preprint_doi: string | null;
              url: string;
              has_insights: boolean;
              note: string | null;
            }[]>`
              WITH matched_ids AS (${unionQuery})
              SELECT
                a.id AS article_id,
                lower(m.doi) AS doi,
                lower(m.published_doi) AS published_doi,
                lower(m.preprint_doi) AS preprint_doi,
                a.url,
                (m.insights IS NOT NULL) AS has_insights,
                COALESCE(NULLIF(btrim(f.note), ''), NULLIF(btrim(bm.note), '')) AS note
              FROM matched_ids mi
              JOIN articles a ON a.id = mi.article_id
              LEFT JOIN evobio_paper_metadata m ON m.article_id = a.id
              LEFT JOIN evobio_reading_feedback f ON f.article_id = a.id
              LEFT JOIN evobio_bookmarks bm ON bm.article_id = a.id`.catch(() => []);
          })()
        : Promise.resolve([]),
      workLegacyBmIds.length > 0
        ? sql<{ article_id: string; note: string | null }[]>`
            SELECT article_id, note FROM evobio_bookmarks
            WHERE article_id = ANY(${workLegacyBmIds}::text[]) AND note IS NOT NULL AND btrim(note) <> ''`.catch(() => [])
        : Promise.resolve([]),
    ]);
    for (const mr of matched) {
      const info = { articleId: mr.article_id, hasInsights: mr.has_insights, note: mr.note ?? null };
      if (mr.doi) matchByDoi.set(mr.doi, info);
      if (mr.published_doi) matchByDoi.set(mr.published_doi, info);
      if (mr.preprint_doi) matchByDoi.set(mr.preprint_doi, info);
      if (mr.url) matchByUrl.set(mr.url, info);
    }
    for (const bm of legacyBms) {
      if (bm.note && bm.note.trim()) legacyBmNoteMap.set(bm.article_id, bm.note.trim());
    }
  }

  return (w: LabWorkItem): LabWorkItem => {
    const d = normWorkDoi(w.doi);
    const hit = (d ? matchByDoi.get(d) : undefined) ?? (w.url ? matchByUrl.get(w.url.trim()) : undefined);
    const legacyNote = legacyBmNoteMap.get(makePiWorkBookmarkId(w)) ?? null;
    if (hit) {
      return {
        ...w,
        localArticleId: hit.articleId,
        hasInsights: hit.hasInsights,
        note: hit.note ?? legacyNote,
      };
    }
    return legacyNote ? { ...w, note: legacyNote } : w;
  };
}

async function loadFocalLabsBase(): Promise<FocalLabsBaseCache> {
  const now = Date.now();
  if (focalLabsBaseCache && now - focalLabsBaseCache.at < FOCAL_LABS_CACHE_TTL_MS) {
    return focalLabsBaseCache.data;
  }
  if (!focalLabsBaseInflight) {
    focalLabsBaseInflight = (async (): Promise<FocalLabsBaseCache> => {
      const cfg = loadFocalLabsConfig(REPO_ROOT);
      // Omit topic_evolution & foundational_works JSONB blobs from the list scan to keep SSR & API fast.
      const [rows, hiddenRows, swRows, recRows] = await Promise.all([
        sql<LabRow[]>`
          SELECT
            slug, pi_name, lab_name, institution, country, domain, orcid, openalex_author_id,
            extra_openalex_ids, google_scholar_id,
            institution_ror, focus_areas, relevance_to_me, key_tools, works_count, cited_by_count,
            h_index, yearly_works, recent_works, sync_status, synced_at
          FROM evobio_focal_labs
          WHERE sync_status <> 'hidden'
          ORDER BY cited_by_count DESC, pi_name ASC`,
        sql<{ slug: string; pi_name: string; institution: string }[]>`
          SELECT slug, pi_name, institution
          FROM evobio_focal_labs
          WHERE sync_status = 'hidden'
          ORDER BY pi_name ASC`.catch(() => []),
        sql<{ slug: string; name: string; latest_version: string | null }[]>`
          SELECT slug, name, latest_version FROM evobio_software_packages`.catch(() => []),
        // 2B: Recommend frequent high-relevance / must-read corresponding authors not yet followed or hidden.
        sql<{
          article_id: string;
          title: string;
          author: string | null;
          corresponding_orcid: string | null;
          institution_name: string | null;
          institution_country: string | null;
          institution_ror: string | null;
          doi: string | null;
          is_must_read: boolean;
          relevance_score: number | null;
          matched_topics: string[] | null;
        }[]>`
          SELECT
            a.id AS article_id,
            p.title,
            a.author,
            e.corresponding_orcid,
            e.institution_name,
            e.institution_country,
            e.institution_ror,
            COALESCE(m.doi, m.published_doi, m.preprint_doi) AS doi,
            COALESCE(f.label = 'must_read', false) AS is_must_read,
            r.relevance_score,
            r.matched_topics
          FROM articles a
          JOIN publications p ON p.article_id = a.id
          LEFT JOIN evobio_paper_metadata m ON m.article_id = a.id
          LEFT JOIN evobio_paper_enrichment e ON e.article_id = a.id
          LEFT JOIN evobio_reading_feedback f ON f.article_id = a.id
          LEFT JOIN evobio_research_relevance r ON r.article_id = a.id
          WHERE p.visibility = 'public'
            AND (f.label = 'must_read' OR COALESCE(r.relevance_score, 0) >= 70)
            AND (a.author IS NOT NULL OR e.corresponding_orcid IS NOT NULL)
          ORDER BY COALESCE(f.label = 'must_read', false) DESC, p.timeline_at DESC NULLS LAST
          LIMIT 400`.catch(() => []),
      ]);

      const domainCounts = new Map<FocalLabDomain, number>();
      for (const r of rows) domainCounts.set(r.domain, (domainCounts.get(r.domain) ?? 0) + 1);

      const profile = loadPersonalProfile(REPO_ROOT);
      const industryTopicsLite = TOPICS.map((t) => ({ slug: t.slug, name: t.name, tags: t.tags }));
      const trendSlugByTag = loadTrendSlugByTag();
      const normKey = (s: string) => s.toLowerCase().replace(/[^a-z0-9\u4e00-\u9fff]+/g, "");
      const swByKey = new Map<string, { slug: string; name: string; latestVersion: string | null }>();
      for (const sw of swRows) {
        swByKey.set(normKey(sw.slug), { slug: sw.slug, name: sw.name, latestVersion: sw.latest_version });
        swByKey.set(normKey(sw.name), { slug: sw.slug, name: sw.name, latestVersion: sw.latest_version });
      }
      const topicByKey = new Map<string, string>();
      for (const t of TOPICS) {
        topicByKey.set(normKey(t.slug), t.slug);
        topicByKey.set(normKey(t.name), t.slug);
      }

      const mappedItems = rows.map(mapLabRow);
      const worksToEnrich: LabWorkItem[] = [];
      for (const it of mappedItems) {
        if (it.recentWorksPreview) worksToEnrich.push(...it.recentWorksPreview);
      }
      const enrichWork = await buildWorkEnricher(worksToEnrich);

      const nowMs = Date.now();
      const d30Cutoff = new Date(nowMs - 30 * 86_400_000).toISOString().slice(0, 10);
      const d90Cutoff = new Date(nowMs - 90 * 86_400_000).toISOString().slice(0, 10);
      const seen30 = new Set<string>();
      const seen90 = new Set<string>();

      const enrichedItems: FocalLabItem[] = mappedItems.map((it) => {
        const preview = (it.recentWorksPreview ?? []).map(enrichWork);
        let r30 = 0;
        for (const w of preview) {
          const dt = w.publishedDate ? w.publishedDate.slice(0, 10) : "";
          if (!dt) continue;
          const k = normWorkDoi(w.doi) || w.title.trim().toLowerCase();
          if (dt >= d30Cutoff) {
            r30++;
            seen30.add(k);
          }
          if (dt >= d90Cutoff) seen90.add(k);
        }
        const matchedTools: LabMatchedTool[] = (it.keyTools ?? []).map((name) => {
          const nk = normKey(name);
          const sw = swByKey.get(nk) ?? null;
          return {
            name,
            softwareSlug: sw?.slug ?? null,
            latestVersion: sw?.latestVersion ?? null,
            topicSlug: topicByKey.get(nk) ?? (sw ? topicByKey.get(normKey(sw.slug)) ?? null : null),
          };
        });
        const overlap = computePiOverlapWithProfile(
          { domain: it.domain, focusAreas: it.focusAreas, relevanceToMe: it.relevanceToMe, keyTools: it.keyTools },
          profile.topics,
          profile.focalTaxa.keywords,
          industryTopicsLite,
          trendSlugByTag,
        );
        return {
          ...it,
          latestWork: preview[0] ?? it.latestWork ?? null,
          recentWorksPreview: preview,
          matchedTools,
          overlap,
          recent30dCount: r30,
        };
      });

      const allKnownPis = [
        ...rows.map((r) => ({
          piName: r.pi_name,
          orcid: r.orcid,
          knownDois: new Set(
            (r.recent_works ?? [])
              .map((w) => normWorkDoi(w.doi))
              .filter(Boolean),
          ),
        })),
        ...hiddenRows.map((h) => ({ piName: h.pi_name, orcid: null, knownDois: new Set<string>() })),
      ];

      const recMap = new Map<string, {
        piName: string;
        institution: string | null;
        country: string | null;
        orcid: string | null;
        institutionRor: string | null;
        topics: string[];
        mustReadCount: number;
        highRelCount: number;
        sampleArticleId: string;
        sampleTitle: string;
      }>();

      for (const rr of recRows) {
        const matchedAlready = allKnownPis.some((pi) =>
          matchArticleToPi({ author: rr.author, correspondingOrcid: rr.corresponding_orcid, doi: rr.doi }, pi),
        );
        if (matchedAlready) continue;
        const piName = extractCorrespondingAuthorName(rr.author);
        if (!piName) continue;
        const key = rr.corresponding_orcid
          ? `orcid:${rr.corresponding_orcid.toLowerCase()}`
          : `name:${piName.toLowerCase().replace(/[^a-z0-9\u4e00-\u9fff]+/g, "")}`;
        if (!key || key === "name:") continue;
        const prev = recMap.get(key);
        if (prev) {
          if (rr.is_must_read) prev.mustReadCount++;
          if ((rr.relevance_score ?? 0) >= 70) prev.highRelCount++;
          if (!prev.institution && rr.institution_name) prev.institution = rr.institution_name;
          if (!prev.country && rr.institution_country) prev.country = rr.institution_country;
          if (!prev.orcid && rr.corresponding_orcid) prev.orcid = rr.corresponding_orcid;
          if (!prev.institutionRor && rr.institution_ror) prev.institutionRor = rr.institution_ror;
          if (rr.matched_topics?.length) prev.topics.push(...rr.matched_topics);
        } else {
          recMap.set(key, {
            piName,
            institution: rr.institution_name ?? null,
            country: rr.institution_country ?? null,
            orcid: rr.corresponding_orcid ?? null,
            institutionRor: rr.institution_ror ?? null,
            topics: [...(rr.matched_topics ?? [])],
            mustReadCount: rr.is_must_read ? 1 : 0,
            highRelCount: (rr.relevance_score ?? 0) >= 70 ? 1 : 0,
            sampleArticleId: rr.article_id,
            sampleTitle: rr.title,
          });
        }
      }

      const recommendedPis: RecommendedPiCandidate[] = [...recMap.values()]
        .filter((c) => c.mustReadCount >= 2 || c.highRelCount >= 3)
        .sort((a, b) => (b.mustReadCount * 3 + b.highRelCount) - (a.mustReadCount * 3 + a.highRelCount))
        .slice(0, 8)
        .map((c) => ({
          piName: c.piName,
          institution: c.institution,
          country: c.country,
          orcid: c.orcid,
          institutionRor: c.institutionRor,
          domain: inferLabDomainFromTopics(c.topics, c.sampleTitle),
          mustReadCount: c.mustReadCount,
          highRelCount: c.highRelCount,
          sampleArticleId: c.sampleArticleId,
          sampleTitle: c.sampleTitle,
        }));

      const data: FocalLabsBaseCache = {
        domains: cfg.domains.map((d) => ({ key: d.key, label: d.label, count: domainCounts.get(d.key) ?? 0 })),
        items: enrichedItems,
        hiddenLabs: hiddenRows.map((h) => ({ slug: h.slug, piName: h.pi_name, institution: h.institution })),
        recommendedPis,
        recent30dWorks: seen30.size,
        recent90dWorks: seen90.size,
      };
      focalLabsBaseCache = { at: Date.now(), data };
      return data;
    })().finally(() => {
      focalLabsBaseInflight = null;
    });
  }
  return focalLabsBaseInflight;
}

export async function queryFocalLabs(opts: { domain?: string; lab?: string } = {}): Promise<FocalLabsResponse> {
  const base = await loadFocalLabsBase();
  const validDomains = new Set<string>(base.domains.map((d) => d.key));
  const domain: FocalLabDomain | "all" = opts.domain && validDomains.has(opts.domain) ? (opts.domain as FocalLabDomain) : "all";
  const items = domain === "all" ? base.items : base.items.filter((it) => it.domain === domain);

  let selectedLab: FocalLabDetail | null = null;
  if (opts.lab) {
    const [row] = await sql<{
      slug: string;
      pi_name: string;
      orcid: string | null;
      topic_evolution: LabEraItem[] | null;
      foundational_works: LabWorkItem[] | null;
      recent_works: LabWorkItem[] | null;
    }[]>`
      SELECT slug, pi_name, orcid, topic_evolution, foundational_works, recent_works
      FROM evobio_focal_labs
      WHERE slug = ${opts.lab} AND sync_status <> 'hidden'
      LIMIT 1`;
    if (row) {
      const foundational = row.foundational_works ?? [];
      const recent = row.recent_works ?? [];
      const piKnownDois = new Set(
        [...foundational, ...recent]
          .map((w) => normWorkDoi(w.doi))
          .filter(Boolean),
      );
      const piDoisArr = [...piKnownDois];
      const surname = (row.pi_name.replace(/\([^)]*\)/g, "").split(/\s+/).filter(Boolean).pop() ?? row.pi_name).trim();
      const escRegex = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const authorFilter = surname.length <= 2
        ? sql`a.author ILIKE ${`%${row.pi_name.trim()}%`}`
        : sql`a.author ~* ${`\\m${escRegex(surname)}\\M`}`;

      const [enrichWork, candidateRows] = await Promise.all([
        buildWorkEnricher([...foundational, ...recent]),
        sql<{
          article_id: string;
          title: string;
          url: string;
          timeline_at: Date | null;
          journal: string | null;
          is_preprint: boolean;
          author: string | null;
          corresponding_orcid: string | null;
          doi: string | null;
        }[]>`
          SELECT
            p.article_id,
            p.title,
            p.url,
            p.timeline_at,
            m.journal,
            coalesce(m.is_preprint, false) AS is_preprint,
            a.author,
            e.corresponding_orcid,
            m.doi
          FROM articles a
          JOIN publications p ON p.article_id = a.id
          LEFT JOIN evobio_paper_metadata m ON m.article_id = a.id
          LEFT JOIN evobio_paper_enrichment e ON e.article_id = a.id
          WHERE p.visibility = 'public'
            AND (
              (${row.orcid ?? null}::text IS NOT NULL AND e.corresponding_orcid = ${row.orcid ?? null})
              OR (${piDoisArr.length > 0} AND lower(coalesce(m.doi, '')) = ANY(${piDoisArr}::text[]))
              OR ${authorFilter}
            )
          ORDER BY p.timeline_at DESC NULLS LAST
          LIMIT 60`,
      ]);

      const strictLocal = candidateRows
        .filter((a) =>
          matchArticleToPi(
            { author: a.author, correspondingOrcid: a.corresponding_orcid, doi: a.doi },
            { piName: row.pi_name, orcid: row.orcid, knownDois: piKnownDois },
          ),
        )
        .slice(0, 15);

      const baseEnriched = base.items.find((x) => x.slug === row.slug);
      if (baseEnriched) {
        selectedLab = {
          ...baseEnriched,
          topicEvolution: row.topic_evolution ?? [],
          foundationalWorks: foundational.map(enrichWork),
          recentWorks: sortWorksNewest(recent).map(enrichWork),
          localArticles: strictLocal.map((a) => ({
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
  }

  return {
    domain,
    domains: base.domains,
    selectedLab,
    items,
    hiddenLabs: base.hiddenLabs,
    recommendedPis: base.recommendedPis,
    recent30dWorks: base.recent30dWorks,
    recent90dWorks: base.recent90dWorks,
  };
}

export async function queryCardBadges(ids: readonly string[]): Promise<{ badges: Record<string, CardScholarlyBadge> }> {
  const uniqueIds = [...new Set(ids.map((s) => s.trim()).filter((s) => /^[A-Za-z0-9._:-]{1,120}$/.test(s)))].slice(0, 100);
  if (uniqueIds.length === 0) return { badges: {} };

  const [rows, piMatchers] = await Promise.all([
    sql<{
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
      author: string | null;
      corresponding_orcid: string | null;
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
        COALESCE(NULLIF(btrim(f.note), ''), NULLIF(btrim(bm.note), '')) AS feedback_note,
        m.image_url,
        a.title AS raw_title,
        p.title AS pub_title,
        p.original_title AS pub_original_title,
        a.author,
        e.corresponding_orcid
      FROM unnest(${uniqueIds}::text[]) AS u(article_id)
      LEFT JOIN articles a ON a.id = u.article_id
      LEFT JOIN publications p ON p.article_id = u.article_id
      LEFT JOIN evobio_paper_metadata m ON m.article_id = u.article_id
      LEFT JOIN evobio_research_relevance r ON r.article_id = u.article_id
      LEFT JOIN evobio_paper_enrichment e ON e.article_id = u.article_id
      LEFT JOIN evobio_reading_feedback f ON f.article_id = u.article_id
      LEFT JOIN evobio_bookmarks bm ON bm.article_id = u.article_id`,
    loadActivePiMatchers().catch(() => []),
  ]);

  const badges: Record<string, CardScholarlyBadge> = {};
  for (const r of rows) {
    const matchedPis = matchPisForArticle(
      { author: r.author, correspondingOrcid: r.corresponding_orcid, doi: r.doi },
      piMatchers,
    );
    const originalTitle =
      r.pub_original_title?.trim()
      || (r.raw_title && r.pub_title && r.raw_title.trim().toLowerCase() !== r.pub_title.trim().toLowerCase()
        ? r.raw_title.trim()
        : null);
    if (
      r.journal === null
      && r.version_status === null
      && r.doi === null
      && r.relevance_score === null
      && r.feedback_label === null
      && !r.feedback_note
      && !originalTitle
      && matchedPis.length === 0
    ) {
      continue;
    }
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
      originalTitle,
      ...(matchedPis.length > 0 ? { matchedPis } : {}),
    };
  }
  return { badges };
}

/** Public anonymous non-paper updates (hot alerts, PI works, preprint upgrades, software/datasets) for quiet dailies. */
export async function queryQuietDailyRadar(): Promise<{
  hotAlerts: Array<{ id: string; title: string; titleZh: string | null; feedName: string; url: string }>;
  piWorks: Array<{ slug: string; piName: string; title: string; titleZh: string | null; journal: string | null }>;
  upgrades: Array<{ articleId: string; title: string; journal: string | null }>;
  updates: Array<{ kind: "software" | "dataset"; title: string; detail: string; url: string | null }>;
}> {
  const currentYear = new Date().getUTCFullYear();
  const [hotRows, labRows, upgradeRows, softRows, dataRows] = await Promise.all([
    sql<{ id: string; feed_name: string; title: string; title_zh: string | null }[]>`
      SELECT h.id, h.feed_name, h.title, h.title_zh
      FROM evobio_hot_items h
      WHERE GREATEST(h.published_at, h.fetched_at) >= now() - interval '24 hours'
        AND coalesce(h.feedback_label, '') NOT IN ('neutral', 'noise')
        AND NOT EXISTS (
          SELECT 1 FROM evobio_archive_entries ae
          WHERE ae.entity_type = 'hot' AND ae.entity_id = h.id AND ae.restored_at IS NULL
        )
      ORDER BY h.published_at DESC
      LIMIT 4`.catch(() => []),
    sql<{ slug: string; pi_name: string; recent_works: LabWorkItem[] | null }[]>`
      SELECT l.slug, l.pi_name, l.recent_works
      FROM evobio_focal_labs l
      WHERE l.sync_status <> 'hidden'
        AND l.synced_at >= now() - interval '48 hours'
        AND NOT EXISTS (
          SELECT 1 FROM evobio_archive_entries ae
          WHERE ae.entity_type = 'lab' AND ae.entity_id = l.slug AND ae.restored_at IS NULL
        )
      ORDER BY l.synced_at DESC
      LIMIT 12`.catch(() => []),
    sql<{ article_id: string; pub_title: string; journal: string | null }[]>`
      SELECT p.article_id, p.title AS pub_title, m.journal
      FROM evobio_paper_metadata m
      JOIN publications p ON p.article_id = m.article_id
      WHERE p.visibility = 'public'
        AND m.version_status = 'preprint_and_published'
        AND m.updated_at >= now() - interval '7 days'
        AND NOT EXISTS (
          SELECT 1 FROM evobio_reading_feedback rf
          WHERE rf.article_id = m.article_id AND rf.label IN ('neutral', 'noise')
        )
      ORDER BY m.updated_at DESC
      LIMIT 2`.catch(() => []),
    sql<{ slug: string; name: string; latest_version: string; repo: string | null; homepage: string | null }[]>`
      SELECT s.slug, s.name, s.latest_version, s.repo, s.homepage
      FROM evobio_software_packages s
      WHERE s.watched = true
        AND s.latest_version IS NOT NULL
        AND s.latest_release_at >= now() - interval '7 days'
        AND NOT EXISTS (
          SELECT 1 FROM evobio_archive_entries ae
          WHERE ae.entity_type = 'software' AND ae.entity_id = s.slug AND ae.restored_at IS NULL
        )
      ORDER BY s.latest_release_at DESC
      LIMIT 3`.catch(() => []),
    sql<{ id: string; accession: string | null; repository: string; title: string; url: string }[]>`
      SELECT d.id, d.accession, d.repository, d.title, d.url
      FROM evobio_data_resources d
      WHERE GREATEST(coalesce(d.published_at, d.first_seen_at), d.first_seen_at) >= now() - interval '7 days'
        AND NOT EXISTS (
          SELECT 1 FROM evobio_archive_entries ae
          WHERE ae.entity_type = 'dataset' AND ae.entity_id = d.id AND ae.restored_at IS NULL
        )
      ORDER BY coalesce(d.published_at, d.first_seen_at) DESC
      LIMIT 3`.catch(() => []),
  ]);

  const piWorks: Array<{ slug: string; piName: string; title: string; titleZh: string | null; journal: string | null }> = [];
  for (const l of labRows) {
    const topWork = (Array.isArray(l.recent_works) ? l.recent_works : []).find(
      (w) => (w.year ?? 0) >= currentYear && w.title,
    );
    if (!topWork) continue;
    piWorks.push({
      slug: l.slug,
      piName: l.pi_name,
      title: topWork.title,
      titleZh: (topWork as LabWorkItem & { titleZh?: string | null }).titleZh ?? null,
      journal: topWork.journal ?? null,
    });
    if (piWorks.length >= 3) break;
  }

  const updates: Array<{ kind: "software" | "dataset"; title: string; detail: string; url: string | null }> = [];
  for (const s of softRows) {
    updates.push({
      kind: "software",
      title: s.name,
      detail: s.latest_version,
      url: s.repo ? `https://github.com/${s.repo}/releases` : s.homepage,
    });
    if (updates.length >= 3) break;
  }
  for (const d of dataRows) {
    if (updates.length >= 4) break;
    updates.push({
      kind: "dataset",
      title: d.accession || d.repository,
      detail: (d.title || "").slice(0, 48),
      url: d.url,
    });
  }

  return {
    hotAlerts: hotRows.map((h) => ({
      id: h.id,
      title: h.title,
      titleZh: h.title_zh,
      feedName: h.feed_name,
      url: "/hot",
    })),
    piWorks,
    upgrades: upgradeRows.map((u) => ({
      articleId: u.article_id,
      title: u.pub_title,
      journal: u.journal,
    })),
    updates,
  };
}
