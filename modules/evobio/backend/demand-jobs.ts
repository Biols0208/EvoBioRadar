// Async pg-boss queue for on-demand EvoBioRadar LLM jobs (insights, grant synthesis, project deep think, hot bookmark enrichment).
// Keeps all paid model calls inside the worker process (respecting its graceful drain window) and stores job status/output in pgboss.job.
import { sql } from "@aihot/backend/db";
import { enqueueOn, MIN_QUEUE_DELETE_AFTER_SECONDS } from "@aihot/backend/jobs/queue";
import { defineQueue } from "@aihot/backend/modules";
import type { ProjectThinkMode } from "../shared/types.ts";
import { enrichPendingBookmarks } from "./bookmarks-enrich.ts";
import { synthesizeResearchGaps, type SynthesisInput } from "./console.ts";
import { generateInsightForArticle } from "./insights.ts";
import { runProjectDeepThink } from "./workspace-think.ts";

export const EVOBIO_DEMAND_QUEUE_NAME = "evobio.demand-llm";

export type EvobioDemandJobPayload =
  | { kind: "insights"; dedupKey: string; articleId: string }
  | { kind: "synthesis"; dedupKey: string; input: SynthesisInput }
  | {
      kind: "project_think";
      dedupKey: string;
      projectId: string;
      input: { mode: ProjectThinkMode; question?: string | null; forceRefresh?: boolean };
    }
  | { kind: "bookmarks_enrich"; dedupKey: string; maxTranslate: number; maxInsights: number };

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const evobioDemandLlmQueue = defineQueue<EvobioDemandJobPayload>({
  name: EVOBIO_DEMAND_QUEUE_NAME,
  options: {
    notify: true,
    policy: "short",
    retryLimit: 0,
    expireInSeconds: 300,
    deleteAfterSeconds: MIN_QUEUE_DELETE_AFTER_SECONDS,
  },
  worker: {
    batchSize: 1,
    localConcurrency: 2,
    pollingIntervalSeconds: 1,
  },
  run: async (items) => {
    const job = items[0];
    if (!job) return { ok: false, error: "empty_job" };
    try {
      if (job.kind === "insights") {
        return await generateInsightForArticle(job.articleId);
      }
      if (job.kind === "synthesis") {
        return await synthesizeResearchGaps(job.input);
      }
      if (job.kind === "project_think") {
        return await runProjectDeepThink(job.projectId, job.input);
      }
      return await enrichPendingBookmarks({
        maxTranslate: job.maxTranslate,
        maxInsights: job.maxInsights,
        promoteHotItems: true,
      });
    } catch (err) {
      return {
        ok: false,
        error: err instanceof Error ? err.message.slice(0, 240) : String(err).slice(0, 240),
      };
    }
  },
});

export async function enqueueEvobioDemandJob(payload: EvobioDemandJobPayload): Promise<
  | { ok: true; queued: true; jobId: string; status: "queued" | "running"; reusedInFlight?: true }
  | { ok: false; error: string }
> {
  const findInFlight = async () => {
    const [row] = await sql<{ id: string; state: string }[]>`
      SELECT id::text AS id, state
      FROM pgboss.job
      WHERE name = ${EVOBIO_DEMAND_QUEUE_NAME}
        AND data->>'dedupKey' = ${payload.dedupKey}
        AND state IN ('created', 'retry', 'active')
      ORDER BY created_on DESC
      LIMIT 1`;
    return row ?? null;
  };

  const existing = await findInFlight();
  if (existing) {
    return {
      ok: true,
      queued: true,
      reusedInFlight: true,
      jobId: existing.id,
      status: existing.state === "active" ? "running" : "queued",
    };
  }
  const jobId = await enqueueOn(evobioDemandLlmQueue, payload, { singletonKey: payload.dedupKey });
  if (!jobId) {
    const raced = await findInFlight();
    if (raced) {
      return {
        ok: true,
        queued: true,
        reusedInFlight: true,
        jobId: raced.id,
        status: raced.state === "active" ? "running" : "queued",
      };
    }
    return { ok: false, error: "任务入队失败，请稍后重试。" };
  }
  return {
    ok: true,
    queued: true,
    jobId,
    status: "queued",
  };
}

function unwrapJobOutput(raw: unknown): unknown {
  if (raw && typeof raw === "object" && !Array.isArray(raw)) {
    const obj = raw as Record<string, unknown>;
    if (!("ok" in obj) && obj.value && typeof obj.value === "object" && !Array.isArray(obj.value)) {
      const inner = obj.value as Record<string, unknown>;
      if ("ok" in inner) return inner;
    }
  }
  return raw;
}

function extractJobError(unwrapped: unknown): string {
  if (unwrapped && typeof unwrapped === "object" && !Array.isArray(unwrapped)) {
    const obj = unwrapped as Record<string, unknown>;
    if (typeof obj.error === "string" && obj.error.trim()) return obj.error.trim().slice(0, 240);
    if (typeof obj.message === "string" && obj.message.trim()) return obj.message.trim().slice(0, 240);
  }
  return "后台模型任务执行失败，请稍后重试。";
}

export async function getEvobioDemandJobStatus(jobId: string): Promise<
  | { ok: false; httpStatus: 400 | 404; error: "invalid_job_id" | "job_not_found" }
  | { ok: true; httpStatus: 200; jobId: string; status: "queued" | "running" }
  | { ok: true; httpStatus: 200; jobId: string; status: "completed"; result: unknown }
  | { ok: true; httpStatus: 200; jobId: string; status: "failed"; error: string }
> {
  if (!UUID_RE.test(jobId)) {
    return { ok: false, httpStatus: 400, error: "invalid_job_id" };
  }
  const [row] = await sql<{ id: string; state: string; output: unknown }[]>`
    SELECT id::text AS id, state, output
    FROM pgboss.job
    WHERE name = ${EVOBIO_DEMAND_QUEUE_NAME} AND id = ${jobId}::uuid
    LIMIT 1`;
  if (!row) {
    return { ok: false, httpStatus: 404, error: "job_not_found" };
  }
  if (row.state === "created" || row.state === "retry") {
    return { ok: true, httpStatus: 200, jobId: row.id, status: "queued" };
  }
  if (row.state === "active") {
    return { ok: true, httpStatus: 200, jobId: row.id, status: "running" };
  }
  const unwrapped = unwrapJobOutput(row.output);
  if (row.state === "completed") {
    return { ok: true, httpStatus: 200, jobId: row.id, status: "completed", result: unwrapped };
  }
  return {
    ok: true,
    httpStatus: 200,
    jobId: row.id,
    status: "failed",
    error: extractJobError(unwrapped),
  };
}
