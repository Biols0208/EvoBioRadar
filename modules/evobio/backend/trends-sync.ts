// Synchronizes V3.0 research topics, multi-window growth metrics, and co-occurrence network edges.
import { REPO_ROOT } from "@aihot/backend/config";
import { sql } from "@aihot/backend/db";
import { detectTaxonGroup } from "./extractors.ts";
import {
  buildCooccurrenceEdges,
  computeTrendMetrics,
  discoverCandidatePhrases,
  extractAuthorTeamKey,
  isPersonalBiasedTrendArticle,
  isSyntheticJan1Date,
  loadResearchTopicsConfig,
  matchResearchTopics,
  type DiscoveryDoc,
  type TopicAssignmentRecord,
} from "./trends-math.ts";

const DAY_MS = 24 * 60 * 60 * 1000;

/** Seed or refresh curated research topics from config/research_topics.json. */
export async function seedResearchTopics(): Promise<number> {
  const cfg = loadResearchTopicsConfig(REPO_ROOT);
  let count = 0;
  for (const t of cfg.topics) {
    await sql`
      INSERT INTO evobio_research_topics (slug, name, name_en, source, description, updated_at)
      VALUES (${t.slug}, ${t.name}, ${t.nameEn}, 'curated', ${t.description}, now())
      ON CONFLICT (slug) DO UPDATE SET
        name = EXCLUDED.name,
        name_en = EXCLUDED.name_en,
        source = 'curated',
        description = EXCLUDED.description,
        updated_at = now()`;
    count++;
  }
  return count;
}

interface TrendArticleRow {
  article_id: string;
  source_id: string;
  source_tags: string[];
  author: string | null;
  title: string;
  text: string | null;
  tags: string[] | null;
  observed_at: Date;
  author_team_id: string | null;
  publication_time: string | null;
  backfill_kind: string | null;
  raw_via: string | null;
}

let activeTrendsRun: Promise<{
  topics: number;
  discovered: number;
  assignments: number;
  edges: number;
}> | null = null;

/**
 * Recompute all research topic assignments (curated + dynamically discovered phrases),
 * field-volume normalized growth rates, burst scores, independent-team filters, and co-occurrence edges.
 * Excludes software_release and community items so trend signals reflect independent studies only.
 * Coalesces concurrent calls via single-flight guard and writes atomically per table.
 */
export async function recomputeResearchTrends(now: Date = new Date()): Promise<{
  topics: number;
  discovered: number;
  assignments: number;
  edges: number;
}> {
  if (activeTrendsRun) return activeTrendsRun;
  activeTrendsRun = runRecomputeResearchTrends(now).finally(() => {
    activeTrendsRun = null;
  });
  return activeTrendsRun;
}

async function runRecomputeResearchTrends(now: Date): Promise<{
  topics: number;
  discovered: number;
  assignments: number;
  edges: number;
}> {
  const cfg = loadResearchTopicsConfig(REPO_ROOT);
  await seedResearchTopics();

  const since4y = new Date(now.getTime() - 4 * 365 * DAY_MS);
  const since365 = new Date(now.getTime() - 365 * DAY_MS);
  const since30 = new Date(now.getTime() - 30 * DAY_MS);
  const since120 = new Date(now.getTime() - 120 * DAY_MS);
  const since90 = new Date(now.getTime() - 90 * DAY_MS);
  const since7 = new Date(now.getTime() - 7 * DAY_MS);

  const rows = await sql<TrendArticleRow[]>`
    SELECT
      a.id AS article_id,
      a.source_id,
      s.tags AS source_tags,
      a.author,
      coalesce(p.title, a.title) AS title,
      coalesce(p.summary, a.excerpt, left(a.body_text, 1200)) AS text,
      p.tags AS tags,
      coalesce(a.published_at, a.discovered_at) AS observed_at,
      e.author_team_id,
      a.publication_time,
      a.raw->'_aihot'->>'backfill' AS backfill_kind,
      a.raw->>'via' AS raw_via
    FROM articles a
    JOIN sources s ON s.id = a.source_id
    LEFT JOIN publications p ON p.article_id = a.id
    LEFT JOIN evobio_paper_metadata m ON m.article_id = a.id
    LEFT JOIN evobio_paper_enrichment e ON e.article_id = a.id
    WHERE coalesce(a.published_at, a.discovered_at) >= ${since4y}
      AND (p.visibility IS NULL OR p.visibility = 'public')
      AND a.source_id NOT LIKE 'gh-%'
      AND a.source_id <> 'external-evoldir'
      AND a.source_id NOT IN ('epmc-pubmed-evobio-focus', 'epmc-journals-fish-aquaculture')
      AND a.source_id NOT LIKE 'custom-journal-%'
      AND coalesce(a.raw->'_aihot'->>'backfill', '') NOT IN ('domain-backfill', 'journal-backfill')
      AND coalesce(a.raw->>'via', '') NOT IN ('evobio-doi-import', 'evobio-lab-promote')
      AND NOT ('软件更新' = ANY(s.tags))
      AND NOT ('社区' = ANY(s.tags))
      AND coalesce(m.version_status, 'unknown') NOT IN ('software_release', 'community')
    ORDER BY coalesce(a.published_at, a.discovered_at) DESC
    LIMIT 60000`;

  let totalField30d = 0;
  let totalFieldPrev90 = 0;
  const recentDiscoveryDocs: DiscoveryDoc[] = [];
  const docMeta = new Map<string, { authorTeamKey: string; taxonGroup: string; observedAt: Date }>();
  const allAssignments: TopicAssignmentRecord[] = [];
  const assignmentRows: Array<{
    article_id: string;
    topic_slug: string;
    confidence: number;
    author_team_key: string;
    taxon_group: string;
    observed_at: Date;
  }> = [];

  const syntheticJan1Ids = new Set<string>();
  for (const row of rows) {
    // Exclude personal-interest queries, targeted backfills, and manual DOI/PI imports from the unbiased trend pool.
    if (isPersonalBiasedTrendArticle({ sourceId: row.source_id, backfillKind: row.backfill_kind, via: row.raw_via })) {
      continue;
    }
    const syntheticJan1 = isSyntheticJan1Date(row.observed_at, row.publication_time, row.backfill_kind);
    if (syntheticJan1) syntheticJan1Ids.add(row.article_id);

    const t = row.observed_at.getTime();
    if (!syntheticJan1) {
      if (t >= since30.getTime()) totalField30d++;
      else if (t >= since120.getTime()) totalFieldPrev90++;
    }

    const teamKey = row.author_team_id || extractAuthorTeamKey(row.author, row.source_id);
    const taxonGroup = detectTaxonGroup(`${row.title}\n${row.text ?? ""}`);
    docMeta.set(row.article_id, { authorTeamKey: teamKey, taxonGroup, observedAt: row.observed_at });

    if (!syntheticJan1 && t >= since120.getTime()) {
      recentDiscoveryDocs.push({
        articleId: row.article_id,
        title: row.title,
        authorTeamKey: teamKey,
        taxonGroup,
        observedAt: row.observed_at,
      });
    }

    const matches = matchResearchTopics(
      { title: row.title, text: row.text ?? "", tags: row.tags ?? [] },
      cfg.topics,
    );
    for (const m of matches) {
      assignmentRows.push({
        article_id: row.article_id,
        topic_slug: m.slug,
        confidence: m.confidence,
        author_team_key: teamKey,
        taxon_group: taxonGroup,
        observed_at: row.observed_at,
      });
      allAssignments.push({
        articleId: row.article_id,
        topicSlug: m.slug,
        taxonGroup,
        observedAt: row.observed_at,
      });
    }
  }

  // Dynamic phrase discovery over the last 120 days (excluding curated topic keywords).
  const existingKeywords = cfg.topics.flatMap((t) => [t.name.toLowerCase(), (t.nameEn ?? "").toLowerCase(), ...t.keywords]);
  const discovered = discoverCandidatePhrases(recentDiscoveryDocs, {
    existingKeywords,
    minStudies: 2,
    minTeams: 2,
    maxTopics: 20,
  });

  const activeDiscSlugs = new Set<string>();
  for (const d of discovered) {
    activeDiscSlugs.add(d.slug);
    await sql`
      INSERT INTO evobio_research_topics (slug, name, name_en, source, description, updated_at)
      VALUES (${d.slug}, ${d.name}, ${d.phrase}, 'discovered', ${`动态发现短语（近 120 天跨 ${d.teamCount} 个独立团队出现 ${d.docCount} 次）`}, now())
      ON CONFLICT (slug) DO UPDATE SET
        name = EXCLUDED.name,
        name_en = EXCLUDED.name_en,
        description = EXCLUDED.description,
        updated_at = now()`;

    for (const articleId of d.articleIds) {
      const meta = docMeta.get(articleId);
      if (!meta) continue;
      assignmentRows.push({
        article_id: articleId,
        topic_slug: d.slug,
        confidence: 0.7,
        author_team_key: meta.authorTeamKey,
        taxon_group: meta.taxonGroup,
        observed_at: meta.observedAt,
      });
      allAssignments.push({
        articleId,
        topicSlug: d.slug,
        taxonGroup: meta.taxonGroup,
        observedAt: meta.observedAt,
      });
    }
  }

  // Upsert article-topic mappings (deduplicated by article_id + topic_slug).
  const validTopicSlugs = new Set<string>([...cfg.topics.map((t) => t.slug), ...activeDiscSlugs]);
  const uniqueMap = new Map<string, (typeof assignmentRows)[number]>();
  for (const r of assignmentRows) {
    uniqueMap.set(`${r.article_id}||${r.topic_slug}`, r);
  }
  const dedupedAssignments = Array.from(uniqueMap.values());

  // Refresh mappings atomically so readers never see empty/partial trend data mid-recompute.
  const chunkSize = 200;
  await sql.begin(async (tx) => {
    await tx`DELETE FROM evobio_article_topics WHERE observed_at >= ${since4y}`;
    for (let i = 0; i < dedupedAssignments.length; i += chunkSize) {
      const chunk = dedupedAssignments.slice(i, i + chunkSize);
      await tx`
        INSERT INTO evobio_article_topics ${tx(chunk, "article_id", "topic_slug", "confidence", "author_team_key", "taxon_group", "observed_at")}
        ON CONFLICT (article_id, topic_slug) DO UPDATE SET
          confidence = EXCLUDED.confidence,
          author_team_key = EXCLUDED.author_team_key,
          taxon_group = EXCLUDED.taxon_group,
          observed_at = EXCLUDED.observed_at`;
    }
  });

  // Remove stale discovered topics that are no longer active.
  if (activeDiscSlugs.size > 0) {
    await sql`
      DELETE FROM evobio_research_topics
      WHERE source = 'discovered' AND NOT (slug = ANY(${Array.from(activeDiscSlugs)}))`;
  } else {
    await sql`DELETE FROM evobio_research_topics WHERE source = 'discovered'`;
  }

  // Aggregate per-topic window stats.
  interface TopicStats {
    a7: Set<string>;
    a30: Set<string>;
    aPrev90: Set<string>;
    a90: Set<string>;
    a365: Set<string>;
    teams30: Set<string>;
    taxa30: Set<string>;
    samples: Array<{ id: string; t: number }>;
  }
  const statsMap = new Map<string, TopicStats>();
  for (const slug of validTopicSlugs) {
    statsMap.set(slug, {
      a7: new Set(),
      a30: new Set(),
      aPrev90: new Set(),
      a90: new Set(),
      a365: new Set(),
      teams30: new Set(),
      taxa30: new Set(),
      samples: [],
    });
  }

  for (const r of dedupedAssignments) {
    const st = statsMap.get(r.topic_slug);
    if (!st) continue;
    const t = r.observed_at.getTime();
    const isSynthetic = syntheticJan1Ids.has(r.article_id);
    if (t >= since365.getTime()) st.a365.add(r.article_id);
    if (!isSynthetic) {
      if (t >= since90.getTime()) st.a90.add(r.article_id);
      if (t >= since30.getTime()) {
        st.a30.add(r.article_id);
        st.teams30.add(r.author_team_key);
        if (r.taxon_group && r.taxon_group !== "other") st.taxa30.add(r.taxon_group);
      } else if (t >= since120.getTime()) {
        st.aPrev90.add(r.article_id);
      }
      if (t >= since7.getTime()) st.a7.add(r.article_id);
    }
    st.samples.push({ id: r.article_id, t });
  }

  for (const [slug, st] of statsMap.entries()) {
    const metrics = computeTrendMetrics({
      count7d: st.a7.size,
      count30d: st.a30.size,
      countPrev90: st.aPrev90.size,
      totalField30d,
      totalFieldPrev90,
      independentTeams30d: st.teams30.size,
      taxonSpread30d: st.taxa30.size,
    });
    const taxa30d = Array.from(st.taxa30).sort();
    const seenSample = new Set<string>();
    const sampleArticleIds: string[] = [];
    for (const s of st.samples.sort((a, b) => b.t - a.t)) {
      if (seenSample.has(s.id)) continue;
      seenSample.add(s.id);
      sampleArticleIds.push(s.id);
      if (sampleArticleIds.length >= 6) break;
    }

    await sql`
      UPDATE evobio_research_topics SET
        count_7d = ${st.a7.size},
        count_30d = ${st.a30.size},
        count_prev90 = ${st.aPrev90.size},
        count_90d = ${st.a90.size},
        count_365d = ${st.a365.size},
        monthly_baseline = ${metrics.monthlyBaseline},
        growth_fold = ${metrics.growthFold},
        growth_g = ${metrics.growthG},
        growth_g_adj = ${metrics.growthGAdj},
        burst_score = ${metrics.burstScore},
        independent_teams_30d = ${st.teams30.size},
        taxon_spread_30d = ${taxa30d.length},
        taxa_30d = ${taxa30d},
        status = ${metrics.status},
        sample_article_ids = ${sampleArticleIds},
        updated_at = now()
      WHERE slug = ${slug}`;
  }

  // Recompute topic co-occurrence edges atomically.
  const edges = buildCooccurrenceEdges(allAssignments, now);
  await sql.begin(async (tx) => {
    await tx`DELETE FROM evobio_topic_cooccurrence`;
    for (let i = 0; i < edges.length; i += chunkSize) {
      const chunk = edges.slice(i, i + chunkSize).map((e) => ({
        topic_a: e.topicA,
        topic_b: e.topicB,
        weight_30d: e.weight30d,
        weight_90d: e.weight90d,
        weight_365d: e.weight365d,
        shared_taxa: e.sharedTaxa,
        sample_article_ids: e.sampleArticleIds,
        updated_at: now,
      }));
      await tx`
        INSERT INTO evobio_topic_cooccurrence ${tx(chunk, "topic_a", "topic_b", "weight_30d", "weight_90d", "weight_365d", "shared_taxa", "sample_article_ids", "updated_at")}
        ON CONFLICT (topic_a, topic_b) DO UPDATE SET
          weight_30d = EXCLUDED.weight_30d,
          weight_90d = EXCLUDED.weight_90d,
          weight_365d = EXCLUDED.weight_365d,
          shared_taxa = EXCLUDED.shared_taxa,
          sample_article_ids = EXCLUDED.sample_article_ids,
          updated_at = EXCLUDED.updated_at`;
    }
  });

  return {
    topics: validTopicSlugs.size,
    discovered: discovered.length,
    assignments: dedupedAssignments.length,
    edges: edges.length,
  };
}
