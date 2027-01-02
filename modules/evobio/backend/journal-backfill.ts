// Zero-LLM-token historical backfill (default: past 3 calendar years) for custom/auto-tracked journals.
// Cascade: Europe PMC -> Crossref -> OpenAlex. Inserts papers at their real publication date
// into /all (without flooding Today's Top Picks) and triggers recomputeResearchTrends().
import { REPO_ROOT } from "@aihot/backend/config";
import { upsertMaterial } from "@aihot/backend/content/materials";
import { sql } from "@aihot/backend/db";
import { guardedFetch } from "@aihot/backend/lib/http-fetch";
import { publishArticle } from "@aihot/backend/publication/publish";
import { applyWeightOverrides } from "./calibration-math.ts";
import { loadActiveCalibrationOverrides } from "./calibration.ts";
import { normalizeIssn } from "./content-kind.ts";
import { extractCleanDoi, parseCrossrefDate, stripJatsXml } from "./doi-import-math.ts";
import { loadPersonalProfile, scorePersonalRelevance, titleFingerprint } from "./extractors.ts";
import { getBuiltinJournalIssnsByGroup, ISSN_JOURNAL_NAMES, RSS_JOURNAL_ISSNS } from "./journal-catalog-math.ts";
import { reconstructOpenAlexAbstract } from "./labs-math.ts";
import { recomputeResearchTrends } from "./trends-sync.ts";

export interface BackfillJournalResult {
  ok: boolean;
  sourceId: string;
  journalName: string;
  issn: string | null;
  provider: "epmc" | "crossref" | "openalex" | "none";
  years: number[];
  fetched: number;
  created: number;
  reused: number;
  failed?: number;
  lastError?: string | null;
  totalAvailable: number;
  complete: boolean;
  trendsUpdated: boolean;
  error?: string;
}

interface ProviderYearResult {
  items: BackfillPaperCandidate[];
  totalAvailable: number;
}

interface BackfillPaperCandidate {
  title: string;
  doi: string | null;
  pmid: string | null;
  url: string;
  authors: string | null;
  abstractText: string | null;
  publishedDate: string | null;
  citedByCount: number;
  journalName?: string | null;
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

async function fetchYearFromEpmc(
  issn: string,
  year: number,
  isCurrentYear: boolean,
  limit: number,
  headers: Record<string, string>,
): Promise<ProviderYearResult> {
  const sort = isCurrentYear ? "P_PDATE_D desc" : "CITED desc";
  const query = encodeURIComponent(`ISSN:"${issn}" AND FIRST_PDATE:[${year}-01-01 TO ${year}-12-31]`);
  const out: BackfillPaperCandidate[] = [];
  const seen = new Set<string>();
  let totalAvailable = 0;
  let cursorMark = "*";
  const maxPages = 6;

  for (let page = 0; page < maxPages && out.length < limit; page++) {
    const pageSize = Math.min(100, limit - out.length);
    let json: {
      hitCount?: number;
      nextCursorMark?: string;
      resultList?: { result?: Array<Record<string, unknown>> };
    };
    try {
      const res = await guardedFetch(
        `https://www.ebi.ac.uk/europepmc/webservices/rest/search?query=${query}&resultType=core&pageSize=${pageSize}&cursorMark=${encodeURIComponent(cursorMark)}&sort=${encodeURIComponent(sort)}&format=json`,
        { headers, route: "direct-first", timeoutMs: 12_000, maxBytes: 6 * 1024 * 1024 },
      );
      if (res.status < 200 || res.status >= 300) break;
      json = JSON.parse(res.text()) as typeof json;
    } catch {
      break;
    }
    if (page === 0) totalAvailable = Number(json.hitCount ?? 0) || 0;
    const rows = json.resultList?.result ?? [];
    if (rows.length === 0) break;
    for (const hit of rows) {
      if (out.length >= limit) break;
      const title = typeof hit.title === "string" ? stripJatsXml(hit.title) : "";
      if (!title) continue;
      const doi = typeof hit.doi === "string" ? extractCleanDoi(hit.doi) : null;
      const pmid = typeof hit.pmid === "string" && hit.pmid.trim() ? hit.pmid.trim() : null;
      const url = doi ? `https://doi.org/${doi}` : (pmid ? `https://pubmed.ncbi.nlm.nih.gov/${pmid}/` : "");
      if (!url) continue;
      const key = doi ? `doi:${doi}` : `url:${url.toLowerCase()}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const pubDate = typeof hit.firstPublicationDate === "string" && /^\d{4}-\d{2}-\d{2}/.test(hit.firstPublicationDate)
        ? hit.firstPublicationDate.slice(0, 10)
        : `${year}-01-01`;
      const abs = typeof hit.abstractText === "string" ? stripJatsXml(hit.abstractText) : null;
      const authors = typeof hit.authorString === "string" ? hit.authorString.trim() : null;
      const citedByCount = Number(hit.citedByCount ?? 0) || 0;
      out.push({ title, doi, pmid, url, authors: authors || null, abstractText: abs || null, publishedDate: pubDate, citedByCount });
    }
    const nextCursor = json.nextCursorMark;
    if (!nextCursor || nextCursor === cursorMark) break;
    cursorMark = nextCursor;
  }
  return { items: out, totalAvailable: Math.max(totalAvailable, out.length) };
}

async function fetchYearFromCrossref(
  issn: string,
  year: number,
  _isCurrentYear: boolean,
  limit: number,
  headers: Record<string, string>,
): Promise<ProviderYearResult> {
  const out: BackfillPaperCandidate[] = [];
  const seen = new Set<string>();
  let totalAvailable = 0;
  let cursor = "*";
  const maxPages = 6;
  const mailto = process.env.SCHOLARLY_MAILTO?.trim();

  for (let page = 0; page < maxPages && out.length < limit; page++) {
    const pageSize = Math.min(100, limit - out.length);
    const qs = new URLSearchParams({
      filter: `from-pub-date:${year}-01-01,until-pub-date:${year}-12-31`,
      rows: String(pageSize),
      cursor,
    });
    if (mailto) qs.set("mailto", mailto);
    let json: {
      message?: { "total-results"?: number; "next-cursor"?: string; items?: Array<Record<string, unknown>> };
    };
    try {
      const res = await guardedFetch(
        `https://api.crossref.org/journals/${encodeURIComponent(issn)}/works?${qs.toString()}`,
        { headers, route: "direct-first", timeoutMs: 12_000, maxBytes: 6 * 1024 * 1024 },
      );
      if (res.status < 200 || res.status >= 300) break;
      json = JSON.parse(res.text()) as typeof json;
    } catch {
      break;
    }
    if (page === 0) totalAvailable = Number(json.message?.["total-results"] ?? 0) || 0;
    const rows = json.message?.items ?? [];
    if (rows.length === 0) break;
    for (const work of rows) {
      if (out.length >= limit) break;
      const titles = Array.isArray(work.title) ? (work.title as unknown[]) : [];
      const title = typeof titles[0] === "string" ? stripJatsXml(titles[0]) : "";
      if (!title) continue;
      const doi = typeof work.DOI === "string" ? extractCleanDoi(work.DOI) : null;
      const url = typeof work.URL === "string" && /^https?:\/\//i.test(work.URL) ? work.URL : (doi ? `https://doi.org/${doi}` : "");
      if (!url) continue;
      const key = doi ? `doi:${doi}` : `url:${url.toLowerCase()}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const authorArr = Array.isArray(work.author) ? (work.author as Array<Record<string, unknown>>) : [];
      const authors = authorArr
        .slice(0, 10)
        .map((a) => [a.given, a.family].filter((s) => typeof s === "string" && s.trim()).join(" "))
        .filter(Boolean)
        .join(", ");
      const abs = typeof work.abstract === "string" ? stripJatsXml(work.abstract) : null;
      const pubDate = parseCrossrefDate(work) ?? `${year}-01-01`;
      const citedByCount = Number(work["is-referenced-by-count"] ?? 0) || 0;
      out.push({ title, doi, pmid: null, url, authors: authors || null, abstractText: abs || null, publishedDate: pubDate, citedByCount });
    }
    const nextCursor = json.message?.["next-cursor"];
    if (!nextCursor || nextCursor === cursor) break;
    cursor = nextCursor;
  }
  return { items: out, totalAvailable: Math.max(totalAvailable, out.length) };
}

async function fetchYearFromOpenAlex(
  issn: string,
  year: number,
  isCurrentYear: boolean,
  limit: number,
  headers: Record<string, string>,
): Promise<ProviderYearResult> {
  const out: BackfillPaperCandidate[] = [];
  const seen = new Set<string>();
  let totalAvailable = 0;
  let cursor = "*";
  const maxPages = 6;
  const apiKey = process.env.OPENALEX_API_KEY?.trim();
  const mailto = process.env.SCHOLARLY_MAILTO?.trim();

  for (let page = 0; page < maxPages && out.length < limit; page++) {
    const pageSize = Math.min(100, limit - out.length);
    const qs = new URLSearchParams({
      filter: `primary_location.source.issn:${issn},publication_year:${year}`,
      "per-page": String(pageSize),
      cursor,
      sort: isCurrentYear ? "publication_date:desc" : "cited_by_count:desc",
    });
    if (apiKey) qs.set("api_key", apiKey);
    if (mailto) qs.set("mailto", mailto);
    let json: {
      meta?: { count?: number; next_cursor?: string | null };
      results?: Array<Record<string, unknown>>;
    };
    try {
      const res = await guardedFetch(
        `https://api.openalex.org/works?${qs.toString()}`,
        { headers, route: "direct-first", timeoutMs: 12_000, maxBytes: 6 * 1024 * 1024 },
      );
      if (res.status < 200 || res.status >= 300) break;
      json = JSON.parse(res.text()) as typeof json;
    } catch {
      break;
    }
    if (page === 0) totalAvailable = Number(json.meta?.count ?? 0) || 0;
    const rows = json.results ?? [];
    if (rows.length === 0) break;
    for (const w of rows) {
      if (out.length >= limit) break;
      const title = typeof w.title === "string" ? stripJatsXml(w.title) : "";
      if (!title) continue;
      const doi = typeof w.doi === "string" ? extractCleanDoi(w.doi) : null;
      const landing = (w.primary_location as { landing_page_url?: string } | undefined)?.landing_page_url;
      const url = doi ? `https://doi.org/${doi}` : (landing && /^https?:\/\//i.test(landing) ? landing : "");
      if (!url) continue;
      const key = doi ? `doi:${doi}` : `url:${url.toLowerCase()}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const auths = Array.isArray(w.authorships)
        ? (w.authorships as Array<{ author?: { display_name?: string } }>)
            .slice(0, 10)
            .map((a) => a.author?.display_name)
            .filter((s): s is string => typeof s === "string" && Boolean(s.trim()))
            .join(", ")
        : "";
      const abs = reconstructOpenAlexAbstract(w.abstract_inverted_index, 3000);
      const pubDate = typeof w.publication_date === "string" && /^\d{4}-\d{2}-\d{2}/.test(w.publication_date)
        ? w.publication_date.slice(0, 10)
        : `${year}-01-01`;
      const citedByCount = Number(w.cited_by_count ?? 0) || 0;
      out.push({ title, doi, pmid: null, url, authors: auths || null, abstractText: abs || null, publishedDate: pubDate, citedByCount });
    }
    const nextCursor = json.meta?.next_cursor;
    if (!nextCursor || nextCursor === cursor) break;
    cursor = nextCursor;
  }
  return { items: out, totalAvailable: Math.max(totalAvailable, out.length) };
}

export async function backfillJournalHistory(input: {
  sourceId: string;
  journalName: string;
  issn: string;
  years?: number;
  perYear?: number;
  onPhase?: (phase: string) => void;
}): Promise<BackfillJournalResult> {
  const issn = normalizeIssn(input.issn);
  const yearsCount = Math.max(1, Math.min(Math.floor(input.years ?? 3), 5));
  const perYear = Math.max(10, Math.min(Math.floor(input.perYear ?? 500), 500));
  const currentYear = new Date().getUTCFullYear();
  const years = Array.from({ length: yearsCount }, (_, i) => currentYear - i);

  if (!issn) {
    return {
      ok: false,
      sourceId: input.sourceId,
      journalName: input.journalName,
      issn: null,
      provider: "none",
      years,
      fetched: 0,
      created: 0,
      reused: 0,
      totalAvailable: 0,
      complete: false,
      trendsUpdated: false,
      error: "missing_valid_issn",
    };
  }

  const headers = scholarlyHeaders();
  let chosenProvider: "epmc" | "crossref" | "openalex" | "none" = "none";
  const allCandidates: BackfillPaperCandidate[] = [];
  const seenKeys = new Set<string>();

  const runProvider = async (
    provider: "epmc" | "crossref" | "openalex",
    year: number,
  ): Promise<ProviderYearResult> => {
    const isCur = year === currentYear;
    try {
      if (provider === "epmc") return await fetchYearFromEpmc(issn, year, isCur, perYear, headers);
      if (provider === "crossref") return await fetchYearFromCrossref(issn, year, isCur, perYear, headers);
      return await fetchYearFromOpenAlex(issn, year, isCur, perYear, headers);
    } catch {
      return { items: [], totalAvailable: 0 };
    }
  };

  input.onPhase?.(`正在分页全量检索 ${years[0]}–${years[years.length - 1]} 年历史文献...`);
  const yearResults: ProviderYearResult[] = [];
  if (years.length > 0) {
    const firstYear = years[0]!;
    let firstRes: ProviderYearResult = { items: [], totalAvailable: 0 };
    for (const p of ["epmc", "crossref", "openalex"] as const) {
      firstRes = await runProvider(p, firstYear);
      if (firstRes.items.length > 0) {
        chosenProvider = p;
        break;
      }
    }
    yearResults.push(firstRes);
    if (years.length > 1) {
      const rest = await Promise.all(
        years.slice(1).map(async (yr) => {
          let yrRes: ProviderYearResult = chosenProvider !== "none"
            ? await runProvider(chosenProvider, yr)
            : { items: [], totalAvailable: 0 };
          if (yrRes.items.length === 0) {
            for (const p of ["epmc", "crossref", "openalex"] as const) {
              if (p === chosenProvider) continue;
              yrRes = await runProvider(p, yr);
              if (yrRes.items.length > 0) {
                if (chosenProvider === "none") chosenProvider = p;
                break;
              }
            }
          }
          return yrRes;
        }),
      );
      yearResults.push(...rest);
    }
  }
  let totalAvailable = 0;
  for (const yrRes of yearResults) {
    totalAvailable += yrRes.totalAvailable;
    for (const r of yrRes.items) {
      const key = r.doi ? `doi:${r.doi}` : `url:${r.url.toLowerCase()}`;
      if (seenKeys.has(key)) continue;
      seenKeys.add(key);
      allCandidates.push(r);
    }
  }
  input.onPhase?.(
    `已拉取 ${allCandidates.length}${totalAvailable > allCandidates.length ? `/${totalAvailable}` : ""} 篇文献，正在写入本地库...`,
  );

  if (allCandidates.length === 0) {
    return {
      ok: true,
      sourceId: input.sourceId,
      journalName: input.journalName,
      issn,
      provider: chosenProvider,
      years,
      fetched: 0,
      created: 0,
      reused: 0,
      totalAvailable,
      complete: false,
      trendsUpdated: false,
    };
  }

  const baseProfile = loadPersonalProfile(REPO_ROOT);
  const overrides = await loadActiveCalibrationOverrides().catch(() => null);
  const activeProfile = applyWeightOverrides(baseProfile, overrides);

  let created = 0;
  let reused = 0;
  let failed = 0;
  let lastError: string | null = null;
  const indexedDate = new Date().toISOString().slice(0, 10);

  for (let i = 0; i < allCandidates.length; i++) {
    const item = allCandidates[i]!;
    if ((i + 1) % 25 === 0 || i === allCandidates.length - 1) {
      input.onPhase?.(`正在写入本地库（${i + 1}/${allCandidates.length} 篇）...`);
    }
    try {
      const title = item.title.slice(0, 800);
      const headerLines = [
        item.authors ? `Authors: ${item.authors}` : null,
        `Journal: ${input.journalName}`,
        item.publishedDate ? `Date: ${item.publishedDate}` : null,
        item.citedByCount > 0 ? `Cited by: ${item.citedByCount}` : null,
        item.doi ? `DOI: ${item.doi}` : null,
      ].filter(Boolean);
      const bodyText = item.abstractText
        ? `${item.abstractText}\n\n---\n${headerLines.join(" | ")}`
        : `Title: ${title}\n${headerLines.join("\n")}`;
      const pubDate = parsePubDate(item.publishedDate);

      const upsertRes = await upsertMaterial({
        sourceId: input.sourceId,
        url: item.url,
        title,
        identityKey: item.doi ? `doi:${item.doi}` : undefined,
        author: item.authors,
        language: /[\u4e00-\u9fff]/.test(title) ? "zh" : "en",
        publishedAt: pubDate,
        publicationTime: item.publishedDate,
        excerpt: (item.abstractText || headerLines.join(" · ")).slice(0, 1000),
        bodyText,
        bodyStatus: "ok",
        via: "evobio-journal-backfill",
        backfill: "journal-backfill",
        raw: {
          doi: item.doi,
          pmid: item.pmid,
          journal: input.journalName,
          citedByCount: item.citedByCount,
          backfill: true,
        },
      });

      const articleId = upsertRes.articleId;

      await sql`
        INSERT INTO editorial_overrides (article_id, fields, visibility, reason, version, updated_by, updated_at)
        VALUES (
          ${articleId},
          ${sql.json({
            title,
            summary: (item.abstractText || headerLines.join(" · ")).slice(0, 600),
            relevance: "relevant",
            tags: [input.journalName.slice(0, 32), "期刊历史回填"],
          } as never)},
          'public',
          'evobio-journal-backfill',
          1,
          'evobio',
          now()
        )
        ON CONFLICT (article_id) DO NOTHING`;

      await publishArticle(articleId);

      const fp = titleFingerprint(title);
      const evidenceScope = item.abstractText && item.abstractText.length >= 60 ? "abstract" : "title_only";
      await sql`
        INSERT INTO evobio_paper_metadata (
          article_id, doi, pmid, journal, version_status, is_preprint,
          published_doi, title_fingerprint, online_date, indexed_date, first_seen_at, evidence_scope, updated_at
        )
        VALUES (
          ${articleId}, ${item.doi}, ${item.pmid}, ${input.journalName}, 'published', false,
          ${item.doi}, ${fp}, ${item.publishedDate}, ${indexedDate}, now(), ${evidenceScope}, now()
        )
        ON CONFLICT (article_id) DO UPDATE SET
          doi = COALESCE(EXCLUDED.doi, evobio_paper_metadata.doi),
          pmid = COALESCE(EXCLUDED.pmid, evobio_paper_metadata.pmid),
          journal = COALESCE(EXCLUDED.journal, evobio_paper_metadata.journal),
          online_date = COALESCE(EXCLUDED.online_date, evobio_paper_metadata.online_date),
          updated_at = now()`;

      if (item.citedByCount > 0) {
        await sql`
          INSERT INTO evobio_paper_enrichment (article_id, cited_by_count, updated_at)
          VALUES (${articleId}, ${item.citedByCount}, now())
          ON CONFLICT (article_id) DO UPDATE SET
            cited_by_count = GREATEST(coalesce(evobio_paper_enrichment.cited_by_count, 0), EXCLUDED.cited_by_count),
            updated_at = now()`;
      }

      try {
        const rel = scorePersonalRelevance(
          {
            title,
            text: item.abstractText || title,
            category: null,
            tags: [input.journalName],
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
            ${rel.crossDomainBridge}, ${`期刊历史回填（${input.journalName}）`}, ${rel.profileVersion}, now()
          )
          ON CONFLICT (article_id) DO NOTHING`;
      } catch (err) {
        console.warn("[evobio.journal-backfill] relevance write failed:", articleId, err instanceof Error ? err.message : err);
      }

      if (upsertRes.created) created++;
      else reused++;
    } catch (err) {
      failed++;
      lastError = err instanceof Error ? err.message.slice(0, 200) : String(err).slice(0, 200);
    }
  }

  let trendsUpdated = false;
  if (created > 0 || reused > 0) {
    // Recompute trends asynchronously so HTTP/UI never blocks on full-corpus aggregation.
    void recomputeResearchTrends().catch(() => {});
    trendsUpdated = true;
  }
  input.onPhase?.(failed > 0 ? `补录结束：成功 ${created + reused} 篇，失败 ${failed} 篇（可重试补齐）` : "补录完成，趋势已在后台重算");

  const complete = failed === 0 && (totalAvailable > 0 ? allCandidates.length >= totalAvailable : allCandidates.length > 0);
  return {
    ok: true,
    sourceId: input.sourceId,
    journalName: input.journalName,
    issn,
    provider: chosenProvider,
    years,
    fetched: allCandidates.length,
    created,
    reused,
    failed,
    lastError,
    totalAvailable: Math.max(totalAvailable, allCandidates.length),
    complete,
    trendsUpdated,
  };
}

export interface JournalBackfillJob {
  journalId: string;
  journalName: string;
  status: "running" | "done" | "error";
  phase: string;
  startedAt: string;
  finishedAt: string | null;
  result: BackfillJournalResult | null;
  error: string | null;
}

const backfillJobs = new Map<string, JournalBackfillJob>();
const JOB_TTL_MS = 2 * 60 * 60 * 1000;
const JOB_MAX_ENTRIES = 100;

function pruneBackfillJobs(): void {
  const cutoff = Date.now() - JOB_TTL_MS;
  for (const [k, v] of backfillJobs) {
    if (v.status !== "running" && v.finishedAt && Date.parse(v.finishedAt) < cutoff) {
      backfillJobs.delete(k);
    }
  }
  if (backfillJobs.size >= JOB_MAX_ENTRIES) {
    for (const [k, v] of backfillJobs) {
      if (backfillJobs.size < JOB_MAX_ENTRIES) break;
      if (v.status === "running") continue;
      backfillJobs.delete(k);
    }
  }
}

export function clearJournalBackfillJob(journalId: string): void {
  backfillJobs.delete(journalId);
}

export function getJournalBackfillStatus(journalId: string): JournalBackfillJob | null {
  return backfillJobs.get(journalId) ?? null;
}

/** Kick off a non-blocking 3-year journal backfill job and return immediately so Fastify never hits 65s requestTimeout. */
export async function startJournalBackfillAsync(
  journalId: string,
  opts?: { years?: number; perYear?: number },
): Promise<{ ok: boolean; job?: JournalBackfillJob; error?: string }> {
  pruneBackfillJobs();
  const existing = backfillJobs.get(journalId);
  if (existing && existing.status === "running") {
    return { ok: true, job: existing };
  }
  const [row] = await sql<{ source_id: string; name: string; issn: string | null }[]>`
    SELECT source_id, name, issn FROM evobio_custom_journals WHERE id = ${journalId} LIMIT 1`;
  if (!row) return { ok: false, error: "journal_not_found" };
  if (!row.issn) return { ok: false, error: "该期刊缺少 ISSN（RSS 模式不支持历史按年回填）" };

  const job: JournalBackfillJob = {
    journalId,
    journalName: row.name,
    status: "running",
    phase: "已启动补录任务...",
    startedAt: new Date().toISOString(),
    finishedAt: null,
    result: null,
    error: null,
  };
  backfillJobs.set(journalId, job);

  void backfillJournalHistory({
    sourceId: row.source_id,
    journalName: row.name,
    issn: row.issn,
    years: opts?.years ?? 3,
    perYear: opts?.perYear ?? 500,
    onPhase: (phase) => {
      job.phase = phase;
    },
  })
    .then((result) => {
      job.result = result;
      job.status = result.ok ? "done" : "error";
      job.error = result.ok ? null : (result.error ?? "backfill_failed");
      job.phase = result.ok ? "补录完成" : `补录失败：${job.error}`;
      job.finishedAt = new Date().toISOString();
    })
    .catch((err) => {
      job.status = "error";
      job.error = err instanceof Error ? err.message.slice(0, 220) : String(err);
      job.phase = `补录异常：${job.error}`;
      job.finishedAt = new Date().toISOString();
    });

  return { ok: true, job };
}

export async function backfillCustomJournalById(
  journalId: string,
  opts?: { years?: number; perYear?: number },
): Promise<BackfillJournalResult> {
  const [row] = await sql<{ source_id: string; name: string; issn: string | null }[]>`
    SELECT source_id, name, issn FROM evobio_custom_journals WHERE id = ${journalId} LIMIT 1`;
  if (!row) {
    return {
      ok: false,
      sourceId: "",
      journalName: "",
      issn: null,
      provider: "none",
      years: [],
      fetched: 0,
      created: 0,
      reused: 0,
      totalAvailable: 0,
      complete: false,
      trendsUpdated: false,
      error: "journal_not_found",
    };
  }
  if (!row.issn) {
    return {
      ok: false,
      sourceId: row.source_id,
      journalName: row.name,
      issn: null,
      provider: "none",
      years: [],
      fetched: 0,
      created: 0,
      reused: 0,
      totalAvailable: 0,
      complete: false,
      trendsUpdated: false,
      error: "该期刊缺少 ISSN（RSS 模式不支持历史按年回填）",
    };
  }
  return backfillJournalHistory({
    sourceId: row.source_id,
    journalName: row.name,
    issn: row.issn,
    years: opts?.years ?? 3,
    perYear: opts?.perYear ?? 500,
  });
}

// ── Domain-Keyword Historical Backfill Across ALL Tracked Journals (0 LLM Tokens) ──────────

export type DomainBackfillGroup =
  | "all"
  | "evolution"
  | "genomics_bioinfo"
  | "fish_aquaculture"
  | "genetics_evodevo"
  | "general_flagship"
  | "custom";

export interface DomainBackfillResult {
  ok: boolean;
  startYear: number;
  endYear: number;
  journalCount: number;
  keywordsUsed: string[];
  fetched: number;
  created: number;
  reused: number;
  byYear: Record<string, number>;
  trendsUpdated: boolean;
  error?: string;
}

export interface DomainBackfillJob {
  status: "running" | "done" | "error";
  phase: string;
  startedAt: string;
  finishedAt: string | null;
  result: DomainBackfillResult | null;
  error: string | null;
}

let activeDomainJob: DomainBackfillJob | null = null;

export function getDomainHistoryBackfillStatus(): DomainBackfillJob | null {
  return activeDomainJob;
}

function sanitizeKeywords(raw: readonly string[] | undefined): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const it of raw ?? []) {
    const clean = it.replace(/["'()\\]/g, " ").replace(/\s+/g, " ").trim();
    if (!clean || clean.length < 2 || clean.length > 64) continue;
    const key = clean.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(clean);
    if (out.length >= 25) break;
  }
  return out;
}

async function buildDefaultDomainKeywords(): Promise<string[]> {
  const baseProfile = loadPersonalProfile(REPO_ROOT);
  const overrides = await loadActiveCalibrationOverrides().catch(() => null);
  const activeProfile = applyWeightOverrides(baseProfile, overrides);
  const candidates: string[] = [];
  for (const t of activeProfile.topics) {
    for (const kw of t.keywords) {
      if (/^[A-Za-z0-9\s-]+$/.test(kw) && kw.length >= 4) {
        candidates.push(kw);
        break;
      }
    }
  }
  for (const kw of activeProfile.focalTaxa.keywords.slice(0, 4)) {
    if (/^[A-Za-z0-9\s-]+$/.test(kw) && kw.length >= 4) candidates.push(kw);
  }
  const extra = ["rediploidization", "sex chromosome", "transposable element", "cis-regulatory", "pangenome", "supergene"];
  return sanitizeKeywords([...candidates, ...extra]).slice(0, 18);
}

async function resolveIssnsByGroup(group: DomainBackfillGroup): Promise<{
  issns: string[];
  issnNameMap: Map<string, string>;
  groupCounts: Record<DomainBackfillGroup, number>;
}> {
  const builtin = getBuiltinJournalIssnsByGroup();
  const customRows = await sql<{ name: string; issn: string | null }[]>`
    SELECT j.name, j.issn
    FROM evobio_custom_journals j
    LEFT JOIN sources s ON s.id = j.source_id
    WHERE j.issn IS NOT NULL AND coalesce(s.enabled, true) = true`;

  const issnNameMap = new Map<string, string>();
  for (const [issn, name] of Object.entries(ISSN_JOURNAL_NAMES)) issnNameMap.set(issn, name);
  for (const r of Object.values(RSS_JOURNAL_ISSNS)) issnNameMap.set(r.issn, r.name);

  const customIssns: string[] = [];
  for (const r of customRows) {
    const norm = normalizeIssn(r.issn);
    if (!norm) continue;
    customIssns.push(norm);
    if (!issnNameMap.has(norm)) issnNameMap.set(norm, r.name);
  }
  const uniqueCustom = [...new Set(customIssns)];
  const allSet = new Set<string>([
    ...builtin.evolution,
    ...builtin.genomics_bioinfo,
    ...builtin.fish_aquaculture,
    ...builtin.genetics_evodevo,
    ...builtin.general_flagship,
    ...uniqueCustom,
  ]);
  const groupCounts: Record<DomainBackfillGroup, number> = {
    all: allSet.size,
    evolution: builtin.evolution.length,
    genomics_bioinfo: builtin.genomics_bioinfo.length,
    fish_aquaculture: builtin.fish_aquaculture.length,
    genetics_evodevo: builtin.genetics_evodevo.length,
    general_flagship: builtin.general_flagship.length,
    custom: uniqueCustom.length,
  };
  const issns = group === "all"
    ? [...allSet]
    : group === "custom"
      ? uniqueCustom
      : builtin[group];
  return { issns, issnNameMap, groupCounts };
}

export async function getDomainBackfillDefaults(): Promise<{
  defaultKeywords: string[];
  groupCounts: Record<DomainBackfillGroup, number>;
  totalTrackedIssns: number;
  currentJob: DomainBackfillJob | null;
}> {
  const [defaultKeywords, resolved] = await Promise.all([
    buildDefaultDomainKeywords(),
    resolveIssnsByGroup("all"),
  ]);
  return {
    defaultKeywords,
    groupCounts: resolved.groupCounts,
    totalTrackedIssns: resolved.issns.length,
    currentJob: activeDomainJob,
  };
}

async function runDomainHistoryBackfill(
  opts: {
    startYear: number;
    endYear: number;
    keywords: string[];
    journalGroup: DomainBackfillGroup;
    perYear: number;
    sort: "cited" | "date";
  },
  job: DomainBackfillJob,
): Promise<DomainBackfillResult> {
  const { issns, issnNameMap } = await resolveIssnsByGroup(opts.journalGroup);
  if (issns.length === 0) {
    return {
      ok: false,
      startYear: opts.startYear,
      endYear: opts.endYear,
      journalCount: 0,
      keywordsUsed: opts.keywords,
      fetched: 0,
      created: 0,
      reused: 0,
      byYear: {},
      trendsUpdated: false,
      error: "所选期刊分组中没有可用的 ISSN。",
    };
  }
  const kwClause = opts.keywords.map((k) => (k.includes(" ") ? `"${k}"` : k)).join(" OR ");
  const issnChunks: string[][] = [];
  for (let i = 0; i < issns.length; i += 16) issnChunks.push(issns.slice(i, i + 16));
  const sortExpr = opts.sort === "date" ? "P_PDATE_D desc" : "CITED desc";
  const headers = scholarlyHeaders();

  const allCandidates: BackfillPaperCandidate[] = [];
  const seenKeys = new Set<string>();
  const byYear: Record<string, number> = {};

  for (let yr = opts.endYear; yr >= opts.startYear; yr--) {
    job.phase = `正在按关键词检索 ${yr} 年（${issns.length} 本期刊，已收集 ${allCandidates.length} 篇）...`;
    let yearCount = 0;
    for (const chunk of issnChunks) {
      if (yearCount >= opts.perYear) break;
      const issnExpr = chunk.map((i) => `ISSN:"${i}"`).join(" OR ");
      const fullQuery = encodeURIComponent(`(${issnExpr}) AND (${kwClause}) AND FIRST_PDATE:[${yr}-01-01 TO ${yr}-12-31]`);
      let cursorMark = "*";
      const remaining = opts.perYear - yearCount;
      const maxPages = Math.min(4, Math.ceil(remaining / 50) + 1);
      for (let page = 0; page < maxPages && yearCount < opts.perYear; page++) {
        const pageSize = Math.min(100, opts.perYear - yearCount);
        let json: { nextCursorMark?: string; resultList?: { result?: Array<Record<string, unknown>> } };
        try {
          const res = await guardedFetch(
            `https://www.ebi.ac.uk/europepmc/webservices/rest/search?query=${fullQuery}&resultType=core&pageSize=${pageSize}&cursorMark=${encodeURIComponent(cursorMark)}&sort=${encodeURIComponent(sortExpr)}&format=json`,
            { headers, route: "direct-first", timeoutMs: 12_000, maxBytes: 6 * 1024 * 1024 },
          );
          if (res.status < 200 || res.status >= 300) break;
          json = JSON.parse(res.text()) as typeof json;
        } catch {
          break;
        }
        const rows = json.resultList?.result ?? [];
        if (rows.length === 0) break;
        for (const hit of rows) {
          if (yearCount >= opts.perYear) break;
          const title = typeof hit.title === "string" ? stripJatsXml(hit.title) : "";
          if (!title) continue;
          const doi = typeof hit.doi === "string" ? extractCleanDoi(hit.doi) : null;
          const pmid = typeof hit.pmid === "string" && hit.pmid.trim() ? hit.pmid.trim() : null;
          const url = doi ? `https://doi.org/${doi}` : (pmid ? `https://pubmed.ncbi.nlm.nih.gov/${pmid}/` : "");
          if (!url) continue;
          const key = doi ? `doi:${doi}` : `url:${url.toLowerCase()}`;
          if (seenKeys.has(key)) continue;
          seenKeys.add(key);
          const pubDate = typeof hit.firstPublicationDate === "string" && /^\d{4}-\d{2}-\d{2}/.test(hit.firstPublicationDate)
            ? hit.firstPublicationDate.slice(0, 10)
            : `${yr}-01-01`;
          const abs = typeof hit.abstractText === "string" ? stripJatsXml(hit.abstractText) : null;
          const authors = typeof hit.authorString === "string" ? hit.authorString.trim() : null;
          const citedByCount = Number(hit.citedByCount ?? 0) || 0;
          const hitIssn = typeof hit.journalInfo === "object" && hit.journalInfo !== null
            ? normalizeIssn(String((hit.journalInfo as { journal?: { issn?: string; essn?: string } }).journal?.issn ?? (hit.journalInfo as { journal?: { essn?: string } }).journal?.essn ?? ""))
            : null;
          const rawJournalTitle = typeof hit.journalTitle === "string" && hit.journalTitle.trim()
            ? hit.journalTitle.trim()
            : (hitIssn ? issnNameMap.get(hitIssn) ?? null : null);
          allCandidates.push({
            title,
            doi,
            pmid,
            url,
            authors: authors || null,
            abstractText: abs || null,
            publishedDate: pubDate,
            citedByCount,
            journalName: rawJournalTitle,
          });
          yearCount++;
        }
        const nextCursor = json.nextCursorMark;
        if (!nextCursor || nextCursor === cursorMark) break;
        cursorMark = nextCursor;
      }
    }
    byYear[String(yr)] = yearCount;
  }

  job.phase = `已拉取 ${allCandidates.length} 篇早期领域文献，正在写入本地库...`;
  const baseProfile = loadPersonalProfile(REPO_ROOT);
  const overrides = await loadActiveCalibrationOverrides().catch(() => null);
  const activeProfile = applyWeightOverrides(baseProfile, overrides);
  const indexedDate = new Date().toISOString().slice(0, 10);
  let created = 0;
  let reused = 0;

  for (let i = 0; i < allCandidates.length; i++) {
    const item = allCandidates[i]!;
    if ((i + 1) % 25 === 0 || i === allCandidates.length - 1) {
      job.phase = `正在写入本地库（${i + 1}/${allCandidates.length} 篇）...`;
    }
    try {
      const title = item.title.slice(0, 800);
      const journalLabel = (item.journalName || "学术期刊").slice(0, 140);
      const headerLines = [
        item.authors ? `Authors: ${item.authors}` : null,
        `Journal: ${journalLabel}`,
        item.publishedDate ? `Date: ${item.publishedDate}` : null,
        item.citedByCount > 0 ? `Cited by: ${item.citedByCount}` : null,
        item.doi ? `DOI: ${item.doi}` : null,
      ].filter(Boolean);
      const bodyText = item.abstractText
        ? `${item.abstractText}\n\n---\n${headerLines.join(" | ")}`
        : `Title: ${title}\n${headerLines.join("\n")}`;
      const pubDate = parsePubDate(item.publishedDate);
      const upsertRes = await upsertMaterial({
        sourceId: "external-pubmed",
        url: item.url,
        title,
        identityKey: item.doi ? `doi:${item.doi}` : undefined,
        author: item.authors,
        language: /[\u4e00-\u9fff]/.test(title) ? "zh" : "en",
        publishedAt: pubDate,
        publicationTime: item.publishedDate,
        excerpt: (item.abstractText || headerLines.join(" · ")).slice(0, 1000),
        bodyText,
        bodyStatus: "ok",
        via: "evobio-domain-backfill",
        backfill: "domain-backfill",
        raw: {
          doi: item.doi,
          pmid: item.pmid,
          journal: journalLabel,
          citedByCount: item.citedByCount,
          backfill: true,
        },
      });
      const articleId = upsertRes.articleId;

      await sql`
        INSERT INTO editorial_overrides (article_id, fields, visibility, reason, version, updated_by, updated_at)
        VALUES (
          ${articleId},
          ${sql.json({
            title,
            summary: (item.abstractText || headerLines.join(" · ")).slice(0, 600),
            relevance: "relevant",
            tags: [journalLabel.slice(0, 32), "领域早期回填"],
          } as never)},
          'public',
          'evobio-domain-backfill',
          1,
          'evobio',
          now()
        )
        ON CONFLICT (article_id) DO NOTHING`;
      await publishArticle(articleId);

      const fp = titleFingerprint(title);
      const evidenceScope = item.abstractText && item.abstractText.length >= 60 ? "abstract" : "title_only";
      await sql`
        INSERT INTO evobio_paper_metadata (
          article_id, doi, pmid, journal, version_status, is_preprint,
          published_doi, title_fingerprint, online_date, indexed_date, first_seen_at, evidence_scope, updated_at
        )
        VALUES (
          ${articleId}, ${item.doi}, ${item.pmid}, ${journalLabel}, 'published', false,
          ${item.doi}, ${fp}, ${item.publishedDate}, ${indexedDate}, now(), ${evidenceScope}, now()
        )
        ON CONFLICT (article_id) DO UPDATE SET
          doi = COALESCE(EXCLUDED.doi, evobio_paper_metadata.doi),
          pmid = COALESCE(EXCLUDED.pmid, evobio_paper_metadata.pmid),
          journal = COALESCE(EXCLUDED.journal, evobio_paper_metadata.journal),
          online_date = COALESCE(EXCLUDED.online_date, evobio_paper_metadata.online_date),
          updated_at = now()`;

      if (item.citedByCount > 0) {
        await sql`
          INSERT INTO evobio_paper_enrichment (article_id, cited_by_count, updated_at)
          VALUES (${articleId}, ${item.citedByCount}, now())
          ON CONFLICT (article_id) DO UPDATE SET
            cited_by_count = GREATEST(coalesce(evobio_paper_enrichment.cited_by_count, 0), EXCLUDED.cited_by_count),
            updated_at = now()`;
      }

      try {
        const rel = scorePersonalRelevance(
          {
            title,
            text: item.abstractText || title,
            category: null,
            tags: [journalLabel],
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
            ${rel.crossDomainBridge}, ${`领域早期回填（${journalLabel}）`}, ${rel.profileVersion}, now()
          )
          ON CONFLICT (article_id) DO NOTHING`;
      } catch (err) {
        console.warn("[evobio.domain-backfill] relevance write failed:", articleId, err instanceof Error ? err.message : err);
      }

      if (upsertRes.created) created++;
      else reused++;
    } catch {
      // Skip individual failed record and continue.
    }
  }

  let trendsUpdated = false;
  if (created > 0) {
    void recomputeResearchTrends().catch(() => {});
    trendsUpdated = true;
  }

  return {
    ok: true,
    startYear: opts.startYear,
    endYear: opts.endYear,
    journalCount: issns.length,
    keywordsUsed: opts.keywords,
    fetched: allCandidates.length,
    created,
    reused,
    byYear,
    trendsUpdated,
  };
}

export async function startDomainHistoryBackfillAsync(input?: {
  startYear?: number;
  endYear?: number;
  keywords?: string[];
  journalGroup?: string;
  perYear?: number;
  sort?: string;
}): Promise<{ ok: boolean; job?: DomainBackfillJob; error?: string }> {
  if (activeDomainJob && activeDomainJob.status === "running") {
    return { ok: true, job: activeDomainJob };
  }
  const currentYear = new Date().getUTCFullYear();
  const rawStart = Math.floor(Number(input?.startYear ?? currentYear - 7));
  const startYear = Math.max(2000, Math.min(Number.isFinite(rawStart) ? rawStart : currentYear - 7, currentYear));
  const rawEnd = Math.floor(Number(input?.endYear ?? currentYear - 1));
  const endYear = Math.max(startYear, Math.min(Number.isFinite(rawEnd) ? rawEnd : currentYear - 1, currentYear));
  const rawPerYear = Math.floor(Number(input?.perYear ?? 120));
  const perYear = Math.max(20, Math.min(Number.isFinite(rawPerYear) ? rawPerYear : 120, 400));
  const validGroups = new Set<DomainBackfillGroup>([
    "all", "evolution", "genomics_bioinfo", "fish_aquaculture", "genetics_evodevo", "general_flagship", "custom",
  ]);
  const journalGroup: DomainBackfillGroup = input?.journalGroup && validGroups.has(input.journalGroup as DomainBackfillGroup)
    ? (input.journalGroup as DomainBackfillGroup)
    : "all";
  const sort: "cited" | "date" = input?.sort === "date" ? "date" : "cited";
  let keywords = sanitizeKeywords(input?.keywords);
  if (keywords.length === 0) keywords = await buildDefaultDomainKeywords();
  if (keywords.length === 0) return { ok: false, error: "请至少提供一个英文领域关键词。" };

  const job: DomainBackfillJob = {
    status: "running",
    phase: `已启动 ${startYear}–${endYear} 年领域关键词回填...`,
    startedAt: new Date().toISOString(),
    finishedAt: null,
    result: null,
    error: null,
  };
  activeDomainJob = job;

  void runDomainHistoryBackfill({ startYear, endYear, keywords, journalGroup, perYear, sort }, job)
    .then((result) => {
      job.result = result;
      job.status = result.ok ? "done" : "error";
      job.error = result.ok ? null : (result.error ?? "domain_backfill_failed");
      job.phase = result.ok ? "早期文献回填完成" : `回填失败：${job.error}`;
      job.finishedAt = new Date().toISOString();
    })
    .catch((err) => {
      job.status = "error";
      job.error = err instanceof Error ? err.message.slice(0, 220) : String(err);
      job.phase = `回填异常：${job.error}`;
      job.finishedAt = new Date().toISOString();
    });

  return { ok: true, job };
}
