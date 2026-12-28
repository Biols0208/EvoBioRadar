// Pure helpers for interactive software/journal configuration and gradual preference drift from starred items.
// Zero DB, zero network: safe to reuse in standalone tests.
import { createHash } from "node:crypto";
import type { PersonalInterestsConfig } from "./extractors.ts";
import type {
  CalibrationOverrides,
  CustomJournalMode,
  StarPreferenceAnalysisResponse,
  StarredTopicNudge,
  SuggestedLabCandidate,
} from "../shared/types.ts";

export interface ParsedGithubRepo {
  owner: string;
  repo: string;
  fullRepo: string;
  slug: string;
  sourceId: string;
  homepage: string;
}

const GH_OWNER_REPO_RE = /^(?:https?:\/\/(?:www\.)?github\.com\/)?([a-z0-9_.-]+)\/([a-z0-9_.-]+?)(?:\.git)?(?:[/?#].*)?$/i;

/** Parse either "owner/repo" or a full GitHub URL into normalized identifiers. */
export function normalizeGithubRepo(raw: string | null | undefined): ParsedGithubRepo | null {
  if (!raw || !raw.trim()) return null;
  const m = GH_OWNER_REPO_RE.exec(raw.trim());
  if (!m) return null;
  const owner = m[1]!;
  const repo = m[2]!;
  if (owner.toLowerCase() === "orgs" || owner.toLowerCase() === "topics" || repo.includes("..")) return null;
  const fullRepo = `${owner}/${repo}`;
  const slug = `gh-${owner}-${repo}`.toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/-+/g, "-").slice(0, 64);
  return {
    owner,
    repo,
    fullRepo,
    slug,
    sourceId: slug,
    homepage: `https://github.com/${fullRepo}`,
  };
}

/** Normalize an ISSN to NNNN-NNNC format (accepting digits + X, with or without hyphen). */
export function normalizeIssn(raw: string | null | undefined): string | null {
  if (!raw || !raw.trim()) return null;
  const cleaned = raw.trim().toUpperCase().replace(/[^0-9X]/g, "");
  if (!/^\d{7}[\dX]$/.test(cleaned)) return null;
  return `${cleaned.slice(0, 4)}-${cleaned.slice(4)}`;
}

export type IssnJournalProvider = "epmc" | "crossref" | "openalex";

export interface CustomJournalSourceSpec {
  id: string;
  sourceId: string;
  name: string;
  issn: string | null;
  feedUrl: string | null;
  mode: CustomJournalMode;
  kind: "json_list" | "rss";
  config: Record<string, unknown>;
}

/**
 * Build a validated json_list source config for an ISSN journal across Europe PMC, Crossref, or OpenAlex.
 * Strictly emits keys allowed by packages/backend/src/sources/config-keys.ts.
 */
export function buildIssnProviderConfig(
  issn: string,
  provider: IssnJournalProvider,
  mailto?: string,
): { mode: Exclude<CustomJournalMode, "rss">; config: Record<string, unknown> } {
  const cleanMailto = mailto?.trim();
  const mailSuffix = cleanMailto ? `&mailto=${encodeURIComponent(cleanMailto)}` : "";

  if (provider === "crossref") {
    return {
      mode: "crossref_issn",
      config: {
        url: `https://api.crossref.org/journals/${encodeURIComponent(issn)}/works?sort=published&order=desc&rows=25${mailSuffix}`,
        mode: "json_api",
        itemsPath: "message.items",
        titlePaths: ["title.0"],
        urlTemplate: "https://doi.org/{raw:DOI}",
        urlTemplateFallback: "{raw:URL}",
        summaryPaths: ["abstract"],
        summaryIsBody: true,
        authorPaths: ["author.0.family"],
        publishedAtPath: "created.date-time",
        publishedAtUtcOffset: "+00:00",
        externalIdPath: "DOI",
        _aihot: { initialBackfillLimit: 12 },
      },
    };
  }

  if (provider === "openalex") {
    return {
      mode: "openalex_issn",
      config: {
        url: `https://api.openalex.org/works?filter=primary_location.source.issn:${encodeURIComponent(issn)}&sort=publication_date:desc&per-page=25${mailSuffix}`,
        mode: "json_api",
        itemsPath: "results",
        titlePaths: ["display_name", "title"],
        urlTemplate: "{raw:doi}",
        urlTemplateFallback: "{raw:id}",
        authorPaths: ["authorships.0.author.display_name"],
        publishedAtPath: "publication_date",
        publishedAtUtcOffset: "+00:00",
        externalIdPath: "id",
        _aihot: { initialBackfillLimit: 12 },
      },
    };
  }

  const query = encodeURIComponent(`ISSN:"${issn}"`);
  return {
    mode: "epmc_issn",
    config: {
      url: `https://www.ebi.ac.uk/europepmc/webservices/rest/search?query=${query}&resultType=core&pageSize=25&sort=P_PDATE_D%20desc&format=json`,
      mode: "json_api",
      itemsPath: "resultList.result",
      titlePaths: ["title"],
      urlTemplate: "https://doi.org/{raw:doi}",
      urlTemplateFallback: "https://pubmed.ncbi.nlm.nih.gov/{pmid}/",
      summaryPaths: ["abstractText"],
      summaryIsBody: true,
      authorPaths: ["authorString"],
      publishedAtPath: "firstPublicationDate",
      publishedAtUtcOffset: "+00:00",
      externalIdPath: "id",
      _aihot: { initialBackfillLimit: 12 },
    },
  };
}

/**
 * Build a validated AIHOT sources row for a user-added journal.
 * Strictly emits keys allowed by packages/backend/src/sources/config-keys.ts.
 */
export function buildCustomJournalSourceConfig(input: {
  name: string;
  issn?: string | null;
  feedUrl?: string | null;
  provider?: IssnJournalProvider;
  mailto?: string;
}): CustomJournalSourceSpec {
  const name = input.name.trim();
  if (!name) throw new Error("Journal name is required");
  const issn = normalizeIssn(input.issn);
  const feedUrl = input.feedUrl?.trim() || null;

  // Exclude provider from the hash so switching between Europe PMC / Crossref / OpenAlex updates the same sourceId.
  const hash = createHash("sha256").update(`${name.toLowerCase()}|${issn ?? ""}|${feedUrl ?? ""}`).digest("hex").slice(0, 8);
  const baseId = name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 28) || "journal";
  const sourceId = `custom-j-${baseId}-${hash}`;

  if (issn) {
    const built = buildIssnProviderConfig(issn, input.provider ?? "epmc", input.mailto);
    return {
      id: sourceId,
      sourceId,
      name,
      issn,
      feedUrl: null,
      mode: built.mode,
      kind: "json_list",
      config: built.config,
    };
  }

  if (feedUrl && /^https?:\/\//i.test(feedUrl)) {
    return {
      id: sourceId,
      sourceId,
      name,
      issn: null,
      feedUrl,
      mode: "rss",
      kind: "rss",
      config: {
        feedUrl,
        summaryIsBody: true,
        _aihot: { initialBackfillLimit: 12 },
      },
    };
  }

  throw new Error("Either a valid ISSN (e.g. 0737-4038) or an http(s) RSS feedUrl is required");
}

export interface StarredPreferenceDoc {
  articleId: string;
  title: string;
  text: string;
  matchedTopics: readonly string[];
  taxonGroup: string;
  author: string | null;
  institutionName: string | null;
}

const STOP = new Set([
  "a", "an", "the", "and", "or", "for", "of", "in", "on", "at", "to", "by", "from", "with", "into", "across",
  "between", "during", "after", "before", "via", "using", "based", "new", "novel", "study", "analysis",
  "genome", "genomes", "genomic", "species", "gene", "genes", "genetic", "evolution", "evolutionary",
  "reveals", "reveal", "shows", "show", "method", "methods", "model", "models", "data", "single", "cell",
  "population", "populations", "molecular", "functional", "comparative", "sequencing", "assembly",
]);

function clamp(n: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, n));
}

/**
 * Analyze starred/positively labeled papers to propose damped gradual preference nudges:
 * - Each topic's step delta is clamped to [-2, +4] per apply (cumulative [-12, +15]).
 * - Extracts recurring new 2-word biological title phrases as candidate custom keywords.
 * - Surfaces recurring institutions/authors not already in focal labs.
 */
export function analyzeStarredPreferences(
  docs: readonly StarredPreferenceDoc[],
  profile: PersonalInterestsConfig,
  currentOverrides: Pick<CalibrationOverrides, "topicWeightDeltas" | "customKeywords" | "customTaxa"> | null | undefined,
  existingLabNames: readonly string[] = [],
  requestedStarCount = docs.length,
): StarPreferenceAnalysisResponse {
  const curDeltas = currentOverrides?.topicWeightDeltas ?? {};
  const curKeywords = (currentOverrides?.customKeywords ?? []).map((k) => k.trim()).filter(Boolean);
  const curTaxa = (currentOverrides?.customTaxa ?? []).map((k) => k.trim()).filter(Boolean);
  const existingKwLower = new Set([
    ...profile.topics.flatMap((t) => [t.label.toLowerCase(), ...t.keywords.map((k) => k.toLowerCase())]),
    ...curKeywords.map((k) => k.toLowerCase()),
  ]);
  const existingLabLower = existingLabNames.map((n) => n.trim().toLowerCase()).filter(Boolean);

  const topicHits = new Map<string, number>();
  const taxaCounts = new Map<string, number>();
  const phraseArticles = new Map<string, Set<string>>();
  const instBuckets = new Map<string, { name: string; count: number; sampleTitle: string }>();

  for (const doc of docs) {
    for (const rawTopic of doc.matchedTopics) {
      const key = rawTopic.trim().toLowerCase();
      if (key) topicHits.set(key, (topicHits.get(key) ?? 0) + 1);
    }
    if (doc.taxonGroup && doc.taxonGroup !== "other") {
      taxaCounts.set(doc.taxonGroup, (taxaCounts.get(doc.taxonGroup) ?? 0) + 1);
    }

    const words = doc.title
      .replace(/^\[[^\]]+\]\s*/g, "")
      .toLowerCase()
      .replace(/[^a-z0-9-\s]/g, " ")
      .split(/\s+/)
      .filter((w) => w.length >= 4 && /^[a-z][a-z0-9-]*$/.test(w) && !STOP.has(w));
    for (let i = 0; i < words.length - 1; i++) {
      const phrase = `${words[i]!} ${words[i + 1]!}`;
      if (words[i] === words[i + 1] || existingKwLower.has(phrase)) continue;
      let set = phraseArticles.get(phrase);
      if (!set) {
        set = new Set();
        phraseArticles.set(phrase, set);
      }
      set.add(doc.articleId);
    }

    const inst = doc.institutionName?.trim();
    if (inst && !existingLabLower.some((ex) => ex.includes(inst.toLowerCase()) || inst.toLowerCase().includes(ex))) {
      const k = inst.toLowerCase();
      const prev = instBuckets.get(k);
      instBuckets.set(k, {
        name: inst,
        count: (prev?.count ?? 0) + 1,
        sampleTitle: prev?.sampleTitle ?? doc.title,
      });
    }
  }

  const totalDocs = Math.max(1, docs.length);
  const topTopics: StarredTopicNudge[] = profile.topics
    .map((topic) => {
      const hits = (topicHits.get(topic.slug.toLowerCase()) ?? 0) + (topicHits.get(topic.label.toLowerCase()) ?? 0);
      const share = hits / totalDocs;
      const currentDelta = Number(curDeltas[topic.slug] ?? 0) || 0;
      let stepDelta = 0;
      if (docs.length >= 2) {
        if (hits >= 2 && share >= 0.25) stepDelta = 3;
        else if (hits >= 2) stepDelta = 2;
        else if (hits === 1 && share >= 0.2) stepDelta = 1;
        else if (hits === 0 && docs.length >= 6) stepDelta = -1;
      } else if (hits >= 1) {
        stepDelta = 1;
      }
      stepDelta = clamp(stepDelta, -2, 4);
      const nextDelta = clamp(currentDelta + stepDelta, -12, 15);
      return {
        slug: topic.slug,
        label: topic.label,
        starHits: hits,
        currentDelta,
        stepDelta: nextDelta - currentDelta,
        nextDelta,
        currentWeight: clamp(topic.weight + currentDelta, 5, 45),
        nextWeight: clamp(topic.weight + nextDelta, 5, 45),
      };
    })
    .sort((a, b) => b.starHits - a.starHits || b.stepDelta - a.stepDelta);

  const suggestedKeywords = Array.from(phraseArticles.entries())
    .filter(([, set]) => set.size >= (docs.length >= 3 ? 2 : 1))
    .sort((a, b) => b[1].size - a[1].size || a[0].localeCompare(b[0]))
    .slice(0, 6)
    .map(([phrase]) => phrase);

  const suggestedLabs: SuggestedLabCandidate[] = Array.from(instBuckets.values())
    .filter((b) => b.count >= 2)
    .sort((a, b) => b.count - a.count)
    .slice(0, 5)
    .map((b) => ({ name: b.name, count: b.count, kind: "institution", sampleTitle: b.sampleTitle }));

  const topTaxa = Array.from(taxaCounts.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, 6)
    .map(([taxon, count]) => ({ taxon, count }));

  return {
    analyzedCount: docs.length,
    requestedStarCount,
    topTopics,
    suggestedKeywords,
    suggestedLabs,
    topTaxa,
    currentCustomKeywords: curKeywords,
    currentCustomTaxa: curTaxa,
  };
}
