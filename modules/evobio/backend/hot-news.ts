// Lightweight, zero-LLM-token life-science hot news collector and query layer (Scheme A + B).
// Google Scholar alert titles are optionally batch-translated via the cheapest prefilter model when MODEL_CALLS_ENABLED=true.
import { createHash } from "node:crypto";
import { z } from "zod";
import { sql } from "@aihot/backend/db";
import { modelRoute } from "@aihot/backend/editorial/models";
import { guardedFetch } from "@aihot/backend/lib/http-fetch";
import { chatJson } from "@aihot/backend/providers/llm";
import { completeReceipt } from "@aihot/backend/providers/receipts";
import { syncExistingBookmarkNote, upsertBookmark } from "./bookmarks.ts";
import { classifyHotContentKind } from "./content-kind.ts";
import { extractCleanDoi, extractHtmlCitationMeta, parseCrossrefDate, stripJatsXml } from "./doi-import-math.ts";
import { reconstructOpenAlexAbstract } from "./labs-math.ts";
import { extractWechatArticleDom } from "./wechat-dom.ts";
import type { FeedbackLabel, HotItemContentResponse, HotNewsFeedItem, HotNewsResponse } from "../shared/types.ts";
import {
  decodeHtmlBytes,
  decodeXmlBytes,
  DEFAULT_HOT_FEEDS,
  discoverRssFeedUrlsFromHtml,
  filterHotItem,
  makeHotItemId,
  parseAnyHotFeed,
  parseEnvHotFeeds,
  parseRssOrAtomXml,
  unwrapHotArticleUrl,
  type HotFeedFilterMode,
  type HotFeedFormat,
  type HotFeedLang,
} from "./hot-news-math.ts";

function slugifyId(input: string): string {
  const s = input.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40);
  return s || "custom";
}

function isMissingColumnError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const code = (err as { code?: unknown }).code;
  const msg = err instanceof Error ? err.message : String(err);
  return code === "42703" || /column .*content_md.* does not exist/i.test(msg);
}

const HotTitleBatchSchema = z.object({
  items: z.array(z.object({
    id: z.string(),
    titleZh: z.string().max(240),
  })),
});

export async function translatePendingScholarHotTitles(limit = 25): Promise<{ translated: number; skipped?: string }> {
  if (process.env.MODEL_CALLS_ENABLED !== "true") {
    return { translated: 0, skipped: "model_calls_disabled" };
  }
  const rows = await sql<{ id: string; title: string }[]>`
    SELECT id, title
    FROM evobio_hot_items
    WHERE (feed_id ILIKE '%scholar%' OR feed_name ILIKE '%scholar%')
      AND (title_zh IS NULL OR btrim(title_zh) = '')
      AND title !~ '[\u4e00-\u9fff]'
    ORDER BY published_at DESC, fetched_at DESC
    LIMIT ${Math.max(1, Math.min(limit, 30))}`;
  if (rows.length === 0) return { translated: 0 };

  const route = await modelRoute("prefilter");
  const digest = createHash("sha256").update(rows.map((r) => `${r.id}:${r.title}`).join("\n")).digest("hex").slice(0, 12);
  const res = await chatJson({
    ...route,
    purpose: "translate_hot_titles",
    subject: `evobio:hot-scholar-zh:${digest}`,
    promptVersion: "v1",
    system: "你是进化生物学与生物信息学科研翻译助手。请将输入 JSON 中的英文论文标题准确、简洁地翻译为专业中文标题，保留物种学名（可不译或中英对照）、基因名、软件名及缩写（如 WGD、TE、T2T、Hi-C）。严格返回 JSON：{\"items\":[{\"id\":\"...\",\"titleZh\":\"...\"}]}。",
    user: JSON.stringify({ items: rows.map((r) => ({ id: r.id, title: r.title })) }),
    schema: HotTitleBatchSchema,
    temperature: 0.1,
    maxTokens: 1600,
    timeoutMs: 60_000,
  });

  const validIds = new Set(rows.map((r) => r.id));
  const pairs = res.data.items.filter((it) => validIds.has(it.id) && it.titleZh.trim());
  await sql.begin(async (tx) => {
    for (const pair of pairs) {
      await tx`UPDATE evobio_hot_items SET title_zh = ${pair.titleZh.trim().slice(0, 240)} WHERE id = ${pair.id}`;
    }
    await completeReceipt(tx, res.receiptId);
  });
  return { translated: pairs.length };
}

export async function seedDefaultHotFeeds(): Promise<{ seeded: number }> {
  const envFeeds = parseEnvHotFeeds(process.env.EVOBIO_HOT_FEEDS);
  const all = [...DEFAULT_HOT_FEEDS, ...envFeeds];
  let seeded = 0;
  for (const feed of all) {
    const res = await sql`
      INSERT INTO evobio_hot_feeds (id, name, url, lang, filter_mode, enabled, is_custom, updated_at)
      VALUES (${feed.id}, ${feed.name}, ${feed.url}, ${feed.lang}, ${feed.filterMode}, true, ${Boolean(feed.isCustom)}, now())
      ON CONFLICT (id) DO NOTHING`;
    seeded += res.count;
  }
  return { seeded };
}

export async function syncHotNewsFeeds(opts?: { feedId?: string }): Promise<{
  fetchedFeeds: number;
  keptItems: number;
  parsedItems: number;
  formats: Record<string, HotFeedFormat>;
  errors: Array<{ feedId: string; error: string }>;
}> {
  if (!opts?.feedId) {
    await seedDefaultHotFeeds();
  }
  const feeds = opts?.feedId
    ? await sql<{ id: string; name: string; url: string; lang: HotFeedLang; filter_mode: HotFeedFilterMode }[]>`
        SELECT id, name, url, lang, filter_mode FROM evobio_hot_feeds
        WHERE id = ${opts.feedId} AND url NOT LIKE 'email://%'`
    : await sql<{ id: string; name: string; url: string; lang: HotFeedLang; filter_mode: HotFeedFilterMode }[]>`
        SELECT id, name, url, lang, filter_mode FROM evobio_hot_feeds
        WHERE enabled = true AND url NOT LIKE 'email://%'
        ORDER BY is_custom ASC, name ASC`;

  let fetchedFeeds = 0;
  let keptItems = 0;
  let parsedItems = 0;
  const formats: Record<string, HotFeedFormat> = {};
  const errors: Array<{ feedId: string; error: string }> = [];

  for (const feed of feeds) {
    fetchedFeeds++;
    try {
      const res = await guardedFetch(feed.url, {
        route: "direct-first",
        privateFeedHost: true,
        timeoutMs: 15_000,
        maxBytes: 2 * 1024 * 1024,
        headers: {
          "User-Agent": "EvoBioRadar/1.0 (+RSS/Blog Hot Reader)",
          Accept: "application/rss+xml, application/atom+xml, application/feed+json, application/xml, text/xml, text/html;q=0.9, */*;q=0.5",
        },
      });
      if (res.status < 200 || res.status >= 300) {
        const msg = `HTTP ${res.status}`;
        errors.push({ feedId: feed.id, error: msg });
        await sql`UPDATE evobio_hot_feeds SET last_error = ${msg}, updated_at = now() WHERE id = ${feed.id}`;
        continue;
      }
      const bytes = new Uint8Array(res.body.buffer, res.body.byteOffset, res.body.byteLength);
      const ct = res.headers.get("content-type");
      const text = (ct ?? "").toLowerCase().includes("html") ? decodeHtmlBytes(bytes, ct) : decodeXmlBytes(bytes, ct);
      const result = parseAnyHotFeed(text, feed.url, ct, 35);
      formats[feed.id] = result.format;
      parsedItems += result.items.length;

      if (result.items.length === 0) {
        const msg = "未解析到文章条目（请确认链接为 RSS/Atom、Sitemap 或含文章列表的博客页）";
        errors.push({ feedId: feed.id, error: msg });
        await sql`UPDATE evobio_hot_feeds SET last_error = ${msg}, updated_at = now() WHERE id = ${feed.id}`;
        continue;
      }

      let keptForFeed = 0;
      for (const item of result.items) {
        const verdict = filterHotItem({
          title: item.title,
          summary: item.summary,
          lang: feed.lang === "en" ? "en" : "zh",
          filterMode: feed.filter_mode === "all" || feed.filter_mode === "light" ? feed.filter_mode : "keyword",
        });
        if (!verdict.keep) continue;
        const id = makeHotItemId(item.url);
        await sql`
          INSERT INTO evobio_hot_items (id, feed_id, feed_name, lang, title, url, summary, matched_tags, image_url, published_at, fetched_at)
          VALUES (${id}, ${feed.id}, ${feed.name}, ${feed.lang}, ${item.title}, ${item.url}, ${item.summary}, ${verdict.matchedTags}, ${item.imageUrl}, ${item.publishedAt}::timestamptz, now())
          ON CONFLICT (url) DO UPDATE SET
            feed_name = EXCLUDED.feed_name,
            title = EXCLUDED.title,
            summary = COALESCE(EXCLUDED.summary, evobio_hot_items.summary),
            matched_tags = EXCLUDED.matched_tags,
            image_url = COALESCE(EXCLUDED.image_url, evobio_hot_items.image_url),
            published_at = EXCLUDED.published_at,
            fetched_at = now()`;
        keptItems++;
        keptForFeed++;
      }

      if (keptForFeed === 0) {
        const msg = `解析到 ${result.items.length} 条，但全部被「关键词过滤」排除；可改用「轻度去噪」或「全部显示」`;
        await sql`UPDATE evobio_hot_feeds SET last_ok_at = now(), last_error = ${msg}, updated_at = now() WHERE id = ${feed.id}`;
      } else {
        await sql`UPDATE evobio_hot_feeds SET last_ok_at = now(), last_error = NULL, updated_at = now() WHERE id = ${feed.id}`;
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message.slice(0, 180) : String(err).slice(0, 180);
      errors.push({ feedId: feed.id, error: msg });
      await sql`UPDATE evobio_hot_feeds SET last_error = ${msg}, updated_at = now() WHERE id = ${feed.id}`;
    }
  }

  if (!opts?.feedId) {
    void translatePendingScholarHotTitles(25).catch(() => {});
  }
  return { fetchedFeeds, keptItems, parsedItems, formats, errors };
}

export async function queryHotNews(opts?: {
  lang?: string;
  feedId?: string;
  q?: string;
  limit?: number;
  offset?: number;
}): Promise<HotNewsResponse> {
  const safeLimit = Math.max(10, Math.min(opts?.limit ?? 60, 200));
  const safeOffset = Math.max(0, Math.min(Math.floor(opts?.offset ?? 0), 20_000));
  const langFilter = opts?.lang === "zh" || opts?.lang === "en" ? opts.lang : null;
  const feedFilter = opts?.feedId?.trim() || null;
  const keyword = opts?.q?.trim() ? `%${opts.q.trim()}%` : null;

  const fetchItemRows = async () => {
    try {
      return await sql<{
        id: string;
        feed_id: string;
        feed_name: string;
        lang: HotFeedLang;
        title: string;
        url: string;
        summary: string | null;
        matched_tags: string[] | null;
        image_url: string | null;
        title_zh: string | null;
        feedback_label: string | null;
        feedback_note: string | null;
        has_content: boolean;
        published_at: Date;
      }[]>`
        SELECT i.id, i.feed_id, i.feed_name, i.lang, i.title, i.url, i.summary, i.matched_tags, i.image_url, i.title_zh, i.feedback_label, i.feedback_note, (length(coalesce(i.content_md, '')) > 0) AS has_content, i.published_at
        FROM evobio_hot_items i
        JOIN evobio_hot_feeds f ON f.id = i.feed_id
        WHERE f.enabled = true
          ${langFilter ? sql`AND i.lang = ${langFilter}` : sql``}
          ${feedFilter ? sql`AND i.feed_id = ${feedFilter}` : sql``}
          ${keyword ? sql`AND (i.title ILIKE ${keyword} OR coalesce(i.title_zh, '') ILIKE ${keyword} OR coalesce(i.summary, '') ILIKE ${keyword} OR coalesce(i.feedback_note, '') ILIKE ${keyword} OR i.feed_name ILIKE ${keyword})` : sql``}
        ORDER BY i.published_at DESC, i.fetched_at DESC
        LIMIT ${safeLimit}
        OFFSET ${safeOffset}`;
    } catch (err) {
      if (!isMissingColumnError(err)) throw err;
      return await sql<{
        id: string;
        feed_id: string;
        feed_name: string;
        lang: HotFeedLang;
        title: string;
        url: string;
        summary: string | null;
        matched_tags: string[] | null;
        image_url: string | null;
        title_zh: string | null;
        feedback_label: string | null;
        feedback_note: string | null;
        has_content: boolean;
        published_at: Date;
      }[]>`
        SELECT i.id, i.feed_id, i.feed_name, i.lang, i.title, i.url, i.summary, i.matched_tags, i.image_url, i.title_zh, i.feedback_label, i.feedback_note, false AS has_content, i.published_at
        FROM evobio_hot_items i
        JOIN evobio_hot_feeds f ON f.id = i.feed_id
        WHERE f.enabled = true
          ${langFilter ? sql`AND i.lang = ${langFilter}` : sql``}
          ${feedFilter ? sql`AND i.feed_id = ${feedFilter}` : sql``}
          ${keyword ? sql`AND (i.title ILIKE ${keyword} OR coalesce(i.title_zh, '') ILIKE ${keyword} OR coalesce(i.summary, '') ILIKE ${keyword} OR coalesce(i.feedback_note, '') ILIKE ${keyword} OR i.feed_name ILIKE ${keyword})` : sql``}
        ORDER BY i.published_at DESC, i.fetched_at DESC
        LIMIT ${safeLimit}
        OFFSET ${safeOffset}`;
    }
  };

  const [feedRows, itemRows, countRows, totalRows, latestRow] = await Promise.all([
    sql<{
      id: string;
      name: string;
      url: string;
      lang: HotFeedLang;
      filter_mode: HotFeedFilterMode;
      enabled: boolean;
      is_custom: boolean;
      last_ok_at: Date | null;
      last_error: string | null;
      item_count: number;
    }[]>`
      SELECT
        f.id, f.name, f.url, f.lang, f.filter_mode, f.enabled, f.is_custom, f.last_ok_at, f.last_error,
        (SELECT count(*)::int FROM evobio_hot_items i WHERE i.feed_id = f.id) AS item_count
      FROM evobio_hot_feeds f
      ORDER BY f.is_custom ASC, f.lang DESC, f.name ASC`,
    fetchItemRows(),
    sql<{ zh: number; en: number; custom: number }[]>`
      SELECT
        count(*) FILTER (WHERE i.lang = 'zh')::int AS zh,
        count(*) FILTER (WHERE i.lang = 'en')::int AS en,
        count(*) FILTER (WHERE f.is_custom = true)::int AS custom
      FROM evobio_hot_items i
      JOIN evobio_hot_feeds f ON f.id = i.feed_id
      WHERE f.enabled = true`,
    sql<{ n: number }[]>`
      SELECT count(*)::int AS n
      FROM evobio_hot_items i
      JOIN evobio_hot_feeds f ON f.id = i.feed_id
      WHERE f.enabled = true
        ${langFilter ? sql`AND i.lang = ${langFilter}` : sql``}
        ${feedFilter ? sql`AND i.feed_id = ${feedFilter}` : sql``}
        ${keyword ? sql`AND (i.title ILIKE ${keyword} OR coalesce(i.title_zh, '') ILIKE ${keyword} OR coalesce(i.summary, '') ILIKE ${keyword} OR coalesce(i.feedback_note, '') ILIKE ${keyword} OR i.feed_name ILIKE ${keyword})` : sql``}`,
    sql<{ updated_at: Date | null }[]>`SELECT max(fetched_at) AS updated_at FROM evobio_hot_items`,
  ]);

  const counts = countRows[0] ?? { zh: 0, en: 0, custom: 0 };
  const total = totalRows[0]?.n ?? 0;
  return {
    updatedAt: latestRow[0]?.updated_at ? latestRow[0].updated_at.toISOString() : null,
    counts: { total: counts.zh + counts.en, zh: counts.zh, en: counts.en, custom: counts.custom },
    total,
    limit: safeLimit,
    offset: safeOffset,
    hasMore: safeOffset + itemRows.length < total,
    feeds: feedRows.map((f): HotNewsFeedItem => ({
      id: f.id,
      name: f.name,
      url: f.url,
      lang: f.lang === "en" ? "en" : "zh",
      filterMode: f.filter_mode === "all" || f.filter_mode === "light" ? f.filter_mode : "keyword",
      enabled: f.enabled,
      isCustom: f.is_custom,
      lastOkAt: f.last_ok_at ? f.last_ok_at.toISOString() : null,
      lastError: f.last_error,
      itemCount: f.item_count,
    })),
    items: itemRows.map((i) => ({
      id: i.id,
      feedId: i.feed_id,
      feedName: i.feed_name,
      lang: i.lang === "en" ? "en" : "zh",
      title: i.title,
      url: i.url,
      summary: i.summary,
      matchedTags: Array.isArray(i.matched_tags) ? i.matched_tags : [],
      publishedAt: i.published_at.toISOString(),
      imageUrl: i.image_url ?? null,
      titleZh: i.title_zh ?? null,
      contentKind: classifyHotContentKind({
        feedId: i.feed_id,
        feedName: i.feed_name,
        url: i.url,
        title: i.title,
        summary: i.summary,
      }),
      feedbackLabel: (i.feedback_label as FeedbackLabel | null) ?? null,
      feedbackNote: i.feedback_note ?? null,
      hasContent: Boolean(i.has_content),
    })),
  };
}

export async function addCustomHotFeed(input: {
  name: string;
  url: string;
  lang: HotFeedLang;
  filterMode: HotFeedFilterMode;
}): Promise<{
  ok: boolean;
  feedId?: string;
  keptItems?: number;
  parsedCount?: number;
  format?: HotFeedFormat;
  discoveredFeedUrl?: string;
  error?: string;
}> {
  let url = input.url.trim();
  const originalUrl = url;
  const name = input.name.trim().slice(0, 80);
  if (!/^https?:\/\/\S+$/i.test(url)) return { ok: false, error: "RSS 或博客链接必须以 http:// 或 https:// 开头" };
  if (!name) return { ok: false, error: "请填写热点源名称" };

  let discoveredFeedUrl: string | undefined;
  let detectedFormat: HotFeedFormat | undefined;
  try {
    const probeRes = await guardedFetch(url, {
      route: "direct-first",
      privateFeedHost: true,
      timeoutMs: 12_000,
      maxBytes: 2 * 1024 * 1024,
      truncate: true,
      headers: {
        "User-Agent": "EvoBioRadar/1.0 (+RSS/Blog Auto-Discovery)",
        Accept: "application/rss+xml, application/atom+xml, application/feed+json, application/xml, text/xml, text/html;q=0.9",
      },
    });
    if (probeRes.status >= 200 && probeRes.status < 300) {
      const bytes = new Uint8Array(probeRes.body.buffer, probeRes.body.byteOffset, probeRes.body.byteLength);
      const ct = probeRes.headers.get("content-type");
      const bodyText = (ct ?? "").toLowerCase().includes("html") ? decodeHtmlBytes(bytes, ct) : decodeXmlBytes(bytes, ct);
      const direct = parseAnyHotFeed(bodyText, url, ct, 12);

      if (direct.format === "rss" || direct.format === "json_feed" || direct.format === "sitemap") {
        detectedFormat = direct.format;
      } else {
        // First probe up to 8 discovered RSS/Atom/JSON/Sitemap candidates
        const candidates = discoverRssFeedUrlsFromHtml(bodyText, url).slice(0, 8);
        for (const cand of candidates) {
          try {
            const cRes = await guardedFetch(cand, {
              route: "direct-first",
              privateFeedHost: true,
              timeoutMs: 10_000,
              maxBytes: 2 * 1024 * 1024,
              truncate: true,
              headers: {
                "User-Agent": "EvoBioRadar/1.0 (+RSS Auto-Discovery)",
                Accept: "application/rss+xml, application/atom+xml, application/feed+json, application/xml, text/xml;q=0.9",
              },
            });
            if (cRes.status < 200 || cRes.status >= 300) continue;
            const cBytes = new Uint8Array(cRes.body.buffer, cRes.body.byteOffset, cRes.body.byteLength);
            const cCt = cRes.headers.get("content-type");
            const cText = decodeXmlBytes(cBytes, cCt);
            const cParsed = parseAnyHotFeed(cText, cand, cCt, 5);
            if (cParsed.format === "rss" || cParsed.format === "json_feed" || cParsed.format === "sitemap") {
              url = cand;
              discoveredFeedUrl = cand;
              detectedFormat = cParsed.format;
              break;
            }
          } catch {
            // Try next candidate feed URL.
          }
        }

        // Fallback: static HTML blog homepage directly (e.g. https://bioinformls.com/)
        if (!discoveredFeedUrl) {
          if (direct.format === "html" && direct.items.length >= 2) {
            detectedFormat = "html";
          } else {
            // Try common static blog archive subpaths
            const origin = (() => {
              try { return new URL(originalUrl).origin; } catch { return ""; }
            })();
            if (origin) {
              for (const sub of ["/history/", "/posts/", "/blog/", "/archives/", "/articles/"]) {
                const subUrl = `${origin}${sub}`;
                if (subUrl === originalUrl) continue;
                try {
                  const sRes = await guardedFetch(subUrl, {
                    route: "direct-first",
                    privateFeedHost: true,
                    timeoutMs: 10_000,
                    maxBytes: 2 * 1024 * 1024,
                    truncate: true,
                    headers: { "User-Agent": "EvoBioRadar/1.0 (+Blog Archive Discovery)", Accept: "text/html;q=0.9" },
                  });
                  if (sRes.status < 200 || sRes.status >= 300) continue;
                  const sBytes = new Uint8Array(sRes.body.buffer, sRes.body.byteOffset, sRes.body.byteLength);
                  const sCt = sRes.headers.get("content-type");
                  const sHtml = decodeHtmlBytes(sBytes, sCt);
                  const sParsed = parseAnyHotFeed(sHtml, subUrl, sCt, 10);
                  if (sParsed.format === "html" && sParsed.items.length >= 2) {
                    url = subUrl;
                    discoveredFeedUrl = subUrl;
                    detectedFormat = "html";
                    break;
                  }
                } catch {
                  // Try next archive subpath.
                }
              }
            }
          }
        }
      }
    }
  } catch {
    // Proceed and let syncHotNewsFeeds record the error clearly.
  }

  const id = `custom-${slugifyId(name)}-${Date.now().toString(36)}`;
  try {
    await sql`
      INSERT INTO evobio_hot_feeds (id, name, url, lang, filter_mode, enabled, is_custom, updated_at)
      VALUES (${id}, ${name}, ${url}, ${input.lang}, ${input.filterMode}, true, true, now())
      ON CONFLICT (url) DO UPDATE SET name = EXCLUDED.name, lang = EXCLUDED.lang, filter_mode = EXCLUDED.filter_mode, enabled = true, updated_at = now()`;
    const [row] = await sql<{ id: string }[]>`SELECT id FROM evobio_hot_feeds WHERE url = ${url} LIMIT 1`;
    const feedId = row?.id ?? id;
    const syncRes = await syncHotNewsFeeds({ feedId });
    return {
      ok: true,
      feedId,
      keptItems: syncRes.keptItems,
      parsedCount: syncRes.parsedItems,
      format: syncRes.formats[feedId] ?? detectedFormat,
      ...(discoveredFeedUrl ? { discoveredFeedUrl } : {}),
      error: syncRes.errors[0]?.error,
    };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message.slice(0, 180) : String(err) };
  }
}

export async function toggleHotFeed(id: string, enabled: boolean): Promise<boolean> {
  return updateHotFeedConfig(id, { enabled });
}

export async function updateHotFeedConfig(
  id: string,
  patch: { enabled?: boolean; filterMode?: HotFeedFilterMode; lang?: HotFeedLang },
): Promise<boolean> {
  const [cur] = await sql<{ id: string; url: string; enabled: boolean }[]>`
    SELECT id, url, enabled FROM evobio_hot_feeds WHERE id = ${id} LIMIT 1`;
  if (!cur) return false;
  await sql`
    UPDATE evobio_hot_feeds SET
      enabled = COALESCE(${patch.enabled ?? null}, enabled),
      filter_mode = COALESCE(${patch.filterMode ?? null}, filter_mode),
      lang = COALESCE(${patch.lang ?? null}, lang),
      updated_at = now()
    WHERE id = ${id}`;
  const isNowEnabled = patch.enabled ?? cur.enabled;
  if (isNowEnabled && !cur.url.startsWith("email://")) {
    const modeChanged = patch.filterMode !== undefined || patch.lang !== undefined;
    if (modeChanged) {
      await syncHotNewsFeeds({ feedId: id }).catch(() => {});
    } else if (patch.enabled === true) {
      const [countRow] = await sql<{ cnt: number }[]>`
        SELECT count(*)::int AS cnt FROM evobio_hot_items WHERE feed_id = ${id}`;
      if ((countRow?.cnt ?? 0) === 0) {
        void syncHotNewsFeeds({ feedId: id }).catch(() => {});
      }
    }
  }
  return true;
}

export async function deleteCustomHotFeed(id: string): Promise<boolean> {
  const deleted = await sql`DELETE FROM evobio_hot_feeds WHERE id = ${id} AND is_custom = true RETURNING id`;
  if (deleted.length > 0) {
    await sql`DELETE FROM evobio_hot_items WHERE feed_id = ${id}`;
    return true;
  }
  return false;
}

export async function ingestExternalHotItems(input: {
  feedId: string;
  feedName: string;
  lang: HotFeedLang;
  filterMode: HotFeedFilterMode;
  items: ReadonlyArray<{ title: string; url: string; summary?: string | null; publishedAt?: string | null }>;
}): Promise<{ ok: true; kept: number; skipped: number; skippedDisabled?: boolean }> {
  const safeFeedId = slugifyId(input.feedId);
  const safeFeedName = input.feedName.trim().slice(0, 80) || safeFeedId;
  const virtualUrl = `email://${safeFeedId}`;

  await sql`
    INSERT INTO evobio_hot_feeds (id, name, url, lang, filter_mode, enabled, is_custom, updated_at)
    VALUES (${safeFeedId}, ${safeFeedName}, ${virtualUrl}, ${input.lang}, ${input.filterMode}, true, true, now())
    ON CONFLICT (id) DO NOTHING`;

  const [feedRow] = await sql<{ enabled: boolean; lang: HotFeedLang; filter_mode: HotFeedFilterMode; name: string }[]>`
    SELECT enabled, lang, filter_mode, name FROM evobio_hot_feeds WHERE id = ${safeFeedId} LIMIT 1`;
  if (!feedRow || !feedRow.enabled) {
    return { ok: true, kept: 0, skipped: input.items.length, skippedDisabled: true };
  }

  let kept = 0;
  let skipped = 0;
  for (const raw of input.items) {
    const title = raw.title.trim().slice(0, 200);
    const url = raw.url.trim().slice(0, 600);
    if (!title || !/^https?:\/\//i.test(url)) {
      skipped++;
      continue;
    }
    const summary = raw.summary ? raw.summary.trim().slice(0, 260) : null;
    const verdict = filterHotItem({
      title,
      summary,
      lang: feedRow.lang === "en" ? "en" : "zh",
      filterMode: feedRow.filter_mode === "all" || feedRow.filter_mode === "light" ? feedRow.filter_mode : "keyword",
    });
    if (!verdict.keep) {
      skipped++;
      continue;
    }
    const id = makeHotItemId(url);
    const pubMs = raw.publishedAt ? Date.parse(raw.publishedAt) : NaN;
    const pubIso = Number.isFinite(pubMs) ? new Date(pubMs).toISOString() : new Date().toISOString();
    await sql`
      INSERT INTO evobio_hot_items (id, feed_id, feed_name, lang, title, url, summary, matched_tags, published_at, fetched_at)
      VALUES (${id}, ${safeFeedId}, ${feedRow.name}, ${feedRow.lang}, ${title}, ${url}, ${summary}, ${verdict.matchedTags}, ${pubIso}::timestamptz, now())
      ON CONFLICT (url) DO UPDATE SET
        feed_name = EXCLUDED.feed_name,
        title = EXCLUDED.title,
        summary = COALESCE(EXCLUDED.summary, evobio_hot_items.summary),
        matched_tags = EXCLUDED.matched_tags,
        fetched_at = now()`;
    kept++;
  }

  await sql`UPDATE evobio_hot_feeds SET last_ok_at = now(), last_error = NULL, updated_at = now() WHERE id = ${safeFeedId}`;
  if (kept > 0 && (safeFeedId.includes("scholar") || safeFeedName.toLowerCase().includes("scholar"))) {
    void translatePendingScholarHotTitles(25).catch(() => {});
  }
  return { ok: true, kept, skipped };
}

export async function saveHotItemFeedback(
  id: string,
  input: { label: FeedbackLabel | null; note?: string | null },
): Promise<{ ok: boolean; feedbackLabel: FeedbackLabel | null; feedbackNote: string | null }> {
  const cleanNote = input.note === undefined
    ? undefined
    : (input.note && input.note.trim() ? input.note.trim().slice(0, 600) : null);

  const [updated] = await sql<{
    id: string;
    feed_id: string;
    feed_name: string;
    title: string;
    title_zh: string | null;
    summary: string | null;
    url: string;
    matched_tags: string[] | null;
    published_at: Date;
    feedback_label: string | null;
    feedback_note: string | null;
  }[]>`
    UPDATE evobio_hot_items SET
      feedback_label = ${input.label},
      feedback_note = CASE WHEN ${cleanNote !== undefined} THEN ${cleanNote ?? null} ELSE feedback_note END
    WHERE id = ${id}
    RETURNING id, feed_id, feed_name, title, title_zh, summary, url, matched_tags, published_at, feedback_label, feedback_note`;

  if (!updated) return { ok: false, feedbackLabel: null, feedbackNote: null };

  const bmId = `hot-item:${updated.id.replace(/[^A-Za-z0-9._:-]+/g, "").slice(0, 88)}`;
  if (input.label === "must_read") {
    const isScholar = updated.feed_id.includes("scholar") || updated.feed_name.toLowerCase().includes("scholar");
    await upsertBookmark({
      id: bmId,
      title: updated.title_zh || updated.title,
      summary: [updated.title_zh ? updated.title : null, updated.summary, `原文：${updated.url}`].filter(Boolean).join("\n").slice(0, 1000),
      sourceName: updated.feed_name,
      savedAt: new Date().toISOString(),
      publishedAt: updated.published_at.toISOString(),
      score: null,
      aiSelected: false,
      tags: ["必读", isScholar ? "Google Scholar" : "热点", ...(updated.matched_tags ?? []).slice(0, 2)],
      note: updated.feedback_note,
      readingStatus: updated.feedback_note ? "annotated" : "to_read",
    });
    if (cleanNote !== undefined) {
      await syncExistingBookmarkNote(bmId, updated.feedback_note).catch(() => {});
    }
    void import("./bookmarks-enrich.ts")
      .then((m) => m.enrichPendingBookmarks({ maxTranslate: 5, maxInsights: 2, promoteHotItems: true }))
      .catch(() => {});
  } else if (cleanNote !== undefined) {
    await syncExistingBookmarkNote(bmId, updated.feedback_note).catch(() => {});
  }

  return {
    ok: true,
    feedbackLabel: (updated.feedback_label as FeedbackLabel | null) ?? null,
    feedbackNote: updated.feedback_note ?? null,
  };
}

/** Update only a hot item's annotation without changing its feedback label. */
export async function updateHotItemNoteOnly(
  id: string,
  rawNote: string | null,
): Promise<{ ok: boolean; feedbackNote: string | null }> {
  const cleanNote = rawNote && rawNote.trim() ? rawNote.trim().slice(0, 600) : null;
  const [updated] = await sql<{ id: string; feedback_note: string | null }[]>`
    UPDATE evobio_hot_items
    SET feedback_note = ${cleanNote}
    WHERE id = ${id}
    RETURNING id, feedback_note`;
  if (!updated) return { ok: false, feedbackNote: null };
  const bmId = `hot-item:${updated.id.replace(/[^A-Za-z0-9._:-]+/g, "").slice(0, 88)}`;
  await syncExistingBookmarkNote(bmId, updated.feedback_note).catch(() => {});
  return { ok: true, feedbackNote: updated.feedback_note ?? null };
}

const HOT_READER_UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const BOT_WALL_RE = /Just a moment\.\.\.|Attention Required!\s*\|\s*Cloudflare|Checking your browser before accessing|Verify you are human|Access Denied|Enable JavaScript and cookies to continue/i;

function formatScholarlyMetaMarkdown(meta: {
  title?: string | null;
  journal?: string | null;
  authors?: string | null;
  publishedDate?: string | null;
  doi: string;
  targetUrl: string;
  abstractText?: string | null;
  provider?: string;
}): string | null {
  const bullets: string[] = [];
  if (meta.journal) bullets.push(`- **期刊/来源**：${meta.journal}`);
  if (meta.authors) bullets.push(`- **作者**：${meta.authors}`);
  if (meta.publishedDate) bullets.push(`- **发表日期**：${meta.publishedDate}`);
  bullets.push(`- **DOI**：[${meta.doi}](https://doi.org/${meta.doi})`);
  if (meta.provider) bullets.push(`- **数据来源**：${meta.provider}（零 Token 自动提取）`);
  const parts: string[] = [bullets.join("\n")];
  if (meta.abstractText && meta.abstractText.trim()) {
    parts.push(`### 摘要\n\n${meta.abstractText.trim()}`);
  } else if (bullets.length <= 2) {
    return null;
  }
  parts.push(`---\n\n[打开原文页面 ↗](${meta.targetUrl})`);
  const out = parts.join("\n\n").trim();
  return out.length >= 80 ? out : null;
}

async function fetchScholarlyAbstractMarkdown(
  doi: string,
  targetUrl: string,
  fallbackTitle: string,
): Promise<string | null> {
  const mailto = process.env.SCHOLARLY_MAILTO?.trim();
  const headers: Record<string, string> = {
    accept: "application/json",
    "user-agent": mailto ? `EvoBioRadar/1.0 (mailto:${mailto})` : "EvoBioRadar/1.0 (+local-research-radar)",
  };
  const merged: {
    title: string | null;
    journal: string | null;
    authors: string | null;
    publishedDate: string | null;
    abstractText: string | null;
    provider: string;
  } = {
    title: fallbackTitle || null,
    journal: null,
    authors: null,
    publishedDate: null,
    abstractText: null,
    provider: "",
  };

  const applyMissing = (next: Partial<typeof merged>, label: string) => {
    let used = false;
    if (!merged.journal && next.journal) { merged.journal = next.journal; used = true; }
    if (!merged.authors && next.authors) { merged.authors = next.authors; used = true; }
    if (!merged.publishedDate && next.publishedDate) { merged.publishedDate = next.publishedDate; used = true; }
    if (!merged.abstractText && next.abstractText) { merged.abstractText = next.abstractText; used = true; }
    if (used) merged.provider = merged.provider ? `${merged.provider} / ${label}` : label;
  };

  // 1. bioRxiv / medRxiv
  if (/^10\.(?:1101|64898)\//i.test(doi)) {
    for (const srv of ["biorxiv", "medrxiv"] as const) {
      try {
        const res = await guardedFetch(
          `https://api.biorxiv.org/details/${srv}/${encodeURIComponent(doi)}`,
          { headers, route: "direct-first", timeoutMs: 9_000, maxBytes: 1024 * 1024, truncate: true },
        );
        if (res.status < 200 || res.status >= 300) continue;
        const json = JSON.parse(res.text()) as { collection?: Array<Record<string, unknown>> };
        const list = Array.isArray(json.collection) ? json.collection : [];
        if (list.length === 0) continue;
        const latest = list[list.length - 1]!;
        applyMissing({
          journal: srv === "medrxiv" ? "medRxiv" : "bioRxiv",
          authors: typeof latest.authors === "string" ? latest.authors.replace(/;\s*/g, ", ").trim() : null,
          publishedDate: typeof latest.date === "string" && /^\d{4}-\d{2}-\d{2}/.test(latest.date) ? latest.date.slice(0, 10) : null,
          abstractText: typeof latest.abstract === "string" ? stripJatsXml(latest.abstract) : null,
        }, srv === "medrxiv" ? "medRxiv" : "bioRxiv");
        if (merged.abstractText) break;
      } catch {
        // Fallback to next provider.
      }
    }
  }

  // 2. Europe PMC
  if (!merged.abstractText) {
    try {
      const q = encodeURIComponent(`DOI:"${doi}"`);
      const res = await guardedFetch(
        `https://www.ebi.ac.uk/europepmc/webservices/rest/search?query=${q}&resultType=core&pageSize=1&format=json`,
        { headers, route: "direct-first", timeoutMs: 9_000, maxBytes: 1024 * 1024, truncate: true },
      );
      if (res.status >= 200 && res.status < 300) {
        const json = JSON.parse(res.text()) as { resultList?: { result?: Array<Record<string, unknown>> } };
        const hit = json.resultList?.result?.[0];
        if (hit) {
          applyMissing({
            journal: typeof hit.journalTitle === "string" ? hit.journalTitle.trim() : null,
            authors: typeof hit.authorString === "string" ? hit.authorString.trim() : null,
            publishedDate: typeof hit.firstPublicationDate === "string" && /^\d{4}-\d{2}-\d{2}/.test(hit.firstPublicationDate)
              ? hit.firstPublicationDate.slice(0, 10)
              : null,
            abstractText: typeof hit.abstractText === "string" ? stripJatsXml(hit.abstractText) : null,
          }, "Europe PMC");
        }
      }
    } catch {
      // Fallback to next provider.
    }
  }

  // 3. Crossref
  if (!merged.abstractText) {
    try {
      const res = await guardedFetch(
        `https://api.crossref.org/works/${encodeURIComponent(doi)}`,
        { headers, route: "direct-first", timeoutMs: 9_000, maxBytes: 1024 * 1024, truncate: true },
      );
      if (res.status >= 200 && res.status < 300) {
        const json = JSON.parse(res.text()) as { message?: Record<string, unknown> };
        const m = json.message;
        if (m) {
          const cont = Array.isArray(m["container-title"]) ? (m["container-title"] as unknown[]) : [];
          const auths = Array.isArray(m.author) ? (m.author as Array<Record<string, unknown>>) : [];
          applyMissing({
            journal: typeof cont[0] === "string" ? cont[0].trim() : null,
            authors: auths
              .slice(0, 10)
              .map((a) => [a.given, a.family].filter((s) => typeof s === "string" && s.trim()).join(" "))
              .filter(Boolean)
              .join(", ") || null,
            publishedDate: parseCrossrefDate(m),
            abstractText: typeof m.abstract === "string" ? stripJatsXml(m.abstract) : null,
          }, "Crossref");
        }
      }
    } catch {
      // Fallback to next provider.
    }
  }

  // 4. OpenAlex
  if (!merged.abstractText) {
    try {
      const qs = new URLSearchParams();
      if (process.env.OPENALEX_API_KEY?.trim()) qs.set("api_key", process.env.OPENALEX_API_KEY.trim());
      if (mailto) qs.set("mailto", mailto);
      const qStr = qs.toString();
      const res = await guardedFetch(
        `https://api.openalex.org/works/https://doi.org/${encodeURIComponent(doi)}${qStr ? `?${qStr}` : ""}`,
        { headers, route: "direct-first", timeoutMs: 9_000, maxBytes: 1024 * 1024, truncate: true },
      );
      if (res.status >= 200 && res.status < 300) {
        const w = JSON.parse(res.text()) as Record<string, unknown>;
        const primaryLoc = w.primary_location as { source?: { display_name?: string } } | undefined;
        const auths = Array.isArray(w.authorships)
          ? (w.authorships as Array<{ author?: { display_name?: string } }>)
            .slice(0, 10)
            .map((a) => a.author?.display_name)
            .filter((s): s is string => typeof s === "string" && Boolean(s.trim()))
            .join(", ")
          : "";
        applyMissing({
          journal: primaryLoc?.source?.display_name?.trim() || null,
          authors: auths || null,
          publishedDate: typeof w.publication_date === "string" && /^\d{4}-\d{2}-\d{2}/.test(w.publication_date)
            ? w.publication_date.slice(0, 10)
            : null,
          abstractText: reconstructOpenAlexAbstract(w.abstract_inverted_index, 4000),
        }, "OpenAlex");
      }
    } catch {
      // Ignore error and format whatever metadata was gathered.
    }
  }

  return formatScholarlyMetaMarkdown({
    ...merged,
    doi,
    targetUrl,
  });
}

export async function getHotItemContent(
  id: string,
  opts?: { refresh?: boolean },
): Promise<HotItemContentResponse> {
  let hasContentCol = true;
  let row: {
    id: string;
    feed_name: string;
    lang: HotFeedLang;
    title: string;
    title_zh: string | null;
    url: string;
    summary: string | null;
    content_md: string | null;
    published_at: Date;
  } | undefined;
  try {
    [row] = await sql<typeof row extends undefined ? never : NonNullable<typeof row>[]>`
      SELECT id, feed_name, lang, title, title_zh, url, summary, content_md, published_at
      FROM evobio_hot_items
      WHERE id = ${id}
      LIMIT 1`;
  } catch (err) {
    if (!isMissingColumnError(err)) throw err;
    hasContentCol = false;
    [row] = await sql<typeof row extends undefined ? never : NonNullable<typeof row>[]>`
      SELECT id, feed_name, lang, title, title_zh, url, summary, NULL::text AS content_md, published_at
      FROM evobio_hot_items
      WHERE id = ${id}
      LIMIT 1`;
  }
  if (!row) return { ok: false, error: "not_found" };

  const saveHotContentCache = async (contentMd: string) => {
    if (!hasContentCol) return;
    try {
      await sql`UPDATE evobio_hot_items SET content_md = ${contentMd} WHERE id = ${row.id}`;
    } catch (err) {
      if (!isMissingColumnError(err)) throw err;
    }
  };

  const base = {
    id: row.id,
    title: row.title,
    titleZh: row.title_zh,
    url: row.url,
    feedName: row.feed_name,
    lang: (row.lang === "en" ? "en" : "zh") as "zh" | "en",
    publishedAt: row.published_at.toISOString(),
    summary: row.summary,
  };

  if (!opts?.refresh && row.content_md && row.content_md.trim().length >= 40) {
    return {
      ok: true,
      ...base,
      contentMd: row.content_md,
      cached: true,
      isPdf: false,
      sourceType: "cached",
      fallbackNote: null,
    };
  }

  const targetUrl = unwrapHotArticleUrl(row.url);
  let looksLikePdf = /\.pdf(?:$|[?#])/i.test(targetUrl)
    || /\/open\/file\/pdf\//i.test(targetUrl)
    || /\/doi\/pdf\//i.test(targetUrl);
  let htmlMetaDoi: string | null = null;
  let htmlMetaAbstract: string | null = null;
  let htmlMetaJournal: string | null = null;
  let htmlMetaAuthors: string | null = null;
  let htmlMetaDate: string | null = null;

  if (!looksLikePdf) {
    const primaryRoute = targetUrl.includes(".cn") ? "direct-first" : "egress";
    let res: Awaited<ReturnType<typeof guardedFetch>> | null = null;
    const reqOpts = {
      privateFeedHost: true,
      timeoutMs: 12_000,
      maxBytes: 3 * 1024 * 1024,
      truncate: true,
      headers: {
        "User-Agent": HOT_READER_UA,
        Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        "Accept-Language": "zh-CN,zh;q=0.9,en;q=0.8",
      },
    };
    try {
      res = await guardedFetch(targetUrl, { ...reqOpts, route: primaryRoute });
    } catch {
      res = null;
    }
    if (primaryRoute === "egress" && (!res || res.status >= 500)) {
      try {
        res = await guardedFetch(targetUrl, { ...reqOpts, route: "direct-first" });
      } catch {
        // Keep previous res (or null).
      }
    }

    if (res && res.status >= 200 && res.status < 300) {
      const contentType = res.headers.get("content-type") ?? "";
      if (/application\/pdf/i.test(contentType)) {
        looksLikePdf = true;
      } else {
        const bytes = new Uint8Array(res.body.buffer, res.body.byteOffset, res.body.byteLength);
        const html = decodeHtmlBytes(bytes, contentType);
        if (!BOT_WALL_RE.test(html.slice(0, 4_000))) {
          const parsed = extractWechatArticleDom(html, targetUrl);
          if (parsed.contentMd && parsed.contentMd.trim().length >= 120) {
            await saveHotContentCache(parsed.contentMd);
            return {
              ok: true,
              ...base,
              url: targetUrl,
              contentMd: parsed.contentMd,
              cached: false,
              isPdf: false,
              sourceType: "article",
              fallbackNote: null,
            };
          }
          const cmeta = extractHtmlCitationMeta(html);
          const metaDoiMatch = /<meta[^>]+(?:name|property)\s*=\s*["'](?:citation_doi|dc\.identifier|prism\.doi)["'][^>]+content\s*=\s*["']([^"']+)["']/i.exec(html)
            ?? /<meta[^>]+content\s*=\s*["']([^"']+)["'][^>]+(?:name|property)\s*=\s*["'](?:citation_doi|dc\.identifier|prism\.doi)["']/i.exec(html);
          htmlMetaDoi = extractCleanDoi(metaDoiMatch?.[1] ?? "");
          htmlMetaAbstract = cmeta.abstractText ?? null;
          htmlMetaJournal = cmeta.journal ?? null;
          htmlMetaAuthors = cmeta.authors ?? null;
          htmlMetaDate = cmeta.publishedDate ?? null;
        }
      }
    }
  }

  // Scholarly DOI fallback (PDFs, paywalled journal pages, or short HTML extractions)
  const doi = extractCleanDoi(targetUrl) ?? htmlMetaDoi;
  if (doi) {
    let scholarlyMd = await fetchScholarlyAbstractMarkdown(doi, targetUrl, row.title);
    if (!scholarlyMd && htmlMetaAbstract) {
      scholarlyMd = formatScholarlyMetaMarkdown({
        title: row.title,
        journal: htmlMetaJournal,
        authors: htmlMetaAuthors,
        publishedDate: htmlMetaDate,
        doi,
        targetUrl,
        abstractText: htmlMetaAbstract,
        provider: "页面引用元数据",
      });
    }
    if (scholarlyMd && scholarlyMd.length >= 80) {
      await saveHotContentCache(scholarlyMd);
      return {
        ok: true,
        ...base,
        url: targetUrl,
        contentMd: scholarlyMd,
        cached: false,
        isPdf: looksLikePdf,
        sourceType: "scholarly_meta",
        fallbackNote: looksLikePdf
          ? "该原文为 PDF 文件，已自动提取学术元数据与摘要供站内阅读；如需查看图表请点右上角打开原文。"
          : "原站存在访问限制或付费墙，已自动从开放学术接口提取规范摘要与元信息（0 Token）。",
      };
    }
  }

  // Final graceful summary fallback (do not overwrite content_md so future retries stay clean)
  const fallbackParts: string[] = [];
  if (htmlMetaAbstract && htmlMetaAbstract.trim()) {
    fallbackParts.push(htmlMetaAbstract.trim());
  } else if (row.summary && row.summary.trim()) {
    fallbackParts.push(row.summary.trim());
  } else {
    fallbackParts.push("该条目暂无可用的摘要快照。");
  }
  fallbackParts.push(`[前往原文查看 ↗](${targetUrl})`);
  return {
    ok: true,
    ...base,
    url: targetUrl,
    contentMd: fallbackParts.join("\n\n"),
    cached: false,
    isPdf: looksLikePdf,
    sourceType: "summary_fallback",
    fallbackNote: looksLikePdf
      ? "该链接为 PDF 直链，暂未检索到开放摘要，请点击右上角「原文 ↗」查看完整 PDF。"
      : "暂无法直接抓取该页面正文（可能存在反爬验证或付费墙），当前展示订阅摘要，可点右上角「原文 ↗」查看。",
  };
}
