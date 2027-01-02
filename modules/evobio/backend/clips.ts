// Local PostgreSQL + atomic JSON + readable Markdown disk persistence for EvoBioRadar V9.9 /clips.
// Handles WeChat OA articles (with #js_content -> Markdown snapshot), batch chat-log extraction,
// AI chat links/transcripts, Markdown file uploads, and general web clips.
import { createHash } from "node:crypto";
import { readFile, unlink } from "node:fs/promises";
import path from "node:path";
import { atomicWriteText, createSerializedTask } from "./atomic-file.ts";
import { z } from "zod";
import { config, modelCallsEnabled } from "@aihot/backend/config";
import { sql } from "@aihot/backend/db";
import { modelRoute } from "@aihot/backend/editorial/models";
import { guardedFetch } from "@aihot/backend/lib/http-fetch";
import { chatJson } from "@aihot/backend/providers/llm";
import { completeReceipt } from "@aihot/backend/providers/receipts";
import type { ClipCategory, ClipFetchStatus, ClipItem, ClipKind, ClipsListResponse } from "../shared/types.ts";
import {
  canonicalizeWechatUrl,
  classifyClipCategories,
  extractFirstUrlFromText,
  extractWechatLinksFromText,
  makeClipId,
  normalizeClipCategories,
  normalizeClipCategory,
  normalizeClipKind,
  normalizeClipTags,
  parseMarkdownDocument,
  parseWechatArticleHtml,
} from "./clips-math.ts";
import { extractWechatArticleDom } from "./wechat-dom.ts";

const DISPLAY_BACKUP_PATH = ".data/clips/evobio-clips.json";
const REALISTIC_UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

interface ClipRow {
  id: string;
  kind: string;
  category?: string | null;
  categories?: string[] | null;
  title: string;
  url: string | null;
  source_name: string;
  author: string | null;
  published_at: string | null;
  summary: string | null;
  content_md: string | null;
  content_length?: number | null;
  cover_url: string | null;
  tags: string[] | null;
  note: string | null;
  fetch_status: string;
  archived_at?: Date | string | null;
  created_at: Date | string;
  updated_at: Date | string;
}

function clipsDir(): string {
  return path.join(config.dataDir, "clips");
}

function snapshotFilePath(): string {
  return path.join(clipsDir(), "evobio-clips.json");
}

function markdownFilePath(id: string): string {
  const safe = id.replace(/[^A-Za-z0-9._-]+/g, "_");
  return path.join(clipsDir(), "md", `${safe}.md`);
}

function rowToClip(row: ClipRow, projectNames?: string[]): ClipItem {
  const createdAt = row.created_at instanceof Date ? row.created_at.toISOString() : new Date(String(row.created_at)).toISOString();
  const updatedAt = row.updated_at instanceof Date ? row.updated_at.toISOString() : new Date(String(row.updated_at)).toISOString();
  const archivedAt = row.archived_at
    ? (row.archived_at instanceof Date ? row.archived_at.toISOString() : new Date(String(row.archived_at)).toISOString())
    : null;
  const kind: ClipKind = row.kind === "wechat" || row.kind === "ai_chat" || row.kind === "markdown" || row.kind === "web"
    ? row.kind
    : "web";
  const fetchStatus: ClipFetchStatus = row.fetch_status === "ok" || row.fetch_status === "pending" || row.fetch_status === "bookmark_only" || row.fetch_status === "failed"
    ? row.fetch_status
    : "ok";
  const catsFromArr = normalizeClipCategories(row.categories);
  const singleCat = normalizeClipCategory(row.category) ?? "general";
  const categories: ClipCategory[] = catsFromArr.length > 0 ? catsFromArr : [singleCat];
  const contentLength = row.content_md != null
    ? row.content_md.length
    : Math.max(0, Number(row.content_length ?? 0) || 0);
  const hasContent = contentLength > 0;
  return {
    id: row.id,
    kind,
    category: categories[0]!,
    categories,
    title: row.title,
    url: row.url,
    sourceName: row.source_name,
    author: row.author,
    publishedAt: row.published_at,
    summary: row.summary,
    contentMd: row.content_md ?? null,
    hasContent,
    contentLength,
    coverUrl: row.cover_url,
    tags: Array.isArray(row.tags) ? row.tags : [],
    note: row.note,
    fetchStatus,
    ...(projectNames ? { projectNames } : {}),
    createdAt,
    updatedAt,
    ...(archivedAt !== null ? { archivedAt } : {}),
  };
}

async function atomicWriteFile(filePath: string, content: string): Promise<void> {
  await atomicWriteText(filePath, content);
}

async function writeClipMarkdownFile(clip: ClipItem): Promise<void> {
  if (!clip.contentMd || !clip.contentMd.trim()) return;
  try {
    const fmLines = [
      "---",
      `title: ${JSON.stringify(clip.title)}`,
      `kind: ${clip.kind}`,
      ...(clip.sourceName ? [`source: ${JSON.stringify(clip.sourceName)}`] : []),
      ...(clip.author ? [`author: ${JSON.stringify(clip.author)}`] : []),
      ...(clip.publishedAt ? [`date: ${JSON.stringify(clip.publishedAt)}`] : []),
      ...(clip.url ? [`url: ${JSON.stringify(clip.url)}`] : []),
      ...(clip.tags.length > 0 ? [`tags: [${clip.tags.map((t) => JSON.stringify(t)).join(", ")}]`] : []),
      "---",
      "",
    ];
    const body = `${fmLines.join("\n")}${clip.note ? `> 批注：${clip.note}\n\n` : ""}${clip.contentMd}\n`;
    await atomicWriteFile(markdownFilePath(clip.id), body);
  } catch {
    // Non-fatal disk mirror failure.
  }
}

const writeClipsSnapshotToDisk = createSerializedTask(async (): Promise<void> => {
  try {
    let rows: ClipRow[];
    try {
      rows = await sql<ClipRow[]>`
        SELECT id, kind, category, categories, title, url, source_name, author, published_at, summary, content_md, cover_url, tags, note, fetch_status, archived_at, created_at, updated_at
        FROM evobio_clips
        ORDER BY updated_at DESC`;
    } catch (err) {
      if (!isMissingClipArchivedColError(err)) throw err;
      rows = await sql<ClipRow[]>`
        SELECT id, kind, category, categories, title, url, source_name, author, published_at, summary, content_md, cover_url, tags, note, fetch_status, created_at, updated_at
        FROM evobio_clips
        ORDER BY updated_at DESC`;
    }
    const items = rows.map((r) => rowToClip(r));
    await atomicWriteFile(
      snapshotFilePath(),
      `${JSON.stringify({ version: 1, updatedAt: new Date().toISOString(), items }, null, 2)}\n`,
    );
  } catch (err) {
    console.warn("[evobio.clips] Snapshot write skipped:", err);
  }
});

export async function hydrateClipsFromDiskIfEmpty(): Promise<{ hydrated: number }> {
  const [cnt] = await sql<{ n: number }[]>`SELECT count(*)::int AS n FROM evobio_clips`;
  if ((cnt?.n ?? 0) > 0) return { hydrated: 0 };

  let parsed: { items?: Array<Record<string, unknown>> };
  try {
    parsed = JSON.parse(await readFile(snapshotFilePath(), "utf8")) as typeof parsed;
  } catch {
    return { hydrated: 0 };
  }
  if (!Array.isArray(parsed.items)) return { hydrated: 0 };

  const insertBatch = async (withArchived: boolean): Promise<number> => {
    let count = 0;
    await sql.begin(async (tx) => {
      for (const it of parsed.items ?? []) {
        if (typeof it.id !== "string" || typeof it.title !== "string") continue;
        const url = typeof it.url === "string" && it.url.trim() ? it.url.trim() : null;
        const kind = normalizeClipKind(typeof it.kind === "string" ? it.kind : null, url);
        const parsedCats = normalizeClipCategories(it.categories ?? (it.category ? [it.category] : []));
        const cats = parsedCats.length > 0
          ? parsedCats
          : classifyClipCategories({
              title: it.title,
              sourceName: typeof it.sourceName === "string" ? it.sourceName : "",
              summary: typeof it.summary === "string" ? it.summary : null,
              contentMd: typeof it.contentMd === "string" ? it.contentMd : null,
              tags: normalizeClipTags(it.tags),
              url,
            });
        const res = withArchived
          ? await tx`
              INSERT INTO evobio_clips (
                id, kind, title, url, source_name, author, published_at, summary, content_md, cover_url, tags, category, categories, note, fetch_status, archived_at
              )
              VALUES (
                ${it.id}, ${kind}, ${it.title.slice(0, 220)}, ${url},
                ${typeof it.sourceName === "string" ? it.sourceName.slice(0, 80) : ""},
                ${typeof it.author === "string" ? it.author.slice(0, 80) : null},
                ${typeof it.publishedAt === "string" ? it.publishedAt.slice(0, 32) : null},
                ${typeof it.summary === "string" ? it.summary.slice(0, 400) : null},
                ${typeof it.contentMd === "string" ? it.contentMd : null},
                ${typeof it.coverUrl === "string" ? it.coverUrl : null},
                ${normalizeClipTags(it.tags)},
                ${cats[0]!},
                ${cats},
                ${typeof it.note === "string" ? it.note.slice(0, 1000) : null},
                ${typeof it.fetchStatus === "string" ? it.fetchStatus : "ok"},
                ${typeof it.archivedAt === "string" ? it.archivedAt : null}::timestamptz
              )
              ON CONFLICT (id) DO NOTHING`
          : await tx`
              INSERT INTO evobio_clips (
                id, kind, title, url, source_name, author, published_at, summary, content_md, cover_url, tags, category, categories, note, fetch_status
              )
              VALUES (
                ${it.id}, ${kind}, ${it.title.slice(0, 220)}, ${url},
                ${typeof it.sourceName === "string" ? it.sourceName.slice(0, 80) : ""},
                ${typeof it.author === "string" ? it.author.slice(0, 80) : null},
                ${typeof it.publishedAt === "string" ? it.publishedAt.slice(0, 32) : null},
                ${typeof it.summary === "string" ? it.summary.slice(0, 400) : null},
                ${typeof it.contentMd === "string" ? it.contentMd : null},
                ${typeof it.coverUrl === "string" ? it.coverUrl : null},
                ${normalizeClipTags(it.tags)},
                ${cats[0]!},
                ${cats},
                ${typeof it.note === "string" ? it.note.slice(0, 1000) : null},
                ${typeof it.fetchStatus === "string" ? it.fetchStatus : "ok"}
              )
              ON CONFLICT (id) DO NOTHING`;
        count += res.count;
      }
    });
    return count;
  };

  let hydrated = 0;
  try {
    hydrated = await insertBatch(true);
  } catch (err) {
    if (!isMissingClipArchivedColError(err)) throw err;
    hydrated = await insertBatch(false);
  }
  return { hydrated };
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function fetchUrlSnapshot(url: string): Promise<{
  ok: boolean;
  title: string | null;
  sourceName: string | null;
  author: string | null;
  publishedAt: string | null;
  summary: string | null;
  coverUrl: string | null;
  contentMd: string | null;
}> {
  try {
    const res = await guardedFetch(url, {
      route: "direct-first",
      timeoutMs: 12_000,
      maxBytes: 3 * 1024 * 1024,
      truncate: true,
      headers: {
        "User-Agent": REALISTIC_UA,
        "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        "Accept-Language": "zh-CN,zh;q=0.9,en;q=0.8",
      },
    });
    if (res.status < 200 || res.status >= 300) {
      return { ok: false, title: null, sourceName: null, author: null, publishedAt: null, summary: null, coverUrl: null, contentMd: null };
    }
    const html = res.text();
    // WeChat anti-bot verification page detection
    if (/mp\.weixin\.qq\.com/i.test(url) && /环境异常|请在微信客户端打开链接|该内容已被发布者删除|内容因违规无法查看/.test(html) && !/id=["']js_content["']/.test(html)) {
      const parsed = parseWechatArticleHtml(html, url);
      return { ok: false, ...parsed, contentMd: null };
    }
    const parsed = extractWechatArticleDom(html, url);
    return { ok: Boolean(parsed.title || parsed.contentMd), ...parsed };
  } catch {
    return { ok: false, title: null, sourceName: null, author: null, publishedAt: null, summary: null, coverUrl: null, contentMd: null };
  }
}

function isMissingClipArchivedColError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const code = (err as { code?: unknown }).code;
  const msg = err instanceof Error ? err.message : String(err);
  return code === "42703" || /column .*archived_at.* does not exist/i.test(msg);
}

let legacyCategoriesChecked = false;

export async function listClips(opts?: {
  kind?: string;
  category?: string;
  tag?: string;
  q?: string;
  limit?: number;
  offset?: number;
}): Promise<ClipsListResponse> {
  const safeLimit = Math.max(10, Math.min(opts?.limit ?? 40, 200));
  const safeOffset = Math.max(0, Math.min(Math.floor(opts?.offset ?? 0), 20_000));
  const kindFilter = opts?.kind === "wechat" || opts?.kind === "ai_chat" || opts?.kind === "markdown" || opts?.kind === "web"
    ? opts.kind
    : null;
  const catFilter = normalizeClipCategory(opts?.category);
  const tagFilter = opts?.tag?.trim() || null;
  const kw = opts?.q?.trim() ? `%${opts.q.trim()}%` : null;

  // Auto-backfill legacy rows where categories[] is still empty (0-Token, fast, once per process once drained)
  if (!legacyCategoriesChecked) {
    try {
      const emptyRows = await sql<{
        id: string;
        title: string;
        source_name: string;
        summary: string | null;
        content_md: string | null;
        tags: string[] | null;
        url: string | null;
      }[]>`
        SELECT id, title, source_name, summary, content_md, tags, url
        FROM evobio_clips
        WHERE cardinality(categories) = 0
        LIMIT 300`;
      for (const r of emptyRows) {
        const nextCats = classifyClipCategories({
          title: r.title,
          sourceName: r.source_name,
          summary: r.summary,
          contentMd: r.content_md,
          tags: r.tags ?? [],
          url: r.url,
        });
        await sql`
          UPDATE evobio_clips
          SET category = ${nextCats[0]!},
              categories = ${nextCats}
          WHERE id = ${r.id}`;
      }
      if (emptyRows.length < 300) legacyCategoriesChecked = true;
    } catch {
      // Non-fatal if column isn't populated yet.
    }
  }

  const runListQueries = (excludeArchived: boolean) => {
    const activeCond = excludeArchived ? sql`AND archived_at IS NULL` : sql``;
    const activeWhere = excludeArchived ? sql`WHERE archived_at IS NULL` : sql``;
    return Promise.all([
      sql<{ wechat: number; ai_chat: number; markdown: number; web: number; pending_fetch: number }[]>`
        SELECT
          count(*) FILTER (WHERE kind = 'wechat')::int AS wechat,
          count(*) FILTER (WHERE kind = 'ai_chat')::int AS ai_chat,
          count(*) FILTER (WHERE kind = 'markdown')::int AS markdown,
          count(*) FILTER (WHERE kind = 'web')::int AS web,
          count(*) FILTER (WHERE kind = 'wechat' AND fetch_status IN ('pending', 'failed'))::int AS pending_fetch
        FROM evobio_clips
        ${activeWhere}`,
      sql<{ category: string; n: number }[]>`
        SELECT cat AS category, count(*)::int AS n
        FROM evobio_clips,
          LATERAL unnest(CASE WHEN cardinality(categories) > 0 THEN categories ELSE ARRAY[coalesce(category, 'general')] END) AS cat
        ${activeWhere}
        GROUP BY 1`,
      sql<{ n: number }[]>`
        SELECT count(*)::int AS n
        FROM evobio_clips
        WHERE 1=1
          ${activeCond}
          ${kindFilter ? sql`AND kind = ${kindFilter}` : sql``}
          ${catFilter ? sql`AND ${catFilter} = ANY(CASE WHEN cardinality(categories) > 0 THEN categories ELSE ARRAY[coalesce(category, 'general')] END)` : sql``}
          ${tagFilter ? sql`AND ${tagFilter} = ANY(tags)` : sql``}
          ${kw ? sql`AND (
            title ILIKE ${kw}
            OR coalesce(summary, '') ILIKE ${kw}
            OR coalesce(content_md, '') ILIKE ${kw}
            OR coalesce(note, '') ILIKE ${kw}
            OR coalesce(source_name, '') ILIKE ${kw}
            OR coalesce(url, '') ILIKE ${kw}
          )` : sql``}`,
      sql<ClipRow[]>`
        SELECT id, kind, category, categories, title, url, source_name, author, published_at, summary, NULL::text AS content_md, length(coalesce(content_md, ''))::int AS content_length, cover_url, tags, note, fetch_status, created_at, updated_at
        FROM evobio_clips
        WHERE 1=1
          ${activeCond}
          ${kindFilter ? sql`AND kind = ${kindFilter}` : sql``}
          ${catFilter ? sql`AND ${catFilter} = ANY(CASE WHEN cardinality(categories) > 0 THEN categories ELSE ARRAY[coalesce(category, 'general')] END)` : sql``}
          ${tagFilter ? sql`AND ${tagFilter} = ANY(tags)` : sql``}
          ${kw ? sql`AND (
            title ILIKE ${kw}
            OR coalesce(summary, '') ILIKE ${kw}
            OR coalesce(content_md, '') ILIKE ${kw}
            OR coalesce(note, '') ILIKE ${kw}
            OR coalesce(source_name, '') ILIKE ${kw}
            OR coalesce(url, '') ILIKE ${kw}
          )` : sql``}
        ORDER BY updated_at DESC
        LIMIT ${safeLimit}
        OFFSET ${safeOffset}`,
    ]);
  };

  let countRows: Array<{ wechat: number; ai_chat: number; markdown: number; web: number; pending_fetch: number }>;
  let catRows: Array<{ category: string; n: number }>;
  let totalRows: Array<{ n: number }>;
  let rows: ClipRow[];
  try {
    [countRows, catRows, totalRows, rows] = await runListQueries(true);
  } catch (err) {
    if (!isMissingClipArchivedColError(err)) throw err;
    [countRows, catRows, totalRows, rows] = await runListQueries(false);
  }

  const itemKeys = rows.map((r) => `clip:${r.id}`);
  const projMap = new Map<string, string[]>();
  if (itemKeys.length > 0) {
    const projRows = await sql<{ item_key: string; title: string }[]>`
      SELECT pi.item_key, rp.title
      FROM evobio_project_items pi
      JOIN evobio_research_projects rp ON rp.id = pi.project_id
      WHERE pi.item_key = ANY(${itemKeys}::text[])
      ORDER BY pi.added_at DESC`;
    for (const p of projRows) {
      const list = projMap.get(p.item_key) ?? [];
      if (!list.includes(p.title)) list.push(p.title);
      projMap.set(p.item_key, list);
    }
  }

  const c = countRows[0] ?? { wechat: 0, ai_chat: 0, markdown: 0, web: 0, pending_fetch: 0 };
  const byCategory: Record<ClipCategory, number> = {
    paper_reading: 0,
    evobio_genomics: 0,
    bioinfo_methods: 0,
    ai_coding: 0,
    grant_writing: 0,
    cross_science: 0,
    general: 0,
  };
  for (const r of catRows) {
    const ck = normalizeClipCategory(r.category) ?? "general";
    byCategory[ck] += Number(r.n ?? 0);
  }
  const total = totalRows[0]?.n ?? 0;
  return {
    items: rows.map((r) => rowToClip(r, projMap.get(`clip:${r.id}`) ?? [])),
    counts: {
      total: c.wechat + c.ai_chat + c.markdown + c.web,
      wechat: c.wechat,
      ai_chat: c.ai_chat,
      markdown: c.markdown,
      web: c.web,
      pendingFetch: c.pending_fetch,
      byCategory,
    },
    total,
    limit: safeLimit,
    offset: safeOffset,
    hasMore: safeOffset + rows.length < total,
    diskBackupPath: DISPLAY_BACKUP_PATH,
  };
}

export async function createOrImportClip(input: {
  url?: string | null;
  title?: string | null;
  kind?: string | null;
  sourceName?: string | null;
  author?: string | null;
  summary?: string | null;
  contentMd?: string | null;
  tags?: unknown;
  category?: string | null;
  categories?: unknown;
  note?: string | null;
  fetchContent?: boolean;
}): Promise<{ ok: boolean; item?: ClipItem; created?: boolean; error?: string }> {
  const rawUrl = input.url?.trim() || null;
  const cleanUrl = rawUrl
    ? (canonicalizeWechatUrl(rawUrl) ?? (/^https?:\/\/\S+$/i.test(rawUrl) ? rawUrl : null))
    : null;
  const rawContent = input.contentMd?.trim() || null;

  if (!cleanUrl && !rawContent && !input.title?.trim()) {
    return { ok: false, error: "请提供有效链接、Markdown 正文或标题。" };
  }

  const kind = normalizeClipKind(input.kind, cleanUrl);
  const tags = normalizeClipTags(input.tags);
  const note = input.note?.trim().slice(0, 1000) || null;

  if (cleanUrl) {
    const [existing] = await sql<ClipRow[]>`
      SELECT id, kind, title, url, source_name, author, published_at, summary, content_md, cover_url, tags, category, categories, note, fetch_status, created_at, updated_at
      FROM evobio_clips
      WHERE url = ${cleanUrl}
      LIMIT 1`;
    if (existing) {
      const mergedTags = normalizeClipTags([...(existing.tags ?? []), ...tags]);
      const nextNote = note ?? existing.note;
      const nextMd = rawContent ?? existing.content_md;
      const nextTitle = (input.title?.trim() || existing.title).slice(0, 220);
      const [updated] = await sql<ClipRow[]>`
        UPDATE evobio_clips SET
          title = ${nextTitle},
          tags = ${mergedTags},
          note = ${nextNote},
          content_md = ${nextMd},
          fetch_status = ${nextMd ? "ok" : existing.fetch_status},
          updated_at = now()
        WHERE id = ${existing.id}
        RETURNING id, kind, title, url, source_name, author, published_at, summary, content_md, cover_url, tags, category, categories, note, fetch_status, created_at, updated_at`;
      const clip = rowToClip(updated!);
      await writeClipMarkdownFile(clip);
      void writeClipsSnapshotToDisk();
      return { ok: true, item: clip, created: false };
    }
  }

  let title = input.title?.trim().slice(0, 220) || "";
  let sourceName = input.sourceName?.trim().slice(0, 80) || "";
  let author = input.author?.trim().slice(0, 80) || null;
  let publishedAt: string | null = null;
  let summary = input.summary?.trim().slice(0, 400) || null;
  let contentMd = rawContent;
  let coverUrl: string | null = null;
  let fetchStatus: ClipFetchStatus = kind === "ai_chat" && !rawContent ? "bookmark_only" : "ok";

  if (rawContent && (!title || kind === "markdown")) {
    const parsedMd = parseMarkdownDocument(rawContent);
    if (!title) title = parsedMd.title;
    if (!summary) summary = parsedMd.summary;
    if (!sourceName) sourceName = parsedMd.sourceName;
    if (!author) author = parsedMd.author;
    publishedAt = parsedMd.publishedAt;
    if (tags.length === 0 && parsedMd.tags.length > 0) tags.push(...parsedMd.tags);
  }

  const shouldFetch = Boolean(cleanUrl && input.fetchContent !== false && kind !== "ai_chat");
  if (shouldFetch && cleanUrl) {
    const fetched = await fetchUrlSnapshot(cleanUrl);
    if (fetched.ok) {
      title = title || fetched.title || "";
      sourceName = sourceName || fetched.sourceName || "";
      author = author || fetched.author;
      publishedAt = publishedAt || fetched.publishedAt;
      summary = summary || fetched.summary;
      coverUrl = fetched.coverUrl;
      if (!contentMd && fetched.contentMd) contentMd = fetched.contentMd;
      fetchStatus = contentMd ? "ok" : "bookmark_only";
    } else {
      fetchStatus = kind === "wechat" ? "failed" : "bookmark_only";
    }
  }

  if (!sourceName) {
    if (kind === "wechat") sourceName = "微信公众号";
    else if (kind === "ai_chat") sourceName = cleanUrl && /chatgpt|openai/i.test(cleanUrl) ? "ChatGPT 对话" : "AI 对话";
    else if (kind === "markdown") sourceName = "本地 Markdown";
    else sourceName = cleanUrl ? (() => { try { return new URL(cleanUrl).hostname; } catch { return "网页剪藏"; } })() : "网页剪藏";
  }

  if (!title) {
    title = cleanUrl
      ? (kind === "wechat" ? "微信公众号文章（待补抓标题）" : kind === "ai_chat" ? "AI 对话记录" : cleanUrl.slice(0, 80))
      : "未命名笔记";
  }

  const id = makeClipId(kind, cleanUrl || `${title}:${Date.now()}`);
  const explicitCats = normalizeClipCategories(input.categories ?? (input.category ? [input.category] : []));
  const categories: ClipCategory[] = explicitCats.length > 0
    ? explicitCats
    : classifyClipCategories({
        title,
        sourceName,
        summary,
        contentMd,
        tags,
        url: cleanUrl,
      });
  const category = categories[0]!;
  const [inserted] = cleanUrl
    ? await sql<ClipRow[]>`
        INSERT INTO evobio_clips (
          id, kind, category, categories, title, url, source_name, author, published_at, summary, content_md, cover_url, tags, note, fetch_status, created_at, updated_at
        )
        VALUES (
          ${id}, ${kind}, ${category}, ${categories}, ${title}, ${cleanUrl}, ${sourceName}, ${author}, ${publishedAt},
          ${summary}, ${contentMd}, ${coverUrl}, ${tags}, ${note}, ${fetchStatus}, now(), now()
        )
        ON CONFLICT (url) DO UPDATE SET
          title = EXCLUDED.title,
          category = EXCLUDED.category,
          categories = EXCLUDED.categories,
          content_md = COALESCE(EXCLUDED.content_md, evobio_clips.content_md),
          note = COALESCE(EXCLUDED.note, evobio_clips.note),
          fetch_status = CASE WHEN EXCLUDED.content_md IS NOT NULL THEN 'ok' ELSE evobio_clips.fetch_status END,
          updated_at = now()
        RETURNING id, kind, category, categories, title, url, source_name, author, published_at, summary, content_md, cover_url, tags, note, fetch_status, created_at, updated_at`
    : await sql<ClipRow[]>`
        INSERT INTO evobio_clips (
          id, kind, category, categories, title, url, source_name, author, published_at, summary, content_md, cover_url, tags, note, fetch_status, created_at, updated_at
        )
        VALUES (
          ${id}, ${kind}, ${category}, ${categories}, ${title}, ${cleanUrl}, ${sourceName}, ${author}, ${publishedAt},
          ${summary}, ${contentMd}, ${coverUrl}, ${tags}, ${note}, ${fetchStatus}, now(), now()
        )
        ON CONFLICT (id) DO UPDATE SET
          title = EXCLUDED.title,
          category = EXCLUDED.category,
          categories = EXCLUDED.categories,
          content_md = COALESCE(EXCLUDED.content_md, evobio_clips.content_md),
          note = COALESCE(EXCLUDED.note, evobio_clips.note),
          updated_at = now()
        RETURNING id, kind, category, categories, title, url, source_name, author, published_at, summary, content_md, cover_url, tags, note, fetch_status, created_at, updated_at`;

  const clip = rowToClip(inserted!);
  await writeClipMarkdownFile(clip);
  void writeClipsSnapshotToDisk();
  return { ok: true, item: clip, created: true };
}

export async function quickSaveClip(input: {
  url?: string | null;
  text?: string | null;
  title?: string | null;
  note?: string | null;
  tags?: unknown;
  kind?: string | null;
}): Promise<{
  ok: boolean;
  id?: string;
  title?: string;
  kind?: ClipKind;
  fetchStatus?: ClipFetchStatus;
  created?: boolean;
  createdFlag?: "NEW" | "DUP";
  clipUrl?: string;
  error?: string;
}> {
  const rawUrl = input.url?.trim() || "";
  const rawText = input.text?.trim() || "";
  let targetUrl: string | null = /^https?:\/\//i.test(rawUrl) ? rawUrl : null;
  let hintTitle: string | null = input.title?.trim() || null;

  if (!targetUrl && rawText) {
    const ext = extractFirstUrlFromText(rawText);
    targetUrl = ext.url;
    if (!hintTitle) hintTitle = ext.hintTitle;
  }
  if (!targetUrl && !rawText) {
    return { ok: false, error: "缺少 url 或分享文本 text" };
  }

  const res = await createOrImportClip({
    url: targetUrl,
    title: hintTitle,
    kind: input.kind,
    contentMd: !targetUrl ? rawText : null,
    note: input.note,
    tags: input.tags ?? (targetUrl && /mp\.weixin\.qq\.com/i.test(targetUrl) ? ["微信速存"] : []),
    fetchContent: true,
  });

  if (!res.ok || !res.item) {
    return { ok: false, error: res.error ?? "保存失败" };
  }
  return {
    ok: true,
    id: res.item.id,
    title: res.item.title,
    kind: res.item.kind,
    fetchStatus: res.item.fetchStatus,
    created: res.created,
    createdFlag: res.created ? "NEW" : "DUP",
    clipUrl: "/clips",
  };
}

export async function fetchPendingWechatClips(limit = 12): Promise<{
  checked: number;
  fetched: number;
  failed: number;
  remaining: number;
}> {
  const safeLimit = Math.max(1, Math.min(Math.floor(limit), 25));
  const pending = await sql<ClipRow[]>`
    SELECT id, kind, title, url, source_name, author, published_at, summary, content_md, cover_url, tags, category, categories, note, fetch_status, created_at, updated_at
    FROM evobio_clips
    WHERE kind = 'wechat' AND url IS NOT NULL AND fetch_status IN ('pending', 'failed')
    ORDER BY created_at DESC
    LIMIT ${safeLimit}`;

  let fetched = 0;
  let failed = 0;
  for (let i = 0; i < pending.length; i++) {
    const row = pending[i]!;
    if (i > 0) await sleep(650);
    const snap = await fetchUrlSnapshot(row.url!);
    if (snap.ok && (snap.contentMd || snap.title)) {
      const existingCats = normalizeClipCategories(row.categories?.length ? row.categories : (row.category ? [row.category] : []));
      const nextCats = existingCats.length > 0 && !(existingCats.length === 1 && existingCats[0] === "general")
        ? existingCats
        : classifyClipCategories({
            title: snap.title || row.title,
            sourceName: snap.sourceName || row.source_name || "微信公众号",
            summary: snap.summary || row.summary,
            contentMd: snap.contentMd || row.content_md,
            tags: row.tags,
            url: row.url,
          });
      const [updated] = await sql<ClipRow[]>`
        UPDATE evobio_clips SET
          title = ${snap.title || row.title},
          source_name = ${snap.sourceName || row.source_name || "微信公众号"},
          author = COALESCE(${snap.author}, author),
          published_at = COALESCE(${snap.publishedAt}, published_at),
          summary = COALESCE(${snap.summary}, summary),
          cover_url = COALESCE(${snap.coverUrl}, cover_url),
          content_md = COALESCE(${snap.contentMd}, content_md),
          category = ${nextCats[0]!},
          categories = ${nextCats},
          fetch_status = ${snap.contentMd ? "ok" : "bookmark_only"},
          updated_at = now()
        WHERE id = ${row.id}
        RETURNING id, kind, title, url, source_name, author, published_at, summary, content_md, cover_url, tags, category, categories, note, fetch_status, created_at, updated_at`;
      if (updated) await writeClipMarkdownFile(rowToClip(updated));
      fetched++;
    } else {
      await sql`UPDATE evobio_clips SET fetch_status = 'failed', updated_at = now() WHERE id = ${row.id}`;
      failed++;
    }
  }

  if (pending.length > 0) void writeClipsSnapshotToDisk();
  const [remRow] = await sql<{ n: number }[]>`
    SELECT count(*)::int AS n FROM evobio_clips WHERE kind = 'wechat' AND fetch_status IN ('pending', 'failed')`;
  return {
    checked: pending.length,
    fetched,
    failed,
    remaining: remRow?.n ?? 0,
  };
}

export async function importWechatBatch(input: {
  text: string;
  tags?: unknown;
  fetchNowLimit?: number;
}): Promise<{
  ok: true;
  extracted: number;
  created: number;
  skipped: number;
  fetchedNow: number;
  pendingRemaining: number;
}> {
  const links = extractWechatLinksFromText(input.text, 200);
  const tags = normalizeClipTags(input.tags);
  const finalTags = tags.length > 0 ? tags : ["群记录导入"];

  let created = 0;
  let skipped = 0;
  if (links.length > 0) {
    const ids = links.map((l) => makeClipId("wechat", l.url));
    const titles = links.map((l) => (l.hintTitle || "微信公众号文章（待抓取标题与正文）").slice(0, 220));
    const urls = links.map((l) => l.url);
    const insertedRows = await sql<{ id: string }[]>`
      INSERT INTO evobio_clips (
        id, kind, title, url, source_name, tags, fetch_status, created_at, updated_at
      )
      SELECT u.id, 'wechat', u.title, u.url, '微信公众号', ${finalTags}::text[], 'pending', now(), now()
      FROM unnest(${ids}::text[], ${titles}::text[], ${urls}::text[]) AS u(id, title, url)
      ON CONFLICT (url) DO NOTHING
      RETURNING id`;
    created = insertedRows.length;
    skipped = Math.max(0, links.length - created);
  }

  // Cap synchronous HTTP fetches to 2 items (~<=25s) so batch imports never exceed Fastify's 65s requestTimeout.
  const fetchLimit = Math.max(0, Math.min(Math.floor(input.fetchNowLimit ?? 2), 2));
  let fetchedNow = 0;
  let pendingRemaining = 0;
  if (created > 0 && fetchLimit > 0) {
    const bf = await fetchPendingWechatClips(fetchLimit);
    fetchedNow = bf.fetched;
    pendingRemaining = bf.remaining;
  } else {
    const [remRow] = await sql<{ n: number }[]>`
      SELECT count(*)::int AS n FROM evobio_clips WHERE kind = 'wechat' AND fetch_status IN ('pending', 'failed')`;
    pendingRemaining = remRow?.n ?? 0;
  }

  void writeClipsSnapshotToDisk();
  return {
    ok: true,
    extracted: links.length,
    created,
    skipped,
    fetchedNow,
    pendingRemaining,
  };
}

export async function importMarkdownClips(input: {
  files: Array<{ filename: string; content: string }>;
  kind?: "markdown" | "ai_chat";
  tags?: unknown;
}): Promise<{ ok: true; imported: number; items: ClipItem[] }> {
  const extraTags = normalizeClipTags(input.tags);
  const kind: ClipKind = input.kind === "ai_chat" ? "ai_chat" : "markdown";
  const items: ClipItem[] = [];

  for (const file of input.files.slice(0, 30)) {
    const parsed = parseMarkdownDocument(file.content, file.filename);
    if (!parsed.contentMd.trim()) continue;
    const mergedTags = normalizeClipTags([...parsed.tags, ...extraTags]);
    const res = await createOrImportClip({
      url: parsed.url,
      title: parsed.title,
      kind,
      sourceName: parsed.sourceName,
      author: parsed.author,
      summary: parsed.summary,
      contentMd: parsed.contentMd,
      tags: mergedTags,
      fetchContent: false,
    });
    if (res.ok && res.item) items.push(res.item);
  }
  return { ok: true, imported: items.length, items };
}

export async function getClipById(id: string): Promise<ClipItem | null> {
  const [row] = await sql<ClipRow[]>`
    SELECT id, kind, category, categories, title, url, source_name, author, published_at, summary, content_md, cover_url, tags, note, fetch_status, created_at, updated_at
    FROM evobio_clips
    WHERE id = ${id}
    LIMIT 1`;
  if (!row) return null;
  const projRows = await sql<{ title: string }[]>`
    SELECT rp.title
    FROM evobio_project_items pi
    JOIN evobio_research_projects rp ON rp.id = pi.project_id
    WHERE pi.item_key = ${`clip:${row.id}`}
    ORDER BY pi.added_at DESC`;
  const projectNames: string[] = [];
  for (const p of projRows) {
    if (!projectNames.includes(p.title)) projectNames.push(p.title);
  }
  return rowToClip(row, projectNames);
}

export async function updateClip(
  id: string,
  patch: { title?: string; category?: string | null; categories?: unknown; tags?: unknown; note?: string | null; contentMd?: string | null },
): Promise<ClipItem | null> {
  const [existing] = await sql<ClipRow[]>`
    SELECT id, kind, category, categories, title, url, source_name, author, published_at, summary, content_md, cover_url, tags, note, fetch_status, created_at, updated_at
    FROM evobio_clips WHERE id = ${id} LIMIT 1`;
  if (!existing) return null;

  const nextTitle = patch.title !== undefined && patch.title.trim() ? patch.title.trim().slice(0, 220) : existing.title;
  let nextCats: ClipCategory[];
  if (patch.categories !== undefined) {
    const norm = normalizeClipCategories(patch.categories);
    nextCats = norm.length > 0 ? norm : ["general"];
  } else if (patch.category !== undefined) {
    nextCats = [normalizeClipCategory(patch.category) ?? "general"];
  } else {
    const cur = normalizeClipCategories(existing.categories);
    nextCats = cur.length > 0 ? cur : [normalizeClipCategory(existing.category) ?? "general"];
  }
  const nextCategory = nextCats[0]!;
  const nextTags = patch.tags !== undefined ? normalizeClipTags(patch.tags) : (existing.tags ?? []);
  const nextNote = patch.note !== undefined ? (patch.note?.trim().slice(0, 1000) || null) : existing.note;
  const nextMd = patch.contentMd !== undefined ? (patch.contentMd?.trim() || null) : existing.content_md;

  const [updated] = await sql<ClipRow[]>`
    UPDATE evobio_clips SET
      title = ${nextTitle},
      category = ${nextCategory},
      categories = ${nextCats},
      tags = ${nextTags},
      note = ${nextNote},
      content_md = ${nextMd},
      updated_at = now()
    WHERE id = ${id}
    RETURNING id, kind, category, categories, title, url, source_name, author, published_at, summary, content_md, cover_url, tags, note, fetch_status, created_at, updated_at`;

  const clip = rowToClip(updated!);
  await writeClipMarkdownFile(clip);
  void writeClipsSnapshotToDisk();
  return clip;
}

export async function refetchClip(id: string): Promise<{ ok: boolean; item?: ClipItem; error?: string }> {
  const [existing] = await sql<ClipRow[]>`
    SELECT id, kind, category, categories, title, url, source_name, author, published_at, summary, content_md, cover_url, tags, note, fetch_status, created_at, updated_at
    FROM evobio_clips WHERE id = ${id} LIMIT 1`;
  if (!existing) return { ok: false, error: "not_found" };
  if (!existing.url) return { ok: false, error: "missing_url" };

  const snap = await fetchUrlSnapshot(existing.url);
  if (!snap.ok) {
    await sql`UPDATE evobio_clips SET fetch_status = 'failed', updated_at = now() WHERE id = ${id}`;
    return { ok: false, error: "目标页面暂无法抓取（可能触发微信验证或已删文）" };
  }
  const nextTitle = snap.title || existing.title;
  const nextSource = snap.sourceName || existing.source_name;
  const nextSummary = snap.summary ?? existing.summary;
  const nextMd = snap.contentMd ?? existing.content_md;
  const nextCats = classifyClipCategories({
    title: nextTitle,
    sourceName: nextSource,
    summary: nextSummary,
    contentMd: nextMd,
    tags: existing.tags ?? [],
    url: existing.url,
  });
  const [updated] = await sql<ClipRow[]>`
    UPDATE evobio_clips SET
      title = ${nextTitle},
      source_name = ${nextSource},
      category = ${nextCats[0]!},
      categories = ${nextCats},
      author = COALESCE(${snap.author}, author),
      published_at = COALESCE(${snap.publishedAt}, published_at),
      summary = COALESCE(${snap.summary}, summary),
      cover_url = COALESCE(${snap.coverUrl}, cover_url),
      content_md = COALESCE(${snap.contentMd}, content_md),
      fetch_status = ${snap.contentMd ? "ok" : "bookmark_only"},
      updated_at = now()
    WHERE id = ${id}
    RETURNING id, kind, category, categories, title, url, source_name, author, published_at, summary, content_md, cover_url, tags, note, fetch_status, created_at, updated_at`;
  const clip = rowToClip(updated!);
  await writeClipMarkdownFile(clip);
  void writeClipsSnapshotToDisk();
  return { ok: true, item: clip };
}

/** Zero-Token multi-label re-classification across all saved clips. */
export async function reclassifyAllClips(): Promise<{ checked: number; updated: number }> {
  const rows = await sql<{
    id: string;
    category: string | null;
    categories: string[] | null;
    title: string;
    source_name: string;
    summary: string | null;
    content_md: string | null;
    tags: string[] | null;
    url: string | null;
  }[]>`
    SELECT id, category, categories, title, source_name, summary, left(coalesce(content_md, ''), 1500) AS content_md, tags, url
    FROM evobio_clips`;
  const updates: Array<{ id: string; category: ClipCategory; categories: ClipCategory[] }> = [];
  for (const r of rows) {
    const nextCats = classifyClipCategories({
      title: r.title,
      sourceName: r.source_name,
      summary: r.summary,
      contentMd: r.content_md,
      tags: r.tags ?? [],
      url: r.url,
    });
    const prevKey = (r.categories && r.categories.length > 0 ? r.categories : [r.category ?? "general"]).join(",");
    const nextKey = nextCats.join(",");
    if (nextKey !== prevKey) {
      updates.push({ id: r.id, category: nextCats[0]!, categories: nextCats });
    }
  }
  if (updates.length > 0) {
    await sql.begin(async (tx) => {
      for (const u of updates) {
        await tx`
          UPDATE evobio_clips
          SET category = ${u.category},
              categories = ${u.categories}
          WHERE id = ${u.id}`;
      }
    });
    void writeClipsSnapshotToDisk();
  }
  return { checked: rows.length, updated: updates.length };
}

const ClipClassifyBatchSchema = z.object({
  items: z.array(z.object({
    id: z.string(),
    categories: z.array(z.string()).min(1).max(3),
  })),
});

/** Semantic multi-label classification via the cheapest prefilter flash model. */
export async function aiClassifyClips(opts?: {
  limit?: number;
  onlyGeneral?: boolean;
}): Promise<{ checked: number; classified: number; skipped?: string }> {
  if (!modelCallsEnabled()) {
    return { checked: 0, classified: 0, skipped: "model_calls_disabled" };
  }
  const safeLimit = Math.max(1, Math.min(opts?.limit ?? 20, 25));
  const rows = await sql<{
    id: string;
    title: string;
    source_name: string;
    summary: string | null;
    content_md: string | null;
    tags: string[] | null;
  }[]>`
    SELECT id, title, source_name, summary, content_md, tags
    FROM evobio_clips
    ${opts?.onlyGeneral ? sql`WHERE category = 'general' OR cardinality(categories) = 0` : sql``}
    ORDER BY (category = 'general') DESC, updated_at DESC
    LIMIT ${safeLimit}`;
  if (rows.length === 0) return { checked: 0, classified: 0 };

  const payload = rows.map((r) => ({
    id: r.id,
    title: r.title.slice(0, 160),
    source: r.source_name.slice(0, 60),
    tags: (r.tags ?? []).slice(0, 6),
    snippet: (r.summary || r.content_md || "").replace(/\s+/g, " ").trim().slice(0, 360),
  }));
  const route = await modelRoute("prefilter");
  const digest = createHash("sha256").update(JSON.stringify(payload)).digest("hex").slice(0, 12);
  const res = await chatJson({
    ...route,
    purpose: "classify_clips",
    subject: `evobio:clips-classify:${digest}`,
    promptVersion: "v1",
    system: [
      "你是科研剪藏智能分类助手。请为每条剪藏从以下 7 个标签中选择 1 到 3 个最贴合的标签：",
      "- paper_reading: 文献解读（顶刊/期刊/预印本论文解读、研究进展导读、团队发文报道）",
      "- evobio_genomics: 进化与基因组（进化、WGD、多倍体、性染色体、TE、比较基因组、群体遗传、鱼类/动植物基因组、单细胞/表观演化）",
      "- bioinfo_methods: 生信与生统方法（组装/比对/注释/流程/测序工具、R/Python 生信代码与可视化教程、统计分析）",
      "- ai_coding: AI 与编程工具（大模型/ChatGPT/Claude/Agent/MCP/Prompt、开发部署、效率工具、自动化）",
      "- grant_writing: 科研写作与基金（国自然标书、立项依据、投稿返修、审稿回复、科研绘图、汇报经验）",
      "- cross_science: 跨学科与科普（医学、神经、免疫、生态、气候、蛋白结构、科普或学术新闻）",
      "- general: 通用与生活杂记（仅在完全不属于以上任何一类时使用；不得与其他标签同时出现）",
      "严格返回 JSON：{\"items\":[{\"id\":\"...\",\"categories\":[\"...\"]}]}。",
    ].join("\n"),
    user: JSON.stringify({ items: payload }),
    schema: ClipClassifyBatchSchema,
    temperature: 0.1,
    maxTokens: 1600,
    timeoutMs: 60_000,
  });

  const validIds = new Set(rows.map((r) => r.id));
  let classified = 0;
  await sql.begin(async (tx) => {
    for (const it of res.data.items) {
      if (!validIds.has(it.id)) continue;
      const cats = normalizeClipCategories(it.categories);
      if (cats.length === 0) continue;
      await tx`
        UPDATE evobio_clips
        SET category = ${cats[0]!},
            categories = ${cats}
        WHERE id = ${it.id}`;
      classified++;
    }
    await completeReceipt(tx, res.receiptId);
  });
  if (classified > 0) void writeClipsSnapshotToDisk();
  return { checked: rows.length, classified };
}

export async function setClipArchived(id: string, archived: boolean, note?: string | null): Promise<boolean> {
  try {
    const cleanNote = note === undefined ? undefined : (note && note.trim() ? note.trim().slice(0, 1000) : null);
    const res = await sql`
      UPDATE evobio_clips
      SET archived_at = ${archived ? sql`now()` : sql`NULL`},
          note = CASE WHEN ${cleanNote !== undefined} THEN ${cleanNote ?? null} ELSE note END,
          updated_at = now()
      WHERE id = ${id}
      RETURNING id`;
    if (res.length === 0) return false;
    void writeClipsSnapshotToDisk();
    return true;
  } catch (err) {
    if (isMissingClipArchivedColError(err)) return false;
    throw err;
  }
}

export async function deleteClip(id: string): Promise<boolean> {
  const res = await sql`DELETE FROM evobio_clips WHERE id = ${id} RETURNING id`;
  if (res.length === 0) return false;
  try {
    await unlink(markdownFilePath(id));
  } catch {
    // Ignore missing md file.
  }
  void writeClipsSnapshotToDisk();
  return true;
}
