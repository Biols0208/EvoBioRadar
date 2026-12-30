// Crossref, OpenAlex, and Europe PMC OA full-text enrichment worker for EvoBioRadar V4.0.
// Uses guardedFetch exclusively (never bare fetch) and respects shutdownSignal.
import { sql } from "@aihot/backend/db";
import { guardedFetch } from "@aihot/backend/lib/http-fetch";
import { shutdownSignal } from "@aihot/backend/lib/shutdown";
import {
  extractEuropePmcFulltextSections,
  normalizeScholarlyDoi,
  parseCrossrefWork,
  parseEuropePmcSearch,
  parseOpenAlexWork,
} from "./enrichment-parsers.ts";
import { extractOgImageFromHtml } from "./media-extract.ts";

interface PendingEnrichRow {
  article_id: string;
  doi: string | null;
  pmid: string | null;
  article_url: string | null;
  image_url: string | null;
  is_preprint: boolean;
  preprint_date: string | null;
  online_date: string | null;
  evidence_scope: string;
  insights_abstract_only: boolean | null;
  attempts: number;
}

function scholarlyUserAgent(): string {
  const mailto = process.env.SCHOLARLY_MAILTO?.trim();
  return mailto ? `EvoBioRadar/4.0 (mailto:${mailto})` : "EvoBioRadar/4.0 (https://github.com/KKKKhazix/AIHOT)";
}

async function fetchJsonSafe(url: string, headers: Record<string, string>, timeoutMs = 15_000): Promise<unknown | null> {
  const res = await guardedFetch(url, {
    headers: { accept: "application/json", ...headers },
    timeoutMs,
    maxBytes: 2 * 1024 * 1024,
  });
  if (res.status === 404) return null;
  if (res.status < 200 || res.status >= 300) {
    throw new Error(`HTTP ${res.status} from ${new URL(url).hostname}`);
  }
  return JSON.parse(res.text());
}

async function pairByDoi(
  articleId: string,
  isPreprint: boolean,
  crossrefPreprintDoi: string | null,
  crossrefPublishedDoi: string | null,
  preprintDate: string | null,
  onlineDate: string | null,
): Promise<boolean> {
  const targetDoi = isPreprint ? crossrefPublishedDoi : crossrefPreprintDoi;
  if (!targetDoi) return false;

  const [peer] = await sql<{
    article_id: string;
    doi: string | null;
    preprint_date: string | null;
    online_date: string | null;
  }[]>`
    SELECT article_id, doi, preprint_date::text, online_date::text
    FROM evobio_paper_metadata
    WHERE article_id <> ${articleId}
      AND (
        lower(doi) = lower(${targetDoi})
        OR lower(preprint_doi) = lower(${targetDoi})
        OR lower(published_doi) = lower(${targetDoi})
      )
    ORDER BY updated_at DESC
    LIMIT 1`;
  if (!peer) return false;

  const pDoi = crossrefPreprintDoi ?? (isPreprint ? null : peer.doi);
  const pubDoi = crossrefPublishedDoi ?? (isPreprint ? peer.doi : null);
  const pDate = preprintDate ?? peer.preprint_date;
  const oDate = onlineDate ?? peer.online_date;

  await sql`
    UPDATE evobio_paper_metadata SET
      version_status = 'preprint_and_published',
      linked_article_id = ${peer.article_id},
      preprint_doi = COALESCE(${pDoi}, preprint_doi),
      published_doi = COALESCE(${pubDoi}, published_doi),
      preprint_date = COALESCE(${pDate}::date, preprint_date),
      online_date = COALESCE(${oDate}::date, online_date),
      updated_at = now()
    WHERE article_id = ${articleId}`;
  await sql`
    UPDATE evobio_paper_metadata SET
      version_status = 'preprint_and_published',
      linked_article_id = ${articleId},
      preprint_doi = COALESCE(${pDoi}, preprint_doi),
      published_doi = COALESCE(${pubDoi}, published_doi),
      preprint_date = COALESCE(${pDate}::date, preprint_date),
      online_date = COALESCE(${oDate}::date, online_date),
      updated_at = now()
    WHERE article_id = ${peer.article_id}`;
  return true;
}

/**
 * Enrich pending scholarly articles via Crossref, OpenAlex, and Europe PMC OA full-text XML.
 * Upgrades DOI preprint<->published pairs, author/institution team IDs, citations, and Methods/Results excerpts.
 */
export async function enrichPendingPapers(limit = 10): Promise<{
  processed: number;
  enriched: number;
  paired: number;
  fulltextUpgrades: number;
  errors: number;
}> {
  const safeLimit = Math.max(1, Math.min(limit, 30));
  const rows = await sql<PendingEnrichRow[]>`
    SELECT
      m.article_id,
      m.doi,
      m.pmid,
      a.url AS article_url,
      m.image_url,
      m.is_preprint,
      m.preprint_date::text,
      m.online_date::text,
      m.evidence_scope,
      (m.insights->>'abstractOnly')::boolean AS insights_abstract_only,
      coalesce(e.attempts, 0) AS attempts
    FROM evobio_paper_metadata m
    JOIN articles a ON a.id = m.article_id
    LEFT JOIN evobio_paper_enrichment e ON e.article_id = m.article_id
    WHERE m.version_status IN ('preprint_only', 'published', 'preprint_and_published')
      AND (m.doi IS NOT NULL OR m.pmid IS NOT NULL)
      AND (
        e.article_id IS NULL
        OR (
          e.enrichment_status IN ('pending', 'error')
          AND e.attempts < 3
          AND e.updated_at < now() - interval '6 hours'
        )
      )
    ORDER BY m.first_seen_at DESC
    LIMIT ${safeLimit}`;

  const headers = { "user-agent": scholarlyUserAgent() };
  let enriched = 0;
  let paired = 0;
  let fulltextUpgrades = 0;
  let errors = 0;

  for (const row of rows) {
    shutdownSignal.signal.throwIfAborted();
    const doi = normalizeScholarlyDoi(row.doi);
    const mailto = process.env.SCHOLARLY_MAILTO?.trim();
    const errs: string[] = [];

    let crossrefPreprintDoi: string | null = null;
    let crossrefPublishedDoi: string | null = null;
    let crossrefJournal: string | null = null;
    let crossrefOnlineDate: string | null = null;

    let openalexId: string | null = null;
    let citedByCount: number | null = null;
    let referencedWorksCount: number | null = null;
    let correspondingOrcid: string | null = null;
    let authorTeamId: string | null = null;
    let institutionName: string | null = null;
    let institutionRor: string | null = null;
    let institutionCountry: string | null = null;
    let oaTopics: string[] = [];

    let pmcid: string | null = null;
    let discoveredPmid: string | null = row.pmid;
    let oaFulltextExcerpt: string | null = null;
    let oaSectionsFound: string[] = [];
    let anyHit = false;

    if (doi) {
      let crFallbackInst: string | null = null;
      let crFallbackOrcid: string | null = null;
      try {
        const crUrl = `https://api.crossref.org/works/${encodeURIComponent(doi)}${mailto ? `?mailto=${encodeURIComponent(mailto)}` : ""}`;
        const crJson = await fetchJsonSafe(crUrl, headers);
        if (crJson) {
          anyHit = true;
          const cr = parseCrossrefWork(crJson, doi);
          crossrefPreprintDoi = cr.preprintDoi;
          crossrefPublishedDoi = cr.publishedDoi;
          crossrefJournal = cr.journal;
          crossrefOnlineDate = cr.isPreprint ? null : cr.onlineDate;
          crFallbackInst = cr.institutionName ?? null;
          crFallbackOrcid = cr.correspondingOrcid ?? null;
        }
      } catch (err) {
        errs.push(`crossref: ${err instanceof Error ? err.message : String(err)}`);
      }

      try {
        const oaUrl = `https://api.openalex.org/works/https://doi.org/${encodeURIComponent(doi)}${mailto ? `?mailto=${encodeURIComponent(mailto)}` : ""}`;
        const oaJson = await fetchJsonSafe(oaUrl, headers);
        if (oaJson) {
          anyHit = true;
          const oa = parseOpenAlexWork(oaJson);
          openalexId = oa.openalexId;
          citedByCount = oa.citedByCount;
          referencedWorksCount = oa.referencedWorksCount;
          correspondingOrcid = oa.correspondingOrcid;
          authorTeamId = oa.authorTeamId;
          institutionName = oa.institutionName;
          institutionRor = oa.institutionRor;
          institutionCountry = oa.institutionCountry;
          oaTopics = oa.oaTopics;
        }
      } catch (err) {
        errs.push(`openalex: ${err instanceof Error ? err.message : String(err)}`);
      }

      if (!institutionName && crFallbackInst) institutionName = crFallbackInst;
      if (!correspondingOrcid && crFallbackOrcid) correspondingOrcid = crFallbackOrcid;
    }

    const epmcQuery = doi ? `DOI:"${doi}"` : row.pmid ? `EXT_ID:${row.pmid} AND SRC:MED` : null;
    if (epmcQuery) {
      try {
        const epmcUrl = `https://www.ebi.ac.uk/europepmc/webservices/rest/search?query=${encodeURIComponent(epmcQuery)}&format=json&resultType=core&pageSize=1`;
        const epmcJson = await fetchJsonSafe(epmcUrl, headers);
        if (epmcJson) {
          const ep = parseEuropePmcSearch(epmcJson);
          if (ep.pmcid || ep.pmid) anyHit = true;
          pmcid = ep.pmcid;
          discoveredPmid = discoveredPmid ?? ep.pmid;
          if (citedByCount === null && ep.citedByCount !== null) citedByCount = ep.citedByCount;
          if (!crossrefJournal && ep.journal) crossrefJournal = ep.journal;
          if (!institutionName && ep.institutionName) institutionName = ep.institutionName;
          if (!correspondingOrcid && ep.correspondingOrcid) correspondingOrcid = ep.correspondingOrcid;

          if (ep.hasFullTextXml && ep.pmcid) {
            const xmlUrl = `https://www.ebi.ac.uk/europepmc/webservices/rest/${encodeURIComponent(ep.pmcid)}/fullTextXML`;
            const xmlRes = await guardedFetch(xmlUrl, {
              headers: { accept: "application/xml, text/xml", ...headers },
              timeoutMs: 25_000,
              maxBytes: 4 * 1024 * 1024,
              truncate: true,
            });
            if (xmlRes.status >= 200 && xmlRes.status < 300) {
              const extracted = extractEuropePmcFulltextSections(xmlRes.text(), 7500);
              oaFulltextExcerpt = extracted.excerpt;
              oaSectionsFound = extracted.sectionsFound;
            }
          }
        }
      } catch (err) {
        errs.push(`europepmc: ${err instanceof Error ? err.message : String(err)}`);
      }
    }

    const status = anyHit ? "enriched" : errs.length > 0 ? "error" : "not_found";
    const lastError = errs.length > 0 ? errs.join("; ").slice(0, 500) : null;

    if (!row.image_url && row.article_url && /^https?:\/\//i.test(row.article_url)) {
      try {
        const htmlRes = await guardedFetch(row.article_url, {
          headers: { accept: "text/html,application/xhtml+xml;q=0.9", ...headers },
          timeoutMs: 6_000,
          maxBytes: 65_536,
          truncate: true,
        });
        if (htmlRes.status >= 200 && htmlRes.status < 300) {
          const ogImage = extractOgImageFromHtml(htmlRes.text(), row.article_url);
          if (ogImage) {
            await sql`
              UPDATE evobio_paper_metadata
              SET image_url = ${ogImage}, updated_at = now()
              WHERE article_id = ${row.article_id} AND image_url IS NULL`;
          }
        }
      } catch {
        // Best-effort thumbnail discovery; never fail enrichment for missing og:image.
      }
    }

    await sql`
      INSERT INTO evobio_paper_enrichment (
        article_id, enrichment_status, crossref_preprint_doi, crossref_published_doi,
        openalex_id, cited_by_count, referenced_works_count,
        corresponding_orcid, author_team_id, institution_name, institution_ror, institution_country,
        oa_topics, pmcid, oa_fulltext_excerpt, oa_sections_found,
        enriched_at, attempts, last_error, updated_at
      )
      VALUES (
        ${row.article_id}, ${status}, ${crossrefPreprintDoi}, ${crossrefPublishedDoi},
        ${openalexId}, ${citedByCount}, ${referencedWorksCount},
        ${correspondingOrcid}, ${authorTeamId}, ${institutionName}, ${institutionRor}, ${institutionCountry},
        ${oaTopics}, ${pmcid}, ${oaFulltextExcerpt}, ${oaSectionsFound},
        ${anyHit ? sql`now()` : null}, ${row.attempts + 1}, ${lastError}, now()
      )
      ON CONFLICT (article_id) DO UPDATE SET
        enrichment_status = EXCLUDED.enrichment_status,
        crossref_preprint_doi = COALESCE(EXCLUDED.crossref_preprint_doi, evobio_paper_enrichment.crossref_preprint_doi),
        crossref_published_doi = COALESCE(EXCLUDED.crossref_published_doi, evobio_paper_enrichment.crossref_published_doi),
        openalex_id = COALESCE(EXCLUDED.openalex_id, evobio_paper_enrichment.openalex_id),
        cited_by_count = COALESCE(EXCLUDED.cited_by_count, evobio_paper_enrichment.cited_by_count),
        referenced_works_count = COALESCE(EXCLUDED.referenced_works_count, evobio_paper_enrichment.referenced_works_count),
        corresponding_orcid = COALESCE(EXCLUDED.corresponding_orcid, evobio_paper_enrichment.corresponding_orcid),
        author_team_id = COALESCE(EXCLUDED.author_team_id, evobio_paper_enrichment.author_team_id),
        institution_name = COALESCE(EXCLUDED.institution_name, evobio_paper_enrichment.institution_name),
        institution_ror = COALESCE(EXCLUDED.institution_ror, evobio_paper_enrichment.institution_ror),
        institution_country = COALESCE(EXCLUDED.institution_country, evobio_paper_enrichment.institution_country),
        oa_topics = CASE WHEN cardinality(EXCLUDED.oa_topics) > 0 THEN EXCLUDED.oa_topics ELSE evobio_paper_enrichment.oa_topics END,
        pmcid = COALESCE(EXCLUDED.pmcid, evobio_paper_enrichment.pmcid),
        oa_fulltext_excerpt = COALESCE(EXCLUDED.oa_fulltext_excerpt, evobio_paper_enrichment.oa_fulltext_excerpt),
        oa_sections_found = CASE WHEN cardinality(EXCLUDED.oa_sections_found) > 0 THEN EXCLUDED.oa_sections_found ELSE evobio_paper_enrichment.oa_sections_found END,
        enriched_at = COALESCE(EXCLUDED.enriched_at, evobio_paper_enrichment.enriched_at),
        attempts = evobio_paper_enrichment.attempts + 1,
        last_error = EXCLUDED.last_error,
        updated_at = now()`;

    if (anyHit) enriched++;
    if (status === "error") errors++;

    // Update metadata journal/pmid/online_date from Crossref/Europe PMC if missing.
    if (crossrefJournal || discoveredPmid || crossrefOnlineDate) {
      await sql`
        UPDATE evobio_paper_metadata SET
          journal = COALESCE(journal, ${crossrefJournal}),
          pmid = COALESCE(pmid, ${discoveredPmid}),
          online_date = COALESCE(online_date, ${crossrefOnlineDate}::date),
          updated_at = now()
        WHERE article_id = ${row.article_id}`;
    }

    // Upgrade preprint <-> published pairing using Crossref DOI relations (even when titles changed).
    if (crossrefPreprintDoi || crossrefPublishedDoi) {
      const didPair = await pairByDoi(
        row.article_id,
        row.is_preprint,
        crossrefPreprintDoi,
        crossrefPublishedDoi,
        row.preprint_date,
        crossrefOnlineDate ?? row.online_date,
      );
      if (didPair) paired++;
    }

    // Upgrade evidence_scope to fulltext when Europe PMC yields Methods/Results excerpt.
    if (oaFulltextExcerpt && oaFulltextExcerpt.length >= 600) {
      await sql`
        UPDATE evobio_paper_metadata SET
          evidence_scope = 'fulltext',
          insights_revision = CASE
            WHEN (insights->>'abstractOnly')::boolean = true THEN -1
            ELSE insights_revision
          END,
          updated_at = now()
        WHERE article_id = ${row.article_id}`;
      fulltextUpgrades++;
    }
  }

  return { processed: rows.length, enriched, paired, fulltextUpgrades, errors };
}
