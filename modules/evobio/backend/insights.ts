// Generates structured 10-field research insights for selected papers/preprints.
// Uses chatJson + modelRoute outside any database transaction, respecting MODEL_CALLS_ENABLED.
import { z } from "zod";
import { modelCallsEnabled } from "@aihot/backend/config";
import { sql } from "@aihot/backend/db";
import { modelRoute } from "@aihot/backend/editorial/models";
import { promptText, promptVersion } from "@aihot/backend/editorial/prompts";
import { extractDoiFromRaw, extractDoiFromUrl, extractVenueFromRaw, isPreprintMaterial } from "@aihot/backend/lib/scholarly";
import { autoReleaseUnknownReceiptOnce } from "@aihot/backend/operations/recover";
import { chatJson, MODELS } from "@aihot/backend/providers/llm";
import {
  BudgetExceededError,
  completeReceipt,
  ProviderRejectedError,
  ReceiptBusyError,
  ReceiptUnknownError,
} from "@aihot/backend/providers/receipts";
import { shutdownSignal } from "@aihot/backend/lib/shutdown";
import type { ResearchInsights, VersionStatus } from "../shared/types.ts";
import { canReleaseUnknownReceipt } from "./auth-guard.ts";
import { titleFingerprint } from "./extractors.ts";

export const INSIGHTS_VERSION = promptVersion("research-insights");

const InsightsSchema = z.object({
  coreQuestion: z.string().max(500).catch(""),
  theoryBackground: z.string().max(800).catch(""),
  keyHypothesis: z.string().max(500).catch(""),
  studyDesign: z.string().max(800).catch(""),
  coreFindings: z.string().max(800).catch(""),
  innovation: z.string().max(500).catch(""),
  evidenceBoundary: z.string().max(600).catch(""),
  limitations: z.string().max(600).catch(""),
  methodTransfer: z.string().max(500).catch(""),
  openQuestions: z.string().max(600).catch(""),
  abstractOnly: z.boolean().catch(true),
});

interface PendingRow {
  article_id: string;
  revision: number;
  title: string;
  pub_title: string;
  body_text: string | null;
  excerpt: string | null;
  doi: string | null;
  journal: string | null;
  is_preprint: boolean;
  evidence_scope: string;
  oa_fulltext_excerpt: string | null;
  oa_sections_found: string[] | null;
}

export interface InsightsCostPolicy {
  enabled: boolean;
  minScore: number;
  minRelevance: number;
  maxAgeDays: number;
  dailyCap: number;
}

function clampEnvInt(name: string, fallback: number, min: number, max: number): number {
  const raw = process.env[name];
  if (!raw || raw.trim() === "") return fallback;
  const n = Number.parseInt(raw, 10);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

export function getInsightsPolicy(): InsightsCostPolicy {
  return {
    // Manual on-demand by default to save tokens; set EVOBIO_INSIGHTS_ENABLED=true to enable background auto-generation.
    enabled: process.env.EVOBIO_INSIGHTS_ENABLED === "true",
    minScore: clampEnvInt("EVOBIO_INSIGHTS_MIN_SCORE", 84, 0, 100),
    minRelevance: clampEnvInt("EVOBIO_INSIGHTS_MIN_RELEVANCE", 80, 0, 100),
    maxAgeDays: clampEnvInt("EVOBIO_INSIGHTS_MAX_AGE_DAYS", 14, 1, 365),
    dailyCap: clampEnvInt("EVOBIO_INSIGHTS_DAILY_CAP", 15, 0, 500),
  };
}

async function generateInsightsForRow(
  row: PendingRow,
  route: Awaited<ReturnType<typeof modelRoute>>,
  system: string,
  callOpts?: { timeoutMs?: number; maxTokens?: number; stream?: boolean; freshConnection?: boolean },
): Promise<ResearchInsights> {
  const hasOaFulltext = Boolean(row.oa_fulltext_excerpt && row.oa_fulltext_excerpt.trim().length >= 300);
  const hasFulltext = row.evidence_scope === "fulltext" || hasOaFulltext;
  const baseContent = (row.body_text ?? row.excerpt ?? "").slice(0, hasOaFulltext ? 3500 : 8000);
  const sectionsLabel = (row.oa_sections_found ?? []).join(" / ") || "Methods / Results";
  const user = [
    `【标题】${row.title}`,
    `【中文标题】${row.pub_title}`,
    row.doi ? `【DOI】${row.doi}` : null,
    row.journal ? `【期刊】${row.journal}` : null,
    `【文献状态】${row.is_preprint ? "预印本（未经同行评审）" : "期刊论文"}`,
    `【可用文本范围】${hasFulltext ? `较长正文 / OA 全文片段（${sectionsLabel}）` : "仅摘要/短文（请将 abstractOnly 设为 true）"}`,
    `【原文内容】\n${baseContent}`,
    hasOaFulltext ? `【Europe PMC OA 全文片段（${sectionsLabel}）】\n${row.oa_fulltext_excerpt!.slice(0, 5500)}` : null,
  ]
    .filter(Boolean)
    .join("\n\n");

  const res = await chatJson({
    ...route,
    purpose: "research_insights",
    subject: `evobio:insights:${row.article_id}@${row.revision}`,
    promptVersion: INSIGHTS_VERSION,
    system,
    user,
    schema: InsightsSchema,
    temperature: 0.2,
    maxTokens: callOpts?.maxTokens ?? 1600,
    timeoutMs: callOpts?.timeoutMs ?? 120_000,
    stream: callOpts?.stream,
    freshConnection: callOpts?.freshConnection,
  });

  const insights: ResearchInsights = {
    ...res.data,
    abstractOnly: !hasFulltext ? true : res.data.abstractOnly,
  };

  await sql.begin(async (tx) => {
    await tx`
      UPDATE evobio_paper_metadata
      SET insights = ${tx.json(insights as never)},
          insights_revision = ${row.revision},
          updated_at = now()
      WHERE article_id = ${row.article_id}`;
    await completeReceipt(tx, res.receiptId);
  });
  return insights;
}

function extractUnknownReceiptId(err: unknown): number | null {
  if (err instanceof ReceiptUnknownError) return err.receiptId;
  if (err instanceof Error) {
    const m = /Receipt (\d+) has an unknown outcome/.exec(err.message);
    if (m) return Number.parseInt(m[1]!, 10);
  }
  return null;
}

function extractTransportFailureCode(err: unknown): string | null {
  let cur: unknown = err;
  for (let depth = 0; depth < 5 && cur; depth++) {
    const code = typeof (cur as { code?: unknown }).code === "string" ? (cur as { code: string }).code : "";
    const name = typeof (cur as { name?: unknown }).name === "string" ? (cur as { name: string }).name : "";
    const msg = cur instanceof Error ? cur.message : String(cur);
    if (code && /^(?:UND_ERR_|ECONN|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|EHOSTUNREACH|ENETUNREACH|EPIPE|ERR_SSL)/i.test(code)) {
      return code;
    }
    if (name === "TimeoutError" || name === "AbortError") {
      return name;
    }
    if (/fetch failed|socket hang up|other side closed|network|timed? out/i.test(msg) && depth === 4) {
      return "NETWORK_ERROR";
    }
    cur = (cur as { cause?: unknown }).cause;
  }
  const topMsg = err instanceof Error ? err.message : String(err);
  if (/fetch failed|connect failed|socket hang up|timed? out/i.test(topMsg)) {
    return "FETCH_FAILED";
  }
  return null;
}

function isRetryableManualInsightError(err: unknown): boolean {
  if (err instanceof ProviderRejectedError) return err.retryable;
  return extractTransportFailureCode(err) !== null;
}

function isTlsResetBeforeHandshake(err: unknown): boolean {
  let cur: unknown = err;
  for (let depth = 0; depth < 5 && cur; depth++) {
    const msg = cur instanceof Error ? cur.message : String(cur);
    if (/before secure TLS connection was established|TLS handshake/i.test(msg)) return true;
    cur = (cur as { cause?: unknown }).cause;
  }
  return false;
}

function formatManualInsightError(err: unknown, modelHint?: string): string {
  if (err instanceof ReceiptBusyError) {
    return "该论文正在生成 10 字段拆解中，请稍等 15–30 秒后刷新查看。";
  }
  if (err instanceof BudgetExceededError) {
    return "当前模型调用已触及预算上限，可在 /console 调高预算后重试。";
  }
  const netCode = extractTransportFailureCode(err);
  if (netCode) {
    if (netCode === "ECONNRESET" && isTlsResetBeforeHandshake(err)) {
      return `模型接口在 TLS 握手前被重置（ECONNRESET${modelHint ? `，当前模型：${modelHint}` : ""}），通常是容器出网/代理或防火墙阻断 443 端口，已自动释放卡住收据。`;
    }
    return `模型接口连接波动或响应超时（${netCode}${modelHint ? `，当前模型：${modelHint}` : ""}），已自动释放卡住收据，请稍后再点一次重试。`;
  }
  return err instanceof Error ? err.message.slice(0, 220) : String(err);
}

interface ManualCandidateRow {
  article_id: string;
  revision: number;
  url: string;
  title: string;
  pub_title: string;
  pub_summary: string | null;
  pub_reason: string | null;
  body_text: string | null;
  excerpt: string | null;
  raw: Record<string, unknown> | null;
  published_at: Date | null;
  discovered_at: Date;
  source_tags: string[] | null;
  meta_article_id: string | null;
  doi: string | null;
  journal: string | null;
  is_preprint: boolean | null;
  evidence_scope: string | null;
  oa_fulltext_excerpt: string | null;
  oa_sections_found: string[] | null;
}

function waitMs(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function generateInsightForArticle(articleId: string): Promise<{
  ok: boolean;
  insights?: ResearchInsights;
  error?: string;
}> {
  if (!modelCallsEnabled()) {
    return { ok: false, error: "MODEL_CALLS_ENABLED 未开启" };
  }
  const [cand] = await sql<ManualCandidateRow[]>`
    SELECT
      a.id AS article_id,
      a.revision,
      a.url,
      a.title,
      coalesce(p.title, a.title) AS pub_title,
      p.summary AS pub_summary,
      p.reason AS pub_reason,
      a.body_text,
      a.excerpt,
      a.raw,
      a.published_at,
      a.discovered_at,
      s.tags AS source_tags,
      m.article_id AS meta_article_id,
      m.doi,
      m.journal,
      m.is_preprint,
      m.evidence_scope,
      e.oa_fulltext_excerpt,
      e.oa_sections_found
    FROM articles a
    LEFT JOIN sources s ON s.id = a.source_id
    LEFT JOIN publications p ON p.article_id = a.id
    LEFT JOIN evobio_paper_metadata m ON m.article_id = a.id
    LEFT JOIN evobio_paper_enrichment e ON e.article_id = a.id
    WHERE a.id = ${articleId}
    LIMIT 1`;
  if (!cand) {
    return { ok: false, error: "未在本地文献库中找到该条目（若来自未入库外部链接，请先点击收藏或 DOI 导入后再拆解）。" };
  }

  const rawObj = cand.raw ?? {};
  const doi = cand.doi ?? extractDoiFromRaw(rawObj) ?? extractDoiFromUrl(cand.url) ?? null;
  const journal = cand.journal ?? extractVenueFromRaw(rawObj) ?? null;
  const isPreprint = cand.is_preprint ?? isPreprintMaterial({
    url: cand.url,
    doi,
    sourceTags: cand.source_tags ?? [],
    raw: rawObj,
  });
  const effectiveBody = [
    cand.body_text,
    cand.excerpt,
    cand.pub_summary,
    cand.pub_reason,
    cand.title,
  ]
    .map((s) => (s ?? "").trim())
    .find((s) => s.length > 0) ?? cand.title;
  const evidenceScope = cand.evidence_scope
    ?? ((cand.oa_fulltext_excerpt && cand.oa_fulltext_excerpt.trim().length >= 300) || (cand.body_text && cand.body_text.trim().length >= 8000)
      ? "fulltext"
      : (cand.body_text && cand.body_text.trim().length >= 80) || (cand.excerpt && cand.excerpt.trim().length >= 80) || (cand.pub_summary && cand.pub_summary.trim().length >= 60)
        ? "abstract"
        : "title_only");

  // Auto-bootstrap evobio_paper_metadata if this article was low-score, irrelevant, non-editorial, or not yet synced.
  if (!cand.meta_article_id) {
    const pubDateStr = cand.published_at && Number.isFinite(cand.published_at.getTime())
      ? cand.published_at.toISOString().slice(0, 10)
      : null;
    const discDateStr = cand.discovered_at && Number.isFinite(cand.discovered_at.getTime())
      ? cand.discovered_at.toISOString().slice(0, 10)
      : new Date().toISOString().slice(0, 10);
    const initialStatus: VersionStatus = isPreprint ? "preprint_only" : (doi || journal ? "published" : "unknown");
    await sql`
      INSERT INTO evobio_paper_metadata (
        article_id, doi, journal, version_status, is_preprint,
        preprint_doi, published_doi, title_fingerprint,
        preprint_date, online_date, indexed_date, first_seen_at, evidence_scope, updated_at
      )
      VALUES (
        ${cand.article_id}, ${doi}, ${journal}, ${initialStatus}, ${isPreprint},
        ${isPreprint ? doi : null}, ${!isPreprint ? doi : null}, ${titleFingerprint(cand.title)},
        ${isPreprint ? pubDateStr : null}, ${!isPreprint ? pubDateStr : null},
        ${discDateStr}, ${cand.discovered_at}, ${evidenceScope}, now()
      )
      ON CONFLICT (article_id) DO NOTHING`;
  }

  const row: PendingRow = {
    article_id: cand.article_id,
    revision: cand.revision,
    title: cand.title,
    pub_title: cand.pub_title,
    body_text: effectiveBody,
    excerpt: cand.excerpt ?? cand.pub_summary,
    doi,
    journal,
    is_preprint: isPreprint,
    evidence_scope: evidenceScope,
    oa_fulltext_excerpt: cand.oa_fulltext_excerpt,
    oa_sections_found: cand.oa_sections_found,
  };

  const route = await modelRoute("research_insights");
  const spec = MODELS[route.model];
  const modelHint = spec?.model ? `${route.model}/${spec.model}` : route.model;
  const system = promptText("research-insights");
  // Worker queue execution is no longer constrained by Fastify's 65s HTTP requestTimeout.
  const startedAt = Date.now();
  const totalBudgetMs = 120_000;
  const backoffs = [600, 1400];
  let lastErr: unknown = null;

  for (let attempt = 0; attempt <= backoffs.length; attempt++) {
    const remaining = totalBudgetMs - (Date.now() - startedAt);
    const attemptTimeout = Math.max(15_000, Math.min(90_000, remaining));
    // First attempt uses SSE streaming; retries fall back to non-streaming JSON in case gateways reset SSE+JSON.
    const useStream = attempt === 0;
    try {
      const insights = await generateInsightsForRow(row, route, system, {
        timeoutMs: attemptTimeout,
        maxTokens: 1500,
        stream: useStream,
        freshConnection: true,
      });
      return { ok: true, insights };
    } catch (err) {
      lastErr = err;
      const stuckId = extractUnknownReceiptId(err);
      if (stuckId !== null) {
        const [r] = await sql<{ updated_at: Date }[]>`
          SELECT updated_at FROM receipts WHERE id = ${stuckId} AND status = 'unknown' LIMIT 1`;
        const eligible = Boolean(
          r && canReleaseUnknownReceipt({ attempt, updatedAtMs: new Date(r.updated_at).getTime() }),
        );
        const released = eligible ? await autoReleaseUnknownReceiptOnce(stuckId) : false;
        if (!released) {
          lastErr = new Error("上一次拆解请求结果仍在确认中（防重复扣费保护期 30 分钟，或已自动放行过一次），请稍后再试或前往 /console 核对账单后手动放行。");
          break;
        }
      }
      console.warn("[evobio.insights] manual insight attempt failed:", {
        articleId,
        attempt,
        stream: useStream,
        causeCode: extractTransportFailureCode(err),
        model: modelHint,
        error: err instanceof Error ? err.message : String(err),
      });
      const canRetry =
        attempt < backoffs.length &&
        (stuckId !== null || isRetryableManualInsightError(err)) &&
        totalBudgetMs - (Date.now() - startedAt) - backoffs[attempt]! >= 12_000;
      if (!canRetry) break;
      await waitMs(backoffs[attempt]!);
    }
  }

  return { ok: false, error: formatManualInsightError(lastErr, modelHint) };
}

export async function generatePendingInsights(limit = 5): Promise<{ generated: number; skipped?: string }> {
  if (!modelCallsEnabled()) {
    return { generated: 0, skipped: "MODEL_CALLS_ENABLED is not true" };
  }
  const policy = getInsightsPolicy();
  if (!policy.enabled || policy.dailyCap === 0) {
    return { generated: 0, skipped: "insights_disabled_or_cap_zero" };
  }
  const [usedRow] = await sql<{ n: number }[]>`
    SELECT count(*)::int AS n
    FROM receipt_attempts a
    JOIN receipts r ON r.id = a.receipt_id
    WHERE r.purpose = 'research_insights'
      AND a.origin = 'live'
      AND a.started_at > now() - interval '1 day'`;
  const used = usedRow?.n ?? 0;
  const remaining = policy.dailyCap - used;
  if (remaining <= 0) {
    return { generated: 0, skipped: `daily_cap_reached (${used}/${policy.dailyCap})` };
  }
  const batchLimit = Math.max(1, Math.min(limit, remaining));
  const rows = await sql<PendingRow[]>`
    SELECT
      a.id AS article_id,
      a.revision,
      a.title,
      p.title AS pub_title,
      a.body_text,
      a.excerpt,
      m.doi,
      m.journal,
      m.is_preprint,
      m.evidence_scope,
      e.oa_fulltext_excerpt,
      e.oa_sections_found
    FROM evobio_paper_metadata m
    JOIN articles a ON a.id = m.article_id
    JOIN publications p ON p.article_id = m.article_id
    LEFT JOIN evobio_paper_enrichment e ON e.article_id = m.article_id
    LEFT JOIN evobio_research_relevance r ON r.article_id = m.article_id
    LEFT JOIN evobio_bookmarks b ON b.article_id = m.article_id AND b.archived_at IS NULL
    WHERE p.visibility = 'public'
      AND p.selected = true
      AND m.version_status IN ('preprint_only', 'published', 'preprint_and_published')
      AND NOT EXISTS (
        SELECT 1 FROM evobio_reading_feedback rf
        WHERE rf.article_id = m.article_id AND rf.label IN ('neutral', 'noise')
      )
      AND NOT EXISTS (
        SELECT 1 FROM evobio_archive_entries ae
        WHERE ae.entity_type = 'paper' AND ae.entity_id = m.article_id AND ae.restored_at IS NULL
      )
      AND (
        b.article_id IS NOT NULL
        OR (
          p.timeline_at >= now() - make_interval(days => ${policy.maxAgeDays})
          AND (
            coalesce(p.score, 0) >= ${policy.minScore}
            OR coalesce(r.relevance_score, 0) >= ${policy.minRelevance}
          )
        )
      )
      AND (
        m.insights IS NULL
        OR m.insights_revision IS DISTINCT FROM a.revision
        OR ((m.insights->>'abstractOnly')::boolean = true AND e.oa_fulltext_excerpt IS NOT NULL)
      )
      AND COALESCE(a.body_text, a.excerpt, e.oa_fulltext_excerpt) IS NOT NULL
    ORDER BY (b.article_id IS NOT NULL) DESC, p.timeline_at DESC
    LIMIT ${batchLimit}`;
  if (rows.length === 0) return { generated: 0 };

  const route = await modelRoute("research_insights");
  const system = promptText("research-insights");
  let generated = 0;

  for (const row of rows) {
    shutdownSignal.signal.throwIfAborted();
    try {
      await generateInsightsForRow(row, route, system);
      generated++;
    } catch (err) {
      if (err instanceof ReceiptBusyError || extractUnknownReceiptId(err) !== null) {
        continue;
      }
      throw err;
    }
  }
  return { generated };
}
