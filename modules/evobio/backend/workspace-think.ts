// DeepSeek Think / reasoning-model workbench engine for EvoBioRadar /my-research.
// Runs strictly on manual user click (0 background tokens), uses isolated RESEARCH_THINK_MODEL capability,
// enriches attached project items (papers / clips / hot items), and tracks every call in receipts.
import { createHash } from "node:crypto";
import { z } from "zod";
import { sql } from "@aihot/backend/db";
import { modelRoute } from "@aihot/backend/editorial/models";
import { chatJson, MODELS } from "@aihot/backend/providers/llm";
import {
  BudgetExceededError,
  completeReceipt,
  ReceiptBusyError,
  ReceiptUnknownError,
  releaseUnknownReceipt,
} from "@aihot/backend/providers/receipts";
import type {
  ProjectThinkMode,
  ProjectThinkResponse,
  WorkspaceThinkStatusResponse,
} from "../shared/types.ts";
import { appendProjectThinkHistory, queryWorkspaceOverview } from "./workspace.ts";
import {
  buildProjectThinkPrompt,
  PROJECT_THINK_MODES,
  type EnrichedProjectContextItem,
} from "./workspace-math.ts";

const MarkdownResultSchema = z.object({
  markdown: z.string().min(40),
});

function isSpecThinkMode(spec: (typeof MODELS)[string] | undefined): boolean {
  if (!spec) return false;
  if (spec.reasoningTokens && spec.reasoningTokens > 0) return true;
  const thinkingType = (spec.extra?.thinking as { type?: string } | undefined)?.type;
  if (thinkingType === "enabled") return true;
  return /think|reasoner/i.test(`${spec.key} ${spec.model}`);
}

export async function getWorkspaceThinkStatus(): Promise<WorkspaceThinkStatusResponse> {
  const route = await modelRoute("research_think");
  const spec = MODELS[route.model];
  return {
    enabled: process.env.MODEL_CALLS_ENABLED === "true",
    configuredModel: route.model,
    actualModelName: spec?.model || process.env.LLM_MODEL || "",
    isThinkMode: isSpecThinkMode(spec),
    envVar: "RESEARCH_THINK_MODEL",
    presets: ["deepseek-flash-think", "deepseek-reasoner", "deepseek-chat-think"],
  };
}

function readUsageTokens(usage: Record<string, unknown> | null): { tokensIn: number; tokensOut: number } {
  if (!usage) return { tokensIn: 0, tokensOut: 0 };
  const tokensIn = Number(usage.prompt_tokens ?? usage.input_tokens ?? 0) || 0;
  const tokensOut = Number(usage.completion_tokens ?? usage.output_tokens ?? 0) || 0;
  return { tokensIn, tokensOut };
}

function formatThinkError(err: unknown): string {
  if (err instanceof ReceiptBusyError) return "该项目深度推演正在执行中，请稍等片刻后再试。";
  if (err instanceof BudgetExceededError) return "当前模型调用已触及预算上限，可在 /console 调高预算后重试。";
  return err instanceof Error ? err.message.slice(0, 260) : String(err).slice(0, 260);
}

export async function runProjectDeepThink(
  projectId: string,
  input: { mode: ProjectThinkMode; question?: string | null; forceRefresh?: boolean },
): Promise<ProjectThinkResponse> {
  const overview = await queryWorkspaceOverview({ projectId });
  const project = overview.projects.find((p) => p.id === projectId);
  const modeMeta = PROJECT_THINK_MODES.find((m) => m.key === input.mode) ?? PROJECT_THINK_MODES[0]!;
  const route = await modelRoute("research_think");
  const spec = MODELS[route.model];
  const thinkMode = isSpecThinkMode(spec);

  const emptyBase = {
    mode: input.mode,
    projectId,
    projectTitle: project?.title ?? projectId,
    modelUsed: spec?.model || route.model,
    isThinkModel: thinkMode,
    title: modeMeta.label,
    markdown: "",
    reasoning: null,
    tokensIn: 0,
    tokensOut: 0,
    paperCount: overview.items.length,
    noteCount: overview.notes.length,
  };

  if (!project) {
    return { ok: false, ...emptyBase, error: "未找到该项目。" };
  }
  if (process.env.MODEL_CALLS_ENABLED !== "true") {
    return { ok: false, ...emptyBase, error: "当前 MODEL_CALLS_ENABLED 未开启，请在 .env 中设为 true 后重试。" };
  }
  if ((input.mode === "qa" || input.mode === "rebuttal") && !input.question?.trim()) {
    return { ok: false, ...emptyBase, error: input.mode === "rebuttal" ? "请先填入需要起草回复的审稿意见。" : "请先输入你想追问的具体科研问题。" };
  }

  // Enrich attached materials in parallel from publications / clips / hot_items
  const articleIds: string[] = [];
  const clipIds: string[] = [];
  const hotIds: string[] = [];
  for (const it of overview.items) {
    if (it.itemKey.startsWith("clip:")) clipIds.push(it.itemKey.slice("clip:".length));
    else if (it.itemKey.startsWith("hot-item:")) hotIds.push(it.itemKey.slice("hot-item:".length));
    else if (!it.itemKey.startsWith("pi-work:")) articleIds.push(it.itemKey);
  }

  const [paperRows, clipRows, hotRows] = await Promise.all([
    articleIds.length > 0
      ? sql<{
          article_id: string;
          summary: string | null;
          journal: string | null;
          doi: string | null;
          published_at: Date | string | null;
          insights: Record<string, unknown> | null;
        }[]>`
          SELECT p.article_id, p.summary, m.journal, m.doi, p.timeline_at AS published_at, m.insights
          FROM publications p
          LEFT JOIN evobio_paper_metadata m ON m.article_id = p.article_id
          WHERE p.article_id = ANY(${articleIds})`
      : Promise.resolve([]),
    clipIds.length > 0
      ? sql<{ id: string; summary: string | null; content_excerpt: string | null }[]>`
          SELECT id, summary, left(coalesce(content_md, ''), 500) AS content_excerpt
          FROM evobio_clips
          WHERE id = ANY(${clipIds})`
      : Promise.resolve([]),
    hotIds.length > 0
      ? sql<{ id: string; title_zh: string | null; summary: string | null }[]>`
          SELECT id, title_zh, summary
          FROM evobio_hot_items
          WHERE id = ANY(${hotIds})`
      : Promise.resolve([]),
  ]);

  const paperMap = new Map(paperRows.map((r) => [r.article_id, r]));
  const clipMap = new Map(clipRows.map((r) => [r.id, r]));
  const hotMap = new Map(hotRows.map((r) => [r.id, r]));

  const enrichedItems: EnrichedProjectContextItem[] = overview.items.map((it) => {
    if (it.itemKey.startsWith("clip:")) {
      const c = clipMap.get(it.itemKey.slice("clip:".length));
      return { ...it, excerpt: c?.summary || c?.content_excerpt || null };
    }
    if (it.itemKey.startsWith("hot-item:")) {
      const h = hotMap.get(it.itemKey.slice("hot-item:".length));
      return { ...it, title: h?.title_zh || it.title, excerpt: h?.summary || null };
    }
    const p = paperMap.get(it.itemKey);
    if (!p) return it;
    const ins = p.insights ?? {};
    return {
      ...it,
      journal: p.journal ?? null,
      doi: p.doi ?? null,
      publishedAt: p.published_at ? (p.published_at instanceof Date ? p.published_at.toISOString() : String(p.published_at)) : null,
      excerpt: p.summary ?? null,
      coreQuestion: typeof ins.coreQuestion === "string" ? ins.coreQuestion : null,
      evidenceBoundary: typeof ins.evidenceBoundary === "string" ? ins.evidenceBoundary : null,
      methodTransfer: typeof ins.methodTransfer === "string" ? ins.methodTransfer : null,
    };
  });

  const prompt = buildProjectThinkPrompt({
    mode: input.mode,
    project,
    items: enrichedItems,
    notes: overview.notes,
    question: input.question ?? null,
  });

  const digestParts = [
    project.updatedAt,
    String(overview.items.length),
    String(overview.notes.length),
    input.mode,
    input.question?.trim() ?? "",
    input.forceRefresh ? String(Date.now()) : "",
  ].join("|");
  const digest = createHash("sha256").update(digestParts).digest("hex").slice(0, 12);

  const runCall = () =>
    chatJson({
      ...route,
      purpose: modeMeta.purpose,
      subject: `evobio:ws-think:${projectId}:${input.mode}:${digest}`,
      promptVersion: "ws-think-v1",
      system: prompt.system,
      user: prompt.user,
      schema: MarkdownResultSchema,
      json: false,
      parse: (content) => ({ markdown: content.trim() }),
      temperature: thinkMode ? 0.6 : 0.3,
      maxTokens: 3200,
      timeoutMs: 150_000,
      stream: true,
      freshConnection: true,
    });

  let res: Awaited<ReturnType<typeof runCall>>;
  try {
    res = await runCall();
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
      await releaseUnknownReceipt(sql, stuckId, "released by manual workspace deep think retry");
      try {
        res = await runCall();
      } catch (retryErr) {
        return { ok: false, ...emptyBase, title: prompt.title, error: formatThinkError(retryErr) };
      }
    } else {
      return { ok: false, ...emptyBase, title: prompt.title, error: formatThinkError(err) };
    }
  }

  await completeReceipt(sql, res.receiptId);
  const { tokensIn, tokensOut } = readUsageTokens(res.usage);

  // Persist reasoning run inside radar_config.thinkHistory so switching tabs/reloading never loses it.
  await appendProjectThinkHistory(projectId, {
    at: new Date().toISOString(),
    mode: input.mode,
    title: prompt.title,
    modelUsed: spec?.model || res.model,
    markdown: res.data.markdown,
    tokensIn,
    tokensOut,
  }).catch(() => {});

  return {
    ok: true,
    mode: input.mode,
    projectId,
    projectTitle: project.title,
    modelUsed: spec?.model || res.model,
    isThinkModel: thinkMode,
    title: prompt.title,
    markdown: res.data.markdown,
    reasoning: res.reasoning ?? null,
    tokensIn,
    tokensOut,
    paperCount: enrichedItems.length,
    noteCount: overview.notes.length,
  };
}
