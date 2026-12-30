// Pure helper functions for EvoBioRadar V9.23 Topics ↔ Trends ↔ Software crosswalk
// and synced annotation deduplication. Zero DB / I/O imports for easy unit testing.

export interface IndustryTopicLite {
  slug: string;
  name: string;
  group: string;
  definition: string;
  tags: string[];
  entityId: string | null;
  aliases: string[];
}

export interface TrendTopicLite {
  slug: string;
  name: string;
  nameEn?: string | null;
  status: string;
  growthFold?: number;
  growthGAdj?: number;
  count30d: number;
  count7d?: number;
  monthlyBaseline?: number;
  yearlyCounts?: Record<string, number> | null;
  tags?: string[];
}

export interface PersonalTopicLite {
  slug: string;
  label: string;
  weight: number;
  tags: string[];
  hint?: string | null;
}

export interface SoftwareLite {
  slug: string;
  name: string;
  latestVersion: string | null;
  repo: string | null;
  homepage: string | null;
}

export interface TopicCrosswalkEntry {
  slug: string;
  isCoreFocus: boolean;
  personalWeight: number;
  personalHint: string | null;
  trend: {
    slug: string;
    name: string;
    status: string;
    growthFold: number;
    growthGAdj: number;
    count30d: number;
    sparkline: number[];
  } | null;
  software: {
    slug: string;
    name: string;
    latestVersion: string | null;
    repo: string | null;
    homepage: string | null;
  } | null;
}

export interface ReverseTopicLink {
  slug: string;
  name: string;
}

function normKey(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9\u4e00-\u9fff]+/g, "");
}

function tagOverlapCount(a: readonly string[], b: readonly string[]): number {
  if (a.length === 0 || b.length === 0) return 0;
  const setB = new Set(b.map((t) => t.trim().toLowerCase()).filter(Boolean));
  let hits = 0;
  for (const tag of a) {
    const key = tag.trim().toLowerCase();
    if (key && setB.has(key)) hits++;
  }
  return hits;
}

function extractSparkline(yearlyCounts: Record<string, number> | null | undefined): number[] {
  if (!yearlyCounts || typeof yearlyCounts !== "object") return [];
  return Object.entries(yearlyCounts)
    .filter(([k, v]) => /^\d{4}$/.test(k) && Number.isFinite(Number(v)))
    .sort(([a], [b]) => a.localeCompare(b))
    .slice(-10)
    .map(([, v]) => Math.max(0, Number(v)));
}

function matchPersonalTopic(
  topic: IndustryTopicLite,
  personalTopics: readonly PersonalTopicLite[],
): PersonalTopicLite | null {
  const exact = personalTopics.find((p) => p.slug === topic.slug);
  if (exact) return exact;
  let best: PersonalTopicLite | null = null;
  let bestHits = 0;
  for (const p of personalTopics) {
    const hits = tagOverlapCount(topic.tags, p.tags);
    if (hits > bestHits || (hits > 0 && hits === bestHits && p.weight > (best?.weight ?? 0))) {
      best = p;
      bestHits = hits;
    }
  }
  return best;
}

function matchTrendTopic(
  topic: IndustryTopicLite,
  trendTopics: readonly TrendTopicLite[],
  curatedTrendTagsBySlug: Readonly<Record<string, readonly string[]>>,
): TrendTopicLite | null {
  if (topic.group !== "field") {
    const exactNonField = trendTopics.find((tr) => tr.slug === topic.slug);
    return exactNonField ?? null;
  }
  const exact = trendTopics.find((tr) => tr.slug === topic.slug);
  if (exact) return exact;

  let best: TrendTopicLite | null = null;
  let bestScore = 0;
  for (const tr of trendTopics) {
    const trTags = tr.tags && tr.tags.length > 0 ? tr.tags : (curatedTrendTagsBySlug[tr.slug] ?? []);
    const hits = tagOverlapCount(topic.tags, trTags);
    if (hits === 0) continue;
    // Slight bonus when the trend name contains the topic name or vice versa.
    const nameMatch = tr.name.includes(topic.name.slice(0, 4)) || topic.name.includes(tr.name.slice(0, 4)) ? 0.5 : 0;
    const score = hits + nameMatch + (tr.count30d > 0 ? 0.1 : 0);
    if (score > bestScore) {
      best = tr;
      bestScore = score;
    }
  }
  return best;
}

function matchSoftwareForTopic(
  topic: IndustryTopicLite,
  softwareList: readonly SoftwareLite[],
): SoftwareLite | null {
  if (topic.group !== "company" && !topic.entityId) return null;
  const candidateKeys = new Set(
    [topic.slug, topic.entityId ?? "", topic.name, ...topic.aliases]
      .map((x) => normKey(x))
      .filter((x) => x.length >= 2),
  );
  for (const sw of softwareList) {
    if (sw.slug === topic.slug) return sw;
  }
  for (const sw of softwareList) {
    if (candidateKeys.has(normKey(sw.slug)) || candidateKeys.has(normKey(sw.name))) {
      return sw;
    }
  }
  return null;
}

export function buildTopicCrosswalk(
  industryTopics: readonly IndustryTopicLite[],
  trendTopics: readonly TrendTopicLite[],
  personalTopics: readonly PersonalTopicLite[],
  softwareList: readonly SoftwareLite[],
  curatedTrendTagsBySlug: Readonly<Record<string, readonly string[]>> = {},
): Record<string, TopicCrosswalkEntry> {
  const result: Record<string, TopicCrosswalkEntry> = {};
  for (const topic of industryTopics) {
    const personal = matchPersonalTopic(topic, personalTopics);
    const trend = matchTrendTopic(topic, trendTopics, curatedTrendTagsBySlug);
    const sw = matchSoftwareForTopic(topic, softwareList);
    const weight = personal?.weight ?? 0;
    result[topic.slug] = {
      slug: topic.slug,
      isCoreFocus: weight >= 15,
      personalWeight: weight,
      personalHint: personal?.hint ?? null,
      trend: trend
        ? {
            slug: trend.slug,
            name: trend.name,
            status: trend.status,
            growthFold: Number(trend.growthFold ?? 1),
            growthGAdj: Number(trend.growthGAdj ?? 0),
            count30d: Number(trend.count30d ?? 0),
            sparkline: (() => {
              const yearly = extractSparkline(trend.yearlyCounts);
              if (yearly.length >= 2) return yearly;
              const base = Number(trend.monthlyBaseline ?? 0);
              const c30 = Number(trend.count30d ?? 0);
              const c7 = Number(trend.count7d ?? 0);
              if (base > 0 || c30 > 0 || c7 > 0) {
                return [base, c30, Math.max(0, c7 * 4)];
              }
              return yearly;
            })(),
          }
        : null,
      software: sw
        ? {
            slug: sw.slug,
            name: sw.name,
            latestVersion: sw.latestVersion,
            repo: sw.repo,
            homepage: sw.homepage,
          }
        : null,
    };
  }
  return result;
}

export function buildReverseTopicLinks(
  industryTopics: readonly IndustryTopicLite[],
  crosswalk: Readonly<Record<string, TopicCrosswalkEntry>>,
): {
  trendToTopic: Record<string, ReverseTopicLink>;
  softwareToTopic: Record<string, ReverseTopicLink>;
} {
  const trendCandidates = new Map<string, Array<{ topic: IndustryTopicLite; rank: number }>>();
  const softwareToTopic: Record<string, ReverseTopicLink> = {};

  for (const topic of industryTopics) {
    const entry = crosswalk[topic.slug];
    if (!entry) continue;
    if (entry.trend) {
      const exactBonus = entry.trend.slug === topic.slug ? 1000 : 0;
      const list = trendCandidates.get(entry.trend.slug) ?? [];
      list.push({ topic, rank: exactBonus + entry.personalWeight });
      trendCandidates.set(entry.trend.slug, list);
    }
    if (entry.software && !softwareToTopic[entry.software.slug]) {
      softwareToTopic[entry.software.slug] = { slug: topic.slug, name: topic.name };
    }
  }

  const trendToTopic: Record<string, ReverseTopicLink> = {};
  for (const [trendSlug, candidates] of trendCandidates) {
    candidates.sort((a, b) => b.rank - a.rank);
    const winner = candidates[0]?.topic;
    if (winner) {
      trendToTopic[trendSlug] = { slug: winner.slug, name: winner.name };
    }
  }

  return { trendToTopic, softwareToTopic };
}

export interface DedupeableSyncedAnnotation {
  key: string;
  source: "bookmark" | "feedback" | "hot" | "clip";
  articleId: string;
  title: string;
  sourceName: string;
  label: string | null;
  note: string;
  tags: string[];
  url?: string | null;
  updatedAt: string;
}

function normalizeNoteCompare(note: string): string {
  return note.trim().replace(/\s+/g, " ");
}

/**
 * Deduplicate identical bookmark + feedback notes for the same articleId while
 * keeping hot/clip entries and distinct notes separate.
 */
export function dedupeSyncedAnnotations<T extends DedupeableSyncedAnnotation>(items: readonly T[]): T[] {
  const merged = new Map<string, T>();
  const passthrough: T[] = [];

  for (const item of items) {
    if (item.source === "bookmark" || item.source === "feedback") {
      const dedupeKey = `${item.articleId}::${normalizeNoteCompare(item.note)}`;
      const existing = merged.get(dedupeKey);
      if (!existing) {
        merged.set(dedupeKey, { ...item, tags: [...item.tags] });
      } else {
        const tagSet = new Set<string>([...existing.tags, ...item.tags]);
        const newer = item.updatedAt > existing.updatedAt ? item : existing;
        const primarySource = item.label && !existing.label ? item.source : existing.source;
        const primaryKey = primarySource === "feedback" ? `fb:${newer.articleId}` : `bm:${newer.articleId}`;
        merged.set(dedupeKey, {
          ...newer,
          key: primaryKey,
          source: primarySource,
          label: newer.label ?? existing.label ?? item.label ?? null,
          sourceName: existing.source === "bookmark" ? existing.sourceName : (item.source === "bookmark" ? item.sourceName : newer.sourceName),
          tags: [...tagSet],
          updatedAt: newer.updatedAt,
          url: newer.url ?? existing.url ?? item.url ?? null,
        });
      }
    } else {
      passthrough.push(item);
    }
  }

  return [...merged.values(), ...passthrough].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}
