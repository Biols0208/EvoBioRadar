// Multi-account GitHub Starred repository sync into evobio_software_packages.
// Deduplicates both across multiple GitHub accounts and against existing DB rows (by lower(repo)),
// using guardedFetch exclusively (never bare fetch).
import { createHash } from "node:crypto";
import { z } from "zod";
import { modelCallsEnabled } from "@aihot/backend/config";
import { sql } from "@aihot/backend/db";
import { modelRoute } from "@aihot/backend/editorial/models";
import { guardedFetch } from "@aihot/backend/lib/http-fetch";
import { chatJson } from "@aihot/backend/providers/llm";
import { completeReceipt } from "@aihot/backend/providers/receipts";
import type { GithubStarAccountItem } from "../shared/types.ts";
import { normalizeGithubRepo } from "./preferences-math.ts";
import {
  classifySoftwareCategory,
  CURATED_GITHUB_SEARCH_QUERIES,
  dedupStarredReposAcrossAccounts,
  formatGithubRateLimitError,
  isBioinfoGithubRepo,
  normalizeGithubUsername,
  parseGithubApiErrorDetail,
  parseGithubRateLimitWaitSec,
  type RawGithubStarRepo,
} from "./github-stars-math.ts";

export { CURATED_GITHUB_SEARCH_QUERIES, formatGithubRateLimitError, parseGithubRateLimitWaitSec };

function isMissingSoftwareColError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const code = (err as { code?: unknown }).code;
  const msg = err instanceof Error ? err.message : String(err);
  return code === "42703" || /column .*(github_stars|language|discovery_source|pushed_at).* does not exist/i.test(msg);
}

interface GithubAccountRow {
  username: string;
  label: string | null;
  bio_only: boolean;
  enabled: boolean;
  last_synced_at: Date | string | null;
  last_total_stars: number;
  last_imported_count: number;
  last_error: string | null;
}

function githubHeaders(): Record<string, string> {
  const token = process.env.GITHUB_TOKEN?.trim();
  const headers: Record<string, string> = {
    accept: "application/vnd.github+json",
    "user-agent": "EvoBioRadar/1.0 (+local-research-radar)",
    "x-github-api-version": "2022-11-28",
  };
  if (token) headers.authorization = `Bearer ${token}`;
  return headers;
}

function rowToAccount(row: GithubAccountRow): GithubStarAccountItem {
  return {
    username: row.username,
    label: row.label,
    bioOnly: Boolean(row.bio_only),
    enabled: Boolean(row.enabled),
    lastSyncedAt: row.last_synced_at
      ? (row.last_synced_at instanceof Date ? row.last_synced_at.toISOString() : new Date(String(row.last_synced_at)).toISOString())
      : null,
    lastTotalStars: Number(row.last_total_stars ?? 0),
    lastImportedCount: Number(row.last_imported_count ?? 0),
    lastError: row.last_error,
  };
}

export async function listGithubStarAccounts(): Promise<GithubStarAccountItem[]> {
  try {
    const rows = await sql<GithubAccountRow[]>`
      SELECT username, label, bio_only, enabled, last_synced_at, last_total_stars, last_imported_count, last_error
      FROM evobio_github_star_accounts
      ORDER BY created_at ASC, username ASC`;
    return rows.map(rowToAccount);
  } catch {
    return [];
  }
}

export async function upsertGithubStarAccount(input: {
  username: string;
  label?: string | null;
  bioOnly?: boolean;
  enabled?: boolean;
}): Promise<{ ok: true; account: GithubStarAccountItem } | { ok: false; error: string }> {
  const normalized = normalizeGithubUsername(input.username);
  if (!normalized) {
    return { ok: false, error: "无效的 GitHub 用户名或主页链接（示例：lh3 或 https://github.com/lh3）。" };
  }
  const label = input.label?.trim().slice(0, 60) || null;
  const bioOnly = input.bioOnly !== false;
  const enabled = input.enabled !== false;

  const [row] = await sql<GithubAccountRow[]>`
    INSERT INTO evobio_github_star_accounts (username, label, bio_only, enabled, updated_at)
    VALUES (${normalized}, ${label}, ${bioOnly}, ${enabled}, now())
    ON CONFLICT (username) DO UPDATE SET
      label = COALESCE(EXCLUDED.label, evobio_github_star_accounts.label),
      bio_only = EXCLUDED.bio_only,
      enabled = EXCLUDED.enabled,
      updated_at = now()
    RETURNING username, label, bio_only, enabled, last_synced_at, last_total_stars, last_imported_count, last_error`;
  return { ok: true, account: rowToAccount(row!) };
}

export async function deleteGithubStarAccount(username: string): Promise<boolean> {
  const normalized = normalizeGithubUsername(username) ?? username.trim();
  const res = await sql`
    DELETE FROM evobio_github_star_accounts
    WHERE lower(username) = lower(${normalized})
    RETURNING username`;
  return res.length > 0;
}

interface GithubApiRepo {
  full_name?: string;
  name?: string;
  description?: string | null;
  html_url?: string;
  homepage?: string | null;
  topics?: string[];
  language?: string | null;
  stargazers_count?: number;
  pushed_at?: string | null;
  archived?: boolean;
  fork?: boolean;
}

async function fetchUserStarredRepos(
  username: string,
  maxPages: number,
): Promise<{ ok: true; repos: RawGithubStarRepo[] } | { ok: false; error: string; repos: RawGithubStarRepo[] }> {
  const collected: RawGithubStarRepo[] = [];
  const safeMaxPages = Math.max(1, Math.min(maxPages, 10));

  for (let page = 1; page <= safeMaxPages; page++) {
    const url = `https://api.github.com/users/${encodeURIComponent(username)}/starred?per_page=100&page=${page}`;
    try {
      const res = await guardedFetch(url, {
        headers: githubHeaders(),
        route: "direct-first",
        timeoutMs: 15_000,
        maxBytes: 4 * 1024 * 1024,
        truncate: false,
      });
      if (res.status === 404) {
        return { ok: false, error: `GitHub 账号 ${username} 不存在（HTTP 404）`, repos: collected };
      }
      if (res.status === 403 || res.status === 429) {
        return {
          ok: false,
          error: process.env.GITHUB_TOKEN?.trim()
            ? `GitHub API 限流（HTTP ${res.status}）`
            : `GitHub API 匿名限流（HTTP ${res.status}），可在 .env 配置 GITHUB_TOKEN 提升额度`,
          repos: collected,
        };
      }
      if (res.status < 200 || res.status >= 300) {
        return { ok: false, error: `GitHub API HTTP ${res.status}`, repos: collected };
      }
      const arr = JSON.parse(res.text()) as GithubApiRepo[];
      if (!Array.isArray(arr) || arr.length === 0) break;

      for (const r of arr) {
        const fullName = typeof r.full_name === "string" ? r.full_name.trim() : "";
        const name = typeof r.name === "string" ? r.name.trim() : "";
        const htmlUrl = typeof r.html_url === "string" ? r.html_url.trim() : (fullName ? `https://github.com/${fullName}` : "");
        if (!fullName || !name) continue;
        collected.push({
          fullName,
          name,
          description: typeof r.description === "string" ? r.description.trim().slice(0, 400) : null,
          htmlUrl,
          homepage: typeof r.homepage === "string" && /^https?:\/\//i.test(r.homepage.trim()) ? r.homepage.trim() : null,
          topics: Array.isArray(r.topics) ? r.topics.filter((t): t is string => typeof t === "string") : [],
          language: typeof r.language === "string" ? r.language.trim() : null,
          stargazersCount: typeof r.stargazers_count === "number" ? r.stargazers_count : 0,
          pushedAt: typeof r.pushed_at === "string" ? r.pushed_at : null,
          archived: Boolean(r.archived),
          fork: Boolean(r.fork),
        });
      }
      if (arr.length < 100) break;
    } catch (err) {
      return {
        ok: false,
        error: err instanceof Error ? err.message.slice(0, 140) : String(err),
        repos: collected,
      };
    }
  }
  return { ok: true, repos: collected };
}

async function fetchLatestRelease(fullRepo: string): Promise<{
  tagName: string;
  publishedAt: Date | null;
  htmlUrl: string | null;
  summary: string | null;
} | null> {
  try {
    const res = await guardedFetch(`https://api.github.com/repos/${fullRepo}/releases/latest`, {
      headers: githubHeaders(),
      route: "direct-first",
      timeoutMs: 10_000,
      maxBytes: 512 * 1024,
      truncate: true,
    });
    if (res.status < 200 || res.status >= 300) return null;
    const data = JSON.parse(res.text()) as {
      tag_name?: string;
      name?: string;
      published_at?: string;
      html_url?: string;
      body?: string;
    };
    const tag = (data.tag_name || data.name || "").trim().slice(0, 64);
    if (!tag) return null;
    const pubDate = data.published_at ? new Date(data.published_at) : null;
    const validPub = pubDate && Number.isFinite(pubDate.getTime()) ? pubDate : null;
    const summary = typeof data.body === "string"
      ? data.body.replace(/\r/g, "").replace(/\s+/g, " ").trim().slice(0, 320)
      : null;
    return {
      tagName: tag,
      publishedAt: validPub,
      htmlUrl: typeof data.html_url === "string" && data.html_url.startsWith("http") ? data.html_url : null,
      summary: summary || null,
    };
  } catch {
    return null;
  }
}

export async function syncGithubStarAccounts(opts: {
  username?: string;
  maxPagesPerAccount?: number;
  enrichReleaseLimit?: number;
} = {}): Promise<{
  ok: true;
  accountsSynced: number;
  totalStarsFetched: number;
  uniqueRepos: number;
  deduplicatedAcrossAccounts: number;
  bioMatched: number;
  skippedNonBio: number;
  inserted: number;
  updated: number;
  releasesChecked: number;
  errors: Array<{ username: string; error: string }>;
}> {
  const targetUser = opts.username ? (normalizeGithubUsername(opts.username) ?? opts.username.trim()) : null;
  const accounts = targetUser
    ? await sql<GithubAccountRow[]>`
        SELECT username, label, bio_only, enabled, last_synced_at, last_total_stars, last_imported_count, last_error
        FROM evobio_github_star_accounts
        WHERE lower(username) = lower(${targetUser})`
    : await sql<GithubAccountRow[]>`
        SELECT username, label, bio_only, enabled, last_synced_at, last_total_stars, last_imported_count, last_error
        FROM evobio_github_star_accounts
        WHERE enabled = true
        ORDER BY created_at ASC`;

  if (accounts.length === 0) {
    return {
      ok: true,
      accountsSynced: 0,
      totalStarsFetched: 0,
      uniqueRepos: 0,
      deduplicatedAcrossAccounts: 0,
      bioMatched: 0,
      skippedNonBio: 0,
      inserted: 0,
      updated: 0,
      releasesChecked: 0,
      errors: [],
    };
  }

  const maxPages = opts.maxPagesPerAccount ?? (process.env.GITHUB_TOKEN?.trim() ? 10 : 5);
  const errors: Array<{ username: string; error: string }> = [];
  const rawEntries: Array<{ account: string; repo: RawGithubStarRepo }> = [];
  const accountStats = new Map<string, { total: number; kept: number; error: string | null }>();
  let totalStarsFetched = 0;
  let skippedNonBio = 0;

  for (const acct of accounts) {
    const fetched = await fetchUserStarredRepos(acct.username, maxPages);
    const total = fetched.repos.length;
    totalStarsFetched += total;
    let kept = 0;
    for (const repo of fetched.repos) {
      if (acct.bio_only && !isBioinfoGithubRepo(repo)) {
        skippedNonBio++;
        continue;
      }
      kept++;
      rawEntries.push({ account: acct.username, repo });
    }
    const errText = fetched.ok ? null : fetched.error;
    if (errText) errors.push({ username: acct.username, error: errText });
    accountStats.set(acct.username, { total, kept, error: errText });
  }

  const deduped = dedupStarredReposAcrossAccounts(rawEntries);
  const bioMatched = deduped.unique.length;

  // Cross-DB deduplication map keyed by lower(repo) so existing watchlist slugs (e.g. "minimap2")
  // are updated in place without violating unique index evobio_software_repo_idx.
  const existingRows = await sql<{
    slug: string;
    repo: string;
    description: string | null;
    homepage: string | null;
    latest_version: string | null;
    latest_release_at: Date | null;
    starred_by: string[] | null;
  }[]>`
    SELECT slug, repo, description, homepage, latest_version, latest_release_at, starred_by
    FROM evobio_software_packages
    WHERE repo IS NOT NULL`;
  const existingByRepo = new Map(existingRows.map((r) => [r.repo.trim().toLowerCase(), r]));

  let inserted = 0;
  let updated = 0;
  const releaseCandidates: Array<{ slug: string; fullRepo: string; hasVersion: boolean; pushedAtMs: number }> = [];

  for (const item of deduped.unique) {
    const parsed = normalizeGithubRepo(item.fullName);
    if (!parsed) continue;
    const key = parsed.fullRepo.toLowerCase();
    const existing = existingByRepo.get(key);
    const pushedAtMs = item.pushedAt ? Date.parse(item.pushedAt) : 0;

    const pushedAtIso = item.pushedAt && Number.isFinite(pushedAtMs) ? new Date(pushedAtMs).toISOString() : null;
    const starsNum = typeof item.stargazersCount === "number" && Number.isFinite(item.stargazersCount) ? item.stargazersCount : null;
    const langStr = item.language?.trim().slice(0, 48) || null;

    if (existing) {
      const mergedStars = [...new Set([...(existing.starred_by ?? []), ...item.starredBy])];
      const nextDesc = existing.description?.trim() ? existing.description : item.description;
      const nextHomepage = existing.homepage?.trim() ? existing.homepage : (item.homepage || item.htmlUrl);
      try {
        await sql`
          UPDATE evobio_software_packages
          SET watched = true,
              description = ${nextDesc},
              homepage = ${nextHomepage},
              starred_by = ${mergedStars},
              github_stars = COALESCE(${starsNum}, github_stars),
              language = COALESCE(${langStr}, language),
              pushed_at = COALESCE(${pushedAtIso}::timestamptz, pushed_at),
              updated_at = now()
          WHERE slug = ${existing.slug}`;
      } catch (err) {
        if (!isMissingSoftwareColError(err)) throw err;
        await sql`
          UPDATE evobio_software_packages
          SET watched = true,
              description = ${nextDesc},
              homepage = ${nextHomepage},
              starred_by = ${mergedStars},
              updated_at = now()
          WHERE slug = ${existing.slug}`;
      }
      updated++;
      releaseCandidates.push({
        slug: existing.slug,
        fullRepo: parsed.fullRepo,
        hasVersion: Boolean(existing.latest_version),
        pushedAtMs: Number.isFinite(pushedAtMs) ? pushedAtMs : 0,
      });
    } else {
      const category = classifySoftwareCategory(item);
      try {
        await sql`
          INSERT INTO evobio_software_packages (
            slug, name, category, repo, homepage, ecosystem, description, watched, starred_by,
            github_stars, language, discovery_source, pushed_at, first_seen_at, updated_at
          )
          VALUES (
            ${parsed.slug}, ${item.name}, ${category}, ${parsed.fullRepo},
            ${item.homepage || item.htmlUrl}, 'github', ${item.description},
            true, ${item.starredBy}, ${starsNum}, ${langStr}, 'github_star', ${pushedAtIso}::timestamptz, now(), now()
          )
          ON CONFLICT (slug) DO UPDATE SET
            watched = true,
            description = COALESCE(evobio_software_packages.description, EXCLUDED.description),
            homepage = COALESCE(evobio_software_packages.homepage, EXCLUDED.homepage),
            starred_by = (SELECT ARRAY(SELECT DISTINCT x FROM unnest(coalesce(evobio_software_packages.starred_by, '{}'::text[]) || EXCLUDED.starred_by) AS x ORDER BY 1)),
            github_stars = COALESCE(EXCLUDED.github_stars, evobio_software_packages.github_stars),
            language = COALESCE(EXCLUDED.language, evobio_software_packages.language),
            pushed_at = COALESCE(EXCLUDED.pushed_at, evobio_software_packages.pushed_at),
            updated_at = now()`;
      } catch (err) {
        if (!isMissingSoftwareColError(err)) throw err;
        await sql`
          INSERT INTO evobio_software_packages (
            slug, name, category, repo, homepage, ecosystem, description, watched, starred_by, first_seen_at, updated_at
          )
          VALUES (
            ${parsed.slug}, ${item.name}, ${category}, ${parsed.fullRepo},
            ${item.homepage || item.htmlUrl}, 'github', ${item.description},
            true, ${item.starredBy}, now(), now()
          )
          ON CONFLICT (slug) DO UPDATE SET
            watched = true,
            description = COALESCE(evobio_software_packages.description, EXCLUDED.description),
            homepage = COALESCE(evobio_software_packages.homepage, EXCLUDED.homepage),
            starred_by = (SELECT ARRAY(SELECT DISTINCT x FROM unnest(coalesce(evobio_software_packages.starred_by, '{}'::text[]) || EXCLUDED.starred_by) AS x ORDER BY 1)),
            updated_at = now()`;
      }
      inserted++;
      releaseCandidates.push({
        slug: parsed.slug,
        fullRepo: parsed.fullRepo,
        hasVersion: false,
        pushedAtMs: Number.isFinite(pushedAtMs) ? pushedAtMs : 0,
      });
    }
  }

  // Lightweight latest-release enrichment (does not spam sources table)
  const releaseLimit = opts.enrichReleaseLimit ?? (process.env.GITHUB_TOKEN?.trim() ? 25 : 12);
  releaseCandidates.sort((a, b) => {
    if (a.hasVersion !== b.hasVersion) return a.hasVersion ? 1 : -1;
    return b.pushedAtMs - a.pushedAtMs;
  });
  let releasesChecked = 0;
  for (const cand of releaseCandidates.slice(0, releaseLimit)) {
    releasesChecked++;
    const rel = await fetchLatestRelease(cand.fullRepo);
    if (!rel) continue;
    await sql`
      UPDATE evobio_software_packages
      SET latest_version = ${rel.tagName},
          latest_release_at = COALESCE(${rel.publishedAt}, latest_release_at),
          latest_release_url = COALESCE(${rel.htmlUrl}, latest_release_url),
          latest_release_summary = COALESCE(${rel.summary}, latest_release_summary),
          updated_at = now()
      WHERE slug = ${cand.slug}`;
  }

  // Persist per-account sync stats
  for (const acct of accounts) {
    const st = accountStats.get(acct.username);
    if (!st) continue;
    await sql`
      UPDATE evobio_github_star_accounts
      SET last_synced_at = now(),
          last_total_stars = ${st.total},
          last_imported_count = ${st.kept},
          last_error = ${st.error},
          updated_at = now()
      WHERE username = ${acct.username}`;
  }

  void translatePendingSoftwareTexts(20).catch(() => {});

  return {
    ok: true,
    accountsSynced: accounts.length,
    totalStarsFetched,
    uniqueRepos: deduped.unique.length,
    deduplicatedAcrossAccounts: deduped.duplicateCount,
    bioMatched,
    skippedNonBio,
    inserted,
    updated,
    releasesChecked,
    errors,
  };
}

const SoftwareTextBatchSchema = z.object({
  items: z.array(z.object({
    slug: z.string(),
    descriptionZh: z.string().max(260).optional(),
    releaseSummaryZh: z.string().max(320).optional(),
  })),
});

/** Batch-translate untranslated software descriptions and latest release highlights via prefilter flash model. */
export async function translatePendingSoftwareTexts(limit = 20): Promise<{ translated: number; skipped?: string }> {
  if (!modelCallsEnabled()) {
    return { translated: 0, skipped: "model_calls_disabled" };
  }
  const rows = await sql<{
    slug: string;
    name: string;
    description: string | null;
    description_zh: string | null;
    latest_version: string | null;
    latest_release_summary: string | null;
    latest_release_summary_zh: string | null;
  }[]>`
    SELECT slug, name, description, description_zh, latest_version, latest_release_summary, latest_release_summary_zh
    FROM evobio_software_packages
    WHERE (
      description IS NOT NULL
      AND btrim(description) <> ''
      AND (description_zh IS NULL OR btrim(description_zh) = '')
      AND description !~ '[\u4e00-\u9fff]'
    )
    OR (
      latest_release_summary IS NOT NULL
      AND btrim(latest_release_summary) <> ''
      AND (latest_release_summary_zh IS NULL OR btrim(latest_release_summary_zh) = '')
      AND latest_release_summary !~ '[\u4e00-\u9fff]'
    )
    ORDER BY watched DESC, latest_release_at DESC NULLS LAST, mention_count DESC
    LIMIT ${Math.max(1, Math.min(limit, 25))}`;
  if (rows.length === 0) return { translated: 0 };

  const payload = rows.map((r) => ({
    slug: r.slug,
    name: r.name,
    ...(r.description && (!r.description_zh || !r.description_zh.trim()) && !/[\u4e00-\u9fff]/.test(r.description)
      ? { description: r.description.slice(0, 320) }
      : {}),
    ...(r.latest_release_summary && (!r.latest_release_summary_zh || !r.latest_release_summary_zh.trim()) && !/[\u4e00-\u9fff]/.test(r.latest_release_summary)
      ? { version: r.latest_version ?? undefined, releaseSummary: r.latest_release_summary.slice(0, 500) }
      : {}),
  }));

  const route = await modelRoute("prefilter");
  const digest = createHash("sha256").update(JSON.stringify(payload)).digest("hex").slice(0, 12);
  const res = await chatJson({
    ...route,
    purpose: "translate_software_info",
    subject: `evobio:software-zh:${digest}`,
    promptVersion: "v1",
    system: "你是生物信息学软件情报助手。请将输入 JSON 中每个软件的英文 description 翻译为简洁准确的中文一句话说明（descriptionZh），并将英文 releaseSummary 提炼翻译为核心更新要点（releaseSummaryZh，重点写新增功能/性能改进/重要修复，不超过 120 字）。保留软件名、算法名、格式与参数缩写。仅返回提供了对应英文字段的字段。严格返回 JSON：{\"items\":[{\"slug\":\"...\",\"descriptionZh\":\"...\",\"releaseSummaryZh\":\"...\"}]}。",
    user: JSON.stringify({ items: payload }),
    schema: SoftwareTextBatchSchema,
    temperature: 0.1,
    maxTokens: 2000,
    timeoutMs: 60_000,
  });

  const validSlugs = new Set(rows.map((r) => r.slug));
  const pairs = res.data.items.filter((it) => validSlugs.has(it.slug) && (it.descriptionZh?.trim() || it.releaseSummaryZh?.trim()));
  await sql.begin(async (tx) => {
    for (const pair of pairs) {
      const dZh = pair.descriptionZh?.trim().slice(0, 260) || null;
      const rZh = pair.releaseSummaryZh?.trim().slice(0, 320) || null;
      await tx`
        UPDATE evobio_software_packages
        SET description_zh = COALESCE(${dZh}, description_zh),
            latest_release_summary_zh = COALESCE(${rZh}, latest_release_summary_zh)
        WHERE slug = ${pair.slug}`;
    }
    await completeReceipt(tx, res.receiptId);
  });
  return { translated: pairs.length };
}

const sleepMs = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

const CURATED_CACHE_TTL_MS = 180_000;
let curatedSyncCache: {
  at: number;
  result: {
    ok: boolean;
    queriesRun: number;
    fetched: number;
    inserted: number;
    updated: number;
    errors: Array<{ label: string; error: string }>;
  };
} | null = null;

/**
 * Discover top-starred EvoBio GitHub repositories across 5 domain queries (0 LLM tokens).
 * Deduplicates by lower(repo) and marks newly inserted rows as discovery_source = 'github_curated'.
 */
export async function syncCuratedGithubTopRepos(opts: { force?: boolean } = {}): Promise<{
  ok: boolean;
  queriesRun: number;
  fetched: number;
  inserted: number;
  updated: number;
  errors: Array<{ label: string; error: string }>;
}> {
  if (!opts.force && curatedSyncCache && Date.now() - curatedSyncCache.at < CURATED_CACHE_TTL_MS) {
    return curatedSyncCache.result;
  }

  const hasToken = Boolean(process.env.GITHUB_TOKEN?.trim());
  const paceMs = hasToken ? 350 : 1200;
  const errors: Array<{ label: string; error: string }> = [];
  const seenRepos = new Map<string, RawGithubStarRepo>();
  let fetched = 0;
  let queriesRun = 0;

  for (let idx = 0; idx < CURATED_GITHUB_SEARCH_QUERIES.length; idx++) {
    const spec = CURATED_GITHUB_SEARCH_QUERIES[idx]!;
    if (idx > 0) await sleepMs(paceMs);
    queriesRun++;
    const url = `https://api.github.com/search/repositories?q=${encodeURIComponent(spec.query)}&sort=stars&order=desc&per_page=${spec.perPage}`;
    try {
      let res = await guardedFetch(url, {
        headers: githubHeaders(),
        route: "direct-first",
        timeoutMs: 15_000,
        maxBytes: 2 * 1024 * 1024,
        truncate: false,
      });
      if (res.status === 403 || res.status === 429) {
        const waitSec = parseGithubRateLimitWaitSec(res.headers);
        if (waitSec !== null && waitSec <= 15) {
          await sleepMs(Math.max(2, waitSec) * 1000);
          res = await guardedFetch(url, {
            headers: githubHeaders(),
            route: "direct-first",
            timeoutMs: 15_000,
            maxBytes: 2 * 1024 * 1024,
            truncate: false,
          });
        }
      }
      if (res.status === 403 || res.status === 429) {
        const waitSec = parseGithubRateLimitWaitSec(res.headers);
        errors.push({ label: spec.label, error: formatGithubRateLimitError(res.status, hasToken, waitSec) });
        // Rate-limit window is exhausted; stop firing remaining queries instead of hammering 403s.
        break;
      }
      if (res.status < 200 || res.status >= 300) {
        const detail = parseGithubApiErrorDetail(res.text());
        errors.push({ label: spec.label, error: detail ? `HTTP ${res.status}（${detail}）` : `HTTP ${res.status}` });
        continue;
      }
      const data = JSON.parse(res.text()) as { items?: GithubApiRepo[] };
      const items = Array.isArray(data.items) ? data.items : [];
      fetched += items.length;
      for (const r of items) {
        const fullName = typeof r.full_name === "string" ? r.full_name.trim() : "";
        const name = typeof r.name === "string" ? r.name.trim() : "";
        if (!fullName || !name || r.archived || r.fork) continue;
        const key = fullName.toLowerCase();
        const raw: RawGithubStarRepo = {
          fullName,
          name,
          description: typeof r.description === "string" ? r.description.trim().slice(0, 400) : null,
          htmlUrl: typeof r.html_url === "string" ? r.html_url.trim() : `https://github.com/${fullName}`,
          homepage: typeof r.homepage === "string" && /^https?:\/\//i.test(r.homepage.trim()) ? r.homepage.trim() : null,
          topics: Array.isArray(r.topics) ? r.topics.filter((t): t is string => typeof t === "string") : [],
          language: typeof r.language === "string" ? r.language.trim() : null,
          stargazersCount: typeof r.stargazers_count === "number" ? r.stargazers_count : 0,
          pushedAt: typeof r.pushed_at === "string" ? r.pushed_at : null,
          archived: Boolean(r.archived),
          fork: Boolean(r.fork),
        };
        const prev = seenRepos.get(key);
        if (!prev || (raw.stargazersCount ?? 0) > (prev.stargazersCount ?? 0)) {
          seenRepos.set(key, raw);
        }
      }
    } catch (err) {
      errors.push({ label: spec.label, error: err instanceof Error ? err.message.slice(0, 140) : String(err) });
    }
  }

  const existingRows = await sql<{ slug: string; repo: string; description: string | null; homepage: string | null }[]>`
    SELECT slug, repo, description, homepage FROM evobio_software_packages WHERE repo IS NOT NULL`;
  const existingByRepo = new Map(existingRows.map((r) => [r.repo.trim().toLowerCase(), r]));

  let inserted = 0;
  let updated = 0;
  for (const repo of seenRepos.values()) {
    const parsed = normalizeGithubRepo(repo.fullName);
    if (!parsed) continue;
    const key = parsed.fullRepo.toLowerCase();
    const existing = existingByRepo.get(key);
    const starsNum = typeof repo.stargazersCount === "number" && Number.isFinite(repo.stargazersCount) ? repo.stargazersCount : null;
    const langStr = repo.language?.trim().slice(0, 48) || null;
    const pushedAtMs = repo.pushedAt ? Date.parse(repo.pushedAt) : NaN;
    const pushedAtIso = Number.isFinite(pushedAtMs) ? new Date(pushedAtMs).toISOString() : null;

    if (existing) {
      try {
        await sql`
          UPDATE evobio_software_packages
          SET description = COALESCE(NULLIF(btrim(description), ''), ${repo.description}),
              homepage = COALESCE(NULLIF(btrim(homepage), ''), ${repo.homepage || repo.htmlUrl}),
              github_stars = COALESCE(${starsNum}, github_stars),
              language = COALESCE(${langStr}, language),
              pushed_at = COALESCE(${pushedAtIso}::timestamptz, pushed_at),
              updated_at = now()
          WHERE slug = ${existing.slug}`;
      } catch (err) {
        if (!isMissingSoftwareColError(err)) throw err;
      }
      updated++;
    } else {
      const category = classifySoftwareCategory(repo);
      try {
        await sql`
          INSERT INTO evobio_software_packages (
            slug, name, category, repo, homepage, ecosystem, description, watched,
            github_stars, language, discovery_source, pushed_at, first_seen_at, updated_at
          )
          VALUES (
            ${parsed.slug}, ${repo.name}, ${category}, ${parsed.fullRepo},
            ${repo.homepage || repo.htmlUrl}, 'github', ${repo.description},
            false, ${starsNum}, ${langStr}, 'github_curated', ${pushedAtIso}::timestamptz, now(), now()
          )
          ON CONFLICT (slug) DO UPDATE SET
            github_stars = COALESCE(EXCLUDED.github_stars, evobio_software_packages.github_stars),
            language = COALESCE(EXCLUDED.language, evobio_software_packages.language),
            pushed_at = COALESCE(EXCLUDED.pushed_at, evobio_software_packages.pushed_at),
            updated_at = now()`;
        inserted++;
      } catch (err) {
        if (!isMissingSoftwareColError(err)) throw err;
        return {
          ok: false,
          queriesRun: CURATED_GITHUB_SEARCH_QUERIES.length,
          fetched,
          inserted,
          updated,
          errors: [...errors, { label: "db_migration", error: "数据库尚未执行 0366 迁移，请部署重启后重试。" }],
        };
      }
    }
  }

  if (inserted > 0 && modelCallsEnabled()) {
    void translatePendingSoftwareTexts(15).catch(() => {});
  }

  const result = {
    ok: errors.length < CURATED_GITHUB_SEARCH_QUERIES.length || seenRepos.size > 0,
    queriesRun,
    fetched,
    inserted,
    updated,
    errors,
  };
  if (errors.length === 0 && seenRepos.size > 0) {
    curatedSyncCache = { at: Date.now(), result };
  }
  return result;
}
