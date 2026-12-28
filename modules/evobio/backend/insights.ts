// Generates structured 10-field research insights for selected papers/preprints.
// Uses chatJson + modelRoute outside any database transaction, respecting MODEL_CALLS_ENABLED.
import { z } from "zod";
import { sql } from "@aihot/backend/db";
import { modelRoute } from "@aihot/backend/editorial/models";
import { promptText, promptVersion } from "@aihot/backend/editorial/prompts";
import { chatJson } from "@aihot/backend/providers/llm";
import {
  BudgetExceededError,
  completeReceipt,
  ReceiptBusyError,
  ReceiptUnknownError,
  releaseUnknownReceipt,
} from "@aihot/backend/providers/receipts";
import { shutdownSignal } from "@aihot/backend/lib/shutdown";
import type { ResearchInsights } from "../shared/types.ts";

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
    maxTokens: 1600,
    timeoutMs: 120_000,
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

function formatManualInsightError(err: unknown): string {
  if (err instanceof ReceiptBusyError) {
    return "该论文正在生成 10 字段拆解中，请稍等 15–30 秒后刷新查看。";
  }
  if (err instanceof BudgetExceededError) {
    return "当前模型调用已触及预算上限，可在 /console 调高预算后重试。";
  }
  return err instanceof Error ? err.message.slice(0, 220) : String(err);
}

export async function generateInsightForArticle(articleId: string): Promise<{
  ok: boolean;
  insights?: ResearchInsights;
  error?: string;
}> {
  if (process.env.MODEL_CALLS_ENABLED !== "true") {
    return { ok: false, error: "MODEL_CALLS_ENABLED 未开启" };
  }
  const [row] = await sql<PendingRow[]>`
    SELECT
      a.id AS article_id,
      a.revision,
      a.title,
      coalesce(p.title, a.title) AS pub_title,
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
    LEFT JOIN publications p ON p.article_id = m.article_id
    LEFT JOIN evobio_paper_enrichment e ON e.article_id = m.article_id
    WHERE m.article_id = ${articleId}
      AND COALESCE(a.body_text, a.excerpt, e.oa_fulltext_excerpt) IS NOT NULL
    LIMIT 1`;
  if (!row) {
    return { ok: false, error: "未找到该论文的正文或摘要，无法生成拆解" };
  }
  const route = await modelRoute("research_insights");
  const system = promptText("research-insights");
  try {
    const insights = await generateInsightsForRow(row, route, system);
    return { ok: true, insights };
  } catch (err) {
    const stuckId = extractUnknownReceiptId(err);
    if (stuckId !== null) {
      await releaseUnknownReceipt(sql, stuckId, "released by manual on-demand insights retry");
      try {
        const insights = await generateInsightsForRow(row, route, system);
        return { ok: true, insights };
      } catch (retryErr) {
        return { ok: false, error: formatManualInsightError(retryErr) };
      }
    }
    return { ok: false, error: formatManualInsightError(err) };
  }
}

export async function generatePendingInsights(limit = 5): Promise<{ generated: number; skipped?: string }> {
  if (process.env.MODEL_CALLS_ENABLED !== "true") {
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
    LEFT JOIN evobio_bookmarks b ON b.article_id = m.article_id
    WHERE p.visibility = 'public'
      AND p.selected = true
      AND m.version_status IN ('preprint_only', 'published', 'preprint_and_published')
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
