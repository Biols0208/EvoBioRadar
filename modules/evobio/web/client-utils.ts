// Shared lightweight browser utilities for EvoBioRadar web modules.

/** Safely parses a JSON response without throwing SyntaxError on HTML 502/504/413 proxy error pages. */
export async function readJsonSafe<T>(res: Response): Promise<T | null> {
  try {
    return (await res.json()) as T;
  } catch {
    return null;
  }
}

/** Triggers a browser download for a UTF-8 text/Markdown file and immediately releases the object URL. */
export function downloadTextFile(filename: string, content: string, mime = "text/markdown;charset=utf-8"): void {
  const blob = new Blob([content], { type: mime });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  a.click();
  URL.revokeObjectURL(a.href);
}

/** Formats token counts cleanly (e.g. 12500 -> "12.5k", 1500000 -> "1.50M"). */
export function fmtTokens(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return "0";
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k`;
  return String(Math.round(n));
}

/** Forwards the browser Cookie header from React Router SSR loaders to internal API reads. */
export function ssrCookieHeaders(request: Request): Record<string, string> | undefined {
  const cookie = request.headers.get("cookie");
  return cookie && cookie.trim() ? { cookie } : undefined;
}

/**
 * Handles both synchronous 200 responses and async 202 pg-boss queued responses from EvoBioRadar LLM endpoints.
 * Polls `/api/site/evobio/jobs/:jobId` until completion, failure, or timeout.
 */
export async function resolveEvobioDemandResponse<T>(
  res: Response,
  opts?: { onStatus?: (msg: string) => void; pollIntervalMs?: number; timeoutMs?: number },
): Promise<{ ok: boolean; status: number; data: T | null; error?: string }> {
  const json = await readJsonSafe<Record<string, unknown>>(res);
  if (!res.ok) {
    const errText =
      res.status === 401
        ? "当前处于私有保护锁定状态，请先在页面顶部输入管理口令解锁会话。"
        : typeof json?.error === "string" && json.error.trim()
          ? json.error.trim()
          : typeof json?.code === "string" && json.code.trim()
            ? json.code.trim()
            : `请求失败（HTTP ${res.status}）`;
    return { ok: false, status: res.status, data: (json as T | null) ?? null, error: errText };
  }

  if (json && json.queued === true && typeof json.jobId === "string") {
    const jobId = json.jobId;
    opts?.onStatus?.(json.reusedInFlight ? "已接入正在运行的后台任务…" : "已入队，等待后台 Worker 执行…");
    const pollInterval = opts?.pollIntervalMs ?? 1200;
    const timeoutMs = opts?.timeoutMs ?? 210_000;
    const started = Date.now();
    while (Date.now() - started < timeoutMs) {
      await new Promise((resolve) => setTimeout(resolve, pollInterval));
      let pollRes: Response;
      try {
        pollRes = await fetch(`/api/site/evobio/jobs/${encodeURIComponent(jobId)}`, {
          headers: { Accept: "application/json" },
        });
      } catch {
        continue;
      }
      if (pollRes.status === 401) {
        return { ok: false, status: 401, data: null, error: "私有会话已过期，请重新输入管理口令解锁。" };
      }
      const pollJson = await readJsonSafe<Record<string, unknown>>(pollRes);
      if (!pollRes.ok || !pollJson) {
        return {
          ok: false,
          status: pollRes.status,
          data: null,
          error: typeof pollJson?.error === "string" ? pollJson.error : `查询任务状态失败（HTTP ${pollRes.status}）`,
        };
      }
      const status = pollJson.status;
      if (status === "queued") {
        opts?.onStatus?.("任务排队中，等待 Worker 接单…");
        continue;
      }
      if (status === "running") {
        opts?.onStatus?.("后台 Worker 正在调用大模型生成，请稍候…");
        continue;
      }
      if (status === "completed") {
        return { ok: true, status: 200, data: (pollJson.result as T) ?? null };
      }
      if (status === "failed") {
        return {
          ok: false,
          status: 500,
          data: null,
          error: typeof pollJson.error === "string" ? pollJson.error : "后台模型任务执行失败，请稍后重试。",
        };
      }
    }
    return {
      ok: false,
      status: 504,
      data: null,
      error: "后台任务仍在生成中，稍后刷新页面即可查看结果。",
    };
  }

  return { ok: true, status: res.status, data: (json as T | null) ?? null };
}
