// Seeds and syncs curated focal labs / PIs from OpenAlex into evobio_focal_labs.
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
import {
  buildLabTrajectory,
  computeLabMetricsFromWorks,
  loadFocalLabsConfig,
  mergePreservedTitleZh,
  parseEuropePmcLabWork,
  parseOpenAlexAuthorCandidate,
  parseOpenAlexLabWork,
} from "./labs-math.ts";

function sleepMs(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function appendOpenAlexParams(qs: URLSearchParams, mailto?: string): void {
  if (mailto) qs.set("mailto", mailto);
  const apiKey = process.env.OPENALEX_API_KEY?.trim();
  if (apiKey) qs.set("api_key", apiKey);
}

async function fetchLabWorksFromEuropePmc(
  queryName: string,
  headers: Record<string, string>,
): Promise<{ works: ReturnType<typeof parseEuropePmcLabWork>[]; hitCount: number }> {
  const cleanName = queryName.replace(/\([^)]*\)/g, "").trim();
  const q = encodeURIComponent(`AUTH:"${cleanName}"`);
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
  return {
    works: raw.map(parseEuropePmcLabWork).filter((w): w is NonNullable<typeof w> => Boolean(w)),
    hitCount: Number(recentJson.hitCount ?? 0) || 0,
  };
}

function scholarlyHeaders(): Record<string, string> {
  const mailto = process.env.SCHOLARLY_MAILTO?.trim();
  return {
    accept: "application/json",
    "user-agent": mailto
      ? `EvoBioRadar/5.0 (mailto:${mailto})`
      : "EvoBioRadar/5.0 (https://github.com/KKKKhazix/AIHOT)",
  };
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

/** Sync OpenAlex author profiles (with free key-less Europe PMC fallback) and chronological trajectories for focal labs. */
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
    openalex_author_id: string | null;
    synced_at: Date | null;
    recent_works: LabWorkItem[] | null;
    foundational_works: LabWorkItem[] | null;
    topic_evolution: LabEraItem[] | null;
  }[]>`
    SELECT slug, pi_name, institution, openalex_author_id, synced_at, recent_works, foundational_works, topic_evolution
    FROM evobio_focal_labs
    WHERE sync_status <> 'hidden'`;
  const cfgMap = new Map(cfg.labs.map((l) => [l.slug, l]));

  const targets = [...existing]
    .sort((a, b) => (a.synced_at?.getTime() ?? 0) - (b.synced_at?.getTime() ?? 0))
    .slice(0, Math.max(1, Math.min(limit, 20)))
    .map((r) => {
      const hint = cfgMap.get(r.slug);
      return {
        slug: r.slug,
        piName: r.pi_name,
        searchQuery: hint?.searchQuery ?? r.pi_name,
        institutionHint: hint?.institutionHint ?? r.institution,
        prevRecent: r.recent_works,
        prevFoundational: r.foundational_works,
        prevEvolution: r.topic_evolution,
      };
    });

  const mailto = process.env.SCHOLARLY_MAILTO?.trim();
  const headers = scholarlyHeaders();
  let synced = 0;
  let errors = 0;
  let viaOpenAlex = 0;
  let viaEpmc = 0;
  let sampleError: string | null = null;

  for (const lab of targets) {
    shutdownSignal.signal.throwIfAborted();
    let oaErr: string | null = null;
    try {
      const authorQs = new URLSearchParams({ search: lab.searchQuery, per_page: "8" });
      appendOpenAlexParams(authorQs, mailto);
      const authorRes = await guardedFetch(`https://api.openalex.org/authors?${authorQs.toString()}`, {
        headers,
        route: "direct-first",
        timeoutMs: 15_000,
        maxBytes: 2 * 1024 * 1024,
      });
      if (authorRes.status < 200 || authorRes.status >= 300) {
        throw new Error(`OpenAlex HTTP ${authorRes.status}`);
      }
      const author = parseOpenAlexAuthorCandidate(JSON.parse(authorRes.text()), lab.institutionHint);
      if (!author) {
        throw new Error("OpenAlex author not matched");
      }

      const recentQs = new URLSearchParams({
        filter: `author.id:${author.openalexAuthorId}`,
        sort: "publication_date:desc",
        per_page: "50",
      });
      const citedQs = new URLSearchParams({
        filter: `author.id:${author.openalexAuthorId}`,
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

      const works = rawWorks.map(parseOpenAlexLabWork).filter((w): w is NonNullable<typeof w> => Boolean(w));
      const merged = mergePreservedTitleZh(buildLabTrajectory(works), {
        recentWorks: lab.prevRecent,
        foundationalWorks: lab.prevFoundational,
        topicEvolution: lab.prevEvolution,
      });

      await sql`
        UPDATE evobio_focal_labs SET
          orcid = COALESCE(${author.orcid}, orcid),
          openalex_author_id = ${author.openalexAuthorId},
          institution_ror = COALESCE(${author.institutionRor}, institution_ror),
          works_count = ${author.worksCount},
          cited_by_count = ${author.citedByCount},
          h_index = ${author.hIndex},
          yearly_works = ${sql.json(author.yearlyWorks as never)},
          topic_evolution = ${sql.json(merged.topicEvolution as never)},
          foundational_works = ${sql.json(merged.foundationalWorks as never)},
          recent_works = ${sql.json(merged.recentWorks as never)},
          sync_status = 'synced',
          synced_at = now(),
          updated_at = now()
        WHERE slug = ${lab.slug}`;
      synced++;
      viaOpenAlex++;
      void translateLabWorksTitles(lab.slug, 1).catch(() => {});
      await sleepMs(150);
      continue;
    } catch (err) {
      oaErr = err instanceof Error ? err.message : String(err);
    }

    // Automatic key-less Europe PMC fallback when OpenAlex returns 401/403/429 or proxy fails.
    try {
      const { works, hitCount } = await fetchLabWorksFromEuropePmc(lab.searchQuery || lab.piName, headers);
      if (works.length === 0) throw new Error("Europe PMC returned 0 works");
      const validWorks = works.filter((w): w is NonNullable<typeof w> => Boolean(w));
      const merged = mergePreservedTitleZh(buildLabTrajectory(validWorks), {
        recentWorks: lab.prevRecent,
        foundationalWorks: lab.prevFoundational,
        topicEvolution: lab.prevEvolution,
      });
      const metrics = computeLabMetricsFromWorks(validWorks, hitCount);

      await sql`
        UPDATE evobio_focal_labs SET
          works_count = ${metrics.worksCount},
          cited_by_count = ${metrics.citedByCount},
          h_index = COALESCE(${metrics.hIndex}, h_index),
          yearly_works = ${sql.json(metrics.yearlyWorks as never)},
          topic_evolution = ${sql.json(merged.topicEvolution as never)},
          foundational_works = ${sql.json(merged.foundationalWorks as never)},
          recent_works = ${sql.json(merged.recentWorks as never)},
          sync_status = 'synced',
          synced_at = now(),
          updated_at = now()
        WHERE slug = ${lab.slug}`;
      synced++;
      viaEpmc++;
      void translateLabWorksTitles(lab.slug, 1).catch(() => {});
    } catch (epErr) {
      errors++;
      if (!sampleError) {
        const msg = epErr instanceof Error ? epErr.message : String(epErr);
        sampleError = `${lab.piName}: ${oaErr ?? ""} / ${msg}`.slice(0, 180);
      }
      await sql`UPDATE evobio_focal_labs SET sync_status = 'error', updated_at = now() WHERE slug = ${lab.slug}`;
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

const needsZhTranslation = (w: LabWorkItem | null | undefined): w is LabWorkItem =>
  Boolean(w && w.title && w.title.trim() && (!w.titleZh || !w.titleZh.trim()) && !/[\u4e00-\u9fff]/.test(w.title));

/** Batch-translate untranslated English titles of focal PI works (recent, foundational, era highlights) via prefilter model. */
export async function translateLabWorksTitles(slug?: string, limitLabs = 3): Promise<{
  translated: number;
  labsUpdated: number;
  skipped?: string;
}> {
  if (process.env.MODEL_CALLS_ENABLED !== "true") {
    return { translated: 0, labsUpdated: 0, skipped: "model_calls_disabled" };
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
  const route = await modelRoute("prefilter");

  for (const row of rows) {
    if (shutdownSignal.signal.aborted) break;
    const recent = Array.isArray(row.recent_works) ? row.recent_works : [];
    const foundational = Array.isArray(row.foundational_works) ? row.foundational_works : [];
    const eras = Array.isArray(row.topic_evolution) ? row.topic_evolution : [];

    // Deduplicate unique untranslated titles for this PI in one batch (cap 30 per lab)
    const uniqueTitles: string[] = [];
    const seen = new Set<string>();
    const collect = (w: LabWorkItem | null | undefined) => {
      if (!needsZhTranslation(w)) return;
      const key = w.title.trim().toLowerCase();
      if (seen.has(key) || uniqueTitles.length >= 30) return;
      seen.add(key);
      uniqueTitles.push(w.title.trim());
    };
    for (const w of recent) collect(w);
    for (const w of foundational) collect(w);
    for (const e of eras) collect(e.highlightWork);

    if (uniqueTitles.length === 0) continue;

    const digest = createHash("sha256").update(`${row.slug}\n${uniqueTitles.join("\n")}`).digest("hex").slice(0, 12);
    try {
      const res = await chatJson({
        ...route,
        purpose: "translate_lab_titles",
        subject: `evobio:lab-titles-zh:${row.slug}:${digest}`,
        promptVersion: "v1",
        system: "你是进化生物学与生物信息学科研翻译助手。请将输入 JSON 中的英文论文标题准确、简洁地翻译为专业中文标题，保留物种学名（可不译或中英对照）、基因名、软件名及缩写（如 WGD、TE、T2T、Hi-C）。严格返回 JSON：{\"items\":[{\"idx\":0,\"titleZh\":\"...\"}]}。",
        user: JSON.stringify({ items: uniqueTitles.map((title, idx) => ({ idx, title })) }),
        schema: LabTitleBatchSchema,
        temperature: 0.1,
        maxTokens: 2000,
        timeoutMs: 60_000,
      });

      const translatedMap = new Map<string, string>();
      for (const it of res.data.items) {
        const src = uniqueTitles[it.idx];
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
      totalTranslated += translatedMap.size;
      labsUpdated++;
    } catch {
      // Non-fatal: keep English titles intact if translation fails or is rate-limited.
    }
  }
  return { translated: totalTranslated, labsUpdated };
}
