// WeChat daily digest 2.0 pusher for EvoBioRadar (WeCom webhook / ServerChan / PushPlus).
// Rolling 14-day deduplication ledger, archived/noise exclusion, genuine 7d release filtering,
// workspace & calendar deadline alerts, PI new works, preprint upgrades, and preview mode.
import { readFile } from "node:fs/promises";
import path from "node:path";
import { config } from "@aihot/backend/config";
import { sql } from "@aihot/backend/db";
import { guardedFetch } from "@aihot/backend/lib/http-fetch";
import { beijingDate, beijingParts } from "@aihot/contracts/time";
import type { LabWorkItem, WechatDigestPreviewResponse } from "../shared/types.ts";
import { atomicWriteText } from "./atomic-file.ts";
import { computeDaysLeft } from "./calendar-math.ts";
import { queryTrends } from "./queries.ts";
import {
  buildWechatChannelRequest,
  buildWechatDigestMarkdown,
  detectWechatChannel,
  type WechatChannel,
  type WechatDigestInput,
} from "./wechat-format.ts";
import { queryActiveProjectMatchesForWechat, queryCalendarOverview } from "./workspace.ts";

interface PushState {
  lastPushedDate: string | null;
  lastChannel: WechatChannel | null;
  lastPushedAt: string | null;
  pushedItems: Record<string, string>;
}

const DEDUPE_RETENTION_DAYS = 14;

function stateFilePath(): string {
  return path.join(config.dataDir, "evobio-wechat-push-state.json");
}

function prunePushedItems(raw: unknown, today: string): Record<string, string> {
  if (!raw || typeof raw !== "object") return {};
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof v !== "string") continue;
    const ageDays = -computeDaysLeft(v, today);
    if (ageDays <= DEDUPE_RETENTION_DAYS) {
      out[k] = v;
    }
  }
  return out;
}

async function readPushState(today?: string): Promise<PushState> {
  try {
    const raw = await readFile(stateFilePath(), "utf8");
    const parsed = JSON.parse(raw) as Partial<PushState>;
    const refDate = today ?? beijingDate(new Date().toISOString());
    return {
      lastPushedDate: typeof parsed.lastPushedDate === "string" ? parsed.lastPushedDate : null,
      lastChannel: parsed.lastChannel ?? null,
      lastPushedAt: typeof parsed.lastPushedAt === "string" ? parsed.lastPushedAt : null,
      pushedItems: prunePushedItems(parsed.pushedItems, refDate),
    };
  } catch {
    return { lastPushedDate: null, lastChannel: null, lastPushedAt: null, pushedItems: {} };
  }
}

async function writePushState(next: PushState): Promise<void> {
  await atomicWriteText(stateFilePath(), `${JSON.stringify(next, null, 2)}\n`);
}

export function isWechatPushConfigured(): boolean {
  return detectWechatChannel(process.env) !== null;
}

export async function getWechatPushStatus(): Promise<{
  configured: boolean;
  channel: WechatChannel | null;
  lastPushedDate: string | null;
  lastPushedAt: string | null;
}> {
  const channel = detectWechatChannel(process.env);
  const state = await readPushState();
  return {
    configured: channel !== null,
    channel,
    lastPushedDate: state.lastPushedDate,
    lastPushedAt: state.lastPushedAt,
  };
}

function sanitizePushError(err: unknown): string {
  let msg = err instanceof Error ? err.message : String(err);
  for (const key of ["WECHAT_WEBHOOK_URL", "WECHAT_SERVERCHAN_SENDKEY", "WECHAT_PUSHPLUS_TOKEN"] as const) {
    const val = process.env[key]?.trim();
    if (val && val.length >= 6) msg = msg.replaceAll(val, "[redacted]");
  }
  return msg.slice(0, 300);
}

const CATEGORY_SHORT_LABEL: Record<string, string> = {
  paper: "论文",
  grant: "基金",
  meeting: "会议/组会",
  experiment: "实验/测序",
  reminder: "待办",
};

async function composeDailyDigestPayload(opts: {
  now: Date;
  date: string;
  channel: WechatChannel | null;
  pushedSet: ReadonlySet<string>;
  includeWeekly?: boolean;
}): Promise<{
  title: string;
  markdown: string;
  newKeys: string[];
  wouldSkipQuietDay: boolean;
  counts: WechatDigestPreviewResponse["counts"];
}> {
  const base = config.siteUrl.replace(/\/+$/, "");
  const newKeys: string[] = [];
  const currentYear = Number(opts.date.slice(0, 4)) || new Date().getUTCFullYear();
  const isMonday = opts.includeWeekly === true || beijingParts(opts.now.getTime()).weekday === 1;

  // 1. Workspace & Calendar deadlines (overdue <= 3d or due within 14d)
  const cal = await queryCalendarOverview({ now: opts.now });
  const deadlines = cal.events
    .filter((e) => !e.done && e.daysLeft >= -3 && e.daysLeft <= 14)
    .slice(0, 4)
    .map((e) => ({
      title: e.title,
      dueDate: e.rawDateLabel,
      daysLeft: e.daysLeft,
      kindLabel: CATEGORY_SHORT_LABEL[e.category] ?? "节点",
      subtitle: e.subtitle ?? null,
      url: e.href ? `${base}${e.href}` : `${base}/`,
    }));

  // 2. Focal PI recent works (synced in 48h, current year) + Preprint-to-Published upgrades (7d)
  const [labRows, upgradeRows] = await Promise.all([
    sql<{ slug: string; pi_name: string; recent_works: LabWorkItem[] | null }[]>`
      SELECT l.slug, l.pi_name, l.recent_works
      FROM evobio_focal_labs l
      WHERE l.sync_status <> 'hidden'
        AND l.synced_at >= now() - interval '48 hours'
        AND NOT EXISTS (
          SELECT 1 FROM evobio_archive_entries ae
          WHERE ae.entity_type = 'lab' AND ae.entity_id = l.slug AND ae.restored_at IS NULL
        )
      ORDER BY l.synced_at DESC
      LIMIT 20`.catch(() => []),
    sql<{
      article_id: string;
      pub_title: string;
      raw_title: string;
      journal: string | null;
      is_starred: boolean;
    }[]>`
      SELECT
        p.article_id,
        p.title AS pub_title,
        a.title AS raw_title,
        m.journal,
        (b.article_id IS NOT NULL) AS is_starred
      FROM evobio_paper_metadata m
      JOIN publications p ON p.article_id = m.article_id
      JOIN articles a ON a.id = m.article_id
      LEFT JOIN evobio_bookmarks b ON b.article_id = m.article_id AND b.archived_at IS NULL
      WHERE m.version_status = 'preprint_and_published'
        AND m.updated_at >= now() - interval '7 days'
        AND NOT EXISTS (
          SELECT 1 FROM evobio_reading_feedback rf
          WHERE rf.article_id = m.article_id AND rf.label IN ('neutral', 'noise')
        )
      ORDER BY (b.article_id IS NOT NULL) DESC, m.updated_at DESC
      LIMIT 6`.catch(() => []),
  ]);

  const piAndUpgrades: NonNullable<WechatDigestInput["piAndUpgrades"]> = [];
  for (const u of upgradeRows) {
    const key = `ver:${u.article_id}`;
    if (opts.pushedSet.has(key)) continue;
    piAndUpgrades.push({
      kind: "version_upgrade",
      title: u.raw_title,
      titleZh: u.pub_title !== u.raw_title ? u.pub_title : null,
      detail: `${u.is_starred ? "收藏论文转正 · " : ""}${u.journal || "正式发表"}`,
      url: `${base}/items/${encodeURIComponent(u.article_id)}`,
    });
    newKeys.push(key);
    if (piAndUpgrades.length >= 2) break;
  }
  for (const l of labRows) {
    const topWork = (Array.isArray(l.recent_works) ? l.recent_works : []).find(
      (w) => (w.year ?? 0) >= currentYear && w.title,
    );
    if (!topWork) continue;
    const wId = (topWork.doi ?? topWork.id ?? topWork.title.slice(0, 40)).toLowerCase();
    const key = `pi:${l.slug}:${wId}`;
    if (opts.pushedSet.has(key)) continue;
    const workTitleZh = (topWork as LabWorkItem & { titleZh?: string | null }).titleZh ?? null;
    piAndUpgrades.push({
      kind: "pi_work",
      title: topWork.title,
      titleZh: workTitleZh,
      detail: `${l.pi_name}${topWork.journal ? ` · ${topWork.journal}` : ""}`,
      url: `${base}/labs?lab=${encodeURIComponent(l.slug)}`,
    });
    newKeys.push(key);
    if (piAndUpgrades.length >= 4) break;
  }

  // 3. Fresh must-read selected papers (strictly last 36 hours, deduplicated, excluding archived & noise)
  const mustReadCandidates = await sql<{
    article_id: string;
    pub_title: string;
    raw_title: string;
    source_name: string;
    journal: string | null;
    score: number | string | null;
    relevance_score: number | string | null;
    reason: string | null;
  }[]>`
    SELECT
      p.article_id,
      p.title AS pub_title,
      a.title AS raw_title,
      s.name AS source_name,
      m.journal,
      p.score,
      r.relevance_score,
      p.reason
    FROM publications p
    JOIN articles a ON a.id = p.article_id
    JOIN sources s ON s.id = p.source_id
    LEFT JOIN evobio_paper_metadata m ON m.article_id = p.article_id
    LEFT JOIN evobio_research_relevance r ON r.article_id = p.article_id
    WHERE p.visibility = 'public'
      AND p.selected = true
      AND p.timeline_at >= now() - interval '36 hours'
      AND NOT EXISTS (
        SELECT 1 FROM evobio_reading_feedback rf
        WHERE rf.article_id = p.article_id AND rf.label IN ('neutral', 'noise')
      )
      AND NOT EXISTS (
        SELECT 1 FROM evobio_archive_entries ae
        WHERE ae.entity_type = 'paper' AND ae.entity_id = p.article_id AND ae.restored_at IS NULL
      )
    ORDER BY
      (coalesce(p.score, 0) * 0.65 + coalesce(r.relevance_score, 0) * 0.35) DESC,
      p.timeline_at DESC NULLS LAST
    LIMIT 15`;

  const mustRead: WechatDigestInput["mustRead"] = [];
  for (const r of mustReadCandidates) {
    const key = `paper:${r.article_id}`;
    if (opts.pushedSet.has(key)) continue;
    const hasDistinctZh = r.pub_title.trim() !== r.raw_title.trim() && /[\u4e00-\u9fff]/.test(r.pub_title);
    mustRead.push({
      id: r.article_id,
      title: r.raw_title,
      titleZh: hasDistinctZh ? r.pub_title : null,
      sourceName: r.source_name,
      journal: r.journal,
      score: r.score === null || r.score === undefined ? null : Number(r.score),
      relevanceScore: r.relevance_score === null || r.relevance_score === undefined ? null : Number(r.relevance_score),
      reason: r.reason,
    });
    newKeys.push(key);
    if (mustRead.length >= 5) break;
  }

  // 4. Hot news & Google Scholar alerts (last 24 hours)
  const hotCandidates = await sql<{
    id: string;
    feed_name: string;
    title: string;
    title_zh: string | null;
    feedback_label: string | null;
    tag_count: number;
  }[]>`
    SELECT
      h.id,
      h.feed_name,
      h.title,
      h.title_zh,
      h.feedback_label,
      coalesce(array_length(h.matched_tags, 1), 0) AS tag_count
    FROM evobio_hot_items h
    WHERE GREATEST(h.published_at, h.fetched_at) >= now() - interval '24 hours'
      AND coalesce(h.feedback_label, '') NOT IN ('neutral', 'noise')
      AND NOT EXISTS (
        SELECT 1 FROM evobio_archive_entries ae
        WHERE ae.entity_type = 'hot' AND ae.entity_id = h.id AND ae.restored_at IS NULL
      )
    ORDER BY
      CASE coalesce(h.feedback_label, '') WHEN 'must_read' THEN 1 WHEN 'useful' THEN 2 ELSE 3 END,
      coalesce(array_length(h.matched_tags, 1), 0) DESC,
      h.published_at DESC
    LIMIT 12`.catch(() => []);

  const hotAlerts: NonNullable<WechatDigestInput["hotAlerts"]> = [];
  for (const h of hotCandidates) {
    const key = `hot:${h.id}`;
    if (opts.pushedSet.has(key)) continue;
    hotAlerts.push({
      id: h.id,
      title: h.title,
      titleZh: h.title_zh,
      feedName: h.feed_name,
      url: `${base}/hot`,
    });
    newKeys.push(key);
    if (hotAlerts.length >= 3) break;
  }

  // 5. Genuine Software releases & New Datasets (strictly within last 7 days!)
  const [freshSoftRows, freshDataRows] = await Promise.all([
    sql<{
      slug: string;
      name: string;
      latest_version: string;
      repo: string | null;
      homepage: string | null;
    }[]>`
      SELECT s.slug, s.name, s.latest_version, s.repo, s.homepage
      FROM evobio_software_packages s
      WHERE s.watched = true
        AND s.latest_version IS NOT NULL
        AND s.latest_release_at >= now() - interval '7 days'
        AND NOT EXISTS (
          SELECT 1 FROM evobio_archive_entries ae
          WHERE ae.entity_type = 'software' AND ae.entity_id = s.slug AND ae.restored_at IS NULL
        )
      ORDER BY s.latest_release_at DESC
      LIMIT 8`.catch(() => []),
    sql<{
      id: string;
      accession: string | null;
      repository: string;
      title: string;
      title_zh: string | null;
      url: string;
    }[]>`
      SELECT
        d.id,
        d.accession,
        d.repository,
        d.title,
        NULL::text AS title_zh,
        d.url
      FROM evobio_data_resources d
      WHERE GREATEST(coalesce(d.published_at, d.first_seen_at), d.first_seen_at) >= now() - interval '7 days'
        AND NOT EXISTS (
          SELECT 1 FROM evobio_archive_entries ae
          WHERE ae.entity_type = 'dataset' AND ae.entity_id = d.id AND ae.restored_at IS NULL
        )
      ORDER BY coalesce(d.published_at, d.first_seen_at) DESC
      LIMIT 6`.catch(() => []),
  ]);

  const updates: WechatDigestInput["updates"] = [];
  for (const s of freshSoftRows) {
    const key = `soft:${s.slug}@${s.latest_version}`;
    if (opts.pushedSet.has(key)) continue;
    updates.push({
      kind: "software",
      title: s.name,
      detail: s.latest_version,
      url: s.repo ? `https://github.com/${s.repo}/releases` : s.homepage,
    });
    newKeys.push(key);
    if (updates.length >= 3) break;
  }
  for (const d of freshDataRows) {
    const key = `data:${d.id}`;
    if (opts.pushedSet.has(key)) continue;
    updates.push({
      kind: "dataset",
      title: d.accession || d.repository,
      detail: (d.title_zh || d.title || "").slice(0, 56),
      url: d.url,
    });
    newKeys.push(key);
    if (updates.length >= 5) break;
  }

  // 6. Active workspace project radar matches (36h, deduplicated)
  const rawProjectMatches = await queryActiveProjectMatchesForWechat(4).catch(() => []);
  const myResearch: WechatDigestInput["myResearch"] = [];
  for (const pm of rawProjectMatches) {
    const key = `myproj:${pm.id}`;
    if (opts.pushedSet.has(key)) continue;
    myResearch.push(pm);
    newKeys.push(key);
    if (myResearch.length >= 4) break;
  }

  // 7. Monday-only rising trends & 7d token usage recap
  let risingTrends: WechatDigestInput["risingTrends"] = [];
  let weeklySummary: WechatDigestInput["weeklySummary"] = null;
  if (isMonday) {
    const [trendRes, [tokRow]] = await Promise.all([
      queryTrends({ status: "surging", limit: 3 }),
      sql<{ calls: number; tokens: number }[]>`
        SELECT
          count(*)::int AS calls,
          coalesce(sum(coalesce((a.usage->>'total_tokens')::bigint, 0)), 0)::bigint AS tokens
        FROM receipt_attempts a
        WHERE a.origin = 'live'
          AND a.started_at >= now() - interval '7 days'`.catch(() => [{ calls: 0, tokens: 0 }]),
    ]);
    risingTrends = trendRes.items.slice(0, 3).map((t) => ({
      name: t.name,
      count30d: t.count30d,
      growthRate: Number(t.growthGAdj ?? t.growthG ?? 0),
      status: t.status,
    }));
    weeklySummary = {
      calls7d: Number(tokRow?.calls ?? 0),
      tokens7d: Number(tokRow?.tokens ?? 0),
    };
  }

  const counts: WechatDigestPreviewResponse["counts"] = {
    deadlines: deadlines.length,
    piAndUpgrades: piAndUpgrades.length,
    mustRead: mustRead.length,
    hotAlerts: hotAlerts.length,
    updates: updates.length,
    risingTrends: risingTrends.length,
  };

  const wouldSkipQuietDay =
    counts.deadlines === 0
    && counts.piAndUpgrades === 0
    && counts.mustRead === 0
    && myResearch.length === 0
    && counts.hotAlerts === 0
    && counts.updates === 0
    && counts.risingTrends === 0;

  const markdown = buildWechatDigestMarkdown({
    date: opts.date,
    siteUrl: config.siteUrl,
    channel: opts.channel,
    deadlines,
    piAndUpgrades,
    mustRead,
    myResearch,
    hotAlerts,
    updates,
    risingTrends,
    weeklySummary,
  });

  return {
    title: `EvoBioRadar 科研早报 · ${opts.date}`,
    markdown,
    newKeys,
    wouldSkipQuietDay,
    counts,
  };
}

export async function previewWechatDailyDigest(opts: {
  now?: Date;
  includeWeekly?: boolean;
} = {}): Promise<WechatDigestPreviewResponse> {
  const now = opts.now ?? new Date();
  const date = beijingDate(now.toISOString());
  const channel = detectWechatChannel(process.env);
  const state = await readPushState(date);
  const payload = await composeDailyDigestPayload({
    now,
    date,
    channel,
    pushedSet: new Set(Object.keys(state.pushedItems)),
    includeWeekly: opts.includeWeekly,
  });
  return {
    ok: true,
    date,
    channel,
    title: payload.title,
    markdown: payload.markdown,
    byteLength: Buffer.byteLength(payload.markdown, "utf8"),
    wouldSkipQuietDay: payload.wouldSkipQuietDay,
    counts: payload.counts,
  };
}

export async function sendWechatDailyDigest(opts: { force?: boolean; now?: Date } = {}): Promise<{
  ok: boolean;
  skipped?: string;
  channel: WechatChannel | null;
  date: string;
  status?: number;
  detail?: string;
  stage?: string;
  error?: string;
}> {
  const now = opts.now ?? new Date();
  const date = beijingDate(now.toISOString());
  const channel = detectWechatChannel(process.env);
  if (!channel) {
    return { ok: false, skipped: "not_configured", channel: null, date };
  }
  const state = await readPushState(date);
  if (!opts.force && state.lastPushedDate === date) {
    return { ok: true, skipped: "already_sent_today", channel, date };
  }

  let payload: Awaited<ReturnType<typeof composeDailyDigestPayload>>;
  try {
    payload = await composeDailyDigestPayload({
      now,
      date,
      channel,
      pushedSet: opts.force ? new Set<string>() : new Set(Object.keys(state.pushedItems)),
    });
  } catch (err) {
    return { ok: false, channel, date, stage: "build_digest", error: sanitizePushError(err) };
  }

  if (!opts.force && payload.wouldSkipQuietDay) {
    return { ok: true, skipped: "quiet_day_no_updates", channel, date };
  }

  try {
    const req = buildWechatChannelRequest(channel, process.env, payload.title, payload.markdown);
    const res = await guardedFetch(req.url, {
      method: "POST",
      headers: req.headers,
      body: req.body,
      route: "direct-first",
      timeoutMs: 15_000,
      maxBytes: 64 * 1024,
    });

    const text = res.text().slice(0, 300);
    const ok = res.status >= 200 && res.status < 300 && !/"(?:errcode|code)"\s*:\s*(?!0\b|200\b)\d+/.test(text);
    if (ok) {
      const nextPushed = prunePushedItems({ ...state.pushedItems }, date);
      for (const k of payload.newKeys) {
        nextPushed[k] = date;
      }
      await writePushState({
        lastPushedDate: date,
        lastChannel: channel,
        lastPushedAt: now.toISOString(),
        pushedItems: nextPushed,
      });
    }
    return { ok, channel, date, status: res.status, detail: text };
  } catch (err) {
    return { ok: false, channel, date, stage: "send_request", error: sanitizePushError(err) };
  }
}
