// Pure trend detection math, topic matching, phrase discovery, and co-occurrence network builders.
// Zero DB, zero network: safe to reuse in standalone tests.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import type { TrendHorizonKey, TrendHorizonMetric, TrendStatus } from "../shared/types.ts";

export interface ResearchTopicConfigItem {
  slug: string;
  name: string;
  nameEn: string | null;
  openalexQuery?: string;
  description: string | null;
  tags: string[];
  keywords: string[];
  excludeKeywords: string[];
}

export interface ResearchTopicsConfig {
  version: string;
  topics: ResearchTopicConfigItem[];
}

let topicsCache: { root: string; value: ResearchTopicsConfig } | null = null;

export function loadResearchTopicsConfig(repoRoot: string): ResearchTopicsConfig {
  if (topicsCache && topicsCache.root === repoRoot) return topicsCache.value;
  const parsed = JSON.parse(
    readFileSync(path.join(repoRoot, "config/research_topics.json"), "utf8"),
  ) as ResearchTopicsConfig;
  topicsCache = { root: repoRoot, value: parsed };
  return parsed;
}

/**
 * Derive an independent research team key from an author string (last author surname)
 * to dampen single-lab publication spikes. Falls back to source:<sourceId>.
 */
export function extractAuthorTeamKey(author: string | null | undefined, sourceId: string | null | undefined): string {
  const fallback = `source:${(sourceId || "unknown").trim().toLowerCase()}`;
  if (!author || !author.trim()) return fallback;
  const cleaned = author
    .replace(/\bet\s+al\.?/gi, "")
    .replace(/\[[^\]]*\]|\([^)]*\)/g, " ")
    .trim();
  const parts = cleaned
    .split(/(?:[,;|\n]|\band\b)/i)
    .map((p) => p.trim())
    .filter((p) => p.length >= 2);
  if (parts.length === 0) return fallback;
  const lastAuthor = parts[parts.length - 1]!;
  // If author looks like "Surname, I." originally split by comma, pick the token with >=2 letters closest to surname.
  const tokens = lastAuthor
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .split(/[^a-z0-9\u4e00-\u9fff]+/)
    .filter((t) => t.length >= 2);
  if (tokens.length === 0) {
    const firstTokens = parts[0]!
      .normalize("NFKD")
      .replace(/[\u0300-\u036f]/g, "")
      .toLowerCase()
      .split(/[^a-z0-9\u4e00-\u9fff]+/)
      .filter((t) => t.length >= 2);
    if (firstTokens.length === 0) return fallback;
    return `team:${firstTokens[firstTokens.length - 1]!}`;
  }
  const surname = tokens[tokens.length - 1]!;
  return surname.length >= 2 ? `team:${surname}` : fallback;
}

export interface TopicMatchInput {
  title: string;
  text: string;
  tags: readonly string[];
}

export interface TopicMatchResult {
  slug: string;
  confidence: number;
}

/** Match an article against curated research topics (multi-topic allowed). */
export function matchResearchTopics(input: TopicMatchInput, topics: readonly ResearchTopicConfigItem[]): TopicMatchResult[] {
  const haystack = `${input.title}\n${input.text}`.toLowerCase();
  const tagSet = new Set(input.tags);
  const matches: TopicMatchResult[] = [];

  for (const topic of topics) {
    if (topic.excludeKeywords.some((kw) => kw && haystack.includes(kw.toLowerCase()))) continue;
    const tagHit = topic.tags.some((t) => tagSet.has(t));
    let kwHits = 0;
    for (const kw of topic.keywords) {
      if (kw && haystack.includes(kw.toLowerCase())) kwHits++;
    }
    if (!tagHit && kwHits === 0) continue;
    const confidence = Math.min(1, Number((0.45 + (tagHit ? 0.25 : 0) + Math.min(kwHits, 3) * 0.1).toFixed(2)));
    matches.push({ slug: topic.slug, confidence });
  }

  return matches.sort((a, b) => b.confidence - a.confidence || a.slug.localeCompare(b.slug));
}

const STOPWORDS = new Set([
  "a", "an", "the", "and", "or", "but", "for", "nor", "of", "in", "on", "at", "to", "by", "from", "with",
  "into", "over", "under", "across", "between", "through", "during", "before", "after", "within", "without",
  "via", "using", "used", "use", "based", "toward", "towards", "among", "against", "about", "as", "is", "are",
  "was", "were", "be", "been", "being", "has", "have", "had", "do", "does", "did", "can", "may", "might", "will",
  "would", "could", "should", "this", "that", "these", "those", "its", "their", "our", "we", "they", "it", "not",
  "no", "new", "novel", "first", "high", "low", "large", "small", "multi", "study", "studies", "analysis",
  "analyses", "method", "methods", "approach", "approaches", "model", "models", "modeling", "framework", "tool",
  "tools", "software", "package", "pipeline", "data", "dataset", "datasets", "resource", "resources", "effect",
  "effects", "role", "roles", "evidence", "insight", "insights", "reveals", "reveal", "revealed", "shows", "show",
  "driven", "associated", "linked", "related", "potential", "comprehensive", "comparative", "genome", "genomes",
  "genomic", "species", "gene", "genes", "genetic", "sequence", "sequences", "sequencing", "evolution",
  "evolutionary", "biology", "biological", "molecular", "functional", "human", "mouse", "plant", "plants",
  "fish", "animal", "animals", "cell", "cells", "cellular", "protein", "proteins", "population", "populations",
  "biorxiv", "medrxiv", "preprint", "release", "version", "update", "review",
]);

export interface DiscoveryDoc {
  articleId: string;
  title: string;
  authorTeamKey: string;
  taxonGroup: string;
  observedAt: Date;
}

export interface DiscoveredTopic {
  slug: string;
  name: string;
  phrase: string;
  articleIds: string[];
  teamCount: number;
  docCount: number;
}

function isInformativeToken(tok: string): boolean {
  return tok.length >= 3 && /^[a-z][a-z0-9-]*$/.test(tok) && !STOPWORDS.has(tok) && !/^\d+$/.test(tok);
}

/**
 * Dynamically discover emerging 2-3 word biological phrases from titles.
 * Requires >=2 independent studies AND >=2 independent author teams to avoid single-lab artifacts.
 */
export function discoverCandidatePhrases(
  docs: readonly DiscoveryDoc[],
  opts: { existingKeywords?: readonly string[]; minStudies?: number; minTeams?: number; maxTopics?: number } = {},
): DiscoveredTopic[] {
  const minStudies = opts.minStudies ?? 2;
  const minTeams = opts.minTeams ?? 2;
  const maxTopics = opts.maxTopics ?? 20;
  const existing = new Set((opts.existingKeywords ?? []).map((k) => k.trim().toLowerCase()).filter(Boolean));

  const bucket = new Map<string, { articles: Set<string>; teams: Set<string>; phrase: string }>();

  for (const doc of docs) {
    const cleanTitle = doc.title
      .replace(/^\[[^\]]+\]\s*/g, "")
      .toLowerCase()
      .replace(/[^a-z0-9-\s]/g, " ")
      .replace(/\s+/g, " ")
      .trim();
    const tokens = cleanTitle.split(" ").filter(Boolean);
    const seenInDoc = new Set<string>();

    for (let n = 2; n <= 3; n++) {
      for (let i = 0; i <= tokens.length - n; i++) {
        const slice = tokens.slice(i, i + n);
        // Require boundary tokens to be informative and at least 2 informative tokens overall.
        if (!isInformativeToken(slice[0]!) || !isInformativeToken(slice[n - 1]!)) continue;
        const informativeCount = slice.filter(isInformativeToken).length;
        if (informativeCount < 2) continue;
        const phrase = slice.join(" ");
        if (phrase.length < 8 || phrase.length > 48) continue;
        if (existing.has(phrase)) continue;
        // Skip if every informative token is identical (e.g. "foo foo").
        if (new Set(slice).size < slice.length) continue;
        if (seenInDoc.has(phrase)) continue;
        seenInDoc.add(phrase);

        let entry = bucket.get(phrase);
        if (!entry) {
          entry = { articles: new Set(), teams: new Set(), phrase };
          bucket.set(phrase, entry);
        }
        entry.articles.add(doc.articleId);
        entry.teams.add(doc.authorTeamKey);
      }
    }
  }

  const candidates: DiscoveredTopic[] = [];
  for (const entry of bucket.values()) {
    if (entry.articles.size < minStudies || entry.teams.size < minTeams) continue;
    const hash = createHash("sha256").update(entry.phrase).digest("hex").slice(0, 10);
    candidates.push({
      slug: `disc-${hash}`,
      name: entry.phrase,
      phrase: entry.phrase,
      articleIds: Array.from(entry.articles),
      teamCount: entry.teams.size,
      docCount: entry.articles.size,
    });
  }

  candidates.sort((a, b) => b.teamCount - a.teamCount || b.docCount - a.docCount || a.phrase.localeCompare(b.phrase));

  // Deduplicate overlapping bigrams subsumed by a stronger trigram with identical article coverage.
  const selected: DiscoveredTopic[] = [];
  for (const cand of candidates) {
    const subsumed = selected.some(
      (s) => s.phrase.includes(cand.phrase) && s.docCount >= cand.docCount,
    );
    if (subsumed) continue;
    selected.push(cand);
    if (selected.length >= maxTopics) break;
  }
  return selected;
}

export interface TrendMetricsInput {
  count7d: number;
  count30d: number;
  countPrev90: number;
  totalField30d: number;
  totalFieldPrev90: number;
  independentTeams30d: number;
  taxonSpread30d: number;
}

export interface TrendMetricsResult {
  monthlyBaseline: number;
  growthFold: number;
  growthG: number;
  growthGAdj: number;
  burstScore: number;
  status: TrendStatus;
}

function round3(n: number): number {
  return Math.round(n * 1000) / 1000;
}

/**
 * Compute multi-window growth rate G = log2((N_30 + 1) / (N_prev90/3 + 1)),
 * field-volume normalized G_adj, short-term burst score, and trend status
 * with independent-team filtering against single-lab spikes.
 */
export function computeTrendMetrics(input: TrendMetricsInput): TrendMetricsResult {
  const count7d = Math.max(0, input.count7d);
  const count30d = Math.max(0, input.count30d);
  const countPrev90 = Math.max(0, input.countPrev90);
  const totalField30d = Math.max(0, input.totalField30d);
  const totalFieldPrev90 = Math.max(0, input.totalFieldPrev90);
  const independentTeams30d = Math.max(0, input.independentTeams30d);

  const monthlyBaseline = countPrev90 / 3;
  const growthFold = (count30d + 1) / (monthlyBaseline + 1);
  const growthG = Math.log2(growthFold);

  const rawFieldScale = (totalField30d + 10) / (totalFieldPrev90 / 3 + 10);
  const fieldScale = Math.max(0.5, Math.min(2.0, rawFieldScale));
  const growthGAdj = Math.log2((count30d + 1) / (monthlyBaseline * fieldScale + 1));

  const burstScore = (count7d + 0.5) / (count30d / 4.28 + 0.5);

  let status: TrendStatus;
  if (count30d >= 2 && growthGAdj >= 0.5 && independentTeams30d < 2) {
    status = "single_lab_spike";
  } else if (count30d >= 5 && growthGAdj >= 0.8 && independentTeams30d >= 3) {
    status = "surging";
  } else if (count30d >= 3 && growthGAdj >= 0.4 && independentTeams30d >= 2) {
    status = "growing";
  } else if (
    independentTeams30d >= 2 &&
    ((count30d >= 2 && growthGAdj >= 0.5) || (count7d >= 2 && burstScore >= 2.0))
  ) {
    status = "emerging";
  } else if (countPrev90 >= 3 && growthGAdj <= -0.4) {
    status = "cooling";
  } else if (count30d >= 2) {
    status = "stable";
  } else {
    status = "low_base";
  }

  return {
    monthlyBaseline: round3(monthlyBaseline),
    growthFold: round3(growthFold),
    growthG: round3(growthG),
    growthGAdj: round3(growthGAdj),
    burstScore: round3(burstScore),
    status,
  };
}

export interface TopicAssignmentRecord {
  articleId: string;
  topicSlug: string;
  taxonGroup: string;
  observedAt: Date;
}

export interface CooccurrenceEdgeRecord {
  topicA: string;
  topicB: string;
  weight30d: number;
  weight90d: number;
  weight365d: number;
  sharedTaxa: string[];
  sampleArticleIds: string[];
}

const DAY_MS = 24 * 60 * 60 * 1000;

/** Build undirected (topicA < topicB) co-occurrence edges across 30d/90d/365d windows. */
export function buildCooccurrenceEdges(
  assignments: readonly TopicAssignmentRecord[],
  now: Date = new Date(),
): CooccurrenceEdgeRecord[] {
  const byArticle = new Map<string, { topics: Set<string>; taxonGroup: string; observedAt: Date }>();
  for (const a of assignments) {
    let entry = byArticle.get(a.articleId);
    if (!entry) {
      entry = { topics: new Set(), taxonGroup: a.taxonGroup || "other", observedAt: a.observedAt };
      byArticle.set(a.articleId, entry);
    }
    entry.topics.add(a.topicSlug);
    if (a.observedAt.getTime() > entry.observedAt.getTime()) entry.observedAt = a.observedAt;
    if (entry.taxonGroup === "other" && a.taxonGroup && a.taxonGroup !== "other") {
      entry.taxonGroup = a.taxonGroup;
    }
  }

  const nowMs = now.getTime();
  const edgeMap = new Map<
    string,
    {
      topicA: string;
      topicB: string;
      weight30d: number;
      weight90d: number;
      weight365d: number;
      taxa: Set<string>;
      samples: Array<{ id: string; t: number }>;
    }
  >();

  for (const [articleId, entry] of byArticle.entries()) {
    const topics = Array.from(entry.topics).sort();
    if (topics.length < 2) continue;
    const ageDays = (nowMs - entry.observedAt.getTime()) / DAY_MS;
    if (ageDays > 365) continue;

    for (let i = 0; i < topics.length; i++) {
      for (let j = i + 1; j < topics.length; j++) {
        const topicA = topics[i]!;
        const topicB = topics[j]!;
        const key = `${topicA}||${topicB}`;
        let edge = edgeMap.get(key);
        if (!edge) {
          edge = {
            topicA,
            topicB,
            weight30d: 0,
            weight90d: 0,
            weight365d: 0,
            taxa: new Set(),
            samples: [],
          };
          edgeMap.set(key, edge);
        }
        edge.weight365d++;
        if (ageDays <= 90) edge.weight90d++;
        if (ageDays <= 30) edge.weight30d++;
        if (entry.taxonGroup && entry.taxonGroup !== "other") edge.taxa.add(entry.taxonGroup);
        edge.samples.push({ id: articleId, t: entry.observedAt.getTime() });
      }
    }
  }

  return Array.from(edgeMap.values())
    .map((e) => ({
      topicA: e.topicA,
      topicB: e.topicB,
      weight30d: e.weight30d,
      weight90d: e.weight90d,
      weight365d: e.weight365d,
      sharedTaxa: Array.from(e.taxa).sort(),
      sampleArticleIds: e.samples
        .sort((a, b) => b.t - a.t)
        .slice(0, 5)
        .map((s) => s.id),
    }))
    .sort((a, b) => b.weight90d - a.weight90d || b.weight30d - a.weight30d || b.weight365d - a.weight365d);
}

const HORIZON_LABEL: Record<TrendHorizonKey, string> = {
  "1m": "每月",
  "6m": "每半年",
  "1y": "每年",
  "2y": "每两年",
};

function monthKey(year: number, monthIndex0: number): string {
  const m = String(monthIndex0 + 1).padStart(2, "0");
  return `${year}-${m}`;
}

function addMonths(year: number, monthIndex0: number, delta: number): { year: number; month: number } {
  const total = year * 12 + monthIndex0 + delta;
  return { year: Math.floor(total / 12), month: ((total % 12) + 12) % 12 };
}

function buildHorizonMetric(
  horizon: TrendHorizonKey,
  currentCount: number,
  previousCount: number,
  dataSource: TrendHorizonMetric["dataSource"],
): TrendHorizonMetric {
  const cur = Math.max(0, Math.round(currentCount));
  const prev = Math.max(0, Math.round(previousCount));
  const growthFold = round3((cur + 1) / (prev + 1));
  const growthG = round3(Math.log2(growthFold));
  const growthPct = prev > 0 ? round3(((cur - prev) / prev) * 100) : cur > 0 ? 100 : 0;
  return {
    horizon,
    label: HORIZON_LABEL[horizon],
    currentCount: cur,
    previousCount: prev,
    growthFold,
    growthPct,
    growthG,
    dataSource,
  };
}

/**
 * Compute 1M / 6M / 1Y / 2Y multi-horizon comparisons by fusing local article dates
 * with OpenAlex 10-year historical yearly & 48-month monthly baselines (bucket max).
 */
export function computeMultiHorizonMetrics(input: {
  localDates?: readonly Date[];
  localDailyCounts?: ReadonlyArray<{ day: string; count: number }>;
  baselineMonthlyCounts?: Record<string, number> | null;
  baselineYearlyCounts?: Record<string, number> | null;
  now?: Date;
}): {
  horizons: Record<TrendHorizonKey, TrendHorizonMetric>;
  yearlyCounts: Record<string, number>;
} {
  const now = input.now ?? new Date();
  const baseMonthly = input.baselineMonthlyCounts ?? {};
  const baseYearly = input.baselineYearlyCounts ?? {};
  const hasBaseMonthly = Object.keys(baseMonthly).length > 0;
  const hasBaseYearly = Object.keys(baseYearly).length > 0;

  const localMonthly: Record<string, number> = {};
  const localYearly: Record<string, number> = {};
  const dailyBuckets: Array<{ ms: number; count: number }> = [];

  if (input.localDailyCounts && input.localDailyCounts.length > 0) {
    for (const row of input.localDailyCounts) {
      const cnt = Number(row.count) || 0;
      if (cnt <= 0 || !/^\d{4}-\d{2}-\d{2}/.test(row.day)) continue;
      const ms = Date.parse(`${row.day.slice(0, 10)}T12:00:00Z`);
      if (!Number.isFinite(ms)) continue;
      const yStr = row.day.slice(0, 4);
      const mk = row.day.slice(0, 7);
      localMonthly[mk] = (localMonthly[mk] ?? 0) + cnt;
      localYearly[yStr] = (localYearly[yStr] ?? 0) + cnt;
      dailyBuckets.push({ ms, count: cnt });
    }
  } else {
    for (const d of input.localDates ?? []) {
      const ms = d.getTime();
      if (!Number.isFinite(ms)) continue;
      const y = d.getUTCFullYear();
      const mk = monthKey(y, d.getUTCMonth());
      localMonthly[mk] = (localMonthly[mk] ?? 0) + 1;
      localYearly[String(y)] = (localYearly[String(y)] ?? 0) + 1;
      dailyBuckets.push({ ms, count: 1 });
    }
  }

  const curYear = now.getUTCFullYear();
  const curMonth = now.getUTCMonth();

  // Merge 10-year yearly counts (bucket max between local and OpenAlex baseline).
  const yearlyCounts: Record<string, number> = {};
  for (let y = curYear - 9; y <= curYear; y++) {
    const key = String(y);
    yearlyCounts[key] = Math.max(localYearly[key] ?? 0, Number(baseYearly[key] ?? 0) || 0);
  }

  const fusedMonthVal = (y: number, m0: number): number => {
    const k = monthKey(y, m0);
    return Math.max(localMonthly[k] ?? 0, Number(baseMonthly[k] ?? 0) || 0);
  };
  const sumMonths = (startOffset: number, count: number): number => {
    let sum = 0;
    for (let i = 0; i < count; i++) {
      const { year, month } = addMonths(curYear, curMonth, startOffset + i);
      sum += fusedMonthVal(year, month);
    }
    return sum;
  };
  const localSumDays = (startDaysAgo: number, endDaysAgo: number): number => {
    const nowMs = now.getTime();
    const startMs = nowMs - startDaysAgo * DAY_MS;
    const endMs = nowMs - endDaysAgo * DAY_MS;
    let n = 0;
    for (const b of dailyBuckets) {
      if (b.ms >= startMs && b.ms < endMs) n += b.count;
    }
    return n;
  };

  // 1M: use exact 30d vs prev 30d when local-only, else fuse with current/previous month buckets.
  const local1mCur = localSumDays(30, 0);
  const local1mPrev = localSumDays(60, 30);
  const m1Cur = hasBaseMonthly ? Math.max(local1mCur, sumMonths(0, 1)) : local1mCur;
  const m1Prev = hasBaseMonthly ? Math.max(local1mPrev, sumMonths(-1, 1)) : local1mPrev;
  const src1m: TrendHorizonMetric["dataSource"] = hasBaseMonthly
    ? (local1mCur > 0 || local1mPrev > 0 ? "fused" : "openalex_baseline")
    : "local";

  // 6M: last 6 calendar months vs previous 6 calendar months.
  const local6mCur = localSumDays(180, 0);
  const local6mPrev = localSumDays(360, 180);
  const m6Cur = hasBaseMonthly ? sumMonths(-5, 6) : local6mCur;
  const m6Prev = hasBaseMonthly ? sumMonths(-11, 6) : local6mPrev;
  const src6m: TrendHorizonMetric["dataSource"] = hasBaseMonthly
    ? (local6mCur > 0 || local6mPrev > 0 ? "fused" : "openalex_baseline")
    : "local";

  // 1Y: last 12 months (or current+yearly fallback) vs prior 12 months.
  const local1yCur = localSumDays(365, 0);
  const local1yPrev = localSumDays(730, 365);
  const y1Cur = hasBaseMonthly
    ? sumMonths(-11, 12)
    : hasBaseYearly
      ? (yearlyCounts[String(curYear)] ?? 0)
      : local1yCur;
  const y1Prev = hasBaseMonthly
    ? sumMonths(-23, 12)
    : hasBaseYearly
      ? (yearlyCounts[String(curYear - 1)] ?? 0)
      : local1yPrev;
  const src1y: TrendHorizonMetric["dataSource"] = hasBaseMonthly || hasBaseYearly
    ? (local1yCur > 0 || local1yPrev > 0 ? "fused" : "openalex_baseline")
    : "local";

  // 2Y: last 24 months / 2 years vs preceding 24 months / 2 years.
  const local2yCur = localSumDays(730, 0);
  const local2yPrev = localSumDays(1460, 730);
  const y2Cur = hasBaseYearly
    ? (yearlyCounts[String(curYear)] ?? 0) + (yearlyCounts[String(curYear - 1)] ?? 0)
    : hasBaseMonthly
      ? sumMonths(-23, 24)
      : local2yCur;
  const y2Prev = hasBaseYearly
    ? (yearlyCounts[String(curYear - 2)] ?? 0) + (yearlyCounts[String(curYear - 3)] ?? 0)
    : hasBaseMonthly
      ? sumMonths(-47, 24)
      : local2yPrev;
  const src2y: TrendHorizonMetric["dataSource"] = hasBaseYearly || hasBaseMonthly
    ? (local2yCur > 0 || local2yPrev > 0 ? "fused" : "openalex_baseline")
    : "local";

  return {
    horizons: {
      "1m": buildHorizonMetric("1m", m1Cur, m1Prev, src1m),
      "6m": buildHorizonMetric("6m", m6Cur, m6Prev, src6m),
      "1y": buildHorizonMetric("1y", y1Cur, y1Prev, src1y),
      "2y": buildHorizonMetric("2y", y2Cur, y2Prev, src2y),
    },
    yearlyCounts,
  };
}
