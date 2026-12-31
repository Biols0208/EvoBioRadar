// Pure focal labs & PI research trajectory builders.
// Zero DB, zero network: safe to reuse in standalone tests.
import { createHash } from "node:crypto";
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

const TITLE_TOPIC_RULES: ReadonlyArray<{ re: RegExp; topic: string }> = [
  { re: /\bsex\s+chromosom|\b[wz]w\b|\b[xy]y\b|\bneo-sex\b|性染色体/i, topic: "Sex chromosomes" },
  { re: /\bsex\s+determin|\bsexual\s+system|\bsex\s+reversal|性别决定/i, topic: "Sex determination" },
  { re: /\bdosage\s+compensation\b/i, topic: "Dosage compensation" },
  { re: /\bwhole[- ]genome\s+duplicat|\bwgd\b|\brediploidiz|\bpolyploid|多倍体/i, topic: "Genome duplication" },
  { re: /\btranspos(?:able\s+element|on|ition)|\bretrovirus|\brepeat\s+sequence|转座子/i, topic: "Transposable elements" },
  { re: /\b3d\s+genome|\bnuclear\s+architect|\bchromatin|\bheterochromatin|\bhi-c\b|空间构象|染色质/i, topic: "3D genome & chromatin" },
  { re: /\bgenome\s+assembl|\bt2t\b|\btelomere-to-telomere|\bchromosome-level|基因组组装/i, topic: "Genome assembly" },
  { re: /\bpangenom|\bpan-genom|泛基因组/i, topic: "Pangenome" },
  { re: /\bphylogen(?:y|etic|omic)|tree\s+of\s+life|系统发育/i, topic: "Phylogenomics" },
  { re: /\bsingle[- ]cell|\bscrna|\bscatac|\bspatial\s+transcriptom|单细胞/i, topic: "Single-cell genomics" },
  { re: /\bcis[- ]regulat|\benhancer|\bregulatory\s+evolution|调控/i, topic: "Gene regulation" },
  { re: /\bcomparative\s+genomic|比较基因组/i, topic: "Comparative genomics" },
  { re: /\bspeciat|\bhybridiz|\bintrogression|物种形成/i, topic: "Speciation" },
  { re: /\bnew\s+gene|\bgene\s+duplicat|\bduplicate\s+gene/i, topic: "Gene duplication" },
];

/** Zero-token fallback to derive concise topic labels from a paper title when OpenAlex topics are absent. */
export function inferTopicsFromTitle(title: string): string[] {
  const out: string[] = [];
  for (const rule of TITLE_TOPIC_RULES) {
    if (rule.re.test(title) && !out.includes(rule.topic)) {
      out.push(rule.topic);
      if (out.length >= 3) break;
    }
  }
  return out;
}

/** Lightweight top-journal tie-breaker used ONLY when citedByCount values are equal (e.g., both 0). */
export function journalPrestigeScore(journal: string | null | undefined): number {
  const j = (journal ?? "").trim().toLowerCase();
  if (!j) return 0;
  if (/^(?:nature|science|cell)$/.test(j)) return 10;
  if (/nature\s+reviews|nature\s+genetics|nature\s+ecology|nature\s+biotechnology|nature\s+methods/.test(j)) return 9;
  if (/nature\s+communications|science\s+advances|\bpnas\b|proceedings\s+of\s+the\s+national\s+academy/.test(j)) return 8;
  if (/molecular\s+biology\s+and\s+evolution|genome\s+research|genome\s+biology(?!\s+and\s+evolution)|systematic\s+biology|plos\s+biology|current\s+biology|national\s+science\s+review|natl\.?\s*sci\.?\s*rev/.test(j)) return 7;
  if (/genome\s+biology\s+and\s+evolution|gigascience|molecular\s+ecology\s+resources|plos\s+genetics|molecular\s+systems\s+biology|journal\s+of\s+genetics\s+and\s+genomics/.test(j)) return 6;
  return 0;
}

function compareFoundationalWork(a: LabWorkItem, b: LabWorkItem): number {
  return (b.citedByCount - a.citedByCount)
    || (journalPrestigeScore(b.journal) - journalPrestigeScore(a.journal))
    || ((b.year ?? 0) - (a.year ?? 0));
}

/**
 * Build a 3-era chronological research trajectory timeline from a lab's works
 * (早期奠基 <=2019 / 中期拓展 2020–2022 / 近期前沿 2023–当前) plus foundational & recent lists.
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
    { era: "early", label: "早期奠基", yearRange: "2017–2019", min: 1900, max: 2019 },
    { era: "mid", label: "中期拓展", yearRange: "2020–2022", min: 2020, max: 2022 },
    { era: "recent", label: "近期前沿", yearRange: "2023–至今", min: 2023, max: 2100 },
  ];

  const topicEvolution: LabEraItem[] = eras.map((e) => {
    const inEra = list.filter((w) => w.year !== null && w.year >= e.min && w.year <= e.max);
    let yearRange = e.yearRange;
    if (e.era === "early" && inEra.length > 0) {
      const minYear = Math.min(...inEra.map((w) => w.year!));
      if (minYear < 2017) yearRange = `${minYear}–2019`;
    }
    const freq = new Map<string, number>();
    for (const w of inEra) {
      const topics = w.topics && w.topics.length > 0 ? w.topics : inferTopicsFromTitle(w.title);
      for (const t of topics) freq.set(t, (freq.get(t) ?? 0) + 1);
    }
    const topTopics = Array.from(freq.entries())
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .slice(0, 5)
      .map(([name]) => name);
    const highlightWork = [...inEra].sort(compareFoundationalWork)[0] ?? null;
    return {
      era: e.era,
      label: e.label,
      yearRange,
      worksCount: inEra.length,
      topTopics,
      highlightWork,
    };
  });

  const foundationalWorks = [...list]
    .sort(compareFoundationalWork)
    .slice(0, 8);
  const recentWorks = [...list]
    .sort((a, b) => (b.publishedDate || `${b.year ?? 0}-00-00`).localeCompare(a.publishedDate || `${a.year ?? 0}-00-00`) || compareFoundationalWork(a, b))
    .slice(0, 10);

  return { topicEvolution, foundationalWorks, recentWorks };
}

const BIO_DOMAIN_RE = /\b(?:genom\w*|chromosom\w*|gene|genes|genetic\w*|evolut\w*|phylogen\w*|transcriptom\w*|single[- ]cell|chromatin|epigen\w*|transpos\w*|retrotranspos\w*|dna|rna|protein\w*|species|speciation|biodiversity|ecolog\w*|fish|fishes|teleost|salmonid|avian|bird|birds|reptil\w*|snake|insect|drosophila|mammal\w*|vertebrate\w*|chordat\w*|biolog\w*|bioinformatic\w*|sequenc\w*|assembl\w*|annotat\w*|selection|mutation\w*|population\w*|hybrid\w*|introgress\w*|polyploid\w*|sex\s+determin\w*|dosage\s+compensation|allele|ortholog\w*|synteny|enhancer|regulatory|proteom\w*|metabolom\w*|microbiom\w*|pathogen|virolog\w*|embryo\w*|spermatogen\w*|mitochondr\w*)\b|遗传|基因|进化|演化|染色体|物种|鱼类|动物|植物|细胞|生物|转录组|测序|组装|系统发育|转座子/i;

const OFF_TOPIC_DOMAIN_RE = /\b(?:semiconductor\w*|lithium[- ]ion|photocataly\w*|concrete|asphalt|bridge\s+engineering|power\s+grid|stock\s+market|portfolio\s+optimiz\w*|wireless\s+sensor|antenna\w*|blockchain|autonomous\s+driving|facial\s+recognition|steel\s+corrosion|nursing\s+care|dental\s+implant|orthopedic\s+surgery|laparoscopic|anesthesia|chemotherapy\s+nursing|transformer\s+winding|photovoltaic|catalyst\s+electrode|supercapacitor|concrete\s+beam)\b/i;

const ANCHOR_STOPWORDS = new Set([
  "the", "and", "for", "with", "from", "that", "this", "into", "over", "under", "across", "during", "between",
  "through", "using", "based", "analysis", "study", "studies", "review", "new", "role", "roles", "effect",
  "effects", "reveal", "reveals", "revealed", "insights", "insight", "landscape", "mechanism", "mechanisms",
  "perspective", "brief", "diverse", "dynamic", "evolution", "evolutionary", "genome", "genomes", "genomic",
  "genomics", "gene", "genes", "biology", "biological", "science", "nature", "research",
]);

/**
 * Zero-token off-topic homonym filter for supplementary works (OpenAlex / Europe PMC).
 * Always preserves Google Scholar (`bib:*`), ORCID-trusted IDs, and works matching the Scholar anchor set.
 */
export function filterLabWorksByDomain(
  works: readonly LabWorkItem[],
  ctx: {
    focusAreas?: readonly string[] | null;
    anchorWorks?: readonly LabWorkItem[] | null;
    trustedIds?: ReadonlySet<string>;
  } = {},
): { kept: LabWorkItem[]; droppedCount: number } {
  const anchors = ctx.anchorWorks ?? [];
  const focus = ctx.focusAreas ?? [];
  const anchorDois = new Set(anchors.map((w) => normDoiKey(w.doi)).filter(Boolean));
  const anchorTitles = new Set(anchors.map((w) => normTitleMatchKey(w.title)).filter((t) => t.length >= 16));

  const anchorKeywords = new Set<string>();
  const collectTokens = (text: string) => {
    for (const tok of text.toLowerCase().split(/[^a-z0-9\u4e00-\u9fff]+/)) {
      if (tok.length >= 5 && !ANCHOR_STOPWORDS.has(tok) && !/^\d+$/.test(tok)) {
        anchorKeywords.add(tok);
      } else if (/[\u4e00-\u9fff]{2,}/.test(tok)) {
        anchorKeywords.add(tok);
      }
    }
  };
  for (const fa of focus) collectTokens(fa);
  for (const aw of anchors) {
    collectTokens(aw.title);
    for (const tp of aw.topics ?? []) collectTokens(tp);
  }

  const strictAnchorMode = anchors.length >= 3 || focus.length > 0;
  const kept: LabWorkItem[] = [];
  let droppedCount = 0;

  for (const w of works) {
    const doiKey = normDoiKey(w.doi);
    const titleKey = normTitleMatchKey(w.title);
    if (
      w.id.startsWith("bib:")
      || ctx.trustedIds?.has(w.id)
      || (doiKey && anchorDois.has(doiKey))
      || (titleKey.length >= 16 && anchorTitles.has(titleKey))
    ) {
      kept.push(w);
      continue;
    }

    const haystack = `${w.title} ${w.journal ?? ""} ${(w.topics ?? []).join(" ")} ${w.abstractSnippet ?? ""}`;
    const bioHit = BIO_DOMAIN_RE.test(haystack);
    const offTopicHit = OFF_TOPIC_DOMAIN_RE.test(haystack);
    let anchorKwHit = false;
    if (anchorKeywords.size > 0) {
      const lower = haystack.toLowerCase();
      for (const kw of anchorKeywords) {
        if (lower.includes(kw)) {
          anchorKwHit = true;
          break;
        }
      }
    }

    if (offTopicHit && !bioHit && !anchorKwHit) {
      droppedCount++;
      continue;
    }
    if (strictAnchorMode && !bioHit && !anchorKwHit) {
      droppedCount++;
      continue;
    }
    kept.push(w);
  }

  return { kept, droppedCount };
}

/**
 * Cross-verify an OpenAlex author profile against a PI's imported Google Scholar skeleton.
 * Rejects mega-homonym aggregated profiles (e.g. 3,600+ works for common Chinese names) or profiles with <2 overlapping works.
 */
export function isOpenAlexProfileTrustedByScholar(opts: {
  scholarWorks: readonly LabWorkItem[];
  openAlexWorks: readonly LabWorkItem[];
  openAlexTotalWorksCount: number;
  hasOrcid: boolean;
}): { trusted: boolean; overlapCount: number; reason?: string } {
  if (opts.scholarWorks.length < 5) {
    return { trusted: true, overlapCount: 0 };
  }
  const scholarDois = new Set(opts.scholarWorks.map((w) => normDoiKey(w.doi)).filter(Boolean));
  const scholarTitles = new Set(opts.scholarWorks.map((w) => normTitleMatchKey(w.title)).filter((t) => t.length >= 16));
  let overlapCount = 0;
  for (const w of opts.openAlexWorks) {
    const d = normDoiKey(w.doi);
    const t = normTitleMatchKey(w.title);
    if ((d && scholarDois.has(d)) || (t.length >= 16 && scholarTitles.has(t))) {
      overlapCount++;
    }
  }
  if (opts.openAlexTotalWorksCount > 1000 && !opts.hasOrcid) {
    return { trusted: false, overlapCount, reason: "mega_homonym_count" };
  }
  if (opts.openAlexWorks.length > 0 && overlapCount < 2) {
    return { trusted: false, overlapCount, reason: "low_scholar_overlap" };
  }
  return { trusted: true, overlapCount };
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

/** Reuse shared helper instead of duplicating implementation. */
export { extractCorrespondingAuthorName } from "../shared/labs-id.ts";

/**
 * Merge imported Google Scholar BibTeX works into an existing focal lab without destroying
 * OpenAlex era counts/topics and without silently dropping older newly imported BibTeX items.
 */
export function mergeBibtexIntoLabData(
  existing: {
    worksCount: number;
    recentWorks: readonly LabWorkItem[];
    foundationalWorks: readonly LabWorkItem[];
    topicEvolution: readonly LabEraItem[];
  },
  incoming: readonly LabWorkItem[],
  opts: { replace?: boolean; focusAreas?: readonly string[] | null } = {},
): {
  added: number;
  updated: number;
  stored: number;
  worksCount: number;
  citedByCount: number;
  hIndex: number | null;
  yearlyWorks: Record<string, number>;
  recentWorks: LabWorkItem[];
  foundationalWorks: LabWorkItem[];
  topicEvolution: LabEraItem[];
} {
  const replace = Boolean(opts.replace);
  const rawPrev = replace
    ? []
    : mergeMultiSourceLabWorks([
        existing.recentWorks,
        existing.foundationalWorks,
        existing.topicEvolution.map((e) => e.highlightWork).filter((w): w is LabWorkItem => Boolean(w)),
      ]);
  // When pasting a real Scholar list (>=3 works), automatically drop previously stored off-topic homonyms.
  const prevExisting = !replace && incoming.length >= 3
    ? filterLabWorksByDomain(rawPrev, { focusAreas: opts.focusAreas, anchorWorks: incoming }).kept
    : rawPrev;
  const prevByKey = new Set(prevExisting.map((w) => normDoiKey(w.doi) || normTitleMatchKey(w.title)).filter(Boolean));
  const combined = replace
    ? mergeMultiSourceLabWorks([incoming])
    : mergeMultiSourceLabWorks([prevExisting, incoming]);
  const added = replace ? combined.length : Math.max(0, combined.length - prevExisting.length);
  const updated = replace ? 0 : Math.max(0, incoming.length - added);

  const newlyAddedKeys = new Set<string>();
  for (const w of incoming) {
    const k = normDoiKey(w.doi) || normTitleMatchKey(w.title);
    if (k && (replace || !prevByKey.has(k))) newlyAddedKeys.add(k);
  }

  const rebuilt = buildLabTrajectory(combined);
  const derivedMetrics = computeLabMetricsFromWorks(combined);
  const existingEraTotal = existing.topicEvolution.reduce((acc, e) => acc + Math.max(0, e.worksCount), 0);

  let topicEvolution: LabEraItem[];
  if (replace || existing.topicEvolution.length === 0 || existingEraTotal < prevExisting.length) {
    topicEvolution = rebuilt.topicEvolution;
  } else {
    // Preserve OpenAlex-derived era counts & topTopics while updating yearRange, new topics, and highlightWork.
    const eraRanges: Record<string, [number, number]> = {
      early: [1900, 2019],
      mid: [2020, 2022],
      recent: [2023, 2100],
    };
    const newItems = combined.filter((w) => {
      const k = normDoiKey(w.doi) || normTitleMatchKey(w.title);
      return k && newlyAddedKeys.has(k);
    });
    const rebuiltByEra = new Map(rebuilt.topicEvolution.map((e) => [e.era, e]));
    topicEvolution = existing.topicEvolution.map((era) => {
      const range = eraRanges[era.era];
      const rebuiltEra = rebuiltByEra.get(era.era);
      if (!range) return era;
      const inEra = newItems.filter((w) => w.year !== null && w.year >= range[0] && w.year <= range[1]);
      const incomingTopics = inEra.flatMap((w) => w.topics ?? []);
      const nextTopTopics = era.topTopics.length > 0
        ? [...new Set([...era.topTopics, ...incomingTopics])].slice(0, 5)
        : (rebuiltEra?.topTopics ?? []);
      const nextHighlight = !era.highlightWork
        ? (rebuiltEra?.highlightWork ?? inEra[0] ?? null)
        : (rebuiltEra?.highlightWork && compareFoundationalWork(rebuiltEra.highlightWork, era.highlightWork) < 0
          ? rebuiltEra.highlightWork
          : era.highlightWork);
      const nextYearRange = era.era === "early" && rebuiltEra?.yearRange && rebuiltEra.yearRange < era.yearRange
        ? rebuiltEra.yearRange
        : era.yearRange;
      return {
        ...era,
        yearRange: nextYearRange,
        worksCount: Math.max(era.worksCount + inEra.length, rebuiltEra?.worksCount ?? 0),
        topTopics: nextTopTopics,
        highlightWork: nextHighlight,
      };
    });
  }

  // Retain top 10 newest plus any older newly added / previously stored bib:* entries (cap 25).
  const sortNewest = (list: readonly LabWorkItem[]) =>
    [...list].sort(
      (a, b) =>
        (b.publishedDate || `${b.year ?? 0}-00-00`).localeCompare(a.publishedDate || `${a.year ?? 0}-00-00`)
        || b.citedByCount - a.citedByCount,
    );
  const baseRecent = sortNewest(combined).slice(0, 10);
  const keptKeys = new Set(baseRecent.map((w) => normDoiKey(w.doi) || normTitleMatchKey(w.title)).filter(Boolean));
  const extraBibWorks = sortNewest(
    combined.filter((w) => {
      const k = normDoiKey(w.doi) || normTitleMatchKey(w.title);
      if (!k || keptKeys.has(k)) return false;
      return w.id.startsWith("bib:") || newlyAddedKeys.has(k);
    }),
  );
  const recentWorks = sortNewest([...baseRecent, ...extraBibWorks]).slice(0, 120);

  const merged = mergePreservedTitleZh(
    { topicEvolution, foundationalWorks: rebuilt.foundationalWorks, recentWorks },
    {
      recentWorks: [...existing.recentWorks],
      foundationalWorks: [...existing.foundationalWorks],
      topicEvolution: [...existing.topicEvolution],
    },
  );

  const stored = mergeMultiSourceLabWorks([
    merged.recentWorks,
    merged.foundationalWorks,
    merged.topicEvolution.map((e) => e.highlightWork).filter((w): w is LabWorkItem => Boolean(w)),
  ]).filter((w) => {
    const k = normDoiKey(w.doi) || normTitleMatchKey(w.title);
    return k && newlyAddedKeys.has(k);
  }).length;

  return {
    added,
    updated,
    stored,
    worksCount: replace ? combined.length : Math.max(existing.worksCount + added, combined.length),
    citedByCount: derivedMetrics.citedByCount,
    hIndex: derivedMetrics.hIndex,
    yearlyWorks: derivedMetrics.yearlyWorks,
    recentWorks: merged.recentWorks,
    foundationalWorks: merged.foundationalWorks,
    topicEvolution: merged.topicEvolution,
  };
}

/** Infer focal lab domain from matched article topics and/or title text. */
export function inferLabDomainFromTopics(topics: readonly string[], text?: string | null): FocalLabDomain {
  const hay = `${topics.join(" ")} ${text ?? ""}`.toLowerCase();
  if (/\b(sex chromosome|sex determination|sdy|dmrt1|gonad|zw|xy|hermaphrodit|sex[- ]?linked|sex reversal|性别|性染色体)\b/.test(hay)) {
    return "sex_evolution";
  }
  if (/\b(hifiasm|verkko|minimap|assembly|assembler|pangenome|t2t|telomere|centromere|scaffolding|phasing|alignment|algorithm|(?:pangenome|variation|assembly)\s+graph|polishing|k-?mer|组装|算法|泛基因组)\b/.test(hay)) {
    return "assembly_methods";
  }
  if (/\b(single[- ]?cell|scrna|snrna|atac[- ]?seq|enhancer|cre|cis[- ]?regulat|spatial transcript|chromatin|hi-?c|epigenet|promoter|单细胞|调控|染色质)\b/.test(hay)) {
    return "regulatory_singlecell";
  }
  if (/\b(transpos|retrotranspos|\bte\b|repeat|polyploid|allopolyploid|autopolyploid|plant|arabidopsis|wheat|hybridization|introgression|转座|重复序列|多倍体)\b/.test(hay)) {
    return "te_polyploidy_cross";
  }
  if (/\b(alphafold|foldseek|esm-?\d?|protein language model|dna language model|foundation model|generative sequence|大模型|蛋白质结构演化|基础模型)\b/.test(hay)) {
    return "ai_protein_evo";
  }
  if (/\b(ancestral recombination graph|\barg\b|tree sequence|tskit|msprime|speciation|reproductive isolation|selective sweep|population genetics|domestication|群体遗传|物种形成|祖先重组图|驯化)\b/.test(hay)) {
    return "popgen_speciation";
  }
  if (/\b(phylogenetic comparative|pgls|diversification rate|macroevolution|iq-?tree|revbayes|fossil|paleogenom|ancient dna|paleoproteom|系统发育|宏演化|古基因组)\b/.test(hay)) {
    return "phylogenetics_macro";
  }
  if (/\b(evo-?devo|developmental constraint|morphological innovation|organogenesis|\bhox\b|gene regulatory network|演化发育|形态创新)\b/.test(hay)) {
    return "evo_devo";
  }
  if (/\b(aquaculture|selective breeding|gwas|marine ecology|fisheries|thermal tolerance|水产育种|海洋生态)\b/.test(hay)) {
    return "aquaculture_breeding";
  }
  return "wgd_fish";
}

/** Extract canonical Google Scholar user ID from a raw ID, query param, or full profile URL. */
export function normalizeGoogleScholarId(raw: string | null | undefined): string | null {
  if (!raw || !raw.trim()) return null;
  const trimmed = raw.trim();
  const urlMatch = /[?&]user=([A-Za-z0-9_-]{6,32})\b/.exec(trimmed);
  if (urlMatch) return urlMatch[1]!;
  const bareMatch = /^user=([A-Za-z0-9_-]{6,32})$/i.exec(trimmed);
  if (bareMatch) return bareMatch[1]!;
  if (/^[A-Za-z0-9_-]{8,24}$/.test(trimmed)) return trimmed;
  return null;
}

/** Parse and deduplicate extra OpenAlex author IDs from a string or array. */
export function parseExtraOpenAlexIds(
  raw: string | readonly string[] | null | undefined,
  excludeId?: string | null,
): string[] {
  const parts = Array.isArray(raw)
    ? raw
    : typeof raw === "string"
      ? raw.split(/[\s,，;；]+/)
      : [];
  const excluded = normalizeOpenAlexAuthorId(excludeId);
  const seen = new Set<string>();
  const out: string[] = [];
  for (const part of parts) {
    const id = normalizeOpenAlexAuthorId(String(part));
    if (!id || id === excluded || seen.has(id)) continue;
    seen.add(id);
    out.push(id);
    if (out.length >= 6) break;
  }
  return out;
}

function readOrcidDatePart(val: unknown): string {
  if (!val || typeof val !== "object") return "";
  const v = (val as { value?: unknown }).value;
  const n = typeof v === "string" ? Number.parseInt(v, 10) : typeof v === "number" ? v : NaN;
  return Number.isInteger(n) ? String(n).padStart(2, "0") : "";
}

/** Parse ORCID Public API v3.0 /{orcid}/works JSON into LabWorkItem records. */
export function parseOrcidWorksPayload(payload: unknown): LabWorkItem[] {
  if (!payload || typeof payload !== "object") return [];
  const groups = (payload as { group?: unknown }).group;
  if (!Array.isArray(groups)) return [];
  const out: LabWorkItem[] = [];

  for (const g of groups) {
    if (!g || typeof g !== "object") continue;
    const summaries = (g as { "work-summary"?: unknown })["work-summary"];
    if (!Array.isArray(summaries) || summaries.length === 0) continue;
    const ws = summaries[0] as Record<string, unknown>;
    const title = String((ws.title as { title?: { value?: unknown } } | undefined)?.title?.value ?? "").trim();
    if (!title) continue;

    const pubDateObj = ws["publication-date"] as { year?: unknown; month?: unknown; day?: unknown } | undefined;
    const yearStr = readOrcidDatePart(pubDateObj?.year);
    const yearNum = yearStr ? Number.parseInt(yearStr, 10) : NaN;
    const year = Number.isInteger(yearNum) && yearNum >= 1900 && yearNum <= 2100 ? yearNum : null;
    const monthStr = readOrcidDatePart(pubDateObj?.month);
    const dayStr = readOrcidDatePart(pubDateObj?.day);
    const publishedDate = year ? `${year}-${monthStr || "01"}-${dayStr || "01"}` : null;

    let doi: string | null = null;
    let url: string | null = null;
    const extList = (ws["external-ids"] as { "external-id"?: unknown } | undefined)?.["external-id"];
    if (Array.isArray(extList)) {
      for (const ext of extList) {
        if (!ext || typeof ext !== "object") continue;
        const type = String((ext as { "external-id-type"?: unknown })["external-id-type"] ?? "").toLowerCase();
        const val = String((ext as { "external-id-value"?: unknown })["external-id-value"] ?? "").trim();
        if (type === "doi" && val && !doi) {
          doi = normDoiKey(val);
        }
      }
    }
    const rawUrl = (ws.url as { value?: unknown } | undefined)?.value;
    if (typeof rawUrl === "string" && /^https?:\/\//i.test(rawUrl.trim())) url = rawUrl.trim();
    if (doi && !url) url = `https://doi.org/${doi}`;

    const journal = String((ws["journal-title"] as { value?: unknown } | undefined)?.value ?? "").trim() || null;
    const pubType = typeof ws.type === "string" && ws.type.trim() ? ws.type.trim().toLowerCase() : null;
    const putCode = ws["put-code"] !== undefined && ws["put-code"] !== null ? String(ws["put-code"]) : "";
    const id = doi || (putCode ? `orcid:${putCode}` : `orcid:${createHash("sha1").update(title.toLowerCase()).digest("hex").slice(0, 12)}`);

    out.push({
      id,
      title,
      year,
      doi: doi || null,
      url,
      journal,
      citedByCount: 0,
      topics: [],
      publishedDate,
      authors: null,
      abstractSnippet: null,
      pubType,
      isOpenAccess: false,
    });
  }
  return out;
}

function unescapeLatexBibValue(raw: string): string {
  return raw
    .replace(/\\&/g, "&")
    .replace(/\\%/g, "%")
    .replace(/\\_/g, "_")
    .replace(/\\#/g, "#")
    .replace(/\\['`^"~]=?\{?([A-Za-z])\}?/g, "$1")
    .replace(/[{}]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function parseBibtexFields(body: string): Record<string, string> {
  const fields: Record<string, string> = {};
  let i = 0;
  const n = body.length;
  while (i < n) {
    while (i < n && /[\s,]/.test(body[i]!)) i++;
    if (i >= n) break;
    let key = "";
    while (i < n && /[A-Za-z0-9_-]/.test(body[i]!)) {
      key += body[i]!;
      i++;
    }
    while (i < n && /\s/.test(body[i]!)) i++;
    if (!key || body[i] !== "=") {
      while (i < n && body[i] !== ",") i++;
      continue;
    }
    i++;
    while (i < n && /\s/.test(body[i]!)) i++;
    if (i >= n) break;

    let value = "";
    if (body[i] === "{") {
      let depth = 0;
      i++;
      while (i < n) {
        const ch = body[i]!;
        if (ch === "\\" && i + 1 < n) {
          value += ch + body[i + 1]!;
          i += 2;
          continue;
        }
        if (ch === "{") depth++;
        else if (ch === "}") {
          if (depth === 0) {
            i++;
            break;
          }
          depth--;
        }
        value += ch;
        i++;
      }
    } else if (body[i] === '"') {
      i++;
      while (i < n) {
        const ch = body[i]!;
        if (ch === "\\" && i + 1 < n) {
          value += ch + body[i + 1]!;
          i += 2;
          continue;
        }
        if (ch === '"') {
          i++;
          break;
        }
        value += ch;
        i++;
      }
    } else {
      while (i < n && body[i] !== "," && body[i] !== "}") {
        value += body[i]!;
        i++;
      }
    }
    fields[key.toLowerCase()] = unescapeLatexBibValue(value);
  }
  return fields;
}

function cleanScholarTitle(raw: string): string {
  return raw
    .replace(/<\s*\/?\s*[a-z][^>]*>/gi, "")
    .replace(/\s+/g, " ")
    .trim();
}

export function extractDoiFromUrl(rawUrl: string): string | null {
  let decoded = rawUrl.trim();
  if (!decoded) return null;
  try {
    decoded = decodeURIComponent(decoded);
  } catch {
    // Keep original if percent-encoding is malformed
  }
  const idMatch = /[?&]id=(10\.\d{4,9}\/[^&\s#]+)/i.exec(decoded);
  if (idMatch?.[1]) {
    return normDoiKey(idMatch[1].replace(/(?:\.(?:pdf|full|html?))+$/i, "")) || null;
  }
  const natureMatch = /nature\.com\/articles\/((?:s\d+-\d+-\d+-[\w-]+|ncomms\d+))(?:\.pdf)?/i.exec(decoded);
  if (natureMatch?.[1]) {
    return normDoiKey(`10.1038/${natureMatch[1]}`) || null;
  }
  const doiMatch = /(10\.\d{4,9}\/[^\s"'<>?#]+)/i.exec(decoded);
  if (!doiMatch?.[1]) return null;
  let doi = doiMatch[1].replace(/[.,;:)\]]+$/, "");
  // Strip OUP trailing asset id / pdf filename (e.g. 10.1093/gbe/evag254/74495358/evag254.pdf -> 10.1093/gbe/evag254)
  doi = doi.replace(/\/\d{5,}(?:\/[^/]+\.pdf)?$/i, "");
  // Strip common publisher path suffixes
  doi = doi.replace(/\/(?:full|pdf|abstract|meta|epdf|fulltext|html)$/i, "");
  doi = doi.replace(/(?:\.(?:pdf|full\.html|full|html?))+$/i, "");
  return normDoiKey(doi) || null;
}

function parseScholarVenueLine(line: string): { journal: string | null; year: number | null } {
  const cleaned = line.replace(/\s+/g, " ").trim();
  if (!cleaned) return { journal: null, year: null };
  const yearMatch = /(?:,\s*|\s+)((?:19|20)\d{2})\s*$/.exec(cleaned);
  const yearNum = yearMatch ? Number.parseInt(yearMatch[1]!, 10) : NaN;
  const year = Number.isInteger(yearNum) && yearNum >= 1900 && yearNum <= 2100 ? yearNum : null;
  let venue = yearMatch ? cleaned.slice(0, yearMatch.index).trim() : cleaned;
  // Strip trailing volume/issue/page/article tokens (e.g. "18 (12), evag254", "376 …", "47 (2), 183-199")
  venue = venue
    .replace(/[,\s]+\d+\s*(?:\([^)]*\))?(?:[,\s]+[\w–—-]+)?(?:\s*…|\s*\.\.\.)?\s*$/u, "")
    .replace(/[,\s…]+$/u, "")
    .trim();
  return { journal: venue || null, year };
}

const PUBLIC_ACCESS_BOILERPLATE_RE = /^(?:public\s+access|view\s+all|\d+\s+articles?|available|not\s+available|based\s+on\s+funding\s+mandates|articles\s+with\s+public\s+access\s+mandates|not\s+available\s+anywhere\b.*|articles\s+and\s+availability\s+status\s+on\s+this\s+page\b.*)$/i;

function makeBibWorkId(title: string, year: number | null, doi: string | null): string {
  if (doi) return `bib:${doi}`;
  const digest = createHash("sha1").update(`${title.toLowerCase()}|${year ?? ""}`).digest("hex").slice(0, 12);
  return `bib:${digest}`;
}

/** Parse Google Scholar "Public access → View all" copy-pasted plain text into LabWorkItem records. */
export function parseScholarPublicAccessWorks(text: string): LabWorkItem[] {
  const lines = text.replace(/\r/g, "").split("\n").map((l) => l.trim());
  const works: LabWorkItem[] = [];
  let buf: string[] = [];

  const flushBlock = (url: string | null) => {
    const cleaned = buf.filter((l) => l && !PUBLIC_ACCESS_BOILERPLATE_RE.test(l));
    buf = [];
    if (cleaned.length < 2) return;
    // Skip trailing header name line like "Qi Zhou (周琦)" left right before the first real paper block
    const venueIdx = cleaned.length - 1;
    let titleIdx = 0;
    if (cleaned.length >= 4 && /\([^)]*[\u4e00-\u9fff]+[^)]*\)$/.test(cleaned[0]!) && cleaned[0]!.length < 40) {
      titleIdx = 1;
    }
    const content = cleaned.slice(titleIdx, venueIdx + 1);
    if (content.length < 2) return;
    const rawTitle = content[0]!;
    const title = cleanScholarTitle(rawTitle);
    if (!title || title.length < 5) return;
    const venueLine = content[content.length - 1]!;
    const { journal, year } = parseScholarVenueLine(venueLine);
    const authorsLine = content.length >= 3 ? content.slice(1, -1).join(", ") : "";
    const authors = authorsLine ? trimSnippet(authorsLine.replace(/\s+/g, " ").trim(), 140) : null;
    const doi = url ? extractDoiFromUrl(url) : null;
    const finalUrl = url || (doi ? `https://doi.org/${doi}` : null);
    works.push({
      id: makeBibWorkId(title, year, doi),
      title,
      year,
      doi,
      url: finalUrl,
      journal,
      citedByCount: 0,
      topics: [],
      publishedDate: year ? `${year}-01-01` : null,
      authors,
      abstractSnippet: null,
      pubType: "article",
      isOpenAccess: Boolean(url),
    });
  };

  for (const line of lines) {
    if (!line) continue;
    const availMatch = /^Available\s+at:\s*(https?:\/\/\S+)/i.exec(line);
    if (availMatch?.[1]) {
      flushBlock(availMatch[1].trim());
      continue;
    }
    if (/^Not\s+available\b/i.test(line)) {
      if (buf.length >= 3 && !PUBLIC_ACCESS_BOILERPLATE_RE.test(line)) {
        flushBlock(null);
      }
      continue;
    }
    if (PUBLIC_ACCESS_BOILERPLATE_RE.test(line)) {
      if (buf.length > 0 && /^Articles\s+and\s+availability/i.test(line)) buf = [];
      continue;
    }
    buf.push(line);
  }
  return works;
}

const SCHOLAR_LIST_BOILERPLATE_RE = /^(?:title|cited\s+by|year|follow|show\s+more|verified\s+email\b.*|co-authors|view\s+all|public\s+access|articles|citations|h-index|i10-index|all|since\s+\d{4})$/i;

/** Parse Google Scholar homepage publication table copy-paste (title / authors / venue / cited / year). */
export function parseScholarProfileListWorks(text: string): LabWorkItem[] {
  const lines = text
    .replace(/\r/g, "")
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l && !SCHOLAR_LIST_BOILERPLATE_RE.test(l));
  const works: LabWorkItem[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i]!;
    // Match trailing "cited\tyear" or separate numeric cited + year lines after a 3-line [title, authors, venue] block
    const tabMatch = /^(\d[\d,]*)\t+((?:19|20)\d{2})$/.exec(line);
    if (tabMatch && i >= 3) {
      const title = cleanScholarTitle(lines[i - 3]!);
      const authors = trimSnippet(lines[i - 2]!, 140) || null;
      const venueInfo = parseScholarVenueLine(lines[i - 1]!);
      const citedByCount = Number.parseInt(tabMatch[1]!.replace(/,/g, ""), 10) || 0;
      const year = venueInfo.year ?? (Number.parseInt(tabMatch[2]!, 10) || null);
      if (title.length >= 6 && !/^\d/.test(title)) {
        works.push({
          id: makeBibWorkId(title, year, null),
          title,
          year,
          doi: null,
          url: null,
          journal: venueInfo.journal,
          citedByCount,
          topics: [],
          publishedDate: year ? `${year}-01-01` : null,
          authors,
          abstractSnippet: null,
          pubType: "article",
          isOpenAccess: false,
        });
      }
      i++;
      continue;
    }
    if (/^((?:19|20)\d{2})$/.test(line) && i >= 3) {
      const prevLine = lines[i - 1]!;
      const maybeCited = /^\d[\d,]*$/.test(prevLine) && i >= 4;
      const venueIdx = maybeCited ? i - 2 : i - 1;
      const authorsIdx = venueIdx - 1;
      const titleIdx = authorsIdx - 1;
      const title = cleanScholarTitle(lines[titleIdx]!);
      const venueLine = lines[venueIdx]!;
      if (title.length >= 8 && !/^\d/.test(title) && !/^((?:19|20)\d{2})$/.test(venueLine)) {
        const authors = trimSnippet(lines[authorsIdx]!, 140) || null;
        const venueInfo = parseScholarVenueLine(venueLine);
        const year = Number.parseInt(line, 10);
        const citedByCount = maybeCited ? (Number.parseInt(prevLine.replace(/,/g, ""), 10) || 0) : 0;
        works.push({
          id: makeBibWorkId(title, year, null),
          title,
          year,
          doi: null,
          url: null,
          journal: venueInfo.journal,
          citedByCount,
          topics: [],
          publishedDate: `${year}-01-01`,
          authors,
          abstractSnippet: null,
          pubType: "article",
          isOpenAccess: false,
        });
        i++;
        continue;
      }
    }
    i++;
  }
  return works;
}

/** Parse Google Scholar BibTeX, "Public access → View all" text, or profile list paste into LabWorkItem records. */
export function parseScholarBibtexWorks(bibtex: string): LabWorkItem[] {
  const src = bibtex.trim();
  if (!src) return [];
  const entries: LabWorkItem[] = [];
  let i = 0;
  const n = src.length;

  if (/@[A-Za-z]+\s*[{(]/.test(src)) {
    while (i < n) {
      const at = src.indexOf("@", i);
      if (at === -1) break;
      i = at + 1;
      let type = "";
      while (i < n && /[A-Za-z]/.test(src[i]!)) {
        type += src[i]!;
        i++;
      }
      const lowerType = type.toLowerCase();
      while (i < n && /\s/.test(src[i]!)) i++;
      if (i >= n || (src[i] !== "{" && src[i] !== "(")) continue;
      const openCh = src[i]!;
      const closeCh = openCh === "{" ? "}" : ")";
      i++;
      let depth = 0;
      const bodyStart = i;
      while (i < n) {
        const ch = src[i]!;
        if (ch === "\\" && i + 1 < n) {
          i += 2;
          continue;
        }
        if (ch === openCh) depth++;
        else if (ch === closeCh) {
          if (depth === 0) break;
          depth--;
        }
        i++;
      }
      const rawEntry = src.slice(bodyStart, i);
      i++;

      if (!lowerType || lowerType === "comment" || lowerType === "preamble" || lowerType === "string") continue;
      const firstComma = rawEntry.indexOf(",");
      if (firstComma === -1) continue;
      const fields = parseBibtexFields(rawEntry.slice(firstComma + 1));
      const title = cleanScholarTitle(fields.title ?? "");
      if (!title) continue;

      const yearRaw = fields.year ? Number.parseInt(fields.year, 10) : NaN;
      const year = Number.isInteger(yearRaw) && yearRaw >= 1900 && yearRaw <= 2100 ? yearRaw : null;
      const doi = normDoiKey(fields.doi) || (fields.url ? extractDoiFromUrl(fields.url) : null) || null;
      const rawUrl = fields.url && /^https?:\/\//i.test(fields.url) ? fields.url : null;
      const url = doi ? `https://doi.org/${doi}` : rawUrl;
      const journal = (fields.journal || fields.booktitle || fields.publisher || fields.school || "").trim() || null;
      const rawAuthors = (fields.author || "").replace(/\s+and\s+/gi, ", ").trim();
      const authors = rawAuthors ? trimSnippet(rawAuthors, 140) : null;
      const id = makeBibWorkId(title, year, doi);

      entries.push({
        id,
        title,
        year,
        doi,
        url,
        journal,
        citedByCount: 0,
        topics: [],
        publishedDate: year ? `${year}-01-01` : null,
        authors,
        abstractSnippet: fields.abstract ? trimSnippet(fields.abstract, 280) : null,
        pubType: lowerType === "article" ? "article" : lowerType,
        isOpenAccess: false,
      });
    }
  }

  const publicAccess = /Available\s+at:\s*https?:\/\//i.test(src) ? parseScholarPublicAccessWorks(src) : [];
  if (entries.length > 0 || publicAccess.length > 0) {
    return mergeMultiSourceLabWorks([entries, publicAccess]);
  }
  return mergeMultiSourceLabWorks([parseScholarProfileListWorks(src)]);
}

function normTitleMatchKey(title: string): string {
  return title.toLowerCase().replace(/[^a-z0-9\u4e00-\u9fff]+/g, "");
}

/** Merge works from multiple providers (OpenAlex IDs, ORCID, Scholar BibTeX, Europe PMC) without losing fields. */
export function mergeMultiSourceLabWorks(lists: ReadonlyArray<readonly LabWorkItem[]>): LabWorkItem[] {
  const merged: LabWorkItem[] = [];
  const byDoi = new Map<string, number>();
  const byTitleYear = new Map<string, number>();
  const byId = new Map<string, number>();

  for (const list of lists) {
    for (const w of list) {
      if (!w || !w.title || !w.title.trim()) continue;
      const doiKey = normDoiKey(w.doi);
      const tKey = normTitleMatchKey(w.title);
      const tyKey = tKey ? `${tKey}:${w.year ?? ""}` : "";
      const tyLooseKey = tKey && tKey.length >= 24 ? tKey : "";

      const hitIdx = (doiKey ? byDoi.get(doiKey) : undefined)
        ?? byId.get(w.id)
        ?? (tyKey ? byTitleYear.get(tyKey) : undefined)
        ?? (tyLooseKey ? byTitleYear.get(tyLooseKey) : undefined);

      if (hitIdx !== undefined) {
        const cur = merged[hitIdx]!;
        const betterDate = (a?: string | null, b?: string | null): string | null => {
          const sa = (a ?? "").trim();
          const sb = (b ?? "").trim();
          if (!sa) return sb || null;
          if (!sb) return sa;
          // Prefer non-placeholder dates over "-01-01" synthetic dates
          const aExact = !sa.endsWith("-01-01");
          const bExact = !sb.endsWith("-01-01");
          if (aExact && !bExact) return sa;
          if (bExact && !aExact) return sb;
          return sa <= sb ? sa : sb;
        };
        const mergedTopics = [...new Set([...(cur.topics ?? []), ...(w.topics ?? [])])].slice(0, 6);
        const preferNonBibId = cur.id.startsWith("bib:") && !w.id.startsWith("bib:") ? w.id : cur.id;
        merged[hitIdx] = {
          ...cur,
          id: preferNonBibId,
          doi: cur.doi || w.doi || null,
          url: cur.url || w.url || (w.doi ? `https://doi.org/${normDoiKey(w.doi)}` : null),
          journal: cur.journal || w.journal || null,
          year: cur.year ?? w.year ?? null,
          publishedDate: betterDate(cur.publishedDate, w.publishedDate),
          citedByCount: Math.max(cur.citedByCount ?? 0, w.citedByCount ?? 0),
          authors: (cur.authors && cur.authors.length >= (w.authors?.length ?? 0)) ? cur.authors : (w.authors ?? cur.authors ?? null),
          abstractSnippet: cur.abstractSnippet || w.abstractSnippet || null,
          titleZh: cur.titleZh || w.titleZh || null,
          topics: mergedTopics,
          pubType: cur.pubType || w.pubType || null,
          isOpenAccess: Boolean(cur.isOpenAccess || w.isOpenAccess),
        };
        if (doiKey && !byDoi.has(doiKey)) byDoi.set(doiKey, hitIdx);
        if (!byId.has(w.id)) byId.set(w.id, hitIdx);
        if (tyKey && !byTitleYear.has(tyKey)) byTitleYear.set(tyKey, hitIdx);
        if (tyLooseKey && !byTitleYear.has(tyLooseKey)) byTitleYear.set(tyLooseKey, hitIdx);
        continue;
      }

      const idx = merged.length;
      merged.push({ ...w, doi: doiKey || w.doi || null });
      if (doiKey) byDoi.set(doiKey, idx);
      byId.set(w.id, idx);
      if (tyKey) byTitleYear.set(tyKey, idx);
      if (tyLooseKey) byTitleYear.set(tyLooseKey, idx);
    }
  }
  return merged;
}

/** Walks an error's cause chain to expose root network codes instead of undici's bare "fetch failed". */
export function describeFetchError(err: unknown): string {
  const parts: string[] = [];
  let cur: unknown = err;
  for (let depth = 0; depth < 5 && cur; depth++) {
    const code = typeof (cur as { code?: unknown }).code === "string" ? (cur as { code: string }).code : "";
    const msg = cur instanceof Error ? cur.message : typeof cur === "string" ? cur : "";
    if (code && !parts.includes(code)) parts.push(code);
    if (msg && msg !== "fetch failed" && !parts.includes(msg)) parts.push(msg);
    cur = (cur as { cause?: unknown }).cause;
  }
  if (parts.length === 0) return err instanceof Error ? err.message : String(err);
  return parts.join(": ").slice(0, 140);
}
