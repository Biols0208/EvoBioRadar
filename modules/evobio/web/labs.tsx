import { useEffect, useMemo, useState } from "react";
import { useLoaderData } from "react-router";
import { apiGet, cachedPage } from "@aihot/web/lib/api.server";
import { pageReuse } from "@aihot/web/lib/page-reuse";
import { Link } from "@aihot/web/lib/link";
import { L } from "@aihot/web/lib/i18n";
import { PhoneBar } from "@aihot/web/components/shell/PhoneBar";
import { TrendSparklineSvg } from "@aihot/web/components/ui/ScholarlyMicroCharts";
import { ProjectAttachButton } from "@aihot/web/components/ui/ProjectAttachButton";
import { IconBookmark } from "@aihot/web/components/icons";
import { hydrateStarredFromLocalServer, toggleStar, useStarred } from "@aihot/web/lib/local-state";
import { InsightLogicChain } from "./ItemIntelligencePanel";
import { ClientPaginationBar } from "./PaginationBar";

const LABS_PAGE_SIZE = 36;
import type { Screen } from "@aihot/web/components/shell/screens";
import type {
  FocalLabDetail,
  FocalLabDomain,
  FocalLabItem,
  FocalLabsResponse,
  ItemIntelligenceResponse,
  LabWorkItem,
  OpenAlexAuthorSearchHit,
  ResearchInsights,
} from "../shared/types";

function piWorkBookmarkId(w: LabWorkItem): string {
  const raw = (w.doi || w.id || w.title || "item")
    .replace(/^https?:\/\/(?:dx\.)?(?:doi\.org|openalex\.org)\//i, "")
    .replace(/[^A-Za-z0-9._-]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 88);
  return `pi-work:${raw || "item"}`;
}

function PiWorkCard({
  work,
  piName,
  labSlug,
  variant,
  isStarred,
  onToggleStar,
  as = "li",
}: {
  work: LabWorkItem;
  piName: string;
  labSlug?: string;
  variant: "recent" | "foundational";
  isStarred: boolean;
  onToggleStar: (w: LabWorkItem, piName: string) => void;
  as?: "li" | "div";
}) {
  const [expanded, setExpanded] = useState(false);
  const [promotedId, setPromotedId] = useState<string | null>(work.localArticleId ?? null);
  const [hasInsights, setHasInsights] = useState<boolean>(Boolean(work.hasInsights));
  const [promoting, setPromoting] = useState(false);
  const [promoteMsg, setPromoteMsg] = useState<string | null>(null);
  const [showIntel, setShowIntel] = useState(false);
  const [intel, setIntel] = useState<ResearchInsights | null>(null);
  const [intelLoading, setIntelLoading] = useState(false);
  const [intelShowAll, setIntelShowAll] = useState(false);
  const [genBusy, setGenBusy] = useState(false);
  const [genMsg, setGenMsg] = useState<string | null>(null);
  const dateLabel = work.publishedDate || (work.year ? String(work.year) : "—");
  const citeCls = variant === "foundational" && work.citedByCount >= 50
    ? "bg-amber-500/15 text-amber-700 dark:text-amber-300 font-semibold"
    : "bg-bg-sunk text-ink-3";

  const loadIntelForArticle = async (articleId: string) => {
    setIntelLoading(true);
    setGenMsg(null);
    try {
      const res = await fetch(`/api/site/evobio/items/${encodeURIComponent(articleId)}`, {
        headers: { Accept: "application/json" },
      });
      if (!res.ok) return;
      const json = (await res.json()) as ItemIntelligenceResponse;
      if (json.insights) {
        setIntel(json.insights);
        setHasInsights(true);
      }
    } finally {
      setIntelLoading(false);
    }
  };

  const toggleIntelPanel = () => {
    if (!promotedId) return;
    const next = !showIntel;
    setShowIntel(next);
    if (next && !intel && !intelLoading) {
      void loadIntelForArticle(promotedId);
    }
  };

  const generateInsightsNow = async () => {
    if (!promotedId) return;
    setGenBusy(true);
    setGenMsg(null);
    try {
      const res = await fetch(`/api/site/evobio/items/${encodeURIComponent(promotedId)}/insights`, { method: "POST" });
      const json = (await res.json()) as { ok?: boolean; insights?: ResearchInsights; error?: string };
      if (!res.ok || !json.ok || !json.insights) {
        setGenMsg(json.error ?? `生成失败（HTTP ${res.status}）`);
        return;
      }
      setIntel(json.insights);
      setHasInsights(true);
      setGenMsg("已按需生成 10 字段创新思路拆解。");
    } catch {
      setGenMsg("网络异常，请稍后重试。");
    } finally {
      setGenBusy(false);
    }
  };

  const promoteWork = async () => {
    setPromoting(true);
    setPromoteMsg(null);
    try {
      const res = await fetch("/api/site/evobio/labs/works/promote", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          piName,
          labSlug: labSlug ?? null,
          title: work.title,
          doi: work.doi ?? null,
          url: work.url ?? null,
          journal: work.journal ?? null,
          year: work.year ?? null,
          publishedDate: work.publishedDate ?? null,
          citedByCount: work.citedByCount ?? 0,
          authors: work.authors ?? null,
          abstractSnippet: work.abstractSnippet ?? null,
          topics: work.topics ?? [],
          pubType: work.pubType ?? null,
          isOpenAccess: Boolean(work.isOpenAccess),
          runInsights: false,
        }),
      });
      const json = (await res.json()) as {
        ok?: boolean;
        articleId?: string;
        error?: string;
      };
      if (!res.ok || !json.ok || !json.articleId) {
        setPromoteMsg(json.error || `入库失败（HTTP ${res.status}）`);
        return;
      }
      setPromotedId(json.articleId);
      setPromoteMsg("已按必读文献入库并双写本地收藏夹（0 Token），可在下方展开「科研情报与思路」按需手动解析或直跳精读详情。");
      setShowIntel(true);
      void loadIntelForArticle(json.articleId);
      void hydrateStarredFromLocalServer();
    } catch {
      setPromoteMsg("网络异常，入库失败。");
    } finally {
      setPromoting(false);
    }
  };

  const insightRows = intel
    ? ([
        ["核心科学问题", intel.coreQuestion],
        ["理论背景", intel.theoryBackground],
        ["关键假设", intel.keyHypothesis],
        ["研究设计", intel.studyDesign],
        ["核心发现", intel.coreFindings],
        ["创新之处", intel.innovation],
        ["证据边界", intel.evidenceBoundary],
        ["潜在局限", intel.limitations],
        ["方法迁移", intel.methodTransfer],
        ["后续问题", intel.openQuestions],
      ] as Array<[string, string]>).filter(([, v]) => Boolean(v && v.trim()))
    : [];
  const HIGHLIGHT_LABELS = new Set(["核心科学问题", "创新之处", "证据边界", "方法迁移"]);
  const primaryInsightRows = insightRows.filter(([label]) => HIGHLIGHT_LABELS.has(label));
  const extraInsightRows = insightRows.filter(([label]) => !HIGHLIGHT_LABELS.has(label));

  const attachKey = promotedId ?? piWorkBookmarkId(work);
  const attachKind = promotedId ? "article" : "pi_work";
  const Tag = as;

  return (
    <Tag className={`flex flex-col space-y-1.5 rounded-lg border border-line-soft bg-surface p-3 text-ui-caption-lg transition-colors hover:border-line ${as === "div" ? "h-full min-w-0 flex-1" : ""}`}>
      <div className={as === "div" ? "flex flex-col gap-2" : "flex items-start justify-between gap-2"}>
        <div className="min-w-0 flex-1 font-medium leading-snug text-ink">
          {promotedId ? (
            <Link to={`/items/${promotedId}`} className="hover:text-accent">
              {work.titleZh || work.title}
            </Link>
          ) : work.url ? (
            <a href={work.url} target="_blank" rel="noopener noreferrer" className="hover:text-accent">
              {work.titleZh || work.title}
            </a>
          ) : (work.titleZh || work.title)}
          {work.titleZh && work.titleZh !== work.title && (
            <div className="mt-0.5 text-ui-caption font-normal leading-snug text-ink-3">
              {work.title}
            </div>
          )}
        </div>
        <div className={as === "div" ? "flex flex-wrap items-center gap-1.5" : "flex shrink-0 flex-wrap items-center justify-end gap-1.5"}>
          {promotedId ? (
            <>
              <button
                type="button"
                onClick={toggleIntelPanel}
                className={`inline-flex shrink-0 items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-medium transition-colors ${
                  hasInsights
                    ? "border-emerald-500/35 bg-emerald-500/10 text-emerald-700 hover:bg-emerald-500/15 dark:text-emerald-300"
                    : "border-accent/40 bg-accent/10 text-accent hover:bg-accent/15"
                }`}
              >
                {hasInsights ? "✓ 科研思路" : "科研情报与思路"} {showIntel ? "▴" : "▾"}
              </button>
              <Link
                to={`/items/${promotedId}`}
                className="inline-flex shrink-0 items-center gap-1 rounded-full border border-emerald-500/40 bg-emerald-500/10 px-2 py-0.5 text-[11px] font-medium text-emerald-700 hover:bg-emerald-500/15 dark:text-emerald-300"
              >
                精读详情 →
              </Link>
            </>
          ) : (
            <button
              type="button"
              disabled={promoting}
              onClick={() => void promoteWork()}
              className="inline-flex shrink-0 items-center gap-1 rounded-full border border-rose-400/40 bg-rose-500/10 px-2 py-0.5 text-[11px] font-medium text-rose-700 hover:bg-rose-500/15 disabled:opacity-50 dark:text-rose-300"
              title="0 Token：将此代表作写入本地文献库、标为必读并同步至收藏夹；入库后可像详情页一样按需生成 10 字段拆解"
            >
              {promoting ? "入库中..." : "★ 必读入库"}
            </button>
          )}
          <button
            type="button"
            onClick={() => onToggleStar(work, piName)}
            className={`inline-flex shrink-0 items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-medium transition-colors ${
              isStarred || Boolean(promotedId)
                ? "border-accent/40 bg-accent/15 text-accent"
                : "border-line bg-bg text-ink-3 hover:border-accent hover:text-accent"
            }`}
            title={isStarred || promotedId ? "已在收藏中" : "仅收藏到本地收藏夹"}
          >
            <IconBookmark size={12} filled={isStarred || Boolean(promotedId)} />
            {isStarred || promotedId ? "已收藏" : "收藏"}
          </button>
          <ProjectAttachButton
            itemKey={attachKey}
            itemKind={attachKind}
            title={work.title}
            url={promotedId ? `/items/${promotedId}` : work.url}
            sourceName={`${piName} · ${work.journal ?? "PI追踪"}`}
          />
        </div>
      </div>
      {promoteMsg && (
        <div role="status" className="rounded-md border border-line-soft bg-bg-sunk/60 px-2.5 py-1 text-[11px] text-ink-2">
          {promoteMsg}
        </div>
      )}
      {promotedId && showIntel && (
        <div className="space-y-2.5 rounded-lg border border-line bg-bg-sunk/30 p-3 text-ui-caption">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line-soft pb-2">
            <span className="font-semibold text-ink">科研情报与研究思路</span>
            <Link to={`/items/${promotedId}`} className="text-accent hover:underline">
              打开完整详情与精读笔记 →
            </Link>
          </div>
          {intelLoading ? (
            <p className="text-ink-4">正在读取已保存的科研情报...</p>
          ) : insightRows.length > 0 && intel ? (
            <div className="space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-semibold text-ink-3">创新思路拆解</span>
                  {intel.abstractOnly && (
                    <span className="rounded-full bg-amber-500/15 px-2 py-0.5 text-[11px] text-amber-700 dark:text-amber-300">
                      仅基于摘要初步判断，实验对照与局限需核查全文
                    </span>
                  )}
                </div>
                {extraInsightRows.length > 0 && (
                  <button
                    type="button"
                    onClick={() => setIntelShowAll((v) => !v)}
                    className="text-accent hover:underline"
                  >
                    {intelShowAll ? "收起其余拆解 ▴" : `展开其余 ${extraInsightRows.length} 项深度拆解 ▾`}
                  </button>
                )}
              </div>
              <InsightLogicChain insights={intel} compact onSelectStep={() => setIntelShowAll(true)} />
              <dl className="grid gap-2 md:grid-cols-2">
                {primaryInsightRows.map(([label, value]) => (
                  <div key={label} className="rounded-lg border border-accent/25 bg-accent/5 p-2.5">
                    <dt className="font-semibold text-accent">{label}</dt>
                    <dd className="mt-1 leading-relaxed text-ink">{value}</dd>
                  </div>
                ))}
                {intelShowAll && extraInsightRows.map(([label, value]) => (
                  <div key={label} className="rounded-lg border border-line-soft bg-surface p-2.5">
                    <dt className="font-semibold text-ink-3">{label}</dt>
                    <dd className="mt-1 leading-relaxed text-ink-2">{value}</dd>
                  </div>
                ))}
              </dl>
            </div>
          ) : (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-dashed border-line bg-surface px-3 py-2.5">
              <span className="text-ink-3">当前为按需省钱模式：后台不自动消耗 Token 拆解，需要精读本篇时点击右侧按钮手动生成。</span>
              <button
                type="button"
                disabled={genBusy}
                onClick={() => void generateInsightsNow()}
                className="rounded-md bg-accent px-3 py-1 font-medium text-white hover:opacity-90 disabled:opacity-50"
              >
                {genBusy ? "生成中..." : "手动生成 10 字段拆解"}
              </button>
              {genMsg && <span className="w-full text-ink-2">{genMsg}</span>}
            </div>
          )}
        </div>
      )}

      <div className={`${as === "div" ? "mt-auto pt-1.5 " : ""}flex flex-wrap items-center gap-1.5 text-ui-caption text-ink-4`}>
        <span className="num font-medium text-ink-2">{dateLabel}</span>
        {work.journal && <span>· {work.journal}</span>}
        <span className={`num rounded-full px-1.5 py-0 text-[11px] ${citeCls}`}>
          被引 {work.citedByCount}
        </span>
        {work.isOpenAccess && (
          <span className="rounded-full border border-emerald-500/35 bg-emerald-500/10 px-1.5 py-0 text-[11px] text-emerald-700 dark:text-emerald-300">
            OA
          </span>
        )}
        {work.pubType && /review|preprint/i.test(work.pubType) && (
          <span className="rounded-full bg-bg-sunk px-1.5 py-0 text-[11px] text-ink-3">
            {/review/i.test(work.pubType) ? "综述" : "预印本"}
          </span>
        )}
        {work.doi && (
          <a
            href={`https://doi.org/${work.doi}`}
            target="_blank"
            rel="noopener noreferrer"
            className="mono text-[11px] text-ink-4 hover:text-accent"
          >
            DOI
          </a>
        )}
      </div>

      {work.authors && (
        <div className="truncate text-[11px] text-ink-4" title={work.authors}>
          作者：{work.authors}
        </div>
      )}

      {work.abstractSnippet ? (
        <div className="rounded-md bg-bg-sunk/45 px-2.5 py-1.5 text-ui-caption leading-relaxed text-ink-2">
          <p className={expanded ? "" : "line-clamp-2"}>{work.abstractSnippet}</p>
          {work.abstractSnippet.length > 110 && (
            <button
              type="button"
              onClick={() => setExpanded((v) => !v)}
              className="mt-0.5 text-[11px] text-accent hover:underline"
            >
              {expanded ? "收起简介 ▴" : "展开简介 ▾"}
            </button>
          )}
        </div>
      ) : work.topics.length > 0 ? (
        <div className="flex flex-wrap gap-1">
          {work.topics.slice(0, 4).map((t) => (
            <span key={t} className="chip">{t}</span>
          ))}
        </div>
      ) : null}

      {work.abstractSnippet && work.topics.length > 0 && (
        <div className="flex flex-wrap gap-1">
          {work.topics.slice(0, 3).map((t) => (
            <span key={t} className="chip">{t}</span>
          ))}
        </div>
      )}
    </Tag>
  );
}

const AVATAR_PALETTE: Record<FocalLabDomain, string> = {
  wgd_fish: "bg-sky-500/15 text-sky-700 border-sky-500/30 dark:text-sky-300",
  sex_evolution: "bg-rose-500/15 text-rose-700 border-rose-500/30 dark:text-rose-300",
  assembly_methods: "bg-indigo-500/15 text-indigo-700 border-indigo-500/30 dark:text-indigo-300",
  regulatory_singlecell: "bg-emerald-500/15 text-emerald-700 border-emerald-500/30 dark:text-emerald-300",
  te_polyploidy_cross: "bg-amber-500/15 text-amber-700 border-amber-500/30 dark:text-amber-300",
};

function piInitials(piName: string): string {
  const clean = piName.replace(/\([^)]*\)/g, "").trim();
  const parts = clean.split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "PI";
  if (parts.length === 1) return parts[0]!.slice(0, 2).toUpperCase();
  return `${parts[0]![0]!}${parts[parts.length - 1]![0]!}`.toUpperCase();
}

function scholarAuthorUrl(piName: string): string {
  const clean = piName.replace(/\([^)]*\)/g, "").trim();
  return `https://scholar.google.com/scholar?q=${encodeURIComponent(`author:"${clean}"`)}`;
}

const MY_RESEARCH_TERMS = [
  "wgd", "whole-genome duplication", "ohnolog", "rediploidization", "lore", "aore",
  "salmon", "salmonid", "teleost", "fish", "cichlid", "aquaculture",
  "sex determination", "sex chromosome", "hermaphroditism", "gonad",
  "transposable element", "te ", "polyploid", "pangenome", "t2t", "haplotype",
  "single-cell", "cis-regulatory", "enhancer", "assembly",
];

function matchesMyResearch(text: string): boolean {
  const lower = text.toLowerCase();
  return MY_RESEARCH_TERMS.some((kw) => lower.includes(kw));
}

function computeLabOverlap(lab: Pick<FocalLabItem, "focusAreas" | "relevanceToMe" | "domain">): {
  level: "high" | "medium" | "explore";
  label: string;
  cls: string;
  matchedAreas: string[];
} {
  const matchedAreas = lab.focusAreas.filter((fa) => matchesMyResearch(fa));
  const relHit = lab.relevanceToMe ? matchesMyResearch(lab.relevanceToMe) : false;
  const domainBonus = lab.domain === "wgd_fish" || lab.domain === "sex_evolution" ? 1 : 0;
  const score = matchedAreas.length + (relHit ? 1 : 0) + domainBonus;
  if (score >= 3) {
    return { level: "high", label: "高重合", cls: "border border-accent/35 bg-accent/10 text-accent", matchedAreas };
  }
  if (score >= 1) {
    return { level: "medium", label: "中重合", cls: "border border-emerald-400/35 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300", matchedAreas };
  }
  return { level: "explore", label: "跨界拓展", cls: "border border-line-soft bg-bg-sunk/70 text-ink-3", matchedAreas };
}

export const handle: Screen = { tab: "me", name: L("大佬 PI 追踪", "Top PIs") };
export { pageHeaders as headers } from "@aihot/web/lib/api.server";

function YearlyWorksSvg({ yearlyWorks }: { yearlyWorks: Record<string, number> }) {
  const entries = Object.entries(yearlyWorks)
    .sort(([a], [b]) => a.localeCompare(b))
    .slice(-10);
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);
  if (entries.length === 0) {
    return (
      <div className="rounded-lg border border-line-soft bg-bg-sunk/40 p-4 text-center text-ui-caption text-ink-4">
        尚未同步 OpenAlex 年度发文统计
      </div>
    );
  }
  const maxVal = Math.max(1, ...entries.map(([, v]) => v));
  const width = 560;
  const height = 136;
  const padX = 24;
  const padTop = 18;
  const padBottom = 26;
  const chartW = width - padX * 2;
  const chartH = height - padTop - padBottom;
  const slotW = chartW / entries.length;
  const barW = Math.max(10, Math.min(34, slotW * 0.62));
  const activeEntry = hoverIdx !== null && entries[hoverIdx] ? entries[hoverIdx]! : entries[entries.length - 1]!;

  return (
    <div className="rounded-lg border border-line-soft bg-surface p-3">
      <div className="mb-1.5 flex items-center justify-between gap-2 text-ui-caption">
        <span className="font-semibold text-ink-3">近 10 年年度发文数量（OpenAlex）</span>
        <span className="num text-ink-2"><strong>{activeEntry[0]} 年</strong> · {activeEntry[1]} 篇</span>
      </div>
      <svg viewBox={`0 0 ${width} ${height}`} className="block w-full" role="img" aria-label="实验室年度发文数量" onMouseLeave={() => setHoverIdx(null)}>
        {entries.map(([year, val], idx) => {
          const x = padX + idx * slotW + (slotW - barW) / 2;
          const h = val > 0 ? Math.max(4, Math.round((val / maxVal) * chartH)) : 1;
          const y = padTop + chartH - h;
          const isHover = hoverIdx === idx;
          return (
            <g key={year} className="cursor-pointer" onMouseEnter={() => setHoverIdx(idx)}>
              <rect x={padX + idx * slotW} y={padTop} width={slotW} height={chartH + padBottom} fill="transparent" />
              <rect x={x} y={y} width={barW} height={h} rx={3} fill="currentColor" className={isHover ? "text-accent" : "text-accent/75"} />
              <text x={x + barW / 2} y={Math.max(11, y - 4)} textAnchor="middle" fontSize={isHover ? 10 : 9} fontWeight={isHover ? 700 : 400} fill="currentColor" className={isHover ? "text-ink" : "text-ink-3"}>
                {val}
              </text>
              <text x={x + barW / 2} y={height - 8} textAnchor="middle" fontSize={10} fontWeight={isHover ? 700 : 400} fill="currentColor" className={isHover ? "text-ink" : "text-ink-4"}>
                {year.slice(2)}
              </text>
            </g>
          );
        })}
      </svg>
    </div>
  );
}

function LabEvolutionTimelineSvg({ eras }: { eras: FocalLabDetail["topicEvolution"] }) {
  if (eras.length === 0) return null;
  const total = Math.max(1, eras.reduce((acc, e) => acc + Math.max(0, e.worksCount), 0));
  const ERA_COLORS = [
    { bar: "bg-sky-500/75", soft: "border-sky-500/25 bg-sky-500/[0.05]", text: "text-sky-700 dark:text-sky-300" },
    { bar: "bg-indigo-500/75", soft: "border-indigo-500/25 bg-indigo-500/[0.05]", text: "text-indigo-700 dark:text-indigo-300" },
    { bar: "bg-emerald-500/80", soft: "border-emerald-500/25 bg-emerald-500/[0.05]", text: "text-emerald-700 dark:text-emerald-300" },
  ];
  return (
    <div className="space-y-2 rounded-lg border border-line-soft bg-surface p-3">
      <div className="flex items-center justify-between text-ui-caption text-ink-3">
        <span className="font-semibold">阶段产出占比与研究重心迁移</span>
        <span className="num text-ink-4">共 {eras.reduce((a, e) => a + e.worksCount, 0)} 篇样本</span>
      </div>
      <div className="flex h-3 w-full overflow-hidden rounded-full bg-bg-sunk">
        {eras.map((era, idx) => {
          const pct = Math.max(10, Math.round((era.worksCount / total) * 100));
          const c = ERA_COLORS[idx % ERA_COLORS.length]!;
          return (
            <div
              key={era.era}
              className={`${c.bar} border-r border-surface last:border-r-0 transition-all`}
              style={{ width: `${pct}%` }}
              title={`${era.label} (${era.yearRange})：${era.worksCount} 篇`}
            />
          );
        })}
      </div>
      <div className="grid gap-2 md:grid-cols-3">
        {eras.map((era, idx) => {
          const share = Math.round((era.worksCount / total) * 100);
          const c = ERA_COLORS[idx % ERA_COLORS.length]!;
          return (
            <div key={era.era} className={`relative rounded-md border px-2.5 py-2 text-ui-caption ${c.soft}`}>
              <div className="flex items-baseline justify-between gap-1">
                <span className={`font-semibold ${c.text}`}>{era.label}</span>
                <span className="num text-ink-4">{share}%</span>
              </div>
              <div className="num text-[11px] text-ink-4">{era.yearRange} · {era.worksCount} 篇</div>
              {era.topTopics.length > 0 && (
                <div className="mt-1 truncate text-[11px] text-ink-2">
                  主攻：{era.topTopics.slice(0, 2).join(" · ")}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}

function LabDetailSection({
  lab,
  busy,
  starredIds,
  onToggleWorkStar,
  onSync,
  onTranslate,
  onRemove,
}: {
  lab: FocalLabDetail;
  busy: boolean;
  starredIds: ReadonlySet<string>;
  onToggleWorkStar: (w: LabWorkItem, piName: string) => void;
  onSync: (slug: string) => void;
  onTranslate: (slug: string) => void;
  onRemove: (slug: string) => void;
}) {
  const [openEras, setOpenEras] = useState<Record<string, boolean>>({});
  const allErasOpen = lab.topicEvolution.length > 0 && lab.topicEvolution.every((e) => openEras[e.era] !== false);
  const toggleAllEras = () => {
    const next: Record<string, boolean> = {};
    for (const e of lab.topicEvolution) next[e.era] = !allErasOpen;
    setOpenEras(next);
  };
  return (
    <section className="card mb-6 space-y-5 border-accent/40 p-4 lg:p-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-ui-heading-md font-semibold text-ink">{lab.piName} · {lab.labName}</h2>
          <p className="mt-0.5 text-ui-caption-lg text-ink-3">
            {lab.institution}{lab.country ? `（${lab.country}）` : ""}
            {lab.openalexAuthorId && (
              <>
                {" · "}
                <a
                  href={`https://openalex.org/${lab.openalexAuthorId}`}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-accent hover:underline"
                >
                  OpenAlex {lab.openalexAuthorId}
                </a>
              </>
            )}
            {" · "}
            <a
              href={scholarAuthorUrl(lab.piName)}
              target="_blank"
              rel="noopener noreferrer"
              className="text-accent hover:underline"
            >
              Google Scholar 追踪该 PI →
            </a>
          </p>
          {lab.relevanceToMe && (
            <p className="mt-2 rounded-lg bg-bg-sunk px-3 py-2 text-ui-label text-ink-2">
              {lab.relevanceToMe}
            </p>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-2 text-ui-caption">
          <button
            type="button"
            disabled={busy}
            onClick={() => onSync(lab.slug)}
            className="rounded-lg border border-line bg-bg-sunk px-2.5 py-1 font-medium text-ink hover:border-accent disabled:opacity-50"
          >
            立即同步 OpenAlex
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => onTranslate(lab.slug)}
            className="rounded-lg border border-accent/35 bg-accent/10 px-2.5 py-1 font-medium text-accent hover:bg-accent/15 disabled:opacity-50"
          >
            翻译论文标题
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => onRemove(lab.slug)}
            className="rounded-lg border border-line px-2.5 py-1 text-ink-3 hover:border-hot hover:text-hot disabled:opacity-50"
          >
            移除实验室
          </button>
          <Link to="/labs" className="text-ui-caption-lg text-ink-3 hover:text-ink">
            清除选中 ×
          </Link>
        </div>
      </div>

      <div className="grid gap-3 sm:grid-cols-3">
        <div className="rounded-lg bg-bg-sunk p-3">
          <div className="text-ui-caption text-ink-4">总论文数</div>
          <div className="num text-ui-heading-md font-semibold text-ink">{lab.worksCount}</div>
        </div>
        <div className="rounded-lg bg-bg-sunk p-3">
          <div className="text-ui-caption text-ink-4">总被引频次</div>
          <div className="num text-ui-heading-md font-semibold text-ink">{lab.citedByCount}</div>
        </div>
        <div className="rounded-lg bg-bg-sunk p-3">
          <div className="text-ui-caption text-ink-4">h-index</div>
          <div className="num text-ui-heading-md font-semibold text-ink">{lab.hIndex ?? "—"}</div>
        </div>
      </div>

      <YearlyWorksSvg yearlyWorks={lab.yearlyWorks} />

      {lab.topicEvolution.length > 0 && (
        <div className="space-y-2.5">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-ui-body-sm font-semibold text-ink">研究主题演进脉络</h3>
            <button
              type="button"
              onClick={toggleAllEras}
              className="text-ui-caption font-medium text-ink-3 hover:text-accent"
            >
              {allErasOpen ? "全部折叠" : "全部展开"}
            </button>
          </div>
          <LabEvolutionTimelineSvg eras={lab.topicEvolution} />
          <div className="grid gap-3 md:grid-cols-3">
            {lab.topicEvolution.map((era) => {
              const isOpen = openEras[era.era] !== false;
              return (
                <div key={era.era} className="rounded-lg border border-line-soft p-3 text-ui-caption-lg">
                  <button
                    type="button"
                    onClick={() => setOpenEras((prev) => ({ ...prev, [era.era]: !isOpen }))}
                    className="flex w-full items-baseline justify-between gap-2 text-left"
                  >
                    <span className="font-semibold text-ink">{isOpen ? "▾" : "▸"} {era.label}</span>
                    <span className="num text-ui-caption text-ink-4">{era.yearRange} · {era.worksCount} 篇</span>
                  </button>
                  {era.topTopics.length > 0 && (
                    <div className="mt-2 flex flex-wrap gap-1">
                      {era.topTopics.slice(0, isOpen ? undefined : 2).map((t) => {
                        const hit = matchesMyResearch(t);
                        return (
                          <span
                            key={t}
                            className={`rounded-full px-2 py-0.5 text-ui-caption ${hit ? "border border-accent/35 bg-accent/10 font-medium text-accent" : "chip"}`}
                          >
                            {t}
                          </span>
                        );
                      })}
                    </div>
                  )}
                  {isOpen && era.highlightWork && (
                    <p className="mt-2 text-ui-caption leading-relaxed text-ink-2">
                      代表作：
                      {era.highlightWork.url ? (
                        <a href={era.highlightWork.url} target="_blank" rel="noopener noreferrer" className="text-accent hover:underline">
                          {era.highlightWork.titleZh || era.highlightWork.title}
                        </a>
                      ) : (era.highlightWork.titleZh || era.highlightWork.title)}
                      {`（被引 ${era.highlightWork.citedByCount}）`}
                      {era.highlightWork.titleZh && era.highlightWork.titleZh !== era.highlightWork.title && (
                        <span className="mt-0.5 block text-[11px] text-ink-4">{era.highlightWork.title}</span>
                      )}
                    </p>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}

      <div className="grid gap-4 lg:grid-cols-2">
        <div className="space-y-2">
          <h3 className="text-ui-body-sm font-semibold text-ink">近期最新研究</h3>
          {lab.recentWorks.length === 0 ? (
            <p className="text-ui-caption text-ink-4">待同步后填充</p>
          ) : (
            <ul className="space-y-2.5">
              {lab.recentWorks.map((w) => (
                <PiWorkCard
                  key={w.id}
                  work={w}
                  piName={lab.piName}
                  labSlug={lab.slug}
                  variant="recent"
                  isStarred={starredIds.has(piWorkBookmarkId(w))}
                  onToggleStar={onToggleWorkStar}
                />
              ))}
            </ul>
          )}
        </div>

        <div className="space-y-2">
          <h3 className="text-ui-body-sm font-semibold text-ink">奠基与高被引代表作</h3>
          {lab.foundationalWorks.length === 0 ? (
            <p className="text-ui-caption text-ink-4">待同步后填充</p>
          ) : (
            <ul className="space-y-2.5">
              {lab.foundationalWorks.map((w) => (
                <PiWorkCard
                  key={w.id}
                  work={w}
                  piName={lab.piName}
                  labSlug={lab.slug}
                  variant="foundational"
                  isStarred={starredIds.has(piWorkBookmarkId(w))}
                  onToggleStar={onToggleWorkStar}
                />
              ))}
            </ul>
          )}
        </div>
      </div>

      {lab.localArticles.length > 0 && (
        <div className="border-t border-line-soft pt-3">
          <h3 className="mb-2 text-ui-body-sm font-semibold text-ink">本站已收录该团队论文</h3>
          <ul className="space-y-1.5 text-ui-label">
            {lab.localArticles.map((art) => (
              <li key={art.articleId} className="flex flex-wrap items-baseline justify-between gap-2">
                <Link to={`/items/${art.articleId}`} className="text-ink hover:text-accent">
                  {art.title}
                </Link>
                <span className="text-ui-caption text-ink-4">
                  {art.isPreprint ? "预印本 · " : ""}
                  {art.journal ? `${art.journal} · ` : ""}
                  {art.publishedAt ? art.publishedAt.slice(0, 10) : ""}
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
  const domain = url.searchParams.get("domain") || "all";
  const lab = url.searchParams.get("lab") || "";
  const qs = new URLSearchParams({ domain });
  if (lab) qs.set("lab", lab);
  const data = await apiGet<FocalLabsResponse>(`/api/site/evobio/labs?${qs.toString()}`, { signal: request.signal });
  return cachedPage(120, { data, selectedSlug: lab || null });
}

export function meta() {
  return [{ title: "大佬 PI 与课题组追踪 · EvoBioRadar" }];
}

export default function FocalLabsPage() {
  const { data, selectedSlug } = useLoaderData<typeof loader>();
  const starred = useStarred();
  const starredIds = useMemo(() => new Set(starred.map((s) => s.id)), [starred]);
  const totalLabs = data.domains.reduce((sum, d) => sum + d.count, 0);
  const [items, setItems] = useState(data.items);

  const toggleWorkStar = (work: LabWorkItem, piName: string) => {
    const id = piWorkBookmarkId(work);
    const wasStarred = starredIds.has(id);
    const summaryParts = [
      work.authors ? `作者：${work.authors}` : null,
      work.abstractSnippet ?? null,
      work.url ? `原文：${work.url}` : null,
    ].filter(Boolean);
    toggleStar({
      id,
      title: work.title,
      summary: summaryParts.join("\n") || null,
      sourceName: `${piName} · ${work.journal ?? "PI追踪"}`,
      publishedAt: work.publishedDate ?? (work.year ? `${work.year}-01-01` : null),
      score: null,
      aiSelected: false,
    });
    if (!wasStarred) {
      void fetch(`/api/site/evobio/bookmarks/${encodeURIComponent(id)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ tags: ["大佬PI", piName.replace(/\([^)]*\)/g, "").trim()] }),
      }).catch(() => {});
      setMsg(`已收藏《${work.title.slice(0, 48)}》，可在「收藏」看板查看并导出引用。`);
    }
  };
  const [viewTab, setViewTab] = useState<"pis" | "feed">("pis");
  const [filterQ, setFilterQ] = useState("");
  const [highOnly, setHighOnly] = useState(false);
  const [sortBy, setSortBy] = useState<"overlap" | "latest" | "hindex" | "cited">("overlap");
  const [showAdd, setShowAdd] = useState(false);
  const [searchQ, setSearchQ] = useState("");
  const [hits, setHits] = useState<OpenAlexAuthorSearchHit[]>([]);
  const [piName, setPiName] = useState("");
  const [institution, setInstitution] = useState("");
  const [country, setCountry] = useState("");
  const [orcid, setOrcid] = useState("");
  const [oaId, setOaId] = useState("");
  const [ror, setRor] = useState("");
  const [domain, setDomain] = useState<FocalLabDomain>("wgd_fish");
  const [relevance, setRelevance] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);

  const searchPi = async () => {
    if (!searchQ.trim()) return;
    setBusy(true);
    setMsg(null);
    try {
      const res = await fetch(`/api/site/evobio/labs/search?q=${encodeURIComponent(searchQ.trim())}`);
      if (!res.ok) {
        setMsg(`检索失败（HTTP ${res.status}）`);
        return;
      }
      const json = (await res.json()) as { items?: OpenAlexAuthorSearchHit[] };
      setHits(json.items ?? []);
      if ((json.items ?? []).length === 0) setMsg("未找到匹配学者，可手动填写后添加。");
    } catch {
      setMsg("网络异常，请稍后重试。");
    } finally {
      setBusy(false);
    }
  };

  const addLab = async () => {
    if (!piName.trim() || !institution.trim()) {
      setMsg("请先选择候选学者或填写 PI 姓名和机构。");
      return;
    }
    setBusy(true);
    setMsg(null);
    try {
      const res = await fetch("/api/site/evobio/labs", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          piName: piName.trim(),
          institution: institution.trim(),
          country: country.trim() || null,
          domain,
          orcid: orcid.trim() || null,
          openalexAuthorId: oaId.trim() || null,
          institutionRor: ror.trim() || null,
          relevanceToMe: relevance.trim() || null,
        }),
      });
      if (!res.ok) {
        setMsg(`添加失败（HTTP ${res.status}）`);
        return;
      }
      const created = (await res.json()) as { slug: string; synced: boolean };
      setItems((prev) => [
        {
          slug: created.slug,
          piName: piName.trim(),
          labName: `${piName.trim()} Lab`,
          institution: institution.trim(),
          country: country.trim() || null,
          domain,
          orcid: orcid.trim() || null,
          openalexAuthorId: oaId.trim() || null,
          institutionRor: ror.trim() || null,
          focusAreas: [],
          relevanceToMe: relevance.trim() || null,
          keyTools: [],
          worksCount: 0,
          citedByCount: 0,
          hIndex: null,
          yearlyWorks: {},
          syncStatus: created.synced ? "synced" : "pending",
          syncedAt: null,
        },
        ...prev.filter((i) => i.slug !== created.slug),
      ]);
      setPiName("");
      setInstitution("");
      setCountry("");
      setOrcid("");
      setOaId("");
      setRor("");
      setRelevance("");
      setHits([]);
      setMsg(created.synced ? "已添加实验室并立即同步 OpenAlex 研究脉络，刷新或点击卡片查看。" : "已添加实验室，将在下次定时任务中同步 OpenAlex。");
    } catch {
      setMsg("网络异常，请稍后重试。");
    } finally {
      setBusy(false);
    }
  };

  const syncLab = async (slug: string) => {
    setBusy(true);
    setMsg(null);
    try {
      const res = await fetch(`/api/site/evobio/labs/${encodeURIComponent(slug)}/sync`, { method: "POST" });
      if (res.ok) setMsg("已触发 OpenAlex 即时同步，刷新页面即可看到最新研究脉络。");
      else setMsg(`同步失败（HTTP ${res.status}）`);
    } finally {
      setBusy(false);
    }
  };

  const removeLab = async (slug: string) => {
    setBusy(true);
    try {
      const res = await fetch(`/api/site/evobio/labs/${encodeURIComponent(slug)}`, { method: "DELETE" });
      if (res.ok) {
        setItems((prev) => prev.filter((i) => i.slug !== slug));
        setMsg("已移除该实验室。");
      }
    } finally {
      setBusy(false);
    }
  };

  const syncPendingAll = async () => {
    setBusy(true);
    setMsg("正在批量同步待更新大佬 PI（优先 OpenAlex，失败自动切换 Europe PMC 兜底）...");
    try {
      const res = await fetch("/api/site/evobio/labs/sync-pending", { method: "POST" });
      if (!res.ok) {
        setMsg(`批量同步失败（HTTP ${res.status}）`);
        return;
      }
      const out = (await res.json()) as {
        synced: number;
        errors: number;
        viaOpenAlex?: number;
        viaEpmc?: number;
        sampleError?: string | null;
      };
      if (out.synced > 0) {
        const listRes = await fetch(`/api/site/evobio/labs?domain=${encodeURIComponent(data.domain)}`);
        if (listRes.ok) {
          const refreshed = (await listRes.json()) as FocalLabsResponse;
          setItems(refreshed.items);
        }
      }
      const detail = out.synced > 0
        ? `（OpenAlex ${out.viaOpenAlex ?? 0} 位 / Europe PMC 兜底 ${out.viaEpmc ?? 0} 位）`
        : "";
      const errTip = out.sampleError ? `｜原因示例：${out.sampleError}` : "";
      setMsg(`已完成批量同步：成功 ${out.synced} 位 PI${detail}${out.errors > 0 ? `，失败 ${out.errors} 位` : ""}${errTip}`);
    } catch {
      setMsg("网络异常，请稍后重试。");
    } finally {
      setBusy(false);
    }
  };

  const pendingCount = useMemo(
    () => items.filter((i) => i.syncStatus !== "synced" || i.worksCount === 0).length,
    [items],
  );

  const visiblePis = useMemo(() => {
    const q = filterQ.trim().toLowerCase();
    const list = items.filter((lab) => {
      const ov = computeLabOverlap(lab);
      if (highOnly && ov.level !== "high") return false;
      if (q) {
        const hay = `${lab.piName} ${lab.labName} ${lab.institution} ${lab.focusAreas.join(" ")} ${lab.keyTools.join(" ")} ${lab.latestWork?.title ?? ""}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
    const ovRank = (l: FocalLabItem) => {
      const lv = computeLabOverlap(l).level;
      return lv === "high" ? 3 : lv === "medium" ? 2 : 1;
    };
    return [...list].sort((a, b) => {
      if (sortBy === "latest") return (b.latestWork?.year ?? 0) - (a.latestWork?.year ?? 0) || b.citedByCount - a.citedByCount;
      if (sortBy === "hindex") return (b.hIndex ?? -1) - (a.hIndex ?? -1) || b.citedByCount - a.citedByCount;
      if (sortBy === "cited") return b.citedByCount - a.citedByCount;
      return ovRank(b) - ovRank(a) || (b.latestWork?.year ?? 0) - (a.latestWork?.year ?? 0) || b.citedByCount - a.citedByCount;
    });
  }, [items, filterQ, highOnly, sortBy]);

  const recentFeed = useMemo(() => {
    const q = filterQ.trim().toLowerCase();
    const seen = new Set<string>();
    const out: Array<{
      key: string;
      piSlug: string;
      piName: string;
      domain: FocalLabDomain;
      institution: string;
      work: LabWorkItem;
    }> = [];
    for (const lab of visiblePis) {
      for (const w of lab.recentWorksPreview ?? (lab.latestWork ? [lab.latestWork] : [])) {
        const norm = w.title.trim().toLowerCase();
        if (!norm || seen.has(norm)) continue;
        if (q && !`${w.title} ${lab.piName} ${w.journal ?? ""} ${w.authors ?? ""}`.toLowerCase().includes(q)) continue;
        seen.add(norm);
        out.push({
          key: `${lab.slug}:${w.id}`,
          piSlug: lab.slug,
          piName: lab.piName,
          domain: lab.domain,
          institution: lab.institution,
          work: w,
        });
      }
    }
    return out.sort((a, b) => (b.work.year ?? 0) - (a.work.year ?? 0) || b.work.citedByCount - a.work.citedByCount);
  }, [visiblePis, filterQ]);

  const [feedPage, setFeedPage] = useState(1);
  const [feedShowAll, setFeedShowAll] = useState(false);
  const [piPage, setPiPage] = useState(1);
  const [piShowAll, setPiShowAll] = useState(false);
  useEffect(() => {
    setFeedPage(1);
    setPiPage(1);
  }, [filterQ, highOnly, sortBy, data.domain]);
  const pagedFeed = useMemo(
    () => (feedShowAll ? recentFeed : recentFeed.slice((feedPage - 1) * LABS_PAGE_SIZE, feedPage * LABS_PAGE_SIZE)),
    [recentFeed, feedShowAll, feedPage],
  );
  const pagedPis = useMemo(
    () => (piShowAll ? visiblePis : visiblePis.slice((piPage - 1) * LABS_PAGE_SIZE, piPage * LABS_PAGE_SIZE)),
    [visiblePis, piShowAll, piPage],
  );

  return (
    <div className="pb-12">
      <PhoneBar back={{ to: "/more", label: L("我的", "Me") }} title="大佬 PI 追踪" />
      <header className="mb-5 pt-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h1 data-page-title="" className="text-ui-heading-lg font-semibold text-ink">
            大佬 PI 与课题组追踪
          </h1>
          <div className="flex flex-wrap items-center gap-2">
            {pendingCount > 0 && (
              <button
                type="button"
                disabled={busy}
                onClick={() => void syncPendingAll()}
                className="rounded-lg border border-line bg-surface px-3 py-1.5 text-ui-caption font-medium text-ink-2 hover:border-accent hover:text-accent disabled:opacity-50"
              >
                一键同步待更新 PI ({pendingCount})
              </button>
            )}
            <button
              type="button"
              onClick={() => setShowAdd((v) => !v)}
              className="rounded-lg bg-accent px-3 py-1.5 text-ui-caption font-medium text-white hover:opacity-90"
            >
              {showAdd ? "收起面板" : "+ 关注新大佬 PI"}
            </button>
          </div>
        </div>
        <p className="mt-1.5 text-ui-label text-ink-3">
          关注领域内核心大佬 PI，即同步追踪其整个实验室的最新发表、代表工具与 10 年研究脉络（已精选 32 位鲑科/鱼类 WGD、性别决定、TE、组装与系统发育代表学者）。
        </p>
      </header>

      {showAdd && (
        <section className="card mb-5 space-y-3 p-4 text-ui-caption-lg">
          <div className="flex flex-wrap gap-2">
            <input
              type="text"
              value={searchQ}
              onChange={(e) => setSearchQ(e.target.value)}
              placeholder="支持 PI 姓名、ORCID（如 0000-0002-1825-0097 或 https://orcid.org/...）或 OpenAlex ID"
              className="min-w-[220px] flex-1 rounded-lg border border-line bg-bg px-2.5 py-1.5 text-ink placeholder:text-ink-4"
            />
            <button
              type="button"
              disabled={busy}
              onClick={() => void searchPi()}
              className="rounded-lg border border-line bg-bg-sunk px-3 py-1.5 text-ui-caption font-medium text-ink hover:border-accent disabled:opacity-50"
            >
              检索 OpenAlex
            </button>
          </div>
          {hits.length > 0 && (
            <div className="grid gap-2 sm:grid-cols-2">
              {hits.map((h) => (
                <button
                  key={h.openalexAuthorId}
                  type="button"
                  onClick={() => {
                    setPiName(h.displayName);
                    setInstitution(h.institutionName ?? "");
                    setCountry(h.country ?? "");
                    setOrcid(h.orcid ?? "");
                    setOaId(h.openalexAuthorId);
                    setRor(h.institutionRor ?? "");
                  }}
                  className="rounded-lg border border-line bg-bg-sunk/40 p-2 text-left hover:border-accent"
                >
                  <div className="font-semibold text-ink">{h.displayName}</div>
                  <div className="text-ui-caption text-ink-3">
                    {h.institutionName ?? "未知机构"} · 被引 {h.citedByCount} · 论文 {h.worksCount}
                  </div>
                </button>
              ))}
            </div>
          )}
          <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
            <input type="text" value={piName} onChange={(e) => setPiName(e.target.value)} placeholder="PI 姓名*" className="rounded-lg border border-line bg-bg px-2.5 py-1.5 text-ink" />
            <input type="text" value={institution} onChange={(e) => setInstitution(e.target.value)} placeholder="机构名称*" className="rounded-lg border border-line bg-bg px-2.5 py-1.5 text-ink" />
            <select value={domain} onChange={(e) => setDomain(e.target.value as FocalLabDomain)} className="rounded-lg border border-line bg-bg px-2.5 py-1.5 text-ink">
              {data.domains.map((d) => <option key={d.key} value={d.key}>{d.label}</option>)}
            </select>
            <button type="button" disabled={busy} onClick={() => void addLab()} className="rounded-lg bg-ink px-3 py-1.5 font-medium text-bg hover:opacity-90 disabled:opacity-50">
              添加并拉取脉络
            </button>
          </div>
          <input type="text" value={relevance} onChange={(e) => setRelevance(e.target.value)} placeholder="可选：与我研究的相关性备注" className="w-full rounded-lg border border-line bg-bg px-2.5 py-1.5 text-ink placeholder:text-ink-4" />
        </section>
      )}
      {msg && <p className="mb-4 rounded-lg bg-bg-sunk px-3 py-2 text-ui-caption-lg text-ink-2">{msg}</p>}

      <nav className="mb-5 flex flex-wrap gap-2">
        <Link
          to="/labs"
          className={`rounded-full px-3 py-1.5 text-ui-caption-lg font-medium transition-colors ${data.domain === "all" ? "bg-ink text-bg" : "border border-line bg-surface text-ink-2 hover:text-ink"}`}
        >
          全部团队 <span className="num ml-1 opacity-70">{totalLabs}</span>
        </Link>
        {data.domains.map((d) => (
          <Link
            key={d.key}
            to={`/labs?domain=${d.key}`}
            className={`rounded-full px-3 py-1.5 text-ui-caption-lg font-medium transition-colors ${data.domain === d.key ? "bg-ink text-bg" : "border border-line bg-surface text-ink-2 hover:text-ink"}`}
          >
            {d.label} <span className="num ml-1 opacity-70">{d.count}</span>
          </Link>
        ))}
      </nav>

      {data.selectedLab && (
        <LabDetailSection
          lab={data.selectedLab}
          busy={busy}
          starredIds={starredIds}
          onToggleWorkStar={toggleWorkStar}
          onSync={(slug) => void syncLab(slug)}
          onTranslate={(slug) => {
            setBusy(true);
            setMsg("正在批量翻译该 PI 的近期与高被引代表作英文标题（prefilter 低价路由）...");
            void fetch(`/api/site/evobio/labs/${encodeURIComponent(slug)}/translate`, { method: "POST" })
              .then(async (res) => {
                const json = (await res.json()) as { ok?: boolean; translated?: number; skipped?: string };
                if (!res.ok || !json.ok) setMsg(`翻译失败（HTTP ${res.status}）`);
                else if (json.skipped === "model_calls_disabled") setMsg("MODEL_CALLS_ENABLED 未开启，已跳过标题翻译。");
                else {
                  setMsg(`已完成 ${json.translated ?? 0} 条论文标题中文翻译，正在刷新显示...`);
                  window.location.reload();
                }
              })
              .catch(() => setMsg("网络异常，标题翻译失败。"))
              .finally(() => setBusy(false));
          }}
          onRemove={(slug) => void removeLab(slug)}
        />
      )}

      <div className="mb-4 flex flex-wrap items-center gap-2 border-b border-line-soft pb-2.5 text-ui-caption">
        <button
          type="button"
          onClick={() => setViewTab("pis")}
          className={`rounded-full px-3.5 py-1.5 font-medium transition-colors ${viewTab === "pis" ? "bg-ink text-bg" : "border border-line bg-surface text-ink-2 hover:text-ink"}`}
        >
          关注的大佬 PI ({visiblePis.length})
        </button>
        <button
          type="button"
          onClick={() => setViewTab("feed")}
          className={`rounded-full px-3.5 py-1.5 font-medium transition-colors ${viewTab === "feed" ? "bg-ink text-bg" : "border border-line bg-surface text-ink-2 hover:text-ink"}`}
        >
          大佬近期新发论文流 ({recentFeed.length})
        </button>
        <button
          type="button"
          onClick={() => setHighOnly((v) => !v)}
          className={`rounded-full border px-3 py-1 font-medium transition-colors ${highOnly ? "border-accent bg-accent/10 text-accent" : "border-line bg-surface text-ink-3 hover:text-ink"}`}
        >
          {highOnly ? "✓ 仅看高重合" : "仅看高重合"}
        </button>
        <select
          value={sortBy}
          onChange={(e) => setSortBy(e.target.value as "overlap" | "latest" | "hindex" | "cited")}
          className="rounded-full border border-line bg-surface px-3 py-1 text-ink-2"
        >
          <option value="overlap">按与我相关度</option>
          <option value="latest">按最新发文</option>
          <option value="hindex">按 h-index</option>
          <option value="cited">按总被引</option>
        </select>
        <input
          type="search"
          value={filterQ}
          onChange={(e) => setFilterQ(e.target.value)}
          placeholder="搜 PI 姓名 / 机构 / 工具 / 论文..."
          className="min-w-[180px] flex-1 rounded-full border border-line bg-surface px-3 py-1 text-ink placeholder:text-ink-4 focus:border-accent focus:outline-none"
        />
      </div>

      {viewTab === "feed" ? (
        recentFeed.length === 0 ? (
          <div className="card p-8 text-center text-ui-label text-ink-3">
            暂无可展示的大佬近期论文。点击右上角「一键同步待更新 PI」拉取最新 OpenAlex 发文即可填充。
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
            {pagedFeed.map((entry) => (
              <div key={entry.key} className="flex h-full min-w-0 flex-col gap-1">
                <div className="flex flex-wrap items-center gap-2 px-1 text-ui-caption">
                  <Link
                    to={data.domain === "all" ? `/labs?lab=${encodeURIComponent(entry.piSlug)}` : `/labs?domain=${data.domain}&lab=${encodeURIComponent(entry.piSlug)}`}
                    className={`rounded-full border px-2 py-0.5 font-medium ${AVATAR_PALETTE[entry.domain]}`}
                  >
                    {entry.piName}
                  </Link>
                  <span className="truncate text-ink-4">{entry.institution}</span>
                </div>
                <PiWorkCard
                  work={entry.work}
                  piName={entry.piName}
                  labSlug={entry.piSlug}
                  variant="recent"
                  as="div"
                  isStarred={starredIds.has(piWorkBookmarkId(entry.work))}
                  onToggleStar={toggleWorkStar}
                />
              </div>
            ))}
          </div>
        )
      ) : (
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
          {pagedPis.map((lab) => {
            const active = selectedSlug === lab.slug;
            const overlap = computeLabOverlap(lab);
            const href = data.domain === "all" ? `/labs?lab=${encodeURIComponent(lab.slug)}` : `/labs?domain=${data.domain}&lab=${encodeURIComponent(lab.slug)}`;
            return (
              <Link
                key={lab.slug}
                to={href}
                className={`card flex h-full min-w-0 flex-col gap-2.5 p-4 transition-colors hover:border-accent ${active ? "border-accent bg-accent/5" : ""}`}
              >
                <div className="flex items-start gap-2.5">
                  <div className={`flex size-10 shrink-0 items-center justify-center rounded-full border text-ui-caption-lg font-bold ${AVATAR_PALETTE[lab.domain]}`}>
                    {piInitials(lab.piName)}
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center justify-between gap-1.5">
                      <span className="truncate text-ui-body-plus font-semibold text-ink">{lab.piName}</span>
                      <span className={`shrink-0 rounded-full px-1.5 py-0.5 text-[11px] font-medium ${overlap.cls}`}>{overlap.label}</span>
                    </div>
                    <div className="truncate text-ui-caption text-ink-4">
                      {lab.institution}{lab.country ? ` · ${lab.country}` : ""}
                    </div>
                  </div>
                </div>

                {lab.latestWork ? (
                  <div className="rounded-lg border border-line-soft bg-bg-sunk/45 px-2.5 py-1.5 text-ui-caption">
                    <span className="mr-1 font-semibold text-accent">最新</span>
                    <span className="line-clamp-2 text-ink-2">{lab.latestWork.titleZh || lab.latestWork.title}</span>
                    {lab.latestWork.titleZh && lab.latestWork.titleZh !== lab.latestWork.title && (
                      <div className="line-clamp-1 text-[11px] text-ink-4">{lab.latestWork.title}</div>
                    )}
                    <div className="num mt-0.5 text-[11px] text-ink-4">
                      {lab.latestWork.year ?? "—"} · {lab.latestWork.journal ?? "—"}
                    </div>
                  </div>
                ) : lab.relevanceToMe ? (
                  <p className="line-clamp-2 text-ui-caption-lg leading-relaxed text-ink-2">{lab.relevanceToMe}</p>
                ) : null}

                <div className="flex flex-wrap gap-1">
                  {lab.focusAreas.slice(0, 3).map((fa) => {
                    const matched = overlap.matchedAreas.includes(fa);
                    return (
                      <span
                        key={fa}
                        className={matched ? "rounded-full border border-accent/35 bg-accent/10 px-2 py-0.5 text-ui-caption font-medium text-accent" : "chip"}
                      >
                        {fa}
                      </span>
                    );
                  })}
                </div>

                <div className="mt-auto flex items-center justify-between gap-2 border-t border-line-soft pt-2">
                  <div className="num flex items-center gap-2 text-ui-caption text-ink-4">
                    <span>h={lab.hIndex ?? "—"}</span>
                    <span>{lab.worksCount > 0 ? `${lab.worksCount} 篇` : "待同步"}</span>
                    <span>被引 {lab.citedByCount || "—"}</span>
                  </div>
                  <TrendSparklineSvg
                    yearlyCounts={lab.yearlyWorks}
                    width={64}
                    height={20}
                    status={lab.worksCount > 0 ? "growing" : "stable"}
                  />
                </div>
              </Link>
            );
          })}
        </div>
      )}
      {viewTab === "feed" ? (
        <ClientPaginationBar
          page={feedPage}
          pageSize={LABS_PAGE_SIZE}
          total={recentFeed.length}
          showAll={feedShowAll}
          onPageChange={setFeedPage}
          onToggleShowAll={() => setFeedShowAll((v) => !v)}
        />
      ) : (
        <ClientPaginationBar
          page={piPage}
          pageSize={LABS_PAGE_SIZE}
          total={visiblePis.length}
          showAll={piShowAll}
          onPageChange={setPiPage}
          onToggleShowAll={() => setPiShowAll((v) => !v)}
        />
      )}
    </div>
  );
}
