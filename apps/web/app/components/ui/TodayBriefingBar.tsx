// Compact client-hydrated daily research briefing bar displayed on the home page.
import { useEffect, useState } from "react";
import { Link } from "../../lib/link";
import { canSyncLocalServer } from "../../lib/local-state";

interface TodayBriefingResponse {
  date: string;
  todayArticles: number;
  todaySelected: number;
  recentPreprintUpgrades7d: number;
  recentSoftwareUpdates7d: number;
  todayTokens: number;
  wechatConfigured: boolean;
  wechatLastPushedDate: string | null;
}

function fmtTokens(n: number): string {
  if (!n || n <= 0) return "0";
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k`;
  return String(Math.round(n));
}

export function TodayBriefingBar({ variant = "bar" }: { variant?: "bar" | "inline" }) {
  const [data, setData] = useState<TodayBriefingResponse | null>(null);

  useEffect(() => {
    if (!canSyncLocalServer()) return;
    let cancelled = false;
    void fetch("/api/site/evobio/briefing", { headers: { Accept: "application/json" } })
      .then(async (res) => {
        if (!res.ok) return;
        const json = (await res.json()) as TodayBriefingResponse;
        if (!cancelled) setData(json);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  if (!data) return null;

  const sentToday = data.wechatConfigured && data.wechatLastPushedDate === data.date;
  const wechatText = !data.wechatConfigured
    ? "微信未配置"
    : sentToday
      ? "微信早报已发"
      : "微信待发送";

  if (variant === "inline") {
    const wechatShort = !data.wechatConfigured
      ? "未配微信"
      : sentToday
        ? "早报已发"
        : "早报待发";
    const wechatDot = !data.wechatConfigured
      ? "bg-slate-400"
      : sentToday
        ? "bg-emerald-500"
        : "bg-amber-400";
    return (
      <div className="hidden min-w-0 flex-wrap items-center gap-x-2.5 gap-y-1 rounded-full border border-line-soft bg-surface/80 px-3 py-1 text-[11px] text-ink-3 lg:inline-flex">
        <span className="num">入库 <strong className="text-ink">{data.todayArticles}</strong></span>
        <span className="num">精选 <strong className="text-accent">{data.todaySelected}</strong></span>
        {data.recentPreprintUpgrades7d > 0 && (
          <span className="num">7天转正 <strong className="text-emerald-700 dark:text-emerald-300">{data.recentPreprintUpgrades7d}</strong></span>
        )}
        <Link to="/console?tab=tokens" className="num hover:text-accent">
          Token <strong className="text-ink">{fmtTokens(data.todayTokens)}</strong>
        </Link>
        <Link to="/console?tab=wechat" className="inline-flex items-center gap-1 hover:text-accent">
          <span className={`size-1.5 rounded-full ${wechatDot}`} aria-hidden="true" />
          {wechatShort}
        </Link>
        <Link to="/console" className="font-medium text-accent hover:underline">
          控制台 →
        </Link>
      </div>
    );
  }

  return (
    <div className="mb-4 flex flex-wrap items-center gap-x-3 gap-y-1.5 rounded-tile border border-line bg-surface px-3.5 py-2 text-ui-caption text-ink-3">
      <span className="font-semibold text-ink">今日简报</span>
      <span className="num">入库 <strong className="text-ink">{data.todayArticles}</strong></span>
      <span className="num">精选 <strong className="text-accent">{data.todaySelected}</strong></span>
      {data.recentPreprintUpgrades7d > 0 && (
        <span className="num">7天转正 <strong className="text-emerald-700 dark:text-emerald-300">{data.recentPreprintUpgrades7d}</strong></span>
      )}
      {data.recentSoftwareUpdates7d > 0 && (
        <span className="num">7天软件更新 <strong className="text-ink">{data.recentSoftwareUpdates7d}</strong></span>
      )}
      <Link to="/console?tab=tokens" className="num hover:text-accent">
        今日 Token <strong className="text-ink">{fmtTokens(data.todayTokens)}</strong>
      </Link>
      <Link to="/console?tab=wechat" className="hover:text-accent">{wechatText}</Link>
      <Link to="/console" className="ml-auto font-medium text-accent hover:underline">
        控制台 →
      </Link>
    </div>
  );
}
