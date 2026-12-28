// WeChat daily digest pusher for EvoBioRadar (WeCom webhook / ServerChan / PushPlus).
// Uses guardedFetch with route: "direct" (never bare fetch) and deduplicates per Beijing date on disk.
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { config } from "@aihot/backend/config";
import { sql } from "@aihot/backend/db";
import { guardedFetch } from "@aihot/backend/lib/http-fetch";
import { beijingDate } from "@aihot/contracts/time";
import { queryDataResources, queryMyResearch, querySoftware, queryTrends } from "./queries.ts";
import {
  buildWechatChannelRequest,
  buildWechatDigestMarkdown,
  detectWechatChannel,
  type WechatChannel,
} from "./wechat-format.ts";

interface PushState {
  lastPushedDate: string | null;
  lastChannel: WechatChannel | null;
  lastPushedAt: string | null;
}

function stateFilePath(): string {
  return path.join(config.dataDir, "evobio-wechat-push-state.json");
}

async function readPushState(): Promise<PushState> {
  try {
    const raw = await readFile(stateFilePath(), "utf8");
    const parsed = JSON.parse(raw) as Partial<PushState>;
    return {
      lastPushedDate: typeof parsed.lastPushedDate === "string" ? parsed.lastPushedDate : null,
      lastChannel: parsed.lastChannel ?? null,
      lastPushedAt: typeof parsed.lastPushedAt === "string" ? parsed.lastPushedAt : null,
    };
  } catch {
    return { lastPushedDate: null, lastChannel: null, lastPushedAt: null };
  }
}

async function writePushState(next: PushState): Promise<void> {
  const file = stateFilePath();
  await mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  await writeFile(tmp, `${JSON.stringify(next, null, 2)}\n`, "utf8");
  await rename(tmp, file);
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
  const state = await readPushState();
  if (!opts.force && state.lastPushedDate === date) {
    return { ok: true, skipped: "already_sent_today", channel, date };
  }

  let markdown: string;
  try {
    const mustReadRows = await sql<{
      article_id: string;
      title: string;
      source_name: string;
      journal: string | null;
      score: number | string | null;
      reason: string | null;
    }[]>`
      SELECT p.article_id, p.title, s.name AS source_name, m.journal, p.score, p.reason
      FROM publications p
      JOIN sources s ON s.id = p.source_id
      LEFT JOIN evobio_paper_metadata m ON m.article_id = p.article_id
      WHERE p.visibility = 'public'
        AND p.selected = true
      ORDER BY p.timeline_at DESC NULLS LAST, p.score DESC NULLS LAST
      LIMIT 5`;

    const [myRes, softRes, dataRes, trendRes] = await Promise.all([
      queryMyResearch({ limit: 4 }),
      querySoftware({ mode: "watched", limit: 3 }),
      queryDataResources({ limit: 2 }),
      queryTrends({ status: "surging", limit: 4 }),
    ]);

    const updates: Array<{ kind: "software" | "dataset"; title: string; detail: string; url?: string | null }> = [];
    for (const s of softRes.items) {
      if (!s.latestVersion) continue;
      updates.push({
        kind: "software",
        title: s.name,
        detail: s.latestVersion,
        url: s.repo ? `https://github.com/${s.repo}/releases` : s.homepage,
      });
    }
    for (const d of dataRes.items) {
      updates.push({
        kind: "dataset",
        title: d.accession || d.repository,
        detail: (d.title ?? "").slice(0, 50),
        url: d.url,
      });
    }

    markdown = buildWechatDigestMarkdown({
      date,
      siteUrl: config.siteUrl,
      mustRead: mustReadRows.map((r) => ({
        id: r.article_id,
        title: r.title,
        sourceName: r.source_name,
        journal: r.journal,
        score: r.score === null || r.score === undefined ? null : Number(r.score),
        reason: r.reason,
      })),
      myResearch: myRes.items.map((i) => ({
        id: i.articleId,
        title: i.title,
        relevanceScore: i.relevanceScore,
        strategy: i.strategy,
      })),
      updates: updates.slice(0, 5),
      risingTrends: trendRes.items.slice(0, 4).map((t) => ({
        name: t.name,
        count30d: t.count30d,
        growthRate: Number(t.growthGAdj ?? t.growthG ?? 0),
        status: t.status,
      })),
    });
  } catch (err) {
    return { ok: false, channel, date, stage: "build_digest", error: sanitizePushError(err) };
  }

  const title = `EvoBioRadar 科研早报 · ${date}`;
  try {
    const req = buildWechatChannelRequest(channel, process.env, title, markdown);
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
      await writePushState({ lastPushedDate: date, lastChannel: channel, lastPushedAt: now.toISOString() });
    }
    return { ok, channel, date, status: res.status, detail: text };
  } catch (err) {
    return { ok: false, channel, date, stage: "send_request", error: sanitizePushError(err) };
  }
}
