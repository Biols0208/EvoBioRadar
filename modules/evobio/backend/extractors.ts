// Pure scholarly intelligence extractors and personal relevance scorer.
// Zero DB, zero network: safe to reuse in standalone tests.
import { readFileSync } from "node:fs";
import path from "node:path";
import type { RelevanceStrategy } from "../shared/types.ts";

export interface WatchlistEntry {
  slug: string;
  name: string;
  category: string;
  repo: string | null;
  homepage: string | null;
  ecosystem: string;
  description: string;
  sourceId: string | null;
}

export interface WatchlistConfig {
  categories: Array<{ key: string; label: string }>;
  packages: WatchlistEntry[];
}

export interface PersonalTopicRule {
  slug: string;
  label: string;
  weight: number;
  tags: string[];
  keywords: string[];
  hint: string;
}

export interface CrossDomainBridgeRule {
  id: string;
  label: string;
  matchTaxon: string[];
  keywords: string[];
  note: string;
}

export interface PersonalInterestsConfig {
  profileVersion: string;
  focalTaxa: { weight: number; keywords: string[] };
  topics: PersonalTopicRule[];
  crossDisciplinaryBridges: CrossDomainBridgeRule[];
}

export interface ExtractedRepo {
  slug: string;
  name: string;
  repo: string | null;
  homepage: string;
  ecosystem: "github" | "bioconductor" | "cran";
}

export interface ExtractedAccession {
  accession: string;
  repository: "NCBI Assembly" | "NCBI BioProject" | "ENA" | "GEO" | "Zenodo" | "Dryad" | "Figshare";
  resourceType: "reference_genome" | "sequencing_data" | "transcriptome_singlecell" | "code_and_data";
  url: string;
}

const GITHUB_NON_OWNER = new Set([
  "orgs", "topics", "features", "marketplace", "sponsors", "settings", "about", "pricing",
  "blog", "explore", "trending", "collections", "events", "search", "login", "signup",
  "notifications", "issues", "pulls", "codespaces", "apps", "enterprise", "solutions",
  "resources", "security", "customer-stories", "readme", "site", "sponsors",
]);

const GITHUB_REPO_RE = /github\.com\/([a-z0-9_.-]+)\/([a-z0-9_.-]+)/gi;
const BIOC_PACKAGE_RE = /bioconductor\.org\/packages\/(?:(?:release|devel)\/bioc\/html\/)?([a-z0-9._-]+?)(?:\.html|\/|$|\s)/gi;
const CRAN_PACKAGE_RE = /cran\.r-project\.org\/(?:web\/packages\/|package=)([a-z0-9._-]+)/gi;

const ASSEMBLY_ACC_RE = /\b(GC[AF]_\d{9}\.\d+)\b/gi;
const BIOPROJECT_RE = /\b(PRJ(?:NA|EB|DB)[A-Z]?\d{4,})\b/gi;
const GEO_RE = /\b(GSE\d{4,})\b/gi;
const ZENODO_DOI_RE = /\b(10\.5281\/zenodo\.\d+)\b/gi;
const DRYAD_DOI_RE = /\b(10\.5061\/dryad\.[a-z0-9]+)\b/gi;
const FIGSHARE_DOI_RE = /\b(10\.6084\/m9\.figshare\.(\d+)(?:\.v\d+)?)\b/gi;
const FIGSHARE_URL_RE = /\b(?:https?:\/\/)?(?:[a-z0-9-]+\.)?figshare\.com\/(?:articles\/(?:[a-z0-9_-]+\/)?[^/\s?#]+\/(\d+)(?:\/(\d+))?|s\/([a-z0-9]{12,32}))/gi;

const TAXON_PATTERNS: Array<{ group: string; re: RegExp }> = [
  { group: "fish_aquatic", re: /\b(?:salmonid|oncorhynchus|salmo\s+salar|trout|coho|teleost|cichlid|cyprinid|zebrafish|danio\s+rerio|medaka|oryzias|actinopterygii|aquaculture|fish(?:es)?)\b|鲑科|虹鳟|银鲑|硬骨鱼|鱼类|鲤科|鲷科/i },
  { group: "plant", re: /\b(?:arabidopsis|oryza|rice|wheat|maize|brassica|solanum|populus|plant(?:s)?|angiosperm|allopolyploid\s+crop)\b|拟南芥|水稻|小麦|玉米|植物|被子植物/i },
  { group: "invertebrate", re: /\b(?:drosophila|caenorhabditis|insect(?:s)?|butterfly|heliconius|beetle|mollusc|ant(?:s)?|bee(?:s)?|crustacean)\b|果蝇|线虫|昆虫|蝴蝶|软体动物/i },
  { group: "microbe", re: /\b(?:bacteria|archae(?:a|l)|yeast|saccharomyces|fung(?:us|i)|virus|viral|microb(?:e|ial)|plasmid|escherichia)\b|细菌|古菌|酵母|真菌|病毒|微生物/i },
  { group: "vertebrate", re: /\b(?:human|homo\s+sapiens|mouse|mus\s+musculus|mammal(?:s|ian)?|bird(?:s)?|avian|reptile|amphibian|frog|xenopus|turtle|vertebrate(?:s)?|tumor|cancer)\b|人类|小鼠|哺乳动物|鸟类|爬行动物|两栖动物|脊椎动物|肿瘤/i },
];

/** Canonical normalized title fingerprint for pairing preprints with peer-reviewed versions. */
export function titleFingerprint(title: string | null | undefined): string | null {
  if (!title) return null;
  const cleaned = title
    .replace(/^\[[^\]]+\]\s*/g, "")
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[^a-z0-9\u4e00-\u9fff]+/g, " ")
    .trim();
  return cleaned.length >= 25 ? cleaned : null;
}

/** Extract bioinformatics software repositories/packages referenced in text or URLs. */
export function extractSoftwareRepos(text: string, url?: string | null): ExtractedRepo[] {
  const combined = `${url ?? ""}\n${text ?? ""}`;
  const seen = new Set<string>();
  const out: ExtractedRepo[] = [];

  GITHUB_REPO_RE.lastIndex = 0;
  for (const m of combined.matchAll(GITHUB_REPO_RE)) {
    const owner = m[1]!.toLowerCase();
    const repoName = m[2]!.replace(/\.git$/i, "").replace(/[.,;:)\]]+$/, "");
    if (!repoName || GITHUB_NON_OWNER.has(owner)) continue;
    const repo = `${m[1]!}/${repoName}`;
    const key = `gh:${repo.toLowerCase()}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({
      slug: `gh-${owner}-${repoName.toLowerCase()}`.replace(/[^a-z0-9-]+/g, "-").slice(0, 72),
      name: repoName,
      repo,
      homepage: `https://github.com/${repo}`,
      ecosystem: "github",
    });
  }

  BIOC_PACKAGE_RE.lastIndex = 0;
  for (const m of combined.matchAll(BIOC_PACKAGE_RE)) {
    const pkg = m[1]!.replace(/[.,;:)\]]+$/, "");
    if (!pkg || pkg === "release" || pkg === "devel" || pkg === "bioc") continue;
    const key = `bioc:${pkg.toLowerCase()}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({
      slug: `bioc-${pkg.toLowerCase()}`.replace(/[^a-z0-9-]+/g, "-").slice(0, 72),
      name: pkg,
      repo: null,
      homepage: `https://bioconductor.org/packages/${pkg}/`,
      ecosystem: "bioconductor",
    });
  }

  CRAN_PACKAGE_RE.lastIndex = 0;
  for (const m of combined.matchAll(CRAN_PACKAGE_RE)) {
    const pkg = m[1]!.replace(/[.,;:)\]]+$/, "");
    if (!pkg) continue;
    const key = `cran:${pkg.toLowerCase()}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({
      slug: `cran-${pkg.toLowerCase()}`.replace(/[^a-z0-9-]+/g, "-").slice(0, 72),
      name: pkg,
      repo: null,
      homepage: `https://cran.r-project.org/package=${pkg}`,
      ecosystem: "cran",
    });
  }

  return out;
}

/** Extract NCBI Assembly / BioProject / ENA / GEO / Zenodo / Dryad / Figshare accessions from text. */
export function extractDataAccessions(text: string): ExtractedAccession[] {
  if (!text) return [];
  const seen = new Set<string>();
  const out: ExtractedAccession[] = [];
  const push = (item: ExtractedAccession) => {
    const key = `${item.repository}:${item.accession.toLowerCase()}`;
    if (seen.has(key)) return;
    seen.add(key);
    out.push(item);
  };

  ASSEMBLY_ACC_RE.lastIndex = 0;
  for (const m of text.matchAll(ASSEMBLY_ACC_RE)) {
    const acc = m[1]!.toUpperCase();
    push({
      accession: acc,
      repository: "NCBI Assembly",
      resourceType: "reference_genome",
      url: `https://www.ncbi.nlm.nih.gov/datasets/genome/${acc}/`,
    });
  }
  BIOPROJECT_RE.lastIndex = 0;
  for (const m of text.matchAll(BIOPROJECT_RE)) {
    const acc = m[1]!.toUpperCase();
    const isEna = acc.startsWith("PRJEB");
    push({
      accession: acc,
      repository: isEna ? "ENA" : "NCBI BioProject",
      resourceType: "sequencing_data",
      url: isEna ? `https://www.ebi.ac.uk/ena/browser/view/${acc}` : `https://www.ncbi.nlm.nih.gov/bioproject/${acc}`,
    });
  }
  GEO_RE.lastIndex = 0;
  for (const m of text.matchAll(GEO_RE)) {
    const acc = m[1]!.toUpperCase();
    push({
      accession: acc,
      repository: "GEO",
      resourceType: "transcriptome_singlecell",
      url: `https://www.ncbi.nlm.nih.gov/geo/query/acc.cgi?acc=${acc}`,
    });
  }
  ZENODO_DOI_RE.lastIndex = 0;
  for (const m of text.matchAll(ZENODO_DOI_RE)) {
    const doi = m[1]!.toLowerCase();
    push({
      accession: doi,
      repository: "Zenodo",
      resourceType: "code_and_data",
      url: `https://doi.org/${doi}`,
    });
  }
  DRYAD_DOI_RE.lastIndex = 0;
  for (const m of text.matchAll(DRYAD_DOI_RE)) {
    const doi = m[1]!.toLowerCase();
    push({
      accession: doi,
      repository: "Dryad",
      resourceType: "code_and_data",
      url: `https://doi.org/${doi}`,
    });
  }
  const figshareNumericIds = new Set<string>();
  FIGSHARE_DOI_RE.lastIndex = 0;
  for (const m of text.matchAll(FIGSHARE_DOI_RE)) {
    const doi = m[1]!.toLowerCase();
    const numericId = m[2];
    if (numericId) figshareNumericIds.add(numericId);
    push({
      accession: doi,
      repository: "Figshare",
      resourceType: "code_and_data",
      url: `https://doi.org/${doi}`,
    });
  }
  FIGSHARE_URL_RE.lastIndex = 0;
  for (const m of text.matchAll(FIGSHARE_URL_RE)) {
    const articleId = m[1];
    const version = m[2];
    const shareHash = m[3];
    if (articleId && figshareNumericIds.has(articleId)) continue;
    const rawMatch = m[0]!.replace(/[.,;:)\]]+$/, "");
    const normalizedUrl = /^https?:\/\//i.test(rawMatch) ? rawMatch : `https://${rawMatch}`;
    if (articleId) {
      figshareNumericIds.add(articleId);
      push({
        accession: version ? `figshare:${articleId}.v${version}` : `figshare:${articleId}`,
        repository: "Figshare",
        resourceType: "code_and_data",
        url: normalizedUrl,
      });
    } else if (shareHash) {
      push({
        accession: `figshare:s/${shareHash}`,
        repository: "Figshare",
        resourceType: "code_and_data",
        url: `https://figshare.com/s/${shareHash}`,
      });
    }
  }
  return out;
}

/** Classify the primary organism taxon group from title/abstract text. */
export function detectTaxonGroup(text: string): string {
  for (const { group, re } of TAXON_PATTERNS) {
    if (re.test(text)) return group;
  }
  return "other";
}

/** Parse a semantic-like release version tag from a GitHub Release title or URL. */
export function parseReleaseVersion(title: string, url?: string | null): string | null {
  const fromTitle = /\b(v?\d+\.\d+(?:\.\d+)*(?:[-+][a-z0-9.]+)?)\b/i.exec(title);
  if (fromTitle) return fromTitle[1]!;
  if (url) {
    const fromUrl = /\/releases\/tag\/([^/?#]+)/i.exec(url);
    if (fromUrl) return decodeURIComponent(fromUrl[1]!);
  }
  return null;
}

let watchlistCache: { root: string; value: WatchlistConfig } | null = null;
let profileCache: { root: string; value: PersonalInterestsConfig } | null = null;

export function loadWatchlistConfig(repoRoot: string): WatchlistConfig {
  if (watchlistCache && watchlistCache.root === repoRoot) return watchlistCache.value;
  const parsed = JSON.parse(readFileSync(path.join(repoRoot, "config/software_watchlist.json"), "utf8")) as WatchlistConfig;
  watchlistCache = { root: repoRoot, value: parsed };
  return parsed;
}

export function loadPersonalProfile(repoRoot: string): PersonalInterestsConfig {
  if (profileCache && profileCache.root === repoRoot) return profileCache.value;
  const parsed = JSON.parse(readFileSync(path.join(repoRoot, "config/personal_interests.json"), "utf8")) as PersonalInterestsConfig;
  profileCache = { root: repoRoot, value: parsed };
  return parsed;
}

export interface RelevanceInput {
  title: string;
  text: string;
  category: string | null;
  tags: readonly string[];
  scientificScore: number | null;
  hasDataAccession?: boolean;
}

export interface RelevanceResult {
  relevanceScore: number;
  scientificScore: number | null;
  strategy: RelevanceStrategy;
  matchedTopics: string[];
  crossDomainBridge: string | null;
  connectionNote: string | null;
  profileVersion: string;
}

/**
 * Score personal research relevance strictly independently from scientific value.
 * Assigns a recommendation strategy designed to prevent echo chambers:
 * high scientific value + low personal overlap still surfaces as "frontier" or "cross_disciplinary".
 */
export function scorePersonalRelevance(input: RelevanceInput, profile: PersonalInterestsConfig): RelevanceResult {
  const haystack = `${input.title}\n${input.text}`.toLowerCase();
  const tagSet = new Set(input.tags);
  const taxonGroup = detectTaxonGroup(`${input.title}\n${input.text}`);

  let score = 0;
  const matchedTopics: string[] = [];
  const hints: string[] = [];

  for (const topic of profile.topics) {
    const tagHit = topic.tags.some((t) => tagSet.has(t));
    const kwHit = topic.keywords.some((kw) => haystack.includes(kw.toLowerCase()));
    if (!tagHit && !kwHit) continue;
    score += topic.weight * (tagHit && kwHit ? 1.15 : 1);
    matchedTopics.push(topic.label);
    if (hints.length < 2) hints.push(topic.hint);
  }

  const focalHit = profile.focalTaxa.keywords.some((kw) => haystack.includes(kw.toLowerCase()));
  if (focalHit) score += profile.focalTaxa.weight;

  const relevanceScore = Math.max(0, Math.min(100, Math.round(score)));
  const sci = input.scientificScore ?? null;

  let crossDomainBridge: string | null = null;
  let bridgeNote: string | null = null;
  if (!focalHit || taxonGroup === "plant" || taxonGroup === "microbe" || taxonGroup === "other") {
    for (const bridge of profile.crossDisciplinaryBridges) {
      const taxonOk = bridge.matchTaxon.includes(taxonGroup) || bridge.matchTaxon.includes("other");
      const kwOk = bridge.keywords.some((kw) => haystack.includes(kw.toLowerCase()));
      if (taxonOk && kwOk) {
        crossDomainBridge = bridge.label;
        bridgeNote = bridge.note;
        break;
      }
    }
  }

  const isMethod =
    input.category === "bioinformatics" ||
    input.category === "genome-technology" ||
    tagSet.has("新方法/软件") ||
    tagSet.has("软件更新") ||
    tagSet.has("基准评测");
  const isData = input.hasDataAccession === true || tagSet.has("数据资源");

  let strategy: RelevanceStrategy = "general";
  if ((sci === null || sci >= 70) && relevanceScore >= 60) {
    strategy = "focus";
  } else if (isMethod && ((sci !== null && sci >= 68) || relevanceScore >= 40)) {
    strategy = "method";
  } else if (crossDomainBridge && (sci === null || sci >= 65)) {
    strategy = "cross_disciplinary";
  } else if (sci !== null && sci >= 78 && relevanceScore < 45) {
    strategy = "frontier";
  } else if (isData && (relevanceScore >= 40 || focalHit)) {
    strategy = "data_resource";
  } else if (isData && sci !== null && sci < 65) {
    strategy = "data_resource";
  }

  const connectionNote =
    strategy === "cross_disciplinary" && bridgeNote
      ? bridgeNote
      : hints.length > 0
        ? hints.join(" ")
        : strategy === "frontier"
          ? "与当前核心课题距离较远但科学价值较高，建议作为拓展视野的前沿必读。"
          : null;

  return {
    relevanceScore,
    scientificScore: sci,
    strategy,
    matchedTopics: matchedTopics.slice(0, 6),
    crossDomainBridge,
    connectionNote,
    profileVersion: profile.profileVersion,
  };
}
