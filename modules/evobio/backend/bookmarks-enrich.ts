// Auto-promote hot-item bookmarks, batch-translate English titles to Chinese (bilingual),
// and auto-generate 10-field research_insights for DOI/Zotero/hot-imported bookmarked papers.
import { createHash } from "node:crypto";
import { z } from "zod";
import { modelCallsEnabled, REPO_ROOT } from "@aihot/backend/config";
import { upsertMaterial } from "@aihot/backend/content/materials";
import { sql } from "@aihot/backend/db";
import { modelRoute } from "@aihot/backend/editorial/models";
import { isPreprintMaterial } from "@aihot/backend/lib/scholarly";
import { chatJson } from "@aihot/backend/providers/llm";
import { releaseReceipt } from "@aihot/backend/operations/recover";
import { awaitingRelease, completeReceipt } from "@aihot/backend/providers/receipts";
import { publishArticle } from "@aihot/backend/publication/publish";
import { scanBookmarksForUntrackedJournals } from "./auto-journal.ts";
import { deleteBookmark, upsertBookmark } from "./bookmarks.ts";
import { normalizeBookmarkStatus } from "./bookmarks-math.ts";
import { applyWeightOverrides, labelToGoldDecision } from "./calibration-math.ts";
import { loadActiveCalibrationOverrides } from "./calibration.ts";
import { classifyBookmarkContentKind, classifyHotContentKind, extractOriginalUrlFromSummary, isAcademicPaperKind } from "./content-kind.ts";
import { importPaperByDoi } from "./doi-import.ts";
import { extractCleanDoi } from "./doi-import-math.ts";
import { loadPersonalProfile, scorePersonalRelevance, titleFingerprint } from "./extractors.ts";
import { generateInsightForArticle } from "./insights.ts";

export const HOT_IMPORT_SOURCE_ID = "evobio-hot-import";

const BookmarkTitleBatchSchema = z.object({
  items: z.array(z.object({
    idx: z.number().int().min(0),
    titleZh: z.string().max(240),
  })),
});

async function ensureHotImportSource(): Promise<void> {
  await sql`
    INSERT INTO sources (
      id, name, kind, config, tags, tier, participation_mode,
      interval_minutes, site_fulltext, syndicate_fulltext, enabled, next_fetch_at, updated_at
    )
    VALUES (
      ${HOT_IMPORT_SOURCE_ID}, '热点收藏入库', 'external', '{}'::jsonb,
      ${["热点", "收藏"]}, 'T1', 'editorial', 1440, false, false, false, now(), now()
    )
    ON CONFLICT (id) DO UPDATE SET
      participation_mode = 'editorial',
      tier = 'T1',
      updated_at = now()`;
}

async function promoteHotBookmarks(maxPromote = 12): Promise<{ promoted: number; promotedIds: string[] }> {
  const targetCap = Math.max(1, Math.min(maxPromote, 20));
  const hotRows = await sql<{
    article_id: string;
    title: string;
    summary: string | null;
    source_name: string;
    published_at: string | null;
    saved_at: Date;
    tags: string[] | null;
    note: string | null;
    reading_status: string | null;
  }[]>`
    SELECT article_id, title, summary, source_name, published_at, saved_at, tags, note, reading_status
    FROM evobio_bookmarks
    WHERE article_id LIKE 'hot-item:%'
      AND archived_at IS NULL
    ORDER BY saved_at DESC
    LIMIT 150`;

  let promoted = 0;
  const promotedIds: string[] = [];

  for (const bm of hotRows) {
    if (promoted >= targetCap) break;
    const rawHotId = bm.article_id.slice("hot-item:".length);
    const [hot] = await sql<{
      id: string;
      feed_id: string;
      feed_name: string;
      title: string;
      title_zh: string | null;
      url: string;
      summary: string | null;
      matched_tags: string[] | null;
      published_at: Date;
      feedback_note: string | null;
    }[]>`
      SELECT id, feed_id, feed_name, title, title_zh, url, summary, matched_tags, published_at, feedback_note
      FROM evobio_hot_items
      WHERE id = ${rawHotId}
      LIMIT 1`;

    const targetUrl = hot?.url || extractOriginalUrlFromSummary(bm.summary) || null;
    const rawTitle = hot?.title || bm.title;
    const titleZh = hot?.title_zh && hot.title_zh.trim() ? hot.title_zh.trim() : null;
    const rawSummary = hot?.summary || (bm.summary ? bm.summary.replace(/\n?原文：https?:\/\/\S+/g, "").trim() : null);
    const combinedNote = (bm.note && bm.note.trim()) || (hot?.feedback_note && hot.feedback_note.trim()) || null;
    const tags = Array.isArray(bm.tags) && bm.tags.length > 0 ? bm.tags : ["热点", ...(hot?.matched_tags ?? []).slice(0, 2)];

    // Only promote academic papers & preprints into the articles library; keep news & blogs cleanly separated.
    const kind = classifyHotContentKind({
      feedId: hot?.feed_id,
      feedName: hot?.feed_name || bm.source_name,
      url: targetUrl,
      title: rawTitle,
      summary: rawSummary,
    });
    if (!isAcademicPaperKind(kind)) {
      continue;
    }

    const doi = extractCleanDoi(targetUrl) ?? extractCleanDoi(rawSummary);
    const origReadingStatus = normalizeBookmarkStatus(bm.reading_status);

    try {
      let realArticleId: string | null = null;
      if (doi) {
        const res = await importPaperByDoi({
          doi,
          tags,
          note: combinedNote,
          markMustRead: true,
          skipAutoEnrich: true,
          fallbackMeta: {
            title: rawTitle,
            url: targetUrl,
            abstractText: rawSummary,
            journal: hot?.feed_name || bm.source_name,
            publishedDate: hot?.published_at ? hot.published_at.toISOString().slice(0, 10) : (bm.published_at?.slice(0, 10) ?? null),
          },
        });
        if (res.ok && res.articleId) {
          realArticleId = res.articleId;
          if (origReadingStatus !== "to_read") {
            await sql`
              UPDATE evobio_bookmarks
              SET reading_status = ${origReadingStatus}, updated_at = now()
              WHERE article_id = ${realArticleId}`;
          }
        }
      }

      if (!realArticleId) {
        if (!targetUrl || !/^https?:\/\//i.test(targetUrl)) continue;
        await ensureHotImportSource();
        const hash = createHash("sha256").update(targetUrl.toLowerCase()).digest("hex").slice(0, 24);
        const bodyText = [rawSummary, `Source: ${hot?.feed_name || bm.source_name}`, `URL: ${targetUrl}`].filter(Boolean).join("\n\n");
        const pubDate = hot?.published_at ?? (bm.published_at ? new Date(bm.published_at) : null);
        const validPub = pubDate && Number.isFinite(pubDate.getTime()) ? pubDate : null;
        const upsertRes = await upsertMaterial({
          sourceId: HOT_IMPORT_SOURCE_ID,
          url: targetUrl,
          title: rawTitle.slice(0, 800),
          identityKey: `hot:${hash}`,
          author: hot?.feed_name || bm.source_name,
          language: /[\u4e00-\u9fff]/.test(rawTitle) ? "zh" : "en",
          publishedAt: validPub,
          publicationTime: validPub ? validPub.toISOString().slice(0, 10) : null,
          excerpt: (rawSummary || rawTitle).slice(0, 1000),
          bodyText,
          bodyStatus: "ok",
          via: "evobio-hot-import",
          backfill: null,
          raw: {
            hotId: rawHotId,
            feedName: hot?.feed_name || bm.source_name,
            promotedFromHot: true,
          },
        });
        realArticleId = upsertRes.articleId;
        const displayTitle = titleZh || rawTitle;
        const isPreprint = isPreprintMaterial({ url: targetUrl, doi: null, sourceTags: [], raw: { journal: hot?.feed_name } });
        const fp = titleFingerprint(rawTitle);
        const dateOnly = validPub ? validPub.toISOString().slice(0, 10) : null;
        const goldDecision = labelToGoldDecision("must_read");
        const baseProfile = loadPersonalProfile(REPO_ROOT);
        const overrides = await loadActiveCalibrationOverrides().catch(() => null);
        const activeProfile = overrides ? applyWeightOverrides(baseProfile, overrides) : baseProfile;
        const rel = scorePersonalRelevance(
          { title: rawTitle, text: rawSummary || rawTitle, category: null, tags, scientificScore: null, hasDataAccession: false },
          activeProfile,
        );

        await sql.begin(async (tx) => {
          await tx`
            INSERT INTO editorial_overrides (article_id, fields, visibility, reason, version, updated_by, updated_at)
            VALUES (
              ${realArticleId},
              ${tx.json({
                title: displayTitle,
                summary: (rawSummary || rawTitle).slice(0, 600),
                relevance: "relevant",
                tags: tags.slice(0, 8),
              } as never)},
              'public',
              'evobio-hot-import',
              1,
              'evobio',
              now()
            )
            ON CONFLICT (article_id) DO NOTHING`;

          await tx`
            INSERT INTO evobio_paper_metadata (
              article_id, doi, journal, version_status, is_preprint,
              title_fingerprint, preprint_date, online_date, indexed_date, first_seen_at, evidence_scope, updated_at
            )
            VALUES (
              ${realArticleId}, ${null}, ${hot?.feed_name || bm.source_name},
              ${isPreprint ? "preprint_only" : "published"}, ${isPreprint},
              ${fp}, ${isPreprint ? dateOnly : null}, ${!isPreprint ? dateOnly : null},
              ${new Date().toISOString().slice(0, 10)}, now(), ${rawSummary && rawSummary.length >= 60 ? "abstract" : "title_only"}, now()
            )
            ON CONFLICT (article_id) DO NOTHING`;

          await tx`
            INSERT INTO evobio_research_relevance (
              article_id, relevance_score, scientific_score, strategy, matched_topics,
              cross_domain_bridge, connection_note, profile_version, updated_at
            )
            VALUES (
              ${realArticleId}, ${rel.relevanceScore}, ${null}, ${rel.strategy}, ${rel.matchedTopics},
              ${rel.crossDomainBridge}, ${`热点收藏入库（${hot?.feed_name || bm.source_name}）`}, ${rel.profileVersion}, now()
            )
            ON CONFLICT (article_id) DO NOTHING`;

          await tx`
            INSERT INTO evobio_reading_feedback (
              article_id, label, gold_decision, note, matched_topics, source_id, created_at, updated_at
            )
            VALUES (
              ${realArticleId}, 'must_read', ${goldDecision}, ${combinedNote},
              ${[] as string[]}, ${HOT_IMPORT_SOURCE_ID}, now(), now()
            )
            ON CONFLICT (article_id) DO UPDATE SET
              label = 'must_read',
              gold_decision = EXCLUDED.gold_decision,
              note = COALESCE(EXCLUDED.note, evobio_reading_feedback.note),
              updated_at = now()`;
        });

        await publishArticle(realArticleId);

        await upsertBookmark({
          id: realArticleId,
          title: displayTitle,
          summary: (rawSummary || bm.summary || "").slice(0, 360) || null,
          sourceName: hot?.feed_name || bm.source_name,
          savedAt: bm.saved_at.toISOString(),
          publishedAt: dateOnly,
          score: null,
          aiSelected: false,
          tags,
          note: combinedNote,
          readingStatus: origReadingStatus,
        });
      }

      if (realArticleId && realArticleId !== bm.article_id) {
        // Migrate any attached workspace project links from hot-item:<id> to the promoted articleId.
        await sql.begin(async (tx) => {
          await tx`
            DELETE FROM evobio_project_items pi
            WHERE pi.item_key = ${bm.article_id}
              AND EXISTS (
                SELECT 1 FROM evobio_project_items existing
                WHERE existing.project_id = pi.project_id AND existing.item_key = ${realArticleId}
              )`;
          await tx`
            UPDATE evobio_project_items
            SET item_key = ${realArticleId}, item_kind = 'paper', url = ${`/items/${realArticleId}`}
            WHERE item_key = ${bm.article_id}`;
        });
        await deleteBookmark(bm.article_id);
        promoted++;
        promotedIds.push(realArticleId);
      }
    } catch (err) {
      console.warn("[evobio.bookmarks] promoteHotBookmarks skipped:", bm.article_id, err instanceof Error ? err.message : String(err));
    }
  }

  return { promoted, promotedIds };
}

export interface BookmarkEnrichResult {
  ok: true;
  promoted: number;
  translated: number;
  parsed: number;
  remainingTranslate: number;
  remainingInsights: number;
  autoAddedJournals: Array<{ name: string; issn: string }>;
  releasedReceipts?: number;
  translateError?: string | null;
  skipped?: string;
}

export async function enrichPendingBookmarks(opts?: {
  articleIds?: string[];
  maxTranslate?: number;
  maxInsights?: number;
  promoteHotItems?: boolean;
  autoTrackJournals?: boolean;
  forceRetry?: boolean;
}): Promise<BookmarkEnrichResult> {
  const maxTranslate = Math.max(0, Math.min(opts?.maxTranslate ?? 25, 40));
  const maxInsights = Math.max(0, Math.min(opts?.maxInsights ?? 5, 10));
  const forceRetry = Boolean(opts?.forceRetry);
  const retryTag = forceRetry ? `retry-${Date.now()}` : undefined;
  let releasedReceipts = 0;
  let translateError: string | null = null;

  if (forceRetry) {
    try {
      const stuckRows = await sql<{ id: number }[]>`
        SELECT id FROM receipts
        WHERE ${awaitingRelease()}
          AND purpose IN ('translate_bookmark_titles', 'research_insights')
        ORDER BY id ASC
        LIMIT 50`;
      for (const sr of stuckRows) {
        try {
          const out = await releaseReceipt(sr.id, { billed: null, note: "收藏列表手动重试放行" }, "evobio.bookmarks");
          if (out) releasedReceipts++;
        } catch {
          // Ignore concurrent release.
        }
      }
    } catch (err) {
      console.warn("[evobio.bookmarks] release stuck receipts failed:", err instanceof Error ? err.message : String(err));
    }
  }

  let promoted = 0;
  let promotedIds: string[] = [];
  if (opts?.promoteHotItems !== false) {
    const pRes = await promoteHotBookmarks(12);
    promoted = pRes.promoted;
    promotedIds = pRes.promotedIds;
  }

  let autoAddedJournals: Array<{ name: string; issn: string }> = [];
  if (opts?.autoTrackJournals !== false) {
    try {
      const scanRes = await scanBookmarksForUntrackedJournals(3);
      autoAddedJournals = scanRes.added;
    } catch {
      // Non-fatal.
    }
  }

  if (!modelCallsEnabled()) {
    return {
      ok: true,
      promoted,
      translated: 0,
      parsed: 0,
      remainingTranslate: 0,
      remainingInsights: 0,
      autoAddedJournals,
      skipped: "model_calls_disabled",
    };
  }

  const scopedIds = opts?.articleIds && opts.articleIds.length > 0
    ? [...new Set([...opts.articleIds, ...promotedIds])]
    : null;

  // Stage 2: Batch-translate untranslated English titles of real bookmarked articles
  let translated = 0;
  if (maxTranslate > 0) {
    const todoTitles = await sql<{
      article_id: string;
      raw_title: string;
      pub_title: string | null;
      override_fields: Record<string, unknown> | null;
      summary: string | null;
    }[]>`
      SELECT
        b.article_id,
        a.title AS raw_title,
        p.title AS pub_title,
        eo.fields AS override_fields,
        coalesce(p.summary, a.excerpt, b.summary) AS summary
      FROM evobio_bookmarks b
      JOIN articles a ON a.id = b.article_id
      LEFT JOIN publications p ON p.article_id = b.article_id
      LEFT JOIN editorial_overrides eo ON eo.article_id = b.article_id
      WHERE b.archived_at IS NULL
        AND (${scopedIds === null} OR b.article_id = ANY(${scopedIds ?? []}::text[]))
        AND coalesce(p.title, b.title) !~ '[\u4e00-\u9fff]'
        AND a.title ~ '[A-Za-z]{3,}'
        AND NOT EXISTS (
          SELECT 1 FROM evobio_reading_feedback rf
          WHERE rf.article_id = b.article_id AND rf.label IN ('neutral', 'noise')
        )
        AND NOT EXISTS (
          SELECT 1 FROM evobio_archive_entries ae
          WHERE ae.entity_type = 'paper' AND ae.entity_id = b.article_id AND ae.restored_at IS NULL
        )
      ORDER BY b.saved_at DESC
      LIMIT ${maxTranslate}`;

    if (todoTitles.length > 0) {
      const route = await modelRoute("prefilter");
      const digest = createHash("sha256")
        .update(todoTitles.map((r) => `${r.article_id}:${r.raw_title}`).join("\n"))
        .digest("hex")
        .slice(0, 12);
      try {
        const res = await chatJson({
          ...route,
          purpose: "translate_bookmark_titles",
          subject: `evobio:bm-titles-zh:${digest}`,
          promptVersion: "v1",
          system: "你是进化生物学与生物信息学科研翻译助手。请将输入 JSON 中的英文论文标题准确、简洁地翻译为专业中文标题，保留物种学名（可不译或中英对照）、基因名、软件名及缩写（如 WGD、TE、T2T、Hi-C）。严格返回 JSON：{\"items\":[{\"idx\":0,\"titleZh\":\"...\"}]}。",
          user: JSON.stringify({ items: todoTitles.map((r, idx) => ({ idx, title: r.raw_title })) }),
          schema: BookmarkTitleBatchSchema,
          temperature: 0.1,
          maxTokens: 2000,
          timeoutMs: 60_000,
          ...(retryTag ? { attemptTag: retryTag } : {}),
        });

        const updatedIds: string[] = [];
        await sql.begin(async (tx) => {
          for (const it of res.data.items) {
            const row = todoTitles[it.idx];
            const zh = it.titleZh.trim().slice(0, 240);
            if (!row || !zh || !/[\u4e00-\u9fff]/.test(zh)) continue;
            const nextFields = {
              ...(row.override_fields ?? {}),
              title: zh,
              summary: (row.override_fields?.summary as string | undefined) || (row.summary ?? row.raw_title).slice(0, 600),
              relevance: (row.override_fields?.relevance as string | undefined) || "relevant",
            };
            await tx`
              INSERT INTO editorial_overrides (article_id, fields, visibility, reason, version, updated_by, updated_at)
              VALUES (${row.article_id}, ${tx.json(nextFields as never)}, 'public', 'evobio-bm-translate', 1, 'evobio', now())
              ON CONFLICT (article_id) DO UPDATE SET
                fields = EXCLUDED.fields,
                version = editorial_overrides.version + 1,
                updated_at = now()`;
            await tx`
              UPDATE evobio_bookmarks SET title = ${zh}, updated_at = now()
              WHERE article_id = ${row.article_id}`;
            updatedIds.push(row.article_id);
          }
          if (updatedIds.length > 0) {
            await completeReceipt(tx, res.receiptId);
          }
        });

        for (const aid of updatedIds) {
          try {
            await publishArticle(aid);
          } catch {
            // Non-fatal
          }
        }
        translated = updatedIds.length;
        if (updatedIds.length === 0) {
          translateError = "模型未返回有效中文译文，请点击重试或检查模型配置。";
        }
      } catch (err) {
        translateError = err instanceof Error ? err.message.slice(0, 180) : String(err).slice(0, 180);
        console.warn("[evobio.bookmarks] translate article titles failed:", translateError);
      }
    }

    // Also translate untranslated English news/blog hot-item bookmarks (kept lightweight, no 10-field dissection).
    const hotRemaining = Math.max(0, maxTranslate - translated);
    if (hotRemaining > 0 && !scopedIds) {
      const todoHot = await sql<{
        article_id: string;
        hot_id: string;
        raw_title: string;
      }[]>`
        SELECT
          b.article_id,
          substring(b.article_id from 10) AS hot_id,
          coalesce(h.title, b.title) AS raw_title
        FROM evobio_bookmarks b
        LEFT JOIN evobio_hot_items h ON h.id = substring(b.article_id from 10)
        WHERE b.article_id LIKE 'hot-item:%'
          AND b.archived_at IS NULL
          AND b.title !~ '[\u4e00-\u9fff]'
          AND coalesce(h.title, b.title) ~ '[A-Za-z]{3,}'
        ORDER BY b.saved_at DESC
        LIMIT ${Math.min(hotRemaining, 15)}`;

      if (todoHot.length > 0) {
        const route = await modelRoute("prefilter");
        const digest = createHash("sha256")
          .update(todoHot.map((r) => `${r.article_id}:${r.raw_title}`).join("\n"))
          .digest("hex")
          .slice(0, 12);
        try {
          const res = await chatJson({
            ...route,
            purpose: "translate_bookmark_titles",
            subject: `evobio:bm-hot-zh:${digest}`,
            promptVersion: "v1",
            system: "你是生命科学资讯翻译助手。请将输入 JSON 中的英文资讯或博客标题准确、简洁地翻译为专业中文标题，保留物种学名、基因名及软件名。严格返回 JSON：{\"items\":[{\"idx\":0,\"titleZh\":\"...\"}]}。",
            user: JSON.stringify({ items: todoHot.map((r, idx) => ({ idx, title: r.raw_title })) }),
            schema: BookmarkTitleBatchSchema,
            temperature: 0.1,
            maxTokens: 1500,
            timeoutMs: 45_000,
            ...(retryTag ? { attemptTag: retryTag } : {}),
          });
          let hotTranslated = 0;
          await sql.begin(async (tx) => {
            for (const it of res.data.items) {
              const row = todoHot[it.idx];
              const zh = it.titleZh.trim().slice(0, 240);
              if (!row || !zh || !/[\u4e00-\u9fff]/.test(zh)) continue;
              await tx`UPDATE evobio_bookmarks SET title = ${zh}, updated_at = now() WHERE article_id = ${row.article_id}`;
              await tx`UPDATE evobio_hot_items SET title_zh = ${zh} WHERE id = ${row.hot_id}`;
              translated++;
              hotTranslated++;
            }
            if (hotTranslated > 0) {
              await completeReceipt(tx, res.receiptId);
            }
          });
          if (hotTranslated === 0 && !translateError) {
            translateError = "模型未返回有效中文译文，请点击重试或检查模型配置。";
          }
        } catch (err) {
          const msg = err instanceof Error ? err.message.slice(0, 180) : String(err).slice(0, 180);
          if (!translateError) translateError = msg;
          console.warn("[evobio.bookmarks] translate hot titles failed:", msg);
        }
      }
    }
  }

  // Stage 3: Auto-generate 10-field research_insights strictly for academic papers & preprints
  let parsed = 0;
  if (maxInsights > 0) {
    const todoInsightRows = await sql<{
      article_id: string;
      source_id: string | null;
      source_name: string | null;
      source_tags: string[] | null;
      url: string | null;
      doi: string | null;
      journal: string | null;
      version_status: string | null;
      is_preprint: boolean | null;
      title: string | null;
    }[]>`
      SELECT
        b.article_id,
        a.source_id,
        b.source_name,
        s.tags AS source_tags,
        a.url,
        m.doi,
        m.journal,
        m.version_status,
        m.is_preprint,
        a.title
      FROM evobio_bookmarks b
      JOIN evobio_paper_metadata m ON m.article_id = b.article_id
      JOIN articles a ON a.id = b.article_id
      LEFT JOIN sources s ON s.id = a.source_id
      WHERE b.archived_at IS NULL
        AND (${scopedIds === null} OR b.article_id = ANY(${scopedIds ?? []}::text[]))
        AND m.insights IS NULL
        AND coalesce(a.body_text, a.excerpt) IS NOT NULL
        AND coalesce(m.version_status, '') NOT IN ('software_release', 'community')
        AND NOT EXISTS (
          SELECT 1 FROM evobio_reading_feedback rf
          WHERE rf.article_id = b.article_id AND rf.label IN ('neutral', 'noise')
        )
        AND NOT EXISTS (
          SELECT 1 FROM evobio_archive_entries ae
          WHERE ae.entity_type = 'paper' AND ae.entity_id = b.article_id AND ae.restored_at IS NULL
        )
      ORDER BY b.saved_at DESC
      LIMIT ${Math.max(maxInsights * 3, 20)}`;

    const todoInsights = todoInsightRows
      .filter((r) => isAcademicPaperKind(classifyBookmarkContentKind({
        id: r.article_id,
        sourceName: r.source_name,
        sourceId: r.source_id,
        sourceTags: r.source_tags,
        url: r.url,
        doi: r.doi,
        journal: r.journal,
        versionStatus: r.version_status,
        isPreprint: r.is_preprint,
        title: r.title,
      })))
      .slice(0, maxInsights);

    for (const row of todoInsights) {
      try {
        const res = await generateInsightForArticle(row.article_id);
        if (res.ok) parsed++;
      } catch {
        // Continue parsing remaining papers.
      }
    }
  }

  const [[remT], [remHotT], [remI]] = await Promise.all([
    sql<{ n: number }[]>`
      SELECT count(*)::int AS n
      FROM evobio_bookmarks b
      JOIN articles a ON a.id = b.article_id
      LEFT JOIN publications p ON p.article_id = b.article_id
      WHERE b.archived_at IS NULL
        AND coalesce(p.title, b.title) !~ '[\u4e00-\u9fff]'
        AND a.title ~ '[A-Za-z]{3,}'
        AND NOT EXISTS (
          SELECT 1 FROM evobio_reading_feedback rf
          WHERE rf.article_id = b.article_id AND rf.label IN ('neutral', 'noise')
        )
        AND NOT EXISTS (
          SELECT 1 FROM evobio_archive_entries ae
          WHERE ae.entity_type = 'paper' AND ae.entity_id = b.article_id AND ae.restored_at IS NULL
        )`,
    sql<{ n: number }[]>`
      SELECT count(*)::int AS n
      FROM evobio_bookmarks b
      WHERE b.article_id LIKE 'hot-item:%'
        AND b.archived_at IS NULL
        AND b.title !~ '[\u4e00-\u9fff]'
        AND b.title ~ '[A-Za-z]{3,}'`,
    sql<{ n: number }[]>`
      SELECT count(*)::int AS n
      FROM evobio_bookmarks b
      JOIN evobio_paper_metadata m ON m.article_id = b.article_id
      JOIN articles a ON a.id = b.article_id
      WHERE b.archived_at IS NULL
        AND m.insights IS NULL
        AND coalesce(a.body_text, a.excerpt) IS NOT NULL
        AND coalesce(m.version_status, '') NOT IN ('software_release', 'community')
        AND NOT EXISTS (
          SELECT 1 FROM evobio_reading_feedback rf
          WHERE rf.article_id = b.article_id AND rf.label IN ('neutral', 'noise')
        )
        AND NOT EXISTS (
          SELECT 1 FROM evobio_archive_entries ae
          WHERE ae.entity_type = 'paper' AND ae.entity_id = b.article_id AND ae.restored_at IS NULL
        )`,
  ]);

  return {
    ok: true,
    promoted,
    translated,
    parsed,
    remainingTranslate: (remT?.n ?? 0) + (remHotT?.n ?? 0),
    remainingInsights: remI?.n ?? 0,
    autoAddedJournals,
    releasedReceipts,
    translateError,
  };
}
