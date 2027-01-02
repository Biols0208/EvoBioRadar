// Unified EvoBioRadar V8.0 Console: Token Governance & Budgets, Sources Control, WeChat Push, and Grant/Gap Synthesis.
import { useMemo, useState } from "react";
import { useLoaderData, useSearchParams } from "react-router";
import { apiGet, clientReusePage } from "@aihot/web/lib/api.server";
import { copyText, tryCopyText } from "@aihot/web/lib/clipboard";
import { Link } from "@aihot/web/lib/link";
import { L } from "@aihot/web/lib/i18n";
import { PhoneBar } from "@aihot/web/components/shell/PhoneBar";
import type { Screen } from "@aihot/web/components/shell/screens";
import type { ConsoleOverviewResponse, SynthesisResponse, WechatDigestPreviewResponse } from "../shared/types";
import { MarkdownPreview } from "./MarkdownPreview";
import { downloadTextFile, fmtTokens, readJsonSafe, resolveEvobioDemandResponse, ssrCookieHeaders } from "./client-utils";
import { WriteProtectUnlockBanner } from "./WriteProtectUnlockBanner";

export const handle: Screen = { tab: "me", name: L("运维控制台", "Console") };
export function headers() {
  return { "Cache-Control": "private, no-store" };
}

const EMPTY_CONSOLE_OVERVIEW: ConsoleOverviewResponse & { authLocked: true } = {
  authLocked: true,
  windowDays: 7,
  modelCallsEnabled: false,
  insightsPolicy: { enabled: false, minScore: 84, minRelevance: 0, maxAgeDays: 14, dailyCap: 0 },
  tokenUsage: {
    calls24h: 0,
    tokens24h: 0,
    calls7d: 0,
    tokens7d: 0,
    calls30d: 0,
    tokens30d: 0,
    windowTokensIn: 0,
    windowTokensOut: 0,
    windowCachedTokens: 0,
    windowTotalTokens: 0,
    windowCalls: 0,
    topPurpose: null,
    byPurpose: [],
    byModel: [],
    dailySeries: [],
  },
  budgets: [],
  sourcesSummary: { total: 0, ok: 0, degraded: 0, failing: 0, paused: 0, unknown: 0 },
  sources: [],
  wechat: { configured: false, channel: null, lastPushedDate: null, lastPushedAt: null },
  availableBookmarkTags: [],
  availableTrendTopics: [],
};

export async function loader({ request }: { request: Request }) {
  const url = new URL(request.url);
  const daysRaw = Number.parseInt(url.searchParams.get("days") ?? "7", 10);
  const days = daysRaw === 1 || daysRaw === 30 ? daysRaw : 7;
  const data = await apiGet<ConsoleOverviewResponse>(`/api/site/evobio/console?days=${days}`, {
    signal: request.signal,
    headers: ssrCookieHeaders(request),
  }).catch(() => EMPTY_CONSOLE_OVERVIEW);
  return clientReusePage(30, data);
}

export function meta() {
  return [{ title: "运维控制台 · EvoBioRadar" }];
}

const TAB_KEYS = ["tokens", "sources", "wechat", "synthesis"] as const;
type ConsoleTab = (typeof TAB_KEYS)[number];

const HEALTH_META: Record<string, { label: string; cls: string }> = {
  ok: { label: "正常", cls: "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300" },
  degraded: { label: "降级", cls: "bg-amber-500/15 text-amber-700 dark:text-amber-300" },
  failing: { label: "失败", cls: "bg-hot-soft text-hot" },
  paused: { label: "已暂停", cls: "bg-bg-sunk text-ink-4" },
  unknown: { label: "待抓", cls: "bg-bg-sunk text-ink-3" },
};

const MANUAL_EXTERNAL_SOURCES = new Set(["external-pubmed", "external-ncbi-datasets", "external-evoldir"]);

function fmtShortOkTime(iso: string | null): string | null {
  if (!iso) return null;
  const d = new Date(iso);
  if (!Number.isFinite(d.getTime())) return null;
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  const dd = String(d.getDate()).padStart(2, "0");
  const hh = String(d.getHours()).padStart(2, "0");
  const mi = String(d.getMinutes()).padStart(2, "0");
  return `${mm}-${dd} ${hh}:${mi}`;
}

export default function ConsolePage() {
  const initial = useLoaderData<typeof loader>();
  const [params, setParams] = useSearchParams();
  const rawTab = params.get("tab") ?? "tokens";
  const tab: ConsoleTab = (TAB_KEYS as readonly string[]).includes(rawTab) ? (rawTab as ConsoleTab) : "tokens";

  const [sources, setSources] = useState(initial.sources);
  const [sourceFilter, setSourceFilter] = useState<"all" | "failing" | "ok" | "paused">("all");
  const [sourceQuery, setSourceQuery] = useState("");
  const [sourceBusyId, setSourceBusyId] = useState<string | null>(null);
  const [sourceMsg, setSourceMsg] = useState<string | null>(null);

  const [budgets, setBudgets] = useState(initial.budgets);
  const [budgetDrafts, setBudgetDrafts] = useState<Record<string, { perMinute: string; perHour: string; perDay: string }>>(() => {
    const map: Record<string, { perMinute: string; perHour: string; perDay: string }> = {};
    for (const b of initial.budgets) {
      map[b.service] = { perMinute: String(b.perMinute), perHour: String(b.perHour), perDay: String(b.perDay) };
    }
    return map;
  });
  const [budgetMsg, setBudgetMsg] = useState<string | null>(null);
  const [budgetBusy, setBudgetBusy] = useState<string | null>(null);

  const [wechatState, setWechatState] = useState(initial.wechat);
  const [wechatBusy, setWechatBusy] = useState(false);
  const [wechatResult, setWechatResult] = useState<string | null>(null);
  const [wechatPreview, setWechatPreview] = useState<WechatDigestPreviewResponse | null>(null);
  const [wechatPreviewBusy, setWechatPreviewBusy] = useState(false);

  const [synSourceType, setSynSourceType] = useState<"bookmark_tag" | "trend_topic">("bookmark_tag");
  const [synSourceValue, setSynSourceValue] = useState<string>(initial.availableBookmarkTags[0]?.tag ?? "__all__");
  const [synMode, setSynMode] = useState<"deterministic" | "llm">("deterministic");
  const [synBusy, setSynBusy] = useState(false);
  const [synResult, setSynResult] = useState<SynthesisResponse | null>(null);
  const [synMsg, setSynMsg] = useState<string | null>(null);
  const [simThreshold, setSimThreshold] = useState<number>(initial.scoreDistribution?.p95 ?? 84);
  const [actionBusy, setActionBusy] = useState(false);
  const [actionMsg, setActionMsg] = useState<string | null>(null);
  const [unknownReceipts, setUnknownReceipts] = useState(initial.systemHealth?.unknownReceipts ?? 0);

  const simStats = useMemo(() => {
    const dist = initial.scoreDistribution;
    if (!dist || dist.total === 0) return { selected: 0, pct: 0 };
    const selected = dist.buckets.filter((b) => b.score >= simThreshold).reduce((acc, b) => acc + b.count, 0);
    return { selected, pct: Math.round((selected / dist.total) * 1000) / 10 };
  }, [initial.scoreDistribution, simThreshold]);

  const runBulkResume = async () => {
    setSourceBusyId("__bulk__");
    setSourceMsg("正在恢复已暂停的期刊/预印本信源...");
    try {
      const res = await fetch("/api/site/evobio/console/sources/bulk-resume", { method: "POST" });
      if (!res.ok) {
        setSourceMsg(`恢复失败（HTTP ${res.status}）`);
        return;
      }
      const out = (await res.json()) as { resumedCount: number; resumedIds: string[] };
      const set = new Set(out.resumedIds);
      setSources((prev) => prev.map((s) => (set.has(s.id) ? { ...s, enabled: true, health: "unknown", failCount: 0, lastError: null } : s)));
      setSourceMsg(`已恢复 ${out.resumedCount} 个期刊/预印本信源并重置为待抓。`);
    } finally {
      setSourceBusyId(null);
    }
  };

  const changeSourceInterval = async (id: string, name: string, intervalMinutes: number) => {
    setSourceBusyId(id);
    try {
      const res = await fetch(`/api/site/evobio/console/sources/${encodeURIComponent(id)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ intervalMinutes }),
      });
      if (res.ok) {
        setSources((prev) => prev.map((s) => (s.id === id ? { ...s, intervalMinutes } : s)));
        setSourceMsg(`已将「${name}」抓取间隔调整为 ${intervalMinutes / 60} 小时。`);
      } else {
        setSourceMsg(`修改频率失败（HTTP ${res.status}）`);
      }
    } finally {
      setSourceBusyId(null);
    }
  };

  const triggerRecomputeTrends = async () => {
    setActionBusy(true);
    setActionMsg("正在重算科研趋势...");
    try {
      const res = await fetch("/api/site/evobio/console/actions/recompute-trends", { method: "POST" });
      setActionMsg(res.ok ? "已完成科研趋势重算。" : `重算失败（HTTP ${res.status}）`);
    } catch {
      setActionMsg("网络异常，请稍后重试。");
    } finally {
      setActionBusy(false);
    }
  };

  const releaseAndTranslateBookmarks = async () => {
    setActionBusy(true);
    setActionMsg("正在释放卡住的收据并重试翻译待译收藏...");
    try {
      const relRes = await fetch("/api/site/evobio/console/actions/release-unknown-receipts", { method: "POST" });
      const relOut = relRes.ok ? ((await relRes.json()) as { released?: number }) : { released: 0 };
      setUnknownReceipts(0);
      const enrRes = await fetch("/api/site/evobio/bookmarks/enrich", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ forceRetry: true }),
      });
      if (!enrRes.ok) {
        setActionMsg(`已释放 ${relOut.released ?? 0} 条收据；触发翻译失败（HTTP ${enrRes.status}）。`);
        return;
      }
      const out = (await enrRes.json()) as {
        releasedReceipts?: number;
        translated?: number;
        parsed?: number;
        remainingTranslate?: number;
        remainingInsights?: number;
        translateError?: string | null;
      };
      const totalReleased = (relOut.released ?? 0) + (out.releasedReceipts ?? 0);
      const errPart = out.translateError ? ` · 异常：${out.translateError}` : "";
      setActionMsg(`已释放 ${totalReleased} 条收据 · 标题翻译 ${out.translated ?? 0} 篇 · 10字段解析 ${out.parsed ?? 0} 篇（剩待译 ${out.remainingTranslate ?? 0} / 待解析 ${out.remainingInsights ?? 0}）${errPart}`);
    } catch {
      setActionMsg("网络异常，请稍后重试。");
    } finally {
      setActionBusy(false);
    }
  };

  const switchTab = (next: ConsoleTab) => {
    const nextParams = new URLSearchParams(params);
    nextParams.set("tab", next);
    setParams(nextParams, { replace: true });
  };

  const filteredSources = useMemo(() => {
    const q = sourceQuery.trim().toLowerCase();
    return sources.filter((s) => {
      if (sourceFilter === "failing" && s.health !== "failing" && s.health !== "degraded") return false;
      if (sourceFilter === "ok" && (!s.enabled || s.health !== "ok")) return false;
      if (sourceFilter === "paused" && s.enabled) return false;
      if (q && !`${s.name} ${s.id} ${s.kind}`.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [sources, sourceFilter, sourceQuery]);

  const fetchSource = async (id: string, name: string) => {
    setSourceBusyId(id);
    setSourceMsg(`正在抓取「${name}」...`);
    try {
      const res = await fetch(`/api/site/evobio/console/sources/${encodeURIComponent(id)}/fetch`, { method: "POST" });
      const data = await readJsonSafe<{ ok: boolean; status: string; found: number; created: number; error?: string }>(res);
      if (!res.ok || !data) {
        setSourceMsg(`「${name}」失败（HTTP ${res.status}）`);
        return;
      }
      setSourceMsg(data.ok ? `「${name}」完成：发现 ${data.found} 条，新入库 ${data.created} 条。` : `「${name}」失败：${data.error ?? data.status}`);
      if (data.ok) {
        setSources((prev) => prev.map((s) => (s.id === id ? { ...s, health: "ok", failCount: 0, lastError: null, lastOkAt: new Date().toISOString() } : s)));
      }
    } catch {
      setSourceMsg("网络异常，请稍后重试。");
    } finally {
      setSourceBusyId(null);
    }
  };

  const toggleSource = async (id: string, name: string, nextEnabled: boolean) => {
    setSourceBusyId(id);
    try {
      const res = await fetch(`/api/site/evobio/console/sources/${encodeURIComponent(id)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ enabled: nextEnabled }),
      });
      if (res.ok) {
        setSources((prev) => prev.map((s) => (s.id === id ? { ...s, enabled: nextEnabled } : s)));
        setSourceMsg(`已${nextEnabled ? "启用" : "暂停"}信源「${name}」。`);
      } else {
        setSourceMsg(`操作失败（HTTP ${res.status}）`);
      }
    } finally {
      setSourceBusyId(null);
    }
  };

  const runBulkPause = async (scope: "missing_key" | "failing_or_missing_key") => {
    setSourceBusyId("__bulk__");
    setSourceMsg("正在批量暂停...");
    try {
      const res = await fetch("/api/site/evobio/console/sources/bulk-pause", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ scope }),
      });
      if (!res.ok) {
        setSourceMsg(`批量暂停失败（HTTP ${res.status}）`);
        return;
      }
      const out = (await res.json()) as { pausedCount: number; pausedIds: string[] };
      const pausedSet = new Set(out.pausedIds);
      setSources((prev) => prev.map((s) => (pausedSet.has(s.id) ? { ...s, enabled: false, health: "paused" } : s)));
      setSourceMsg(`已批量暂停 ${out.pausedCount} 个信源。`);
    } catch {
      setSourceMsg("网络异常，请稍后重试。");
    } finally {
      setSourceBusyId(null);
    }
  };

  const saveBudget = async (service: string) => {
    const draft = budgetDrafts[service];
    if (!draft) return;
    const perMinute = Number.parseInt(draft.perMinute, 10);
    const perHour = Number.parseInt(draft.perHour, 10);
    const perDay = Number.parseInt(draft.perDay, 10);
    if (![perMinute, perHour, perDay].every((n) => Number.isInteger(n) && n >= 0)) {
      setBudgetMsg("预算上限必须是 >= 0 的整数（0 表示立即停用该服务）。");
      return;
    }
    setBudgetBusy(service);
    setBudgetMsg(null);
    try {
      const res = await fetch("/api/site/evobio/console/budgets", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ service, perMinute, perHour, perDay }),
      });
      if (res.ok) {
        setBudgets((prev) => prev.map((b) => (b.service === service ? { ...b, perMinute, perHour, perDay } : b)));
        setBudgetMsg(`已保存 ${service} 调用上限：${perMinute}/分 · ${perHour}/时 · ${perDay}/天。`);
      } else {
        setBudgetMsg(`保存失败（HTTP ${res.status}）`);
      }
    } finally {
      setBudgetBusy(null);
    }
  };

  const loadWechatPreview = async (includeWeekly = false) => {
    setWechatPreviewBusy(true);
    try {
      const qs = includeWeekly ? "?weekly=1" : "";
      const res = await fetch(`/api/site/evobio/notify/wechat/preview${qs}`, {
        headers: { Accept: "application/json" },
      });
      if (res.ok) {
        setWechatPreview((await res.json()) as WechatDigestPreviewResponse);
      } else {
        setWechatResult(`预览生成失败（HTTP ${res.status}）`);
      }
    } catch {
      setWechatResult("网络异常，无法加载早报预览。");
    } finally {
      setWechatPreviewBusy(false);
    }
  };

  const testWechat = async () => {
    setWechatBusy(true);
    setWechatResult(null);
    try {
      const res = await fetch("/api/site/evobio/notify/wechat/test", { method: "POST" });
      const text = await res.text();
      setWechatResult(`HTTP ${res.status}: ${text}`);
      const statusRes = await fetch("/api/site/evobio/notify/wechat/status");
      if (statusRes.ok) setWechatState((await statusRes.json()) as ConsoleOverviewResponse["wechat"]);
    } catch {
      setWechatResult("网络异常，请稍后重试。");
    } finally {
      setWechatBusy(false);
    }
  };

  const runSynthesis = async () => {
    if (!synSourceValue.trim()) {
      setSynMsg("请先选择收藏标签或科研主题。");
      return;
    }
    setSynBusy(true);
    setSynMsg(synMode === "llm" ? "正在提交后台立项合成任务…" : "正在生成零 Token 结构化合成…");
    try {
      const res = await fetch("/api/site/evobio/synthesis/generate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ mode: synMode, sourceType: synSourceType, sourceValue: synSourceValue, limit: 15 }),
      });
      const resolved = await resolveEvobioDemandResponse<SynthesisResponse>(res, {
        onStatus: (m) => setSynMsg(m),
      });
      if (!resolved.ok || !resolved.data) {
        setSynMsg(resolved.error ?? `合成失败（HTTP ${resolved.status}）`);
        return;
      }
      setSynResult(resolved.data);
      if (resolved.data.error) setSynMsg(resolved.data.error);
      else setSynMsg(`合成完成：纳入 ${resolved.data.paperCount} 篇，消耗约 ${resolved.data.tokensUsed} tokens。`);
    } catch {
      setSynMsg("合成请求失败，请稍后重试。");
    } finally {
      setSynBusy(false);
    }
  };

  const downloadSynthesis = () => {
    if (!synResult) return;
    downloadTextFile(`evobioradar-synthesis-${new Date().toISOString().slice(0, 10)}.md`, synResult.markdown);
  };

  const maxDailyTokens = Math.max(1, ...initial.tokenUsage.dailySeries.map((d) => d.tokens));

  return (
    <div className="space-y-5 pb-12">
      <PhoneBar back={{ to: "/more", label: L("我的", "Me") }} title="运维控制台" />
      <WriteProtectUnlockBanner initialLocked={Boolean((initial as { authLocked?: boolean }).authLocked)} />
      <header className="pt-2">
        <h1 data-page-title="" className="text-ui-heading-lg font-semibold text-ink">
          EvoBioRadar 运维与研究控制台
        </h1>
        <p className="mt-1.5 text-ui-label text-ink-3">
          统一监控 Token 消耗与预算熔断、管理全部信源健康度、一键测试微信早报，以及合成基金选题与研究空白。
        </p>
        {initial.systemHealth && (
          <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-2 rounded-tile border border-line bg-surface px-4 py-2 text-ui-caption text-ink-3">
            <span className="num">总库存 <strong className="text-ink">{initial.systemHealth.totalArticles}</strong></span>
            <span className="num">公开文献 <strong className="text-ink">{initial.systemHealth.totalPublic}</strong></span>
            <span className="num">待分析积压 <strong className={initial.systemHealth.pendingQueue > 100 ? "text-amber-700 dark:text-amber-300" : "text-ink"}>{initial.systemHealth.pendingQueue}</strong></span>
            <span className="num">本地收藏 <strong className="text-accent">{initial.systemHealth.totalBookmarks}</strong></span>
            {unknownReceipts > 0 && (
              <span className="num text-amber-700 dark:text-amber-300">卡住收据 <strong>{unknownReceipts}</strong></span>
            )}
            <div className="ml-auto flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={actionBusy}
                onClick={() => void releaseAndTranslateBookmarks()}
                className="rounded border border-amber-400/60 bg-amber-50 px-2.5 py-1 text-amber-800 hover:border-amber-500 disabled:opacity-50 dark:bg-amber-950/30 dark:text-amber-200"
              >
                释放卡住并立即翻译收藏
              </button>
              <button
                type="button"
                disabled={actionBusy}
                onClick={() => void triggerRecomputeTrends()}
                className="rounded border border-line bg-bg px-2.5 py-1 text-ink-2 hover:border-accent hover:text-accent disabled:opacity-50"
              >
                {actionBusy ? "计算中..." : "重算科研趋势"}
              </button>
            </div>
            {actionMsg && <span className="text-accent">{actionMsg}</span>}
          </div>
        )}
      </header>

      <nav className="flex gap-2 overflow-x-auto pb-1 sm:flex-wrap sm:pb-0">
        {([
          ["tokens", "Token 与预算"],
          ["sources", `信源管理 (${sources.length})`],
          ["wechat", "微信早报"],
          ["synthesis", "基金选题合成"],
        ] as Array<[ConsoleTab, string]>).map(([key, label]) => (
          <button
            key={key}
            type="button"
            onClick={() => switchTab(key)}
            className={`shrink-0 rounded-full px-3.5 py-1.5 text-ui-caption-lg font-medium transition-colors ${
              tab === key ? "bg-ink text-bg" : "border border-line bg-surface text-ink-2 hover:text-ink"
            }`}
          >
            {label}
          </button>
        ))}
      </nav>

      {tab === "tokens" && (
        <div className="space-y-5">
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <div className="card p-4">
              <div className="text-ui-caption text-ink-4">近 24 小时</div>
              <div className="num mt-1 text-ui-heading-lg font-semibold text-ink">{fmtTokens(initial.tokenUsage.tokens24h)}</div>
              <div className="num mt-0.5 text-ui-caption text-ink-3">{initial.tokenUsage.calls24h} 次调用</div>
            </div>
            <div className="card p-4">
              <div className="text-ui-caption text-ink-4">近 7 天</div>
              <div className="num mt-1 text-ui-heading-lg font-semibold text-ink">{fmtTokens(initial.tokenUsage.tokens7d)}</div>
              <div className="num mt-0.5 text-ui-caption text-ink-3">{initial.tokenUsage.calls7d} 次调用</div>
            </div>
            <div className="card p-4">
              <div className="text-ui-caption text-ink-4">近 30 天</div>
              <div className="num mt-1 text-ui-heading-lg font-semibold text-ink">{fmtTokens(initial.tokenUsage.tokens30d)}</div>
              <div className="num mt-0.5 text-ui-caption text-ink-3">{initial.tokenUsage.calls30d} 次调用</div>
            </div>
            <div className="card p-4">
              <div className="text-ui-caption text-ink-4">近 {initial.windowDays} 天参考花费</div>
              <div className="num mt-1 text-ui-heading-lg font-semibold text-accent">
                ¥{(initial.tokenUsage.estimatedRmbWindow ?? 0).toFixed(2)}
              </div>
              <div className="mt-0.5 text-ui-caption text-ink-3">
                缓存命中 {fmtTokens(initial.tokenUsage.windowCachedTokens)} · {initial.modelCallsEnabled ? "模型开启" : "模型关闭"}
              </div>
            </div>
          </div>

          {initial.costSavingsPolicy && (
            <div className="flex flex-wrap gap-1.5 text-ui-caption">
              <span className={`rounded-full px-2.5 py-0.5 ${initial.costSavingsPolicy.skipPrefilterJournals ? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300" : "bg-bg-sunk text-ink-4"}`}>
                垂直刊免预筛：{initial.costSavingsPolicy.skipPrefilterJournals ? "已开" : "已关"}
              </span>
              <span className={`rounded-full px-2.5 py-0.5 ${initial.costSavingsPolicy.skipLowScoreSummary ? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300" : "bg-bg-sunk text-ink-4"}`}>
                低分(&lt;60)免摘要：{initial.costSavingsPolicy.skipLowScoreSummary ? "已开" : "已关"}
              </span>
              <span className={`rounded-full px-2.5 py-0.5 ${initial.costSavingsPolicy.skipLlmForBackfill ? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300" : "bg-bg-sunk text-ink-4"}`}>
                历史回填零Token：{initial.costSavingsPolicy.skipLlmForBackfill ? "已开" : "已关"}
              </span>
              <span className="rounded-full bg-bg-sunk px-2.5 py-0.5 text-ink-2">
                打分：{initial.costSavingsPolicy.scoreSingleVote ? "单票模式" : `临界带 ±${initial.costSavingsPolicy.scoreCriticalBand} 双票`}
              </span>
              <span className="rounded-full bg-bg-sunk px-2.5 py-0.5 text-ink-2">
                10字段拆解：{initial.insightsPolicy.enabled ? `自动(日上限${initial.insightsPolicy.dailyCap})` : "手动按需(0后台)"}
              </span>
            </div>
          )}

          {initial.tokenUsage.topPurpose && (
            <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 p-4 text-ui-caption-lg">
              <div className="font-semibold text-amber-800 dark:text-amber-200">
                当前最大消耗步骤：{initial.tokenUsage.topPurpose.label}（占比 {initial.tokenUsage.topPurpose.sharePct}%，{fmtTokens(initial.tokenUsage.topPurpose.totalTokens)} tokens / {initial.tokenUsage.topPurpose.calls} 次）
              </div>
              <p className="mt-1 text-amber-900/80 dark:text-amber-200/80">
                优化建议：{initial.tokenUsage.topPurpose.tip}
              </p>
            </div>
          )}

          <div className="grid grid-cols-1 items-start gap-4 xl:grid-cols-2">
          <section className="card space-y-3 p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-ui-body-sm font-semibold text-ink">各步骤 Token 消耗分布（近 {initial.windowDays} 天）</h2>
              <span className="text-ui-caption text-ink-4">
                {initial.insightsPolicy.enabled
                  ? `10字段拆解门控：≥${initial.insightsPolicy.minScore}分 或 相关≥${initial.insightsPolicy.minRelevance} · 近${initial.insightsPolicy.maxAgeDays}天 · 日上限 ${initial.insightsPolicy.dailyCap} 篇`
                  : "10字段拆解：手动按需模式（0 后台消耗，详情页按需点击生成）"}
              </span>
            </div>
            {initial.tokenUsage.byPurpose.length === 0 ? (
              <p className="text-ui-label text-ink-4">统计窗口内暂无 LLM 调用记录。</p>
            ) : (
              <div className="space-y-2.5">
                {initial.tokenUsage.byPurpose.map((row) => (
                  <div key={row.purpose} className="space-y-1 text-ui-caption">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <span className="font-medium text-ink">{row.label}</span>
                        <span className="mono ml-2 text-ink-4">{row.purpose}</span>
                      </div>
                      <div className="num text-ink-2">
                        {fmtTokens(row.totalTokens)} ({row.sharePct}%) · {row.calls} 次
                        {row.failed > 0 && <span className="ml-1 text-hot">失败 {row.failed}</span>}
                      </div>
                    </div>
                    <div className="h-2 overflow-hidden rounded-full bg-bg-sunk">
                      <div className="h-full rounded-full bg-accent" style={{ width: `${Math.max(2, row.sharePct)}%` }} />
                    </div>
                    <div className="text-ink-4">{row.tip}</div>
                  </div>
                ))}
              </div>
            )}
          </section>

          <div className="space-y-4">
          {initial.tokenUsage.dailySeries.length > 0 && (
            <section className="card space-y-3 p-4">
              <h2 className="text-ui-body-sm font-semibold text-ink">近 14 天每日 Token 趋势</h2>
              <div className="flex items-end gap-1.5 overflow-x-auto pt-2" style={{ minHeight: "120px" }}>
                {initial.tokenUsage.dailySeries.map((d) => {
                  const pct = Math.max(4, Math.round((d.tokens / maxDailyTokens) * 100));
                  return (
                    <div key={d.day} className="flex min-w-[38px] flex-1 flex-col items-center gap-1" title={`${d.day}: ${fmtTokens(d.tokens)} tokens / ${d.calls} 次`}>
                      <span className="num text-ui-micro-6 text-ink-4">{fmtTokens(d.tokens)}</span>
                      <div className="w-full rounded-t bg-accent/80" style={{ height: `${Math.round((pct * 80) / 100)}px` }} />
                      <span className="num text-ui-micro-6 text-ink-4">{d.day.slice(5)}</span>
                    </div>
                  );
                })}
              </div>
            </section>
          )}

          {initial.scoreDistribution && initial.scoreDistribution.total > 0 && (
            <section className="card space-y-3 p-4 text-ui-caption-lg">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="text-ui-body-sm font-semibold text-ink">前 5% 精选阈值实时试算器（基于近 30 天 {initial.scoreDistribution.total} 篇已打分文献）</h2>
                <div className="flex flex-wrap gap-2 text-ui-caption text-ink-3">
                  <button type="button" onClick={() => setSimThreshold(initial.scoreDistribution!.p95 ?? 84)} className="rounded bg-bg-sunk px-2 py-0.5 hover:text-accent">
                    前5%: {initial.scoreDistribution.p95 ?? "—"}分
                  </button>
                  <button type="button" onClick={() => setSimThreshold(initial.scoreDistribution!.p90 ?? 80)} className="rounded bg-bg-sunk px-2 py-0.5 hover:text-accent">
                    前10%: {initial.scoreDistribution.p90 ?? "—"}分
                  </button>
                  <button type="button" onClick={() => setSimThreshold(initial.scoreDistribution!.p80 ?? 75)} className="rounded bg-bg-sunk px-2 py-0.5 hover:text-accent">
                    前20%: {initial.scoreDistribution.p80 ?? "—"}分
                  </button>
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-3">
                <input
                  type="range"
                  min={50}
                  max={95}
                  value={simThreshold}
                  onChange={(e) => setSimThreshold(Number(e.target.value))}
                  className="min-w-[200px] flex-1 accent-accent"
                />
                <span className="num text-ui-caption text-ink">
                  门槛 <strong className="text-accent">{simThreshold} 分</strong> → 入选 <strong>{simStats.selected}</strong> 篇（占比 <strong>{simStats.pct}%</strong>）
                </span>
              </div>
              <p className="text-ui-caption text-ink-4">确认最合适的分值后，直接写入 industry/selection.ts 的 thresholds.T1 即可。</p>
            </section>
          )}

          {initial.tokenUsage.recentFailures && initial.tokenUsage.recentFailures.length > 0 && (
            <section className="card space-y-2.5 p-4">
              <h2 className="text-ui-body-sm font-semibold text-ink">近期 LLM 失败原因 Top 8 诊断（查清无效重试）</h2>
              <ul className="space-y-1.5 text-ui-caption">
                {initial.tokenUsage.recentFailures.map((f, idx) => (
                  <li key={`${f.purpose}-${idx}`} className="flex flex-wrap items-start justify-between gap-2 rounded-lg bg-bg-sunk/60 px-3 py-2">
                    <div className="min-w-0 flex-1">
                      <span className="font-semibold text-ink">{f.label}</span>
                      <span className="mono ml-1.5 text-ink-4">{f.purpose}</span>
                      <p className="mt-0.5 break-all text-hot">{f.error}</p>
                    </div>
                    <span className="num shrink-0 rounded-full bg-hot-soft px-2 py-0.5 font-medium text-hot">{f.count} 次</span>
                  </li>
                ))}
              </ul>
            </section>
          )}
          </div>
          </div>

          <section className="card space-y-3 p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-ui-body-sm font-semibold text-ink">调用次数熔断预算（填入 0 可立即停用对应服务）</h2>
              {budgetMsg && <span className="text-ui-caption text-accent">{budgetMsg}</span>}
            </div>
            <div className="overflow-x-auto">
              <table className="w-full min-w-[600px] text-left text-ui-caption">
                <thead>
                  <tr className="border-b border-line text-ink-4">
                    <th className="sticky left-0 z-10 bg-surface py-2 pr-3">服务</th>
                    <th className="py-2 pr-3">近1h/24h已用</th>
                    <th className="py-2 pr-2">每分钟上限</th>
                    <th className="py-2 pr-2">每小时上限</th>
                    <th className="py-2 pr-2">每天上限</th>
                    <th className="py-2">操作</th>
                  </tr>
                </thead>
                <tbody>
                  {budgets.map((b) => {
                    const draft = budgetDrafts[b.service] ?? { perMinute: String(b.perMinute), perHour: String(b.perHour), perDay: String(b.perDay) };
                    return (
                      <tr key={b.service} className="border-b border-line-soft last:border-0">
                        <td className="sticky left-0 z-10 bg-surface py-2 pr-3">
                          <div className="font-medium text-ink">{b.service}</div>
                          {b.note && <div className="text-ink-4">{b.note}</div>}
                        </td>
                        <td className="num py-2 pr-3 text-ink-2">{b.usedHour} / {b.usedDay}</td>
                        <td className="py-2 pr-2">
                          <input
                            type="number"
                            min={0}
                            value={draft.perMinute}
                            onChange={(e) => setBudgetDrafts((p) => ({ ...p, [b.service]: { ...draft, perMinute: e.target.value } }))}
                            className="w-20 rounded border border-line bg-bg px-2 py-1 text-ink"
                          />
                        </td>
                        <td className="py-2 pr-2">
                          <input
                            type="number"
                            min={0}
                            value={draft.perHour}
                            onChange={(e) => setBudgetDrafts((p) => ({ ...p, [b.service]: { ...draft, perHour: e.target.value } }))}
                            className="w-24 rounded border border-line bg-bg px-2 py-1 text-ink"
                          />
                        </td>
                        <td className="py-2 pr-2">
                          <input
                            type="number"
                            min={0}
                            value={draft.perDay}
                            onChange={(e) => setBudgetDrafts((p) => ({ ...p, [b.service]: { ...draft, perDay: e.target.value } }))}
                            className="w-24 rounded border border-line bg-bg px-2 py-1 text-ink"
                          />
                        </td>
                        <td className="py-2">
                          <button
                            type="button"
                            disabled={budgetBusy === b.service}
                            onClick={() => void saveBudget(b.service)}
                            className="rounded bg-accent px-2.5 py-1 font-medium text-white hover:opacity-90 disabled:opacity-50"
                          >
                            保存
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </section>
        </div>
      )}

      {tab === "sources" && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center gap-2 text-ui-caption">
            {([
              ["all", `全部 (${sources.length})`],
              ["ok", `正常 (${sources.filter((s) => s.enabled && s.health === "ok").length})`],
              ["failing", `异常 (${sources.filter((s) => s.health === "failing" || s.health === "degraded").length})`],
              ["paused", `已暂停 (${sources.filter((s) => !s.enabled).length})`],
            ] as const).map(([key, label]) => (
              <button
                key={key}
                type="button"
                onClick={() => setSourceFilter(key)}
                className={`rounded-full px-3 py-1 transition-colors ${sourceFilter === key ? "bg-accent font-medium text-white" : "border border-line bg-surface text-ink-2 hover:text-ink"}`}
              >
                {label}
              </button>
            ))}
            <input
              type="text"
              value={sourceQuery}
              onChange={(e) => setSourceQuery(e.target.value)}
              placeholder="搜索信源名称 / ID"
              className="min-w-[180px] flex-1 rounded-full border border-line bg-surface px-3 py-1 text-ink placeholder:text-ink-4"
            />
            <button
              type="button"
              disabled={sourceBusyId === "__bulk__"}
              onClick={() => void runBulkPause("missing_key")}
              className="rounded-full border border-amber-500/40 bg-amber-500/10 px-3 py-1 font-medium text-amber-800 hover:bg-amber-500/20 disabled:opacity-50 dark:text-amber-200"
            >
              一键暂停无 Key 信源
            </button>
            <button
              type="button"
              disabled={sourceBusyId === "__bulk__"}
              onClick={() => void runBulkPause("failing_or_missing_key")}
              className="rounded-full border border-hot/40 bg-hot-soft px-3 py-1 font-medium text-hot hover:opacity-90 disabled:opacity-50"
            >
              一键暂停全部失败/降级信源
            </button>
            <button
              type="button"
              disabled={sourceBusyId === "__bulk__"}
              onClick={() => void runBulkResume()}
              className="rounded-full border border-emerald-500/40 bg-emerald-500/10 px-3 py-1 font-medium text-emerald-700 hover:bg-emerald-500/20 disabled:opacity-50 dark:text-emerald-300"
            >
              一键恢复期刊源
            </button>
            <Link
              to="/all?journals=1"
              className="rounded-full border border-line bg-surface px-3 py-1 font-medium text-ink-2 hover:border-accent hover:text-accent"
            >
              查看完整在检期刊目录 →
            </Link>
          </div>
          {sourceMsg && <p className="rounded-lg bg-bg-sunk px-3 py-2 text-ui-caption text-ink-2">{sourceMsg}</p>}
          <div className="grid grid-cols-1 gap-2.5 xl:grid-cols-2">
            {filteredSources.map((s) => {
              const h = !s.enabled ? HEALTH_META.paused! : (HEALTH_META[s.health] ?? HEALTH_META.unknown!);
              const busy = sourceBusyId === s.id;
              return (
                <div key={s.id} className="card flex h-full min-w-0 flex-col gap-2 p-3 sm:flex-row sm:items-center sm:justify-between">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-1.5 text-ui-caption">
                      <span className={`rounded-full px-2 py-0.5 font-medium ${h.cls}`}>{h.label}</span>
                      <span className="font-semibold text-ink">{s.name}</span>
                      <span className="mono text-ink-4">
                        {s.kind} · {s.tier} · {s.id.startsWith("gh-") ? "每月(30d)" : `${s.intervalMinutes}m`}
                        {fmtShortOkTime(s.lastOkAt) ? ` · 最近成功 ${fmtShortOkTime(s.lastOkAt)}` : ""}
                      </span>
                    </div>
                    {s.lastError && <p className="mt-1 truncate text-ui-caption text-hot">{s.lastError}</p>}
                  </div>
                  <div className="flex shrink-0 items-center gap-2 text-ui-caption">
                    {s.kind !== "external" && !s.id.startsWith("gh-") && (
                      <select
                        value={s.intervalMinutes >= 1440 ? 1440 : 720}
                        disabled={busy}
                        onChange={(e) => void changeSourceInterval(s.id, s.name, Number(e.target.value))}
                        className="rounded border border-line bg-bg px-1.5 py-1 text-ink-2"
                        title="调整抓取周期"
                      >
                        <option value={720}>12h</option>
                        <option value={1440}>24h</option>
                      </select>
                    )}
                    {(s.kind !== "external" || MANUAL_EXTERNAL_SOURCES.has(s.id)) && (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void fetchSource(s.id, s.name)}
                        className="rounded border border-line bg-bg px-2.5 py-1 text-ink-2 hover:border-accent hover:text-accent disabled:opacity-50"
                      >
                        立即抓取
                      </button>
                    )}
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void toggleSource(s.id, s.name, !s.enabled)}
                      className="rounded border border-line bg-bg px-2.5 py-1 text-ink-2 hover:text-ink disabled:opacity-50"
                    >
                      {s.enabled ? "暂停" : "启用"}
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {tab === "wechat" && (
        <div className="card space-y-4 p-5 text-ui-caption-lg">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-ui-body-sm font-semibold text-ink">微信每日科研早报 2.0（每天北京时间 08:10 · 14 天去重）</h2>
              <p className="mt-1 text-ink-3">
                当前状态：{wechatState.configured ? `已配置（通道：${wechatState.channel}）` : "未配置"} · 最近发送：{wechatState.lastPushedDate ?? "暂无"}
              </p>
              <p className="mt-0.5 text-ui-caption text-ink-4">
                编排顺序：⏰ 14 天内截止/提醒 → 🎯 大佬 PI 新作与预印本转正 → 🔥 近 36h 高分必读双语论文 → 📡 近 24h 热点快讯 → 🧬 近 7d 真实软件发版与新数据集 → 📈 周一趋势与额度周报（自动排除已归档/噪声与已推历史）。
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={wechatPreviewBusy}
                onClick={() => void loadWechatPreview(false)}
                className="rounded-lg border border-line bg-surface px-3.5 py-2 text-ui-caption font-medium text-ink-2 hover:border-accent hover:text-accent disabled:opacity-50"
              >
                {wechatPreviewBusy ? "生成中..." : "预览今日早报（不发送）"}
              </button>
              <button
                type="button"
                disabled={wechatPreviewBusy}
                onClick={() => void loadWechatPreview(true)}
                className="rounded-lg border border-line bg-surface px-3 py-2 text-ui-caption text-ink-3 hover:border-accent hover:text-accent disabled:opacity-50"
              >
                预览含周一周报
              </button>
              <button
                type="button"
                disabled={wechatBusy || !wechatState.configured}
                onClick={() => void testWechat()}
                className="rounded-lg bg-accent px-4 py-2 text-ui-caption font-medium text-white hover:opacity-90 disabled:opacity-50"
              >
                {wechatBusy ? "发送中..." : "立即发送测试早报"}
              </button>
            </div>
          </div>
          {wechatResult && (
            <pre className="overflow-x-auto rounded-lg bg-bg-sunk p-3 text-ui-caption text-ink-2">{wechatResult}</pre>
          )}
          {wechatPreview && (
            <div className="space-y-3 rounded-xl border border-line bg-bg-sunk/45 p-4">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line-soft pb-2.5 text-ui-caption">
                <div className="flex flex-wrap items-center gap-2 text-ink-3">
                  <span className="font-semibold text-ink">{wechatPreview.title}</span>
                  <span className="num rounded-full border border-line bg-surface px-2 py-0.5 text-[11px]">
                    {wechatPreview.byteLength} UTF-8 字节
                  </span>
                  {wechatPreview.wouldSkipQuietDay && (
                    <span className="rounded-full bg-amber-500/15 px-2 py-0.5 text-[11px] text-amber-700 dark:text-amber-300">
                      今日无增量（定时任务将静默免打扰）
                    </span>
                  )}
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-[11px] text-ink-4">
                    节点 {wechatPreview.counts.deadlines} · PI/转正 {wechatPreview.counts.piAndUpgrades} · 必读 {wechatPreview.counts.mustRead} · 热点 {wechatPreview.counts.hotAlerts} · 软/数 {wechatPreview.counts.updates}
                  </span>
                  <button
                    type="button"
                    onClick={() => void copyText(wechatPreview.markdown).then(() => setWechatResult("已复制早报 Markdown。"))}
                    className="shrink-0 rounded border border-line bg-surface px-2 py-0.5 text-[11px] text-ink-2 hover:border-accent hover:text-accent"
                  >
                    复制 MD
                  </button>
                </div>
              </div>
              <div className="rounded-lg border border-line-soft bg-surface p-4">
                <MarkdownPreview content={wechatPreview.markdown} />
              </div>
            </div>
          )}
          <p className="text-ui-caption text-ink-4">
            支持三种通道（在 .env 任填一种并重启 api/worker）：WECHAT_WEBHOOK_URL（企业微信群机器人）、WECHAT_SERVERCHAN_SENDKEY（Server酱 / Server酱³）、WECHAT_PUSHPLUS_TOKEN（PushPlus）。
          </p>
        </div>
      )}

      {tab === "synthesis" && (
        <div className="space-y-4">
          <div className="card space-y-3 p-4 text-ui-caption-lg">
            <h2 className="text-ui-body-sm font-semibold text-ink">基金选题与研究空白合成器</h2>
            <p className="text-ui-caption text-ink-3">
              汇总同一收藏标签或科研趋势主题下的多篇论文，提炼研究共识、证据缺口、可迁移方法与基金科学问题草案。默认使用「零 Token 结构化合成」，不消耗模型额度。
            </p>
            <div className="grid gap-2.5 sm:grid-cols-3">
              <select
                value={synSourceType}
                onChange={(e) => {
                  const next = e.target.value as "bookmark_tag" | "trend_topic";
                  setSynSourceType(next);
                  setSynSourceValue(next === "bookmark_tag" ? (initial.availableBookmarkTags[0]?.tag ?? "__all__") : (initial.availableTrendTopics[0]?.slug ?? ""));
                }}
                className="rounded-lg border border-line bg-bg px-2.5 py-2 text-ink"
              >
                <option value="bookmark_tag">按收藏夹标签</option>
                <option value="trend_topic">按科研趋势主题</option>
              </select>
              <select
                value={synSourceValue}
                onChange={(e) => setSynSourceValue(e.target.value)}
                className="rounded-lg border border-line bg-bg px-2.5 py-2 text-ink"
              >
                {synSourceType === "bookmark_tag" ? (
                  <>
                    <option value="__all__">全部收藏文献</option>
                    {initial.availableBookmarkTags.map((t) => (
                      <option key={t.tag} value={t.tag}>#{t.tag} ({t.count})</option>
                    ))}
                  </>
                ) : (
                  initial.availableTrendTopics.map((t) => (
                    <option key={t.slug} value={t.slug}>{t.name} ({t.count30d})</option>
                  ))
                )}
              </select>
              <select
                value={synMode}
                onChange={(e) => setSynMode(e.target.value as "deterministic" | "llm")}
                className="rounded-lg border border-line bg-bg px-2.5 py-2 text-ink"
              >
                <option value="deterministic">零 Token 结构化合成（免费）</option>
                <option value="llm">AI 深度立项合成（单次约 3–6k tokens）</option>
              </select>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={synBusy}
                onClick={() => void runSynthesis()}
                className="rounded-lg bg-accent px-4 py-1.5 text-ui-caption font-medium text-white hover:opacity-90 disabled:opacity-50"
              >
                {synBusy ? "合成中..." : "生成研究空白报告"}
              </button>
              {synResult && (
                <>
                  <button
                    type="button"
                    onClick={async () => {
                      const ok = await tryCopyText(synResult.markdown);
                      setSynMsg(ok ? "已复制 Markdown 报告。" : "复制失败。");
                    }}
                    className="rounded-lg border border-line px-3 py-1.5 text-ui-caption text-ink-2 hover:border-accent hover:text-accent"
                  >
                    复制 Markdown
                  </button>
                  <button
                    type="button"
                    onClick={downloadSynthesis}
                    className="rounded-lg border border-line px-3 py-1.5 text-ui-caption text-ink-2 hover:border-accent hover:text-accent"
                  >
                    下载 .md
                  </button>
                </>
              )}
              {synMsg && <span className="text-ui-caption text-ink-3">{synMsg}</span>}
            </div>
          </div>
          {synResult && (
            <pre className="card overflow-x-auto whitespace-pre-wrap p-5 font-sans text-ui-body-sm leading-relaxed text-ink">
              {synResult.markdown}
            </pre>
          )}
        </div>
      )}
    </div>
  );
}
