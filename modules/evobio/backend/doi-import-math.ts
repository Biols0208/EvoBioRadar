// Pure, zero-DB helpers for custom DOI & Zotero batch paper import (CSL-JSON / BibTeX / RIS / CSV / DOI list).

export interface ParsedBatchPaperInput {
  doi: string | null;
  title: string | null;
  authors: string | null;
  journal: string | null;
  publishedDate: string | null;
  url: string | null;
  abstractText: string | null;
  tags: string[];
}

export type BatchImportFormat = "csl_json" | "bibtex" | "ris" | "csv" | "doi_list";

/** Extract and normalize a DOI string from bare DOI, doi: prefix, https://doi.org/... URL, bioRxiv/medRxiv URL, or citation text. */
export function extractCleanDoi(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const text = raw.trim();
  if (!text) return null;
  const m = /(?:https?:\/\/(?:dx\.)?doi\.org\/|doi:\s*|https?:\/\/(?:www\.)?(?:bio|med)rxiv\.org\/content\/)?(10\.\d{4,9}\/[^\s"'<>?#]+)/i.exec(text);
  if (!m) return null;
  let cleaned = m[1]!
    .replace(/[.,;:)\]}>]+$/g, "")
    .replace(/\/+$/g, "")
    .replace(/\.(?:full\.pdf|full|abstract|pdf|long|short|figures-only|supplementary-material)$/i, "")
    .toLowerCase();
  // Strip bioRxiv / medRxiv version suffix (e.g. 10.64898/2026.12.23.776442v1 -> 10.64898/2026.12.23.776442)
  if (/^10\.(?:1101|64898)\//.test(cleaned)) {
    cleaned = cleaned.replace(/v\d+$/i, "");
  }
  return /^10\.\d{4,9}\/\S{2,}$/.test(cleaned) ? cleaned : null;
}

/** Parse scholarly <meta name="citation_*" ...> tags from a publisher/preprint HTML page as a final metadata fallback. */
export function extractHtmlCitationMeta(html: string | null | undefined): {
  title: string | null;
  authors: string | null;
  journal: string | null;
  publishedDate: string | null;
  abstractText: string | null;
} {
  if (!html) return { title: null, authors: null, journal: null, publishedDate: null, abstractText: null };
  const map = new Map<string, string[]>();
  const metaRe = /<meta\s+([^>]*?)>/gi;
  for (const m of html.matchAll(metaRe)) {
    const attrs = m[1]!;
    const nameMatch = /(?:name|property)\s*=\s*["']([^"']+)["']/i.exec(attrs);
    const contentMatch = /content\s*=\s*["']([\s\S]*?)["']/i.exec(attrs);
    if (!nameMatch || !contentMatch) continue;
    const key = nameMatch[1]!.trim().toLowerCase();
    const val = stripJatsXml(contentMatch[1]!);
    if (!val) continue;
    const arr = map.get(key) ?? [];
    arr.push(val);
    map.set(key, arr);
  }
  const first = (...keys: string[]) => {
    for (const k of keys) {
      const vals = map.get(k);
      if (vals && vals[0]) return vals[0];
    }
    return null;
  };
  const authorList = map.get("citation_author") ?? map.get("dc.contributor") ?? [];
  const rawDate = first("citation_online_date", "citation_publication_date", "citation_date", "dc.date");
  return {
    title: first("citation_title", "dc.title", "og:title"),
    authors: authorList.length > 0 ? authorList.slice(0, 12).join(", ") : null,
    journal: first("citation_journal_title", "citation_dissertation_institution", "og:site_name"),
    publishedDate: normalizeDateLoose(rawDate),
    abstractText: first("citation_abstract", "dc.description", "og:description", "description"),
  };
}

/** Strip Crossref JATS / HTML inline XML tags and collapse whitespace. */
export function stripJatsXml(raw: string | null | undefined): string {
  if (!raw) return "";
  return raw
    .replace(/<[^>]+>/g, " ")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, "\"")
    .replace(/&#39;/g, "'")
    .replace(/\s+/g, " ")
    .trim();
}

/** Parse a YYYY-MM-DD / YYYY-MM-01 / YYYY-01-01 date string from a Crossref/CSL work JSON object. */
export function parseCrossrefDate(work: Record<string, unknown>): string | null {
  const keys = ["published-online", "published-print", "published", "issued", "created"];
  for (const key of keys) {
    const node = work[key];
    if (!node || typeof node !== "object") continue;
    const dp = (node as { "date-parts"?: unknown })["date-parts"];
    if (!Array.isArray(dp) || !Array.isArray(dp[0])) continue;
    const parts = dp[0] as unknown[];
    const y = Number(parts[0]);
    if (!Number.isInteger(y) || y < 1800 || y > 2100) continue;
    const mRaw = Number(parts[1] ?? 1);
    const dRaw = Number(parts[2] ?? 1);
    const m = Number.isInteger(mRaw) && mRaw >= 1 && mRaw <= 12 ? mRaw : 1;
    const d = Number.isInteger(dRaw) && dRaw >= 1 && dRaw <= 31 ? dRaw : 1;
    return `${String(y).padStart(4, "0")}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
  }
  return null;
}

function normalizeDateLoose(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const s = raw.trim();
  const full = /^(\d{4})[/-](\d{1,2})[/-](\d{1,2})/.exec(s);
  if (full) {
    const y = Number(full[1]);
    const m = Math.min(12, Math.max(1, Number(full[2])));
    const d = Math.min(31, Math.max(1, Number(full[3])));
    if (y >= 1800 && y <= 2100) return `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
  }
  const ym = /^(\d{4})[/-](\d{1,2})\b/.exec(s);
  if (ym) {
    const y = Number(ym[1]);
    const m = Math.min(12, Math.max(1, Number(ym[2])));
    if (y >= 1800 && y <= 2100) return `${y}-${String(m).padStart(2, "0")}-01`;
  }
  const yr = /\b(19\d{2}|20\d{2}|2100)\b/.exec(s);
  return yr ? `${yr[1]}-01-01` : null;
}

function splitTags(raw: string | null | undefined): string[] {
  if (!raw) return [];
  return raw
    .split(/[;,，；]/)
    .map((s) => s.trim().replace(/^#+/, "").slice(0, 32))
    .filter(Boolean)
    .slice(0, 10);
}

function cleanBibtexValue(val: string): string {
  return val
    .replace(/^\{+/, "")
    .replace(/\}+$/, "")
    .replace(/^"+/, "")
    .replace(/"+$/, "")
    .replace(/\{([^{}]+)\}/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
}

function parseBibtex(text: string): ParsedBatchPaperInput[] {
  const entries: ParsedBatchPaperInput[] = [];
  const startRe = /@[a-zA-Z]+\s*\{/g;
  let m: RegExpExecArray | null;
  while ((m = startRe.exec(text)) !== null) {
    let depth = 1;
    let i = m.index + m[0].length;
    while (i < text.length && depth > 0) {
      if (text[i] === "{") depth++;
      else if (text[i] === "}") depth--;
      i++;
    }
    const body = text.slice(m.index + m[0].length, Math.max(m.index + m[0].length, i - 1));
    const commaIdx = body.indexOf(",");
    const fieldsStr = commaIdx >= 0 ? body.slice(commaIdx + 1) : body;
    const fields: Record<string, string> = {};
    let pos = 0;
    while (pos < fieldsStr.length) {
      while (pos < fieldsStr.length && /[\s,]/.test(fieldsStr[pos]!)) pos++;
      const eqMatch = /^([a-zA-Z_-]+)\s*=\s*/.exec(fieldsStr.slice(pos));
      if (!eqMatch) {
        pos++;
        continue;
      }
      const key = eqMatch[1]!.toLowerCase();
      pos += eqMatch[0].length;
      let val = "";
      if (fieldsStr[pos] === "{") {
        let d = 1;
        pos++;
        const start = pos;
        while (pos < fieldsStr.length && d > 0) {
          if (fieldsStr[pos] === "{") d++;
          else if (fieldsStr[pos] === "}") d--;
          pos++;
        }
        val = fieldsStr.slice(start, Math.max(start, pos - 1));
      } else if (fieldsStr[pos] === "\"") {
        pos++;
        const start = pos;
        while (pos < fieldsStr.length) {
          if (fieldsStr[pos] === "\"" && fieldsStr[pos - 1] !== "\\") break;
          pos++;
        }
        val = fieldsStr.slice(start, pos);
        pos++;
      } else {
        const start = pos;
        while (pos < fieldsStr.length && fieldsStr[pos] !== "," && fieldsStr[pos] !== "\n") pos++;
        val = fieldsStr.slice(start, pos);
      }
      fields[key] = cleanBibtexValue(val);
    }
    const doi = extractCleanDoi(fields.doi ?? fields.url ?? "");
    const title = fields.title || null;
    if (!doi && !title) continue;
    const yearMonth = [fields.year, fields.month].filter(Boolean).join("-");
    entries.push({
      doi,
      title,
      authors: fields.author ? fields.author.replace(/\s+and\s+/gi, ", ") : null,
      journal: fields.journal || fields.booktitle || fields.publisher || null,
      publishedDate: normalizeDateLoose(fields.date || fields.year || yearMonth),
      url: fields.url && /^https?:\/\//i.test(fields.url) ? fields.url : null,
      abstractText: fields.abstract || null,
      tags: splitTags(fields.keywords),
    });
  }
  return entries;
}

function parseRis(text: string): ParsedBatchPaperInput[] {
  const entries: ParsedBatchPaperInput[] = [];
  const blocks = text.split(/\r?\nER\s*-\s*/);
  for (const block of blocks) {
    if (!/TY\s*-/.test(block)) continue;
    let doi: string | null = null;
    let title: string | null = null;
    const authors: string[] = [];
    let journal: string | null = null;
    let dateRaw: string | null = null;
    let url: string | null = null;
    let abstractText: string | null = null;
    const tags: string[] = [];
    for (const line of block.split(/\r?\n/)) {
      const m = /^([A-Z0-9]{2})\s+-\s+(.*)$/.exec(line.trim());
      if (!m) continue;
      const tag = m[1]!;
      const val = m[2]!.trim();
      if (!val) continue;
      if (tag === "DO" && !doi) doi = extractCleanDoi(val);
      else if ((tag === "TI" || tag === "T1") && !title) title = val;
      else if (tag === "AU" || tag === "A1") authors.push(val);
      else if ((tag === "JO" || tag === "JF" || tag === "T2" || tag === "J2") && !journal) journal = val;
      else if ((tag === "PY" || tag === "DA" || tag === "Y1") && !dateRaw) dateRaw = val;
      else if (tag === "UR" && /^https?:\/\//i.test(val) && !url) url = val;
      else if ((tag === "AB" || tag === "N2") && !abstractText) abstractText = val;
      else if (tag === "KW") tags.push(...splitTags(val));
    }
    if (!doi && url) doi = extractCleanDoi(url);
    if (!doi && !title) continue;
    entries.push({
      doi,
      title,
      authors: authors.length > 0 ? authors.slice(0, 12).join(", ") : null,
      journal,
      publishedDate: normalizeDateLoose(dateRaw),
      url,
      abstractText,
      tags: tags.slice(0, 10),
    });
  }
  return entries;
}

function parseCsvRows(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (inQuotes) {
      if (ch === "\"") {
        if (text[i + 1] === "\"") {
          field += "\"";
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
    } else if (ch === "\"") {
      inQuotes = true;
    } else if (ch === ",") {
      row.push(field);
      field = "";
    } else if (ch === "\n") {
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else if (ch !== "\r") {
      field += ch;
    }
  }
  if (field.length > 0 || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows;
}

function parseZoteroCsv(text: string): ParsedBatchPaperInput[] {
  const rows = parseCsvRows(text.replace(/^\uFEFF/, ""));
  if (rows.length < 2) return [];
  const header = rows[0]!.map((h) => h.trim().toLowerCase());
  const idx = (...names: string[]) => header.findIndex((h) => names.includes(h));
  const iDoi = idx("doi");
  const iTitle = idx("title");
  const iAuthor = idx("author", "authors");
  const iJournal = idx("publication title", "journal", "venue");
  const iYear = idx("publication year", "year");
  const iDate = idx("date");
  const iUrl = idx("url");
  const iAbs = idx("abstract note", "abstract");
  const iTags = idx("manual tags", "tags", "keywords");
  if (iDoi < 0 && iTitle < 0) return [];

  const entries: ParsedBatchPaperInput[] = [];
  for (let r = 1; r < rows.length; r++) {
    const cols = rows[r]!;
    const rawUrl = iUrl >= 0 ? (cols[iUrl] ?? "").trim() : "";
    const doi = extractCleanDoi((iDoi >= 0 ? cols[iDoi] : "") || rawUrl);
    const title = iTitle >= 0 ? (cols[iTitle] ?? "").trim() || null : null;
    if (!doi && !title) continue;
    const rawTags = iTags >= 0 ? cols[iTags] : "";
    entries.push({
      doi,
      title,
      authors: iAuthor >= 0 ? (cols[iAuthor] ?? "").trim().replace(/;\s*/g, ", ") || null : null,
      journal: iJournal >= 0 ? (cols[iJournal] ?? "").trim() || null : null,
      publishedDate: normalizeDateLoose((iDate >= 0 ? cols[iDate] : "") || (iYear >= 0 ? cols[iYear] : "")),
      url: rawUrl && /^https?:\/\//i.test(rawUrl) ? rawUrl : null,
      abstractText: iAbs >= 0 ? (cols[iAbs] ?? "").trim() || null : null,
      tags: splitTags(rawTags),
    });
  }
  return entries;
}

function parseCslJson(text: string): ParsedBatchPaperInput[] {
  const parsed = JSON.parse(text) as unknown;
  const arr = Array.isArray(parsed)
    ? parsed
    : (parsed && typeof parsed === "object" && Array.isArray((parsed as { items?: unknown }).items))
      ? (parsed as { items: unknown[] }).items
      : [];
  const entries: ParsedBatchPaperInput[] = [];
  for (const raw of arr) {
    if (!raw || typeof raw !== "object") continue;
    const w = raw as Record<string, unknown>;
    const rawUrl = typeof w.URL === "string" ? w.URL : (typeof w.url === "string" ? w.url : "");
    const doi = extractCleanDoi((typeof w.DOI === "string" ? w.DOI : typeof w.doi === "string" ? w.doi : "") || rawUrl);
    const title = typeof w.title === "string" ? stripJatsXml(w.title) || null : null;
    if (!doi && !title) continue;
    const auths = Array.isArray(w.author)
      ? (w.author as Array<Record<string, unknown>>)
          .slice(0, 12)
          .map((a) => [a.given, a.family].filter((s) => typeof s === "string" && s.trim()).join(" ") || (typeof a.literal === "string" ? a.literal : ""))
          .filter(Boolean)
          .join(", ")
      : null;
    const journal = typeof w["container-title"] === "string"
      ? w["container-title"].trim()
      : (Array.isArray(w["container-title"]) && typeof w["container-title"][0] === "string" ? w["container-title"][0].trim() : null);
    entries.push({
      doi,
      title,
      authors: auths || null,
      journal: journal || null,
      publishedDate: parseCrossrefDate(w),
      url: rawUrl && /^https?:\/\//i.test(rawUrl) ? rawUrl : null,
      abstractText: typeof w.abstract === "string" ? stripJatsXml(w.abstract) || null : null,
      tags: Array.isArray(w.keyword) ? w.keyword.filter((x): x is string => typeof x === "string").slice(0, 10) : splitTags(typeof w.keyword === "string" ? w.keyword : null),
    });
  }
  return entries;
}

function parseDoiList(text: string): ParsedBatchPaperInput[] {
  const entries: ParsedBatchPaperInput[] = [];
  for (const line of text.split(/[\r\n]+/)) {
    const doi = extractCleanDoi(line);
    if (!doi) continue;
    entries.push({
      doi,
      title: null,
      authors: null,
      journal: null,
      publishedDate: null,
      url: null,
      abstractText: null,
      tags: [],
    });
  }
  return entries;
}

/** Auto-detect and parse Zotero exports (CSL-JSON / BibTeX / RIS / CSV) or multi-line DOI lists. */
export function parseZoteroOrBatchText(
  raw: string,
  filename?: string,
  maxItems = 100,
): { format: BatchImportFormat; items: ParsedBatchPaperInput[] } {
  const text = raw.replace(/^\uFEFF/, "").trim();
  if (!text) return { format: "doi_list", items: [] };
  const ext = (filename ?? "").toLowerCase().split(".").pop() ?? "";

  let format: BatchImportFormat = "doi_list";
  let parsed: ParsedBatchPaperInput[] = [];
  if (ext === "json" || text.startsWith("[") || text.startsWith("{")) {
    try {
      parsed = parseCslJson(text);
      if (parsed.length > 0) format = "csl_json";
    } catch {
      parsed = [];
    }
  }
  if (parsed.length === 0 && (ext === "bib" || /@[a-zA-Z]+\s*\{[^,]+,/.test(text))) {
    parsed = parseBibtex(text);
    if (parsed.length > 0) format = "bibtex";
  }
  if (parsed.length === 0 && (ext === "ris" || /^TY\s+-\s+/m.test(text))) {
    parsed = parseRis(text);
    if (parsed.length > 0) format = "ris";
  }
  if (parsed.length === 0 && (ext === "csv" || (text.includes(",") && /^[^\n]*(?:title|doi)[^\n]*\n/i.test(text)))) {
    parsed = parseZoteroCsv(text);
    if (parsed.length > 0) format = "csv";
  }
  if (parsed.length === 0) {
    parsed = parseDoiList(text);
    format = "doi_list";
  }

  const seen = new Set<string>();
  const deduped: ParsedBatchPaperInput[] = [];
  for (const it of parsed) {
    const key = it.doi ? `doi:${it.doi}` : `title:${(it.title ?? "").toLowerCase().replace(/[^a-z0-9\u4e00-\u9fff]+/g, " ").trim()}`;
    if (!key || key === "title:" || seen.has(key)) continue;
    seen.add(key);
    deduped.push(it);
    if (deduped.length >= maxItems) break;
  }
  return { format, items: deduped };
}
