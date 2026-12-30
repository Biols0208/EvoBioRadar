// Pure scholarly metadata & Europe PMC OA full-text XML parsers.
// Zero DB, zero network: safe to reuse in standalone tests.

const DOI_RE = /\b(10\.\d{4,9}\/[^\s"'<>#?,;)\]]+)/i;

/** Normalize a DOI string and strip bioRxiv/medRxiv version suffixes (e.g. v2). */
export function normalizeScholarlyDoi(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  let text = raw.trim();
  try {
    text = decodeURIComponent(text);
  } catch {
    // Keep original if percent-encoding is malformed.
  }
  text = text
    .replace(/^https?:\/\/(?:dx\.)?doi\.org\//i, "")
    .replace(/^doi:\s*/i, "")
    .replace(/[.,;:)\]}]+$/, "");
  const m = DOI_RE.exec(text);
  if (!m) return null;
  let doi = m[1]!.toLowerCase();
  if (doi.startsWith("10.1101/")) doi = doi.replace(/v\d+$/, "");
  return doi;
}

function datePartsToIso(node: unknown): string | null {
  if (!node || typeof node !== "object") return null;
  const parts = (node as { "date-parts"?: unknown })["date-parts"];
  if (!Array.isArray(parts) || !Array.isArray(parts[0])) return null;
  const arr = parts[0] as unknown[];
  const year = Number(arr[0]);
  if (!Number.isInteger(year) || year < 1900 || year > 2100) return null;
  const month = Number(arr[1] ?? 1);
  const day = Number(arr[2] ?? 1);
  const m = Number.isInteger(month) && month >= 1 && month <= 12 ? String(month).padStart(2, "0") : "01";
  const d = Number.isInteger(day) && day >= 1 && day <= 31 ? String(day).padStart(2, "0") : "01";
  return `${year}-${m}-${d}`;
}

export interface ParsedCrossrefWork {
  preprintDoi: string | null;
  publishedDoi: string | null;
  journal: string | null;
  onlineDate: string | null;
  isPreprint: boolean;
  correspondingAuthorName?: string | null;
  correspondingOrcid?: string | null;
  institutionName?: string | null;
}

function firstRelationDoi(relation: Record<string, unknown>, key: string): string | null {
  const list = relation[key];
  if (!Array.isArray(list)) return null;
  for (const item of list) {
    if (!item || typeof item !== "object") continue;
    const rec = item as { "id-type"?: unknown; id?: unknown };
    if (rec["id-type"] === "doi" || (typeof rec.id === "string" && rec.id.includes("10."))) {
      const doi = normalizeScholarlyDoi(rec.id);
      if (doi) return doi;
    }
  }
  return null;
}

/** Parse Crossref /works/<doi> response to extract preprint<->published DOI pairs and dates. */
export function parseCrossrefWork(payload: unknown, sourceDoi?: string | null): ParsedCrossrefWork {
  const empty: ParsedCrossrefWork = {
    preprintDoi: null,
    publishedDoi: null,
    journal: null,
    onlineDate: null,
    isPreprint: false,
    correspondingAuthorName: null,
    correspondingOrcid: null,
    institutionName: null,
  };
  if (!payload || typeof payload !== "object") return empty;
  const root = payload as { message?: Record<string, unknown> };
  const msg = root.message ?? (payload as Record<string, unknown>);
  if (!msg || typeof msg !== "object") return empty;

  const isPreprint = msg.type === "posted-content";
  const selfDoi = normalizeScholarlyDoi(msg.DOI ?? sourceDoi ?? null);
  const relation = (msg.relation && typeof msg.relation === "object" ? msg.relation : {}) as Record<string, unknown>;

  let preprintDoi = firstRelationDoi(relation, "has-preprint");
  let publishedDoi = firstRelationDoi(relation, "is-preprint-of");
  if (isPreprint && selfDoi && !preprintDoi) preprintDoi = selfDoi;
  if (!isPreprint && selfDoi && !publishedDoi) publishedDoi = selfDoi;

  const container = msg["container-title"];
  const journal = Array.isArray(container) && typeof container[0] === "string" && container[0].trim()
    ? container[0].trim()
    : null;

  const onlineDate =
    datePartsToIso(msg["published-online"]) ??
    datePartsToIso(msg["published-print"]) ??
    datePartsToIso(msg.issued) ??
    null;

  let correspondingAuthorName: string | null = null;
  let correspondingOrcid: string | null = null;
  let institutionName: string | null = null;
  const authors = Array.isArray(msg.author) ? msg.author : [];
  if (authors.length > 0) {
    const readAff = (a: Record<string, unknown>): string | null => {
      const affs = Array.isArray(a.affiliation) ? a.affiliation : [];
      for (const af of affs) {
        if (af && typeof af === "object" && typeof (af as { name?: unknown }).name === "string") {
          const name = String((af as { name: string }).name).replace(/\s+/g, " ").trim();
          if (name) return name.slice(0, 160);
        }
      }
      return null;
    };
    const lastAuthor = authors[authors.length - 1] && typeof authors[authors.length - 1] === "object"
      ? (authors[authors.length - 1] as Record<string, unknown>)
      : null;
    const affDonor = (lastAuthor && readAff(lastAuthor))
      ? lastAuthor
      : authors.find((a) => a && typeof a === "object" && Boolean(readAff(a as Record<string, unknown>))) as Record<string, unknown> | undefined;
    const nameAuthor = lastAuthor ?? affDonor;
    if (nameAuthor) {
      const given = typeof nameAuthor.given === "string" ? nameAuthor.given.trim() : "";
      const family = typeof nameAuthor.family === "string" ? nameAuthor.family.trim() : "";
      const full = [given, family].filter(Boolean).join(" ") || (typeof nameAuthor.name === "string" ? nameAuthor.name.trim() : "");
      correspondingAuthorName = full || null;
      correspondingOrcid = stripIdPrefix(nameAuthor.ORCID ?? nameAuthor.orcid, /^https?:\/\/(?:www\.)?orcid\.org\//i);
    }
    institutionName = affDonor ? readAff(affDonor) : null;
  }

  return {
    preprintDoi,
    publishedDoi,
    journal,
    onlineDate,
    isPreprint,
    correspondingAuthorName,
    correspondingOrcid,
    institutionName,
  };
}

export interface ParsedOpenAlexWork {
  openalexId: string | null;
  citedByCount: number | null;
  referencedWorksCount: number | null;
  oaTopics: string[];
  correspondingOrcid: string | null;
  institutionName: string | null;
  institutionRor: string | null;
  institutionCountry: string | null;
  authorTeamId: string | null;
}

function stripIdPrefix(raw: unknown, prefixRe: RegExp): string | null {
  if (typeof raw !== "string" || !raw.trim()) return null;
  return raw.trim().replace(prefixRe, "").replace(/\/+$/, "") || null;
}

/**
 * Parse OpenAlex /works/<doi> response to extract citation metrics, research topics,
 * and disambiguated author-team / institution identifiers (ROR > OpenAlex Inst > ORCID > OpenAlex Author).
 */
export function parseOpenAlexWork(payload: unknown): ParsedOpenAlexWork {
  const empty: ParsedOpenAlexWork = {
    openalexId: null,
    citedByCount: null,
    referencedWorksCount: null,
    oaTopics: [],
    correspondingOrcid: null,
    institutionName: null,
    institutionRor: null,
    institutionCountry: null,
    authorTeamId: null,
  };
  if (!payload || typeof payload !== "object") return empty;
  const w = payload as Record<string, unknown>;

  const openalexId = stripIdPrefix(w.id, /^https?:\/\/openalex\.org\//i);
  const citedByCount = typeof w.cited_by_count === "number" && Number.isFinite(w.cited_by_count)
    ? Math.max(0, Math.floor(w.cited_by_count))
    : null;
  const referencedWorksCount = Array.isArray(w.referenced_works)
    ? w.referenced_works.length
    : typeof w.referenced_works_count === "number" && Number.isFinite(w.referenced_works_count)
      ? Math.max(0, Math.floor(w.referenced_works_count))
      : null;

  const topicNames: string[] = [];
  const rawTopics = Array.isArray(w.topics) ? w.topics : Array.isArray(w.concepts) ? w.concepts : [];
  for (const t of rawTopics) {
    if (!t || typeof t !== "object") continue;
    const name = (t as { display_name?: unknown }).display_name;
    if (typeof name === "string" && name.trim() && !topicNames.includes(name.trim())) {
      topicNames.push(name.trim());
      if (topicNames.length >= 5) break;
    }
  }

  let correspondingOrcid: string | null = null;
  let institutionName: string | null = null;
  let institutionRor: string | null = null;
  let institutionCountry: string | null = null;
  let authorTeamId: string | null = null;

  const authorships = Array.isArray(w.authorships) ? w.authorships : [];
  if (authorships.length > 0) {
    // Prefer explicitly flagged corresponding author, then last author, then first author.
    const picked =
      authorships.find((a) => a && typeof a === "object" && (a as { is_corresponding?: unknown }).is_corresponding === true) ??
      authorships.find((a) => a && typeof a === "object" && (a as { author_position?: unknown }).author_position === "last") ??
      authorships[authorships.length - 1];

    if (picked && typeof picked === "object") {
      const p = picked as {
        author?: { id?: unknown; orcid?: unknown };
        institutions?: Array<{ id?: unknown; display_name?: unknown; ror?: unknown; country_code?: unknown }>;
      };
      correspondingOrcid = stripIdPrefix(p.author?.orcid, /^https?:\/\/orcid\.org\//i);
      const oaAuthorId = stripIdPrefix(p.author?.id, /^https?:\/\/openalex\.org\//i);
      const inst = Array.isArray(p.institutions) && p.institutions.length > 0 ? p.institutions[0] : null;
      let oaInstId: string | null = null;
      if (inst && typeof inst === "object") {
        institutionName = typeof inst.display_name === "string" && inst.display_name.trim() ? inst.display_name.trim() : null;
        institutionRor = stripIdPrefix(inst.ror, /^https?:\/\/ror\.org\//i);
        institutionCountry = typeof inst.country_code === "string" && inst.country_code.trim() ? inst.country_code.trim().toUpperCase() : null;
        oaInstId = stripIdPrefix(inst.id, /^https?:\/\/openalex\.org\//i);
      }

      if (institutionRor) authorTeamId = `ror:${institutionRor.toLowerCase()}`;
      else if (oaInstId) authorTeamId = `oa_inst:${oaInstId.toLowerCase()}`;
      else if (correspondingOrcid) authorTeamId = `orcid:${correspondingOrcid.toLowerCase()}`;
      else if (oaAuthorId) authorTeamId = `oa_author:${oaAuthorId.toLowerCase()}`;
    }
  }

  return {
    openalexId,
    citedByCount,
    referencedWorksCount,
    oaTopics: topicNames,
    correspondingOrcid,
    institutionName,
    institutionRor,
    institutionCountry,
    authorTeamId,
  };
}

export interface ParsedEuropePmcSearch {
  pmcid: string | null;
  pmid: string | null;
  isOpenAccess: boolean;
  hasFullTextXml: boolean;
  journal: string | null;
  citedByCount: number | null;
  correspondingAuthorName?: string | null;
  correspondingOrcid?: string | null;
  institutionName?: string | null;
}

/** Parse Europe PMC REST search JSON payload for the first matching paper record. */
export function parseEuropePmcSearch(payload: unknown): ParsedEuropePmcSearch {
  const empty: ParsedEuropePmcSearch = {
    pmcid: null,
    pmid: null,
    isOpenAccess: false,
    hasFullTextXml: false,
    journal: null,
    citedByCount: null,
    correspondingAuthorName: null,
    correspondingOrcid: null,
    institutionName: null,
  };
  if (!payload || typeof payload !== "object") return empty;
  const resultList = (payload as { resultList?: { result?: unknown } }).resultList;
  const results = Array.isArray(resultList?.result) ? resultList.result : [];
  if (results.length === 0 || !results[0] || typeof results[0] !== "object") return empty;

  const r = results[0] as Record<string, unknown>;
  const pmcid = typeof r.pmcid === "string" && r.pmcid.trim() ? r.pmcid.trim().toUpperCase() : null;
  const pmid = typeof r.pmid === "string" && r.pmid.trim() ? r.pmid.trim() : null;
  const isOpenAccess = r.isOpenAccess === "Y";
  const inEPMC = r.inEPMC === "Y";
  const hasFullTextXml = Boolean(pmcid && isOpenAccess && inEPMC);
  const journal = typeof r.journalTitle === "string" && r.journalTitle.trim() ? r.journalTitle.trim() : null;
  const citedByCount = typeof r.citedByCount === "number" && Number.isFinite(r.citedByCount)
    ? Math.max(0, Math.floor(r.citedByCount))
    : null;

  let correspondingAuthorName: string | null = null;
  let correspondingOrcid: string | null = null;
  let institutionName: string | null = null;
  const authorList = (r.authorList as { author?: unknown } | undefined)?.author;
  const authors = Array.isArray(authorList) ? authorList : [];
  const readEpmcAff = (a: Record<string, unknown>): string | null => {
    const details = (a.authorAffiliationDetailsList as { authorAffiliation?: unknown } | undefined)?.authorAffiliation;
    if (Array.isArray(details) && details[0] && typeof details[0] === "object") {
      const aff = (details[0] as { affiliation?: unknown }).affiliation;
      if (typeof aff === "string" && aff.trim()) {
        return aff.replace(/\s+/g, " ").trim().slice(0, 160);
      }
    }
    if (typeof a.affiliation === "string" && a.affiliation.trim()) {
      return a.affiliation.replace(/\s+/g, " ").trim().slice(0, 160);
    }
    return null;
  };
  if (authors.length > 0) {
    const lastAuthor = authors[authors.length - 1] && typeof authors[authors.length - 1] === "object"
      ? (authors[authors.length - 1] as Record<string, unknown>)
      : null;
    const affDonor = (lastAuthor && readEpmcAff(lastAuthor))
      ? lastAuthor
      : (authors.find((a) => a && typeof a === "object" && Boolean(readEpmcAff(a as Record<string, unknown>))) as Record<string, unknown> | undefined);
    const nameAuthor = lastAuthor ?? affDonor;
    if (nameAuthor) {
      const fullName = typeof nameAuthor.fullName === "string" && nameAuthor.fullName.trim()
        ? nameAuthor.fullName.trim()
        : [typeof nameAuthor.firstName === "string" ? nameAuthor.firstName.trim() : "", typeof nameAuthor.lastName === "string" ? nameAuthor.lastName.trim() : ""]
            .filter(Boolean)
            .join(" ");
      correspondingAuthorName = fullName || null;
      const authorId = nameAuthor.authorId as { type?: unknown; value?: unknown } | undefined;
      if (authorId && typeof authorId.value === "string" && String(authorId.type ?? "").toUpperCase() === "ORCID") {
        correspondingOrcid = stripIdPrefix(authorId.value, /^https?:\/\/(?:www\.)?orcid\.org\//i);
      }
    }
    institutionName = affDonor ? readEpmcAff(affDonor) : null;
  }
  if (!institutionName && typeof r.affiliation === "string" && r.affiliation.trim()) {
    institutionName = r.affiliation.replace(/\s+/g, " ").trim().slice(0, 160);
  }

  return {
    pmcid,
    pmid,
    isOpenAccess,
    hasFullTextXml,
    journal,
    citedByCount,
    correspondingAuthorName,
    correspondingOrcid,
    institutionName,
  };
}

function decodeXmlEntities(text: string): string {
  return text
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&")
    .replace(/&#(\d+);/g, (_m, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_m, hex) => String.fromCodePoint(parseInt(hex, 16)));
}

function stripTagsAndClean(xmlFragment: string): string {
  const withoutTags = xmlFragment
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<xref\b[^>]*>[\s\S]*?<\/xref>/gi, " ")
    .replace(/<table-wrap\b[^>]*>[\s\S]*?<\/table-wrap>/gi, " ")
    .replace(/<[^>]+>/g, " ");
  return decodeXmlEntities(withoutTags).replace(/\s+/g, " ").trim();
}

const METHODS_TITLE_RE = /\b(?:methods?|materials?\s+and\s+methods?|experimental|statistical|computational|data\s+analysis|methodology)\b/i;
const RESULTS_TITLE_RE = /\b(?:results?|findings)\b/i;

/**
 * Extract Methods and Results section text from Europe PMC JATS fullTextXML.
 * Uses bounded balanced `<sec>` scanning to avoid catastrophic regex backtracking.
 */
export function extractEuropePmcFulltextSections(
  xml: string,
  maxChars = 7500,
): { excerpt: string | null; sectionsFound: string[] } {
  if (!xml || xml.length < 40) return { excerpt: null, sectionsFound: [] };

  const collected: string[] = [];
  const sectionsFound: string[] = [];
  const seenKind = new Set<string>();
  const lower = xml.toLowerCase();

  let cursor = 0;
  while (cursor < xml.length) {
    const start = lower.indexOf("<sec", cursor);
    if (start < 0) break;
    const afterTag = lower[start + 4];
    if (afterTag !== ">" && afterTag !== " " && afterTag !== "\t" && afterTag !== "\n" && afterTag !== "\r") {
      cursor = start + 4;
      continue;
    }
    const openEnd = xml.indexOf(">", start);
    if (openEnd < 0) break;

    // Match top-level balanced <sec> ... </sec>.
    let depth = 1;
    let pos = openEnd + 1;
    let closePos = -1;
    while (pos < xml.length && depth > 0) {
      const nextOpen = lower.indexOf("<sec", pos);
      const nextClose = lower.indexOf("</sec>", pos);
      if (nextClose < 0) break;
      if (nextOpen >= 0 && nextOpen < nextClose) {
        const ch = lower[nextOpen + 4];
        if (ch === ">" || ch === " " || ch === "\t" || ch === "\n" || ch === "\r") depth++;
        pos = nextOpen + 4;
      } else {
        depth--;
        if (depth === 0) closePos = nextClose;
        pos = nextClose + 6;
      }
    }
    if (closePos < 0) {
      cursor = openEnd + 1;
      continue;
    }

    const inner = xml.slice(openEnd + 1, closePos);
    const titleMatch = /<title\b[^>]*>([\s\S]*?)<\/title>/i.exec(inner.slice(0, 400));
    const heading = titleMatch ? stripTagsAndClean(titleMatch[1]!) : "";
    const kind = METHODS_TITLE_RE.test(heading)
      ? "Methods"
      : RESULTS_TITLE_RE.test(heading)
        ? "Results"
        : null;

    if (kind) {
      const bodyText = stripTagsAndClean(titleMatch ? inner.slice(titleMatch.index + titleMatch[0].length) : inner);
      if (bodyText.length >= 80) {
        if (!seenKind.has(kind)) {
          seenKind.add(kind);
          sectionsFound.push(kind);
        }
        collected.push(`[${heading || kind}]\n${bodyText}`);
      }
    }
    cursor = closePos + 6;
  }

  if (collected.length === 0) return { excerpt: null, sectionsFound: [] };
  const combined = collected.join("\n\n");
  const excerpt = combined.length > maxChars ? `${combined.slice(0, maxChars).trimEnd()}...` : combined;
  return { excerpt, sectionsFound };
}
