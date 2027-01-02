import { useEffect, useRef, useState } from "react";
import { useLoaderData } from "react-router";
import { apiGet, cachedPage } from "@aihot/web/lib/api.server";
import { pageReuse } from "@aihot/web/lib/page-reuse";
import { Link } from "@aihot/web/lib/link";
import { L } from "@aihot/web/lib/i18n";
import { PhoneBar } from "@aihot/web/components/shell/PhoneBar";
import { ProjectAttachButton } from "@aihot/web/components/ui/ProjectAttachButton";
import { TrendSparklineSvg } from "@aihot/web/components/ui/ScholarlyMicroCharts";
import type { Screen } from "@aihot/web/components/shell/screens";
import type {
  ResearchTrendItem,
  TopicsEnrichmentResponse,
  TrendCocoonSignal,
  TrendHorizonKey,
  TrendNetworkResponse,
  TrendsResponse,
  TrendStatus,
} from "../shared/types";

export const handle: Screen = { tab: "me", name: L("科研趋势", "Trends") };
export { pageHeaders as headers } from "@aihot/web/lib/api.server";

const STATUS_META: Record<TrendStatus, { label: string; badge: string; color: string }> = {
  surging: { label: "快速增长", badge: "bg-rose-500/15 text-rose-700 dark:text-rose-300", color: "#e11d48" },
  emerging: { label: "潜在新兴", badge: "bg-amber-500/15 text-amber-700 dark:text-amber-300", color: "#d97706" },
  growing: { label: "持续增长", badge: "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300", color: "#059669" },
  single_lab_spike: { label: "单一团队集中", badge: "bg-purple-500/15 text-purple-700 dark:text-purple-300", color: "#7c3aed" },
  stable: { label: "相对稳定", badge: "bg-blue-500/15 text-blue-700 dark:text-blue-300", color: "#2563eb" },
  cooling: { label: "热度回落", badge: "bg-slate-500/15 text-slate-700 dark:text-slate-300", color: "#64748b" },
  low_base: { label: "样本积累中", badge: "bg-bg-sunk text-ink-3", color: "#94a3b8" },
};

const COCOON_BADGE_STYLE: Record<TrendCocoonSignal, string> = {
  global_confirmed: "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300",
  preprint_leading: "bg-sky-500/15 text-sky-700 dark:text-sky-300",
  local_bias_only: "bg-amber-500/15 text-amber-700 dark:text-amber-300",
  global_blindspot: "bg-rose-500/15 text-rose-700 dark:text-rose-300",
  aligned_quiet: "bg-bg-sunk text-ink-3",
};

const TAXON_LABEL: Record<string, string> = {
  fish_aquatic: "鱼类/水生",
  plant: "植物",
  invertebrate: "无脊椎动物",
  microbe: "微生物",
  vertebrate: "脊椎动物",
  other: "通用/其他",
};

const STATUS_TABS: Array<{ key: TrendStatus | "all"; label: string }> = [
  { key: "all", label: "全部方向" },
  { key: "surging", label: "快速增长" },
  { key: "emerging", label: "潜在新兴" },
  { key: "growing", label: "持续增长" },
  { key: "single_lab_spike", label: "单一团队集中" },
  { key: "stable", label: "相对稳定" },
  { key: "cooling", label: "热度回落" },
];

const SOURCE_TABS: Array<{ key: "all" | "curated" | "discovered"; label: string }> = [
  { key: "all", label: "全部来源" },
  { key: "curated", label: "预设主题" },
  { key: "discovered", label: "动态发现" },
];

const HORIZON_TABS: Array<{ key: TrendHorizonKey; label: string }> = [
  { key: "1m", label: "每月 (1M)" },
  { key: "6m", label: "每半年 (6M)" },
  { key: "1y", label: "每年 (1Y)" },
  { key: "2y", label: "每两年 (2Y)" },
];

function buildTrendsUrl(opts: { status?: string; source?: string; horizon?: string; topic?: string | null }): string {
  const params = new URLSearchParams();
  if (opts.status && opts.status !== "all") params.set("status", opts.status);
  if (opts.source && opts.source !== "all") params.set("source", opts.source);
  if (opts.horizon && opts.horizon !== "1m") params.set("horizon", opts.horizon);
  if (opts.topic) params.set("topic", opts.topic);
  const qs = params.toString();
  return qs ? `/trends?${qs}` : "/trends";
}

function YearlyTrendSvg({ yearlyCounts }: { yearlyCounts: Record<string, number> }) {
  const entries = Object.entries(yearlyCounts).sort(([a], [b]) => a.localeCompare(b));
  const [chartMode, setChartMode] = useState<"bar" | "line">("bar");
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);
  if (entries.length === 0) return null;
  const maxVal = Math.max(1, ...entries.map(([, v]) => v));
  const width = 560;
  const height = 148;
  const padX = 28;
  const padTop = 20;
  const padBottom = 26;
  const chartW = width - padX * 2;
  const chartH = height - padTop - padBottom;
  const slotW = chartW / entries.length;
  const barW = Math.max(10, Math.min(34, slotW * 0.62));

  const points = entries.map(([year, val], idx) => {
    const cx = padX + idx * slotW + slotW / 2;
    const h = val > 0 ? Math.max(4, Math.round((val / maxVal) * chartH)) : 1;
    const y = padTop + chartH - h;
    return { year, val, cx, x: padX + idx * slotW + (slotW - barW) / 2, h, y };
  });

  const activeIdx = hoverIdx !== null && points[hoverIdx] ? hoverIdx : points.length - 1;
  const activePt = points[activeIdx]!;
  const prevVal = activeIdx > 0 ? points[activeIdx - 1]!.val : null;
  const yoyPct = prevVal !== null && prevVal > 0 ? Math.round(((activePt.val - prevVal) / prevVal) * 100) : null;
  const peakPt = points.reduce((best, p) => (p.val > best.val ? p : best), points[0]!);
  const linePath = points.map((p, i) => `${i === 0 ? "M" : "L"}${p.cx.toFixed(1)},${p.y.toFixed(1)}`).join(" ");
  const areaPath = `${linePath} L${points[points.length - 1]!.cx.toFixed(1)},${(padTop + chartH).toFixed(1)} L${points[0]!.cx.toFixed(1)},${(padTop + chartH).toFixed(1)} Z`;

  return (
    <div className="rounded-lg border border-line-soft bg-surface p-3">
      <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2 text-ui-caption">
        <div className="font-semibold text-ink-3">近 10 年年度发文走势（融合 OpenAlex 基线）</div>
        <div className="flex items-center gap-2">
          <span className="num text-ink-2">
            <strong>{activePt.year} 年</strong> · {activePt.val} 篇
            {yoyPct !== null && (
              <span className={`ml-1 ${yoyPct >= 0 ? "text-emerald-700 dark:text-emerald-400" : "text-rose-600 dark:text-rose-400"}`}>
                {yoyPct >= 0 ? "+" : ""}{yoyPct}%
              </span>
            )}
            <span className="ml-2 text-ink-4">峰值 {peakPt.year}({peakPt.val})</span>
          </span>
          <div className="inline-flex rounded-full border border-line bg-bg p-0.5">
            <button
              type="button"
              onClick={() => setChartMode("bar")}
              className={`rounded-full px-2 py-0.5 ${chartMode === "bar" ? "bg-surface font-medium text-ink shadow-sm" : "text-ink-4 hover:text-ink"}`}
            >
              柱状
            </button>
            <button
              type="button"
              onClick={() => setChartMode("line")}
              className={`rounded-full px-2 py-0.5 ${chartMode === "line" ? "bg-surface font-medium text-ink shadow-sm" : "text-ink-4 hover:text-ink"}`}
            >
              折线
            </button>
          </div>
        </div>
      </div>
      <svg viewBox={`0 0 ${width} ${height}`} className="block w-full" role="img" aria-label="近10年年度发文走势" onMouseLeave={() => setHoverIdx(null)}>
        <line x1={padX} y1={padTop + chartH} x2={width - padX} y2={padTop + chartH} stroke="currentColor" className="text-line-soft" strokeWidth={1} />
        {chartMode === "line" && (
          <>
            <path d={areaPath} fill="currentColor" className="text-accent/12" />
            <path d={linePath} fill="none" stroke="currentColor" className="text-accent" strokeWidth={2} strokeLinejoin="round" />
          </>
        )}
        {points.map((p, idx) => {
          const isActive = idx === hoverIdx;
          return (
            <g key={p.year} className="cursor-pointer" onMouseEnter={() => setHoverIdx(idx)} onClick={() => setHoverIdx(idx)}>
              <rect x={padX + idx * slotW} y={padTop} width={slotW} height={chartH + padBottom} fill="transparent" />
              {chartMode === "bar" ? (
                <rect
                  x={p.x}
                  y={p.y}
                  width={barW}
                  height={p.h}
                  rx={3}
                  fill="currentColor"
                  className={isActive ? "text-accent" : p.val > 0 ? "text-accent/70" : "text-line-soft"}
                />
              ) : (
                <circle
                  cx={p.cx}
                  cy={p.y}
                  r={isActive ? 5 : 3.2}
                  fill="currentColor"
                  className={isActive ? "text-ink" : "text-accent"}
                />
              )}
              <text x={p.cx} y={Math.max(12, p.y - 5)} textAnchor="middle" fontSize={isActive ? 10 : 9} fontWeight={isActive ? 700 : 400} fill="currentColor" className={isActive ? "text-ink" : "text-ink-3"}>
                {p.val > 0 ? p.val : ""}
              </text>
              <text x={p.cx} y={height - 8} textAnchor="middle" fontSize={10} fontWeight={isActive ? 700 : 400} fill="currentColor" className={isActive ? "text-ink" : "text-ink-4"}>
                {p.year.slice(2)}
              </text>
            </g>
          );
        })}
      </svg>
    </div>
  );
}

function HorizonComparisonSvg({ horizons }: { horizons: NonNullable<ResearchTrendItem["horizons"]> }) {
  const [hoverKey, setHoverKey] = useState<TrendHorizonKey | null>(null);
  const rows = HORIZON_TABS.map((ht) => ({ ...ht, m: horizons[ht.key] }));
  const maxVal = Math.max(1, ...rows.flatMap((r) => [r.m.currentCount, r.m.previousCount]));
  const width = 560;
  const height = 132;
  const padX = 28;
  const padTop = 18;
  const padBottom = 26;
  const chartW = width - padX * 2;
  const chartH = height - padTop - padBottom;
  const groupW = chartW / rows.length;
  const barW = Math.min(26, groupW * 0.28);
  const active = hoverKey ? rows.find((r) => r.key === hoverKey) : rows[0];

  return (
    <div className="rounded-lg border border-line-soft bg-surface p-3">
      <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2 text-ui-caption">
        <span className="font-semibold text-ink-3">四周期「本期 vs 上期」产出对比</span>
        {active && (
          <span className="num text-ink-2">
            <strong>{active.label}</strong>：本期 {active.m.currentCount} · 上期 {active.m.previousCount} · {active.m.growthFold.toFixed(2)}x ({active.m.growthPct >= 0 ? "+" : ""}{Math.round(active.m.growthPct)}%)
          </span>
        )}
      </div>
      <svg viewBox={`0 0 ${width} ${height}`} className="block w-full" role="img" aria-label="四周期本期与上期对比" onMouseLeave={() => setHoverKey(null)}>
        <line x1={padX} y1={padTop + chartH} x2={width - padX} y2={padTop + chartH} stroke="currentColor" className="text-line-soft" strokeWidth={1} />
        {rows.map((r, idx) => {
          const cx = padX + idx * groupW + groupW / 2;
          const prevH = r.m.previousCount > 0 ? Math.max(3, Math.round((r.m.previousCount / maxVal) * chartH)) : 1;
          const curH = r.m.currentCount > 0 ? Math.max(3, Math.round((r.m.currentCount / maxVal) * chartH)) : 1;
          const isHover = hoverKey === r.key;
          return (
            <g key={r.key} className="cursor-pointer" onMouseEnter={() => setHoverKey(r.key)} onClick={() => setHoverKey(r.key)}>
              <rect x={padX + idx * groupW} y={padTop} width={groupW} height={chartH + padBottom} fill="transparent" />
              <rect x={cx - barW - 2} y={padTop + chartH - prevH} width={barW} height={prevH} rx={2} fill="currentColor" className={isHover ? "text-slate-500" : "text-slate-300 dark:text-slate-600"} />
              <rect x={cx + 2} y={padTop + chartH - curH} width={barW} height={curH} rx={2} fill="currentColor" className={isHover ? "text-accent" : "text-accent/80"} />
              <text x={cx} y={height - 8} textAnchor="middle" fontSize={10} fontWeight={isHover ? 700 : 400} fill="currentColor" className={isHover ? "text-ink" : "text-ink-4"}>
                {r.label.split(" ")[0]}
              </text>
            </g>
          );
        })}
      </svg>
    </div>
  );
}

function shortLabel(name: string, maxLen = 10): string {
  return name.length > maxLen ? `${name.slice(0, maxLen - 1)}…` : name;
}

function CooccurrenceSvg({
  network,
  selectedSlug,
}: {
  network: TrendNetworkResponse;
  selectedSlug: string | null;
}) {
  const nodes = network.nodes;
  if (nodes.length === 0) {
    return (
      <div className="rounded-xl border border-line-soft bg-bg-sunk/40 p-6 text-center text-ui-label text-ink-3">
        暂无共现网络数据，待论文积累后会自动生成主题关联图谱。
      </div>
    );
  }

  const width = 760;
  const height = 420;
  const cx = width / 2;
  const cy = height / 2;
  const rx = 250;
  const ry = 148;
  const maxCount = Math.max(1, ...nodes.map((n) => Math.max(n.count90d, n.count30d, 1)));
  const maxWeight = Math.max(1, ...network.edges.map((e) => Math.max(e.weight90d, e.weight365d, 1)));

  const positions = new Map<string, { x: number; y: number; r: number; angle: number }>();
  nodes.forEach((n, idx) => {
    const angle = (Math.PI * 2 * idx) / nodes.length - Math.PI / 2;
    const x = cx + Math.cos(angle) * rx;
    const y = cy + Math.sin(angle) * ry;
    const r = 8 + Math.round((Math.max(n.count90d, n.count30d) / maxCount) * 14);
    positions.set(n.slug, { x, y, r, angle });
  });

  return (
    <div className="overflow-x-auto rounded-xl border border-line-soft bg-surface p-2">
      <svg
        viewBox={`0 0 ${width} ${height}`}
        className="mx-auto block min-w-[600px] w-full max-w-[760px]"
        role="img"
        aria-label="研究主题共现关系网络"
      >
        <g>
          {network.edges.map((edge) => {
            const p1 = positions.get(edge.topicA);
            const p2 = positions.get(edge.topicB);
            if (!p1 || !p2) return null;
            const weight = Math.max(edge.weight90d, edge.weight365d);
            const active = !selectedSlug || selectedSlug === edge.topicA || selectedSlug === edge.topicB;
            const strokeWidth = 1 + (weight / maxWeight) * 4.5;
            return (
              <line
                key={`${edge.topicA}-${edge.topicB}`}
                x1={p1.x}
                y1={p1.y}
                x2={p2.x}
                y2={p2.y}
                stroke="currentColor"
                strokeWidth={strokeWidth}
                className={active ? "text-accent/55" : "text-line-soft opacity-40"}
              >
                <title>{`${edge.topicA} ↔ ${edge.topicB}（90d=${edge.weight90d}, 30d=${edge.weight30d}, 365d=${edge.weight365d}）`}</title>
              </line>
            );
          })}
        </g>

        <g>
          {nodes.map((node) => {
            const pos = positions.get(node.slug);
            if (!pos) return null;
            const isSelected = selectedSlug === node.slug;
            const meta = STATUS_META[node.status];
            const cos = Math.cos(pos.angle);
            const lx = pos.x + cos * (pos.r + 12);
            const ly = pos.y + Math.sin(pos.angle) * (pos.r + 12) + 4;
            const anchor = cos > 0.25 ? "start" : cos < -0.25 ? "end" : "middle";
            return (
              <Link key={node.slug} to={`/trends?topic=${encodeURIComponent(node.slug)}`}>
                <g className="cursor-pointer">
                  <title>{`${node.name}（${meta.label} · 30d=${node.count30d} · 90d=${node.count90d} · G_adj=${node.growthGAdj.toFixed(2)}）`}</title>
                  <circle
                    cx={pos.x}
                    cy={pos.y}
                    r={isSelected ? pos.r + 3 : pos.r}
                    fill={meta.color}
                    fillOpacity={isSelected ? 0.95 : 0.78}
                    stroke={isSelected ? "var(--color-ink, #111)" : "#fff"}
                    strokeWidth={isSelected ? 2.5 : 1.5}
                  />
                  <text
                    x={lx}
                    y={ly}
                    textAnchor={anchor}
                    fontSize={11}
                    fontWeight={isSelected ? 700 : 500}
                    fill="currentColor"
                    className={isSelected ? "text-ink" : "text-ink-2"}
                  >
                    {shortLabel(node.name, 11)}
                  </text>
                </g>
              </Link>
            );
          })}
        </g>
      </svg>
    </div>
  );
}

function SelectedTopicCard({
  topic,
  topicLink,
  closeHref,
}: {
  topic: ResearchTrendItem;
  topicLink?: { slug: string; name: string } | null;
  closeHref: string;
}) {
  const cardRef = useRef<HTMLElement>(null);
  useEffect(() => {
    cardRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest" });
  }, [topic.slug]);
  const meta = STATUS_META[topic.status];
  const bars = [
    { label: "近 7 天", value: topic.count7d },
    { label: "近 30 天", value: topic.count30d },
    { label: "前 90 天月均", value: Number(topic.monthlyBaseline.toFixed(1)) },
    { label: "近 90 天", value: topic.count90d },
    { label: "近 365 天", value: topic.count365d },
  ];
  const maxVal = Math.max(1, ...bars.map((b) => b.value));

  return (
    <section ref={cardRef} className="card mb-6 space-y-4 border-accent/40 p-4 lg:p-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-ui-body-plus font-semibold text-ink">{topic.name}</h2>
            <span className={`rounded-full px-2 py-0.5 text-ui-caption font-medium ${meta.badge}`}>
              {meta.label}
            </span>
            {topic.source === "discovered" && (
              <span className="rounded-full bg-bg-sunk px-2 py-0.5 text-ui-caption text-ink-3">动态发现</span>
            )}
            {topic.cocoon && (
              <span className={`rounded-full px-2 py-0.5 text-ui-caption font-medium ${COCOON_BADGE_STYLE[topic.cocoon.signal]}`}>
                {topic.cocoon.label}
              </span>
            )}
          </div>
          {topic.nameEn && <div className="mt-0.5 text-ui-caption-lg text-ink-4">{topic.nameEn}</div>}
          {topic.description && <p className="mt-1.5 text-ui-label text-ink-2">{topic.description}</p>}
          {topic.cocoon && (
            <p className="mt-1.5 rounded-md bg-bg-sunk/70 px-2.5 py-1.5 text-ui-caption text-ink-2">
              {topic.cocoon.detail}
            </p>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-3 text-ui-caption-lg">
          {topicLink && (
            <Link
              to={`/topics/${encodeURIComponent(topicLink.slug)}`}
              className="rounded-full border border-accent/40 bg-accent/10 px-2.5 py-0.5 text-ui-caption font-medium text-accent hover:bg-accent/20"
            >
              专题聚合：{topicLink.name} →
            </Link>
          )}
          <Link to={`/all?q=${encodeURIComponent(topic.nameEn || topic.name)}`} className="font-medium text-accent hover:underline">
            去全部动态检索该方向 →
          </Link>
          <Link to={closeHref} className="text-ink-3 hover:text-ink">
            清除选中 ×
          </Link>
        </div>
      </div>

      <div className="grid gap-4 md:grid-cols-2">
        <div className="space-y-2">
          <div className="text-ui-caption font-semibold text-ink-3">多时间窗口研究产出</div>
          {bars.map((b) => (
            <div key={b.label} className="grid grid-cols-[90px_1fr_44px] items-center gap-2 text-ui-caption-lg">
              <span className="text-ink-3">{b.label}</span>
              <div className="h-2.5 overflow-hidden rounded-full bg-bg-sunk">
                <div
                  className="h-full rounded-full bg-accent"
                  style={{ width: `${Math.max(b.value > 0 ? 4 : 0, (b.value / maxVal) * 100)}%` }}
                />
              </div>
              <span className="num text-right font-medium text-ink">{b.value}</span>
            </div>
          ))}
        </div>

        <div className="space-y-3 rounded-lg bg-bg-sunk p-3 text-ui-caption-lg">
          <div className="grid grid-cols-2 gap-2.5">
            <div>
              <div className="text-ink-4">校正增长指数 G_adj</div>
              <div className="num text-ui-body-plus font-semibold text-ink">
                {topic.growthGAdj >= 0 ? "+" : ""}{topic.growthGAdj.toFixed(2)}
              </div>
            </div>
            <div>
              <div className="text-ink-4">增长倍数 Fold</div>
              <div className="num text-ui-body-plus font-semibold text-ink">{topic.growthFold.toFixed(2)}x</div>
            </div>
            <div>
              <div className="text-ink-4">突发指数 Burst</div>
              <div className="num text-ui-body-plus font-semibold text-ink">{topic.burstScore.toFixed(2)}</div>
            </div>
            <div>
              <div className="text-ink-4">独立团队（30d）</div>
              <div className="num text-ui-body-plus font-semibold text-ink">{topic.independentTeams30d}</div>
            </div>
          </div>

          {topic.taxa30d.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5 border-t border-line-soft pt-2">
              <span className="text-ink-4">覆盖类群：</span>
              {topic.taxa30d.map((t) => (
                <span key={t} className="chip">{TAXON_LABEL[t] ?? t}</span>
              ))}
            </div>
          )}
        </div>
      </div>

      {topic.horizons && (
        <div className="space-y-3">
          <HorizonComparisonSvg horizons={topic.horizons} />
          <div className="grid grid-cols-2 gap-2.5 md:grid-cols-4">
          {HORIZON_TABS.map((ht) => {
            const globalM = topic.globalHorizons?.[ht.key] ?? topic.horizons![ht.key];
            const localM = topic.localHorizons?.[ht.key];
            const hasDual = Boolean(topic.globalHorizons && localM);
            return (
              <div key={ht.key} className="rounded-lg border border-line-soft bg-bg-sunk/40 p-2.5 text-ui-caption">
                <div className="flex items-center justify-between gap-1 font-medium text-ink-3">
                  <span>{ht.label}</span>
                  <span className="text-[10px] text-ink-4">{hasDual ? "全球滚动" : "本地"}</span>
                </div>
                <div className="num mt-1 text-ui-body-sm font-semibold text-ink">
                  {globalM.currentCount} <span className="font-normal text-ink-4">vs {globalM.previousCount}</span>
                </div>
                <div className={`num mt-0.5 font-medium ${globalM.growthG >= 0.3 ? "text-emerald-700 dark:text-emerald-400" : globalM.growthG <= -0.3 ? "text-slate-500" : "text-ink-2"}`}>
                  {globalM.growthFold.toFixed(2)}x · {globalM.growthPct >= 0 ? "+" : ""}{Math.round(globalM.growthPct)}%
                </div>
                {hasDual && localM && (
                  <div className="num mt-1 border-t border-line-soft pt-1 text-[10px] text-ink-4">
                    无偏核心刊：{localM.currentCount} vs {localM.previousCount}（{localM.growthFold.toFixed(2)}x）
                  </div>
                )}
              </div>
            );
          })}
          </div>
        </div>
      )}

      {topic.yearlyCounts && <YearlyTrendSvg yearlyCounts={topic.yearlyCounts} />}

      {topic.sampleArticles && topic.sampleArticles.length > 0 && (
        <div className="border-t border-line-soft pt-3">
          <div className="mb-2 text-ui-caption font-semibold text-ink-3">关联代表性研究</div>
          <ul className="space-y-1.5 text-ui-label">
            {topic.sampleArticles.map((art) => (
              <li key={art.articleId} className="flex flex-wrap items-center justify-between gap-2">
                <Link to={`/items/${art.articleId}`} className="min-w-0 flex-1 text-ink hover:text-accent">
                  {art.title}
                </Link>
                <span className="flex shrink-0 items-center gap-2 text-ui-caption text-ink-4">
                  <span>
                    {art.isPreprint ? "预印本 · " : ""}
                    {art.journal ? `${art.journal} · ` : ""}
                    {art.publishedAt ? art.publishedAt.slice(0, 10) : ""}
                  </span>
                  <ProjectAttachButton
                    itemKey={art.articleId}
                    itemKind="paper"
                    title={art.title}
                    url={`/items/${art.articleId}`}
                    sourceName={art.journal ?? "趋势研究"}
                  />
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}

export const { clientLoader, shouldRevalidate } = pageReuse<typeof loader>();

export async function loader({ request }: { request: Request }) {
  const url = new URL(request.url);
  const status = url.searchParams.get("status") || "all";
  const source = url.searchParams.get("source") || "all";
  const horizon = url.searchParams.get("horizon") || "1m";
  const topic = url.searchParams.get("topic") || "";
  const qs = new URLSearchParams({ status, source, horizon, limit: "60" });
  if (topic) qs.set("topic", topic);

  const [trends, network, enrichment] = await Promise.all([
    apiGet<TrendsResponse>(`/api/site/evobio/trends?${qs.toString()}`, { signal: request.signal }),
    apiGet<TrendNetworkResponse>(`/api/site/evobio/trends/network?limitNodes=18&limitEdges=36`, { signal: request.signal }),
    apiGet<TopicsEnrichmentResponse>("/api/site/evobio/topics/enrichment", { signal: request.signal }).catch(() => null),
  ]);
  return cachedPage(60, { trends, network, selectedSlug: topic || null, trendToTopic: enrichment?.trendToTopic ?? {} });
}

export function meta() {
  return [{ title: "科研趋势与新兴方向 · EvoBioRadar" }];
}

export default function TrendsPage() {
  const { trends, network, selectedSlug, trendToTopic } = useLoaderData<typeof loader>();
  const [viewTab, setViewTab] = useState<"focus" | "network" | "methods">("focus");
  const [focusOnly, setFocusOnly] = useState(true);
  const [searchQ, setSearchQ] = useState("");
  const [showAllRows, setShowAllRows] = useState(false);
  const [horizonOpen, setHorizonOpen] = useState(false);

  const totalCount = Object.values(trends.counts).reduce((a, b) => a + b, 0);

  // Build 3 executive briefing buckets so key signals are readable in 3 seconds.
  const risingTop = [...trends.items]
    .filter((i) => i.status === "surging" || i.status === "growing" || i.growthGAdj > 0.25)
    .sort((a, b) => b.growthGAdj - a.growthGAdj || b.count30d - a.count30d)
    .slice(0, 3);
  const emergingPool = trends.items.filter((i) => i.status === "emerging" || i.source === "discovered");
  const emergingMultiTeam = emergingPool.filter((i) => i.independentTeams30d >= 2);
  const emergingTop = (emergingMultiTeam.length > 0 ? emergingMultiTeam : emergingPool)
    .sort((a, b) => b.independentTeams30d - a.independentTeams30d || b.growthGAdj - a.growthGAdj)
    .slice(0, 3);
  const watchItems = trends.items.filter((i) => i.status === "single_lab_spike" || i.status === "cooling");
  const watchTop = watchItems.slice(0, 2);

  const q = searchQ.trim().toLowerCase();
  const filteredRows = trends.items.filter((item) => {
    if (q) {
      const hay = `${item.name} ${item.nameEn ?? ""} ${item.description ?? ""}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    if (trends.status === "all" && focusOnly && !q) {
      return item.status !== "low_base" && (item.status !== "stable" || item.count30d >= 5);
    }
    return true;
  });
  const effectiveRows = filteredRows.length > 0 ? filteredRows : trends.items;
  const visibleRows = showAllRows || q ? effectiveRows : effectiveRows.slice(0, 12);
  const hiddenCount = Math.max(0, effectiveRows.length - visibleRows.length);

  return (
    <div className="space-y-5 pb-12">
      <PhoneBar back={{ to: "/more", label: L("我的", "Me") }} title="科研趋势" />
      <header className="flex flex-wrap items-end justify-between gap-2 pt-2">
        <div>
          <h1 data-page-title="" className="text-ui-heading-lg font-semibold text-ink">
            科研趋势与新兴方向
          </h1>
          <p className="mt-1 text-ui-label text-ink-3">
            无偏核心刊+预印本前沿监测 · OpenAlex 全球滚动基线双轨印证（已剔除个人关键词检索与回填偏倚）。
          </p>
        </div>
        {trends.updatedAt && (
          <p className="num text-ui-caption text-ink-4">
            最近重算：{trends.updatedAt.slice(0, 16).replace("T", " ")} UTC · 共追踪 {totalCount} 个方向
          </p>
        )}
      </header>

      {/* Executive Briefing Strip: 3 high-signal cards */}
      <section aria-label="本期趋势重点" className="grid gap-3 md:grid-cols-3">
        <div className="card space-y-2 border-rose-500/20 bg-rose-500/[0.03] p-3.5">
          <div className="flex items-center justify-between text-ui-caption">
            <span className="font-semibold text-rose-700 dark:text-rose-300">升温最快</span>
            <Link
              to={buildTrendsUrl({ status: "surging", source: trends.source, horizon: trends.horizon })}
              className="text-ink-4 hover:text-accent"
            >
              筛选 ({trends.counts.surging + trends.counts.growing}) →
            </Link>
          </div>
          {risingTop.length === 0 ? (
            <p className="py-1 text-ui-caption text-ink-4">当前窗口暂无显著升温方向。</p>
          ) : (
            <ul className="space-y-1.5 text-ui-caption-lg">
              {risingTop.map((tp) => (
                <li key={tp.slug} className="flex items-baseline justify-between gap-2">
                  <Link
                    to={buildTrendsUrl({ status: trends.status, source: trends.source, horizon: trends.horizon, topic: tp.slug })}
                    className="truncate font-medium text-ink hover:text-accent"
                  >
                    {tp.name}
                  </Link>
                  <span className="num shrink-0 text-ui-caption text-rose-700 dark:text-rose-300">
                    {tp.growthFold.toFixed(1)}x · {tp.independentTeams30d} 团队
                  </span>
                </li>
              ))}
            </ul>
          )}
        </div>

        <div className="card space-y-2 border-amber-500/20 bg-amber-500/[0.03] p-3.5">
          <div className="flex items-center justify-between text-ui-caption">
            <span className="font-semibold text-amber-700 dark:text-amber-300">潜在新兴</span>
            <Link
              to={buildTrendsUrl({ status: "emerging", source: trends.source, horizon: trends.horizon })}
              className="text-ink-4 hover:text-accent"
            >
              筛选 ({trends.counts.emerging}) →
            </Link>
          </div>
          {emergingTop.length === 0 ? (
            <p className="py-1 text-ui-caption text-ink-4">暂未检测到新的多团队新兴主题。</p>
          ) : (
            <ul className="space-y-1.5 text-ui-caption-lg">
              {emergingTop.map((tp) => (
                <li key={tp.slug} className="flex items-baseline justify-between gap-2">
                  <Link
                    to={buildTrendsUrl({ status: trends.status, source: trends.source, horizon: trends.horizon, topic: tp.slug })}
                    className="truncate font-medium text-ink hover:text-accent"
                  >
                    {tp.name}
                  </Link>
                  <span className="num shrink-0 text-ui-caption text-amber-700 dark:text-amber-300">
                    {tp.independentTeams30d} 团队 · {tp.count30d} 篇
                  </span>
                </li>
              ))}
            </ul>
          )}
        </div>

        <div className="card space-y-2 border-purple-500/20 bg-purple-500/[0.03] p-3.5">
          <div className="flex items-center justify-between text-ui-caption">
            <span className="font-semibold text-purple-700 dark:text-purple-300">单一团队虚火 / 回落</span>
            <span className="num text-ink-4">{watchItems.length} 个</span>
          </div>
          {watchTop.length === 0 ? (
            <p className="py-1 text-ui-caption text-ink-4">当前暂无单一团队扎堆或显著回落方向。</p>
          ) : (
            <ul className="space-y-1.5 text-ui-caption-lg">
              {watchTop.map((tp) => (
                <li key={tp.slug} className="flex items-baseline justify-between gap-2">
                  <Link
                    to={buildTrendsUrl({ status: trends.status, source: trends.source, horizon: trends.horizon, topic: tp.slug })}
                    className="truncate font-medium text-ink hover:text-accent"
                  >
                    {tp.name}
                  </Link>
                  <span className="shrink-0 text-ui-caption text-ink-4">
                    {STATUS_META[tp.status].label}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </div>
      </section>

      {trends.selectedTopic && (
        <SelectedTopicCard
          topic={trends.selectedTopic}
          topicLink={trendToTopic[trends.selectedTopic.slug] ?? null}
          closeHref={buildTrendsUrl({ status: trends.status, source: trends.source, horizon: trends.horizon, topic: null })}
        />
      )}

      {/* Clean 3-tab view switcher */}
      <div className="flex flex-wrap items-center gap-2 border-b border-line-soft pb-2.5 text-ui-caption-lg">
        {([
          ["focus", `重点方向 (${effectiveRows.length})`],
          ["network", `共现图谱 (${network.nodes.length})`],
          ["methods", `方法扩散 (${network.methodDiffusion.length})`],
        ] as const).map(([key, label]) => (
          <button
            key={key}
            type="button"
            onClick={() => setViewTab(key)}
            className={`rounded-full px-3.5 py-1.5 font-medium transition-colors ${
              viewTab === key ? "bg-ink text-bg" : "border border-line bg-surface text-ink-2 hover:text-ink"
            }`}
          >
            {label}
          </button>
        ))}
        {trends.status !== "all" && (
          <Link
            to={buildTrendsUrl({ source: trends.source, horizon: trends.horizon, topic: selectedSlug })}
            className="ml-auto rounded-full bg-bg-sunk px-2.5 py-1 text-ui-caption text-ink-3 hover:text-ink"
          >
            清除状态筛选：{STATUS_META[trends.status as TrendStatus]?.label ?? trends.status} ×
          </Link>
        )}
      </div>

      {viewTab === "focus" && (
        <section className="space-y-4">
          {/* Compact 1-row filter toolbar */}
          <div className="flex flex-wrap items-center gap-2 text-ui-caption">
            <div className="inline-flex rounded-full border border-line bg-surface p-0.5">
              {HORIZON_TABS.map((ht) => (
                <Link
                  key={ht.key}
                  to={buildTrendsUrl({ status: trends.status, source: trends.source, horizon: ht.key, topic: selectedSlug })}
                  className={`rounded-full px-2.5 py-1 font-medium transition-colors ${
                    trends.horizon === ht.key ? "bg-ink text-bg" : "text-ink-3 hover:text-ink"
                  }`}
                >
                  {ht.label.split(" ")[0]}
                </Link>
              ))}
            </div>
            <div className="inline-flex rounded-full border border-line bg-surface p-0.5">
              {SOURCE_TABS.map((tab) => (
                <Link
                  key={tab.key}
                  to={buildTrendsUrl({ status: trends.status, source: tab.key, horizon: trends.horizon, topic: selectedSlug })}
                  className={`rounded-full px-2.5 py-1 font-medium transition-colors ${
                    trends.source === tab.key ? "bg-accent/15 text-accent" : "text-ink-3 hover:text-ink"
                  }`}
                >
                  {tab.label}
                </Link>
              ))}
            </div>
            {trends.status === "all" && (
              <button
                type="button"
                onClick={() => setFocusOnly((v) => !v)}
                className={`rounded-full border px-3 py-1 font-medium transition-colors ${
                  focusOnly ? "border-accent bg-accent/10 text-accent" : "border-line bg-surface text-ink-3 hover:text-ink"
                }`}
              >
                {focusOnly ? "✓ 只看重点变化" : "显示全部低波动"}
              </button>
            )}
            <input
              type="search"
              value={searchQ}
              onChange={(e) => setSearchQ(e.target.value)}
              placeholder="搜索研究方向..."
              className="min-w-[160px] flex-1 rounded-full border border-line bg-surface px-3 py-1 text-ink placeholder:text-ink-4 focus:border-accent focus:outline-none"
            />
          </div>

          <div className="flex gap-1.5 overflow-x-auto pb-0.5 text-ui-caption sm:flex-wrap sm:pb-0">
            {STATUS_TABS.map((tab) => {
              const active = trends.status === tab.key;
              const count = tab.key === "all" ? totalCount : trends.counts[tab.key];
              return (
                <Link
                  key={tab.key}
                  to={buildTrendsUrl({ status: tab.key, source: trends.source, horizon: trends.horizon, topic: selectedSlug })}
                  className={`shrink-0 rounded-md px-2 py-0.5 transition-colors ${
                    active ? "bg-accent/15 font-medium text-accent" : "bg-bg-sunk/70 text-ink-3 hover:text-ink"
                  }`}
                >
                  {tab.label} <span className="num opacity-75">{count}</span>
                </Link>
              );
            })}
          </div>

          {effectiveRows.length === 0 ? (
            <div className="card p-8 text-center text-ui-label text-ink-3">
              暂无符合筛选条件的研究主题。等待 worker 执行 `evobio.trends` 任务后会自动更新。
            </div>
          ) : (
            <div className="space-y-2.5">
              <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
                {visibleRows.map((item) => {
                  const meta = STATUS_META[item.status];
                  const isSel = selectedSlug === item.slug;
                  return (
                    <Link
                      key={item.slug}
                      to={buildTrendsUrl({ status: trends.status, source: trends.source, horizon: trends.horizon, topic: item.slug })}
                      className={`card flex h-full min-w-0 flex-col gap-2.5 p-3.5 transition-colors hover:border-accent ${isSel ? "border-accent bg-accent/5" : ""}`}
                    >
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="min-w-0 truncate text-ui-body font-semibold text-ink">{item.name}</span>
                        <span className={`rounded-full px-2 py-0.5 text-[11px] font-medium ${meta.badge}`}>
                          {meta.label}
                        </span>
                        {item.source === "discovered" && (
                          <span className="rounded bg-bg-sunk px-1.5 py-0.5 text-[11px] text-ink-3">新发现</span>
                        )}
                        {item.cocoon && item.cocoon.signal !== "aligned_quiet" && (
                          <span className={`rounded-full px-1.5 py-0.5 text-[10px] font-medium ${COCOON_BADGE_STYLE[item.cocoon.signal]}`} title={item.cocoon.detail}>
                            {item.cocoon.label}
                          </span>
                        )}
                      </div>
                      <div className="flex items-center justify-between gap-2.5">
                        <TrendSparklineSvg
                          yearlyCounts={item.yearlyCounts}
                          fallbackPoints={[item.monthlyBaseline, item.count30d, Math.max(item.count7d * 4, 0)]}
                          status={item.status}
                          width={88}
                          height={26}
                        />
                        <div className="num text-right">
                          <div className="text-ui-body font-semibold text-ink">{item.growthFold.toFixed(2)}x</div>
                          <div className={`text-[11px] ${item.growthGAdj >= 0.4 ? "text-emerald-700 dark:text-emerald-400" : item.growthGAdj <= -0.4 ? "text-slate-500" : "text-ink-4"}`}>
                            G_adj {item.growthGAdj >= 0 ? "+" : ""}{item.growthGAdj.toFixed(2)}
                          </div>
                        </div>
                      </div>
                      <div className="mt-auto flex flex-wrap items-center justify-between gap-2 border-t border-line-soft pt-2 text-ui-caption text-ink-3">
                        <span className="num">
                          30d <strong className="text-ink">{item.count30d}</strong> / 月均 {item.monthlyBaseline.toFixed(1)}
                        </span>
                        <span className="num text-ink-4">
                          {item.independentTeams30d} 团队 · {item.taxonSpread30d} 类群
                        </span>
                        <span className="flex items-center gap-2">
                          {trendToTopic[item.slug] && (
                            <span className="rounded bg-accent/10 px-1.5 py-0 text-[10px] font-medium text-accent">
                              有专题
                            </span>
                          )}
                          <span className="font-medium text-accent">看走势 →</span>
                        </span>
                      </div>
                    </Link>
                  );
                })}
              </div>

              {(hiddenCount > 0 || showAllRows) && !q && effectiveRows.length > 12 && (
                <div className="text-center">
                  <button
                    type="button"
                    onClick={() => setShowAllRows((v) => !v)}
                    className="rounded-full border border-line bg-surface px-4 py-1.5 text-ui-caption font-medium text-ink-2 hover:border-accent hover:text-accent"
                  >
                    {showAllRows ? "收起至前 12 个方向 ▴" : `展开其余 ${hiddenCount} 个方向 ▾`}
                  </button>
                </div>
              )}
            </div>
          )}

          {trends.horizonBlocks && trends.horizonBlocks.length > 0 && (
            <div className="rounded-xl border border-line-soft bg-surface">
              <button
                type="button"
                onClick={() => setHorizonOpen((v) => !v)}
                className="flex w-full items-center justify-between px-4 py-2.5 text-left text-ui-caption-lg font-medium text-ink-2 hover:text-ink"
              >
                <span>四周期横向对比（1M / 6M / 1Y / 2Y 各 Top 3）</span>
                <span className="text-ink-4">{horizonOpen ? "收起 ▴" : "展开 ▾"}</span>
              </button>
              {horizonOpen && (
                <div className="grid gap-3 border-t border-line-soft p-3.5 md:grid-cols-2 xl:grid-cols-4">
                  {trends.horizonBlocks.map((block) => {
                    const active = trends.horizon === block.horizon;
                    return (
                      <div
                        key={block.horizon}
                        className={`rounded-lg border p-3 ${active ? "border-accent bg-accent/5" : "border-line-soft bg-bg-sunk/30"}`}
                      >
                        <div className="mb-2 flex items-start justify-between gap-2 border-b border-line-soft pb-1.5">
                          <div>
                            <Link
                              to={buildTrendsUrl({ status: trends.status, source: trends.source, horizon: block.horizon, topic: selectedSlug })}
                              className="text-ui-body-sm font-semibold text-ink hover:text-accent"
                            >
                              {block.label}
                            </Link>
                            <div className="text-ui-caption text-ink-4">{block.windowLabel}</div>
                          </div>
                          {active && <span className="rounded-full bg-accent/15 px-1.5 py-0.5 text-[11px] font-medium text-accent">当前</span>}
                        </div>
                        {block.topTopics.length === 0 ? (
                          <div className="py-2 text-center text-ui-caption text-ink-4">等待基线积累</div>
                        ) : (
                          <ul className="space-y-1 text-ui-caption">
                            {block.topTopics.slice(0, 3).map((tp) => (
                              <li key={tp.slug} className="flex items-baseline justify-between gap-2">
                                <Link
                                  to={buildTrendsUrl({ status: trends.status, source: trends.source, horizon: block.horizon, topic: tp.slug })}
                                  className="truncate text-ink hover:text-accent"
                                >
                                  {tp.name}
                                </Link>
                                <span className={`num shrink-0 font-medium ${tp.growthG >= 0.3 ? "text-emerald-700 dark:text-emerald-400" : "text-ink-3"}`}>
                                  {tp.growthFold.toFixed(2)}x
                                </span>
                              </li>
                            ))}
                          </ul>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}
        </section>
      )}

      {viewTab === "network" && (
        <section className="space-y-2.5">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h2 className="text-ui-body-plus font-semibold text-ink">主题共现关系网络</h2>
            <span className="text-ui-caption text-ink-4">节点大小对应近 90 天研究量，连线粗细对应共现频次，点击节点查看 10 年走势</span>
          </div>
          <CooccurrenceSvg network={network} selectedSlug={selectedSlug} />
        </section>
      )}

      {viewTab === "methods" && (
        <section className="space-y-2.5">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h2 className="text-ui-body-plus font-semibold text-ink">生信方法跨类群扩散</h2>
            <span className="text-ui-caption text-ink-4">优先展示同时出现在多个物种大类中的分析工具</span>
          </div>
          {network.methodDiffusion.length === 0 ? (
            <div className="card p-6 text-center text-ui-label text-ink-3">
              暂无跨类群方法扩散记录，待论文关联软件与研究主题后自动呈现。
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
              {network.methodDiffusion.map((m) => (
                <div key={m.slug} className="card flex h-full min-w-0 flex-col space-y-2 p-3.5">
                  <div className="flex items-center justify-between gap-2">
                    <a
                      href={m.homepage ?? (m.repo ? `https://github.com/${m.repo}` : "/software")}
                      target={m.homepage || m.repo ? "_blank" : undefined}
                      rel={m.homepage || m.repo ? "noopener noreferrer" : undefined}
                      className="font-semibold text-ink hover:text-accent"
                    >
                      {m.name}
                      {m.latestVersion ? <span className="ml-1 text-ui-caption font-normal text-ink-4">{m.latestVersion}</span> : null}
                    </a>
                    <span className="num rounded-full bg-accent/10 px-2 py-0.5 text-ui-caption font-medium text-accent">
                      {m.taxonCount} 类群 · {m.mentionCount} 次
                    </span>
                  </div>
                  {m.taxa.length > 0 && (
                    <div className="flex flex-wrap gap-1">
                      {m.taxa.map((t) => (
                        <span key={t} className="chip">{TAXON_LABEL[t] ?? t}</span>
                      ))}
                    </div>
                  )}
                  {m.topics.length > 0 && (
                    <div className="mt-auto pt-1 text-ui-caption text-ink-3">关联方向：{m.topics.join("、")}</div>
                  )}
                </div>
              ))}
            </div>
          )}
        </section>
      )}
    </div>
  );
}
