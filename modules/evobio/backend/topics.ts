// EvoBioRadar V9.23 Topics enrichment (pool counts, trend sparklines, personal focus,
// software badges, reverse links) and full-pool topic listing with zero LLM token cost.
import { readFileSync } from "node:fs";
import path from "node:path";
import type { FeedItemSummary } from "@aihot/contracts/site";
import { REPO_ROOT } from "@aihot/backend/config";
import { sql } from "@aihot/backend/db";
import { isCacheNotifyConnected, matchesCacheScope, registerLocalCacheInvalidator } from "@aihot/backend/lib/cache-notify";
import { ITEM_COLUMNS, ITEM_FROM, toFeedItemSummary, type ItemRow } from "@aihot/backend/publication/items";
import { listedCondition, notArchivedByReader } from "@aihot/backend/publication/scope";
import { findTopic, TOPICS, type Topic } from "@aihot/backend/publication/topics";
import {
  buildReverseTopicLinks,
  buildTopicCrosswalk,
  type IndustryTopicLite,
  type PersonalTopicLite,
  type SoftwareLite,
  type TrendTopicLite,
} from "./topics-math.ts";
import type { TopicEnrichmentEntry, TopicPoolResponse, TopicsEnrichmentResponse } from "../shared/types.ts";

const DAY_MS = 24 * 60 * 60 * 1000;
const ENRICH_FRESH_MS = 60_000;
const TOPIC_POOL_DEFAULT_LIMIT = 24;

let curatedTrendTagsCache: Record<string, string[]> | null = null;
let personalTopicsCache: PersonalTopicLite[] | null = null;
let enrichmentCache: { at: number; data: TopicsEnrichmentResponse } | null = null;
let enrichmentInflight: Promise<TopicsEnrichmentResponse> | null = null;

function loadCuratedTrendTags(): Record<string, string[]> {
  if (curatedTrendTagsCache) return curatedTrendTagsCache;
  try {
    const raw = readFileSync(path.join(REPO_ROOT, "config", "research_topics.json"), "utf8");
    const parsed = JSON.parse(raw) as { topics?: Array<{ slug?: string; tags?: string[] }> };
    const map: Record<string, string[]> = {};
    for (const t of parsed.topics ?? []) {
      if (t.slug && Array.isArray(t.tags)) map[t.slug] = t.tags;
    }
    curatedTrendTagsCache = map;
  } catch {
    curatedTrendTagsCache = {};
  }
  return curatedTrendTagsCache;
}

function loadPersonalTopics(): PersonalTopicLite[] {
  if (personalTopicsCache) return personalTopicsCache;
  try {
    const raw = readFileSync(path.join(REPO_ROOT, "config", "personal_interests.json"), "utf8");
    const parsed = JSON.parse(raw) as {
      topics?: Array<{ slug?: string; label?: string; weight?: number; tags?: string[]; hint?: string }>;
    };
    personalTopicsCache = (parsed.topics ?? [])
      .filter((t): t is { slug: string; label: string; weight: number; tags?: string[]; hint?: string } =>
        Boolean(t.slug && t.label && typeof t.weight === "number"),
      )
      .map((t) => ({
        slug: t.slug,
        label: t.label,
        weight: t.weight,
        tags: Array.isArray(t.tags) ? t.tags : [],
        hint: t.hint ?? null,
      }));
  } catch {
    personalTopicsCache = [];
  }
  return personalTopicsCache;
}

registerLocalCacheInvalidator((scope) => {
  if (matchesCacheScope(scope, ["lists"])) {
    enrichmentCache = null;
  }
});

function topicMatchSql(tags: ReturnType<typeof sql>, pattern: ReturnType<typeof sql>) {
  return sql`p.tags && ${tags} AND (${pattern} IS NULL OR p.title ~* ${pattern} OR coalesce(p.original_title, '') ~* ${pattern}
    OR (SELECT count(*) FROM unnest(p.tags) AS e(tag) WHERE e.tag LIKE 'entity:%') = 1)`;
}

async function computeTopicsEnrichment(): Promise<TopicsEnrichmentResponse> {
  const now = new Date();
  const since30d = new Date(now.getTime() - 30 * DAY_MS);
  const topicRows = TOPICS.map((t) => ({
    slug: t.slug,
    tags: t.tags,
    pattern: t.pattern ?? null,
  }));

  const [poolStats, trendRows, softwareRows] = await Promise.all([
    sql<{
      slug: string;
      pool_total: number;
      pool_recent: number;
      latest_id: string | null;
      latest_title: string | null;
      latest_at: Date | null;
    }[]>`
      WITH tlist AS (
        SELECT slug, tags, pattern
        FROM jsonb_to_recordset(${sql.json(topicRows)}::jsonb) AS t(slug text, tags text[], pattern text)
      ), counts AS (
        SELECT
          t.slug,
          count(p.article_id)::int AS pool_total,
          count(p.article_id) FILTER (WHERE p.timeline_at >= ${since30d})::int AS pool_recent
        FROM tlist t
        LEFT JOIN publications p
          ON ${listedCondition(now)}
         AND ${notArchivedByReader()}
         AND ${topicMatchSql(sql`t.tags`, sql`t.pattern`)}
        GROUP BY t.slug
      )
      SELECT
        t.slug,
        coalesce(c.pool_total, 0)::int AS pool_total,
        coalesce(c.pool_recent, 0)::int AS pool_recent,
        lp.article_id AS latest_id,
        lp.title AS latest_title,
        lp.timeline_at AS latest_at
      FROM tlist t
      LEFT JOIN counts c ON c.slug = t.slug
      LEFT JOIN LATERAL (
        SELECT p.article_id, p.title, p.timeline_at
        FROM publications p
        WHERE ${listedCondition(now)}
          AND ${notArchivedByReader()}
          AND ${topicMatchSql(sql`t.tags`, sql`t.pattern`)}
        ORDER BY p.sort_at DESC
        LIMIT 1
      ) lp ON true`,
    sql<{
      slug: string;
      name: string;
      name_en: string | null;
      status: string;
      growth_fold: number | null;
      growth_g_adj: number | null;
      count_30d: number | null;
      count_7d: number | null;
      monthly_baseline: number | null;
      yearly_counts: Record<string, number> | null;
    }[]>`
      SELECT
        t.slug, t.name, t.name_en, t.status, t.growth_fold, t.growth_g_adj,
        t.count_30d, t.count_7d, t.monthly_baseline,
        b.yearly_counts
      FROM evobio_research_topics t
      LEFT JOIN evobio_topic_baselines b ON b.topic_slug = t.slug`
      .catch(() => []),
    sql<{
      slug: string;
      name: string;
      latest_version: string | null;
      repo: string | null;
      homepage: string | null;
    }[]>`
      SELECT slug, name, latest_version, repo, homepage
      FROM evobio_software_packages`
      .catch(() => []),
  ]);

  const poolMap = new Map(poolStats.map((r) => [r.slug, r]));

  const industryLite: IndustryTopicLite[] = TOPICS.map((t) => ({
    slug: t.slug,
    name: t.name,
    group: t.group,
    definition: t.definition,
    tags: t.tags,
    entityId: t.entityId,
    aliases: t.aliases,
  }));
  const trendLite: TrendTopicLite[] = trendRows.map((r) => ({
    slug: r.slug,
    name: r.name,
    nameEn: r.name_en,
    status: r.status,
    growthFold: Number(r.growth_fold ?? 1),
    growthGAdj: Number(r.growth_g_adj ?? 0),
    count30d: Number(r.count_30d ?? 0),
    count7d: Number(r.count_7d ?? 0),
    monthlyBaseline: Number(r.monthly_baseline ?? 0),
    yearlyCounts: r.yearly_counts ?? null,
  }));
  const softwareLite: SoftwareLite[] = softwareRows.map((r) => ({
    slug: r.slug,
    name: r.name,
    latestVersion: r.latest_version,
    repo: r.repo,
    homepage: r.homepage,
  }));

  const curatedTags = loadCuratedTrendTags();
  const personalTopics = loadPersonalTopics();
  const crosswalk = buildTopicCrosswalk(industryLite, trendLite, personalTopics, softwareLite, curatedTags);
  const { trendToTopic, softwareToTopic } = buildReverseTopicLinks(industryLite, crosswalk);

  const bySlug: Record<string, TopicEnrichmentEntry> = {};
  for (const t of TOPICS) {
    const ps = poolMap.get(t.slug);
    const cw = crosswalk[t.slug];
    bySlug[t.slug] = {
      slug: t.slug,
      poolTotal: ps?.pool_total ?? 0,
      poolRecent: ps?.pool_recent ?? 0,
      latestPool: ps?.latest_id && ps.latest_title
        ? {
            id: ps.latest_id,
            title: ps.latest_title,
            at: (ps.latest_at ?? now).toISOString(),
          }
        : null,
      isCoreFocus: cw?.isCoreFocus ?? false,
      personalWeight: cw?.personalWeight ?? 0,
      personalHint: cw?.personalHint ?? null,
      trend: cw?.trend ?? null,
      software: cw?.software ?? null,
    };
  }

  return {
    bySlug,
    trendToTopic,
    softwareToTopic,
    updatedAt: now.toISOString(),
  };
}

export async function loadTopicsEnrichment(): Promise<TopicsEnrichmentResponse> {
  const now = Date.now();
  if (enrichmentCache && now - enrichmentCache.at < ENRICH_FRESH_MS) {
    return enrichmentCache.data;
  }
  if (!enrichmentInflight) {
    enrichmentInflight = computeTopicsEnrichment()
      .then((data) => {
        enrichmentCache = { at: Date.now(), data };
        return data;
      })
      .finally(() => {
        enrichmentInflight = null;
      });
  }
  return enrichmentInflight;
}

function inSingleTopicSql(t: Topic) {
  const pattern = t.pattern === null ? sql`NULL::text` : sql`${t.pattern}::text`;
  return topicMatchSql(sql`${t.tags}::text[]`, pattern);
}

export async function loadTopicPoolItems(
  slug: string,
  opts: { page?: number; limit?: number; q?: string } = {},
): Promise<TopicPoolResponse | null> {
  const topic = findTopic(slug);
  if (!topic) return null;

  const pageSize = Math.max(1, Math.min(opts.limit ?? TOPIC_POOL_DEFAULT_LIMIT, 40));
  const rawPage = Number(opts.page ?? 1);
  const page = Number.isInteger(rawPage) && rawPage >= 1 ? Math.min(rawPage, 100) : 1;
  const offset = (page - 1) * pageSize;
  const trimmedQ = opts.q?.trim() ?? "";
  const likePattern = trimmedQ ? `%${trimmedQ}%` : null;
  const now = new Date();
  const match = inSingleTopicSql(topic);
  const searchClause = likePattern
    ? sql`AND (p.title ILIKE ${likePattern} OR coalesce(p.original_title, '') ILIKE ${likePattern} OR coalesce(p.summary, '') ILIKE ${likePattern})`
    : sql``;

  const [countRows, rows] = await Promise.all([
    sql<{ n: number }[]>`
      SELECT count(*)::int AS n
      FROM publications p
      WHERE ${listedCondition(now)} AND ${notArchivedByReader()} AND ${match} ${searchClause}`,
    sql<ItemRow[]>`
      SELECT ${ITEM_COLUMNS}
      ${ITEM_FROM}
      WHERE ${listedCondition(now)} AND ${notArchivedByReader()} AND ${match} ${searchClause}
      ORDER BY p.sort_at DESC
      LIMIT ${pageSize}
      OFFSET ${offset}`,
  ]);

  const total = countRows[0]?.n ?? 0;
  const pageCount = Math.max(1, Math.ceil(total / pageSize));
  const items: FeedItemSummary[] = rows.map(toFeedItemSummary);

  return {
    slug: topic.slug,
    page,
    pageSize,
    total,
    pageCount,
    items,
  };
}

// Keep unused import check happy when listen mode is referenced elsewhere.
export function topicsEnrichmentCacheHealthy(): boolean {
  return isCacheNotifyConnected();
}
