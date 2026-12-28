// Scholarly metadata helpers: DOI normalization/extraction, journal venue extraction,
// and deterministic preprint detection. Pure module: zero DB, zero network.

const DOI_RE = /\b(10\.\d{4,9}\/[^\s"'<>#?,;)\]]+)/i;
const NATURE_ARTICLE_RE = /^\/articles\/([a-z0-9-]+)(?:\/|$)/i;

const PREPRINT_HOSTS = [
  "biorxiv.org",
  "medrxiv.org",
  "arxiv.org",
  "ecoevorxiv.org",
  "preprints.org",
  "researchsquare.com",
] as const;

const PREPRINT_DOI_PREFIXES = [
  "10.1101/",
  "10.48550/arxiv.",
  "10.32942/",
  "10.21203/rs.",
] as const;

/**
 * Normalize a DOI string: strip prefixes/URL wrappers, decode percent-encoding,
 * trim trailing punctuation, lowercase, and drop bioRxiv/medRxiv version suffixes (v1/v2...)
 * so revisions of the same preprint share one identity key.
 */
export function normalizeDoi(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  let text = raw.trim();
  if (!text) return null;
  try {
    text = decodeURIComponent(text);
  } catch {
    // Keep raw text if percent-encoding is malformed.
  }
  text = text
    .replace(/^https?:\/\/(?:dx\.)?doi\.org\//i, "")
    .replace(/^doi:\s*/i, "")
    .replace(/^urn:doi:/i, "")
    .replace(/[.,;:)\]]+$/, "")
    .trim();
  const match = DOI_RE.exec(text);
  if (!match) return null;
  let doi = match[1]!.toLowerCase().replace(/[.,;:)\]]+$/, "");
  // bioRxiv/medRxiv append v1, v2... on versioned URLs/DOIs.
  if (doi.startsWith("10.1101/")) {
    doi = doi.replace(/v\d+$/i, "");
  }
  return /^10\.\d{4,9}\/\S+$/.test(doi) ? doi : null;
}

/** Extract and normalize a DOI from common academic publisher URLs. */
export function extractDoiFromUrl(url: string | null | undefined): string | null {
  if (!url || typeof url !== "string") return null;
  let parsed: URL;
  try {
    parsed = new URL(url.trim());
  } catch {
    return null;
  }
  const host = parsed.hostname.toLowerCase().replace(/^www\./, "");
  const pathname = parsed.pathname;

  if (host === "doi.org" || host === "dx.doi.org") {
    return normalizeDoi(pathname.slice(1));
  }
  if (host === "biorxiv.org" || host === "medrxiv.org") {
    const m = /^\/content\/(10\.\d{4,9}\/[^/?#]+?)(?:\.(?:full|abstract|pdf))?(?:\/|$)/i.exec(pathname);
    return m ? normalizeDoi(m[1]) : null;
  }
  if (host === "journals.plos.org") {
    return normalizeDoi(parsed.searchParams.get("id"));
  }
  if (host === "nature.com") {
    const m = NATURE_ARTICLE_RE.exec(pathname);
    return m ? normalizeDoi(`10.1038/${m[1]}`) : null;
  }
  if (host.includes("onlinelibrary.wiley.com") || host.includes("link.springer.com") || pathname.includes("/doi/")) {
    const m = /\/(?:doi(?:\/(?:abs|full|pdf|epdf|pdfdirect))?|article|chapter)\/(10\.\d{4,9}\/[^?#]+)/i.exec(pathname);
    if (m) return normalizeDoi(m[1]);
  }
  const generic = /\/(10\.\d{4,9}\/[^?#]+)/i.exec(pathname);
  return generic ? normalizeDoi(generic[1]) : null;
}

function asRecord(raw: unknown): Record<string, unknown> | null {
  return raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : null;
}

/** Extract a normalized DOI from raw collector metadata. */
export function extractDoiFromRaw(raw: unknown): string | null {
  const obj = asRecord(raw);
  if (!obj) return null;
  for (const key of ["doi", "DOI", "dcIdentifier", "prismDoi", "guid"]) {
    const val = obj[key];
    if (typeof val === "string") {
      const doi = normalizeDoi(val);
      if (doi) return doi;
    }
  }
  return null;
}

/** Extract a human-readable journal/venue name from raw collector metadata. */
export function extractVenueFromRaw(raw: unknown): string | null {
  const obj = asRecord(raw);
  if (!obj) return null;
  for (const key of ["journal", "journalTitle", "venue"]) {
    const val = obj[key];
    if (typeof val === "string" && val.trim()) return val.trim();
  }
  const journalInfo = asRecord(obj.journalInfo);
  const nestedJournal = journalInfo ? asRecord(journalInfo.journal) : null;
  if (nestedJournal && typeof nestedJournal.title === "string" && nestedJournal.title.trim()) {
    return nestedJournal.title.trim();
  }
  return null;
}

/** Deterministically identify preprint items without relying on an LLM guess. */
export function isPreprintMaterial(input: {
  url?: string | null;
  doi?: string | null;
  sourceTags?: readonly string[] | null;
  raw?: unknown;
}): boolean {
  if (input.sourceTags?.some((t) => t === "预印本")) return true;

  const doi = normalizeDoi(input.doi) ?? extractDoiFromRaw(input.raw) ?? extractDoiFromUrl(input.url);
  if (doi && PREPRINT_DOI_PREFIXES.some((prefix) => doi.startsWith(prefix))) return true;

  if (input.url) {
    try {
      const u = new URL(input.url.trim());
      const host = u.hostname.toLowerCase().replace(/^www\./, "");
      if (PREPRINT_HOSTS.some((h) => host === h || host.endsWith(`.${h}`))) return true;
      if (host === "osf.io" && u.pathname.toLowerCase().startsWith("/preprints")) return true;
    } catch {
      // Ignore invalid URL.
    }
  }

  const obj = asRecord(input.raw);
  if (obj) {
    const pubType = obj.pubType;
    const rawSource = obj.source;
    if (typeof pubType === "string" && /\b(?:ppr|preprint)\b/i.test(pubType)) return true;
    if (Array.isArray(pubType) && pubType.some((v) => typeof v === "string" && /\b(?:ppr|preprint)\b/i.test(v))) return true;
    if (typeof rawSource === "string" && (rawSource.toUpperCase() === "PPR" || /preprint/i.test(rawSource))) return true;
  }

  return false;
}
