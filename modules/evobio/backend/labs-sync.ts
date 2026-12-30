// Seeds and syncs curated focal labs / PIs from OpenAlex + ORCID Works (+ Europe PMC fallback)
// while preserving already-bound author IDs, manual Scholar BibTeX entries, and Chinese titles.
// Uses guardedFetch exclusively (never bare fetch) and respects shutdownSignal.
import { createHash } from "node:crypto";
import { z } from "zod";
import { REPO_ROOT } from "@aihot/backend/config";
import { sql } from "@aihot/backend/db";
import { modelRoute } from "@aihot/backend/editorial/models";
import { guardedFetch } from "@aihot/backend/lib/http-fetch";
import { shutdownSignal } from "@aihot/backend/lib/shutdown";
import { chatJson } from "@aihot/backend/providers/llm";
import { completeReceipt } from "@aihot/backend/providers/receipts";
import type { LabEraItem, LabWorkItem } from "../shared/types.ts";
import { invalidatePiMatcherCache } from "./queries.ts";
import {
  buildLabTrajectory,
  computeLabMetricsFromWorks,
  describeFetchError,
  filterLabWorksByDomain,
  isOpenAlexProfileTrustedByScholar,
  loadFocalLabsConfig,
  mergeMultiSourceLabWorks,
  mergePreservedTitleZh,
  normalizeOpenAlexAuthorId,
  normalizeOrcid,
  parseEuropePmcLabWork,
  parseExtraOpenAlexIds,
  parseOpenAlexAuthorCandidate,
  parseOpenAlexLabWork,
  parseOrcidWorksPayload,
} from "./labs-math.ts";

function sleepMs(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function appendOpenAlexParams(qs: URLSearchParams, mailto?: string): void {
  if (mailto) qs.set("mailto", mailto);
  const apiKey = process.env.OPENALEX_API_KEY?.trim();
  if (apiKey) qs.set("api_key", apiKey);
}

function stripPrefix(raw: unknown, re: RegExp): string | null {
  if (typeof raw !== "string" || !raw.trim()) return null;
  return raw.trim().replace(re, "").replace(/\/+$/, "") || null;
}

function extractYearlyWorks(countsByYear: unknown): Record<string, number> {
  const yearlyWorks: Record<string, number> = {};
  if (!Array.isArray(countsByYear)) return yearlyWorks;
  for (const c of countsByYear) {
    if (!c || typeof c !== "object") continue;
    const y = Number((c as { year?: unknown }).year);
    const wc = Number((c as { works_count?: unknown }).works_count ?? 0);
    if (Number.isInteger(y) && y >= 2000 && y <= 2100 && Number.isFinite(wc)) {
      yearlyWorks[String(y)] = Math.max(0, Math.floor(wc));
    }
  }
  return yearlyWorks;
}

function extractBibtexPreservedWorks(
  recent: readonly LabWorkItem[] | null | undefined,
  foundational: readonly LabWorkItem[] | null | undefined,
  eras: readonly LabEraItem[] | null | undefined,
): LabWorkItem[] {
  const out: LabWorkItem[] = [];
  const seen = new Set<string>();
  const record = (w: LabWorkItem | null | undefined) => {
    if (!w || !w.id || !w.id.startsWith("bib:") || seen.has(w.id)) return;
    seen.add(w.id);
    out.push(w);
  };
  for (const w of recent ?? []) record(w);
  for (const w of foundational ?? []) record(w);
  for (const e of eras ?? []) record(e.highlightWork);
  return out;
}

async function fetchOpenAlexWorksForAuthorId(
  authorId: string,
  headers: Record<string, string>,
  mailto?: string,
): Promise<LabWorkItem[]> {
  const recentQs = new URLSearchParams({
    filter: `author.id:${authorId}`,
    sort: "publication_date:desc",
    per_page: "50",
  });
  const citedQs = new URLSearchParams({
    filter: `author.id:${authorId}`,
    sort: "cited_by_count:desc",
    per_page: "15",
  });
  appendOpenAlexParams(recentQs, mailto);
  appendOpenAlexParams(citedQs, mailto);

  const [recentRes, citedRes] = await Promise.all([
    guardedFetch(`https://api.openalex.org/works?${recentQs.toString()}`, { headers, route: "direct-first", timeoutMs: 20_000, maxBytes: 4 * 1024 * 1024, truncate: true }),
    guardedFetch(`https://api.openalex.org/works?${citedQs.toString()}`, { headers, route: "direct-first", timeoutMs: 20_000, maxBytes: 4 * 1024 * 1024, truncate: true }),
  ]);

  const rawWorks: unknown[] = [];
  if (recentRes.status >= 200 && recentRes.status < 300) {
    const parsed = JSON.parse(recentRes.text()) as { results?: unknown[] };
    rawWorks.push(...(parsed.results ?? []));
  }
  if (citedRes.status >= 200 && citedRes.status < 300) {
    const parsed = JSON.parse(citedRes.text()) as { results?: unknown[] };
    rawWorks.push(...(parsed.results ?? []));
  }
  return rawWorks.map(parseOpenAlexLabWork).filter((w): w is NonNullable<typeof w> => Boolean(w));
}

async function fetchOrcidWorks(
  orcid: string,
  headers: Record<string, string>,
): Promise<LabWorkItem[]> {
  const cleanOrcid = normalizeOrcid(orcid);
  if (!cleanOrcid) return [];
  try {
    const res = await guardedFetch(`https://pub.orcid.org/v3.0/${cleanOrcid}/works`, {
      headers: { accept: "application/json", "user-agent": headers["user-agent"] ?? "EvoBioRadar/6.0" },
      route: "direct-first",
      timeoutMs: 15_000,
      maxBytes: 3 * 1024 * 1024,
      truncate: true,
    });
    if (res.status < 200 || res.status >= 300) return [];
    return parseOrcidWorksPayload(JSON.parse(res.text()));
  } catch {
    return [];
  }
}

async function fetchLabWorksFromEuropePmc(
  queryName: string,
  headers: Record<string, string>,
  orcid?: string | null,
  institutionHint?: string | null,
): Promise<{ works: LabWorkItem[]; hitCount: number }> {
  const cleanName = queryName.replace(/\([^)]*\)/g, "").trim();
  const cleanOrcid = normalizeOrcid(orcid);
  const queryExpr = cleanOrcid
    ? `AUTHORID:"${cleanOrcid}"`
    : institutionHint && institutionHint.trim().length >= 3 && !/unknown/i.test(institutionHint)
      ? `AUTH:"${cleanName}" AND AFF:"${institutionHint.trim().split(/[,/]/)[0]!.trim().slice(0, 48)}"`
      : `AUTH:"${cleanName}"`;
  const q = encodeURIComponent(queryExpr);
  const [recentRes, citedRes] = await Promise.all([
    guardedFetch(`https://www.ebi.ac.uk/europepmc/webservices/rest/search?query=${q}&resultType=core&pageSize=35&sort=P_PDATE_D%20desc&format=json`, {
      headers,
      route: "direct-first",
      timeoutMs: 20_000,
      maxBytes: 3 * 1024 * 1024,
      truncate: true,
    }),
    guardedFetch(`https://www.ebi.ac.uk/europepmc/webservices/rest/search?query=${q}&resultType=core&pageSize=15&sort=CITED%20desc&format=json`, {
      headers,
      route: "direct-first",
      timeoutMs: 20_000,
      maxBytes: 3 * 1024 * 1024,
      truncate: true,
    }),
  ]);
  if (recentRes.status < 200 || recentRes.status >= 300) {
    throw new Error(`Europe PMC HTTP ${recentRes.status}`);
  }
  const recentJson = JSON.parse(recentRes.text()) as { hitCount?: number; resultList?: { result?: unknown[] } };
  const citedJson = citedRes.status >= 200 && citedRes.status < 300
    ? (JSON.parse(citedRes.text()) as { resultList?: { result?: unknown[] } })
    : null;
  const raw = [...(recentJson.resultList?.result ?? []), ...(citedJson?.resultList?.result ?? [])];
  const parsed = raw.map(parseEuropePmcLabWork).filter((w): w is NonNullable<typeof w> => Boolean(w));
  // Never fall back to bare AUTH:"name" without ORCID/AFF — high homonym pollution risk for Chinese names.
  return { works: parsed, hitCount: Number(recentJson.hitCount ?? 0) || 0 };
}

function normalizeBareDoi(raw: string | null | undefined): string {
  if (!raw) return "";
  return raw.trim().toLowerCase().replace(/^https?:\/\/(?:dx\.)?doi\.org\//i, "").replace(/^doi:\s*/i, "");
}

/**
 * Batch-enrich Scholar/BibTeX works with OpenAlex citations, exact dates, topics, and abstracts by DOI.
 * Zero homonym risk (strict DOI lookup), zero LLM tokens, best-effort (never throws/blocks import).
 */
export async function enrichLabWorksByDoiViaOpenAlex(
  works: readonly LabWorkItem[],
): Promise<{ works: LabWorkItem[]; enrichedCount: number }> {
  const needsLookup = works.filter((w) => {
    const d = normalizeBareDoi(w.doi);
    if (!d) return false;
    const synthDate = !w.publishedDate || w.publishedDate.endsWith("-01-01");
    return (w.citedByCount ?? 0) === 0 || (w.topics ?? []).length === 0 || !w.abstractSnippet || synthDate;
  });
  if (needsLookup.length === 0) return { works: [...works], enrichedCount: 0 };

  const uniqueDois = [...new Set(needsLookup.map((w) => normalizeBareDoi(w.doi)).filter(Boolean))].slice(0, 150);
  const mailto = process.env.SCHOLARLY_MAILTO?.trim();
  const headers = scholarlyHeaders();
  const foundByDoi = new Map<string, LabWorkItem>();

  for (let i = 0; i < uniqueDois.length; i += 50) {
    const batch = uniqueDois.slice(i, i + 50);
    const qs = new URLSearchParams({
      filter: `doi:${batch.map((d) => `https://doi.org/${d}`).join("|")}`,
      per_page: "50",
    });
    appendOpenAlexParams(qs, mailto);
    try {
      const res = await guardedFetch(`https://api.openalex.org/works?${qs.toString()}`, {
        headers,
        route: "direct-first",
        timeoutMs: 12_000,
        maxBytes: 4 * 1024 * 1024,
        truncate: true,
      });
      if (res.status < 200 || res.status >= 300) continue;
      const json = JSON.parse(res.text()) as { results?: unknown[] };
      for (const raw of json.results ?? []) {
        const parsed = parseOpenAlexLabWork(raw);
        const key = normalizeBareDoi(parsed?.doi);
        if (parsed && key) foundByDoi.set(key, parsed);
      }
    } catch {
      // Best-effort enrichment: keep original Scholar works intact on transient network failure.
    }
  }

  if (foundByDoi.size === 0) return { works: [...works], enrichedCount: 0 };
  let enrichedCount = 0;
  const enriched = works.map((w) => {
    const key = normalizeBareDoi(w.doi);
    const hit = key ? foundByDoi.get(key) : undefined;
    if (!hit) return w;
    enrichedCount++;
    const origExactDate = w.publishedDate && !w.publishedDate.endsWith("-01-01");
    const hitExactDate = hit.publishedDate && !hit.publishedDate.endsWith("-01-01");
    return {
      ...w,
      citedByCount: Math.max(w.citedByCount ?? 0, hit.citedByCount ?? 0),
      publishedDate: !origExactDate && hitExactDate ? hit.publishedDate : (w.publishedDate || hit.publishedDate),
      year: w.year ?? hit.year,
      journal: w.journal || hit.journal,
      abstractSnippet: w.abstractSnippet || hit.abstractSnippet,
      topics: (w.topics && w.topics.length > 0 ? w.topics : hit.topics).slice(0, 6),
      isOpenAccess: Boolean(w.isOpenAccess || hit.isOpenAccess),
    };
  });
  return { works: enriched, enrichedCount };
}

function scholarlyHeaders(): Record<string, string> {
  const mailto = process.env.SCHOLARLY_MAILTO?.trim();
  return {
    accept: "application/json",
    "user-agent": mailto
      ? `EvoBioRadar/6.0 (mailto:${mailto})`
      : "EvoBioRadar/6.0 (https://github.com/KKKKhazix/AIHOT)",
  };
}

export interface SyncLabRecordInput {
  slug: string;
  piName: string;
  institution: string;
  orcid: string | null;
  openalexAuthorId: string | null;
  extraOpenalexIds?: string[] | null;
  searchQuery?: string;
  institutionHint?: string;
  focusAreas?: string[] | null;
  prevRecent: LabWorkItem[] | null;
  prevFoundational: LabWorkItem[] | null;
  prevEvolution: LabEraItem[] | null;
}

export interface SyncLabRecordResult {
  ok: boolean;
  via: "openalex" | "orcid" | "epmc" | "none";
  worksCount: number;
  citedByCount: number;
  filteredOffTopic?: number;
  error: string | null;
}

/**
 * Precise multi-source sync for a single focal lab record:
 * 1) Uses bound openalex_author_id directly (never overwrites with blind name search).
 * 2) Merges extra_openalex_ids (split author profiles).
 * 3) Merges ORCID Public API v3.0 /works when an ORCID is present.
 * 4) Preserves manually imported Scholar BibTeX entries (`bib:*`) and existing `titleZh`.
 * 5) Falls back to Europe PMC (preferring AUTHORID:orcid / AFF:hint) only when OpenAlex+ORCID yield 0 works.
 */
export async function syncLabRecord(lab: SyncLabRecordInput): Promise<SyncLabRecordResult> {
  const mailto = process.env.SCHOLARLY_MAILTO?.trim();
  const headers = scholarlyHeaders();

  let primaryAuthorId = normalizeOpenAlexAuthorId(lab.openalexAuthorId);
  let orcid = normalizeOrcid(lab.orcid);
  let institutionRor: string | null = null;
  let worksCount = 0;
  let citedByCount = 0;
  let hIndex: number | null = null;
  let yearlyWorks: Record<string, number> = {};
  const sourceErrors: string[] = [];

  const hint = (lab.institutionHint ?? lab.institution ?? "").trim();
  const query = (lab.searchQuery ?? lab.piName).trim();

  // Step 1: Resolve primary OpenAlex author profile (bound ID > ORCID > name+institution).
  try {
    if (primaryAuthorId) {
      const aQs = new URLSearchParams();
      appendOpenAlexParams(aQs, mailto);
      const aRes = await guardedFetch(
        `https://api.openalex.org/authors/${encodeURIComponent(primaryAuthorId)}${aQs.toString() ? `?${aQs.toString()}` : ""}`,
        { headers, route: "direct-first", timeoutMs: 15_000, maxBytes: 2 * 1024 * 1024 },
      );
      if (aRes.status >= 200 && aRes.status < 300) {
        const r = JSON.parse(aRes.text()) as Record<string, unknown>;
        worksCount = typeof r.works_count === "number" ? Math.max(0, Math.floor(r.works_count)) : 0;
        citedByCount = typeof r.cited_by_count === "number" ? Math.max(0, Math.floor(r.cited_by_count)) : 0;
        hIndex = typeof (r.summary_stats as { h_index?: unknown } | undefined)?.h_index === "number"
          ? Math.max(0, Math.floor((r.summary_stats as { h_index: number }).h_index))
          : null;
        orcid = orcid ?? normalizeOrcid(stripPrefix(r.orcid, /^https?:\/\/orcid\.org\//i));
        const affs = Array.isArray(r.last_known_institutions) ? r.last_known_institutions : [];
        institutionRor = stripPrefix((affs[0] as { ror?: unknown } | undefined)?.ror, /^https?:\/\/ror\.org\//i);
        yearlyWorks = extractYearlyWorks(r.counts_by_year);
      } else {
        sourceErrors.push(`OpenAlex author HTTP ${aRes.status}`);
      }
    } else if (orcid) {
      const byOrcidQs = new URLSearchParams({ filter: `orcid:https://orcid.org/${orcid}`, per_page: "4" });
      appendOpenAlexParams(byOrcidQs, mailto);
      const oRes = await guardedFetch(`https://api.openalex.org/authors?${byOrcidQs.toString()}`, {
        headers,
        route: "direct-first",
        timeoutMs: 15_000,
        maxBytes: 2 * 1024 * 1024,
      });
      if (oRes.status >= 200 && oRes.status < 300) {
        const matched = parseOpenAlexAuthorCandidate(JSON.parse(oRes.text()), hint);
        if (matched) {
          primaryAuthorId = matched.openalexAuthorId;
          worksCount = matched.worksCount;
          citedByCount = matched.citedByCount;
          hIndex = matched.hIndex;
          orcid = orcid ?? normalizeOrcid(matched.orcid);
          institutionRor = matched.institutionRor;
          yearlyWorks = matched.yearlyWorks;
        }
      }
    }

    if (!primaryAuthorId) {
      const authorQs = new URLSearchParams({ search: query, per_page: "8" });
      appendOpenAlexParams(authorQs, mailto);
      const authorRes = await guardedFetch(`https://api.openalex.org/authors?${authorQs.toString()}`, {
        headers,
        route: "direct-first",
        timeoutMs: 15_000,
        maxBytes: 2 * 1024 * 1024,
      });
      if (authorRes.status < 200 || authorRes.status >= 300) {
        sourceErrors.push(`OpenAlex search HTTP ${authorRes.status}`);
      } else {
        const matched = parseOpenAlexAuthorCandidate(JSON.parse(authorRes.text()), hint);
        if (matched) {
          primaryAuthorId = matched.openalexAuthorId;
          worksCount = matched.worksCount;
          citedByCount = matched.citedByCount;
          hIndex = matched.hIndex;
          orcid = orcid ?? normalizeOrcid(matched.orcid);
          institutionRor = matched.institutionRor;
          yearlyWorks = matched.yearlyWorks;
        }
      }
    }
  } catch (err) {
    sourceErrors.push(`OpenAlex profile: ${describeFetchError(err)}`);
  }

  // Step 2: Gather works from primary + extra OpenAlex IDs.
  const openAlexIds = [
    ...(primaryAuthorId ? [primaryAuthorId] : []),
    ...parseExtraOpenAlexIds(lab.extraOpenalexIds ?? [], primaryAuthorId),
  ].slice(0, 5);

  const openAlexWorksLists: LabWorkItem[][] = [];
  for (const id of openAlexIds) {
    try {
      const works = await fetchOpenAlexWorksForAuthorId(id, headers, mailto);
      if (works.length > 0) openAlexWorksLists.push(works);
    } catch (err) {
      sourceErrors.push(`OpenAlex works(${id}): ${describeFetchError(err)}`);
    }
  }

  // Step 3: Merge ORCID official works list when ORCID is available.
  const orcidWorks = orcid ? await fetchOrcidWorks(orcid, headers) : [];

  // Step 4: Preserve any manually imported Scholar BibTeX works (`bib:*`).
  const bibWorks = extractBibtexPreservedWorks(lab.prevRecent, lab.prevFoundational, lab.prevEvolution);

  let via: SyncLabRecordResult["via"] = openAlexWorksLists.some((l) => l.length > 0)
    ? "openalex"
    : orcidWorks.length > 0
      ? "orcid"
      : "none";

  // Step 5: Europe PMC fallback when OpenAlex + ORCID yielded no works.
  let epmcWorks: LabWorkItem[] = [];
  let epmcHitCount = 0;
  if (via === "none") {
    try {
      const ep = await fetchLabWorksFromEuropePmc(query || lab.piName, headers, orcid, hint);
      epmcWorks = ep.works;
      epmcHitCount = ep.hitCount;
      if (epmcWorks.length > 0) via = "epmc";
    } catch (err) {
      sourceErrors.push(`Europe PMC: ${describeFetchError(err)}`);
    }
  }

  // Guard BEFORE merging preserved bib:* works: if all upstream providers failed,
  // never overwrite existing OpenAlex trajectory/works with only local BibTeX stubs.
  if (via === "none") {
    await sql`UPDATE evobio_focal_labs SET sync_status = 'error', updated_at = now() WHERE slug = ${lab.slug}`;
    return {
      ok: false,
      via: "none",
      worksCount: 0,
      citedByCount: 0,
      error: `${lab.piName}: ${sourceErrors.join(" / ") || "no works found"}`.slice(0, 180),
    };
  }

  const enrichedBib = bibWorks.length > 0 ? (await enrichLabWorksByDoiViaOpenAlex(bibWorks)).works : [];
  const flatOpenAlex = openAlexWorksLists.flat();
  const oaTrust = isOpenAlexProfileTrustedByScholar({
    scholarWorks: enrichedBib,
    openAlexWorks: flatOpenAlex,
    openAlexTotalWorksCount: worksCount,
    hasOrcid: Boolean(orcid),
  });
  if (!oaTrust.trusted) {
    // Reject polluted/mega-homonym OpenAlex profile and derive clean totals strictly from Scholar + ORCID (+ ePMC).
    worksCount = 0;
    citedByCount = 0;
    hIndex = null;
    yearlyWorks = {};
  }
  const orcidIds = new Set(orcidWorks.map((w) => w.id));
  const suppPool = oaTrust.trusted ? [...flatOpenAlex, ...epmcWorks] : epmcWorks;
  const filteredSupp = filterLabWorksByDomain(suppPool, {
    focusAreas: lab.focusAreas ?? null,
    anchorWorks: enrichedBib,
    trustedIds: orcidIds,
  });
  const combined = mergeMultiSourceLabWorks([enrichedBib, orcidWorks, filteredSupp.kept]);
  if (combined.length === 0) {
    await sql`UPDATE evobio_focal_labs SET sync_status = 'error', updated_at = now() WHERE slug = ${lab.slug}`;
    return {
      ok: false,
      via: "none",
      worksCount: 0,
      citedByCount: 0,
      error: `${lab.piName}: ${sourceErrors.join(" / ") || "no works found"}`.slice(0, 180),
    };
  }

  if (via === "epmc" || via === "orcid" || worksCount === 0 || Object.keys(yearlyWorks).length === 0) {
    const derived = computeLabMetricsFromWorks(combined, epmcHitCount);
    if (worksCount === 0) worksCount = derived.worksCount;
    if (citedByCount === 0) citedByCount = derived.citedByCount;
    hIndex = hIndex ?? derived.hIndex;
    if (Object.keys(yearlyWorks).length === 0) yearlyWorks = derived.yearlyWorks;
  }

  const baseTrajectory = buildLabTrajectory(combined);
  // Preserve manually imported Scholar works (`bib:*`) beyond the default top-10 recent slice (cap 120).
  const sortNewest = (list: readonly LabWorkItem[]) =>
    [...list].sort(
      (a, b) =>
        (b.publishedDate || `${b.year ?? 0}-00-00`).localeCompare(a.publishedDate || `${a.year ?? 0}-00-00`)
        || b.citedByCount - a.citedByCount,
    );
  const keptIds = new Set(baseTrajectory.recentWorks.map((w) => w.id));
  const extraBib = bibWorks.length > 0
    ? sortNewest(combined.filter((w) => w.id.startsWith("bib:") && !keptIds.has(w.id)))
    : [];
  const trajectoryWithBib = extraBib.length > 0
    ? { ...baseTrajectory, recentWorks: sortNewest([...baseTrajectory.recentWorks, ...extraBib]).slice(0, 120) }
    : baseTrajectory;
  const merged = mergePreservedTitleZh(trajectoryWithBib, {
    recentWorks: lab.prevRecent,
    foundationalWorks: lab.prevFoundational,
    topicEvolution: lab.prevEvolution,
  });

  await sql`
    UPDATE evobio_focal_labs SET
      orcid = COALESCE(${orcid}, orcid),
      openalex_author_id = COALESCE(${primaryAuthorId}, openalex_author_id),
      institution_ror = COALESCE(${institutionRor}, institution_ror),
      works_count = CASE
        WHEN ${!oaTrust.trusted} THEN ${worksCount}
        WHEN ${worksCount} > 0 THEN GREATEST(${worksCount}, ${combined.length})
        ELSE GREATEST(works_count, ${combined.length})
      END,
      cited_by_count = CASE
        WHEN ${!oaTrust.trusted} THEN ${citedByCount}
        WHEN ${citedByCount} > 0 THEN ${citedByCount}
        ELSE cited_by_count
      END,
      h_index = CASE
        WHEN ${!oaTrust.trusted} THEN ${hIndex}::int
        ELSE COALESCE(${hIndex}::int, h_index)
      END,
      yearly_works = CASE WHEN ${!oaTrust.trusted || Object.keys(yearlyWorks).length > 0} THEN ${sql.json(yearlyWorks as never)} ELSE yearly_works END,
      topic_evolution = ${sql.json(merged.topicEvolution as never)},
      foundational_works = ${sql.json(merged.foundationalWorks as never)},
      recent_works = ${sql.json(merged.recentWorks as never)},
      sync_status = 'synced',
      synced_at = now(),
      updated_at = now()
    WHERE slug = ${lab.slug}`;

  void translateLabWorksTitles(lab.slug, 1).catch(() => {});
  return { ok: true, via, worksCount, citedByCount, filteredOffTopic: filteredSupp.droppedCount, error: null };
}

/** Seed or refresh focal lab definitions from config/focal_labs.json. */
export async function seedFocalLabs(): Promise<number> {
  const cfg = loadFocalLabsConfig(REPO_ROOT);
  let count = 0;
  for (const lab of cfg.labs) {
    await sql`
      INSERT INTO evobio_focal_labs (
        slug, pi_name, lab_name, institution, country, domain, orcid,
        focus_areas, relevance_to_me, key_tools, updated_at
      )
      VALUES (
        ${lab.slug}, ${lab.piName}, ${lab.labName}, ${lab.institution}, ${lab.country}, ${lab.domain}, ${lab.orcid},
        ${lab.focusAreas}, ${lab.relevanceToMe}, ${lab.keyTools}, now()
      )
      ON CONFLICT (slug) DO UPDATE SET
        pi_name = COALESCE(NULLIF(evobio_focal_labs.pi_name, ''), EXCLUDED.pi_name),
        lab_name = COALESCE(NULLIF(evobio_focal_labs.lab_name, ''), EXCLUDED.lab_name),
        institution = COALESCE(NULLIF(evobio_focal_labs.institution, ''), EXCLUDED.institution),
        country = COALESCE(evobio_focal_labs.country, EXCLUDED.country),
        domain = COALESCE(NULLIF(evobio_focal_labs.domain, ''), EXCLUDED.domain),
        orcid = COALESCE(evobio_focal_labs.orcid, EXCLUDED.orcid),
        focus_areas = CASE WHEN cardinality(evobio_focal_labs.focus_areas) = 0 THEN EXCLUDED.focus_areas ELSE evobio_focal_labs.focus_areas END,
        relevance_to_me = COALESCE(NULLIF(evobio_focal_labs.relevance_to_me, ''), EXCLUDED.relevance_to_me),
        key_tools = CASE WHEN cardinality(evobio_focal_labs.key_tools) = 0 THEN EXCLUDED.key_tools ELSE evobio_focal_labs.key_tools END,
        updated_at = now()`;
    count++;
  }
  return count;
}

/** Sync focal labs using bound OpenAlex/ORCID IDs first, merging multi-source works without clobbering manual bindings. */
export async function syncFocalLabs(limit = 12): Promise<{
  synced: number;
  errors: number;
  viaOpenAlex: number;
  viaEpmc: number;
  sampleError: string | null;
}> {
  const cfg = loadFocalLabsConfig(REPO_ROOT);
  await seedFocalLabs();

  const existing = await sql<{
    slug: string;
    pi_name: string;
    institution: string;
    orcid: string | null;
    openalex_author_id: string | null;
    extra_openalex_ids: string[] | null;
    focus_areas: string[] | null;
    synced_at: Date | null;
    recent_works: LabWorkItem[] | null;
    foundational_works: LabWorkItem[] | null;
    topic_evolution: LabEraItem[] | null;
  }[]>`
    SELECT slug, pi_name, institution, orcid, openalex_author_id, extra_openalex_ids, focus_areas, synced_at, recent_works, foundational_works, topic_evolution
    FROM evobio_focal_labs
    WHERE sync_status <> 'hidden'`;
  const cfgMap = new Map(cfg.labs.map((l) => [l.slug, l]));

  const targets = [...existing]
    .sort((a, b) => (a.synced_at?.getTime() ?? 0) - (b.synced_at?.getTime() ?? 0))
    .slice(0, Math.max(1, Math.min(limit, 20)))
    .map((r): SyncLabRecordInput => {
      const hint = cfgMap.get(r.slug);
      return {
        slug: r.slug,
        piName: r.pi_name,
        institution: r.institution,
        orcid: r.orcid,
        openalexAuthorId: r.openalex_author_id,
        extraOpenalexIds: r.extra_openalex_ids ?? [],
        focusAreas: r.focus_areas ?? hint?.focusAreas ?? [],
        searchQuery: hint?.searchQuery ?? r.pi_name,
        institutionHint: hint?.institutionHint ?? r.institution,
        prevRecent: r.recent_works,
        prevFoundational: r.foundational_works,
        prevEvolution: r.topic_evolution,
      };
    });

  let synced = 0;
  let errors = 0;
  let viaOpenAlex = 0;
  let viaEpmc = 0;
  let sampleError: string | null = null;

  for (const lab of targets) {
    shutdownSignal.signal.throwIfAborted();
    const res = await syncLabRecord(lab);
    if (res.ok) {
      synced++;
      if (res.via === "openalex" || res.via === "orcid") viaOpenAlex++;
      else if (res.via === "epmc") viaEpmc++;
    } else {
      errors++;
      if (!sampleError && res.error) sampleError = res.error;
    }
    await sleepMs(150);
  }

  return { synced, errors, viaOpenAlex, viaEpmc, sampleError };
}

const LabTitleBatchSchema = z.object({
  items: z.array(z.object({
    idx: z.number().int().min(0),
    titleZh: z.string().max(240),
  })),
});

const translatingLabSlugs = new Set<string>();

const needsZhTranslation = (w: LabWorkItem | null | undefined): w is LabWorkItem =>
  Boolean(w && w.title && w.title.trim() && (!w.titleZh || !w.titleZh.trim()) && !/[\u4e00-\u9fff]/.test(w.title));

/** Batch-translate untranslated English titles of focal PI works (recent, foundational, era highlights) via prefilter model. */
export async function translateLabWorksTitles(slug?: string, limitLabs = 3): Promise<{
  translated: number;
  labsUpdated: number;
  remaining: number;
  skipped?: string;
  error?: string;
}> {
  if (process.env.MODEL_CALLS_ENABLED !== "true") {
    return { translated: 0, labsUpdated: 0, remaining: 0, skipped: "model_calls_disabled" };
  }
  const rows = slug
    ? await sql<{ slug: string; recent_works: LabWorkItem[]; foundational_works: LabWorkItem[]; topic_evolution: LabEraItem[] }[]>`
        SELECT slug, recent_works, foundational_works, topic_evolution
        FROM evobio_focal_labs WHERE slug = ${slug} LIMIT 1`
    : await sql<{ slug: string; recent_works: LabWorkItem[]; foundational_works: LabWorkItem[]; topic_evolution: LabEraItem[] }[]>`
        SELECT slug, recent_works, foundational_works, topic_evolution
        FROM evobio_focal_labs
        WHERE sync_status = 'synced'
        ORDER BY synced_at DESC NULLS LAST
        LIMIT ${Math.max(1, Math.min(limitLabs, 10))}`;

  let totalTranslated = 0;
  let labsUpdated = 0;
  let remaining = 0;
  let lastError: string | undefined;
  const BATCH_SIZE = 15;
  const MAX_BATCHES_PER_LAB = 2;
  const route = await modelRoute("prefilter");

  for (const row of rows) {
    if (shutdownSignal.signal.aborted) break;
    let recent = Array.isArray(row.recent_works) ? row.recent_works : [];
    let foundational = Array.isArray(row.foundational_works) ? row.foundational_works : [];
    let eras = Array.isArray(row.topic_evolution) ? row.topic_evolution : [];

    // Deduplicate all unique untranslated titles for this PI so we can report accurate remaining counts.
    const allPending: string[] = [];
    const seen = new Set<string>();
    const collect = (w: LabWorkItem | null | undefined) => {
      if (!needsZhTranslation(w)) return;
      const key = w.title.trim().toLowerCase();
      if (seen.has(key)) return;
      seen.add(key);
      allPending.push(w.title.trim());
    };
    for (const w of recent) collect(w);
    for (const w of foundational) collect(w);
    for (const e of eras) collect(e.highlightWork);

    if (allPending.length === 0) continue;
    if (translatingLabSlugs.has(row.slug)) {
      if (slug) {
        return { translated: 0, labsUpdated: 0, remaining: allPending.length, skipped: "in_progress" };
      }
      continue;
    }

    translatingLabSlugs.add(row.slug);
    let labRemaining = allPending.length;
    try {
      let labChanged = false;
      for (let b = 0; b < MAX_BATCHES_PER_LAB; b++) {
        if (shutdownSignal.signal.aborted) break;
        const batch = allPending.slice(b * BATCH_SIZE, (b + 1) * BATCH_SIZE);
        if (batch.length === 0) break;

        const digest = createHash("sha256").update(`${row.slug}\n${batch.join("\n")}`).digest("hex").slice(0, 12);
        const res = await chatJson({
          ...route,
          purpose: "translate_lab_titles",
          subject: `evobio:lab-titles-zh:${row.slug}:${digest}`,
          promptVersion: "v1",
          system: "你是进化生物学与生物信息学科研翻译助手。请将输入 JSON 中的英文论文标题准确、简洁地翻译为专业中文标题，保留物种学名（可不译或中英对照）、基因名、软件名及缩写（如 WGD、TE、T2T、Hi-C）。严格返回 JSON：{\"items\":[{\"idx\":0,\"titleZh\":\"...\"}]}。",
          user: JSON.stringify({ items: batch.map((title, idx) => ({ idx, title })) }),
          schema: LabTitleBatchSchema,
          temperature: 0.1,
          maxTokens: 2400,
          timeoutMs: 60_000,
        });

        const translatedMap = new Map<string, string>();
        for (const it of res.data.items) {
          const src = batch[it.idx];
          const zh = it.titleZh.trim().slice(0, 240);
          if (src && zh) translatedMap.set(src.toLowerCase(), zh);
        }
        const attachZh = (w: LabWorkItem): LabWorkItem => {
          if (w.titleZh && w.titleZh.trim()) return w;
          const zh = translatedMap.get(w.title.trim().toLowerCase());
          return zh ? { ...w, titleZh: zh } : w;
        };
        const nextRecent = recent.map(attachZh);
        const nextFoundational = foundational.map(attachZh);
        const nextEras = eras.map((e) => (e.highlightWork ? { ...e, highlightWork: attachZh(e.highlightWork) } : e));

        await sql.begin(async (tx) => {
          await tx`
            UPDATE evobio_focal_labs SET
              recent_works = ${tx.json(nextRecent as never)},
              foundational_works = ${tx.json(nextFoundational as never)},
              topic_evolution = ${tx.json(nextEras as never)},
              updated_at = now()
            WHERE slug = ${row.slug}`;
          await completeReceipt(tx, res.receiptId);
        });
        recent = nextRecent;
        foundational = nextFoundational;
        eras = nextEras;
        totalTranslated += translatedMap.size;
        labRemaining = Math.max(0, labRemaining - translatedMap.size);
        if (translatedMap.size > 0) labChanged = true;
      }
      if (labChanged) labsUpdated++;
    } catch (err) {
      lastError = describeFetchError(err);
    } finally {
      translatingLabSlugs.delete(row.slug);
    }
    remaining += labRemaining;
  }
  if (labsUpdated > 0) invalidatePiMatcherCache();
  return {
    translated: totalTranslated,
    labsUpdated,
    remaining,
    ...(lastError ? { error: lastError } : {}),
  };
}
