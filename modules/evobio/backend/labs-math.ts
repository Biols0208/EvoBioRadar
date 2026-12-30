// Pure focal labs & PI research trajectory builders.
// Zero DB, zero network: safe to reuse in standalone tests.
import { readFileSync } from "node:fs";
import path from "node:path";
import type { FocalLabDomain, LabEraItem, LabOverlapInfo, LabWorkItem } from "../shared/types.ts";

export interface FocalLabConfigEntry {
  slug: string;
  piName: string;
  labName: string;
  institution: string;
  country: string | null;
  domain: FocalLabDomain;
  orcid: string | null;
  searchQuery: string;
  institutionHint: string;
  focusAreas: string[];
  relevanceToMe: string | null;
  keyTools: string[];
}

export interface FocalLabsConfig {
  version: string;
  domains: Array<{ key: FocalLabDomain; label: string }>;
  labs: FocalLabConfigEntry[];
}

let labsConfigCache: { root: string; value: FocalLabsConfig } | null = null;

export function loadFocalLabsConfig(repoRoot: string): FocalLabsConfig {
  if (labsConfigCache && labsConfigCache.root === repoRoot) return labsConfigCache.value;
  const parsed = JSON.parse(readFileSync(path.join(repoRoot, "config/focal_labs.json"), "utf8")) as FocalLabsConfig;
  labsConfigCache = { root: repoRoot, value: parsed };
  return parsed;
}

export interface ParsedAuthorCandidate {
  openalexAuthorId: string;
  displayName: string;
  orcid: string | null;
  institutionName: string | null;
  institutionRor: string | null;
  worksCount: number;
  citedByCount: number;
  hIndex: number | null;
  yearlyWorks: Record<string, number>;
}

const ORCID_RE = /\b(\d{4}-\d{4}-\d{4}-\d{3}[\dX])\b/i;
const OPENALEX_AUTHOR_RE = /(?:^|\/)(A\d{4,})\b/i;

/** Normalize an ORCID string or URL into canonical NNNN-NNNN-NNNN-NNNC form (uppercase X). */
export function normalizeOrcid(raw: string | null | undefined): string | null {
  if (!raw || !raw.trim()) return null;
  const cleaned = raw.trim().replace(/^https?:\/\/(?:www\.)?orcid\.org\//i, "").replace(/^orcid:\s*/i, "");
  const m = ORCID_RE.exec(cleaned);
  return m ? m[1]!.toUpperCase() : null;
}

/** Normalize an OpenAlex author ID or URL (e.g. A1234567890). */
export function normalizeOpenAlexAuthorId(raw: string | null | undefined): string | null {
  if (!raw || !raw.trim()) return null;
  const m = OPENALEX_AUTHOR_RE.exec(raw.trim());
  return m ? m[1]!.toUpperCase() : null;
}

/** Extract display name from ORCID Public API v3.0 /person JSON. */
export function parseOrcidPersonName(payload: unknown): string | null {
  if (!payload || typeof payload !== "object") return null;
  const name = (payload as { name?: Record<string, unknown> }).name;
  if (!name || typeof name !== "object") return null;
  const credit = (name["credit-name"] as { value?: unknown } | undefined)?.value;
  if (typeof credit === "string" && credit.trim()) return credit.trim();
  const given = (name["given-names"] as { value?: unknown } | undefined)?.value;
  const family = (name["family-name"] as { value?: unknown } | undefined)?.value;
  const combined = [typeof given === "string" ? given.trim() : "", typeof family === "string" ? family.trim() : ""]
    .filter(Boolean)
    .join(" ");
  return combined || null;
}

function stripPrefix(raw: unknown, re: RegExp): string | null {
  if (typeof raw !== "string" || !raw.trim()) return null;
  return raw.trim().replace(re, "").replace(/\/+$/, "") || null;
}

/** Pick the best matching OpenAlex author candidate using institution hint + citation impact. */
export function parseOpenAlexAuthorCandidate(payload: unknown, institutionHint: string): ParsedAuthorCandidate | null {
  if (!payload || typeof payload !== "object") return null;
  const results = (payload as { results?: unknown }).results;
  if (!Array.isArray(results) || results.length === 0) return null;
  const hint = institutionHint.trim().toLowerCase();

  const scored = results
    .filter((r): r is Record<string, unknown> => Boolean(r && typeof r === "object"))
    .map((r) => {
      const affs = Array.isArray(r.last_known_institutions)
        ? r.last_known_institutions
        : r.last_known_institution
          ? [r.last_known_institution]
          : [];
      const instObj = (affs.find((a) => {
        const name = String((a as { display_name?: unknown })?.display_name ?? "").toLowerCase();
        return hint && name.includes(hint);
      }) ?? affs[0] ?? null) as { display_name?: unknown; ror?: unknown } | null;

      const instName = typeof instObj?.display_name === "string" ? instObj.display_name.trim() : null;
      const hintMatch = hint && instName ? instName.toLowerCase().includes(hint) : false;
      const cited = typeof r.cited_by_count === "number" && Number.isFinite(r.cited_by_count) ? Math.max(0, Math.floor(r.cited_by_count)) : 0;
      const works = typeof r.works_count === "number" && Number.isFinite(r.works_count) ? Math.max(0, Math.floor(r.works_count)) : 0;
      const summaryStats = r.summary_stats as { h_index?: unknown } | undefined;
      const hIndex = typeof summaryStats?.h_index === "number" && Number.isFinite(summaryStats.h_index)
        ? Math.max(0, Math.floor(summaryStats.h_index))
        : null;

      const yearlyWorks: Record<string, number> = {};
      if (Array.isArray(r.counts_by_year)) {
        for (const c of r.counts_by_year) {
          if (!c || typeof c !== "object") continue;
          const y = Number((c as { year?: unknown }).year);
          const wc = Number((c as { works_count?: unknown }).works_count ?? 0);
          if (Number.isInteger(y) && y >= 2000 && y <= 2100 && Number.isFinite(wc)) {
            yearlyWorks[String(y)] = Math.max(0, Math.floor(wc));
          }
        }
      }

      const openalexAuthorId = stripPrefix(r.id, /^https?:\/\/openalex\.org\//i);
      if (!openalexAuthorId) return null;

      return {
        rankScore: (hintMatch ? 1_000_000_000 : 0) + cited,
        candidate: {
          openalexAuthorId,
          displayName: String(r.display_name ?? ""),
          orcid: stripPrefix(r.orcid, /^https?:\/\/orcid\.org\//i),
          institutionName: instName,
          institutionRor: stripPrefix(instObj?.ror, /^https?:\/\/ror\.org\//i),
          worksCount: works,
          citedByCount: cited,
          hIndex,
          yearlyWorks,
        } satisfies ParsedAuthorCandidate,
      };
    })
    .filter((x): x is { rankScore: number; candidate: ParsedAuthorCandidate } => Boolean(x))
    .sort((a, b) => b.rankScore - a.rankScore);

  return scored[0]?.candidate ?? null;
}

function trimSnippet(raw: string, maxLen = 280): string {
  const clean = raw.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
  if (clean.length <= maxLen) return clean;
  return `${clean.slice(0, maxLen - 1).trim()}…`;
}

/** Reconstruct readable abstract text from OpenAlex abstract_inverted_index (zero LLM tokens). */
export function reconstructOpenAlexAbstract(invertedIndex: unknown, maxLen = 280): string | null {
  if (!invertedIndex || typeof invertedIndex !== "object" || Array.isArray(invertedIndex)) return null;
  const pairs: Array<[number, string]> = [];
  for (const [word, positions] of Object.entries(invertedIndex as Record<string, unknown>)) {
    if (!Array.isArray(positions)) continue;
    for (const pos of positions) {
      if (typeof pos === "number" && Number.isInteger(pos) && pos >= 0 && pos < 160) {
        pairs.push([pos, word]);
      }
    }
  }
  if (pairs.length === 0) return null;
  pairs.sort((a, b) => a[0] - b[0]);
  const text = pairs.slice(0, 75).map((p) => p[1]).join(" ");
  return text ? trimSnippet(text, maxLen) : null;
}

/** Normalize an OpenAlex work record into LabWorkItem. */
export function parseOpenAlexLabWork(raw: unknown): LabWorkItem | null {
  if (!raw || typeof raw !== "object") return null;
  const w = raw as Record<string, unknown>;
  const id = stripPrefix(w.id, /^https?:\/\/openalex\.org\//i);
  const title = typeof w.title === "string" && w.title.trim() ? w.title.trim() : null;
  if (!id || !title) return null;

  const year = typeof w.publication_year === "number" && Number.isInteger(w.publication_year) ? w.publication_year : null;
  const publishedDate = typeof w.publication_date === "string" && /^\d{4}-\d{2}-\d{2}/.test(w.publication_date)
    ? w.publication_date.slice(0, 10)
    : null;
  const doi = stripPrefix(w.doi, /^https?:\/\/(?:dx\.)?doi\.org\//i)?.toLowerCase() ?? null;
  const url = doi ? `https://doi.org/${doi}` : (typeof w.id === "string" ? w.id : null);
  const primaryLoc = w.primary_location as { source?: { display_name?: unknown } } | undefined;
  const journal = typeof primaryLoc?.source?.display_name === "string" ? primaryLoc.source.display_name.trim() : null;
  const citedByCount = typeof w.cited_by_count === "number" && Number.isFinite(w.cited_by_count)
    ? Math.max(0, Math.floor(w.cited_by_count))
    : 0;

  let authors: string | null = null;
  if (Array.isArray(w.authorships) && w.authorships.length > 0) {
    const names = w.authorships
      .map((a) => (a && typeof a === "object" ? (a as { author?: { display_name?: unknown } }).author?.display_name : null))
      .filter((n): n is string => typeof n === "string" && n.trim().length > 0)
      .map((n) => n.trim());
    if (names.length > 0) {
      authors = names.length > 3 ? `${names.slice(0, 3).join(", ")} et al.` : names.join(", ");
    }
  }
  const abstractSnippet = reconstructOpenAlexAbstract(w.abstract_inverted_index, 280);
  const pubType = typeof w.type === "string" && w.type.trim() ? w.type.trim() : null;
  const isOpenAccess = Boolean((w.open_access as { is_oa?: unknown } | undefined)?.is_oa);

  const topics: string[] = [];
  const rawTopics = Array.isArray(w.topics) ? w.topics : Array.isArray(w.concepts) ? w.concepts : [];
  for (const t of rawTopics) {
    if (!t || typeof t !== "object") continue;
    const name = (t as { display_name?: unknown }).display_name;
    if (typeof name === "string" && name.trim() && !topics.includes(name.trim())) {
      topics.push(name.trim());
      if (topics.length >= 4) break;
    }
  }

  return { id, title, year, doi, url, journal, citedByCount, topics, publishedDate, authors, abstractSnippet, pubType, isOpenAccess };
}

/** Normalize a Europe PMC search result into LabWorkItem (free key-less fallback for PI sync). */
export function parseEuropePmcLabWork(raw: unknown): LabWorkItem | null {
  if (!raw || typeof raw !== "object") return null;
  const w = raw as Record<string, unknown>;
  const rawTitle = typeof w.title === "string" ? w.title.replace(/<[^>]+>/g, "").trim() : "";
  const doi = typeof w.doi === "string" && w.doi.trim() ? w.doi.trim().toLowerCase() : null;
  const pmid = typeof w.pmid === "string" && w.pmid.trim() ? w.pmid.trim() : null;
  const id = pmid ?? doi ?? (typeof w.id === "string" && w.id.trim() ? w.id.trim() : null);
  if (!id || !rawTitle) return null;

  const yearNum = Number.parseInt(String(w.pubYear ?? ""), 10);
  const year = Number.isInteger(yearNum) && yearNum >= 1900 && yearNum <= 2100 ? yearNum : null;
  const publishedDate = typeof w.firstPublicationDate === "string" && /^\d{4}-\d{2}-\d{2}/.test(w.firstPublicationDate)
    ? w.firstPublicationDate.slice(0, 10)
    : null;
  const journal = typeof w.journalTitle === "string" && w.journalTitle.trim() ? w.journalTitle.trim() : null;
  const citedRaw = Number(w.citedByCount ?? 0);
  const citedByCount = Number.isFinite(citedRaw) ? Math.max(0, Math.floor(citedRaw)) : 0;
  const url = doi ? `https://doi.org/${doi}` : pmid ? `https://pubmed.ncbi.nlm.nih.gov/${pmid}/` : null;
  const authors = typeof w.authorString === "string" && w.authorString.trim() ? trimSnippet(w.authorString, 120) : null;
  const abstractSnippet = typeof w.abstractText === "string" && w.abstractText.trim() ? trimSnippet(w.abstractText, 280) : null;
  const pubType = typeof w.pubType === "string" && w.pubType.trim() ? w.pubType.trim() : null;
  const isOpenAccess = w.isOpenAccess === "Y";

  const topics: string[] = [];
  const kwList = (w.keywordList as { keyword?: unknown } | undefined)?.keyword;
  if (Array.isArray(kwList)) {
    for (const k of kwList) {
      if (typeof k === "string" && k.trim() && !topics.includes(k.trim())) {
        topics.push(k.trim());
        if (topics.length >= 4) break;
      }
    }
  }
  return { id, title: rawTitle, year, doi, url, journal, citedByCount, topics, publishedDate, authors, abstractSnippet, pubType, isOpenAccess };
}

/** Derive worksCount, total citations, h-index and yearly histogram from a deduplicated work list. */
export function computeLabMetricsFromWorks(
  works: readonly LabWorkItem[],
  totalHitCount?: number,
): { worksCount: number; citedByCount: number; hIndex: number | null; yearlyWorks: Record<string, number> } {
  const unique = new Map<string, LabWorkItem>();
  for (const w of works) unique.set(w.id, w);
  const list = Array.from(unique.values());
  const yearlyWorks: Record<string, number> = {};
  let citedSum = 0;
  const cites: number[] = [];

  for (const w of list) {
    citedSum += w.citedByCount;
    cites.push(w.citedByCount);
    if (w.year !== null && w.year >= 2000 && w.year <= 2100) {
      const k = String(w.year);
      yearlyWorks[k] = (yearlyWorks[k] ?? 0) + 1;
    }
  }
  cites.sort((a, b) => b - a);
  let h = 0;
  for (let i = 0; i < cites.length; i++) {
    if (cites[i]! >= i + 1) h = i + 1;
    else break;
  }
  const worksCount = typeof totalHitCount === "number" && totalHitCount > list.length ? Math.floor(totalHitCount) : list.length;
  return { worksCount, citedByCount: citedSum, hIndex: list.length > 0 ? h : null, yearlyWorks };
}

/**
 * Build a 3-era chronological research trajectory timeline from a lab's works
 * (早期奠基 2017–2019 / 中期拓展 2020–2022 / 近期前沿 2023–当前) plus foundational & recent lists.
 */
export function buildLabTrajectory(works: readonly LabWorkItem[]): {
  topicEvolution: LabEraItem[];
  foundationalWorks: LabWorkItem[];
  recentWorks: LabWorkItem[];
} {
  const unique = new Map<string, LabWorkItem>();
  for (const w of works) unique.set(w.id, w);
  const list = Array.from(unique.values());

  const eras: Array<{ era: string; label: string; yearRange: string; min: number; max: number }> = [
    { era: "early", label: "早期奠基", yearRange: "2017–2019", min: 2017, max: 2019 },
    { era: "mid", label: "中期拓展", yearRange: "2020–2022", min: 2020, max: 2022 },
    { era: "recent", label: "近期前沿", yearRange: "2023–至今", min: 2023, max: 2100 },
  ];

  const topicEvolution: LabEraItem[] = eras.map((e) => {
    const inEra = list.filter((w) => w.year !== null && w.year >= e.min && w.year <= e.max);
    const freq = new Map<string, number>();
    for (const w of inEra) {
      for (const t of w.topics) freq.set(t, (freq.get(t) ?? 0) + 1);
    }
    const topTopics = Array.from(freq.entries())
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .slice(0, 5)
      .map(([name]) => name);
    const highlightWork = [...inEra].sort((a, b) => b.citedByCount - a.citedByCount)[0] ?? null;
    return {
      era: e.era,
      label: e.label,
      yearRange: e.yearRange,
      worksCount: inEra.length,
      topTopics,
      highlightWork,
    };
  });

  const foundationalWorks = [...list]
    .sort((a, b) => b.citedByCount - a.citedByCount)
    .slice(0, 8);
  const recentWorks = [...list]
    .sort((a, b) => (b.publishedDate || `${b.year ?? 0}-00-00`).localeCompare(a.publishedDate || `${a.year ?? 0}-00-00`) || b.citedByCount - a.citedByCount)
    .slice(0, 10);

  return { topicEvolution, foundationalWorks, recentWorks };
}

function normDoiKey(raw: string | null | undefined): string {
  if (!raw) return "";
  return raw.trim().toLowerCase().replace(/^https?:\/\/(?:dx\.)?doi\.org\//i, "").replace(/^doi:\s*/i, "");
}

/**
 * Preserve already-translated Chinese titles when re-syncing OpenAlex / Europe PMC works
 * so repeated syncs never waste LLM tokens re-translating the same papers.
 */
export function mergePreservedTitleZh(
  incoming: { recentWorks: LabWorkItem[]; foundationalWorks: LabWorkItem[]; topicEvolution: LabEraItem[] },
  existing: { recentWorks?: LabWorkItem[] | null; foundationalWorks?: LabWorkItem[] | null; topicEvolution?: LabEraItem[] | null },
): { recentWorks: LabWorkItem[]; foundationalWorks: LabWorkItem[]; topicEvolution: LabEraItem[] } {
  const byDoi = new Map<string, string>();
  const byId = new Map<string, string>();
  const byTitle = new Map<string, string>();

  const record = (w: LabWorkItem | null | undefined) => {
    if (!w || !w.titleZh || !w.titleZh.trim()) return;
    const zh = w.titleZh.trim();
    const d = normDoiKey(w.doi);
    if (d && !byDoi.has(d)) byDoi.set(d, zh);
    if (w.id && !byId.has(w.id)) byId.set(w.id, zh);
    const t = w.title?.trim().toLowerCase();
    if (t && !byTitle.has(t)) byTitle.set(t, zh);
  };

  for (const w of existing.recentWorks ?? []) record(w);
  for (const w of existing.foundationalWorks ?? []) record(w);
  for (const e of existing.topicEvolution ?? []) record(e.highlightWork);

  const restore = (w: LabWorkItem): LabWorkItem => {
    if (w.titleZh && w.titleZh.trim()) return w;
    const d = normDoiKey(w.doi);
    const t = w.title?.trim().toLowerCase();
    const zh = (d ? byDoi.get(d) : undefined) ?? (w.id ? byId.get(w.id) : undefined) ?? (t ? byTitle.get(t) : undefined);
    return zh ? { ...w, titleZh: zh } : w;
  };

  return {
    recentWorks: incoming.recentWorks.map(restore),
    foundationalWorks: incoming.foundationalWorks.map(restore),
    topicEvolution: incoming.topicEvolution.map((e) => (e.highlightWork ? { ...e, highlightWork: restore(e.highlightWork) } : e)),
  };
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function splitPiNameParts(piName: string): { first: string; last: string } | null {
  const clean = piName.replace(/\([^)]*\)/g, "").replace(/\s+/g, " ").trim();
  const tokens = clean.split(" ").map((x) => x.replace(/\.+$/, "")).filter(Boolean);
  if (tokens.length < 2) return null;
  const first = tokens[0]!;
  const last = tokens[tokens.length - 1]!;
  if (last.length < 2) return null;
  return { first, last };
}

/**
 * Strictly match an article to a tracked PI (never by bare institution ROR or bare common surname).
 * Checks: (1) normalized ORCID equality, (2) known DOI membership, (3) strict first-name/initial + surname match.
 */
export function matchArticleToPi(
  article: { author?: string | null; correspondingOrcid?: string | null; doi?: string | null },
  pi: { piName: string; orcid?: string | null; knownDois?: ReadonlySet<string> },
): boolean {
  const artOrcid = normalizeOrcid(article.correspondingOrcid);
  const piOrcid = normalizeOrcid(pi.orcid);
  if (artOrcid && piOrcid && artOrcid === piOrcid) return true;

  const artDoi = normDoiKey(article.doi);
  if (artDoi && pi.knownDois?.has(artDoi)) return true;

  const authorText = article.author?.trim() ?? "";
  if (!authorText) return false;
  const parts = splitPiNameParts(pi.piName);
  if (!parts) return false;

  const lastEsc = escapeRegExp(parts.last);
  const firstEsc = escapeRegExp(parts.first);
  const firstInit = escapeRegExp(parts.first[0]!);

  // Full name (either "Dan Macqueen", "Dan L. Macqueen", or "Macqueen, Dan")
  const fullForward = new RegExp(`(?<![A-Za-z])${firstEsc}(?:\\s+[A-Za-z]\\.?){0,2}\\s+${lastEsc}(?![A-Za-z])`, "i");
  const fullReverse = new RegExp(`(?<![A-Za-z])${lastEsc}\\s*,\\s*${firstEsc}(?![A-Za-z])`, "i");
  if (fullForward.test(authorText) || fullReverse.test(authorText)) return true;

  // Initial + surname (requires surname >= 4 chars or explicit initial dot/comma to cut false positives for short surnames like Li/Wu)
  if (parts.last.length >= 4) {
    const initForward = new RegExp(`(?<![A-Za-z])${firstInit}\\.?\\s+(?:[A-Za-z]\\.?\\s+)?${lastEsc}(?![A-Za-z])`, "i");
    const initReverse = new RegExp(`(?<![A-Za-z])${lastEsc}\\s*,?\\s+${firstInit}\\.?(?![A-Za-z])`, "i");
    if (initForward.test(authorText) || initReverse.test(authorText)) return true;
  } else {
    const strictInitForward = new RegExp(`(?<![A-Za-z])${firstInit}\\.\\s+${lastEsc}(?![A-Za-z])`, "i");
    const strictInitReverse = new RegExp(`(?<![A-Za-z])${lastEsc},\\s*${firstInit}(?![A-Za-z])`, "i");
    if (strictInitForward.test(authorText) || strictInitReverse.test(authorText)) return true;
  }

  return false;
}

/**
 * Dynamically score overlap between a focal lab and the reader's personal_interests.json profile,
 * returning clickable industry topics and optional trend slug.
 */
export function computePiOverlapWithProfile(
  lab: { domain: FocalLabDomain; focusAreas: string[]; relevanceToMe: string | null; keyTools: string[] },
  personalTopics: ReadonlyArray<{ slug: string; label: string; weight: number; tags: string[]; keywords: string[] }>,
  focalTaxaKeywords: readonly string[],
  industryTopics: ReadonlyArray<{ slug: string; name: string; tags: string[] }>,
  trendTopicsByTag: Readonly<Record<string, string>> = {},
): LabOverlapInfo {
  const haystack = `${lab.focusAreas.join(" ")} ${lab.relevanceToMe ?? ""} ${lab.keyTools.join(" ")}`.toLowerCase();
  const matchedAreas: string[] = [];
  const topicHits = new Map<string, { slug: string; name: string; weight: number; tags: string[] }>();
  let totalScore = 0;

  const taxaHit = focalTaxaKeywords.some((kw) => kw && haystack.includes(kw.toLowerCase()));
  if (taxaHit) totalScore += 18;
  if (lab.domain === "wgd_fish" || lab.domain === "sex_evolution") totalScore += 14;

  for (const pt of personalTopics) {
    const hitKw = pt.keywords.some((kw) => kw && kw.length >= 2 && haystack.includes(kw.toLowerCase()));
    if (!hitKw) continue;
    totalScore += pt.weight;
    const ind = industryTopics.find((t) => t.slug === pt.slug)
      ?? industryTopics.find((t) => t.tags.some((tg) => pt.tags.includes(tg)));
    if (ind && !topicHits.has(ind.slug)) {
      topicHits.set(ind.slug, { slug: ind.slug, name: ind.name, weight: pt.weight, tags: ind.tags });
    }
  }

  for (const area of lab.focusAreas) {
    const lowerArea = area.toLowerCase();
    const matched = focalTaxaKeywords.some((kw) => kw && lowerArea.includes(kw.toLowerCase()))
      || personalTopics.some((pt) => pt.keywords.some((kw) => kw && kw.length >= 2 && lowerArea.includes(kw.toLowerCase())));
    if (matched) matchedAreas.push(area);
  }

  const orderedTopics = [...topicHits.values()].sort((a, b) => b.weight - a.weight);
  let matchedTrendSlug: string | null = null;
  for (const tp of orderedTopics) {
    for (const tg of tp.tags) {
      if (trendTopicsByTag[tg]) {
        matchedTrendSlug = trendTopicsByTag[tg]!;
        break;
      }
    }
    if (matchedTrendSlug) break;
  }

  const level: LabOverlapInfo["level"] = totalScore >= 42 ? "high" : totalScore >= 18 ? "medium" : "explore";
  const label = level === "high" ? "高重合" : level === "medium" ? "中重合" : "跨界拓展";

  return {
    level,
    label,
    matchedAreas,
    matchedTopics: orderedTopics.slice(0, 4).map((t) => ({ slug: t.slug, name: t.name })),
    matchedTrendSlug,
  };
}

/** Extract a clean corresponding (last) author name from a multi-author string for quick "+ 关注该 PI" prefill. */
export function extractCorrespondingAuthorName(authorString: string | null | undefined): string | null {
  if (!authorString || !authorString.trim()) return null;
  const cleaned = authorString
    .replace(/\bet\s+al\.?/gi, "")
    .replace(/\([^)]*\)/g, "")
    .replace(/\[[^\]]*\]/g, "")
    .trim();
  const parts = cleaned
    .split(/[;；,，、]|\s+and\s+/i)
    .map((s) => s.replace(/[*†‡§\d]+$/g, "").replace(/\s+/g, " ").trim())
    .filter((s) => s.length >= 3 && s.length <= 64 && !/consortium|group|team|collaboration|project|committee/i.test(s));
  if (parts.length === 0) return null;
  return parts[parts.length - 1]!;
}
