// Synchronizes V2.0 scholarly intelligence tables from ingested articles and publications.
import { createHash } from "node:crypto";
import { REPO_ROOT } from "@aihot/backend/config";
import { sql } from "@aihot/backend/db";
import { scoresSelect, shownScore } from "@aihot/backend/editorial/score-band";
import { queueProcessing } from "@aihot/backend/jobs/content";
import { extractDoiFromRaw, extractDoiFromUrl, extractVenueFromRaw, isPreprintMaterial } from "@aihot/backend/lib/scholarly";
import {
  detectTaxonGroup,
  extractDataAccessions,
  extractSoftwareRepos,
  loadPersonalProfile,
  loadWatchlistConfig,
  parseReleaseVersion,
  scorePersonalRelevance,
  titleFingerprint,
  type PersonalInterestsConfig,
} from "./extractors.ts";
import { applyWeightOverrides } from "./calibration-math.ts";
import { loadActiveCalibrationOverrides } from "./calibration.ts";
import { classifySoftwareCategory, isBioinfoGithubRepo } from "./github-stars-math.ts";
import { extractImageUrlFromRaw } from "./media-extract.ts";
import type { VersionStatus } from "../shared/types.ts";

/** Seed or refresh the curated bioinformatics software watchlist into evobio_software_packages. */
export async function seedSoftwareWatchlist(): Promise<number> {
  const cfg = loadWatchlistConfig(REPO_ROOT);
  let count = 0;
  for (const pkg of cfg.packages) {
    await sql`
      INSERT INTO evobio_software_packages (slug, name, category, repo, homepage, ecosystem, description, watched, source_id, updated_at)
      VALUES (${pkg.slug}, ${pkg.name}, ${pkg.category}, ${pkg.repo}, ${pkg.homepage}, ${pkg.ecosystem}, ${pkg.description}, true, ${pkg.sourceId}, now())
      ON CONFLICT (slug) DO UPDATE SET
        name = EXCLUDED.name,
        category = EXCLUDED.category,
        repo = COALESCE(EXCLUDED.repo, evobio_software_packages.repo),
        homepage = COALESCE(EXCLUDED.homepage, evobio_software_packages.homepage),
        ecosystem = EXCLUDED.ecosystem,
        description = EXCLUDED.description,
        watched = true,
        source_id = COALESCE(EXCLUDED.source_id, evobio_software_packages.source_id),
        updated_at = now()`;
    count++;
  }
  return count;
}

interface SyncRow {
  article_id: string;
  source_id: string;
  source_kind: string;
  source_tags: string[];
  site_fulltext: boolean;
  has_oa_fulltext: boolean;
  url: string;
  title: string;
  body_text: string | null;
  excerpt: string | null;
  raw: Record<string, unknown> | null;
  published_at: Date | null;
  discovered_at: Date;
  pub_title: string | null;
  pub_summary: string | null;
  pub_category: string | null;
  pub_tags: string[] | null;
  pub_score: number | null;
}

function asDateOnly(value: Date | null): string | null {
  return value && Number.isFinite(value.getTime()) ? value.toISOString().slice(0, 10) : null;
}

function makeResourceId(articleId: string, repository: string, accession: string | null): string {
  const seed = `${articleId}|${repository}|${accession ?? ""}`;
  return `dr_${createHash("sha256").update(seed).digest("hex").slice(0, 20)}`;
}

async function processSyncRow(row: SyncRow, activeProfile: PersonalInterestsConfig): Promise<void> {
  const profile = activeProfile;
  const raw = row.raw ?? {};
  const doi = extractDoiFromRaw(raw) ?? extractDoiFromUrl(row.url);
  const pmid = typeof raw.pmid === "string" && raw.pmid.trim() ? raw.pmid.trim() : null;
  const journal = extractVenueFromRaw(raw);
  const isPreprint = isPreprintMaterial({ url: row.url, doi, sourceTags: row.source_tags, raw });
  const isSoftwareRelease = row.source_id.startsWith("gh-") || row.source_tags.includes("软件更新");
  const isCommunity = row.source_id === "external-evoldir" || row.source_tags.includes("社区");
  const fp = !isSoftwareRelease && !isCommunity ? titleFingerprint(row.title) : null;
  const hasTrueFulltext =
    Boolean(row.has_oa_fulltext) ||
    (Boolean(row.site_fulltext) && Boolean(row.body_text && row.body_text.trim().length >= 8000));
  const evidenceScope = hasTrueFulltext ? "fulltext" : row.body_text || row.excerpt ? "abstract" : "title_only";
  const dateStr = asDateOnly(row.published_at);

  const initialStatus: VersionStatus = isSoftwareRelease
    ? "software_release"
    : isCommunity
      ? "community"
      : isPreprint
        ? "preprint_only"
        : doi || journal || pmid
          ? "published"
          : "unknown";

  const preprintDate = isPreprint ? dateStr : null;
  const onlineDate = !isPreprint && !isSoftwareRelease ? dateStr : null;
  const indexedDate = asDateOnly(row.discovered_at);
  const imageUrl = extractImageUrlFromRaw(raw);

  await sql`
    INSERT INTO evobio_paper_metadata (
      article_id, doi, pmid, journal, version_status, is_preprint,
      preprint_doi, published_doi, title_fingerprint,
      preprint_date, online_date, indexed_date, first_seen_at, evidence_scope, image_url, updated_at
    )
    VALUES (
      ${row.article_id}, ${doi}, ${pmid}, ${journal}, ${initialStatus}, ${isPreprint},
      ${isPreprint ? doi : null}, ${!isPreprint ? doi : null}, ${fp},
      ${preprintDate}, ${onlineDate}, ${indexedDate}, ${row.discovered_at}, ${evidenceScope}, ${imageUrl}, now()
    )
    ON CONFLICT (article_id) DO UPDATE SET
      doi = COALESCE(EXCLUDED.doi, evobio_paper_metadata.doi),
      pmid = COALESCE(EXCLUDED.pmid, evobio_paper_metadata.pmid),
      journal = COALESCE(EXCLUDED.journal, evobio_paper_metadata.journal),
      is_preprint = EXCLUDED.is_preprint,
      preprint_doi = COALESCE(evobio_paper_metadata.preprint_doi, EXCLUDED.preprint_doi),
      published_doi = COALESCE(evobio_paper_metadata.published_doi, EXCLUDED.published_doi),
      title_fingerprint = COALESCE(EXCLUDED.title_fingerprint, evobio_paper_metadata.title_fingerprint),
      preprint_date = COALESCE(evobio_paper_metadata.preprint_date, EXCLUDED.preprint_date),
      online_date = COALESCE(evobio_paper_metadata.online_date, EXCLUDED.online_date),
      evidence_scope = CASE
        WHEN evobio_paper_metadata.evidence_scope = 'fulltext' THEN 'fulltext'
        WHEN evobio_paper_metadata.evidence_scope = 'abstract' AND EXCLUDED.evidence_scope = 'title_only' THEN 'abstract'
        ELSE EXCLUDED.evidence_scope
      END,
      image_url = COALESCE(evobio_paper_metadata.image_url, EXCLUDED.image_url),
      updated_at = now()`;

  // Pair preprint <-> peer-reviewed publication sharing the same normalized title fingerprint.
  if (fp) {
    const [peer] = await sql<{ article_id: string; doi: string | null; is_preprint: boolean; preprint_date: string | null; online_date: string | null }[]>`
      SELECT article_id, doi, is_preprint, preprint_date::text, online_date::text
      FROM evobio_paper_metadata
      WHERE title_fingerprint = ${fp} AND article_id <> ${row.article_id} AND is_preprint <> ${isPreprint}
      ORDER BY updated_at DESC LIMIT 1`;
    if (peer) {
      const preprintDoi = isPreprint ? doi : peer.doi;
      const publishedDoi = isPreprint ? peer.doi : doi;
      const pDate = preprintDate ?? peer.preprint_date;
      const oDate = onlineDate ?? peer.online_date;
      await sql`
        UPDATE evobio_paper_metadata SET
          version_status = 'preprint_and_published',
          linked_article_id = ${peer.article_id},
          preprint_doi = COALESCE(${preprintDoi}, preprint_doi),
          published_doi = COALESCE(${publishedDoi}, published_doi),
          preprint_date = COALESCE(${pDate}::date, preprint_date),
          online_date = COALESCE(${oDate}::date, online_date),
          updated_at = now()
        WHERE article_id = ${row.article_id}`;
      await sql`
        UPDATE evobio_paper_metadata SET
          version_status = 'preprint_and_published',
          linked_article_id = ${row.article_id},
          preprint_doi = COALESCE(${preprintDoi}, preprint_doi),
          published_doi = COALESCE(${publishedDoi}, published_doi),
          preprint_date = COALESCE(${pDate}::date, preprint_date),
          online_date = COALESCE(${oDate}::date, online_date),
          updated_at = now()
        WHERE article_id = ${peer.article_id}`;
    }
  }

  const combinedText = [row.title, row.pub_title, row.pub_summary, row.body_text, row.excerpt].filter(Boolean).join("\n");

  // Update watched software release version when a GitHub Release item arrives.
  if (row.source_id.startsWith("gh-")) {
    const version = parseReleaseVersion(row.title, row.url);
    const summary = (row.pub_summary ?? row.excerpt ?? row.body_text ?? "").slice(0, 600) || null;
    await sql`
      UPDATE evobio_software_packages SET
        latest_version = COALESCE(${version}, latest_version),
        latest_release_at = COALESCE(${row.published_at}, latest_release_at),
        latest_release_url = ${row.url},
        latest_release_summary = COALESCE(${summary}, latest_release_summary),
        latest_article_id = ${row.article_id},
        updated_at = now()
      WHERE source_id = ${row.source_id}
        AND (latest_release_at IS NULL OR ${row.published_at} >= latest_release_at)`;
  } else {
    // Discover new bioinformatics repos referenced by papers/preprints.
    const repos = extractSoftwareRepos(combinedText, row.url);
    const isMethodPaper =
      row.pub_category === "bioinformatics" ||
      row.pub_category === "genome-technology" ||
      (row.pub_tags ?? []).includes("新方法/软件");
    for (const r of repos.slice(0, 5)) {
      if (r.repo) {
        const [existingPkg] = await sql<{ slug: string }[]>`
          SELECT slug FROM evobio_software_packages
          WHERE lower(repo) = lower(${r.repo})
          LIMIT 1`;
        if (existingPkg) {
          let isNewMention = true;
          try {
            const ins = await sql`
              INSERT INTO evobio_software_mentions (slug, article_id, first_seen_at)
              VALUES (${existingPkg.slug}, ${row.article_id}, now())
              ON CONFLICT (slug, article_id) DO NOTHING
              RETURNING slug`;
            isNewMention = ins.length > 0;
          } catch {
            isNewMention = false;
          }
          if (isNewMention) {
            await sql`
              UPDATE evobio_software_packages
              SET mention_count = mention_count + 1, updated_at = now()
              WHERE slug = ${existingPkg.slug}`;
          }
          continue;
        }
      }
      if (!isMethodPaper) continue;
      const inserted = await sql<{ slug: string }[]>`
        INSERT INTO evobio_software_packages (
          slug, name, category, repo, homepage, ecosystem, description,
          watched, discovered_from_article_id, mention_count, first_seen_at, updated_at
        )
        VALUES (
          ${r.slug}, ${r.name}, 'discovered', ${r.repo}, ${r.homepage}, ${r.ecosystem},
          ${(row.pub_title ?? row.title).slice(0, 200)},
          false, ${row.article_id}, 1, ${row.discovered_at}, now()
        )
        ON CONFLICT (slug) DO NOTHING
        RETURNING slug`;
      if (inserted.length > 0) {
        await sql`
          INSERT INTO evobio_software_mentions (slug, article_id, first_seen_at)
          VALUES (${r.slug}, ${row.article_id}, now())
          ON CONFLICT (slug, article_id) DO NOTHING`.catch(() => {});
      }
    }
  }

  // Extract NCBI/ENA/GEO/Zenodo/Dryad data resources.
  const accessions = extractDataAccessions(combinedText);
  const taxonGroup = detectTaxonGroup(combinedText);
  const ncbiAcc = typeof raw.accession === "string" && raw.accession.trim() ? raw.accession.trim() : null;
  const ncbiOrg = typeof raw.organism === "string" && raw.organism.trim() ? raw.organism.trim() : null;
  const ncbiRepo = typeof raw.repository === "string" && raw.repository.trim() ? raw.repository.trim() : null;
  const ncbiType = typeof raw.resourceType === "string" && raw.resourceType.trim() ? raw.resourceType.trim() : null;
  const ncbiSummary = typeof raw.summary === "string" && raw.summary.trim() ? raw.summary.trim() : null;

  if (row.source_id === "external-ncbi-datasets" && ncbiAcc) {
    const id = makeResourceId(row.article_id, ncbiRepo ?? "NCBI Assembly", ncbiAcc);
    await sql`
      INSERT INTO evobio_data_resources (
        id, article_id, accession, repository, resource_type, title, organism, taxon_group, url, summary, published_at, first_seen_at, updated_at
      )
      VALUES (
        ${id}, ${row.article_id}, ${ncbiAcc}, ${ncbiRepo ?? "NCBI Assembly"}, ${ncbiType ?? "reference_genome"},
        ${row.pub_title ?? row.title}, ${ncbiOrg}, ${taxonGroup}, ${row.url}, ${ncbiSummary ?? row.pub_summary ?? row.excerpt},
        ${row.published_at}, ${row.discovered_at}, now()
      )
      ON CONFLICT (id) DO UPDATE SET
        title = EXCLUDED.title,
        summary = COALESCE(EXCLUDED.summary, evobio_data_resources.summary),
        updated_at = now()`;
  } else {
    for (const acc of accessions.slice(0, 4)) {
      const id = makeResourceId(row.article_id, acc.repository, acc.accession);
      await sql`
        INSERT INTO evobio_data_resources (
          id, article_id, accession, repository, resource_type, title, organism, taxon_group, url, summary, published_at, first_seen_at, updated_at
        )
        VALUES (
          ${id}, ${row.article_id}, ${acc.accession}, ${acc.repository}, ${acc.resourceType},
          ${row.pub_title ?? row.title}, ${ncbiOrg}, ${taxonGroup}, ${acc.url},
          ${(row.pub_summary ?? row.excerpt ?? "").slice(0, 400) || null},
          ${row.published_at}, ${row.discovered_at}, now()
        )
        ON CONFLICT (id) DO NOTHING`;
    }
  }

  // Compute independent personal research relevance score & strategy.
  const relevance = scorePersonalRelevance(
    {
      title: row.pub_title ?? row.title,
      text: `${row.title}\n${row.pub_summary ?? ""}\n${(row.body_text ?? row.excerpt ?? "").slice(0, 4000)}`,
      category: row.pub_category,
      tags: row.pub_tags ?? [],
      scientificScore: row.pub_score,
      hasDataAccession: accessions.length > 0 || row.source_id === "external-ncbi-datasets",
    },
    profile,
  );

  await sql`
    INSERT INTO evobio_research_relevance (
      article_id, relevance_score, scientific_score, strategy, matched_topics,
      cross_domain_bridge, connection_note, profile_version, updated_at
    )
    VALUES (
      ${row.article_id}, ${relevance.relevanceScore}, ${relevance.scientificScore}, ${relevance.strategy},
      ${relevance.matchedTopics}, ${relevance.crossDomainBridge}, ${relevance.connectionNote},
      ${relevance.profileVersion}, now()
    )
    ON CONFLICT (article_id) DO UPDATE SET
      relevance_score = EXCLUDED.relevance_score,
      scientific_score = EXCLUDED.scientific_score,
      strategy = EXCLUDED.strategy,
      matched_topics = EXCLUDED.matched_topics,
      cross_domain_bridge = EXCLUDED.cross_domain_bridge,
      connection_note = EXCLUDED.connection_note,
      profile_version = EXCLUDED.profile_version,
      updated_at = now()`;
}

let nullSingleVoteSweepDone = false;
let nullSingleVoteCursor = "";
let nonBioSoftwareSweepDone = false;
let missingRelevanceSweepDone = false;
let missingRelevanceCursor = "";

/**
 * One-time 0-token cleanup for non-bioinfo custom/starred repos previously bucketed into bio categories.
 * Strictly ignores curated watchlist entries that own a registered GitHub Releases source (`source_id IS NOT NULL`).
 */
export async function repairMisclassifiedNonBioSoftware(): Promise<{ reclassified: number }> {
  const rows = await sql<{
    slug: string;
    name: string;
    repo: string | null;
    description: string | null;
  }[]>`
    SELECT slug, name, repo, description
    FROM evobio_software_packages
    WHERE source_id IS NULL
      AND repo IS NOT NULL
      AND category IN ('assembly_structure', 'population_variation', 'comparative_evolution', 'multiomics_singlecell')`;

  let reclassified = 0;
  for (const row of rows) {
    if (!row.repo) continue;
    const sample = {
      fullName: row.repo,
      name: row.name,
      description: row.description,
      htmlUrl: "",
      homepage: null,
      topics: [],
      language: null,
      stargazersCount: 0,
      pushedAt: null,
      archived: false,
      fork: false,
    };
    if (!isBioinfoGithubRepo(sample) && classifySoftwareCategory(sample) === "general_tools") {
      await sql`
        UPDATE evobio_software_packages
        SET category = 'general_tools', updated_at = now()
        WHERE slug = ${row.slug}`;
      reclassified++;
    }
  }
  nonBioSoftwareSweepDone = true;
  return { reclassified };
}

/**
 * Heals historical latest-revision articles whose single-vote score was nulled before
 * scoreNeedsSecondVote()/completeScores() aligned with EVOBIO_SCORE_SINGLE_VOTE / EVOBIO_SCORE_CRITICAL_BAND.
 * Below-threshold rows are backfilled in SQL (0 tokens); above-threshold rows reset grouping state and
 * re-enter queueProcessing() so existing score receipts are reused while reason/grouping/publish complete.
 */
export async function repairNullSingleVoteScores(
  batchLimit = 50,
): Promise<{ backfilledScores: number; requeuedSelected: number }> {
  const candidates = await sql<{
    article_id: string;
    analysis_id: number;
    raw_score: number;
    threshold: number;
  }[]>`
    WITH true_latest_an AS (
      SELECT DISTINCT ON (a.id)
        a.id AS article_id,
        a.processing_queued_at,
        an.id AS analysis_id,
        an.relevance,
        an.score,
        coalesce((an.output->>'scoreRefused')::boolean, false) AS score_refused,
        CASE WHEN jsonb_typeof(an.output->'scores') = 'array' THEN jsonb_array_length(an.output->'scores') ELSE 0 END AS scores_len,
        CASE WHEN jsonb_typeof(an.output->'scores') = 'array' AND jsonb_array_length(an.output->'scores') = 1
          THEN (an.output->'scores'->>0)::int ELSE NULL END AS raw_score,
        (an.output->>'threshold')::numeric AS threshold
      FROM articles a
      JOIN sources s ON s.id = a.source_id
      JOIN analyses an ON an.article_id = a.id AND an.input_revision = a.revision
      WHERE s.participation_mode = 'editorial'
        AND a.processing_state = 'analyzed'
        AND a.id > ${nullSingleVoteCursor}
      ORDER BY a.id ASC, an.id DESC
    )
    SELECT article_id, analysis_id, raw_score, threshold::float8 AS threshold
    FROM true_latest_an
    WHERE processing_queued_at IS NULL
      AND relevance = 'pass'
      AND score IS NULL
      AND score_refused = false
      AND scores_len = 1
      AND raw_score IS NOT NULL
      AND threshold IS NOT NULL
    ORDER BY article_id ASC
    LIMIT ${batchLimit}`;

  let backfilledScores = 0;
  let requeuedSelected = 0;

  for (const row of candidates) {
    nullSingleVoteCursor = row.article_id;
    const scoreRun = {
      model: "m",
      threshold: row.threshold,
      values: [row.raw_score],
      receiptIds: [],
      reused: true,
    };
    const resolved = shownScore(scoreRun);
    if (resolved === null) continue;

    if (scoresSelect(scoreRun)) {
      await sql.begin(async (tx) => {
        await tx`UPDATE articles SET grouping_status = 'pending', selection_adds_value = NULL WHERE id = ${row.article_id}`;
        await queueProcessing(row.article_id, { db: tx });
      });
      requeuedSelected++;
    } else {
      await sql.begin(async (tx) => {
        const updated = await tx`UPDATE analyses SET score = ${row.raw_score} WHERE id = ${row.analysis_id} AND score IS NULL RETURNING id`;
        if (updated.length > 0) {
          await tx`
            UPDATE publications
            SET score = ${row.raw_score}, updated_at = now()
            WHERE article_id = ${row.article_id}
              AND (analysis_id = ${row.analysis_id} OR analysis_id IS NULL)
              AND score IS NULL`;
        }
      });
      backfilledScores++;
    }
  }

  if (candidates.length < batchLimit) {
    nullSingleVoteSweepDone = true;
  }
  return { backfilledScores, requeuedSelected };
}

/**
 * 0-Token historical backfill for imported/backfilled articles whose personal relevance row was skipped
 * when legacy code passed undefined `activeProfile.version` into PostgreSQL.
 */
export async function repairMissingPersonalRelevance(
  batchLimit = 200,
  activeProfile?: PersonalInterestsConfig,
): Promise<{ backfilled: number }> {
  const rows = await sql<{
    article_id: string;
    title: string;
    pub_title: string | null;
    pub_summary: string | null;
    body_text: string | null;
    excerpt: string | null;
    pub_category: string | null;
    pub_tags: string[] | null;
    pub_score: number | null;
  }[]>`
    SELECT
      a.id AS article_id,
      a.title,
      p.title AS pub_title,
      p.summary AS pub_summary,
      a.body_text,
      a.excerpt,
      p.category AS pub_category,
      p.tags AS pub_tags,
      p.score AS pub_score
    FROM articles a
    LEFT JOIN publications p ON p.article_id = a.id
    LEFT JOIN evobio_research_relevance rr ON rr.article_id = a.id
    WHERE rr.article_id IS NULL
      AND (p.visibility = 'public' OR EXISTS (SELECT 1 FROM evobio_paper_metadata m WHERE m.article_id = a.id))
      AND a.id > ${missingRelevanceCursor}
    ORDER BY a.id ASC
    LIMIT ${batchLimit}`;

  if (rows.length === 0) {
    missingRelevanceSweepDone = true;
    return { backfilled: 0 };
  }

  const profile = activeProfile ?? applyWeightOverrides(
    loadPersonalProfile(REPO_ROOT),
    await loadActiveCalibrationOverrides().catch(() => null),
  );

  let backfilled = 0;
  for (const row of rows) {
    missingRelevanceCursor = row.article_id;
    const rel = scorePersonalRelevance(
      {
        title: row.pub_title ?? row.title,
        text: `${row.title}\n${row.pub_summary ?? ""}\n${(row.body_text ?? row.excerpt ?? "").slice(0, 4000)}`,
        category: row.pub_category,
        tags: row.pub_tags ?? [],
        scientificScore: row.pub_score,
        hasDataAccession: false,
      },
      profile,
    );
    const ins = await sql`
      INSERT INTO evobio_research_relevance (
        article_id, relevance_score, scientific_score, strategy, matched_topics,
        cross_domain_bridge, connection_note, profile_version, updated_at
      )
      VALUES (
        ${row.article_id}, ${rel.relevanceScore}, ${rel.scientificScore}, ${rel.strategy},
        ${rel.matchedTopics}, ${rel.crossDomainBridge}, ${rel.connectionNote},
        ${rel.profileVersion}, now()
      )
      ON CONFLICT (article_id) DO NOTHING
      RETURNING article_id`;
    if (ins.length > 0) backfilled++;
  }

  if (rows.length < batchLimit) {
    missingRelevanceSweepDone = true;
  }
  return { backfilled };
}

/** Sync recently created or updated articles into the V2.0 intelligence tables. */
export async function syncRecentArticles(limit = 80): Promise<{ synced: number }> {
  const baseProfile = loadPersonalProfile(REPO_ROOT);
  const overrides = await loadActiveCalibrationOverrides();
  const activeProfile = applyWeightOverrides(baseProfile, overrides);

  if (!nullSingleVoteSweepDone) {
    await repairNullSingleVoteScores(50);
  }
  if (!nonBioSoftwareSweepDone) {
    await repairMisclassifiedNonBioSoftware();
  }
  if (!missingRelevanceSweepDone) {
    await repairMissingPersonalRelevance(200, activeProfile);
  }
  const rows = await sql<SyncRow[]>`
    SELECT
      a.id AS article_id,
      a.source_id,
      s.kind AS source_kind,
      s.tags AS source_tags,
      s.site_fulltext,
      (e.oa_fulltext_excerpt IS NOT NULL AND length(btrim(e.oa_fulltext_excerpt)) >= 300) AS has_oa_fulltext,
      a.url,
      a.title,
      a.body_text,
      a.excerpt,
      a.raw,
      a.published_at,
      a.discovered_at,
      p.title AS pub_title,
      p.summary AS pub_summary,
      p.category AS pub_category,
      p.tags AS pub_tags,
      p.score AS pub_score
    FROM articles a
    JOIN sources s ON s.id = a.source_id
    LEFT JOIN publications p ON p.article_id = a.id
    LEFT JOIN evobio_paper_metadata m ON m.article_id = a.id
    LEFT JOIN evobio_paper_enrichment e ON e.article_id = a.id
    WHERE s.participation_mode = 'editorial'
      AND (m.article_id IS NULL OR m.updated_at < GREATEST(a.updated_at, COALESCE(p.updated_at, a.updated_at)))
    ORDER BY a.discovered_at DESC
    LIMIT ${limit}`;
  for (const row of rows) {
    await processSyncRow(row, activeProfile);
  }
  return { synced: rows.length };
}
