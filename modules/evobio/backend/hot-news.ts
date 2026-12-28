// Lightweight, zero-LLM-token life-science hot news collector and query layer (Scheme A + B).
// Google Scholar alert titles are optionally batch-translated via the cheapest prefilter model when MODEL_CALLS_ENABLED=true.
import { createHash } from "node:crypto";
import { z } from "zod";
import { sql } from "@aihot/backend/db";
import { modelRoute } from "@aihot/backend/editorial/models";
import { guardedFetch } from "@aihot/backend/lib/http-fetch";
import { chatJson } from "@aihot/backend/providers/llm";
import { completeReceipt } from "@aihot/backend/providers/receipts";
import { upsertBookmark } from "./bookmarks.ts";
import { classifyHotContentKind } from "./content-kind.ts";
import type { FeedbackLabel, HotNewsFeedItem, HotNewsResponse } from "../shared/types.ts";
import {
  decodeXmlBytes,
  DEFAULT_HOT_FEEDS,
  discoverRssFeedUrlsFromHtml,
  filterHotItem,
  makeHotItemId,
  parseEnvHotFeeds,
  parseRssOrAtomXml,
  type HotFeedFilterMode,
  type HotFeedLang,
} from "./hot-news-math.ts";

function slugifyId(input: string): string {
  const s = input.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40);
  return s || "custom";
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
  const errors: Array<{ feedId: string; error: string }> = [];

  for (const feed of feeds) {
    fetchedFeeds++;
    try {
      const route = feed.url.includes(".cn") ? "direct-first" : "egress";
      const res = await guardedFetch(feed.url, {
        route,
        privateFeedHost: true,
        timeoutMs: 15_000,
        maxBytes: 2 * 1024 * 1024,
        headers: {
          "User-Agent": "EvoBioRadar/1.0 (+RSS Hot Reader)",
          Accept: "application/rss+xml, application/atom+xml, application/xml, text/xml;q=0.9, */*;q=0.5",
        },
      });
      if (res.status < 200 || res.status >= 300) {
        const msg = `HTTP ${res.status}`;
        errors.push({ feedId: feed.id, error: msg });
        await sql`UPDATE evobio_hot_feeds SET last_error = ${msg}, updated_at = now() WHERE id = ${feed.id}`;
        continue;
      }
      const bytes = new Uint8Array(res.body.buffer, res.body.byteOffset, res.body.byteLength);
      const xml = decodeXmlBytes(bytes, res.headers.get("content-type"));
      const parsed = parseRssOrAtomXml(xml, 35);
      for (const item of parsed) {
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
      }
      await sql`UPDATE evobio_hot_feeds SET last_ok_at = now(), last_error = NULL, updated_at = now() WHERE id = ${feed.id}`;
    } catch (err) {
      const msg = err instanceof Error ? err.message.slice(0, 180) : String(err).slice(0, 180);
      errors.push({ feedId: feed.id, error: msg });
      await sql`UPDATE evobio_hot_feeds SET last_error = ${msg}, updated_at = now() WHERE id = ${feed.id}`;
    }
  }

  if (!opts?.feedId) {
    void translatePendingScholarHotTitles(25).catch(() => {});
  }
  return { fetchedFeeds, keptItems, errors };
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
    sql<{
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
      published_at: Date;
    }[]>`
      SELECT i.id, i.feed_id, i.feed_name, i.lang, i.title, i.url, i.summary, i.matched_tags, i.image_url, i.title_zh, i.feedback_label, i.feedback_note, i.published_at
      FROM evobio_hot_items i
      JOIN evobio_hot_feeds f ON f.id = i.feed_id
      WHERE f.enabled = true
        ${langFilter ? sql`AND i.lang = ${langFilter}` : sql``}
        ${feedFilter ? sql`AND i.feed_id = ${feedFilter}` : sql``}
        ${keyword ? sql`AND (i.title ILIKE ${keyword} OR coalesce(i.title_zh, '') ILIKE ${keyword} OR coalesce(i.summary, '') ILIKE ${keyword} OR coalesce(i.feedback_note, '') ILIKE ${keyword} OR i.feed_name ILIKE ${keyword})` : sql``}
      ORDER BY i.published_at DESC, i.fetched_at DESC
      LIMIT ${safeLimit}
      OFFSET ${safeOffset}`,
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
    })),
  };
}

export async function addCustomHotFeed(input: {
  name: string;
  url: string;
  lang: HotFeedLang;
  filterMode: HotFeedFilterMode;
}): Promise<{ ok: boolean; feedId?: string; keptItems?: number; discoveredFeedUrl?: string; error?: string }> {
  let url = input.url.trim();
  const name = input.name.trim().slice(0, 80);
  if (!/^https?:\/\/\S+$/i.test(url)) return { ok: false, error: "RSS 或博客链接必须以 http:// 或 https:// 开头" };
  if (!name) return { ok: false, error: "请填写热点源名称" };

  let discoveredFeedUrl: string | undefined;
  try {
    const probeRes = await guardedFetch(url, {
      route: url.includes(".cn") ? "direct-first" : "egress",
      privateFeedHost: true,
      timeoutMs: 12_000,
      maxBytes: 2 * 1024 * 1024,
      truncate: true,
      headers: {
        "User-Agent": "EvoBioRadar/1.0 (+RSS Auto-Discovery)",
        Accept: "application/rss+xml, application/atom+xml, application/xml, text/xml, text/html;q=0.8",
      },
    });
    if (probeRes.status >= 200 && probeRes.status < 300) {
      const bytes = new Uint8Array(probeRes.body.buffer, probeRes.body.byteOffset, probeRes.body.byteLength);
      const bodyText = decodeXmlBytes(bytes, probeRes.headers.get("content-type"));
      const directItems = parseRssOrAtomXml(bodyText, 3);
      if (directItems.length === 0 && /<html\b|<link\b/i.test(bodyText)) {
        const candidates = discoverRssFeedUrlsFromHtml(bodyText, url).slice(0, 4);
        for (const cand of candidates) {
          try {
            const cRes = await guardedFetch(cand, {
              route: cand.includes(".cn") ? "direct-first" : "egress",
              privateFeedHost: true,
              timeoutMs: 10_000,
              maxBytes: 2 * 1024 * 1024,
              truncate: true,
              headers: {
                "User-Agent": "EvoBioRadar/1.0 (+RSS Auto-Discovery)",
                Accept: "application/rss+xml, application/atom+xml, application/xml, text/xml;q=0.9",
              },
            });
            if (cRes.status < 200 || cRes.status >= 300) continue;
            const cBytes = new Uint8Array(cRes.body.buffer, cRes.body.byteOffset, cRes.body.byteLength);
            const cXml = decodeXmlBytes(cBytes, cRes.headers.get("content-type"));
            if (parseRssOrAtomXml(cXml, 3).length > 0) {
              url = cand;
              discoveredFeedUrl = cand;
              break;
            }
          } catch {
            // Try next candidate feed URL.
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
      ...(discoveredFeedUrl ? { discoveredFeedUrl } : {}),
      error: syncRes.errors[0]?.error,
    };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message.slice(0, 180) : String(err) };
  }
}

export async function toggleHotFeed(id: string, enabled: boolean): Promise<boolean> {
  const res = await sql<{ id: string; url: string }[]>`
    UPDATE evobio_hot_feeds SET enabled = ${enabled}, updated_at = now() WHERE id = ${id} RETURNING id, url`;
  if (res.length === 0) return false;
  if (enabled && !res[0]!.url.startsWith("email://")) {
    const [countRow] = await sql<{ cnt: number }[]>`
      SELECT count(*)::int AS cnt FROM evobio_hot_items WHERE feed_id = ${id}`;
    if ((countRow?.cnt ?? 0) === 0) {
      void syncHotNewsFeeds({ feedId: id }).catch(() => {});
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

  if (input.label === "must_read") {
    const bmId = `hot-item:${updated.id.replace(/[^A-Za-z0-9._:-]+/g, "").slice(0, 88)}`;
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
    void import("./bookmarks-enrich.ts")
      .then((m) => m.enrichPendingBookmarks({ maxTranslate: 5, maxInsights: 2, promoteHotItems: true }))
      .catch(() => {});
  }

  return {
    ok: true,
    feedbackLabel: (updated.feedback_label as FeedbackLabel | null) ?? null,
    feedbackNote: updated.feedback_note ?? null,
  };
}
