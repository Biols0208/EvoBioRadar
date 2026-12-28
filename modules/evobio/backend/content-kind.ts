// Pure, zero-DB, zero-Token content-kind classifier and journal trackability guard for EvoBioRadar V9.7.
// Cleanly separates academic papers & preprints from software releases, science news, and blogs.

export type ContentKind = "paper" | "preprint" | "software" | "news" | "blog";

export const CONTENT_KIND_LABELS: Record<ContentKind, string> = {
  paper: "期刊论文",
  preprint: "预印本",
  software: "生信软件",
  news: "科研新闻",
  blog: "博客观点",
};

const BLOG_FEED_IDS = new Set(["hengli-blog", "molecular-ecologist", "nfcore-blog", "davetang-blog"]);
const BLOG_URL_OR_NAME_RE = /\bblog\b|lh3\.github\.io|molecularecologist\.com|nf-co\.re\/blog|davetang\.org|mp\.weixin\.qq\.com|公众号|微信|博客|专栏观点/i;

const SOFTWARE_URL_RE = /github\.com\/[^/\s]+\/[^/\s]+\/releases|bioconda\.github\.io|bioconductor\.org\/packages|cran\.r-project\.org\/(?:web\/)?packages/i;
const SOFTWARE_TAG_RE = /github\s*releases?|生信软件|软件更新|开源工具|bioconda|bioconductor/i;

const PREPRINT_RE = /biorxiv\.org|medrxiv\.org|arxiv\.org|researchsquare\.com|\b10\.1101\/|\b10\.64898\/|\b(?:bio|med)rxiv\b|\barxiv\b/i;

const NATURE_NEWS_RE = /nature\.com\/articles\/d41586-/i;
const ACADEMIC_URL_RE = /doi\.org\/|nature\.com\/articles\/s\d+|science\.org\/doi\/|academic\.oup\.com\/|onlinelibrary\.wiley\.com\/|link\.springer\.com\/article\/|sciencedirect\.com\/science\/article\/|cell\.com\/|pnas\.org\/doi\/|journals\.plos\.org\/|plos\.org\/|elifesciences\.org\/articles\/|mdpi\.com\/\d+|frontiersin\.org\/articles\/|bmcgenomics\.biomedcentral\.com\/articles\/|biomedcentral\.com\/articles\/|sciengine\.com\/|pubmed\.ncbi\.nlm\.nih\.gov\/|europepmc\.org\/|tandfonline\.com\/doi\/|cambridge\.org\/core\/journals\/|genetics\.org\/content\/|genome\.cshlp\.org\/content\//i;
const NEWS_FEED_IDS = new Set([
  "sciencenet-news",
  "nature-news",
  "physorg-evolution",
  "physorg-genetics",
  "sciencedaily-evolution",
  "sciencedaily-genetics",
  "sciencedaily-marine",
  "quanta-biology",
  "email-ebiotrade",
]);
const NEWS_NAME_OR_URL_RE = /科学网\s*·\s*科技头条|生物通|ebiotrade\.com|phys\.org|sciencedaily\.com|quantamagazine\.org|nature\s*·\s*news|the-scientist\.com|the\s*scientist|eurekalert\.org|science\s*·\s*news|reddit\.com|biostars\.org|seqanswers\.com/i;

const NON_TRACKABLE_JOURNAL_RE = new RegExp(
  [
    "biorxiv",
    "medrxiv",
    "arxiv",
    "research\\s*square",
    "ssrn",
    "osf\\s*preprints",
    "zenodo",
    "figshare",
    "dryad",
    "google\\s*scholar",
    "科学网",
    "生物通",
    "phys\\.org",
    "sciencedaily",
    "quanta\\s*magazine",
    "nature\\s*·\\s*news",
    "nature\\s*news",
    "science\\s*·\\s*news",
    "the\\s*scientist",
    "eurekalert",
    "heng\\s*li",
    "molecular\\s*ecologist",
    "nf-core",
    "github",
    "doi\\s*导入",
    "doi\\s*/\\s*zotero",
    "zotero",
    "热点收藏",
    "reddit",
    "biostars",
    "seqanswers",
    "evoldir",
    "^x\\s*·",
    "^https?://",
    "unknown",
  ].join("|"),
  "i",
);

export function extractOriginalUrlFromSummary(summary: string | null | undefined): string | null {
  if (!summary) return null;
  const m = /原文：(https?:\/\/\S+)/.exec(summary);
  return m?.[1] ?? null;
}

export function classifyHotContentKind(input: {
  feedId?: string | null;
  feedName?: string | null;
  url?: string | null;
  title?: string | null;
  summary?: string | null;
}): ContentKind {
  const feedId = (input.feedId ?? "").trim().toLowerCase();
  const feedName = (input.feedName ?? "").trim();
  const url = (input.url ?? "").trim();
  const combinedSource = `${feedId} ${feedName} ${url}`;

  if (BLOG_FEED_IDS.has(feedId) || BLOG_URL_OR_NAME_RE.test(combinedSource)) {
    return "blog";
  }
  if (url && SOFTWARE_URL_RE.test(url)) {
    return "software";
  }
  if (url && NATURE_NEWS_RE.test(url)) {
    return "news";
  }
  if (PREPRINT_RE.test(url) || (feedId.includes("biorxiv") || feedId.includes("arxiv") || feedId.includes("medrxiv"))) {
    return "preprint";
  }
  if (feedId.includes("scholar") || /google\s*scholar/i.test(feedName)) {
    return "paper";
  }
  if (feedId === "sciencenet-life-paper" || feedName.includes("科学网论文")) {
    return "paper";
  }
  if (url && /nature\.com\/articles\/s\d+/i.test(url)) {
    return "paper";
  }
  if (url && ACADEMIC_URL_RE.test(url) && !NEWS_FEED_IDS.has(feedId)) {
    return "paper";
  }
  if (NEWS_FEED_IDS.has(feedId) || NEWS_NAME_OR_URL_RE.test(combinedSource)) {
    return "news";
  }
  if (url && ACADEMIC_URL_RE.test(url)) {
    return "paper";
  }
  return "news";
}

export function classifyBookmarkContentKind(input: {
  id: string;
  sourceName?: string | null;
  sourceId?: string | null;
  sourceTags?: string[] | null;
  feedId?: string | null;
  url?: string | null;
  doi?: string | null;
  journal?: string | null;
  versionStatus?: string | null;
  isPreprint?: boolean | null;
  title?: string | null;
  summary?: string | null;
}): ContentKind {
  const url = (input.url ?? "").trim() || extractOriginalUrlFromSummary(input.summary) || "";
  const sourceName = (input.sourceName ?? "").trim();
  const sourceId = (input.sourceId ?? "").trim();
  const tagsText = Array.isArray(input.sourceTags) ? input.sourceTags.join(" ") : "";

  if (input.id.startsWith("hot-item:")) {
    return classifyHotContentKind({
      feedId: input.feedId,
      feedName: input.journal ?? sourceName,
      url,
      title: input.title,
      summary: input.summary,
    });
  }

  if (input.id.startsWith("pi-work:")) {
    return PREPRINT_RE.test(`${url} ${input.id} ${input.journal ?? ""}`) ? "preprint" : "paper";
  }

  if (
    input.versionStatus === "software_release"
    || SOFTWARE_URL_RE.test(url)
    || SOFTWARE_TAG_RE.test(`${sourceName} ${tagsText}`)
  ) {
    return "software";
  }

  if (input.versionStatus === "community") {
    const k = classifyHotContentKind({ feedId: input.feedId, feedName: input.journal ?? sourceName, url, title: input.title, summary: input.summary });
    return k === "blog" ? "blog" : "news";
  }

  if (sourceId === "evobio-hot-import") {
    if (input.doi && !input.isPreprint) return "paper";
    return classifyHotContentKind({
      feedId: input.feedId,
      feedName: input.journal ?? sourceName,
      url,
      title: input.title,
      summary: input.summary,
    });
  }

  if (input.isPreprint || input.versionStatus === "preprint_only" || PREPRINT_RE.test(`${url} ${input.doi ?? ""} ${input.journal ?? ""}`)) {
    return "preprint";
  }

  if (input.doi || (input.journal && isTrackableAcademicJournal(input.journal))) {
    return "paper";
  }

  if (NEWS_NAME_OR_URL_RE.test(`${sourceName} ${url}`)) {
    return "news";
  }
  if (BLOG_URL_OR_NAME_RE.test(`${sourceName} ${url}`)) {
    return "blog";
  }
  return "paper";
}

export function isAcademicPaperKind(kind: ContentKind): boolean {
  return kind === "paper" || kind === "preprint";
}

export function normalizeJournalKey(name: string): string {
  return name
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/\bthe\b/g, "")
    .replace(/[^a-z0-9\u4e00-\u9fff]+/g, "")
    .trim();
}

export function normalizeIssn(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const m = /\b(\d{4})-?(\d{3}[\dXx])\b/.exec(raw.trim());
  if (!m) return null;
  return `${m[1]}-${m[2]!.toUpperCase()}`;
}

export function isTrackableAcademicJournal(journal: string | null | undefined, _issn?: string | null): boolean {
  if (!journal) return false;
  const trimmed = journal.trim();
  if (trimmed.length < 3 || trimmed.length > 140) return false;
  if (NON_TRACKABLE_JOURNAL_RE.test(trimmed)) return false;
  // Reject bare URLs or email-like strings
  if (/@|\/{2}/.test(trimmed)) return false;
  // Reject obvious "Proceedings of ... conference" / book noise
  if (/\b(?:conference|symposium|workshop|abstract book)\b/i.test(trimmed)) return false;
  return true;
}
