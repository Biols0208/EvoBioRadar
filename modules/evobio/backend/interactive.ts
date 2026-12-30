// Interactive self-management services for EvoBioRadar V6.0:
// custom software, focal labs (with live OpenAlex search/sync), custom journals, and archive year/month tree.
// Uses guardedFetch exclusively (never bare fetch).
import { REPO_ROOT } from "@aihot/backend/config";
import { sql } from "@aihot/backend/db";
import { guardedFetch } from "@aihot/backend/lib/http-fetch";
import { collectSource } from "@aihot/backend/sources/collect";
import {
  buildLabTrajectory,
  computeLabMetricsFromWorks,
  loadFocalLabsConfig,
  mergePreservedTitleZh,
  normalizeOpenAlexAuthorId,
  normalizeOrcid,
  parseEuropePmcLabWork,
  parseOpenAlexLabWork,
  parseOrcidPersonName,
} from "./labs-math.ts";
import { translateLabWorksTitles } from "./labs-sync.ts";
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

  await sql`
    INSERT INTO evobio_software_packages (
      slug, name, category, repo, homepage, ecosystem, description, watched, source_id, first_seen_at, updated_at
    )
    VALUES (
      ${slug}, ${name}, ${category}, ${repo}, ${homepage}, ${ecosystem}, ${description},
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

  return { slug, sourceId, repo };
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
    recent_works: LabWorkItem[] | null;
    foundational_works: LabWorkItem[] | null;
    topic_evolution: LabEraItem[] | null;
  }[]>`
    SELECT slug, pi_name, institution, orcid, openalex_author_id, recent_works, foundational_works, topic_evolution
    FROM evobio_focal_labs WHERE slug = ${slug}`;
  if (!lab) return { ok: false, worksCount: 0, citedByCount: 0 };

  const cfgHint = loadFocalLabsConfig(REPO_ROOT).labs.find((l) => l.slug === slug)?.institutionHint ?? lab.institution;

  const mailto = process.env.SCHOLARLY_MAILTO?.trim();
  const openalexKey = process.env.OPENALEX_API_KEY?.trim();
  const headers = scholarlyHeaders();
  let authorId = lab.openalex_author_id && !lab.openalex_author_id.startsWith("orcid-") ? lab.openalex_author_id : null;
  let worksCount = 0;
  let citedByCount = 0;
  let hIndex: number | null = null;
  let orcid: string | null = lab.orcid;
  let institutionRor: string | null = null;
  let yearlyWorks: Record<string, number> = {};

  if (authorId) {
    const aQs = new URLSearchParams();
    if (mailto) aQs.set("mailto", mailto);
    if (openalexKey) aQs.set("api_key", openalexKey);
    try {
      const aRes = await guardedFetch(
        `https://api.openalex.org/authors/${encodeURIComponent(authorId)}${aQs.toString() ? `?${aQs.toString()}` : ""}`,
        { headers, route: "direct-first", timeoutMs: 15_000, maxBytes: 2 * 1024 * 1024 },
      );
      if (aRes.status >= 200 && aRes.status < 300) {
        const r = JSON.parse(aRes.text()) as Record<string, unknown>;
        worksCount = typeof r.works_count === "number" ? Math.max(0, Math.floor(r.works_count)) : 0;
        citedByCount = typeof r.cited_by_count === "number" ? Math.max(0, Math.floor(r.cited_by_count)) : 0;
        hIndex = typeof (r.summary_stats as { h_index?: unknown } | undefined)?.h_index === "number"
          ? Math.floor((r.summary_stats as { h_index: number }).h_index)
          : null;
        orcid = stripPrefix(r.orcid, /^https?:\/\/orcid\.org\//i);
        const affs = Array.isArray(r.last_known_institutions) ? r.last_known_institutions : [];
        institutionRor = stripPrefix((affs[0] as { ror?: unknown } | undefined)?.ror, /^https?:\/\/ror\.org\//i);
        if (Array.isArray(r.counts_by_year)) {
          for (const c of r.counts_by_year) {
            if (!c || typeof c !== "object") continue;
            const y = Number((c as { year?: unknown }).year);
            const wc = Number((c as { works_count?: unknown }).works_count ?? 0);
            if (Number.isInteger(y) && y >= 2000 && y <= 2100 && Number.isFinite(wc)) {
              yearlyWorks[String(y)] = Math.max(0, Math.floor(wc));
            }
          }
        }
      }
    } catch {
      authorId = null;
    }
  } else {
    try {
      const byOrcid = lab.orcid ? await searchOpenAlexAuthors(lab.orcid) : [];
      const resolvedOrcid = byOrcid.find((h) => !h.openalexAuthorId.startsWith("orcid-"));
      const hits = resolvedOrcid ? [resolvedOrcid] : await searchOpenAlexAuthors(lab.pi_name);
      const cleanHits = hits.filter((h) => !h.openalexAuthorId.startsWith("orcid-"));
      const hintLower = (cfgHint ?? "").trim().toLowerCase();
      const chosen = (hintLower
        ? cleanHits.find((h) => (h.institutionName ?? "").toLowerCase().includes(hintLower))
        : undefined) ?? cleanHits[0];
      if (chosen) {
        authorId = chosen.openalexAuthorId;
        worksCount = chosen.worksCount;
        citedByCount = chosen.citedByCount;
        hIndex = chosen.hIndex;
        orcid = chosen.orcid ?? orcid;
        institutionRor = chosen.institutionRor;
      }
    } catch {
      authorId = null;
    }
  }

  let works = [] as ReturnType<typeof parseOpenAlexLabWork>[];
  if (authorId) {
    const recentQs = new URLSearchParams({ filter: `author.id:${authorId}`, sort: "publication_date:desc", per_page: "50" });
    const citedQs = new URLSearchParams({ filter: `author.id:${authorId}`, sort: "cited_by_count:desc", per_page: "15" });
    if (mailto) {
      recentQs.set("mailto", mailto);
      citedQs.set("mailto", mailto);
    }
    if (openalexKey) {
      recentQs.set("api_key", openalexKey);
      citedQs.set("api_key", openalexKey);
    }
    try {
      const [recentRes, citedRes] = await Promise.all([
        guardedFetch(`https://api.openalex.org/works?${recentQs.toString()}`, { headers, route: "direct-first", timeoutMs: 20_000, maxBytes: 4 * 1024 * 1024, truncate: true }),
        guardedFetch(`https://api.openalex.org/works?${citedQs.toString()}`, { headers, route: "direct-first", timeoutMs: 20_000, maxBytes: 4 * 1024 * 1024, truncate: true }),
      ]);
      const rawWorks: unknown[] = [];
      if (recentRes.status >= 200 && recentRes.status < 300) rawWorks.push(...((JSON.parse(recentRes.text()) as { results?: unknown[] }).results ?? []));
      if (citedRes.status >= 200 && citedRes.status < 300) rawWorks.push(...((JSON.parse(citedRes.text()) as { results?: unknown[] }).results ?? []));
      works = rawWorks.map(parseOpenAlexLabWork).filter((w): w is NonNullable<typeof w> => Boolean(w));
    } catch {
      works = [];
    }
  }

  if (works.length === 0) {
    const cleanName = lab.pi_name.replace(/\([^)]*\)/g, "").trim();
    const q = encodeURIComponent(`AUTH:"${cleanName}"`);
    try {
      const [recentRes, citedRes] = await Promise.all([
        guardedFetch(`https://www.ebi.ac.uk/europepmc/webservices/rest/search?query=${q}&resultType=core&pageSize=35&sort=P_PDATE_D%20desc&format=json`, { headers, route: "direct-first", timeoutMs: 20_000, maxBytes: 3 * 1024 * 1024, truncate: true }),
        guardedFetch(`https://www.ebi.ac.uk/europepmc/webservices/rest/search?query=${q}&resultType=core&pageSize=15&sort=CITED%20desc&format=json`, { headers, route: "direct-first", timeoutMs: 20_000, maxBytes: 3 * 1024 * 1024, truncate: true }),
      ]);
      if (recentRes.status >= 200 && recentRes.status < 300) {
        const rJson = JSON.parse(recentRes.text()) as { hitCount?: number; resultList?: { result?: unknown[] } };
        const cJson = citedRes.status >= 200 && citedRes.status < 300
          ? (JSON.parse(citedRes.text()) as { resultList?: { result?: unknown[] } })
          : null;
        const parsed = [...(rJson.resultList?.result ?? []), ...(cJson?.resultList?.result ?? [])]
          .map(parseEuropePmcLabWork)
          .filter((w): w is NonNullable<typeof w> => Boolean(w));
        if (parsed.length > 0) {
          works = parsed;
          const m = computeLabMetricsFromWorks(parsed, Number(rJson.hitCount ?? 0) || 0);
          worksCount = worksCount || m.worksCount;
          citedByCount = citedByCount || m.citedByCount;
          hIndex = hIndex ?? m.hIndex;
          if (Object.keys(yearlyWorks).length === 0) yearlyWorks = m.yearlyWorks;
        }
      }
    } catch {
      // Leave empty if both providers fail.
    }
  }

  const validWorks = works.filter((w): w is NonNullable<typeof w> => Boolean(w));
  if (validWorks.length === 0) {
    return { ok: false, worksCount: 0, citedByCount: 0 };
  }
  const merged = mergePreservedTitleZh(buildLabTrajectory(validWorks), {
    recentWorks: lab.recent_works,
    foundationalWorks: lab.foundational_works,
    topicEvolution: lab.topic_evolution,
  });

  await sql`
    UPDATE evobio_focal_labs SET
      openalex_author_id = COALESCE(${authorId}, openalex_author_id),
      orcid = COALESCE(${orcid}, orcid),
      institution_ror = COALESCE(${institutionRor}, institution_ror),
      works_count = CASE WHEN ${worksCount} > 0 THEN ${worksCount} ELSE works_count END,
      cited_by_count = CASE WHEN ${citedByCount} > 0 THEN ${citedByCount} ELSE cited_by_count END,
      h_index = COALESCE(${hIndex}, h_index),
      yearly_works = CASE WHEN ${Object.keys(yearlyWorks).length} > 0 THEN ${sql.json(yearlyWorks as never)} ELSE yearly_works END,
      topic_evolution = ${sql.json(merged.topicEvolution as never)},
      foundational_works = ${sql.json(merged.foundationalWorks as never)},
      recent_works = ${sql.json(merged.recentWorks as never)},
      sync_status = 'synced',
      synced_at = now(),
      updated_at = now()
    WHERE slug = ${slug}`;

  invalidatePiMatcherCache();
  void translateLabWorksTitles(slug, 1).catch(() => {});
  return { ok: true, worksCount, citedByCount };
}

export async function addCustomFocalLab(input: {
  piName: string;
  labName?: string;
  institution: string;
  country?: string | null;
  domain: FocalLabDomain;
  orcid?: string | null;
  openalexAuthorId?: string | null;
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
    ? input.openalexAuthorId.trim()
    : null;
  const cleanOrcid = normalizeOrcid(input.orcid) ?? (input.orcid?.trim() || null);

  await sql`
    INSERT INTO evobio_focal_labs (
      slug, pi_name, lab_name, institution, country, domain,
      orcid, openalex_author_id, institution_ror,
      focus_areas, relevance_to_me, key_tools, sync_status, updated_at
    )
    VALUES (
      ${slug}, ${piName}, ${labName}, ${institution}, ${input.country?.trim() || null}, ${input.domain},
      ${cleanOrcid}, ${cleanOaId}, ${input.institutionRor?.trim() || null},
      ${input.focusAreas ?? []}, ${input.relevanceToMe?.trim() || null}, ${input.keyTools ?? []}, 'pending', now()
    )
    ON CONFLICT (slug) DO UPDATE SET
      lab_name = EXCLUDED.lab_name,
      institution = EXCLUDED.institution,
      country = COALESCE(EXCLUDED.country, evobio_focal_labs.country),
      domain = EXCLUDED.domain,
      orcid = COALESCE(EXCLUDED.orcid, evobio_focal_labs.orcid),
      openalex_author_id = COALESCE(EXCLUDED.openalex_author_id, evobio_focal_labs.openalex_author_id),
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
    focusAreas?: string[];
    relevanceToMe?: string | null;
    keyTools?: string[];
  },
): Promise<{ ok: boolean }> {
  const cleanOrcid = patch.orcid !== undefined ? (normalizeOrcid(patch.orcid) ?? (patch.orcid?.trim() || null)) : undefined;
  const cleanOa = patch.openalexAuthorId !== undefined ? (normalizeOpenAlexAuthorId(patch.openalexAuthorId) ?? (patch.openalexAuthorId?.trim() || null)) : undefined;
  const res = await sql<{ slug: string }[]>`
    UPDATE evobio_focal_labs SET
      pi_name = COALESCE(${patch.piName?.trim() || null}, pi_name),
      lab_name = COALESCE(${patch.labName?.trim() || null}, lab_name),
      institution = COALESCE(${patch.institution?.trim() || null}, institution),
      country = CASE WHEN ${patch.country !== undefined} THEN ${patch.country?.trim() || null} ELSE country END,
      domain = COALESCE(${patch.domain ?? null}, domain),
      orcid = CASE WHEN ${patch.orcid !== undefined} THEN ${cleanOrcid ?? null} ELSE orcid END,
      openalex_author_id = CASE WHEN ${patch.openalexAuthorId !== undefined} THEN ${cleanOa ?? null} ELSE openalex_author_id END,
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
