// Unified console backend for EvoBioRadar V8.0:
// token telemetry & budget control, all-source management, cross-species links, and grant/gap synthesis.
import { createHash } from "node:crypto";
import { z } from "zod";
import { sql } from "@aihot/backend/db";
import { modelRoute } from "@aihot/backend/editorial/models";
import { chatJson } from "@aihot/backend/providers/llm";
import {
  awaitingRelease,
  BudgetExceededError,
  completeReceipt,
  ReceiptBusyError,
  ReceiptUnknownError,
  releaseUnknownReceipt,
} from "@aihot/backend/providers/receipts";
import { collectSource } from "@aihot/backend/sources/collect";
import { listedCondition } from "@aihot/backend/publication/scope";
import { findTopic } from "@aihot/backend/publication/topics";
import { beijingDate } from "@aihot/contracts/time";
import { getInsightsPolicy } from "./insights.ts";
import { getWechatPushStatus } from "./wechat-push.ts";
import {
  buildCrossSpeciesMatches,
  buildDeterministicSynthesisMarkdown,
  computeScorePercentiles,
  estimateRmbCost,
  PURPOSE_LABELS,
  summarizeTokenBreakdown,
  type SynthesisPaperDoc,
} from "./console-math.ts";
import type {
  ConsoleOverviewResponse,
  CrossSpeciesOpportunity,
  SynthesisResponse,
  TodayBriefingResponse,
} from "../shared/types.ts";

const RETIRED_BUDGET_SERVICES = new Set(["dajiala"]);

export async function queryTodayBriefing(): Promise<TodayBriefingResponse> {
  const todayKey = beijingDate(new Date().toISOString());
  const [countsRow, tokenRow, wechat] = await Promise.all([
    sql<{
      today_articles: number;
      today_selected: number;
      preprint_upgrades_7d: number;
      software_updates_7d: number;
    }[]>`
      SELECT
        (SELECT count(*)::int FROM publications WHERE visibility = 'public' AND (timeline_at AT TIME ZONE 'Asia/Shanghai')::date = ${todayKey}::date) AS today_articles,
        (SELECT count(*)::int FROM publications WHERE visibility = 'public' AND selected = true AND (timeline_at AT TIME ZONE 'Asia/Shanghai')::date = ${todayKey}::date) AS today_selected,
        (SELECT count(*)::int FROM evobio_paper_metadata WHERE version_status = 'preprint_and_published' AND updated_at >= now() - interval '7 days') AS preprint_upgrades_7d,
        (SELECT count(*)::int FROM evobio_software_packages WHERE watched = true AND latest_release_at >= now() - interval '7 days') AS software_updates_7d`,
    sql<{ calls: number; tokens_in: string | null; tokens_out: string | null }[]>`
      SELECT
        count(*)::int AS calls,
        sum((a.usage->>'prompt_tokens')::bigint)::text AS tokens_in,
        sum((a.usage->>'completion_tokens')::bigint)::text AS tokens_out
      FROM receipt_attempts a
      WHERE a.origin = 'live'
        AND a.model IS NOT NULL
        AND (a.started_at AT TIME ZONE 'Asia/Shanghai')::date = ${todayKey}::date`,
    getWechatPushStatus(),
  ]);
  const c = countsRow[0];
  const t = tokenRow[0];
  const totalTokens = Number(t?.tokens_in ?? 0) + Number(t?.tokens_out ?? 0);
  return {
    date: todayKey,
    todayArticles: c?.today_articles ?? 0,
    todaySelected: c?.today_selected ?? 0,
    recentPreprintUpgrades7d: c?.preprint_upgrades_7d ?? 0,
    recentSoftwareUpdates7d: c?.software_updates_7d ?? 0,
    todayCalls: t?.calls ?? 0,
    todayTokens: Number.isFinite(totalTokens) ? totalTokens : 0,
    wechatConfigured: wechat.configured,
    wechatLastPushedDate: wechat.lastPushedDate,
  };
}

export async function queryConsoleOverview(days = 7): Promise<ConsoleOverviewResponse> {
  const safeDays = Math.max(1, Math.min(days, 30));
  const [
    usageWindowRows,
    usageTotalsRows,
    dailyRows,
    modelRows,
    budgetRows,
    sourceRows,
    wechat,
    tagRows,
    topicRows,
    failureRows,
    scoreRows,
    healthRows,
  ] = await Promise.all([
    sql<{
      purpose: string;
      calls: number;
      failed: number;
      tokens_in: string | null;
      tokens_out: string | null;
      cached_tokens: string | null;
    }[]>`
      SELECT
        r.purpose,
        count(*)::int AS calls,
        count(*) FILTER (WHERE a.status = 'failed')::int AS failed,
        sum((a.usage->>'prompt_tokens')::bigint)::text AS tokens_in,
        sum((a.usage->>'completion_tokens')::bigint)::text AS tokens_out,
        sum(coalesce((a.usage->'prompt_tokens_details'->>'cached_tokens')::bigint, (a.usage->>'prompt_cache_hit_tokens')::bigint, 0))::text AS cached_tokens
      FROM receipt_attempts a
      JOIN receipts r ON r.id = a.receipt_id
      WHERE a.origin = 'live'
        AND a.model IS NOT NULL
        AND a.started_at >= now() - make_interval(days => ${safeDays})
      GROUP BY r.purpose`,
    sql<{
      calls_24h: number;
      tokens_24h: string | null;
      calls_7d: number;
      tokens_7d: string | null;
      calls_30d: number;
      tokens_30d: string | null;
    }[]>`
      SELECT
        count(*) FILTER (WHERE a.started_at >= now() - interval '1 day')::int AS calls_24h,
        sum(coalesce((a.usage->>'prompt_tokens')::bigint, 0) + coalesce((a.usage->>'completion_tokens')::bigint, 0)) FILTER (WHERE a.started_at >= now() - interval '1 day')::text AS tokens_24h,
        count(*) FILTER (WHERE a.started_at >= now() - interval '7 days')::int AS calls_7d,
        sum(coalesce((a.usage->>'prompt_tokens')::bigint, 0) + coalesce((a.usage->>'completion_tokens')::bigint, 0)) FILTER (WHERE a.started_at >= now() - interval '7 days')::text AS tokens_7d,
        count(*) FILTER (WHERE a.started_at >= now() - interval '30 days')::int AS calls_30d,
        sum(coalesce((a.usage->>'prompt_tokens')::bigint, 0) + coalesce((a.usage->>'completion_tokens')::bigint, 0)) FILTER (WHERE a.started_at >= now() - interval '30 days')::text AS tokens_30d
      FROM receipt_attempts a
      WHERE a.origin = 'live' AND a.model IS NOT NULL AND a.started_at >= now() - interval '30 days'`,
    sql<{ day: string; calls: number; tokens: string | null }[]>`
      SELECT
        to_char(a.started_at AT TIME ZONE 'Asia/Shanghai', 'YYYY-MM-DD') AS day,
        count(*)::int AS calls,
        sum(coalesce((a.usage->>'prompt_tokens')::bigint, 0) + coalesce((a.usage->>'completion_tokens')::bigint, 0))::text AS tokens
      FROM receipt_attempts a
      WHERE a.origin = 'live' AND a.model IS NOT NULL AND a.started_at >= now() - interval '14 days'
      GROUP BY 1
      ORDER BY 1 ASC`,
    sql<{
      service: string;
      model: string;
      calls: number;
      tokens: string | null;
      tokens_in: string | null;
      tokens_out: string | null;
      cached_tokens: string | null;
    }[]>`
      SELECT
        a.service,
        coalesce(a.model, 'unknown') AS model,
        count(*)::int AS calls,
        sum(coalesce((a.usage->>'prompt_tokens')::bigint, 0) + coalesce((a.usage->>'completion_tokens')::bigint, 0))::text AS tokens,
        sum(coalesce((a.usage->>'prompt_tokens')::bigint, 0))::text AS tokens_in,
        sum(coalesce((a.usage->>'completion_tokens')::bigint, 0))::text AS tokens_out,
        sum(coalesce((a.usage->'prompt_tokens_details'->>'cached_tokens')::bigint, (a.usage->>'prompt_cache_hit_tokens')::bigint, 0))::text AS cached_tokens
      FROM receipt_attempts a
      WHERE a.origin = 'live' AND a.model IS NOT NULL AND a.started_at >= now() - make_interval(days => ${safeDays})
      GROUP BY 1, 2
      ORDER BY sum(coalesce((a.usage->>'prompt_tokens')::bigint, 0) + coalesce((a.usage->>'completion_tokens')::bigint, 0)) DESC NULLS LAST
      LIMIT 12`,
    sql<{
      service: string;
      per_minute: number;
      per_hour: number;
      per_day: number;
      note: string | null;
      used_hour: number;
      used_day: number;
    }[]>`
      SELECT
        b.service, b.per_minute, b.per_hour, b.per_day, b.note,
        (SELECT count(*)::int FROM receipt_attempts a WHERE a.service = b.service AND a.origin = 'live' AND a.started_at > now() - interval '1 hour') AS used_hour,
        (SELECT count(*)::int FROM receipt_attempts a WHERE a.service = b.service AND a.origin = 'live' AND a.started_at > now() - interval '1 day') AS used_day
      FROM budgets b
      WHERE b.service <> 'dajiala'
      ORDER BY b.service`,
    sql<{
      id: string;
      name: string;
      kind: string;
      tier: string;
      participation_mode: string;
      enabled: boolean;
      health: string;
      fail_count: number;
      last_ok_at: Date | null;
      last_error: string | null;
      interval_minutes: number;
    }[]>`
      SELECT id, name, kind, tier, participation_mode, enabled, health, fail_count, last_ok_at, last_error, interval_minutes
      FROM sources
      ORDER BY enabled DESC, CASE health WHEN 'failing' THEN 1 WHEN 'degraded' THEN 2 WHEN 'unknown' THEN 3 WHEN 'paused' THEN 4 ELSE 5 END, name ASC`,
    getWechatPushStatus(),
    sql<{ tag: string; n: number }[]>`
      SELECT unnest(tags) AS tag, count(*)::int AS n
      FROM evobio_bookmarks
      GROUP BY 1
      ORDER BY 2 DESC, 1 ASC
      LIMIT 20`,
    sql<{ slug: string; name: string; count_30d: number }[]>`
      SELECT slug, name, count_30d
      FROM evobio_research_topics
      ORDER BY count_30d DESC, count_365d DESC
      LIMIT 25`,
    sql<{ purpose: string; error: string; count: number }[]>`
      SELECT
        r.purpose,
        left(coalesce(nullif(btrim(a.error), ''), 'unknown error'), 150) AS error,
        count(*)::int AS count
      FROM receipt_attempts a
      JOIN receipts r ON r.id = a.receipt_id
      WHERE a.origin = 'live'
        AND a.status = 'failed'
        AND a.started_at >= now() - make_interval(days => ${safeDays})
      GROUP BY 1, 2
      ORDER BY 3 DESC
      LIMIT 8`,
    sql<{ score: number; count: number }[]>`
      SELECT round(score)::int AS score, count(*)::int AS count
      FROM publications
      WHERE visibility = 'public'
        AND score IS NOT NULL
        AND timeline_at >= now() - interval '30 days'
      GROUP BY 1
      ORDER BY 1 ASC`,
    sql<{ total_articles: number; total_public: number; pending_queue: number; total_bookmarks: number; unknown_receipts: number }[]>`
      SELECT
        (SELECT count(*)::int FROM articles) AS total_articles,
        (SELECT count(*)::int FROM publications WHERE visibility = 'public') AS total_public,
        (SELECT count(*)::int FROM articles WHERE processing_state = 'new') AS pending_queue,
        (SELECT count(*)::int FROM evobio_bookmarks) AS total_bookmarks,
        (SELECT count(*)::int FROM receipts WHERE status = 'unknown' AND request->>'fallbackReceiptId' IS NULL) AS unknown_receipts`,
  ]);

  const breakdown = summarizeTokenBreakdown(
    usageWindowRows.map((r) => ({
      purpose: r.purpose,
      calls: r.calls,
      failed: r.failed,
      tokensIn: Number(r.tokens_in ?? 0),
      tokensOut: Number(r.tokens_out ?? 0),
      cachedTokens: Number(r.cached_tokens ?? 0),
    })),
  );
  const totals = usageTotalsRows[0];

  const sourcesSummary = { total: sourceRows.length, ok: 0, degraded: 0, failing: 0, paused: 0, unknown: 0 };
  for (const s of sourceRows) {
    if (!s.enabled) sourcesSummary.paused++;
    else if (s.health === "ok") sourcesSummary.ok++;
    else if (s.health === "degraded") sourcesSummary.degraded++;
    else if (s.health === "failing") sourcesSummary.failing++;
    else sourcesSummary.unknown++;
  }

  const costEstimate = estimateRmbCost(
    modelRows.map((m) => ({
      service: m.service,
      model: m.model,
      tokensIn: Number(m.tokens_in ?? 0),
      tokensOut: Number(m.tokens_out ?? 0),
      cachedTokens: Number(m.cached_tokens ?? 0),
    })),
  );
  const scoreDistribution = computeScorePercentiles(scoreRows);
  const healthRow = healthRows[0];
  const criticalBandRaw = Number.parseInt(process.env.EVOBIO_SCORE_CRITICAL_BAND ?? "6", 10);

  return {
    windowDays: safeDays,
    modelCallsEnabled: process.env.MODEL_CALLS_ENABLED === "true",
    insightsPolicy: getInsightsPolicy(),
    costSavingsPolicy: {
      skipPrefilterJournals: process.env.EVOBIO_SKIP_PREFILTER_JOURNALS !== "false",
      skipLowScoreSummary: process.env.EVOBIO_SKIP_LOW_SCORE_SUMMARY !== "false",
      skipLlmForBackfill: process.env.SKIP_LLM_FOR_BACKFILL !== "false",
      scoreSingleVote: process.env.EVOBIO_SCORE_SINGLE_VOTE === "true",
      scoreCriticalBand: Number.isFinite(criticalBandRaw) ? Math.max(0, Math.min(20, criticalBandRaw)) : 6,
    },
    systemHealth: {
      totalArticles: healthRow?.total_articles ?? 0,
      totalPublic: healthRow?.total_public ?? 0,
      pendingQueue: healthRow?.pending_queue ?? 0,
      totalBookmarks: healthRow?.total_bookmarks ?? 0,
      unknownReceipts: healthRow?.unknown_receipts ?? 0,
    },
    scoreDistribution,
    tokenUsage: {
      calls24h: totals?.calls_24h ?? 0,
      tokens24h: Number(totals?.tokens_24h ?? 0),
      calls7d: totals?.calls_7d ?? 0,
      tokens7d: Number(totals?.tokens_7d ?? 0),
      calls30d: totals?.calls_30d ?? 0,
      tokens30d: Number(totals?.tokens_30d ?? 0),
      windowTokensIn: breakdown.tokensIn,
      windowTokensOut: breakdown.tokensOut,
      windowCachedTokens: breakdown.cachedTokens,
      windowTotalTokens: breakdown.totalTokens,
      windowCalls: breakdown.totalCalls,
      estimatedRmbWindow: costEstimate.estimatedRmb,
      pricingNote: costEstimate.pricingNote,
      recentFailures: failureRows.map((f) => ({
        purpose: f.purpose,
        label: PURPOSE_LABELS[f.purpose]?.label ?? f.purpose,
        error: f.error,
        count: f.count,
      })),
      topPurpose: breakdown.topPurpose,
      byPurpose: breakdown.byPurpose,
      byModel: modelRows.map((m) => ({
        service: m.service,
        model: m.model,
        calls: m.calls,
        tokens: Number(m.tokens ?? 0),
      })),
      dailySeries: dailyRows.map((d) => ({ day: d.day, calls: d.calls, tokens: Number(d.tokens ?? 0) })),
    },
    budgets: budgetRows.map((b) => ({
      service: b.service,
      perMinute: b.per_minute,
      perHour: b.per_hour,
      perDay: b.per_day,
      usedHour: b.used_hour,
      usedDay: b.used_day,
      note: b.note,
    })),
    sourcesSummary,
    sources: sourceRows.map((s) => ({
      id: s.id,
      name: s.name,
      kind: s.kind,
      tier: s.tier,
      participationMode: s.participation_mode,
      enabled: s.enabled,
      health: s.health,
      failCount: s.fail_count,
      lastOkAt: s.last_ok_at?.toISOString() ?? null,
      lastError: s.last_error ? s.last_error.slice(0, 220) : null,
      intervalMinutes: s.interval_minutes,
    })),
    wechat,
    availableBookmarkTags: tagRows.map((t) => ({ tag: t.tag, count: t.n })),
    availableTrendTopics: topicRows.map((t) => ({ slug: t.slug, name: t.name, count30d: t.count_30d })),
  };
}

export async function toggleSourceEnabled(sourceId: string, enabled: boolean): Promise<{ ok: boolean; enabled: boolean }> {
  const rows = await sql<{ id: string }[]>`
    UPDATE sources SET
      enabled = ${enabled},
      next_fetch_at = CASE WHEN ${enabled} THEN now() ELSE next_fetch_at END,
      updated_at = now()
    WHERE id = ${sourceId}
    RETURNING id`;
  return { ok: rows.length > 0, enabled };
}

export async function updateSourceInterval(sourceId: string, intervalMinutes: number): Promise<{ ok: boolean; intervalMinutes: number }> {
  const safe = Math.max(60, Math.min(1440, Math.round(intervalMinutes)));
  const rows = await sql<{ id: string }[]>`
    UPDATE sources SET interval_minutes = ${safe}, updated_at = now()
    WHERE id = ${sourceId}
    RETURNING id`;
  return { ok: rows.length > 0, intervalMinutes: safe };
}

export async function releaseAllUnknownReceipts(): Promise<{ ok: true; released: number }> {
  const rows = await sql<{ id: number }[]>`
    SELECT id FROM receipts
    WHERE ${awaitingRelease()}
    ORDER BY id ASC
    LIMIT 200`;
  let released = 0;
  for (const r of rows) {
    const out = await releaseUnknownReceipt(sql, r.id, "released from EvoBioRadar console");
    if (out) released++;
  }
  return { ok: true, released };
}

export async function bulkResumeJournalSources(): Promise<{ ok: true; resumedCount: number; resumedIds: string[] }> {
  const rows = await sql<{ id: string }[]>`
    UPDATE sources SET
      enabled = true,
      health = 'unknown',
      fail_count = 0,
      last_error = NULL,
      next_fetch_at = now(),
      updated_at = now()
    WHERE enabled = false
      AND kind IN ('rss', 'json_list')
      AND id NOT LIKE 'gh-%'
    RETURNING id`;
  return { ok: true, resumedCount: rows.length, resumedIds: rows.map((r) => r.id) };
}

export async function bulkPauseSources(
  scope: "missing_key" | "failing" | "failing_or_missing_key",
): Promise<{ ok: true; pausedCount: number; pausedIds: string[] }> {
  let rows: Array<{ id: string }> = [];
  if (scope === "missing_key") {
    rows = await sql<{ id: string }[]>`
      UPDATE sources SET enabled = false, health = 'paused', updated_at = now()
      WHERE enabled = true
        AND (
          last_error ILIKE '%API_KEY is not configured%'
          OR (kind = 'x_search' AND last_error IS NOT NULL)
        )
      RETURNING id`;
  } else if (scope === "failing") {
    rows = await sql<{ id: string }[]>`
      UPDATE sources SET enabled = false, health = 'paused', updated_at = now()
      WHERE enabled = true
        AND health IN ('failing', 'degraded')
      RETURNING id`;
  } else {
    rows = await sql<{ id: string }[]>`
      UPDATE sources SET enabled = false, health = 'paused', updated_at = now()
      WHERE enabled = true
        AND (
          health IN ('failing', 'degraded')
          OR last_error ILIKE '%API_KEY is not configured%'
          OR (kind = 'x_search' AND last_error IS NOT NULL)
        )
      RETURNING id`;
  }
  return { ok: true, pausedCount: rows.length, pausedIds: rows.map((r) => r.id) };
}

/**
 * Enforce user-chosen scholarly polling cadence in PostgreSQL on startup:
 * - Journals / preprints / news (rss, json_list, not gh-*): 720m (12h)
 * - GitHub software releases (gh-*): interval_minutes = 1440 (DB max) + next_fetch_at pushed to +30d after last ok
 */
export async function enforceScholarlySourceCadence(): Promise<{
  updatedJournals: number;
  updatedGithub: number;
}> {
  const jRes = await sql`
    UPDATE sources SET interval_minutes = 720, updated_at = now()
    WHERE id NOT LIKE 'gh-%'
      AND kind IN ('rss', 'json_list')
      AND interval_minutes < 720`;
  const gRes = await sql`
    UPDATE sources SET
      interval_minutes = 1440,
      next_fetch_at = CASE
        WHEN last_ok_at IS NOT NULL THEN GREATEST(coalesce(next_fetch_at, now()), now() + interval '30 days')
        ELSE next_fetch_at
      END,
      updated_at = now()
    WHERE id LIKE 'gh-%'
      AND (interval_minutes <> 1440 OR (last_ok_at IS NOT NULL AND next_fetch_at < now() + interval '2 days'))`;
  const legacyHotRes = await sql`
    UPDATE sources SET enabled = false, health = 'paused', updated_at = now()
    WHERE participation_mode = 'hot_signal' AND enabled = true`;
  return { updatedJournals: jRes.count, updatedGithub: gRes.count + legacyHotRes.count };
}

export async function fetchAnySourceNow(sourceId: string): Promise<{
  ok: boolean;
  sourceId: string;
  status: string;
  found: number;
  created: number;
  revised: number;
  error?: string;
}> {
  try {
    const run = await collectSource(sourceId, { force: true });
    return {
      ok: run.status === "ok",
      sourceId,
      status: run.status,
      found: run.found,
      created: run.created,
      revised: run.revised,
      ...(run.error ? { error: run.error } : {}),
    };
  } catch (err) {
    return {
      ok: false,
      sourceId,
      status: "failed",
      found: 0,
      created: 0,
      revised: 0,
      error: err instanceof Error ? err.message.slice(0, 220) : String(err).slice(0, 220),
    };
  }
}

export async function updateServiceBudget(
  service: string,
  input: { perMinute: number; perHour: number; perDay: number; note?: string },
): Promise<{ ok: boolean; error?: string }> {
  const cleanService = service.trim().toLowerCase();
  if (!cleanService || RETIRED_BUDGET_SERVICES.has(cleanService)) {
    return { ok: false, error: "不支持修改该服务预算" };
  }
  await sql`
    INSERT INTO budgets (service, per_minute, per_hour, per_day, note, updated_at)
    VALUES (${cleanService}, ${input.perMinute}, ${input.perHour}, ${input.perDay}, ${input.note?.trim() || "控制台手动调整"}, now())
    ON CONFLICT (service) DO UPDATE SET
      per_minute = EXCLUDED.per_minute,
      per_hour = EXCLUDED.per_hour,
      per_day = EXCLUDED.per_day,
      note = EXCLUDED.note,
      updated_at = now()`;
  return { ok: true };
}

export async function queryCrossSpeciesOpportunities(limit = 10): Promise<{ items: CrossSpeciesOpportunity[] }> {
  const [dsRows, paperRows] = await Promise.all([
    sql<{
      id: string;
      repository: string;
      accession: string | null;
      title: string;
      organism: string | null;
      taxon_group: string;
      url: string;
    }[]>`
      SELECT id, repository, accession, title, organism, taxon_group, url
      FROM evobio_data_resources
      ORDER BY first_seen_at DESC
      LIMIT 30`,
    sql<{
      article_id: string;
      title: string;
      journal: string | null;
      taxon_group: string;
      summary: string | null;
      relevance_score: number;
    }[]>`
      SELECT
        r.article_id,
        p.title,
        m.journal,
        coalesce((SELECT t.taxon_group FROM evobio_article_topics t WHERE t.article_id = r.article_id AND t.taxon_group <> 'other' LIMIT 1), 'other') AS taxon_group,
        p.summary,
        r.relevance_score
      FROM evobio_research_relevance r
      JOIN publications p ON p.article_id = r.article_id
      LEFT JOIN evobio_paper_metadata m ON m.article_id = r.article_id
      WHERE p.visibility = 'public'
        AND r.relevance_score >= 55
      ORDER BY p.timeline_at DESC NULLS LAST
      LIMIT 80`,
  ]);
  const items = buildCrossSpeciesMatches(
    dsRows.map((d) => ({
      id: d.id,
      repository: d.repository,
      accession: d.accession,
      title: d.title,
      organism: d.organism,
      taxonGroup: d.taxon_group,
      url: d.url,
    })),
    paperRows.map((p) => ({
      articleId: p.article_id,
      title: p.title,
      journal: p.journal,
      taxonGroup: p.taxon_group,
      text: p.summary ?? "",
      relevanceScore: p.relevance_score,
    })),
    limit,
  );
  return { items };
}

const GrantSynthesisSchema = z.object({
  consensus: z.string().max(1000).catch(""),
  gapsAndContradictions: z.array(z.string().max(400)).max(6).catch([]),
  transferableMethods: z.array(z.string().max(400)).max(6).catch([]),
  grantQuestions: z.array(z.object({
    question: z.string().max(300).catch(""),
    hypothesis: z.string().max(400).catch(""),
    designIdea: z.string().max(500).catch(""),
  })).max(3).catch([]),
});

export async function synthesizeResearchGaps(input: {
  mode: "deterministic" | "llm";
  sourceType: "bookmark_tag" | "trend_topic" | "bookmark_ids" | "industry_topic";
  sourceValue?: string;
  articleIds?: string[];
  limit?: number;
}): Promise<SynthesisResponse> {
  const safeLimit = Math.max(1, Math.min(input.limit ?? 15, 25));
  const value = (input.sourceValue ?? "").trim();
  const pickedIds = (input.articleIds ?? []).map((s) => s.trim()).filter(Boolean).slice(0, 25);
  let rows: Array<{
    article_id: string;
    title: string;
    journal: string | null;
    published_at: Date | string | null;
    doi: string | null;
    url: string | null;
    summary: string | null;
    scientific_score: number | null;
    relevance_score: number | null;
    insights: Record<string, unknown> | null;
  }> = [];
  let sourceLabel = value;

  if (input.sourceType === "bookmark_ids" && pickedIds.length > 0) {
    sourceLabel = `勾选收藏（${pickedIds.length} 篇）`;
    rows = await sql`
      SELECT
        b.article_id,
        coalesce(p.title, b.title) AS title,
        m.journal,
        coalesce(p.timeline_at::text, b.published_at) AS published_at,
        m.doi,
        coalesce(a.url, p.url) AS url,
        coalesce(p.summary, b.summary) AS summary,
        r.scientific_score,
        r.relevance_score,
        m.insights
      FROM evobio_bookmarks b
      LEFT JOIN articles a ON a.id = b.article_id
      LEFT JOIN publications p ON p.article_id = b.article_id
      LEFT JOIN evobio_paper_metadata m ON m.article_id = b.article_id
      LEFT JOIN evobio_research_relevance r ON r.article_id = b.article_id
      WHERE b.article_id = ANY(${pickedIds})
      ORDER BY b.saved_at DESC
      LIMIT ${safeLimit}`;
  } else if (input.sourceType === "bookmark_tag") {
    sourceLabel = value === "__all__" ? "全部收藏文献" : `收藏标签 #${value}`;
    rows = await sql`
      SELECT
        b.article_id,
        coalesce(p.title, b.title) AS title,
        m.journal,
        coalesce(p.timeline_at::text, b.published_at) AS published_at,
        m.doi,
        coalesce(a.url, p.url) AS url,
        coalesce(p.summary, b.summary) AS summary,
        r.scientific_score,
        r.relevance_score,
        m.insights
      FROM evobio_bookmarks b
      LEFT JOIN articles a ON a.id = b.article_id
      LEFT JOIN publications p ON p.article_id = b.article_id
      LEFT JOIN evobio_paper_metadata m ON m.article_id = b.article_id
      LEFT JOIN evobio_research_relevance r ON r.article_id = b.article_id
      WHERE ${value === "__all__" ? sql`true` : sql`${value} = ANY(b.tags)`}
      ORDER BY b.saved_at DESC
      LIMIT ${safeLimit}`;
  } else if (input.sourceType === "industry_topic") {
    const topic = findTopic(value);
    if (!topic) {
      return {
        ok: false,
        mode: "deterministic",
        paperCount: 0,
        title: "研究空白与基金选题合成",
        markdown: "",
        tokensUsed: 0,
        error: `未找到主题：${value}`,
      };
    }
    sourceLabel = `主题专题：${topic.name}`;
    const now = new Date();
    const pattern = topic.pattern === null ? sql`NULL::text` : sql`${topic.pattern}::text`;
    rows = await sql`
      SELECT
        p.article_id,
        p.title,
        m.journal,
        p.timeline_at::text AS published_at,
        m.doi,
        p.url,
        p.summary,
        r.scientific_score,
        r.relevance_score,
        m.insights
      FROM publications p
      LEFT JOIN evobio_paper_metadata m ON m.article_id = p.article_id
      LEFT JOIN evobio_research_relevance r ON r.article_id = p.article_id
      WHERE ${listedCondition(now)}
        AND p.tags && ${topic.tags}::text[]
        AND (${pattern} IS NULL OR p.title ~* ${pattern} OR coalesce(p.original_title, '') ~* ${pattern}
          OR (SELECT count(*) FROM unnest(p.tags) AS e(tag) WHERE e.tag LIKE 'entity:%') = 1)
      ORDER BY coalesce(r.scientific_score, p.score, 0) DESC, p.timeline_at DESC NULLS LAST
      LIMIT ${safeLimit}`;
  } else {
    const [topic] = await sql<{ name: string }[]>`SELECT name FROM evobio_research_topics WHERE slug = ${value} LIMIT 1`;
    sourceLabel = `科研趋势主题：${topic?.name ?? value}`;
    rows = await sql`
      SELECT
        t.article_id,
        p.title,
        m.journal,
        p.timeline_at::text AS published_at,
        m.doi,
        p.url,
        p.summary,
        r.scientific_score,
        r.relevance_score,
        m.insights
      FROM evobio_article_topics t
      JOIN publications p ON p.article_id = t.article_id
      LEFT JOIN evobio_paper_metadata m ON m.article_id = t.article_id
      LEFT JOIN evobio_research_relevance r ON r.article_id = t.article_id
      WHERE t.topic_slug = ${value} AND p.visibility = 'public'
      ORDER BY coalesce(r.relevance_score, 0) DESC, p.timeline_at DESC NULLS LAST
      LIMIT ${safeLimit}`;
  }

  const papers: SynthesisPaperDoc[] = rows.map((r) => ({
    articleId: r.article_id,
    title: r.title,
    journal: r.journal,
    publishedAt: r.published_at ? String(r.published_at) : null,
    doi: r.doi,
    url: r.url,
    summary: r.summary,
    scientificScore: r.scientific_score,
    relevanceScore: r.relevance_score,
    insights: r.insights,
  }));

  const title = `研究空白与基金选题合成：${sourceLabel}`;
  const fallbackMd = buildDeterministicSynthesisMarkdown({ title, sourceLabel, papers });

  if (input.mode === "deterministic" || papers.length === 0) {
    return {
      ok: true,
      mode: "deterministic",
      paperCount: papers.length,
      title,
      markdown: fallbackMd,
      tokensUsed: 0,
    };
  }
  if (process.env.MODEL_CALLS_ENABLED !== "true") {
    return {
      ok: false,
      mode: "deterministic",
      paperCount: papers.length,
      title,
      markdown: fallbackMd,
      tokensUsed: 0,
      error: "MODEL_CALLS_ENABLED 未开启，已回退为零 Token 结构化合成。",
    };
  }

  const paperDigest = papers.map((p, idx) => {
    const coreQ = typeof p.insights?.coreQuestion === "string" ? p.insights.coreQuestion : "";
    const boundary = typeof p.insights?.evidenceBoundary === "string" ? p.insights.evidenceBoundary : "";
    const openQ = typeof p.insights?.openQuestions === "string" ? p.insights.openQuestions : "";
    return [
      `[${idx + 1}] ${p.title} (${p.journal ?? "unknown"}, ${p.publishedAt?.slice(0, 10) ?? "n.d."})`,
      coreQ ? `  科学问题: ${coreQ}` : (p.summary ? `  摘要: ${p.summary.slice(0, 260)}` : ""),
      boundary ? `  证据边界: ${boundary}` : "",
      openQ ? `  后续问题: ${openQ}` : "",
    ].filter(Boolean).join("\n");
  }).join("\n\n");

  const route = await modelRoute("research_insights");
  const subjectKey = input.sourceType === "bookmark_ids"
    ? createHash("sha256").update([...pickedIds].sort().join(",")).digest("hex").slice(0, 12)
    : value;
  const runSynthesisCall = () =>
    chatJson({
      ...route,
      purpose: "grant_synthesis",
      subject: `evobio:synthesis:${input.sourceType}:${subjectKey}:${papers.length}`,
      promptVersion: "grant-synthesis-v1",
      system: "你是一名进化生物学与比较基因组学基金评审专家。请严格依据给定文献列表（不得虚构原文未提及的实验或结论），用简洁严谨的中文输出 JSON：{consensus, gapsAndContradictions[], transferableMethods[], grantQuestions:[{question,hypothesis,designIdea}]}，重点凝练 3 个适合青年/面上基金的可验证科学问题与研究设计。",
      user: `【研究范围】${sourceLabel}\n【纳入文献共 ${papers.length} 篇】\n\n${paperDigest}`,
      schema: GrantSynthesisSchema,
      temperature: 0.3,
      maxTokens: 2000,
      timeoutMs: 55_000,
    });
  const formatSynthesisError = (err: unknown): string => {
    if (err instanceof ReceiptBusyError) return "当前合成任务正在执行中，请稍等片刻后重试。";
    if (err instanceof BudgetExceededError) return "当前模型调用已触及预算上限，可在 /console 调高预算后重试。";
    return err instanceof Error ? err.message.slice(0, 220) : String(err);
  };
  let res: Awaited<ReturnType<typeof runSynthesisCall>>;
  try {
    res = await runSynthesisCall();
  } catch (err) {
    const stuckId = err instanceof ReceiptUnknownError
      ? err.receiptId
      : err instanceof Error
        ? (() => {
            const m = /Receipt (\d+) has an unknown outcome/.exec(err.message);
            return m ? Number.parseInt(m[1]!, 10) : null;
          })()
        : null;
    if (stuckId !== null) {
      await releaseUnknownReceipt(sql, stuckId, "released by manual grant synthesis retry");
      try {
        res = await runSynthesisCall();
      } catch (retryErr) {
        return {
          ok: false,
          mode: "llm",
          paperCount: papers.length,
          title,
          markdown: fallbackMd,
          tokensUsed: 0,
          error: formatSynthesisError(retryErr),
        };
      }
    } else {
      return {
        ok: false,
        mode: "llm",
        paperCount: papers.length,
        title,
        markdown: fallbackMd,
        tokensUsed: 0,
        error: formatSynthesisError(err),
      };
    }
  }
  await completeReceipt(sql, res.receiptId);

  const d = res.data;
  const aiLines = [
    `# ${title}`,
    "",
    `> 来源范围：${sourceLabel} · 纳入论文：**${papers.length} 篇** · 模式：AI 深度立项合成`,
    "",
    "## 一、领域当前共识",
    "",
    d.consensus || "（待补充）",
    "",
    "## 二、证据缺口与待澄清矛盾",
    "",
    ...d.gapsAndContradictions.map((x) => `- ${x}`),
    "",
    "## 三、可迁移的方法学与研究思路",
    "",
    ...d.transferableMethods.map((x) => `- ${x}`),
    "",
    "## 四、基金科学问题与假说草案（3 个候选）",
    "",
    ...d.grantQuestions.flatMap((q, i) => [
      `### 候选 ${i + 1}：${q.question}`,
      `- **科学假说**：${q.hypothesis}`,
      `- **研究设计思路**：${q.designIdea}`,
      "",
    ]),
    "---",
    "",
    "## 附录：纳入文献明细",
    "",
    ...papers.map((p, i) => `${i + 1}. **${p.title}**${p.journal ? ` · *${p.journal}*` : ""}${p.doi ? ` · DOI: ${p.doi}` : ""}`),
  ];
  const usage = res.usage as { prompt_tokens?: number; completion_tokens?: number } | null;
  const tokensUsed = Number(usage?.prompt_tokens ?? 0) + Number(usage?.completion_tokens ?? 0);

  return {
    ok: true,
    mode: "llm",
    paperCount: papers.length,
    title,
    markdown: `${aiLines.join("\n")}\n`,
    tokensUsed: Number.isFinite(tokensUsed) ? tokensUsed : 0,
  };
}
