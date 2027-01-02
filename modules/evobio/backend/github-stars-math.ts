// Pure zero-DB, zero-network helpers for multi-account GitHub Starred repo import,
// bioinformatics relevance filtering, category classification, and cross-account deduplication.

export interface RawGithubStarRepo {
  fullName: string;
  name: string;
  description: string | null;
  htmlUrl: string;
  homepage: string | null;
  topics: string[];
  language: string | null;
  stargazersCount: number;
  pushedAt: string | null;
  archived: boolean;
  fork: boolean;
}

export type SoftwareCategoryKey =
  | "assembly_structure"
  | "comparative_evolution"
  | "population_variation"
  | "multiomics_singlecell"
  | "general_tools";

const GH_USERNAME_RE = /^[a-z0-9](?:[a-z0-9-]{0,37}[a-z0-9])?$/i;

/** Accept "user", "@user", "https://github.com/user", or "github.com/user?tab=stars". */
export function normalizeGithubUsername(raw: string | null | undefined): string | null {
  if (!raw || !raw.trim()) return null;
  let s = raw.trim().replace(/^@+/, "");
  const urlMatch = /^(?:https?:\/\/)?(?:www\.)?github\.com\/([^/?#\s]+)/i.exec(s);
  if (urlMatch) {
    s = urlMatch[1]!.replace(/^@+/, "");
  }
  if (!s || s.includes("/") || s.includes("--")) return null;
  const reserved = new Set([
    "settings", "explore", "topics", "collections", "orgs", "sponsors",
    "features", "marketplace", "trending", "notifications", "login", "signup",
  ]);
  if (reserved.has(s.toLowerCase())) return null;
  return GH_USERNAME_RE.test(s) ? s : null;
}

const BIO_TOPIC_SET = new Set([
  "bioinformatics", "computational-biology", "genomics", "evolution", "evolutionary-biology",
  "comparative-genomics", "population-genetics", "population-genomics", "phylogenetics", "phylogeny",
  "phylogenomics", "genome-assembly", "pangenome", "pangenomics", "transposable-elements",
  "repeatmasker", "single-cell", "scrna-seq", "scatac-seq", "spatial-transcriptomics",
  "transcriptomics", "rna-seq", "atac-seq", "chip-seq", "epigenomics", "epigenetics",
  "methylation", "hi-c", "structural-variation", "variant-calling", "vcf", "gwas",
  "metagenomics", "microbiome", "ecology", "conservation-genetics", "aquaculture",
  "bioconductor", "bioconda", "nf-core", "nextflow", "snakemake", "ngs", "sequencing",
  "nanopore", "pacbio", "long-reads", "long-read", "haplotype", "synteny", "orthology",
  "alignment", "sequence-analysis", "proteomics", "structural-biology", "alphafold",
  "multiomics", "multi-omics", "genomic-prediction", "breeding", "polyploidy", "wgd",
]);

const BIO_TEXT_RE = new RegExp(
  [
    "\\bbioinformatic\\w*",
    "\\bgenom(?:e|es|ic|ics)\\b",
    "\\bcomparative\\s+genom\\w*",
    "\\bevol(?:ution|utionary)\\b",
    "\\bphylogen(?:y|etic|etics|omic|omics)\\b",
    "\\bortholog\\w*",
    "\\bsynten(?:y|ic)\\b",
    "\\bpangenom\\w*",
    "\\btranspos(?:on|able\\s+element)",
    "\\bpolyploid\\w*",
    "\\bwgd\\b",
    "\\bhaplotype\\w*",
    "\\bhi-?c\\b",
    "\\btelomere-to-telomere\\b",
    "\\bt2t\\b",
    "\\bpacbio\\b",
    "\\bnanopore\\b",
    "\\bhifi\\b",
    "\\bont\\b\\s*(?:read|seq|assembl)",
    "\\blong-?read\\w*",
    "\\bde\\s*novo\\s+assembl\\w*",
    "\\bgenome\\s+assembl\\w*",
    "\\bscaffold(?:ing|er)\\b",
    "\\bstructural\\s+varia\\w*",
    "\\bvariant\\s+call\\w*",
    "\\b(?:bam|cram|vcf|bcf|gff|gtf|fasta|fastq|paf|gfa|bedtools|samtools|bcftools)\\b",
    "\\bminimap\\w*",
    "\\bhifiasm\\b",
    "\\biq-?tree\\b",
    "\\bpopulation\\s+(?:genetic|genomic)\\w*",
    "\\bintrogression\\b",
    "\\badmixture\\b",
    "\\bcoalescent\\b",
    "\\bfst\\b",
    "\\bgwas\\b",
    "\\bscrna-?seq\\b",
    "\\bsingle-?cell\\b",
    "\\bspatial\\s+transcriptom\\w*",
    "\\btranscriptom\\w*",
    "\\brna-?seq\\b",
    "\\batac-?seq\\b",
    "\\bchip-?seq\\b",
    "\\bcut&?(?:run|tag)\\b",
    "\\bmethylation\\b",
    "\\bepigenom\\w*",
    "\\bchromatin\\b",
    "\\bmulti-?omics?\\b",
    "\\bmetagenom\\w*",
    "\\bmicrobiom\\w*",
    "\\bbioconductor\\b",
    "\\bbioconda\\b",
    "\\bnf-?core\\b",
    "\\bnextflow\\b",
    "\\bsnakemake\\b",
    "\\bprotein\\s+(?:structure|fold|design|language\\s+model)\\b",
    "\\balphafold\\b",
    "\\bsequence\\s+(?:align|analysis|search|cluster)\\w*",
    "\\bk-?mer\\w*",
    "\\bsex\\s+(?:chromosome|determination)\\b",
    "\\bsalmon(?:id|s)?\\b",
    "\\bteleost\\w*",
    "\\b生物信息",
    "\\b基因组",
    "\\b转录组",
    "\\b单细胞",
    "\\b系统发育",
    "\\b进化",
    "\\b组装",
  ].join("|"),
  "i",
);

/** Decide whether a starred GitHub repo is relevant to evolutionary biology / genomics / bioinformatics. */
export function isBioinfoGithubRepo(repo: RawGithubStarRepo): boolean {
  const topics = (repo.topics ?? []).map((t) => t.toLowerCase().trim());
  for (const tp of topics) {
    if (BIO_TOPIC_SET.has(tp)) return true;
  }
  const text = `${repo.fullName} ${repo.name} ${repo.description ?? ""} ${topics.join(" ")}`;
  return BIO_TEXT_RE.test(text);
}

const MULTIOMICS_RE = /\b(?:single-?cell|scrna(?:-?seq)?|scatac(?:-?seq)?|spatial\s+transcriptom\w*|transcriptom\w*|rna-?seq|atac-?seq|chip-?seq|cut&?(?:run|tag)|methylat\w*|epigen\w*|chromatin|multi-?omics?|nf-?core|nextflow|snakemake|seurat|scanpy|scvi|archr|signac)\b/i;
const POPVAR_RE = /\b(?:population\s+(?:genetic|genomic)\w*|variant\s+call\w*|vcf|bcf|gwas|snp|introgression|admixture|coalescent|fst|plink|gatk|angsd|pixy|dsuite|slim|msprime|tsinfer|demograph\w*|haplotype\s+phasing|genotyp\w*)\b|ancestral\s+recombination|\bargs?\b.*(?:genom|coalesc|tree|mutat)/i;
const COMP_EVO_RE = /\b(?:wgd|paml|hyphy|beast|pgls|iq-?tree|astral|ortholog\w*|phylogen\w*|evol(?:ution\w*|v\w*)|synteny|polyploid\w*|comparative\s+genom\w*|macroevol\w*|genespace|scorpios|diversif\w*|sex\s+(?:chromosom|determin)\w*)\b/i;
const ASSEMBLY_RE = /\b(?:genome\s+assembl\w*|de\s*novo\s+assembl\w*|hifi|t2t|telomere|hi-?c|scaffold\w*|pangenom\w*|repeatmask\w*|transpos\w*|k-?mer\w*|minimap\w*|hifiasm|verkko|yahs|haphic|syri|flye|bam|cram|gff|gtf|fasta|fastq|paf|gfa|bedtools|samtools|bcftools|long-?read\w*|nanopore|pacbio|annotation\s+pipeline|genomic\w*|bioinformatic\w*|sequence\s+align\w*)\b/i;

/** Map a GitHub repo to one of the EvoBioRadar software categories, falling back to general_tools for non-bio utilities. */
export function classifySoftwareCategory(repo: RawGithubStarRepo): SoftwareCategoryKey {
  const text = `${repo.fullName} ${repo.description ?? ""} ${(repo.topics ?? []).join(" ")}`;
  if (MULTIOMICS_RE.test(text)) return "multiomics_singlecell";
  if (POPVAR_RE.test(text)) return "population_variation";
  if (COMP_EVO_RE.test(text)) return "comparative_evolution";
  if (ASSEMBLY_RE.test(text) || isBioinfoGithubRepo(repo)) return "assembly_structure";
  return "general_tools";
}

export interface DedupedGithubStarRepo extends RawGithubStarRepo {
  normalizedKey: string;
  starredBy: string[];
}

/**
 * Deduplicate starred repositories across multiple GitHub accounts by case-insensitive `owner/repo`,
 * preserving first-seen metadata and merging all starring usernames in order.
 */
export function dedupStarredReposAcrossAccounts(
  entries: ReadonlyArray<{ account: string; repo: RawGithubStarRepo }>,
): { unique: DedupedGithubStarRepo[]; duplicateCount: number } {
  const byKey = new Map<string, DedupedGithubStarRepo>();
  let duplicateCount = 0;

  for (const { account, repo } of entries) {
    const cleanAccount = account.trim();
    const key = repo.fullName.trim().toLowerCase();
    if (!key) continue;

    const existing = byKey.get(key);
    if (existing) {
      duplicateCount++;
      if (cleanAccount && !existing.starredBy.some((u) => u.toLowerCase() === cleanAccount.toLowerCase())) {
        existing.starredBy.push(cleanAccount);
      }
      // Prefer richer metadata if the first account returned a sparser copy
      if (!existing.description && repo.description) existing.description = repo.description;
      if (!existing.homepage && repo.homepage) existing.homepage = repo.homepage;
      if (repo.topics.length > existing.topics.length) existing.topics = [...repo.topics];
      if (repo.stargazersCount > existing.stargazersCount) existing.stargazersCount = repo.stargazersCount;
      continue;
    }

    byKey.set(key, {
      ...repo,
      topics: [...(repo.topics ?? [])],
      normalizedKey: key,
      starredBy: cleanAccount ? [cleanAccount] : [],
    });
  }

  return {
    unique: [...byKey.values()],
    duplicateCount,
  };
}

/**
 * Curated domain queries for GitHub REST GET /search/repositories.
 * Avoids `topic:A OR topic:B` and parentheses `(...)`, which GitHub's repository search parser rejects with HTTP 422.
 */
export const CURATED_GITHUB_SEARCH_QUERIES: ReadonlyArray<{ label: string; query: string; perPage: number }> = [
  { label: "生物信息高星", query: "topic:bioinformatics stars:>300 archived:false", perPage: 20 },
  { label: "基因组组装", query: '"genome assembly" OR "long-read" stars:>80 archived:false', perPage: 20 },
  { label: "进化与系统发育", query: "phylogenetics OR phylogenomics stars:>80 archived:false", perPage: 15 },
  { label: "单细胞与泛基因组", query: 'pangenome OR "single-cell" stars:>120 archived:false', perPage: 15 },
  { label: "转座子与鱼类基因组", query: 'transposon OR "transposable elements" stars:>30 archived:false', perPage: 12 },
];

export function parseGithubRateLimitWaitSec(
  headers: Pick<Headers, "get">,
  nowMs = Date.now(),
): number | null {
  const retryAfter = headers.get("retry-after")?.trim();
  if (retryAfter) {
    const secs = Number(retryAfter);
    if (Number.isFinite(secs) && secs > 0) return Math.ceil(secs);
    const ts = Date.parse(retryAfter);
    if (Number.isFinite(ts)) return Math.max(1, Math.ceil((ts - nowMs) / 1000));
  }
  const resetRaw = headers.get("x-ratelimit-reset")?.trim();
  if (resetRaw) {
    const resetSec = Number(resetRaw);
    if (Number.isFinite(resetSec) && resetSec > 0) {
      return Math.max(1, Math.ceil(resetSec - nowMs / 1000));
    }
  }
  return null;
}

export function formatGithubRateLimitError(status: number, hasToken: boolean, waitSec: number | null): string {
  const waitHint = waitSec !== null ? `，约 ${waitSec} 秒后恢复` : "";
  if (hasToken) {
    return `GitHub Search API 限流（HTTP ${status}，已配置 GITHUB_TOKEN${waitHint}）`;
  }
  return `GitHub Search API 匿名限流（HTTP ${status}，10次/分${waitHint}），可在 .env 配置 GITHUB_TOKEN 提升至 30次/分`;
}

export function parseGithubApiErrorDetail(bodyText: string): string | null {
  try {
    const parsed = JSON.parse(bodyText) as { message?: unknown; errors?: Array<{ message?: unknown }> };
    const detail = typeof parsed.errors?.[0]?.message === "string"
      ? parsed.errors[0].message.trim()
      : typeof parsed.message === "string"
        ? parsed.message.trim()
        : "";
    return detail ? detail.slice(0, 120) : null;
  } catch {
    return null;
  }
}
