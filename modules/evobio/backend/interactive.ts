// Interactive self-management services for EvoBioRadar V6.0:
// custom software, focal labs (with live OpenAlex search/sync), custom journals, and archive year/month tree.
// Uses guardedFetch exclusively (never bare fetch).
import { REPO_ROOT } from "@aihot/backend/config";
import { sql } from "@aihot/backend/db";
import { guardedFetch } from "@aihot/backend/lib/http-fetch";
import { collectSource } from "@aihot/backend/sources/collect";
import {
  extractCorrespondingAuthorName,
  inferLabDomainFromTopics,
  loadFocalLabsConfig,
  mergeBibtexIntoLabData,
  normalizeGoogleScholarId,
  normalizeOpenAlexAuthorId,
  normalizeOrcid,
  parseExtraOpenAlexIds,
  parseOrcidPersonName,
  parseScholarBibtexWorks,
} from "./labs-math.ts";
import { parseCrossrefWork, parseEuropePmcSearch, parseOpenAlexWork } from "./enrichment-parsers.ts";
import { enrichLabWorksByDoiViaOpenAlex, syncLabRecord, translateLabWorksTitles } from "./labs-sync.ts";
import { invalidatePiMatcherCache } from "./queries.ts";
import {
  buildCustomJournalSourceConfig,
  buildIssnProviderConfig,
  normalizeGithubRepo,
  normalizeIssn,
  type IssnJournalProvider,
} from "./preferences-math.ts";
import type {
  ArchiveMonthGroup,
  CustomJournalItem,
  CustomJournalMode,
  FocalLabDomain,
  JournalSearchHit,
  LabEraItem,
  LabWorkItem,
  OpenAlexAuthorSearchHit,
  ResolveArticlePiResponse,
  ResolvedPiCandidate,
} from "../shared/types.ts";

function scholarlyHeaders(): Record<string, string> {
  const mailto = process.env.SCHOLARLY_MAILTO?.trim();
  return {
    accept: "application/json",
    "user-agent": mailto
      ? `EvoBioRadar/6.0 (mailto:${mailto})`
      : "EvoBioRadar/6.0 (https://github.com/KKKKhazix/AIHOT)",
  };
}

function buildGithubReleasesConfig(fullRepo: string): Record<string, unknown> {
  return {
    url: `https://api.github.com/repos/${fullRepo}/releases?per_page=8`,
    mode: "json_api",
    titlePaths: ["name", "tag_name"],
    urlTemplate: "{raw:html_url}",
    summaryPaths: ["body"],
    summaryIsBody: true,
    authorPaths: ["author.login"],
    publishedAtPath: "published_at",
    publishedAtUtcOffset: "+00:00",
    externalIdPath: "id",
    requireBoolean: { path: "draft", equals: false },
    _aihot: { initialBackfillLimit: 3 },
  };
}

// ── Software Management ────────────────────────────────────────────────────────────────────

export async function addCustomSoftware(input: {
  name: string;
  repo?: string | null;
  homepage?: string | null;
  category?: string;
  ecosystem?: string;
  description?: string | null;
}): Promise<{ slug: string; sourceId: string | null; repo: string | null }> {
  const name = input.name.trim();
  const parsedGh = normalizeGithubRepo(input.repo);
  const slug = parsedGh
    ? parsedGh.slug
    : `sw-${name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 48) || "tool"}`;
  const repo = parsedGh?.fullRepo ?? (input.repo?.trim() || null);
  const homepage = input.homepage?.trim() || parsedGh?.homepage || null;
  const ecosystem = parsedGh ? "github" : (input.ecosystem?.trim() || "other");
  const category = input.category?.trim() || "assembly_structure";
  const description = input.description?.trim() || null;
  let sourceId: string | null = null;

  if (parsedGh) {
    sourceId = parsedGh.sourceId;
    const cfg = buildGithubReleasesConfig(parsedGh.fullRepo);
    await sql`
      INSERT INTO sources (
        id, name, kind, config, tags, tier, participation_mode,
        interval_minutes, site_fulltext, syndicate_fulltext, enabled, next_fetch_at, updated_at
      )
      VALUES (
        ${sourceId}, ${`${name} · GitHub Releases`}, 'json_list', ${sql.json(cfg as never)},
        ${["软件更新", "GitHub"]}, 'T1', 'editorial', 1440, false, false, true, now(), now()
      )
      ON CONFLICT (id) DO UPDATE SET
        name = EXCLUDED.name,
        config = EXCLUDED.config,
        enabled = true,
        next_fetch_at = now(),
        updated_at = now()`;
  }

  const [existingByRepo] = repo
    ? await sql<{ slug: string }[]>`
        SELECT slug FROM evobio_software_packages WHERE lower(repo) = lower(${repo}) LIMIT 1`
    : [];
  const finalSlug = existingByRepo?.slug ?? slug;

  await sql`
    INSERT INTO evobio_software_packages (
      slug, name, category, repo, homepage, ecosystem, description, watched, source_id, first_seen_at, updated_at
    )
    VALUES (
      ${finalSlug}, ${name}, ${category}, ${repo}, ${homepage}, ${ecosystem}, ${description},
      true, ${sourceId}, now(), now()
    )
    ON CONFLICT (slug) DO UPDATE SET
      name = EXCLUDED.name,
      category = EXCLUDED.category,
      repo = COALESCE(EXCLUDED.repo, evobio_software_packages.repo),
      homepage = COALESCE(EXCLUDED.homepage, evobio_software_packages.homepage),
      ecosystem = EXCLUDED.ecosystem,
      description = COALESCE(EXCLUDED.description, evobio_software_packages.description),
      watched = true,
      source_id = COALESCE(EXCLUDED.source_id, evobio_software_packages.source_id),
      updated_at = now()`;

  return { slug: finalSlug, sourceId, repo };
}

export async function setSoftwareWatched(slug: string, watched: boolean): Promise<{ ok: boolean; sourceId: string | null }> {
  const [sw] = await sql<{ slug: string; name: string; repo: string | null; source_id: string | null }[]>`
    SELECT slug, name, repo, source_id FROM evobio_software_packages WHERE slug = ${slug}`;
  if (!sw) return { ok: false, sourceId: null };

  let sourceId = sw.source_id;
  if (watched && !sourceId && sw.repo) {
    const parsedGh = normalizeGithubRepo(sw.repo);
    if (parsedGh) {
      sourceId = parsedGh.sourceId;
      const cfg = buildGithubReleasesConfig(parsedGh.fullRepo);
      await sql`
        INSERT INTO sources (
          id, name, kind, config, tags, tier, participation_mode,
          interval_minutes, site_fulltext, syndicate_fulltext, enabled, next_fetch_at, updated_at
        )
        VALUES (
          ${sourceId}, ${`${sw.name} · GitHub Releases`}, 'json_list', ${sql.json(cfg as never)},
          ${["软件更新", "GitHub"]}, 'T1', 'editorial', 1440, false, false, true, now(), now()
        )
        ON CONFLICT (id) DO UPDATE SET enabled = true, next_fetch_at = now(), updated_at = now()`;
    }
  } else if (sourceId) {
    await sql`UPDATE sources SET enabled = ${watched}, updated_at = now() WHERE id = ${sourceId}`;
  }

  await sql`
    UPDATE evobio_software_packages
    SET watched = ${watched}, source_id = COALESCE(${sourceId}, source_id), updated_at = now()
    WHERE slug = ${slug}`;
  return { ok: true, sourceId };
}

export async function updateSoftwarePackage(
  slug: string,
  patch: { watched?: boolean; category?: string },
): Promise<{ ok: boolean; sourceId: string | null; category?: string }> {
  let sourceId: string | null = null;
  if (patch.watched !== undefined) {
    const res = await setSoftwareWatched(slug, patch.watched);
    if (!res.ok) return { ok: false, sourceId: null };
    sourceId = res.sourceId;
  }
  const cat = patch.category?.trim();
  if (cat) {
    const [row] = await sql<{ slug: string; source_id: string | null; category: string }[]>`
      UPDATE evobio_software_packages
      SET category = ${cat.slice(0, 60)}, updated_at = now()
      WHERE slug = ${slug}
      RETURNING slug, source_id, category`;
    if (!row) return { ok: false, sourceId: null };
    return { ok: true, sourceId: sourceId ?? row.source_id, category: row.category };
  }
  if (patch.watched === undefined) return { ok: false, sourceId: null };
  return { ok: true, sourceId };
}

export async function deleteCustomSoftware(slug: string): Promise<boolean> {
  const [sw] = await sql<{ source_id: string | null }[]>`
    SELECT source_id FROM evobio_software_packages WHERE slug = ${slug}`;
  if (!sw) return false;
  if (sw.source_id) {
    await sql`UPDATE sources SET enabled = false, updated_at = now() WHERE id = ${sw.source_id}`;
  }
  await sql`DELETE FROM evobio_software_packages WHERE slug = ${slug}`;
  return true;
}

// ── Focal Labs Management ──────────────────────────────────────────────────────────────────

function stripPrefix(raw: unknown, re: RegExp): string | null {
  if (typeof raw !== "string" || !raw.trim()) return null;
  return raw.trim().replace(re, "").replace(/\/+$/, "") || null;
}

function mapOpenAlexAuthorHit(r: Record<string, unknown>): OpenAlexAuthorSearchHit | null {
  const id = stripPrefix(r.id, /^https?:\/\/openalex\.org\//i);
  if (!id) return null;
  const affs = Array.isArray(r.last_known_institutions)
    ? r.last_known_institutions
    : r.last_known_institution
      ? [r.last_known_institution]
      : [];
  const inst = (affs[0] ?? null) as { display_name?: unknown; ror?: unknown; country_code?: unknown } | null;
  const stats = r.summary_stats as { h_index?: unknown } | undefined;
  return {
    openalexAuthorId: id,
    displayName: String(r.display_name ?? ""),
    orcid: stripPrefix(r.orcid, /^https?:\/\/orcid\.org\//i),
    institutionName: typeof inst?.display_name === "string" ? inst.display_name.trim() : null,
    institutionRor: stripPrefix(inst?.ror, /^https?:\/\/ror\.org\//i),
    country: typeof inst?.country_code === "string" ? inst.country_code.trim().toUpperCase() : null,
    worksCount: typeof r.works_count === "number" ? Math.max(0, Math.floor(r.works_count)) : 0,
    citedByCount: typeof r.cited_by_count === "number" ? Math.max(0, Math.floor(r.cited_by_count)) : 0,
    hIndex: typeof stats?.h_index === "number" ? Math.max(0, Math.floor(stats.h_index)) : null,
  };
}

/**
 * Search scholars by ORCID (URL or bare ID), OpenAlex author ID, or PI name.
 * Falls back to ORCID Public API v3.0 when OpenAlex has not yet linked an ORCID string.
 */
export async function searchOpenAlexAuthors(query: string): Promise<OpenAlexAuthorSearchHit[]> {
  const q = query.trim();
  if (!q) return [];
  const mailto = process.env.SCHOLARLY_MAILTO?.trim();
  const headers = scholarlyHeaders();
  const mailSuffix = mailto ? `mailto=${encodeURIComponent(mailto)}` : "";

  // 1) ORCID mode: 0000-0002-1825-0097 or https://orcid.org/0000-0002-1825-0097
  const orcid = normalizeOrcid(q);
  if (orcid) {
    const filterQs = new URLSearchParams({ filter: `orcid:https://orcid.org/${orcid}`, per_page: "6" });
    if (mailto) filterQs.set("mailto", mailto);
    try {
      const res = await guardedFetch(`https://api.openalex.org/authors?${filterQs.toString()}`, {
        headers,
        timeoutMs: 15_000,
        maxBytes: 2 * 1024 * 1024,
      });
      if (res.status >= 200 && res.status < 300) {
        const parsed = JSON.parse(res.text()) as { results?: Array<Record<string, unknown>> };
        const hits = (parsed.results ?? []).map(mapOpenAlexAuthorHit).filter((h): h is OpenAlexAuthorSearchHit => Boolean(h));
        if (hits.length > 0) return hits;
      }
    } catch {
      // Try direct ORCID endpoint below.
    }

    try {
      const directUrl = `https://api.openalex.org/authors/https://orcid.org/${orcid}${mailSuffix ? `?${mailSuffix}` : ""}`;
      const res = await guardedFetch(directUrl, {
        headers,
        timeoutMs: 15_000,
        maxBytes: 2 * 1024 * 1024,
      });
      if (res.status >= 200 && res.status < 300) {
        const hit = mapOpenAlexAuthorHit(JSON.parse(res.text()) as Record<string, unknown>);
        if (hit) return [hit];
      }
    } catch {
      // Fallback to ORCID Public API below.
    }

    try {
      const orcidRes = await guardedFetch(`https://pub.orcid.org/v3.0/${orcid}/person`, {
        headers: { accept: "application/json", "user-agent": headers["user-agent"]! },
        timeoutMs: 15_000,
        maxBytes: 1 * 1024 * 1024,
      });
      if (orcidRes.status >= 200 && orcidRes.status < 300) {
        const realName = parseOrcidPersonName(JSON.parse(orcidRes.text()));
        if (realName) {
          const nameQs = new URLSearchParams({ search: realName, per_page: "6" });
          if (mailto) nameQs.set("mailto", mailto);
          const byNameRes = await guardedFetch(`https://api.openalex.org/authors?${nameQs.toString()}`, {
            headers,
            timeoutMs: 15_000,
            maxBytes: 2 * 1024 * 1024,
          });
          if (byNameRes.status >= 200 && byNameRes.status < 300) {
            const parsed = JSON.parse(byNameRes.text()) as { results?: Array<Record<string, unknown>> };
            const hits = (parsed.results ?? []).map(mapOpenAlexAuthorHit).filter((h): h is OpenAlexAuthorSearchHit => Boolean(h));
            if (hits.length > 0) {
              return hits.map((h, i) => (i === 0 && !h.orcid ? { ...h, orcid } : h));
            }
          }
          // Return synthetic ORCID record so user can still add the scholar even if unindexed in OpenAlex.
          return [{
            openalexAuthorId: `orcid-${orcid}`,
            displayName: realName,
            orcid,
            institutionName: null,
            institutionRor: null,
            country: null,
            worksCount: 0,
            citedByCount: 0,
            hIndex: null,
          }];
        }
      }
    } catch {
      // Fall through to empty result.
    }
    return [];
  }

  // 2) OpenAlex Author ID mode: A1234567890
  const oaId = normalizeOpenAlexAuthorId(q);
  if (oaId) {
    try {
      const res = await guardedFetch(`https://api.openalex.org/authors/${oaId}${mailSuffix ? `?${mailSuffix}` : ""}`, {
        headers,
        timeoutMs: 15_000,
        maxBytes: 2 * 1024 * 1024,
      });
      if (res.status >= 200 && res.status < 300) {
        const hit = mapOpenAlexAuthorHit(JSON.parse(res.text()) as Record<string, unknown>);
        return hit ? [hit] : [];
      }
    } catch {
      return [];
    }
    return [];
  }

  // 3) Name search mode
  const qs = new URLSearchParams({ search: q, per_page: "6" });
  if (mailto) qs.set("mailto", mailto);
  const res = await guardedFetch(`https://api.openalex.org/authors?${qs.toString()}`, {
    headers,
    timeoutMs: 15_000,
    maxBytes: 2 * 1024 * 1024,
  });
  if (res.status < 200 || res.status >= 300) return [];
  const parsed = JSON.parse(res.text()) as { results?: Array<Record<string, unknown>> };
  return (parsed.results ?? []).map(mapOpenAlexAuthorHit).filter((h): h is OpenAlexAuthorSearchHit => Boolean(h));
}

export async function syncSingleFocalLab(slug: string): Promise<{ ok: boolean; worksCount: number; citedByCount: number }> {
  const [lab] = await sql<{
    slug: string;
    pi_name: string;
    institution: string;
    orcid: string | null;
    openalex_author_id: string | null;
    extra_openalex_ids: string[] | null;
    focus_areas: string[] | null;
    recent_works: LabWorkItem[] | null;
    foundational_works: LabWorkItem[] | null;
    topic_evolution: LabEraItem[] | null;
  }[]>`
    SELECT slug, pi_name, institution, orcid, openalex_author_id, extra_openalex_ids, focus_areas, recent_works, foundational_works, topic_evolution
    FROM evobio_focal_labs WHERE slug = ${slug}`;
  if (!lab) return { ok: false, worksCount: 0, citedByCount: 0 };

  const cfgHint = loadFocalLabsConfig(REPO_ROOT).labs.find((l) => l.slug === slug);
  const res = await syncLabRecord({
    slug: lab.slug,
    piName: lab.pi_name,
    institution: lab.institution,
    orcid: lab.orcid,
    openalexAuthorId: lab.openalex_author_id,
    extraOpenalexIds: lab.extra_openalex_ids ?? [],
    focusAreas: lab.focus_areas ?? cfgHint?.focusAreas ?? [],
    searchQuery: cfgHint?.searchQuery ?? lab.pi_name,
    institutionHint: cfgHint?.institutionHint ?? lab.institution,
    prevRecent: lab.recent_works,
    prevFoundational: lab.foundational_works,
    prevEvolution: lab.topic_evolution,
  });
  invalidatePiMatcherCache();
  return { ok: res.ok, worksCount: res.worksCount, citedByCount: res.citedByCount };
}

/** Resolve corresponding PI affiliation, ORCID, OpenAlex Author ID, and inferred domain for an article on demand. */
export async function resolveArticlePi(articleId: string): Promise<ResolveArticlePiResponse> {
  const [row] = await sql<{
    title: string | null;
    author: string | null;
    doi: string | null;
    pmid: string | null;
    matched_topics: string[] | null;
    institution_name: string | null;
    institution_country: string | null;
    institution_ror: string | null;
    corresponding_orcid: string | null;
  }[]>`
    SELECT
      a.title,
      a.author,
      COALESCE(m.doi, m.published_doi, m.preprint_doi) AS doi,
      m.pmid,
      r.matched_topics,
      e.institution_name,
      e.institution_country,
      e.institution_ror,
      e.corresponding_orcid
    FROM articles a
    LEFT JOIN evobio_paper_metadata m ON m.article_id = a.id
    LEFT JOIN evobio_research_relevance r ON r.article_id = a.id
    LEFT JOIN evobio_paper_enrichment e ON e.article_id = a.id
    WHERE a.id = ${articleId}
    LIMIT 1`;

  if (!row) {
    return { articleId, inferredDomain: "wgd_fish", primary: null, candidates: [] };
  }

  const inferredDomain = inferLabDomainFromTopics(row.matched_topics ?? [], row.title);
  let piName = extractCorrespondingAuthorName(row.author);
  let institution = row.institution_name?.trim() || null;
  let country = row.institution_country?.trim() || null;
  let ror = row.institution_ror?.trim() || null;
  let orcid = normalizeOrcid(row.corresponding_orcid);
  let openalexAuthorId: string | null = null;
  let primarySource: ResolvedPiCandidate["source"] = institution ? "enrichment" : "article_author";

  const headers = scholarlyHeaders();
  const mailto = process.env.SCHOLARLY_MAILTO?.trim();
  const openalexKey = process.env.OPENALEX_API_KEY?.trim();

  // Opportunistic DOI lookup to fill missing affiliation / ORCID / OpenAlex author ID
  const cleanDoi = row.doi?.trim().replace(/^https?:\/\/(?:dx\.)?doi\.org\//i, "").replace(/^doi:\s*/i, "") || null;
  let fetchedNewEnrich = false;
  if (cleanDoi && (!institution || !openalexAuthorId || !orcid)) {
    try {
      const qs = new URLSearchParams();
      if (mailto) qs.set("mailto", mailto);
      if (openalexKey) qs.set("api_key", openalexKey);
      const oaRes = await guardedFetch(
        `https://api.openalex.org/works/https://doi.org/${encodeURIComponent(cleanDoi)}${qs.toString() ? `?${qs.toString()}` : ""}`,
        { headers, route: "direct-first", timeoutMs: 10_000, maxBytes: 2 * 1024 * 1024 },
      );
      if (oaRes.status >= 200 && oaRes.status < 300) {
        const oaRaw = JSON.parse(oaRes.text()) as Record<string, unknown>;
        const oa = parseOpenAlexWork(oaRaw);
        const authorships = Array.isArray(oaRaw.authorships) ? oaRaw.authorships : [];
        const picked =
          authorships.find((a) => a && typeof a === "object" && (a as { is_corresponding?: unknown }).is_corresponding === true) ??
          authorships.find((a) => a && typeof a === "object" && (a as { author_position?: unknown }).author_position === "last") ??
          authorships[authorships.length - 1];
        if (picked && typeof picked === "object") {
          const p = picked as { author?: { id?: unknown; display_name?: unknown; orcid?: unknown } };
          const dName = typeof p.author?.display_name === "string" ? p.author.display_name.trim() : "";
          if (dName) piName = dName;
          const aId = normalizeOpenAlexAuthorId(typeof p.author?.id === "string" ? p.author.id : null);
          if (aId) openalexAuthorId = aId;
          const aOrcid = normalizeOrcid(typeof p.author?.orcid === "string" ? p.author.orcid : null);
          if (aOrcid && !orcid) {
            orcid = aOrcid;
            fetchedNewEnrich = true;
          }
        }
        if (oa.institutionName && !institution) {
          institution = oa.institutionName;
          primarySource = "openalex_work";
          fetchedNewEnrich = true;
        }
        if (oa.institutionCountry && !country) {
          country = oa.institutionCountry;
          fetchedNewEnrich = true;
        }
        if (oa.institutionRor && !ror) {
          ror = oa.institutionRor;
          fetchedNewEnrich = true;
        }
      }
    } catch {
      // Non-fatal fallback below.
    }

    if (!institution) {
      try {
        const crRes = await guardedFetch(
          `https://api.crossref.org/works/${encodeURIComponent(cleanDoi)}${mailto ? `?mailto=${encodeURIComponent(mailto)}` : ""}`,
          { headers, route: "direct-first", timeoutMs: 8_000, maxBytes: 2 * 1024 * 1024 },
        );
        if (crRes.status >= 200 && crRes.status < 300) {
          const cr = parseCrossrefWork(JSON.parse(crRes.text()), cleanDoi);
          if (cr.correspondingAuthorName && !piName) piName = cr.correspondingAuthorName;
          if (cr.institutionName) {
            institution = cr.institutionName;
            primarySource = "crossref";
            fetchedNewEnrich = true;
          }
          if (cr.correspondingOrcid && !orcid) {
            orcid = normalizeOrcid(cr.correspondingOrcid);
            fetchedNewEnrich = true;
          }
        }
      } catch {
        // Non-fatal fallback below.
      }
    }

    if (!institution) {
      try {
        const epmcUrl = `https://www.ebi.ac.uk/europepmc/webservices/rest/search?query=${encodeURIComponent(`DOI:"${cleanDoi}"`)}&format=json&resultType=core&pageSize=1`;
        const epRes = await guardedFetch(epmcUrl, { headers, route: "direct-first", timeoutMs: 8_000, maxBytes: 2 * 1024 * 1024 });
        if (epRes.status >= 200 && epRes.status < 300) {
          const ep = parseEuropePmcSearch(JSON.parse(epRes.text()));
          if (ep.correspondingAuthorName && !piName) piName = ep.correspondingAuthorName;
          if (ep.institutionName) {
            institution = ep.institutionName;
            primarySource = "europepmc";
            fetchedNewEnrich = true;
          }
          if (ep.correspondingOrcid && !orcid) {
            orcid = normalizeOrcid(ep.correspondingOrcid);
            fetchedNewEnrich = true;
          }
        }
      } catch {
        // Ignore network errors.
      }
    }
  }

  // Persist newly discovered affiliation/ORCID back into enrichment so subsequent opens cost 0 network.
  if (fetchedNewEnrich && (institution || orcid || ror || country)) {
    await sql`
      INSERT INTO evobio_paper_enrichment (
        article_id, enrichment_status, institution_name, institution_ror, institution_country, corresponding_orcid, enriched_at, attempts, updated_at
      )
      VALUES (
        ${articleId}, 'enriched', ${institution}, ${ror}, ${country}, ${orcid}, now(), 1, now()
      )
      ON CONFLICT (article_id) DO UPDATE SET
        institution_name = COALESCE(evobio_paper_enrichment.institution_name, EXCLUDED.institution_name),
        institution_ror = COALESCE(evobio_paper_enrichment.institution_ror, EXCLUDED.institution_ror),
        institution_country = COALESCE(evobio_paper_enrichment.institution_country, EXCLUDED.institution_country),
        corresponding_orcid = COALESCE(evobio_paper_enrichment.corresponding_orcid, EXCLUDED.corresponding_orcid),
        updated_at = now()`.catch(() => {});
  }

  const candidates: ResolvedPiCandidate[] = [];
  const seenKeys = new Set<string>();
  const pushCand = (c: ResolvedPiCandidate) => {
    const key = (c.openalexAuthorId ? `oa:${c.openalexAuthorId}` : c.orcid ? `orcid:${c.orcid}` : `name:${c.piName.toLowerCase()}|${(c.institution ?? "").toLowerCase()}`);
    if (seenKeys.has(key) || candidates.length >= 6) return;
    seenKeys.add(key);
    candidates.push(c);
  };

  if (piName && (institution || orcid || openalexAuthorId)) {
    pushCand({
      piName,
      institution,
      country,
      orcid,
      openalexAuthorId,
      institutionRor: ror,
      source: primarySource,
    });
  }

  // Query OpenAlex author search to surface disambiguation candidates / fill missing institution
  const searchQuery = orcid || piName || "";
  if (searchQuery) {
    try {
      const hits = await searchOpenAlexAuthors(searchQuery);
      for (const h of hits.slice(0, 5)) {
        pushCand({
          piName: h.displayName || piName || "",
          institution: h.institutionName,
          country: h.country,
          orcid: h.orcid,
          openalexAuthorId: h.openalexAuthorId.startsWith("orcid-") ? null : h.openalexAuthorId,
          institutionRor: h.institutionRor,
          worksCount: h.worksCount,
          citedByCount: h.citedByCount,
          source: "openalex_search",
        });
      }
    } catch {
      // Keep local/work-level candidates.
    }
  }

  if (candidates.length === 0 && piName) {
    pushCand({
      piName,
      institution,
      country,
      orcid,
      openalexAuthorId,
      institutionRor: ror,
      source: "article_author",
    });
  }

  return {
    articleId,
    inferredDomain,
    primary: candidates[0] ?? null,
    candidates,
  };
}

/** Import Google Scholar (or general) BibTeX entries and merge/deduplicate into a focal lab's works. */
export async function importLabBibtex(
  slug: string,
  bibtex: string,
  opts: { replace?: boolean } = {},
): Promise<{ ok: boolean; parsed: number; added: number; updated: number; stored: number; totalWorks: number; enrichedCount?: number }> {
  const [lab] = await sql<{
    slug: string;
    works_count: number;
    cited_by_count: number;
    h_index: number | null;
    focus_areas: string[] | null;
    yearly_works: Record<string, number> | null;
    recent_works: LabWorkItem[] | null;
    foundational_works: LabWorkItem[] | null;
    topic_evolution: LabEraItem[] | null;
  }[]>`
    SELECT slug, works_count, cited_by_count, h_index, focus_areas, yearly_works, recent_works, foundational_works, topic_evolution
    FROM evobio_focal_labs WHERE slug = ${slug}`;
  if (!lab) return { ok: false, parsed: 0, added: 0, updated: 0, stored: 0, totalWorks: 0 };

  const parsed = parseScholarBibtexWorks(bibtex);
  if (parsed.length === 0) {
    return { ok: false, parsed: 0, added: 0, updated: 0, stored: 0, totalWorks: lab.works_count };
  }

  // Zero-homonym DOI batch enrichment via OpenAlex before recalculating eras/citations/representative works.
  const { works: incoming, enrichedCount } = await enrichLabWorksByDoiViaOpenAlex(parsed);
  const replace = Boolean(opts.replace);

  const merged = mergeBibtexIntoLabData(
    {
      worksCount: lab.works_count,
      recentWorks: lab.recent_works ?? [],
      foundationalWorks: lab.foundational_works ?? [],
      topicEvolution: lab.topic_evolution ?? [],
    },
    incoming,
    { replace, focusAreas: lab.focus_areas ?? [] },
  );

  const nextYearly: Record<string, number> = replace ? { ...merged.yearlyWorks } : { ...(lab.yearly_works ?? {}) };
  if (!replace) {
    for (const [y, cnt] of Object.entries(merged.yearlyWorks)) {
      nextYearly[y] = Math.max(nextYearly[y] ?? 0, cnt);
    }
  }

  await sql`
    UPDATE evobio_focal_labs SET
      works_count = ${merged.worksCount},
      cited_by_count = CASE WHEN ${replace} THEN ${merged.citedByCount} ELSE GREATEST(cited_by_count, ${merged.citedByCount}) END,
      h_index = CASE
        WHEN ${replace} THEN ${merged.hIndex}::int
        WHEN ${merged.hIndex}::int IS NULL THEN h_index
        ELSE GREATEST(coalesce(h_index, 0), ${merged.hIndex}::int)
      END,
      yearly_works = ${sql.json(nextYearly as never)},
      topic_evolution = ${sql.json(merged.topicEvolution as never)},
      foundational_works = ${sql.json(merged.foundationalWorks as never)},
      recent_works = ${sql.json(merged.recentWorks as never)},
      sync_status = CASE WHEN sync_status = 'pending' THEN 'synced' ELSE sync_status END,
      updated_at = now()
    WHERE slug = ${slug}`;

  invalidatePiMatcherCache();
  void translateLabWorksTitles(slug, 1).catch(() => {});
  return { ok: true, parsed: incoming.length, added: merged.added, updated: merged.updated, stored: merged.stored, totalWorks: merged.worksCount, enrichedCount };
}

export async function addCustomFocalLab(input: {
  piName: string;
  labName?: string;
  institution: string;
  country?: string | null;
  domain: FocalLabDomain;
  orcid?: string | null;
  openalexAuthorId?: string | null;
  extraOpenalexIds?: string[];
  googleScholarId?: string | null;
  institutionRor?: string | null;
  focusAreas?: string[];
  relevanceToMe?: string | null;
  keyTools?: string[];
}): Promise<{ slug: string; synced: boolean }> {
  const piName = input.piName.trim();
  const slug = piName.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 48) || `lab-${Date.now()}`;
  const labName = input.labName?.trim() || `${piName} Lab`;
  const institution = input.institution.trim() || "Unknown Institution";
  const cleanOaId = input.openalexAuthorId?.trim() && !input.openalexAuthorId.trim().startsWith("orcid-")
    ? normalizeOpenAlexAuthorId(input.openalexAuthorId.trim()) ?? input.openalexAuthorId.trim()
    : null;
  const cleanExtraOa = parseExtraOpenAlexIds(input.extraOpenalexIds ?? [], cleanOaId);
  const cleanScholarId = normalizeGoogleScholarId(input.googleScholarId);
  const cleanOrcid = normalizeOrcid(input.orcid) ?? (input.orcid?.trim() || null);

  await sql`
    INSERT INTO evobio_focal_labs (
      slug, pi_name, lab_name, institution, country, domain,
      orcid, openalex_author_id, extra_openalex_ids, google_scholar_id, institution_ror,
      focus_areas, relevance_to_me, key_tools, sync_status, updated_at
    )
    VALUES (
      ${slug}, ${piName}, ${labName}, ${institution}, ${input.country?.trim() || null}, ${input.domain},
      ${cleanOrcid}, ${cleanOaId}, ${cleanExtraOa}, ${cleanScholarId}, ${input.institutionRor?.trim() || null},
      ${input.focusAreas ?? []}, ${input.relevanceToMe?.trim() || null}, ${input.keyTools ?? []}, 'pending', now()
    )
    ON CONFLICT (slug) DO UPDATE SET
      lab_name = EXCLUDED.lab_name,
      institution = EXCLUDED.institution,
      country = COALESCE(EXCLUDED.country, evobio_focal_labs.country),
      domain = EXCLUDED.domain,
      orcid = COALESCE(EXCLUDED.orcid, evobio_focal_labs.orcid),
      openalex_author_id = COALESCE(EXCLUDED.openalex_author_id, evobio_focal_labs.openalex_author_id),
      extra_openalex_ids = CASE WHEN cardinality(EXCLUDED.extra_openalex_ids) > 0 THEN EXCLUDED.extra_openalex_ids ELSE evobio_focal_labs.extra_openalex_ids END,
      google_scholar_id = COALESCE(EXCLUDED.google_scholar_id, evobio_focal_labs.google_scholar_id),
      institution_ror = COALESCE(EXCLUDED.institution_ror, evobio_focal_labs.institution_ror),
      focus_areas = CASE WHEN cardinality(EXCLUDED.focus_areas) > 0 THEN EXCLUDED.focus_areas ELSE evobio_focal_labs.focus_areas END,
      relevance_to_me = COALESCE(EXCLUDED.relevance_to_me, evobio_focal_labs.relevance_to_me),
      sync_status = CASE WHEN evobio_focal_labs.sync_status = 'hidden' THEN 'pending' ELSE evobio_focal_labs.sync_status END,
      updated_at = now()`;

  let synced = false;
  try {
    const res = await syncSingleFocalLab(slug);
    synced = res.ok;
  } catch {
    synced = false;
  }
  invalidatePiMatcherCache();
  return { slug, synced };
}

export async function updateFocalLab(
  slug: string,
  patch: {
    piName?: string;
    labName?: string;
    institution?: string;
    country?: string | null;
    domain?: FocalLabDomain;
    orcid?: string | null;
    openalexAuthorId?: string | null;
    extraOpenalexIds?: string[];
    googleScholarId?: string | null;
    focusAreas?: string[];
    relevanceToMe?: string | null;
    keyTools?: string[];
  },
): Promise<{ ok: boolean }> {
  const cleanOrcid = patch.orcid !== undefined ? (normalizeOrcid(patch.orcid) ?? (patch.orcid?.trim() || null)) : undefined;
  const cleanOa = patch.openalexAuthorId !== undefined ? (normalizeOpenAlexAuthorId(patch.openalexAuthorId) ?? (patch.openalexAuthorId?.trim() || null)) : undefined;
  const cleanExtraOa = patch.extraOpenalexIds !== undefined ? parseExtraOpenAlexIds(patch.extraOpenalexIds, cleanOa) : undefined;
  const cleanScholarId = patch.googleScholarId !== undefined ? (normalizeGoogleScholarId(patch.googleScholarId) ?? null) : undefined;
  const res = await sql<{ slug: string }[]>`
    UPDATE evobio_focal_labs SET
      pi_name = COALESCE(${patch.piName?.trim() || null}, pi_name),
      lab_name = COALESCE(${patch.labName?.trim() || null}, lab_name),
      institution = COALESCE(${patch.institution?.trim() || null}, institution),
      country = CASE WHEN ${patch.country !== undefined} THEN ${patch.country?.trim() || null} ELSE country END,
      domain = COALESCE(${patch.domain ?? null}, domain),
      orcid = CASE WHEN ${patch.orcid !== undefined} THEN ${cleanOrcid ?? null} ELSE orcid END,
      openalex_author_id = CASE WHEN ${patch.openalexAuthorId !== undefined} THEN ${cleanOa ?? null} ELSE openalex_author_id END,
      extra_openalex_ids = CASE WHEN ${patch.extraOpenalexIds !== undefined} THEN ${cleanExtraOa ?? []} ELSE extra_openalex_ids END,
      google_scholar_id = CASE WHEN ${patch.googleScholarId !== undefined} THEN ${cleanScholarId ?? null} ELSE google_scholar_id END,
      focus_areas = CASE WHEN ${patch.focusAreas !== undefined} THEN ${patch.focusAreas ?? []} ELSE focus_areas END,
      relevance_to_me = CASE WHEN ${patch.relevanceToMe !== undefined} THEN ${patch.relevanceToMe?.trim() || null} ELSE relevance_to_me END,
      key_tools = CASE WHEN ${patch.keyTools !== undefined} THEN ${patch.keyTools ?? []} ELSE key_tools END,
      updated_at = now()
    WHERE slug = ${slug}
    RETURNING slug`;
  invalidatePiMatcherCache();
  return { ok: res.length > 0 };
}

export async function deleteFocalLab(slug: string): Promise<boolean> {
  const isBuiltin = loadFocalLabsConfig(REPO_ROOT).labs.some((l) => l.slug === slug);
  if (isBuiltin) {
    const rows = await sql`
      UPDATE evobio_focal_labs
      SET sync_status = 'hidden', updated_at = now()
      WHERE slug = ${slug}
      RETURNING slug`;
    invalidatePiMatcherCache();
    return rows.length > 0;
  }
  const rows = await sql`DELETE FROM evobio_focal_labs WHERE slug = ${slug} RETURNING slug`;
  invalidatePiMatcherCache();
  return rows.length > 0;
}

export async function restoreFocalLab(slug: string): Promise<{ ok: boolean; synced: boolean }> {
  const rows = await sql`
    UPDATE evobio_focal_labs
    SET sync_status = 'pending', updated_at = now()
    WHERE slug = ${slug}
    RETURNING slug`;
  if (rows.length === 0) return { ok: false, synced: false };
  invalidatePiMatcherCache();
  let synced = false;
  try {
    const res = await syncSingleFocalLab(slug);
    synced = res.ok;
  } catch {
    synced = false;
  }
  invalidatePiMatcherCache();
  return { ok: true, synced };
}

// ── Custom Journals Management ─────────────────────────────────────────────────────────────

function mapOpenAlexJournalHit(r: Record<string, unknown>): JournalSearchHit | null {
  const name = String(r.display_name ?? "").trim();
  if (!name) return null;
  const issnL = typeof r.issn_l === "string" && r.issn_l.trim() ? r.issn_l.trim() : null;
  const issnArr = Array.isArray(r.issn) && typeof r.issn[0] === "string" ? r.issn[0] : null;
  return {
    name,
    issn: issnL ?? issnArr,
    homepage: typeof r.homepage_url === "string" ? r.homepage_url : null,
    worksCount: typeof r.works_count === "number" ? Math.max(0, Math.floor(r.works_count)) : 0,
    publisher: typeof r.host_organization_name === "string" ? r.host_organization_name : null,
  };
}

function mapCrossrefJournalHit(r: Record<string, unknown>): JournalSearchHit | null {
  const name = String(r.title ?? "").trim();
  if (!name) return null;
  const issnArr = Array.isArray(r.ISSN) ? r.ISSN.filter((x): x is string => typeof x === "string" && x.trim() !== "") : [];
  const counts = (r.counts ?? null) as { "total-dois"?: unknown } | null;
  return {
    name,
    issn: issnArr[0] ? normalizeIssn(issnArr[0]) ?? issnArr[0] : null,
    homepage: null,
    worksCount: typeof counts?.["total-dois"] === "number" ? Math.max(0, Math.floor(counts["total-dois"])) : 0,
    publisher: typeof r.publisher === "string" ? r.publisher.trim() || null : null,
  };
}

export async function searchOpenAlexJournals(query: string): Promise<JournalSearchHit[]> {
  const q = query.trim();
  if (!q) return [];
  const mailto = process.env.SCHOLARLY_MAILTO?.trim();
  const headers = scholarlyHeaders();
  const issn = normalizeIssn(q);

  // 1) OpenAlex lookup (by ISSN first when input looks like an ISSN, else by name)
  try {
    if (issn) {
      const qs = new URLSearchParams({ filter: `issn:${issn}`, per_page: "6" });
      if (mailto) qs.set("mailto", mailto);
      const res = await guardedFetch(`https://api.openalex.org/sources?${qs.toString()}`, {
        headers,
        timeoutMs: 12_000,
        maxBytes: 2 * 1024 * 1024,
      });
      if (res.status >= 200 && res.status < 300) {
        const parsed = JSON.parse(res.text()) as { results?: Array<Record<string, unknown>> };
        const hits = (parsed.results ?? []).map(mapOpenAlexJournalHit).filter((j): j is JournalSearchHit => Boolean(j));
        if (hits.length > 0) return hits;
      }
      const directRes = await guardedFetch(
        `https://api.openalex.org/sources/issn:${issn}${mailto ? `?mailto=${encodeURIComponent(mailto)}` : ""}`,
        { headers, timeoutMs: 12_000, maxBytes: 2 * 1024 * 1024 },
      );
      if (directRes.status >= 200 && directRes.status < 300) {
        const hit = mapOpenAlexJournalHit(JSON.parse(directRes.text()) as Record<string, unknown>);
        if (hit) return [hit];
      }
    } else {
      const qs = new URLSearchParams({ search: q, filter: "type:journal", per_page: "8" });
      if (mailto) qs.set("mailto", mailto);
      const res = await guardedFetch(`https://api.openalex.org/sources?${qs.toString()}`, {
        headers,
        timeoutMs: 12_000,
        maxBytes: 2 * 1024 * 1024,
      });
      if (res.status >= 200 && res.status < 300) {
        const parsed = JSON.parse(res.text()) as { results?: Array<Record<string, unknown>> };
        const hits = (parsed.results ?? []).map(mapOpenAlexJournalHit).filter((j): j is JournalSearchHit => Boolean(j));
        if (hits.length > 0) return hits;
      }
    }
  } catch {
    // Fallback to Crossref below.
  }

  // 2) Crossref Journals API fallback
  try {
    if (issn) {
      const res = await guardedFetch(`https://api.crossref.org/journals/${encodeURIComponent(issn)}`, {
        headers,
        timeoutMs: 12_000,
        maxBytes: 1 * 1024 * 1024,
      });
      if (res.status >= 200 && res.status < 300) {
        const parsed = JSON.parse(res.text()) as { message?: Record<string, unknown> };
        const hit = parsed.message ? mapCrossrefJournalHit(parsed.message) : null;
        if (hit) return [hit];
      }
    } else {
      const qs = new URLSearchParams({ query: q, rows: "8" });
      if (mailto) qs.set("mailto", mailto);
      const res = await guardedFetch(`https://api.crossref.org/journals?${qs.toString()}`, {
        headers,
        timeoutMs: 12_000,
        maxBytes: 2 * 1024 * 1024,
      });
      if (res.status >= 200 && res.status < 300) {
        const parsed = JSON.parse(res.text()) as { message?: { items?: Array<Record<string, unknown>> } };
        return (parsed.message?.items ?? []).map(mapCrossrefJournalHit).filter((j): j is JournalSearchHit => Boolean(j));
      }
    }
  } catch {
    // Return empty cleanly instead of 503.
  }
  return [];
}

function providerOfMode(mode: CustomJournalMode): IssnJournalProvider {
  if (mode === "crossref_issn") return "crossref";
  if (mode === "openalex_issn") return "openalex";
  return "epmc";
}

function fallbackProvidersFor(mode: CustomJournalMode): IssnJournalProvider[] {
  if (mode === "crossref_issn") return ["openalex"];
  if (mode === "openalex_issn") return ["crossref"];
  if (mode === "epmc_issn") return ["crossref", "openalex"];
  return [];
}

async function collectCustomJournalWithFallback(input: {
  journalId: string;
  sourceId: string;
  issn: string | null;
  currentMode: CustomJournalMode;
}): Promise<{
  run: Awaited<ReturnType<typeof collectSource>>;
  mode: CustomJournalMode;
  fallbackUsed?: CustomJournalMode;
}> {
  const primaryRun = await collectSource(input.sourceId, { force: true });
  if (!input.issn || input.currentMode === "rss" || (primaryRun.status === "ok" && primaryRun.found > 0)) {
    return { run: primaryRun, mode: input.currentMode };
  }

  const mailto = process.env.SCHOLARLY_MAILTO?.trim();
  const original = buildIssnProviderConfig(input.issn, providerOfMode(input.currentMode), mailto);
  const chain = fallbackProvidersFor(input.currentMode);

  for (const provider of chain) {
    const candidate = buildIssnProviderConfig(input.issn, provider, mailto);
    await sql`
      UPDATE sources
      SET config = ${sql.json(candidate.config as never)}, next_fetch_at = now(), updated_at = now()
      WHERE id = ${input.sourceId}`;
    await sql`UPDATE evobio_custom_journals SET mode = ${candidate.mode} WHERE id = ${input.journalId}`;
    try {
      const nextRun = await collectSource(input.sourceId, { force: true });
      if (nextRun.status === "ok" && nextRun.found > 0) {
        return { run: nextRun, mode: candidate.mode, fallbackUsed: candidate.mode };
      }
    } catch {
      // Continue trying the next fallback provider.
    }
  }

  // Restore the original provider configuration when all fallbacks returned 0 items or failed.
  await sql`
    UPDATE sources
    SET config = ${sql.json(original.config as never)}, next_fetch_at = now(), updated_at = now()
    WHERE id = ${input.sourceId}`;
  await sql`UPDATE evobio_custom_journals SET mode = ${input.currentMode} WHERE id = ${input.journalId}`;
  return { run: primaryRun, mode: input.currentMode };
}

export async function listCustomJournals(): Promise<CustomJournalItem[]> {
  const rows = await sql<{
    id: string;
    source_id: string;
    name: string;
    issn: string | null;
    feed_url: string | null;
    mode: CustomJournalMode;
    tier: string;
    enabled: boolean;
    health: string;
    last_ok_at: Date | null;
    article_count: number;
    created_at: Date;
  }[]>`
    SELECT
      j.id, j.source_id, j.name, j.issn, j.feed_url, j.mode, j.tier,
      s.enabled, s.health, s.last_ok_at,
      (SELECT count(*)::int FROM articles a WHERE a.source_id = j.source_id) AS article_count,
      j.created_at
    FROM evobio_custom_journals j
    JOIN sources s ON s.id = j.source_id
    ORDER BY j.created_at DESC`;
  return rows.map((r) => ({
    id: r.id,
    sourceId: r.source_id,
    name: r.name,
    issn: r.issn,
    feedUrl: r.feed_url,
    mode: r.mode,
    tier: r.tier,
    enabled: r.enabled,
    health: r.health,
    lastOkAt: r.last_ok_at?.toISOString() ?? null,
    articleCount: Number(r.article_count ?? 0),
    createdAt: r.created_at.toISOString(),
  }));
}

export async function addCustomJournal(input: {
  name: string;
  issn?: string | null;
  feedUrl?: string | null;
  tier?: string;
}): Promise<CustomJournalItem> {
  const spec = buildCustomJournalSourceConfig(input);
  const tier = input.tier && ["T1", "T1_5", "T2"].includes(input.tier) ? input.tier : "T1_5";

  await sql`
    INSERT INTO sources (
      id, name, kind, config, tags, tier, participation_mode,
      interval_minutes, site_fulltext, syndicate_fulltext, enabled, next_fetch_at, updated_at
    )
    VALUES (
      ${spec.sourceId}, ${spec.name}, ${spec.kind}, ${sql.json(spec.config as never)},
      ${["自定义期刊", "核心期刊"]}, ${tier}, 'editorial', 720, false, false, true, now(), now()
    )
    ON CONFLICT (id) DO UPDATE SET
      name = EXCLUDED.name,
      config = EXCLUDED.config,
      tier = EXCLUDED.tier,
      enabled = true,
      next_fetch_at = now(),
      updated_at = now()`;

  await sql`
    INSERT INTO evobio_custom_journals (id, source_id, name, issn, feed_url, mode, tier, created_at)
    VALUES (${spec.id}, ${spec.sourceId}, ${spec.name}, ${spec.issn}, ${spec.feedUrl}, ${spec.mode}, ${tier}, now())
    ON CONFLICT (id) DO UPDATE SET
      name = EXCLUDED.name,
      issn = EXCLUDED.issn,
      feed_url = EXCLUDED.feed_url,
      mode = EXCLUDED.mode,
      tier = EXCLUDED.tier`;

  let effectiveMode: CustomJournalMode = spec.mode;
  let fetchStatus: CustomJournalItem["fetchStatus"];
  try {
    const { run, mode, fallbackUsed } = await collectCustomJournalWithFallback({
      journalId: spec.id,
      sourceId: spec.sourceId,
      issn: spec.issn,
      currentMode: spec.mode,
    });
    effectiveMode = mode;
    fetchStatus = {
      status: run.status,
      found: run.found,
      created: run.created,
      ...(fallbackUsed ? { fallbackUsed } : {}),
      ...(run.error ? { error: run.error } : {}),
    };
  } catch (err) {
    fetchStatus = {
      status: "failed",
      found: 0,
      created: 0,
      error: err instanceof Error ? err.message.slice(0, 200) : String(err).slice(0, 200),
    };
  }

  const [state] = await sql<{ health: string; last_ok_at: Date | null }[]>`
    SELECT health, last_ok_at FROM sources WHERE id = ${spec.sourceId}`;

  // Automatically backfill past 3 years of papers into /all and /trends via the tracked async job (0 Token).
  if (spec.issn) {
    void import("./journal-backfill.ts")
      .then((m) => m.startJournalBackfillAsync(spec.id, { years: 3, perYear: 500 }))
      .catch(() => {});
  }

  return {
    id: spec.id,
    sourceId: spec.sourceId,
    name: spec.name,
    issn: spec.issn,
    feedUrl: spec.feedUrl,
    mode: effectiveMode,
    tier,
    enabled: true,
    health: state?.health ?? "unknown",
    lastOkAt: state?.last_ok_at?.toISOString() ?? null,
    createdAt: new Date().toISOString(),
    fetchStatus,
  };
}

export async function updateCustomJournal(
  id: string,
  patch: {
    name?: string;
    issn?: string | null;
    feedUrl?: string | null;
    tier?: string;
    enabled?: boolean;
  },
): Promise<CustomJournalItem | null> {
  const [existing] = await sql<{
    id: string;
    source_id: string;
    name: string;
    issn: string | null;
    feed_url: string | null;
    mode: CustomJournalMode;
    tier: string;
    enabled: boolean;
    health: string;
    last_ok_at: Date | null;
    created_at: Date;
  }[]>`
    SELECT
      j.id, j.source_id, j.name, j.issn, j.feed_url, j.mode, j.tier,
      s.enabled, s.health, s.last_ok_at, j.created_at
    FROM evobio_custom_journals j
    JOIN sources s ON s.id = j.source_id
    WHERE j.id = ${id}`;
  if (!existing) return null;

  const nextName = patch.name?.trim() || existing.name;
  const nextIssn = patch.issn !== undefined ? (patch.issn?.trim() || null) : existing.issn;
  const nextFeedUrl = patch.feedUrl !== undefined ? (patch.feedUrl?.trim() || null) : existing.feed_url;
  const nextTier = patch.tier && ["T1", "T1_5", "T2"].includes(patch.tier) ? patch.tier : existing.tier;
  const nextEnabled = patch.enabled !== undefined ? patch.enabled : existing.enabled;

  const feedChanged = patch.issn !== undefined || patch.feedUrl !== undefined;
  let nextMode: CustomJournalMode = existing.mode;
  let savedIssn = existing.issn;
  let savedFeedUrl = existing.feed_url;

  if (feedChanged) {
    const spec = buildCustomJournalSourceConfig({ name: nextName, issn: nextIssn, feedUrl: nextFeedUrl });
    nextMode = spec.mode;
    savedIssn = spec.issn;
    savedFeedUrl = spec.feedUrl;
    await sql`
      UPDATE sources SET
        name = ${nextName},
        kind = ${spec.kind},
        config = ${sql.json(spec.config as never)},
        tier = ${nextTier},
        enabled = ${nextEnabled},
        next_fetch_at = CASE WHEN ${nextEnabled} THEN now() ELSE next_fetch_at END,
        updated_at = now()
      WHERE id = ${existing.source_id}`;
  } else {
    await sql`
      UPDATE sources SET
        name = ${nextName},
        tier = ${nextTier},
        enabled = ${nextEnabled},
        updated_at = now()
      WHERE id = ${existing.source_id}`;
  }

  await sql`
    UPDATE evobio_custom_journals SET
      name = ${nextName},
      issn = ${savedIssn},
      feed_url = ${savedFeedUrl},
      mode = ${nextMode},
      tier = ${nextTier}
    WHERE id = ${id}`;

  return {
    id: existing.id,
    sourceId: existing.source_id,
    name: nextName,
    issn: savedIssn,
    feedUrl: savedFeedUrl,
    mode: nextMode,
    tier: nextTier,
    enabled: nextEnabled,
    health: existing.health,
    lastOkAt: existing.last_ok_at?.toISOString() ?? null,
    createdAt: existing.created_at.toISOString(),
  };
}

export async function fetchCustomJournalNow(id: string): Promise<{
  ok: boolean;
  sourceId?: string;
  status: string;
  found: number;
  created: number;
  revised: number;
  mode?: CustomJournalMode;
  fallbackUsed?: CustomJournalMode;
  health?: string;
  error?: string;
}> {
  const [row] = await sql<{ source_id: string; issn: string | null; mode: CustomJournalMode }[]>`
    SELECT source_id, issn, mode FROM evobio_custom_journals WHERE id = ${id}`;
  if (!row) return { ok: false, status: "not_found", found: 0, created: 0, revised: 0, error: "journal_not_found" };
  try {
    const { run, mode, fallbackUsed } = await collectCustomJournalWithFallback({
      journalId: id,
      sourceId: row.source_id,
      issn: row.issn,
      currentMode: row.mode,
    });
    const [state] = await sql<{ health: string }[]>`SELECT health FROM sources WHERE id = ${row.source_id}`;
    return {
      ok: run.status === "ok",
      sourceId: row.source_id,
      status: run.status,
      found: run.found,
      created: run.created,
      revised: run.revised,
      mode,
      ...(fallbackUsed ? { fallbackUsed } : {}),
      health: state?.health ?? "unknown",
      ...(run.error ? { error: run.error } : {}),
    };
  } catch (err) {
    return {
      ok: false,
      sourceId: row.source_id,
      status: "failed",
      found: 0,
      created: 0,
      revised: 0,
      error: err instanceof Error ? err.message.slice(0, 200) : String(err).slice(0, 200),
    };
  }
}

export async function deleteCustomJournal(id: string): Promise<boolean> {
  const [row] = await sql<{ source_id: string }[]>`
    SELECT source_id FROM evobio_custom_journals WHERE id = ${id}`;
  if (!row) return false;
  await sql`DELETE FROM evobio_custom_journals WHERE id = ${id}`;
  void import("./journal-backfill.ts")
    .then((m) => m.clearJournalBackfillJob(id))
    .catch(() => {});
  const [ref] = await sql<{ n: number }[]>`SELECT count(*)::int AS n FROM articles WHERE source_id = ${row.source_id}`;
  if ((ref?.n ?? 0) > 0) {
    await sql`UPDATE sources SET enabled = false, updated_at = now() WHERE id = ${row.source_id}`;
  } else {
    await sql`DELETE FROM sources WHERE id = ${row.source_id}`;
  }
  return true;
}

// ── Archive Year/Month Navigation ──────────────────────────────────────────────────────────

export async function queryArchiveMonths(): Promise<ArchiveMonthGroup[]> {
  const rows = await sql<{ y: number; m: number; n: number }[]>`
    SELECT
      extract(year FROM timeline_at AT TIME ZONE 'Asia/Shanghai')::int AS y,
      extract(month FROM timeline_at AT TIME ZONE 'Asia/Shanghai')::int AS m,
      count(*)::int AS n
    FROM publications
    WHERE visibility = 'public' AND timeline_at IS NOT NULL
    GROUP BY 1, 2
    ORDER BY 1 DESC, 2 DESC`;

  const byYear = new Map<number, ArchiveMonthGroup>();
  for (const r of rows) {
    let group = byYear.get(r.y);
    if (!group) {
      group = { year: r.y, total: 0, months: [] };
      byYear.set(r.y, group);
    }
    group.total += r.n;
    group.months.push({ month: r.m, count: r.n });
  }
  return Array.from(byYear.values()).sort((a, b) => b.year - a.year);
}
