// Custom paper import by DOI & Zotero batch import into EvoBioRadar local library + bookmarks (0 Token).
// Cascade: local DB -> Europe PMC -> Crossref -> OpenAlex -> Zotero fallbackMeta (free APIs via guardedFetch).
import { createHash } from "node:crypto";
import { REPO_ROOT } from "@aihot/backend/config";
import { upsertMaterial } from "@aihot/backend/content/materials";
import { sql } from "@aihot/backend/db";
import { guardedFetch } from "@aihot/backend/lib/http-fetch";
import { isPreprintMaterial } from "@aihot/backend/lib/scholarly";
import { publishArticle } from "@aihot/backend/publication/publish";
import { ensureJournalTrackedForPaper } from "./auto-journal.ts";
import { upsertBookmark } from "./bookmarks.ts";
import { normalizeBookmarkTags } from "./bookmarks-math.ts";
import { applyWeightOverrides, labelToGoldDecision } from "./calibration-math.ts";
import { loadActiveCalibrationOverrides } from "./calibration.ts";
import {
  extractCleanDoi,
  extractHtmlCitationMeta,
  parseCrossrefDate,
  parseZoteroOrBatchText,
  stripJatsXml,
  type BatchImportFormat,
  type ParsedBatchPaperInput,
} from "./doi-import-math.ts";
import { loadPersonalProfile, scorePersonalRelevance, titleFingerprint } from "./extractors.ts";
import { reconstructOpenAlexAbstract } from "./labs-math.ts";

export const DOI_IMPORT_SOURCE_ID = "evobio-doi-import";

export interface ImportPaperByDoiInput {
  doi: string;
  tags?: string[];
  note?: string | null;
  markMustRead?: boolean;
  skipAutoEnrich?: boolean;
  fallbackMeta?: Partial<ParsedBatchPaperInput>;
}

export interface ImportPaperByDoiResult {
  ok: boolean;
  articleId?: string;
  created?: boolean;
  doi?: string | null;
  title?: string;
  journal?: string | null;
  authors?: string | null;
  publishedDate?: string | null;
  provider?: string;
  detailPath?: string;
  autoTrackedJournal?: { name: string; issn: string } | null;
  error?: string;
}

export interface BatchImportResult {
  ok: true;
  format: BatchImportFormat;
  total: number;
  created: number;
  reused: number;
  failed: number;
  items: Array<{
    title: string;
    doi: string | null;
    articleId: string | null;
    status: "created" | "reused" | "failed";
    error?: string;
  }>;
}

interface ResolvedMeta {
  title: string | null;
  authors: string | null;
  journal: string | null;
  issn: string | null;
  publishedDate: string | null;
  abstractText: string | null;
  pmid: string | null;
  citedByCount: number;
  url: string;
  topics: string[];
  isPreprint: boolean;
  providers: string[];
}

function scholarlyHeaders(): Record<string, string> {
  const mailto = process.env.SCHOLARLY_MAILTO?.trim();
  return {
    accept: "application/json",
    "user-agent": mailto ? `EvoBioRadar/1.0 (mailto:${mailto})` : "EvoBioRadar/1.0 (+local-research-radar)",
  };
}

function parsePubDate(dateStr: string | null): Date | null {
  if (!dateStr || !/^\d{4}-\d{2}-\d{2}/.test(dateStr)) return null;
  const d = new Date(`${dateStr.slice(0, 10)}T00:00:00Z`);
  return Number.isFinite(d.getTime()) ? d : null;
}

async function ensureDoiImportSource(): Promise<void> {
  await sql`
    INSERT INTO sources (
      id, name, kind, config, tags, tier, participation_mode,
      interval_minutes, site_fulltext, syndicate_fulltext, enabled, next_fetch_at, updated_at
    )
    VALUES (
      ${DOI_IMPORT_SOURCE_ID}, 'DOI / Zotero 手动收藏入库', 'external', '{}'::jsonb,
      ${["DOI导入", "收藏"]}, 'T1', 'editorial', 1440, false, false, false, now(), now()
    )
    ON CONFLICT (id) DO UPDATE SET
      participation_mode = 'editorial',
      tier = 'T1',
      updated_at = now()`;
}

async function fetchFromBiorxivApi(
  doi: string,
  headers: Record<string, string>,
  preferMedrxiv = false,
): Promise<Partial<ResolvedMeta> | null> {
  const servers: Array<"biorxiv" | "medrxiv"> = preferMedrxiv ? ["medrxiv", "biorxiv"] : ["biorxiv", "medrxiv"];
  for (const server of servers) {
    try {
      const res = await guardedFetch(
        `https://api.biorxiv.org/details/${server}/${encodeURIComponent(doi)}`,
        { headers, route: "direct-first", timeoutMs: 10_000, maxBytes: 1024 * 1024, truncate: true },
      );
      if (res.status < 200 || res.status >= 300) continue;
      const json = JSON.parse(res.text()) as { collection?: Array<Record<string, unknown>> };
      const list = Array.isArray(json.collection) ? json.collection : [];
      if (list.length === 0) continue;
      const latest = list[list.length - 1]!;
      const title = typeof latest.title === "string" ? stripJatsXml(latest.title) : null;
      if (!title) continue;
      const authors = typeof latest.authors === "string" ? latest.authors.replace(/;\s*/g, ", ").trim() : null;
      const dateStr = typeof latest.date === "string" && /^\d{4}-\d{2}-\d{2}/.test(latest.date) ? latest.date.slice(0, 10) : null;
      const abs = typeof latest.abstract === "string" ? stripJatsXml(latest.abstract) : null;
      const version = typeof latest.version === "string" || typeof latest.version === "number" ? String(latest.version) : "1";
      const category = typeof latest.category === "string" && latest.category.trim() ? [latest.category.trim()] : [];
      return {
        title,
        authors: authors || null,
        journal: server === "medrxiv" ? "medRxiv" : "bioRxiv",
        publishedDate: dateStr,
        abstractText: abs || null,
        topics: category,
        url: `https://www.${server}.org/content/${doi}v${version}`,
        isPreprint: true,
      };
    } catch {
      // Try next server or fallback provider.
    }
  }
  return null;
}

async function fetchFromHtmlPageMeta(
  rawUrl: string | null,
  doi: string,
  headers: Record<string, string>,
): Promise<Partial<ResolvedMeta> | null> {
  const candidates = [
    rawUrl && /^https?:\/\//i.test(rawUrl) ? rawUrl : null,
    `https://doi.org/${doi}`,
  ].filter((u): u is string => Boolean(u));
  for (const target of [...new Set(candidates)]) {
    try {
      const res = await guardedFetch(target, {
        headers: {
          accept: "text/html,application/xhtml+xml",
          "user-agent": headers["user-agent"] ?? "EvoBioRadar/1.0 (+local-research-radar)",
        },
        route: "direct-first",
        timeoutMs: 10_000,
        maxBytes: 1024 * 1024,
        truncate: true,
      });
      if (res.status < 200 || res.status >= 300) continue;
      const meta = extractHtmlCitationMeta(res.text());
      if (!meta.title) continue;
      const isPreprint = /biorxiv|medrxiv|arxiv/i.test(target) || /biorxiv|medrxiv/i.test(meta.journal ?? "");
      return {
        title: meta.title,
        authors: meta.authors,
        journal: meta.journal || (target.includes("biorxiv.org") ? "bioRxiv" : target.includes("medrxiv.org") ? "medRxiv" : null),
        publishedDate: meta.publishedDate,
        abstractText: meta.abstractText,
        url: target,
        isPreprint,
      };
    } catch {
      // Continue to next candidate.
    }
  }
  return null;
}

async function fetchFromEuropePmc(doi: string, headers: Record<string, string>): Promise<Partial<ResolvedMeta> | null> {
  try {
    const q = encodeURIComponent(`DOI:"${doi}"`);
    const res = await guardedFetch(
      `https://www.ebi.ac.uk/europepmc/webservices/rest/search?query=${q}&resultType=core&pageSize=1&format=json`,
      { headers, route: "direct-first", timeoutMs: 10_000, maxBytes: 1024 * 1024, truncate: true },
    );
    if (res.status < 200 || res.status >= 300) return null;
    const json = JSON.parse(res.text()) as { resultList?: { result?: Array<Record<string, unknown>> } };
    const hit = json.resultList?.result?.[0];
    if (!hit) return null;
    const title = typeof hit.title === "string" ? stripJatsXml(hit.title) : null;
    const authors = typeof hit.authorString === "string" ? hit.authorString.trim() : null;
    const journal = typeof hit.journalTitle === "string" ? hit.journalTitle.trim() : null;
    const jInfo = hit.journalInfo as { journal?: { issn?: unknown; essn?: unknown } } | undefined;
    const issnRaw = typeof jInfo?.journal?.issn === "string"
      ? jInfo.journal.issn
      : (typeof jInfo?.journal?.essn === "string" ? jInfo.journal.essn : (typeof hit.journalIssn === "string" ? hit.journalIssn : null));
    const pubDate = typeof hit.firstPublicationDate === "string" && /^\d{4}-\d{2}-\d{2}/.test(hit.firstPublicationDate)
      ? hit.firstPublicationDate.slice(0, 10)
      : (typeof hit.pubYear === "string" && /^\d{4}$/.test(hit.pubYear) ? `${hit.pubYear}-01-01` : null);
    const abs = typeof hit.abstractText === "string" ? stripJatsXml(hit.abstractText) : null;
    const pmid = typeof hit.pmid === "string" && hit.pmid.trim() ? hit.pmid.trim() : null;
    const citedBy = Number(hit.citedByCount ?? 0) || 0;
    const pubType = typeof hit.pubType === "string" ? hit.pubType : "";
    const isPreprint = /preprint/i.test(pubType) || /biorxiv|medrxiv|arxiv/i.test(journal ?? "");
    return { title: title || null, authors: authors || null, journal: journal || null, issn: issnRaw || null, publishedDate: pubDate, abstractText: abs || null, pmid, citedByCount: citedBy, isPreprint };
  } catch {
    return null;
  }
}

async function fetchFromCrossref(doi: string, headers: Record<string, string>): Promise<Partial<ResolvedMeta> | null> {
  try {
    const res = await guardedFetch(`https://api.crossref.org/works/${encodeURIComponent(doi)}`, {
      headers,
      route: "direct-first",
      timeoutMs: 10_000,
      maxBytes: 1024 * 1024,
      truncate: true,
    });
    if (res.status < 200 || res.status >= 300) return null;
    const json = JSON.parse(res.text()) as { message?: Record<string, unknown> };
    const work = json.message;
    if (!work || typeof work !== "object") return null;
    const titles = Array.isArray(work.title) ? (work.title as unknown[]) : [];
    const title = typeof titles[0] === "string" ? stripJatsXml(titles[0]) : null;
    const containers = Array.isArray(work["container-title"]) ? (work["container-title"] as unknown[]) : [];
    const journal = typeof containers[0] === "string" ? stripJatsXml(containers[0]) : null;
    const authorArr = Array.isArray(work.author) ? (work.author as Array<Record<string, unknown>>) : [];
    const authors = authorArr
      .slice(0, 12)
      .map((a) => [a.given, a.family].filter((s) => typeof s === "string" && s.trim()).join(" "))
      .filter(Boolean)
      .join(", ");
    const abs = typeof work.abstract === "string" ? stripJatsXml(work.abstract) : null;
    const citedBy = Number(work["is-referenced-by-count"] ?? 0) || 0;
    const typeStr = typeof work.type === "string" ? work.type : "";
    const issnArr = Array.isArray(work.ISSN) ? (work.ISSN as unknown[]) : [];
    const issn = typeof issnArr[0] === "string" ? issnArr[0].trim() : null;
    const url = typeof work.URL === "string" && work.URL.startsWith("http") ? work.URL : `https://doi.org/${doi}`;
    return { title: title || null, authors: authors || null, journal: journal || null, issn, publishedDate: parseCrossrefDate(work), abstractText: abs || null, citedByCount: citedBy, url, isPreprint: typeStr === "posted-content" };
  } catch {
    return null;
  }
}

async function fetchFromOpenAlex(doi: string, headers: Record<string, string>): Promise<Partial<ResolvedMeta> | null> {
  try {
    const qs = new URLSearchParams();
    const apiKey = process.env.OPENALEX_API_KEY?.trim();
    if (apiKey) qs.set("api_key", apiKey);
    const mailto = process.env.SCHOLARLY_MAILTO?.trim();
    if (mailto) qs.set("mailto", mailto);
    const suffix = qs.toString() ? `?${qs.toString()}` : "";
    const res = await guardedFetch(
      `https://api.openalex.org/works/https://doi.org/${encodeURIComponent(doi)}${suffix}`,
      { headers, route: "direct-first", timeoutMs: 10_000, maxBytes: 1536 * 1024, truncate: true },
    );
    if (res.status < 200 || res.status >= 300) return null;
    const w = JSON.parse(res.text()) as Record<string, unknown>;
    const title = typeof w.title === "string" ? stripJatsXml(w.title) : null;
    const primaryLoc = w.primary_location as { source?: { display_name?: string; issn_l?: string; issn?: string[] } } | undefined;
    const journal = typeof primaryLoc?.source?.display_name === "string" ? primaryLoc.source.display_name.trim() : null;
    const issn = typeof primaryLoc?.source?.issn_l === "string"
      ? primaryLoc.source.issn_l.trim()
      : (Array.isArray(primaryLoc?.source?.issn) && typeof primaryLoc.source.issn[0] === "string" ? primaryLoc.source.issn[0].trim() : null);
    const pubDate = typeof w.publication_date === "string" && /^\d{4}-\d{2}-\d{2}/.test(w.publication_date)
      ? w.publication_date.slice(0, 10)
      : (typeof w.publication_year === "number" ? `${w.publication_year}-01-01` : null);
    const auths = Array.isArray(w.authorships)
      ? (w.authorships as Array<{ author?: { display_name?: string } }>)
          .slice(0, 12)
          .map((a) => a.author?.display_name)
          .filter((s): s is string => typeof s === "string" && Boolean(s.trim()))
          .join(", ")
      : "";
    const abs = reconstructOpenAlexAbstract(w.abstract_inverted_index, 4000);
    const citedBy = Number(w.cited_by_count ?? 0) || 0;
    const topics = Array.isArray(w.topics)
      ? (w.topics as Array<{ display_name?: string }>)
          .slice(0, 6)
          .map((t) => t.display_name)
          .filter((s): s is string => typeof s === "string" && Boolean(s.trim()))
      : [];
    const typeStr = typeof w.type === "string" ? w.type : "";
    return { title: title || null, authors: auths || null, journal: journal || null, issn, publishedDate: pubDate, abstractText: abs || null, citedByCount: citedBy, topics, isPreprint: typeStr === "preprint" };
  } catch {
    return null;
  }
}

function mergeResolved(base: ResolvedMeta, next: Partial<ResolvedMeta> | null, provider: string): void {
  if (!next) return;
  base.providers.push(provider);
  if (!base.title && next.title) base.title = next.title;
  if (!base.authors && next.authors) base.authors = next.authors;
  if (!base.journal && next.journal) base.journal = next.journal;
  if (!base.issn && next.issn) base.issn = next.issn;
  if (!base.publishedDate && next.publishedDate) base.publishedDate = next.publishedDate;
  if (next.abstractText && (!base.abstractText || next.abstractText.length > base.abstractText.length)) {
    base.abstractText = next.abstractText;
  }
  if (!base.pmid && next.pmid) base.pmid = next.pmid;
  if (typeof next.citedByCount === "number" && next.citedByCount > base.citedByCount) {
    base.citedByCount = next.citedByCount;
  }
  if (next.url && next.url.startsWith("http") && /^https?:\/\/doi\.org\//i.test(base.url)) {
    base.url = next.url;
  }
  if (next.topics && next.topics.length > 0 && base.topics.length === 0) {
    base.topics = next.topics;
  }
  if (next.isPreprint) base.isPreprint = true;
}

async function persistResolvedPaper(params: {
  doi: string | null;
  identityKey: string;
  resolved: ResolvedMeta;
  finalTags: string[];
  cleanNote: string;
  markMustRead: boolean;
  providerLabel: string;
  skipJournalTrack?: boolean;
}): Promise<ImportPaperByDoiResult> {
  const { doi, identityKey, resolved, finalTags, cleanNote, markMustRead, providerLabel } = params;
  await ensureDoiImportSource();
  const finalTitle = (resolved.title ?? "").slice(0, 800);
  const headerLines = [
    resolved.authors ? `Authors: ${resolved.authors}` : null,
    resolved.journal ? `Journal: ${resolved.journal}` : null,
    resolved.publishedDate ? `Date: ${resolved.publishedDate}` : null,
    resolved.citedByCount > 0 ? `Cited by: ${resolved.citedByCount}` : null,
    doi ? `DOI: ${doi}` : null,
    resolved.topics.length > 0 ? `Topics: ${resolved.topics.join(", ")}` : null,
  ].filter(Boolean);

  const fullBody = resolved.abstractText
    ? `${resolved.abstractText}\n\n---\n${headerLines.join(" | ")}`
    : `Title: ${finalTitle}\n${headerLines.join("\n")}\nNote: Manually imported into EvoBioRadar.`;

  const isPreprint = resolved.isPreprint || isPreprintMaterial({
    url: resolved.url,
    doi,
    sourceTags: [],
    raw: { journal: resolved.journal },
  });

  const upsertRes = await upsertMaterial({
    sourceId: DOI_IMPORT_SOURCE_ID,
    url: resolved.url,
    title: finalTitle,
    identityKey,
    author: resolved.authors,
    language: /[\u4e00-\u9fff]/.test(finalTitle) ? "zh" : "en",
    publishedAt: parsePubDate(resolved.publishedDate),
    publicationTime: resolved.publishedDate,
    excerpt: (resolved.abstractText || headerLines.join(" · ")).slice(0, 1000),
    bodyText: fullBody,
    bodyStatus: "ok",
    via: "evobio-doi-import",
    backfill: null,
    raw: {
      doi,
      pmid: resolved.pmid,
      journal: resolved.journal,
      citedByCount: resolved.citedByCount,
      topics: resolved.topics,
      provider: providerLabel,
      manualDoiImport: true,
    },
  });

  const articleId = upsertRes.articleId;
  const created = upsertRes.created;
  const finalSummary = (resolved.abstractText || headerLines.join(" · ")).slice(0, 600);

  await sql`
    INSERT INTO editorial_overrides (article_id, fields, visibility, reason, version, updated_by, updated_at)
    VALUES (
      ${articleId},
      ${sql.json({
        title: finalTitle,
        summary: finalSummary,
        relevance: "relevant",
        tags: [...finalTags, ...resolved.topics.slice(0, 2)].slice(0, 8),
      } as never)},
      'public',
      'evobio-doi-import',
      1,
      'evobio',
      now()
    )
    ON CONFLICT (article_id) DO NOTHING`;

  await publishArticle(articleId);

  const fp = titleFingerprint(finalTitle);
  const evidenceScope = resolved.abstractText && resolved.abstractText.length >= 60 ? "abstract" : "title_only";
  await sql`
    INSERT INTO evobio_paper_metadata (
      article_id, doi, pmid, journal, version_status, is_preprint,
      preprint_doi, published_doi, title_fingerprint,
      preprint_date, online_date, indexed_date, first_seen_at, evidence_scope, updated_at
    )
    VALUES (
      ${articleId}, ${doi}, ${resolved.pmid}, ${resolved.journal},
      ${isPreprint ? "preprint_only" : "published"}, ${isPreprint},
      ${isPreprint ? doi : null}, ${!isPreprint ? doi : null}, ${fp},
      ${isPreprint ? resolved.publishedDate : null}, ${!isPreprint ? resolved.publishedDate : null},
      ${new Date().toISOString().slice(0, 10)}, now(), ${evidenceScope}, now()
    )
    ON CONFLICT (article_id) DO UPDATE SET
      doi = COALESCE(EXCLUDED.doi, evobio_paper_metadata.doi),
      pmid = COALESCE(EXCLUDED.pmid, evobio_paper_metadata.pmid),
      journal = COALESCE(EXCLUDED.journal, evobio_paper_metadata.journal),
      online_date = COALESCE(EXCLUDED.online_date, evobio_paper_metadata.online_date),
      evidence_scope = CASE WHEN evobio_paper_metadata.evidence_scope = 'title_only' THEN EXCLUDED.evidence_scope ELSE evobio_paper_metadata.evidence_scope END,
      updated_at = now()`;

  if (resolved.citedByCount > 0) {
    await sql`
      INSERT INTO evobio_paper_enrichment (article_id, cited_by_count, updated_at)
      VALUES (${articleId}, ${resolved.citedByCount}, now())
      ON CONFLICT (article_id) DO UPDATE SET
        cited_by_count = GREATEST(coalesce(evobio_paper_enrichment.cited_by_count, 0), EXCLUDED.cited_by_count),
        updated_at = now()`;
  }

  try {
    const baseProfile = loadPersonalProfile(REPO_ROOT);
    const overrides = await loadActiveCalibrationOverrides();
    const activeProfile = applyWeightOverrides(baseProfile, overrides);
    const rel = scorePersonalRelevance(
      {
        title: finalTitle,
        text: resolved.abstractText || finalTitle,
        category: null,
        tags: resolved.topics,
        scientificScore: null,
        hasDataAccession: false,
      },
      activeProfile,
    );
    await sql`
      INSERT INTO evobio_research_relevance (
        article_id, relevance_score, scientific_score, strategy, matched_topics,
        cross_domain_bridge, connection_note, profile_version, updated_at
      )
      VALUES (
        ${articleId}, ${rel.relevanceScore}, ${null}, ${rel.strategy}, ${rel.matchedTopics},
        ${rel.crossDomainBridge}, ${`手动导入收藏（${providerLabel}）`}, ${rel.profileVersion}, now()
      )
      ON CONFLICT (article_id) DO NOTHING`;
  } catch (err) {
    console.warn("[evobio.doi-import] relevance write failed:", articleId, err instanceof Error ? err.message : err);
  }

  await upsertBookmark({
    id: articleId,
    title: finalTitle,
    summary: finalSummary ? finalSummary.slice(0, 360) : null,
    sourceName: resolved.journal || "DOI 导入",
    savedAt: new Date().toISOString(),
    publishedAt: resolved.publishedDate,
    score: null,
    aiSelected: false,
    tags: finalTags,
    note: cleanNote || null,
    readingStatus: cleanNote ? "annotated" : "to_read",
  });

  if (markMustRead) {
    const goldDecision = labelToGoldDecision("must_read");
    await sql`
      INSERT INTO evobio_reading_feedback (
        article_id, label, gold_decision, note, matched_topics, source_id, created_at, updated_at
      )
      VALUES (
        ${articleId}, 'must_read', ${goldDecision}, ${cleanNote || `手动导入收藏（${doi ?? providerLabel}）`},
        ${[] as string[]}, ${DOI_IMPORT_SOURCE_ID}, now(), now()
      )
      ON CONFLICT (article_id) DO UPDATE SET
        label = 'must_read',
        gold_decision = EXCLUDED.gold_decision,
        note = CASE WHEN btrim(coalesce(${cleanNote || ""}, '')) <> '' THEN EXCLUDED.note
                    WHEN btrim(coalesce(evobio_reading_feedback.note, '')) = '' THEN EXCLUDED.note
                    ELSE evobio_reading_feedback.note END,
        updated_at = now()`;
  }

  let autoTrackedJournal: { name: string; issn: string } | null = null;
  if (!isPreprint && resolved.journal && !params.skipJournalTrack) {
    try {
      const trackRes = await ensureJournalTrackedForPaper({ journal: resolved.journal, issn: resolved.issn, doi });
      if (trackRes.added && trackRes.journalName && trackRes.issn) {
        autoTrackedJournal = { name: trackRes.journalName, issn: trackRes.issn };
      }
    } catch {
      // Non-fatal: never block paper import on journal tracking.
    }
  }

  return {
    ok: true,
    articleId,
    created,
    doi,
    title: finalTitle,
    journal: resolved.journal,
    authors: resolved.authors,
    publishedDate: resolved.publishedDate,
    provider: providerLabel,
    detailPath: `/items/${articleId}`,
    autoTrackedJournal,
  };
}

export async function importPaperByDoi(input: ImportPaperByDoiInput): Promise<ImportPaperByDoiResult> {
  const doi = extractCleanDoi(input.doi);
  if (!doi) {
    return {
      ok: false,
      error: "未识别到有效的 DOI（格式示例：10.1038/s41586-024-00001-x 或 https://doi.org/10.1093/...）",
    };
  }

  const cleanNote = typeof input.note === "string" ? input.note.trim().slice(0, 1000) : "";
  const userTags = normalizeBookmarkTags([...(input.tags ?? []), ...(input.fallbackMeta?.tags ?? [])]);
  const finalTags = userTags.length > 0 ? userTags : ["DOI导入"];

  // 1. Reuse existing local article if already ingested
  const [byMeta] = await sql<{
    article_id: string;
    title: string;
    journal: string | null;
    author: string | null;
    online_date: string | null;
    preprint_date: string | null;
    excerpt: string | null;
  }[]>`
    SELECT
      m.article_id,
      coalesce(p.title, a.title) AS title,
      m.journal,
      a.author,
      m.online_date::text,
      m.preprint_date::text,
      a.excerpt
    FROM evobio_paper_metadata m
    JOIN articles a ON a.id = m.article_id
    LEFT JOIN publications p ON p.article_id = m.article_id
    WHERE lower(m.doi) = ${doi} OR lower(m.published_doi) = ${doi} OR lower(m.preprint_doi) = ${doi}
    LIMIT 1`;

  let existingId = byMeta?.article_id ?? null;
  let existingTitle = byMeta?.title ?? null;
  let existingJournal = byMeta?.journal ?? null;
  let existingAuthor = byMeta?.author ?? null;
  let existingDate = byMeta?.online_date ?? byMeta?.preprint_date ?? null;
  let existingExcerpt = byMeta?.excerpt ?? null;

  if (!existingId) {
    const [byArt] = await sql<{ id: string; title: string; author: string | null; excerpt: string | null; published_at: Date | null }[]>`
      SELECT id, title, author, excerpt, published_at
      FROM articles
      WHERE identity_key = ${`doi:${doi}`} OR url = ${`https://doi.org/${doi}`}
      LIMIT 1`;
    if (byArt) {
      existingId = byArt.id;
      existingTitle = byArt.title;
      existingAuthor = byArt.author;
      existingExcerpt = byArt.excerpt;
      existingDate = byArt.published_at ? byArt.published_at.toISOString().slice(0, 10) : null;
    }
  }

  if (existingId && existingTitle) {
    await publishArticle(existingId);
    await upsertBookmark({
      id: existingId,
      title: existingTitle,
      summary: existingExcerpt ? existingExcerpt.slice(0, 360) : null,
      sourceName: existingJournal || "DOI 导入",
      savedAt: new Date().toISOString(),
      publishedAt: existingDate,
      score: null,
      aiSelected: false,
      tags: finalTags,
      note: cleanNote || null,
      readingStatus: cleanNote ? "annotated" : "to_read",
    });
    if (input.markMustRead !== false) {
      const goldDecision = labelToGoldDecision("must_read");
      await sql`
        INSERT INTO evobio_reading_feedback (
          article_id, label, gold_decision, note, matched_topics, source_id, created_at, updated_at
        )
        VALUES (
          ${existingId}, 'must_read', ${goldDecision}, ${cleanNote || `通过 DOI 添加收藏（${doi}）`},
          ${[] as string[]}, ${DOI_IMPORT_SOURCE_ID}, now(), now()
        )
        ON CONFLICT (article_id) DO UPDATE SET
          label = 'must_read',
          gold_decision = EXCLUDED.gold_decision,
          note = CASE WHEN btrim(coalesce(${cleanNote || ""}, '')) <> '' THEN EXCLUDED.note
                      WHEN btrim(coalesce(evobio_reading_feedback.note, '')) = '' THEN EXCLUDED.note
                      ELSE evobio_reading_feedback.note END,
          updated_at = now()`;
    }
    if (existingJournal) {
      void ensureJournalTrackedForPaper({ journal: existingJournal, doi }).catch(() => {});
    }
    return {
      ok: true,
      articleId: existingId,
      created: false,
      doi,
      title: existingTitle,
      journal: existingJournal,
      authors: existingAuthor,
      publishedDate: existingDate,
      provider: "本地已收录",
      detailPath: `/items/${existingId}`,
    };
  }

  // 2. Fetch metadata from free scholarly APIs (fallback to Zotero metadata when provided)
  const headers = scholarlyHeaders();
  const resolved: ResolvedMeta = {
    title: null,
    authors: null,
    journal: null,
    issn: null,
    publishedDate: null,
    abstractText: null,
    pmid: null,
    citedByCount: 0,
    url: `https://doi.org/${doi}`,
    topics: [],
    isPreprint: false,
    providers: [],
  };
  if (input.fallbackMeta) {
    mergeResolved(resolved, {
      title: input.fallbackMeta.title ?? null,
      authors: input.fallbackMeta.authors ?? null,
      journal: input.fallbackMeta.journal ?? null,
      publishedDate: input.fallbackMeta.publishedDate ?? null,
      abstractText: input.fallbackMeta.abstractText ?? null,
      url: input.fallbackMeta.url ?? undefined,
    }, "Zotero");
  }
  const isPreprintInput = /^10\.(?:1101|64898)\//.test(doi) || /(?:bio|med)rxiv\.org/i.test(input.doi);
  const rawInputUrl = /^https?:\/\/\S+$/i.test(input.doi.trim()) ? input.doi.trim() : (input.fallbackMeta?.url ?? null);
  if (isPreprintInput && (!resolved.title || !resolved.abstractText)) {
    mergeResolved(resolved, await fetchFromBiorxivApi(doi, headers, /medrxiv\.org/i.test(input.doi)), "bioRxiv/medRxiv API");
  }
  if (!resolved.title || !resolved.abstractText) {
    mergeResolved(resolved, await fetchFromEuropePmc(doi, headers), "Europe PMC");
  }
  if (!resolved.title || !resolved.abstractText) {
    mergeResolved(resolved, await fetchFromCrossref(doi, headers), "Crossref");
  }
  if (!resolved.title || !resolved.abstractText) {
    mergeResolved(resolved, await fetchFromOpenAlex(doi, headers), "OpenAlex");
  }
  if (!resolved.title) {
    mergeResolved(resolved, await fetchFromHtmlPageMeta(rawInputUrl, doi, headers), "页面元数据");
  }
  if (!resolved.title) {
    return {
      ok: false,
      doi,
      error: `已尝试 bioRxiv/medRxiv API、Europe PMC、Crossref、OpenAlex 与页面元数据，均未检索到 DOI (${doi}) 的元数据。`,
    };
  }

  const res = await persistResolvedPaper({
    doi,
    identityKey: `doi:${doi}`,
    resolved,
    finalTags,
    cleanNote,
    markMustRead: input.markMustRead !== false,
    providerLabel: resolved.providers.join(" + ") || "DOI",
    skipJournalTrack: Boolean(input.skipAutoEnrich),
  });
  if (res.ok && res.articleId && !input.skipAutoEnrich) {
    void import("./bookmarks-enrich.ts")
      .then((m) => m.enrichPendingBookmarks({ articleIds: [res.articleId!], maxTranslate: 1, maxInsights: 1, promoteHotItems: false }))
      .catch(() => {});
  }
  return res;
}

export async function importNoDoiPaper(
  meta: ParsedBatchPaperInput,
  opts: { tags?: string[]; markMustRead?: boolean } = {},
): Promise<ImportPaperByDoiResult> {
  const title = (meta.title ?? "").trim();
  if (!title) return { ok: false, error: "缺少文献标题与 DOI，已跳过。" };
  const hash = createHash("sha256").update((meta.url || title).toLowerCase()).digest("hex").slice(0, 24);
  const identityKey = `zotero:${hash}`;
  const url = meta.url && /^https?:\/\//i.test(meta.url) ? meta.url : `https://scholar.google.com/scholar?q=${encodeURIComponent(title)}`;
  const userTags = normalizeBookmarkTags([...(opts.tags ?? []), ...meta.tags]);
  const finalTags = userTags.length > 0 ? userTags : ["Zotero导入"];

  return persistResolvedPaper({
    doi: null,
    identityKey,
    resolved: {
      title,
      authors: meta.authors,
      journal: meta.journal,
      issn: null,
      publishedDate: meta.publishedDate,
      abstractText: meta.abstractText,
      pmid: null,
      citedByCount: 0,
      url,
      topics: [],
      isPreprint: /biorxiv|medrxiv|arxiv/i.test(meta.journal ?? ""),
      providers: ["Zotero"],
    },
    finalTags,
    cleanNote: "",
    markMustRead: opts.markMustRead !== false,
    providerLabel: "Zotero",
    skipJournalTrack: true,
  });
}

export async function importPapersBatch(input: {
  text: string;
  filename?: string;
  tags?: string[];
  markMustRead?: boolean;
}): Promise<BatchImportResult> {
  const { format, items } = parseZoteroOrBatchText(input.text, input.filename, 100);
  const results: BatchImportResult["items"] = [];
  let created = 0;
  let reused = 0;
  let failed = 0;

  const queue = [...items];
  const workers = Array.from({ length: Math.min(3, queue.length) }, async () => {
    for (;;) {
      const entry = queue.shift();
      if (!entry) break;
      try {
        const res = entry.doi
          ? await importPaperByDoi({
              doi: entry.doi,
              tags: input.tags,
              markMustRead: input.markMustRead,
              skipAutoEnrich: true,
              fallbackMeta: entry,
            })
          : await importNoDoiPaper(entry, { tags: input.tags, markMustRead: input.markMustRead });
        if (res.ok && res.articleId) {
          if (res.created) created++;
          else reused++;
          results.push({
            title: res.title ?? entry.title ?? entry.doi ?? "未知文献",
            doi: res.doi ?? entry.doi,
            articleId: res.articleId,
            status: res.created ? "created" : "reused",
          });
        } else {
          failed++;
          results.push({
            title: entry.title ?? entry.doi ?? "未知条目",
            doi: entry.doi,
            articleId: null,
            status: "failed",
            error: res.error ?? "导入失败",
          });
        }
      } catch (err) {
        failed++;
        results.push({
          title: entry.title ?? entry.doi ?? "未知条目",
          doi: entry.doi,
          articleId: null,
          status: "failed",
          error: err instanceof Error ? err.message.slice(0, 160) : String(err),
        });
      }
    }
  });
  await Promise.all(workers);

  const importedIds = results.map((r) => r.articleId).filter((x): x is string => Boolean(x));
  if (importedIds.length > 0) {
    void import("./bookmarks-enrich.ts")
      .then((m) => m.enrichPendingBookmarks({ articleIds: importedIds, maxTranslate: 25, maxInsights: 5, promoteHotItems: false }))
      .catch(() => {});
  }

  return {
    ok: true,
    format,
    total: items.length,
    created,
    reused,
    failed,
    items: results,
  };
}
