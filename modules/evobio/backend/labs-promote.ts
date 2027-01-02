// Promotes focal-PI foundational/high-cited or recent works into the full local library
// (articles + publications + evobio_paper_metadata + evobio_research_relevance + must_read + local bookmark)
// with optional on-demand 10-field research_insights analysis.
import { REPO_ROOT } from "@aihot/backend/config";
import { upsertMaterial } from "@aihot/backend/content/materials";
import { sql } from "@aihot/backend/db";
import { guardedFetch } from "@aihot/backend/lib/http-fetch";
import { isPreprintMaterial } from "@aihot/backend/lib/scholarly";
import { publishArticle } from "@aihot/backend/publication/publish";
import { ensureJournalTrackedForPaper } from "./auto-journal.ts";
import { upsertBookmark } from "./bookmarks.ts";
import { applyWeightOverrides, labelToGoldDecision } from "./calibration-math.ts";
import { loadActiveCalibrationOverrides } from "./calibration.ts";
import { loadPersonalProfile, scorePersonalRelevance, titleFingerprint } from "./extractors.ts";
import { generateInsightForArticle } from "./insights.ts";
import { invalidatePiMatcherCache } from "./queries.ts";
import { makePiWorkBookmarkId } from "../shared/labs-id.ts";

export const PI_LIBRARY_SOURCE_ID = "evobio-pi-library";

export interface PromotePiWorkInput {
  piName: string;
  labSlug?: string | null;
  title: string;
  doi?: string | null;
  url?: string | null;
  journal?: string | null;
  year?: number | null;
  publishedDate?: string | null;
  citedByCount?: number;
  authors?: string | null;
  abstractSnippet?: string | null;
  topics?: string[];
  pubType?: string | null;
  isOpenAccess?: boolean;
  runInsights?: boolean;
}

export interface PromotePiWorkResult {
  ok: boolean;
  articleId: string;
  created: boolean;
  detailPath: string;
  insightsGenerated: boolean;
  insightsError?: string;
  error?: string;
}

function normalizeDoi(raw?: string | null): string | null {
  if (!raw) return null;
  const cleaned = raw
    .trim()
    .replace(/^https?:\/\/(?:dx\.)?doi\.org\//i, "")
    .replace(/^doi:\s*/i, "")
    .toLowerCase();
  return cleaned && /^10\.\d{4,}\/\S+/.test(cleaned) ? cleaned : null;
}

function parsePubDate(publishedDate?: string | null, year?: number | null): { date: Date | null; precision: string | null; dateOnly: string | null } {
  if (publishedDate && /^\d{4}-\d{2}-\d{2}/.test(publishedDate.trim())) {
    const iso = publishedDate.trim().slice(0, 10);
    const d = new Date(`${iso}T00:00:00Z`);
    if (Number.isFinite(d.getTime())) return { date: d, precision: iso, dateOnly: iso };
  }
  if (year && Number.isInteger(year) && year >= 1900 && year <= 2100) {
    const iso = `${year}-01-01`;
    const d = new Date(`${iso}T00:00:00Z`);
    if (Number.isFinite(d.getTime())) return { date: d, precision: iso, dateOnly: iso };
  }
  return { date: null, precision: null, dateOnly: null };
}

async function ensurePiLibrarySource(): Promise<void> {
  await sql`
    INSERT INTO sources (
      id, name, kind, config, tags, tier, participation_mode,
      interval_minutes, site_fulltext, syndicate_fulltext, enabled, next_fetch_at, updated_at
    )
    VALUES (
      ${PI_LIBRARY_SOURCE_ID}, '大佬 PI 代表作入库', 'external', '{}'::jsonb,
      ${["PI代表作", "必读"]}, 'T1', 'editorial', 1440, false, false, false, now(), now()
    )
    ON CONFLICT (id) DO UPDATE SET
      participation_mode = 'editorial',
      tier = 'T1',
      updated_at = now()`;
}

async function fetchEuropePmcByDoi(doi: string): Promise<{
  abstractText: string | null;
  pmid: string | null;
  journalTitle: string | null;
  authorString: string | null;
  firstPubDate: string | null;
} | null> {
  try {
    const q = encodeURIComponent(`DOI:"${doi}"`);
    const res = await guardedFetch(`https://www.ebi.ac.uk/europepmc/webservices/rest/search?query=${q}&resultType=core&pageSize=1&format=json`, {
      headers: { accept: "application/json", "user-agent": "EvoBioRadar/1.0" },
      route: "direct-first",
      timeoutMs: 8_000,
      maxBytes: 1024 * 1024,
      truncate: true,
    });
    if (res.status < 200 || res.status >= 300) return null;
    const json = JSON.parse(res.text()) as { resultList?: { result?: Array<Record<string, unknown>> } };
    const hit = json.resultList?.result?.[0];
    if (!hit) return null;
    const abs = typeof hit.abstractText === "string" ? hit.abstractText.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim() : null;
    const pmid = typeof hit.pmid === "string" && hit.pmid.trim() ? hit.pmid.trim() : null;
    const journalTitle = typeof hit.journalTitle === "string" && hit.journalTitle.trim() ? hit.journalTitle.trim() : null;
    const authorString = typeof hit.authorString === "string" && hit.authorString.trim() ? hit.authorString.trim() : null;
    const firstPubDate = typeof hit.firstPublicationDate === "string" && hit.firstPublicationDate.trim() ? hit.firstPublicationDate.trim() : null;
    return { abstractText: abs, pmid, journalTitle, authorString, firstPubDate };
  } catch {
    return null;
  }
}

export async function promotePiWorkToLibrary(input: PromotePiWorkInput): Promise<PromotePiWorkResult> {
  const title = input.title.trim().slice(0, 800);
  const doi = normalizeDoi(input.doi);
  const canonicalUrl = (input.url && /^https?:\/\//i.test(input.url.trim()))
    ? input.url.trim()
    : (doi ? `https://doi.org/${doi}` : null);

  if (!title || !canonicalUrl) {
    return {
      ok: false,
      articleId: "",
      created: false,
      detailPath: "",
      insightsGenerated: false,
      error: "缺少论文标题或有效链接/DOI，无法入库。",
    };
  }

  // 1. Check if this paper already exists locally by DOI or URL
  let articleId: string | null = null;
  if (doi) {
    const [byMeta] = await sql<{ article_id: string }[]>`
      SELECT article_id FROM evobio_paper_metadata
      WHERE lower(doi) = ${doi} OR lower(published_doi) = ${doi} OR lower(preprint_doi) = ${doi}
      LIMIT 1`;
    articleId = byMeta?.article_id ?? null;
  }
  if (!articleId) {
    const identityKey = doi ? `doi:${doi}` : null;
    const [byArt] = await sql<{ id: string }[]>`
      SELECT id FROM articles
      WHERE url = ${canonicalUrl} OR (${identityKey}::text IS NOT NULL AND identity_key = ${identityKey})
      LIMIT 1`;
    articleId = byArt?.id ?? null;
  }

  let created = false;
  let journal = input.journal?.trim() || null;
  let authors = input.authors?.trim() || null;
  let pmid: string | null = null;
  let bodyText = input.abstractSnippet?.trim() || "";
  let pubMeta = parsePubDate(input.publishedDate, input.year);
  let evidenceScope: "abstract" | "title_only" = bodyText.length >= 60 ? "abstract" : "title_only";

  if (!articleId) {
    await ensurePiLibrarySource();

    // Enrich abstract once (0-Token) from Europe PMC when snippet is short/missing and DOI exists
    if (bodyText.length < 160 && doi) {
      const epmc = await fetchEuropePmcByDoi(doi);
      if (epmc) {
        if (epmc.abstractText && epmc.abstractText.length > bodyText.length) {
          bodyText = epmc.abstractText;
          evidenceScope = "abstract";
        }
        pmid = epmc.pmid;
        journal = journal || epmc.journalTitle;
        authors = authors || epmc.authorString;
        if (!pubMeta.date && epmc.firstPubDate) {
          pubMeta = parsePubDate(epmc.firstPubDate, input.year);
        }
      }
    }

    const headerLines = [
      `PI: ${input.piName}`,
      authors ? `Authors: ${authors}` : null,
      journal ? `Journal: ${journal}` : null,
      pubMeta.dateOnly ? `Date: ${pubMeta.dateOnly}` : (input.year ? `Year: ${input.year}` : null),
      typeof input.citedByCount === "number" && input.citedByCount > 0 ? `Cited by: ${input.citedByCount}` : null,
      doi ? `DOI: ${doi}` : null,
      input.topics && input.topics.length > 0 ? `Topics: ${input.topics.slice(0, 8).join(", ")}` : null,
    ].filter(Boolean);

    const fullBody = bodyText
      ? `${bodyText}\n\n---\n${headerLines.join(" | ")}`
      : `Title: ${title}\n${headerLines.join("\n")}\nNote: Imported from Focal PI curated/high-cited works list.`;

    const isPreprint = isPreprintMaterial({
      url: canonicalUrl,
      doi,
      sourceTags: input.pubType ? [input.pubType] : [],
      raw: { journal, pubType: input.pubType },
    });

    const upsertRes = await upsertMaterial({
      sourceId: PI_LIBRARY_SOURCE_ID,
      url: canonicalUrl,
      title,
      identityKey: doi ? `doi:${doi}` : undefined,
      author: authors || input.piName,
      language: /[\u4e00-\u9fff]/.test(title) ? "zh" : "en",
      publishedAt: pubMeta.date,
      publicationTime: pubMeta.precision,
      excerpt: (bodyText || headerLines.join(" · ")).slice(0, 1000),
      bodyText: fullBody,
      bodyStatus: "ok",
      via: "evobio-pi-promote",
      backfill: null,
      raw: {
        doi,
        pmid,
        journal,
        piName: input.piName,
        labSlug: input.labSlug ?? null,
        citedByCount: input.citedByCount ?? 0,
        topics: input.topics ?? [],
        pubType: input.pubType ?? null,
        isOpenAccess: Boolean(input.isOpenAccess),
        promotedFromPi: true,
      },
    });
    articleId = upsertRes.articleId;
    created = upsertRes.created;

    // Ensure a public publication row exists without creating fake LLM analyses rows
    const summaryFallback = (bodyText || `${input.piName} 代表作 · ${journal ?? ""} ${input.year ?? ""} · 被引 ${input.citedByCount ?? 0}`).slice(0, 600);
    await sql`
      INSERT INTO editorial_overrides (article_id, fields, visibility, reason, version, updated_by, updated_at)
      VALUES (
        ${articleId},
        ${sql.json({
          title,
          summary: summaryFallback,
          relevance: "relevant",
          tags: ["PI代表作", input.piName, ...(input.topics ?? []).slice(0, 3)].filter(Boolean),
        } as never)},
        'public',
        'evobio-pi-promote',
        1,
        'evobio',
        now()
      )
      ON CONFLICT (article_id) DO NOTHING`;

    await publishArticle(articleId);

    const fp = titleFingerprint(title);
    await sql`
      INSERT INTO evobio_paper_metadata (
        article_id, doi, pmid, journal, version_status, is_preprint,
        preprint_doi, published_doi, title_fingerprint,
        preprint_date, online_date, indexed_date, first_seen_at, evidence_scope, updated_at
      )
      VALUES (
        ${articleId}, ${doi}, ${pmid}, ${journal}, ${isPreprint ? "preprint_only" : "published"}, ${isPreprint},
        ${isPreprint ? doi : null}, ${!isPreprint ? doi : null}, ${fp},
        ${isPreprint ? pubMeta.dateOnly : null}, ${!isPreprint ? pubMeta.dateOnly : null},
        ${new Date().toISOString().slice(0, 10)}, now(), ${evidenceScope}, now()
      )
      ON CONFLICT (article_id) DO UPDATE SET
        doi = COALESCE(EXCLUDED.doi, evobio_paper_metadata.doi),
        pmid = COALESCE(EXCLUDED.pmid, evobio_paper_metadata.pmid),
        journal = COALESCE(EXCLUDED.journal, evobio_paper_metadata.journal),
        online_date = COALESCE(EXCLUDED.online_date, evobio_paper_metadata.online_date),
        evidence_scope = CASE WHEN evobio_paper_metadata.evidence_scope = 'title_only' THEN EXCLUDED.evidence_scope ELSE evobio_paper_metadata.evidence_scope END,
        updated_at = now()`;

    if (typeof input.citedByCount === "number" && input.citedByCount > 0) {
      await sql`
        INSERT INTO evobio_paper_enrichment (article_id, cited_by_count, updated_at)
        VALUES (${articleId}, ${input.citedByCount}, now())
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
          title,
          text: bodyText || title,
          category: null,
          tags: input.topics ?? [],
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
          ${rel.crossDomainBridge}, ${`大佬 PI 代表作（${input.piName}）`}, ${rel.profileVersion}, now()
        )
        ON CONFLICT (article_id) DO NOTHING`;
    } catch (err) {
      console.warn("[evobio.labs-promote] relevance write failed:", articleId, err instanceof Error ? err.message : err);
    }
  } else {
    // Existing article: make sure evobio_paper_metadata row exists so generateInsightForArticle works
    const fp = titleFingerprint(title);
    await sql`
      INSERT INTO evobio_paper_metadata (
        article_id, doi, journal, version_status, is_preprint, published_doi,
        title_fingerprint, online_date, indexed_date, first_seen_at, evidence_scope, updated_at
      )
      VALUES (
        ${articleId}, ${doi}, ${journal}, 'published', false, ${doi},
        ${fp}, ${pubMeta.dateOnly}, ${new Date().toISOString().slice(0, 10)}, now(), ${evidenceScope}, now()
      )
      ON CONFLICT (article_id) DO NOTHING`;
    await publishArticle(articleId);
  }

  // 2. Always treat promoted PI representative work as must_read + local bookmark (DB + JSON disk)
  const goldDecision = labelToGoldDecision("must_read");
  await sql`
    INSERT INTO evobio_reading_feedback (
      article_id, label, gold_decision, note, matched_topics, source_id, created_at, updated_at
    )
    VALUES (
      ${articleId}, 'must_read', ${goldDecision}, ${`大佬 PI 代表作（${input.piName}）`},
      ${[] as string[]}, ${PI_LIBRARY_SOURCE_ID}, now(), now()
    )
    ON CONFLICT (article_id) DO UPDATE SET
      label = 'must_read',
      gold_decision = EXCLUDED.gold_decision,
      note = CASE WHEN btrim(coalesce(evobio_reading_feedback.note, '')) = '' THEN EXCLUDED.note ELSE evobio_reading_feedback.note END,
      updated_at = now()`;

  // Migrate any legacy pi-work:* bookmark & project attachments to the canonical articleId
  const legacyKey = makePiWorkBookmarkId({ doi: input.doi, id: input.url, title });
  let inheritedNote: string | null = null;
  let inheritedTags: string[] = [];
  if (legacyKey !== articleId) {
    const [legacyBm] = await sql<{ note: string | null; tags: string[] | null }[]>`
      SELECT note, tags FROM evobio_bookmarks WHERE article_id = ${legacyKey} LIMIT 1`.catch(() => []);
    if (legacyBm) {
      inheritedNote = legacyBm.note ?? null;
      inheritedTags = Array.isArray(legacyBm.tags) ? legacyBm.tags : [];
      await sql`DELETE FROM evobio_bookmarks WHERE article_id = ${legacyKey}`.catch(() => {});
    }
    await sql`
      UPDATE evobio_project_items SET
        item_key = ${articleId},
        item_kind = 'paper',
        url = ${`/items/${articleId}`}
      WHERE item_key = ${legacyKey}
        AND NOT EXISTS (
          SELECT 1 FROM evobio_project_items x
          WHERE x.project_id = evobio_project_items.project_id AND x.item_key = ${articleId}
        )`.catch(() => {});
    await sql`DELETE FROM evobio_project_items WHERE item_key = ${legacyKey}`.catch(() => {});
  }

  const mergedTags = [...new Set(["必读", "PI代表作", input.piName.slice(0, 24), ...inheritedTags].filter(Boolean))].slice(0, 10);

  await upsertBookmark({
    id: articleId,
    title,
    summary: (bodyText || `${input.piName} · ${journal ?? ""} ${input.year ?? ""} · 被引 ${input.citedByCount ?? 0}`).slice(0, 360),
    sourceName: journal ? `${journal} · ${input.piName}` : input.piName,
    savedAt: new Date().toISOString(),
    publishedAt: pubMeta.dateOnly,
    score: null,
    aiSelected: true,
    tags: mergedTags,
    note: inheritedNote,
    readingStatus: inheritedNote ? "annotated" : "to_read",
  });
  invalidatePiMatcherCache();

  // 3. Optional on-demand 10-field insights generation (monitored in /console under research_insights)
  if (journal) {
    void ensureJournalTrackedForPaper({ journal, doi }).catch(() => {});
  }
  let insightsGenerated = false;
  let insightsError: string | undefined;
  if (input.runInsights) {
    const ins = await generateInsightForArticle(articleId);
    insightsGenerated = ins.ok;
    if (!ins.ok) insightsError = ins.error;
  }

  return {
    ok: true,
    articleId,
    created,
    detailPath: `/items/${articleId}`,
    insightsGenerated,
    insightsError,
  };
}
