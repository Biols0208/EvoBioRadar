// Pure zero-token SVG micro-visuals and safe remote thumbnail renderer for EvoBioRadar V8.6.
import { useState } from "react";

export function SafeThumb({
  src,
  alt,
  className = "",
}: {
  src: string | null | undefined;
  alt: string;
  className?: string;
}) {
  const [failed, setFailed] = useState(false);
  if (!src || failed) return null;
  return (
    <img
      src={src}
      alt={alt}
      loading="lazy"
      decoding="async"
      referrerPolicy="no-referrer"
      onError={() => setFailed(true)}
      className={className}
    />
  );
}

/**
 * Compact 2D scatter plot positioning a paper by Scientific Value (X) vs Personal Relevance (Y).
 * Dashed threshold guides sit at 70 / 70; top-right shaded zone marks core must-read overlap.
 */
export function QuadrantMicroPlot({
  scientificScore,
  relevanceScore,
  strategy,
  size = 40,
}: {
  scientificScore: number;
  relevanceScore: number;
  strategy?: string | null;
  size?: number;
}) {
  const sci = Math.max(0, Math.min(100, Math.round(scientificScore)));
  const rel = Math.max(0, Math.min(100, Math.round(relevanceScore)));
  const pad = 4;
  const inner = size - pad * 2;
  const x = pad + (sci / 100) * inner;
  const y = pad + inner - (rel / 100) * inner;
  const gx = pad + 0.7 * inner;
  const gy = pad + inner - 0.7 * inner;

  const quadrantLabel = sci >= 70 && rel >= 70
    ? "核心必读"
    : sci >= 70
      ? "前沿/跨界"
      : rel >= 70
        ? "方向相关"
        : "常规积累";

  const dotColor =
    strategy === "frontier" || (sci >= 70 && rel < 70)
      ? "#e11d48"
      : strategy === "method"
        ? "#4f46e5"
        : strategy === "cross_disciplinary"
          ? "#d97706"
          : sci >= 70 && rel >= 70
            ? "#059669"
            : "#64748b";

  const tooltip = `科学价值 ${sci} · 个人相关 ${rel} · 定位：${quadrantLabel}`;

  return (
    <span className="inline-flex shrink-0 items-center" title={tooltip} aria-label={tooltip}>
      <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} className="overflow-visible rounded border border-line-soft bg-bg-sunk/60" role="img" aria-label={tooltip}>
        <title>{tooltip}</title>
        <rect x={gx} y={pad} width={pad + inner - gx} height={gy - pad} fill="#10b981" fillOpacity={0.14} rx={1} />
        <line x1={gx} y1={pad} x2={gx} y2={pad + inner} stroke="currentColor" className="text-line-strong" strokeWidth={0.75} strokeDasharray="2 1.5" />
        <line x1={pad} y1={gy} x2={pad + inner} y2={gy} stroke="currentColor" className="text-line-strong" strokeWidth={0.75} strokeDasharray="2 1.5" />
        <circle cx={x} cy={y} r={3.6} fill={dotColor} fillOpacity={0.22} />
        <circle cx={x} cy={y} r={2.2} fill={dotColor} stroke="#fff" strokeWidth={0.7} />
      </svg>
    </span>
  );
}

/**
 * Compact sparkline visualizing a research topic's multi-year trajectory (or short-window fallback).
 */
export function TrendSparklineSvg({
  yearlyCounts,
  fallbackPoints,
  status,
  width = 86,
  height = 24,
}: {
  yearlyCounts?: Record<string, number> | null;
  fallbackPoints?: number[];
  status?: string;
  width?: number;
  height?: number;
}) {
  const yearly = yearlyCounts
    ? Object.entries(yearlyCounts)
        .sort(([a], [b]) => a.localeCompare(b))
        .slice(-8)
        .map(([, v]) => Number(v) || 0)
    : [];
  const hasRichYearly = yearly.length >= 3 && yearly.filter((v) => v > 0).length >= 2;
  const pts = hasRichYearly ? yearly : (fallbackPoints ?? []).map((v) => Math.max(0, Number(v) || 0));
  if (pts.length < 2) return null;

  const max = Math.max(1, ...pts);
  const padX = 3;
  const padY = 3;
  const innerW = width - padX * 2;
  const innerH = height - padY * 2;
  const step = innerW / (pts.length - 1);

  const coords = pts.map((v, i) => ({
    x: padX + i * step,
    y: padY + innerH - (v / max) * innerH,
    v,
  }));
  const line = coords.map((p, i) => `${i === 0 ? "M" : "L"}${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(" ");
  const last = coords[coords.length - 1]!;
  const first = coords[0]!;
  const area = `${line} L${last.x.toFixed(1)},${(padY + innerH).toFixed(1)} L${first.x.toFixed(1)},${(padY + innerH).toFixed(1)} Z`;

  const strokeColor =
    status === "surging"
      ? "#e11d48"
      : status === "growing"
        ? "#059669"
        : status === "emerging"
          ? "#d97706"
          : status === "single_lab_spike"
            ? "#7c3aed"
            : status === "cooling"
              ? "#64748b"
              : "#2563eb";

  return (
    <svg width={width} height={height} viewBox={`0 0 ${width} ${height}`} className="shrink-0 overflow-visible" aria-hidden="true">
      <path d={area} fill={strokeColor} fillOpacity={0.14} />
      <path d={line} fill="none" stroke={strokeColor} strokeWidth={1.6} strokeLinejoin="round" strokeLinecap="round" />
      <circle cx={last.x} cy={last.y} r={2.2} fill={strokeColor} />
    </svg>
  );
}
