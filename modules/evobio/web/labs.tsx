import { useEffect, useMemo, useRef, useState } from "react";
import { useLoaderData, useRevalidator } from "react-router";
import type { FeedItemSummary } from "@aihot/contracts/site";
import { apiGet, clientReusePage } from "@aihot/web/lib/api.server";
import { invalidatePageReuse, pageReuse } from "@aihot/web/lib/page-reuse";
import { Link } from "@aihot/web/lib/link";
import { L } from "@aihot/web/lib/i18n";
import { tryCopyText } from "@aihot/web/lib/clipboard";
import { PhoneBar } from "@aihot/web/components/shell/PhoneBar";
import { TrendSparklineSvg } from "@aihot/web/components/ui/ScholarlyMicroCharts";
import { ProjectAttachButton } from "@aihot/web/components/ui/ProjectAttachButton";
import { QuickNotePopover } from "@aihot/web/components/ui/QuickNotePopover";
import { QuickPeekDrawer } from "@aihot/web/features/feed/QuickPeekDrawer";
import { IconBookmark } from "@aihot/web/components/icons";
import { hydrateStarredFromLocalServer, toggleStar, useStarred } from "@aihot/web/lib/local-state";
import { patchCachedFeedbackNote } from "@aihot/web/lib/scholarly-badges";
import { buildPiTrajectoryMarkdown, makePiWorkBookmarkId } from "../shared/labs-id";
import { InsightLogicChain } from "./ItemIntelligencePanel";
import { ClientPaginationBar } from "./PaginationBar";
import { downloadTextFile, readJsonSafe, resolveEvobioDemandResponse } from "./client-utils";
import type { Screen } from "@aihot/web/components/shell/screens";
import type {
  FocalLabDetail,
  FocalLabDomain,
  FocalLabItem,
  FocalLabsResponse,
  ItemIntelligenceResponse,
  LabOverlapInfo,
  LabWorkItem,
  OpenAlexAuthorSearchHit,
  RecommendedPiCandidate,
  ResearchInsights,
  ResolveArticlePiResponse,
} from "../shared/types";

const LABS_PAGE_SIZE = 36;

function workToFeedItemSummary(w: LabWorkItem, piName: string): FeedItemSummary {
  const iso = w.publishedDate ? `${w.publishedDate.slice(0, 10)}T00:00:00Z` : (w.year ? `${w.year}-01-01T00:00:00Z` : new Date().toISOString());
  return {
    id: w.localArticleId ?? makePiWorkBookmarkId(w),
    title: w.titleZh || w.title,
    summary: w.abstractSnippet ?? null,
    reason: `${piName} 代表研究 · 被引 ${w.citedByCount}`,
    source: { name: w.journal ?? piName },
    publishedAt: iso,
    timelineAt: iso,
    category: null,
    tags: w.topics.slice(0, 4),
    score: null,
    selected: false,
    channel: "news",
    x: null,
  };
}

function normalizeWorkDateKey(w: Pick<LabWorkItem, "publishedDate" | "year">): string {
  if (w.publishedDate && /^\d{4}-\d{2}-\d{2}/.test(w.publishedDate)) return w.publishedDate.slice(0, 10);
  if (w.year) return `${w.year}-01-01`;
  return "0000-00-00";
}

function overlapBadgeCls(level: LabOverlapInfo["level"]): string {
  if (level === "high") return "border border-accent/35 bg-accent/10 text-accent";
  if (level === "medium") return "border border-emerald-400/35 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300";
  return "border border-line-soft bg-bg-sunk/70 text-ink-3";
}

function getLabOverlap(lab: FocalLabItem): LabOverlapInfo {
  if (lab.overlap) return lab.overlap;
  const fallbackLevel: LabOverlapInfo["level"] = lab.domain === "wgd_fish" || lab.domain === "sex_evolution" ? "medium" : "explore";
  return {
    level: fallbackLevel,
    label: fallbackLevel === "medium" ? "中重合" : "跨界拓展",
    matchedAreas: [],
    matchedTopics: [],
    matchedTrendSlug: null,
  };
}

function PiWorkCard({
  work,
  piName,
  labSlug,
  variant,
  isStarred,
  onToggleStar,
  onPreview,
  onPromoted,
  onNoteSaved,
  as = "li",
}: {
  work: LabWorkItem;
  piName: string;
  labSlug?: string;
  variant: "recent" | "foundational";
  isStarred: boolean;
  onToggleStar: (w: LabWorkItem, piName: string) => void;
  onPreview?: (w: LabWorkItem, piName: string) => void;
  onPromoted?: (workId: string, articleId: string) => void;
  onNoteSaved?: (workId: string, note: string | null) => void;
  as?: "li" | "div";
}) {
  const [expanded, setExpanded] = useState(false);
  const [promotedId, setPromotedId] = useState<string | null>(work.localArticleId ?? null);
  const [hasInsights, setHasInsights] = useState<boolean>(Boolean(work.hasInsights));
  const [localNote, setLocalNote] = useState<string | null>(work.note ?? null);
  const [promoting, setPromoting] = useState(false);
  const [promoteMsg, setPromoteMsg] = useState<string | null>(null);
  const [showIntel, setShowIntel] = useState(false);
  const [intel, setIntel] = useState<ResearchInsights | null>(null);
  const [intelLoading, setIntelLoading] = useState(false);
  const [intelShowAll, setIntelShowAll] = useState(true);
  const [genBusy, setGenBusy] = useState(false);
  const [genMsg, setGenMsg] = useState<string | null>(null);

  useEffect(() => {
    setPromotedId(work.localArticleId ?? null);
    setHasInsights(Boolean(work.hasInsights));
    setLocalNote(work.note ?? null);
  }, [work.localArticleId, work.hasInsights, work.note]);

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
      if (json.feedback?.note || json.bookmarkNote) {
        setLocalNote(json.feedback?.note ?? json.bookmarkNote ?? null);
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
    setGenMsg("正在提交后台拆解任务…");
    try {
      const res = await fetch(`/api/site/evobio/items/${encodeURIComponent(promotedId)}/insights`, { method: "POST" });
      const resolved = await resolveEvobioDemandResponse<{ ok?: boolean; insights?: ResearchInsights; error?: string }>(res, {
        onStatus: (m) => setGenMsg(m),
      });
      if (!resolved.ok || !resolved.data?.ok || !resolved.data.insights) {
        setGenMsg(resolved.data?.error ?? resolved.error ?? `生成失败（HTTP ${resolved.status}）`);
        return;
      }
      setIntel(resolved.data.insights);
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
      const json = await readJsonSafe<{ ok?: boolean; articleId?: string; error?: string }>(res);
      if (!res.ok || !json?.ok || !json.articleId) {
        setPromoteMsg(json?.error || `入库失败（HTTP ${res.status}）`);
        return;
      }
      setPromotedId(json.articleId);
      setPromoteMsg("已按必读入库并自动合并旧书签/批注（0 Token），可在下方展开「科研情报与思路」或点「预览」。");
      setShowIntel(true);
      onPromoted?.(work.id, json.articleId);
      invalidatePageReuse(["/labs", "/starred", "/my-research"]);
      void loadIntelForArticle(json.articleId);
      void hydrateStarredFromLocalServer();
    } catch {
      setPromoteMsg("网络异常，入库失败。");
    } finally {
      setPromoting(false);
    }
  };

  const saveWorkNote = async (nextNote: string | null): Promise<boolean> => {
    if (promotedId) {
      const res = await fetch(`/api/site/evobio/items/${encodeURIComponent(promotedId)}/note`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ note: nextNote }),
      });
      if (!res.ok) return false;
      setLocalNote(nextNote);
      patchCachedFeedbackNote(promotedId, nextNote);
      onNoteSaved?.(work.id, nextNote);
      invalidatePageReuse(["/labs", "/starred", "/my-research"]);
      return true;
    }
    const bmId = makePiWorkBookmarkId(work);
    if (!isStarred && nextNote) {
      onToggleStar(work, piName);
    }
    const res = await fetch(`/api/site/evobio/bookmarks/${encodeURIComponent(bmId)}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ note: nextNote, tags: ["大佬PI", piName.replace(/\([^)]*\)/g, "").trim()] }),
    });
    if (!res.ok) return false;
    setLocalNote(nextNote);
    onNoteSaved?.(work.id, nextNote);
    invalidatePageReuse(["/labs", "/starred", "/my-research"]);
    return true;
  };

  const insightFieldCount = intel
    ? [
        intel.coreQuestion,
        intel.theoryBackground,
        intel.keyHypothesis,
        intel.studyDesign,
        intel.coreFindings,
        intel.innovation,
        intel.evidenceBoundary,
        intel.limitations,
        intel.methodTransfer,
        intel.openQuestions,
      ].filter((v) => Boolean(v && v.trim())).length
    : 0;

  const attachKey = promotedId ?? makePiWorkBookmarkId(work);
  const attachKind = promotedId ? "paper" : "pi_work";
  const Tag = as;

  return (
    <Tag className={`flex flex-col space-y-1.5 rounded-lg border border-line-soft bg-surface p-3 text-ui-caption-lg transition-colors hover:border-line ${as === "div" ? "h-full min-w-0 flex-1" : "min-w-0"}`}>
      <div className={as === "div" ? "flex flex-col gap-2" : "flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between"}>
        <div className="min-w-0 flex-1 break-words font-medium leading-snug text-ink">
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
        <div className={as === "div" ? "flex flex-wrap items-center gap-1.5" : "flex flex-wrap items-center gap-1.5 sm:shrink-0 sm:justify-end"}>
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
                {hasInsights ? "✓ 科研思路" : "科研思路"} {showIntel ? "▴" : "▾"}
              </button>
              {onPreview && (
                <button
                  type="button"
                  onClick={() => onPreview({ ...work, localArticleId: promotedId }, piName)}
                  className="inline-flex shrink-0 items-center rounded-full border border-line bg-bg px-2 py-0.5 text-[11px] font-medium text-ink-2 hover:border-accent hover:text-accent"
                >
                  预览
                </button>
              )}
              <Link
                to={`/items/${promotedId}`}
                className="inline-flex shrink-0 items-center gap-1 rounded-full border border-emerald-500/40 bg-emerald-500/10 px-2 py-0.5 text-[11px] font-medium text-emerald-700 hover:bg-emerald-500/15 dark:text-emerald-300"
              >
                详情 →
              </Link>
            </>
          ) : (
            <button
              type="button"
              disabled={promoting}
              onClick={() => void promoteWork()}
              className="inline-flex shrink-0 items-center gap-1 rounded-full border border-rose-400/40 bg-rose-500/10 px-2 py-0.5 text-[11px] font-medium text-rose-700 hover:bg-rose-500/15 disabled:opacity-50 dark:text-rose-300"
              title="0 Token：写入本地文献库、标为必读并自动迁移旧书签与批注"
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
          >
            <IconBookmark size={12} filled={isStarred || Boolean(promotedId)} />
            {isStarred || promotedId ? "已收藏" : "收藏"}
          </button>
          <QuickNotePopover
            note={localNote}
            onSave={saveWorkNote}
          />
          <ProjectAttachButton
            itemKey={attachKey}
            itemKind={attachKind}
            title={work.titleZh || work.title}
            url={promotedId ? `/items/${promotedId}` : work.url}
            sourceName={`${piName} · ${work.journal ?? "PI追踪"}`}
          />
        </div>
      </div>

      {localNote && (
        <QuickNotePopover note={localNote} align="left" onSave={saveWorkNote}>
          <p className="rounded-md border border-accent/25 bg-accent/[0.06] px-2.5 py-1 text-ui-caption leading-relaxed text-ink-2 hover:border-accent/50">
            <span className="mr-1 font-semibold text-accent">批注：</span>
            {localNote}
          </p>
        </QuickNotePopover>
      )}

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
          ) : insightFieldCount > 0 && intel ? (
            <div className="space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-semibold text-ink-3">研究逻辑 5 阶段拆解</span>
                  {intel.abstractOnly && (
                    <span className="rounded-full bg-amber-500/15 px-2 py-0.5 text-[11px] text-amber-700 dark:text-amber-300">
                      仅基于摘要初步判断，实验对照与局限需核查全文
                    </span>
                  )}
                </div>
                <button type="button" onClick={() => setIntelShowAll((v) => !v)} className="text-accent hover:underline">
                  {intelShowAll ? "精简为 5 步核心 ▴" : "展开完整 5 阶段 ▾"}
                </button>
              </div>
              <InsightLogicChain
                insights={intel}
                compact
                expanded={intelShowAll}
                onSelectStep={() => setIntelShowAll(true)}
              />
            </div>
          ) : (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-dashed border-line bg-surface px-3 py-2.5">
              <span className="text-ink-3">当前为按需省钱模式：需要精读本篇时点击右侧按钮手动生成 10 字段拆解。</span>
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
            href={`https://doi.org/${work.doi.replace(/^https?:\/\/(?:dx\.)?doi\.org\//i, "")}`}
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
    </Tag>
  );
}

const AVATAR_PALETTE: Record<FocalLabDomain, string> = {
  wgd_fish: "bg-sky-500/15 text-sky-700 border-sky-500/30 dark:text-sky-300",
  sex_evolution: "bg-rose-500/15 text-rose-700 border-rose-500/30 dark:text-rose-300",
  assembly_methods: "bg-indigo-500/15 text-indigo-700 border-indigo-500/30 dark:text-indigo-300",
  regulatory_singlecell: "bg-emerald-500/15 text-emerald-700 border-emerald-500/30 dark:text-emerald-300",
  te_polyploidy_cross: "bg-amber-500/15 text-amber-700 border-amber-500/30 dark:text-amber-300",
  popgen_speciation: "bg-violet-500/15 text-violet-700 border-violet-500/30 dark:text-violet-300",
  phylogenetics_macro: "bg-teal-500/15 text-teal-700 border-teal-500/30 dark:text-teal-300",
  ai_protein_evo: "bg-fuchsia-500/15 text-fuchsia-700 border-fuchsia-500/30 dark:text-fuchsia-300",
  evo_devo: "bg-orange-500/15 text-orange-700 border-orange-500/30 dark:text-orange-300",
  aquaculture_breeding: "bg-cyan-500/15 text-cyan-700 border-cyan-500/30 dark:text-cyan-300",
};

const QUICK_PI_AREA_TAGS = [
  "WGD/重二倍化",
  "性染色体/性别决定",
  "T2T/泛基因组",
  "跨物种单细胞",
  "顺式调控/增强子",
  "转座元件",
  "群体遗传/ARG",
  "适应性渐渗/物种形成",
  "系统发育/宏演化",
  "AI基因组/蛋白模型",
  "演化发育",
  "水产遗传育种",
] as const;

function piInitials(piName: string): string {
  const clean = piName.replace(/\([^)]*\)/g, "").trim();
  const parts = clean.split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "PI";
  if (parts.length === 1) return parts[0]!.slice(0, 2).toUpperCase();
  return `${parts[0]![0]!}${parts[parts.length - 1]![0]!}`.toUpperCase();
}

function scholarAuthorUrl(piName: string, googleScholarId?: string | null): string {
  if (googleScholarId && googleScholarId.trim()) {
    return `https://scholar.google.com/citations?user=${encodeURIComponent(googleScholarId.trim())}&sortby=pubdate`;
  }
  const clean = piName.replace(/\([^)]*\)/g, "").trim();
  return `https://scholar.google.com/scholar?q=${encodeURIComponent(`author:"${clean}"`)}`;
}

export const handle: Screen = { tab: "me", name: L("大佬 PI 追踪", "Top PIs") };
export { pageHeaders as headers } from "@aihot/web/lib/api.server";

function YearlyWorksSvg({ yearlyWorks }: { yearlyWorks: Record<string, number> }) {
  const entries = Object.entries(yearlyWorks).sort(([a], [b]) => a.localeCompare(b)).slice(-10);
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
            <g key={year} className="cursor-pointer" onMouseEnter={() => setHoverIdx(idx)} onClick={() => setHoverIdx(idx)}>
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
  domains,
  closeHref,
  busy,
  starredIds,
  onToggleWorkStar,
  onPreviewWork,
  onSync,
  onTranslate,
  onUpdate,
  onImported,
  onRemove,
  onNotify,
}: {
  lab: FocalLabDetail;
  domains: Array<{ key: FocalLabDomain; label: string }>;
  closeHref: string;
  busy: boolean;
  starredIds: ReadonlySet<string>;
  onToggleWorkStar: (w: LabWorkItem, piName: string) => void;
  onPreviewWork: (w: LabWorkItem, piName: string) => void;
  onSync: (slug: string) => void;
  onTranslate: (slug: string) => void;
  onUpdate: (slug: string, patch: Record<string, unknown>) => Promise<boolean>;
  onImported: () => void;
  onRemove: (slug: string) => void;
  onNotify: (text: string) => void;
}) {
  const [openEras, setOpenEras] = useState<Record<string, boolean>>({});
  const detailRef = useRef<HTMLElement>(null);
  useEffect(() => {
    detailRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
  }, [lab.slug]);
  const [editing, setEditing] = useState(false);
  const [showBibImport, setShowBibImport] = useState(false);
  const [bibText, setBibText] = useState("");
  const [bibReplace, setBibReplace] = useState(lab.worksCount > 800);
  const [bibBusy, setBibBusy] = useState(false);
  const [showAllRecent, setShowAllRecent] = useState(false);
  const [edInst, setEdInst] = useState(lab.institution);
  const [edDomain, setEdDomain] = useState<FocalLabDomain>(lab.domain);
  const [edOrcid, setEdOrcid] = useState(lab.orcid ?? "");
  const [edOa, setEdOa] = useState(lab.openalexAuthorId ?? "");
  const [edExtraOa, setEdExtraOa] = useState((lab.extraOpenalexIds ?? []).join(", "));
  const [edScholarId, setEdScholarId] = useState(lab.googleScholarId ?? "");
  const [edAreas, setEdAreas] = useState(lab.focusAreas.join(", "));
  const [edTools, setEdTools] = useState(lab.keyTools.join(", "));
  const [edRel, setEdRel] = useState(lab.relevanceToMe ?? "");
  const [localNotesByArt, setLocalNotesByArt] = useState<Record<string, string | null>>({});

  useEffect(() => {
    setEditing(false);
    setShowBibImport(false);
    setBibText("");
    setBibReplace(lab.worksCount > 800);
    setShowAllRecent(false);
    setEdInst(lab.institution);
    setEdDomain(lab.domain);
    setEdOrcid(lab.orcid ?? "");
    setEdOa(lab.openalexAuthorId ?? "");
    setEdExtraOa((lab.extraOpenalexIds ?? []).join(", "));
    setEdScholarId(lab.googleScholarId ?? "");
    setEdAreas(lab.focusAreas.join(", "));
    setEdTools(lab.keyTools.join(", "));
    setEdRel(lab.relevanceToMe ?? "");
  }, [lab.slug]);

  const ov = getLabOverlap(lab);
  const allErasOpen = lab.topicEvolution.length > 0 && lab.topicEvolution.every((e) => openEras[e.era] !== false);
  const toggleAllEras = () => {
    const next: Record<string, boolean> = {};
    for (const e of lab.topicEvolution) next[e.era] = !allErasOpen;
    setOpenEras(next);
  };

  const saveEdit = async () => {
    const ok = await onUpdate(lab.slug, {
      institution: edInst.trim() || lab.institution,
      domain: edDomain,
      orcid: edOrcid.trim() || null,
      openalexAuthorId: edOa.trim() || null,
      extraOpenalexIds: edExtraOa.split(/[\s,，;；]+/).map((s) => s.trim()).filter(Boolean).slice(0, 6),
      googleScholarId: edScholarId.trim() || null,
      focusAreas: edAreas.split(/[,，]/).map((s) => s.trim()).filter(Boolean).slice(0, 12),
      keyTools: edTools.split(/[,，]/).map((s) => s.trim()).filter(Boolean).slice(0, 12),
      relevanceToMe: edRel.trim() || null,
    });
    if (ok) setEditing(false);
  };

  const handleImportBibtex = async () => {
    if (bibText.trim().length < 10) {
      onNotify("请先粘贴 Google Scholar 的 Public access / 主页列表 / BibTeX 文本，或上传 .bib/.txt 文件。");
      return;
    }
    setBibBusy(true);
    try {
      const res = await fetch(`/api/site/evobio/labs/${encodeURIComponent(lab.slug)}/import-bibtex`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ bibtex: bibText, replace: bibReplace }),
      });
      const json = await readJsonSafe<{ ok?: boolean; parsed?: number; added?: number; updated?: number; stored?: number; totalWorks?: number; enrichedCount?: number }>(res);
      if (!res.ok || !json?.ok) {
        onNotify(`Scholar 论文导入失败或未解析到有效条目（HTTP ${res.status}）。`);
        return;
      }
      setBibText("");
      setBibReplace(false);
      setShowBibImport(false);
      onNotify(
        `已导入对齐 Google Scholar 论文：解析 ${json.parsed ?? 0} 条，新增 ${json.added ?? 0} 篇（入库展示 ${json.stored ?? json.added ?? 0} 篇），合并更新 ${json.updated ?? 0} 篇`
        + ((json.enrichedCount ?? 0) > 0 ? `，按 DOI 补全被引/主题/日期 ${json.enrichedCount} 篇` : "")
        + "，并已自动重算三阶段脉络与代表作。",
      );
      onImported();
    } catch {
      onNotify("导入请求异常，请重试。");
    } finally {
      setBibBusy(false);
    }
  };

  const handleExportMd = () => {
    const md = buildPiTrajectoryMarkdown(lab);
    downloadTextFile(`${lab.slug}-trajectory.md`, md);
    onNotify(`已导出《${lab.piName} 研究脉络》Markdown 文件（0 Token）。`);
  };

  const handleCopyMd = async () => {
    const ok = await tryCopyText(buildPiTrajectoryMarkdown(lab));
    onNotify(ok ? "已复制 PI 研究脉络 Markdown。" : "复制失败，请检查剪贴板权限。");
  };

  return (
    <section ref={detailRef} className="card mb-6 min-w-0 space-y-4 border-accent/40 p-3.5 sm:space-y-5 sm:p-4 lg:p-5">
      <div className="flex flex-col gap-3 lg:flex-row lg:items-start lg:justify-between">
        <div className="min-w-0 flex-1 break-words">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-ui-heading-md font-semibold text-ink">{lab.piName} · {lab.labName}</h2>
            <span className={`rounded-full px-2 py-0.5 text-[11px] font-medium ${overlapBadgeCls(ov.level)}`}>{ov.label}</span>
          </div>
          <p className="mt-0.5 text-ui-caption-lg text-ink-3">
            {lab.institution}{lab.country ? `（${lab.country}）` : ""}
            {lab.openalexAuthorId && (
              <>
                {" · "}
                <a href={`https://openalex.org/${lab.openalexAuthorId}`} target="_blank" rel="noopener noreferrer" className="text-accent hover:underline">
                  OpenAlex {lab.openalexAuthorId}
                </a>
              </>
            )}
            {lab.orcid && <span className="mono ml-1 inline-block break-all text-[11px] text-ink-4 sm:ml-2">ORCID: {lab.orcid}</span>}
            {" · "}
            <a href={scholarAuthorUrl(lab.piName, lab.googleScholarId)} target="_blank" rel="noopener noreferrer" className="text-accent hover:underline">
              {lab.googleScholarId ? "Google Scholar 主页 →" : "Google Scholar 检索 →"}
            </a>
          </p>
          {lab.relevanceToMe && (
            <p className="mt-2 rounded-lg bg-bg-sunk px-3 py-2 text-ui-label text-ink-2">
              {lab.relevanceToMe}
            </p>
          )}
          {((lab.matchedTools && lab.matchedTools.length > 0) || ov.matchedTopics.length > 0) && (
            <div className="mt-2.5 flex flex-wrap items-center gap-1.5 text-[11px]">
              {lab.matchedTools?.map((tool) => (
                tool.softwareSlug ? (
                  <Link
                    key={tool.name}
                    to="/software"
                    className="mono rounded-full border border-indigo-400/35 bg-indigo-500/10 px-2 py-0.5 font-medium text-indigo-700 hover:bg-indigo-500/20 dark:text-indigo-300"
                    title="点击前往软件追踪"
                  >
                    {tool.name}{tool.latestVersion ? ` ${tool.latestVersion}` : ""}
                  </Link>
                ) : (
                  <span key={tool.name} className="mono rounded-full border border-line-soft bg-bg-sunk px-2 py-0.5 text-ink-3">
                    {tool.name}
                  </span>
                )
              ))}
              {ov.matchedTopics.map((tp) => (
                <Link
                  key={tp.slug}
                  to={`/topics/${encodeURIComponent(tp.slug)}`}
                  className="rounded-full border border-accent/30 bg-accent/10 px-2 py-0.5 font-medium text-accent hover:bg-accent/20"
                >
                  专题：{tp.name} →
                </Link>
              ))}
              {ov.matchedTrendSlug && (
                <Link
                  to={`/trends?topic=${encodeURIComponent(ov.matchedTrendSlug)}`}
                  className="rounded-full border border-emerald-500/35 bg-emerald-500/10 px-2 py-0.5 font-medium text-emerald-700 hover:bg-emerald-500/20 dark:text-emerald-300"
                >
                  关联趋势 →
                </Link>
              )}
            </div>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-1.5 text-ui-caption">
          <button type="button" disabled={busy} onClick={() => onSync(lab.slug)} className="rounded-lg border border-line bg-bg-sunk px-2.5 py-1 font-medium text-ink hover:border-accent disabled:opacity-50">
            立即同步
          </button>
          <button type="button" disabled={busy} onClick={() => onTranslate(lab.slug)} className="rounded-lg border border-accent/35 bg-accent/10 px-2.5 py-1 font-medium text-accent hover:bg-accent/15 disabled:opacity-50">
            翻译标题
          </button>
          <button type="button" onClick={() => setShowBibImport((v) => !v)} className="rounded-lg border border-indigo-400/35 bg-indigo-500/10 px-2.5 py-1 font-medium text-indigo-700 hover:bg-indigo-500/15 dark:text-indigo-300">
            {showBibImport ? "收起导入" : "导入 Scholar 论文"}
          </button>
          <button type="button" onClick={() => setEditing((v) => !v)} className="rounded-lg border border-line px-2.5 py-1 text-ink-2 hover:border-accent hover:text-accent">
            {editing ? "收起编辑" : "编辑信息"}
          </button>
          <button type="button" onClick={() => void handleCopyMd()} className="rounded-lg border border-line px-2.5 py-1 text-ink-2 hover:border-accent hover:text-accent">
            复制脉络
          </button>
          <button type="button" onClick={handleExportMd} className="rounded-lg border border-line px-2.5 py-1 text-ink-2 hover:border-accent hover:text-accent">
            导出 .md
          </button>
          <button type="button" disabled={busy} onClick={() => onRemove(lab.slug)} className="rounded-lg border border-line px-2.5 py-1 text-ink-3 hover:border-hot hover:text-hot disabled:opacity-50">
            移除/隐藏
          </button>
          <Link to={closeHref} className="ml-1 text-ui-caption-lg text-ink-3 hover:text-ink">
            关闭 ×
          </Link>
        </div>
      </div>

      {showBibImport && (
        <div className="space-y-2 rounded-lg border border-indigo-400/30 bg-indigo-500/[0.04] p-3 text-ui-caption">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-medium text-ink">Google Scholar 论文对齐导入（0 反爬风险 · 自动去重并保留中文标题）</span>
            <label className="cursor-pointer rounded border border-line bg-surface px-2.5 py-0.5 text-ink-2 hover:border-accent hover:text-accent">
              选择 .bib / .txt 文件
              <input
                type="file"
                accept=".bib,.bibtex,.txt"
                className="sr-only"
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (!f) return;
                  void f.text().then((txt) => setBibText(txt));
                  e.target.value = "";
                }}
              />
            </label>
          </div>
          <p className="text-[11px] text-ink-3">
            支持直接粘贴：① PI 主页右侧「Public access → View all」全选复制（推荐，自带原文链接与 DOI）；② 直接在 PI 主页论文列表全选复制；③ BibTeX（.bib）。文献很多时可分批粘贴，系统自动按 DOI / 标题去重叠加。
          </p>
          <textarea
            rows={5}
            value={bibText}
            onChange={(e) => setBibText(e.target.value)}
            placeholder={"直接粘贴 Public access → View all 全文、主页列表，或 BibTeX（@article{...}）"}
            className="mono w-full rounded border border-line bg-surface px-2.5 py-2 text-[11px] text-ink placeholder:text-ink-4 focus:border-accent focus:outline-none"
          />
          <div className="flex flex-wrap items-center justify-between gap-2">
            <label className="inline-flex flex-wrap cursor-pointer items-center gap-1.5 text-[11px] text-ink-2">
              <input
                type="checkbox"
                checked={bibReplace}
                onChange={(e) => setBibReplace(e.target.checked)}
                className="accent-indigo-600"
              />
              清空旧自动抓取记录，以本次 Scholar 论文重建（保留中文标题）
              {lab.worksCount > 800 && (
                <span className="text-amber-700 dark:text-amber-300">
                  （当前总论文数 {lab.worksCount} 偏高，疑为同名聚合污染，已默认勾选重建）
                </span>
              )}
            </label>
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setShowBibImport(false)} className="rounded border border-line px-3 py-1 text-ink-3">取消</button>
              <button type="button" disabled={bibBusy} onClick={() => void handleImportBibtex()} className="rounded bg-indigo-600 px-3 py-1 font-medium text-white hover:opacity-90 disabled:opacity-50">
                {bibBusy ? "对齐导入中..." : "导入并去重对齐"}
              </button>
            </div>
          </div>
        </div>
      )}

      {editing && (
        <div className="space-y-2 rounded-lg border border-line bg-bg p-3 text-ui-caption">
          <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
            <input type="text" value={edInst} onChange={(e) => setEdInst(e.target.value)} placeholder="机构名称" className="rounded border border-line bg-surface px-2.5 py-1.5 text-ink" />
            <select value={edDomain} onChange={(e) => setEdDomain(e.target.value as FocalLabDomain)} className="rounded border border-line bg-surface px-2.5 py-1.5 text-ink">
              {domains.map((d) => <option key={d.key} value={d.key}>{d.label}</option>)}
            </select>
            <input type="text" value={edOrcid} onChange={(e) => setEdOrcid(e.target.value)} placeholder="ORCID（自动合并 Works）" className="rounded border border-line bg-surface px-2.5 py-1.5 text-ink" />
            <input type="text" value={edOa} onChange={(e) => setEdOa(e.target.value)} placeholder="主 OpenAlex Author ID（如 A...）" className="rounded border border-line bg-surface px-2.5 py-1.5 text-ink" />
          </div>
          <div className="grid gap-2 sm:grid-cols-2">
            <input type="text" value={edScholarId} onChange={(e) => setEdScholarId(e.target.value)} placeholder="Google Scholar ID 或主页 URL（如 ?user=XXXX）" className="rounded border border-line bg-surface px-2.5 py-1.5 text-ink" />
            <input type="text" value={edExtraOa} onChange={(e) => setEdExtraOa(e.target.value)} placeholder="附加 OpenAlex ID（分身合并，逗号分隔）" className="rounded border border-line bg-surface px-2.5 py-1.5 text-ink" />
          </div>
          <div className="grid gap-2 sm:grid-cols-2">
            <input type="text" value={edAreas} onChange={(e) => setEdAreas(e.target.value)} placeholder="研究方向（逗号分隔）" className="rounded border border-line bg-surface px-2.5 py-1.5 text-ink" />
            <input type="text" value={edTools} onChange={(e) => setEdTools(e.target.value)} placeholder="代表工具（逗号分隔，如 hifiasm, minimap2）" className="rounded border border-line bg-surface px-2.5 py-1.5 text-ink" />
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-[11px] text-ink-4">快捷标签：</span>
            {QUICK_PI_AREA_TAGS.map((tag) => {
              const current = edAreas.split(/[,，]/).map((s) => s.trim()).filter(Boolean);
              const active = current.includes(tag);
              return (
                <button
                  key={tag}
                  type="button"
                  onClick={() => {
                    const next = active ? current.filter((s) => s !== tag) : [...current, tag];
                    setEdAreas(next.join(", "));
                  }}
                  className={`rounded-full border px-2 py-0.5 text-[11px] transition-colors ${
                    active ? "border-accent bg-accent/15 font-medium text-accent" : "border-line bg-surface text-ink-3 hover:text-ink"
                  }`}
                >
                  {active ? "✓ " : "+ "}{tag}
                </button>
              );
            })}
          </div>
          <input type="text" value={edRel} onChange={(e) => setEdRel(e.target.value)} placeholder="与我研究的相关性备注" className="w-full rounded border border-line bg-surface px-2.5 py-1.5 text-ink" />
          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => setEditing(false)} className="rounded border border-line px-3 py-1 text-ink-3">取消</button>
            <button type="button" disabled={busy} onClick={() => void saveEdit()} className="rounded bg-ink px-3 py-1 font-medium text-bg hover:opacity-90 disabled:opacity-50">
              保存修改
            </button>
          </div>
        </div>
      )}

      <div className="grid grid-cols-3 gap-2 sm:gap-3">
        <div className="min-w-0 rounded-lg bg-bg-sunk p-2.5 sm:p-3">
          <div className="text-ui-caption text-ink-4">总论文数</div>
          <div className="num text-ui-body-lg font-semibold text-ink sm:text-ui-heading-md">{lab.worksCount}</div>
        </div>
        <div className="min-w-0 rounded-lg bg-bg-sunk p-2.5 sm:p-3">
          <div className="text-ui-caption text-ink-4">总被引频次</div>
          <div className="num text-ui-body-lg font-semibold text-ink sm:text-ui-heading-md">{lab.citedByCount}</div>
        </div>
        <div className="min-w-0 rounded-lg bg-bg-sunk p-2.5 sm:p-3">
          <div className="text-ui-caption text-ink-4">h-index</div>
          <div className="num text-ui-body-lg font-semibold text-ink sm:text-ui-heading-md">{lab.hIndex ?? "—"}</div>
        </div>
      </div>

      <YearlyWorksSvg yearlyWorks={lab.yearlyWorks} />

      {lab.topicEvolution.length > 0 && (
        <div className="space-y-2.5">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-ui-body-sm font-semibold text-ink">研究主题演进脉络</h3>
            <button type="button" onClick={toggleAllEras} className="text-ui-caption font-medium text-ink-3 hover:text-accent">
              {allErasOpen ? "全部折叠" : "全部展开"}
            </button>
          </div>
          <LabEvolutionTimelineSvg eras={lab.topicEvolution} />
          <div className="grid gap-3 md:grid-cols-3">
            {lab.topicEvolution.map((era) => {
              const isOpen = openEras[era.era] !== false;
              return (
                <div key={era.era} className="min-w-0 break-words rounded-lg border border-line-soft p-3 text-ui-caption-lg">
                  <button type="button" onClick={() => setOpenEras((prev) => ({ ...prev, [era.era]: !isOpen }))} className="flex w-full items-baseline justify-between gap-2 text-left">
                    <span className="font-semibold text-ink">{isOpen ? "▾" : "▸"} {era.label}</span>
                    <span className="num text-ui-caption text-ink-4">{era.yearRange} · {era.worksCount} 篇</span>
                  </button>
                  {era.topTopics.length > 0 && (
                    <div className="mt-2 flex flex-wrap gap-1">
                      {era.topTopics.slice(0, isOpen ? undefined : 2).map((t) => (
                        <span key={t} className="chip">{t}</span>
                      ))}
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
        <div className="min-w-0 space-y-2">
          <h3 className="text-ui-body-sm font-semibold text-ink">
            近期最新研究{lab.recentWorks.length > 0 ? <span className="ml-1.5 text-ui-caption font-normal text-ink-4">（共 {lab.recentWorks.length} 篇）</span> : null}
          </h3>
          {lab.recentWorks.length === 0 ? (
            <p className="text-ui-caption text-ink-4">待同步后填充</p>
          ) : (
            <>
              <ul className="space-y-2.5">
                {(showAllRecent ? lab.recentWorks : lab.recentWorks.slice(0, 12)).map((w) => (
                  <PiWorkCard
                    key={w.id}
                    work={w}
                    piName={lab.piName}
                    labSlug={lab.slug}
                    variant="recent"
                    isStarred={starredIds.has(makePiWorkBookmarkId(w))}
                    onToggleStar={onToggleWorkStar}
                    onPreview={onPreviewWork}
                  />
                ))}
              </ul>
              {lab.recentWorks.length > 12 && (
                <button
                  type="button"
                  onClick={() => setShowAllRecent((v) => !v)}
                  className="w-full rounded-lg border border-line bg-bg-sunk px-3 py-1.5 text-ui-caption font-medium text-ink-2 hover:border-accent hover:text-accent"
                >
                  {showAllRecent ? "收起至最新 12 篇" : `展开其余 ${lab.recentWorks.length - 12} 篇（共 ${lab.recentWorks.length} 篇）`}
                </button>
              )}
            </>
          )}
        </div>

        <div className="min-w-0 space-y-2">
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
                  isStarred={starredIds.has(makePiWorkBookmarkId(w))}
                  onToggleStar={onToggleWorkStar}
                  onPreview={onPreviewWork}
                />
              ))}
            </ul>
          )}
        </div>
      </div>

      {lab.localArticles.length > 0 && (
        <div className="border-t border-line-soft pt-3">
          <h3 className="mb-2 text-ui-body-sm font-semibold text-ink">本站已收录该 PI 论文（精确作者/ORCID/DOI 匹配）</h3>
          <ul className="space-y-2 text-ui-label">
            {lab.localArticles.map((art) => (
              <li key={art.articleId} className="flex flex-col gap-2 rounded-lg border border-line-soft bg-bg/50 px-3 py-2 sm:flex-row sm:items-center sm:justify-between">
                <div className="min-w-0 flex-1 break-words">
                  <Link to={`/items/${art.articleId}`} className="font-medium text-ink hover:text-accent">
                    {art.title}
                  </Link>
                  <span className="ml-2 text-ui-caption text-ink-4">
                    {art.isPreprint ? "预印本 · " : ""}
                    {art.journal ? `${art.journal} · ` : ""}
                    {art.publishedAt ? art.publishedAt.slice(0, 10) : ""}
                  </span>
                </div>
                <div className="flex shrink-0 items-center gap-1.5">
                  <QuickNotePopover
                    note={localNotesByArt[art.articleId] ?? null}
                    onSave={async (nextNote) => {
                      const res = await fetch(`/api/site/evobio/items/${encodeURIComponent(art.articleId)}/note`, {
                        method: "PATCH",
                        headers: { "Content-Type": "application/json" },
                        body: JSON.stringify({ note: nextNote }),
                      });
                      if (!res.ok) return false;
                      setLocalNotesByArt((p) => ({ ...p, [art.articleId]: nextNote }));
                      patchCachedFeedbackNote(art.articleId, nextNote);
                      invalidatePageReuse(["/starred", "/my-research"]);
                      return true;
                    }}
                  />
                  <ProjectAttachButton
                    itemKey={art.articleId}
                    itemKind="paper"
                    title={art.title}
                    url={`/items/${art.articleId}`}
                    sourceName={art.journal ?? lab.piName}
                  />
                </div>
              </li>
            ))}
          </ul>
        </div>
      )}
      <div className="flex justify-end border-t border-line-soft pt-3">
        <Link to={closeHref} className="rounded-full border border-line bg-surface px-3 py-1 text-ui-caption font-medium text-ink-2 hover:border-accent hover:text-accent">
          ↑ 收起详情 · 返回团队列表
        </Link>
      </div>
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
  return clientReusePage(180, { data, selectedSlug: lab || null });
}

export function meta() {
  return [{ title: "大佬 PI 与课题组追踪 · EvoBioRadar" }];
}

export default function FocalLabsPage() {
  const { data, selectedSlug } = useLoaderData<typeof loader>();
  const revalidator = useRevalidator();
  const starred = useStarred();
  const starredIds = useMemo(() => new Set(starred.map((s) => s.id)), [starred]);
  const totalLabs = data.domains.reduce((sum, d) => sum + d.count, 0);
  const [items, setItems] = useState(data.items);
  useEffect(() => {
    setItems(data.items);
  }, [data.items]);

  const [viewTab, setViewTab] = useState<"pis" | "feed">("pis");
  const [feedWindow, setFeedWindow] = useState<"all" | "30d" | "90d">("all");
  const [hideCollected, setHideCollected] = useState(false);
  const [selectedFeedKeys, setSelectedFeedKeys] = useState<string[]>([]);
  const [batchBusy, setBatchBusy] = useState(false);
  const [filterQ, setFilterQ] = useState("");
  const [highOnly, setHighOnly] = useState(false);
  const [sortBy, setSortBy] = useState<"overlap" | "latest" | "hindex" | "cited">("overlap");
  const [showHidden, setShowHidden] = useState(false);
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
  const [previewItem, setPreviewItem] = useState<FeedItemSummary | null>(null);

  const toggleWorkStar = (work: LabWorkItem, piNameLabel: string) => {
    const id = makePiWorkBookmarkId(work);
    const wasStarred = starredIds.has(id);
    const summaryParts = [
      work.authors ? `作者：${work.authors}` : null,
      work.abstractSnippet ?? null,
      work.url ? `原文：${work.url}` : null,
    ].filter(Boolean);
    toggleStar({
      id,
      title: work.titleZh || work.title,
      summary: summaryParts.join("\n") || null,
      sourceName: `${piNameLabel} · ${work.journal ?? "PI追踪"}`,
      publishedAt: work.publishedDate ?? (work.year ? `${work.year}-01-01` : null),
      score: null,
      aiSelected: false,
    });
    if (!wasStarred) {
      void fetch(`/api/site/evobio/bookmarks/${encodeURIComponent(id)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ tags: ["大佬PI", piNameLabel.replace(/\([^)]*\)/g, "").trim()] }),
      }).catch(() => {});
      setMsg(`已收藏《${(work.titleZh || work.title).slice(0, 48)}》，可在「收藏」看板查看并导出引用。`);
    }
  };

  const refreshLabsData = () => {
    invalidatePageReuse("/labs");
    revalidator.revalidate();
  };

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
      setPiName("");
      setInstitution("");
      setCountry("");
      setOrcid("");
      setOaId("");
      setRor("");
      setRelevance("");
      setHits([]);
      setMsg(created.synced ? "已添加 PI 并完成 OpenAlex 研究脉络同步。" : "已添加 PI，将在下次定时任务中同步。");
      refreshLabsData();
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
      if (res.ok) {
        setMsg("已完成即时同步（保留已有中文标题），正在刷新视图...");
        refreshLabsData();
      } else {
        setMsg(`同步失败（HTTP ${res.status}）`);
      }
    } finally {
      setBusy(false);
    }
  };

  const updateLab = async (slug: string, patch: Record<string, unknown>): Promise<boolean> => {
    setBusy(true);
    setMsg(null);
    try {
      const res = await fetch(`/api/site/evobio/labs/${encodeURIComponent(slug)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(patch),
      });
      if (!res.ok) {
        setMsg(`更新失败（HTTP ${res.status}）`);
        return false;
      }
      setMsg("已保存 PI 信息修改。");
      refreshLabsData();
      return true;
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
        setMsg("已移除/隐藏该 PI（内置默认 PI 不会在定时任务中复活，可从底部列表一键恢复）。");
        refreshLabsData();
      }
    } finally {
      setBusy(false);
    }
  };

  const restoreLab = async (slug: string) => {
    setBusy(true);
    try {
      const res = await fetch(`/api/site/evobio/labs/${encodeURIComponent(slug)}/restore`, { method: "POST" });
      if (res.ok) {
        setMsg("已恢复该默认 PI 并触发同步。");
        refreshLabsData();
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
      const detail = out.synced > 0 ? `（OpenAlex ${out.viaOpenAlex ?? 0} / Europe PMC ${out.viaEpmc ?? 0}）` : "";
      const errTip = out.sampleError ? `｜原因示例：${out.sampleError}` : "";
      setMsg(`已完成批量同步：成功 ${out.synced} 位 PI${detail}${out.errors > 0 ? `，失败 ${out.errors} 位` : ""}${errTip}`);
      refreshLabsData();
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
      const ov = getLabOverlap(lab);
      if (highOnly && ov.level !== "high") return false;
      if (q) {
        const hay = `${lab.piName} ${lab.labName} ${lab.institution} ${lab.focusAreas.join(" ")} ${lab.keyTools.join(" ")} ${lab.latestWork?.title ?? ""}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
    const ovRank = (l: FocalLabItem) => {
      const lv = getLabOverlap(l).level;
      return lv === "high" ? 3 : lv === "medium" ? 2 : 1;
    };
    return [...list].sort((a, b) => {
      if (sortBy === "latest") return normalizeWorkDateKey(b.latestWork ?? { year: 0 }).localeCompare(normalizeWorkDateKey(a.latestWork ?? { year: 0 })) || b.citedByCount - a.citedByCount;
      if (sortBy === "hindex") return (b.hIndex ?? -1) - (a.hIndex ?? -1) || b.citedByCount - a.citedByCount;
      if (sortBy === "cited") return b.citedByCount - a.citedByCount;
      return ovRank(b) - ovRank(a) || normalizeWorkDateKey(b.latestWork ?? { year: 0 }).localeCompare(normalizeWorkDateKey(a.latestWork ?? { year: 0 })) || b.citedByCount - a.citedByCount;
    });
  }, [items, filterQ, highOnly, sortBy]);

  // Deduplicated + co-author-aggregated recent works stream sorted strictly by ISO date
  const recentFeed = useMemo(() => {
    const q = filterQ.trim().toLowerCase();
    const nowMs = Date.now();
    const d30 = new Date(nowMs - 30 * 86_400_000).toISOString().slice(0, 10);
    const d90 = new Date(nowMs - 90 * 86_400_000).toISOString().slice(0, 10);
    const map = new Map<string, {
      key: string;
      work: LabWorkItem;
      dateKey: string;
      pis: Array<{ slug: string; piName: string; domain: FocalLabDomain; institution: string }>;
    }>();

    for (const lab of visiblePis) {
      for (const w of lab.recentWorksPreview ?? (lab.latestWork ? [lab.latestWork] : [])) {
        const doiKey = (w.doi ?? "").trim().toLowerCase().replace(/^https?:\/\/(?:dx\.)?doi\.org\//i, "");
        const dedupeKey = doiKey || w.title.trim().toLowerCase();
        if (!dedupeKey) continue;
        const dateKey = normalizeWorkDateKey(w);
        if (feedWindow === "30d" && dateKey < d30) continue;
        if (feedWindow === "90d" && dateKey < d90) continue;
        if (hideCollected && (w.localArticleId || starredIds.has(makePiWorkBookmarkId(w)))) continue;
        if (q && !`${w.title} ${w.titleZh ?? ""} ${lab.piName} ${w.journal ?? ""} ${w.authors ?? ""}`.toLowerCase().includes(q)) continue;

        const existing = map.get(dedupeKey);
        if (existing) {
          if (!existing.pis.some((p) => p.slug === lab.slug)) {
            existing.pis.push({ slug: lab.slug, piName: lab.piName, domain: lab.domain, institution: lab.institution });
          }
          if (!existing.work.localArticleId && w.localArticleId) existing.work = { ...existing.work, localArticleId: w.localArticleId, hasInsights: w.hasInsights };
          if (!existing.work.note && w.note) existing.work = { ...existing.work, note: w.note };
        } else {
          map.set(dedupeKey, {
            key: dedupeKey,
            work: w,
            dateKey,
            pis: [{ slug: lab.slug, piName: lab.piName, domain: lab.domain, institution: lab.institution }],
          });
        }
      }
    }
    return [...map.values()].sort(
      (a, b) => b.dateKey.localeCompare(a.dateKey) || b.pis.length - a.pis.length || b.work.citedByCount - a.work.citedByCount,
    );
  }, [visiblePis, filterQ, feedWindow, hideCollected, starredIds]);

  const toggleFeedSelect = (key: string) => {
    setSelectedFeedKeys((prev) => (prev.includes(key) ? prev.filter((k) => k !== key) : [...prev, key]));
  };

  const batchPromoteSelected = async () => {
    const targets = recentFeed.filter((e) => selectedFeedKeys.includes(e.key) && !e.work.localArticleId);
    if (targets.length === 0) return;
    setBatchBusy(true);
    setMsg(`正在批量入库 ${targets.length} 篇大佬论文（0 Token）...`);
    let okCount = 0;
    for (const entry of targets) {
      try {
        const res = await fetch("/api/site/evobio/labs/works/promote", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            piName: entry.pis[0]!.piName,
            labSlug: entry.pis[0]!.slug,
            title: entry.work.title,
            doi: entry.work.doi ?? null,
            url: entry.work.url ?? null,
            journal: entry.work.journal ?? null,
            year: entry.work.year ?? null,
            publishedDate: entry.work.publishedDate ?? null,
            citedByCount: entry.work.citedByCount ?? 0,
            authors: entry.work.authors ?? null,
            abstractSnippet: entry.work.abstractSnippet ?? null,
            topics: entry.work.topics ?? [],
            pubType: entry.work.pubType ?? null,
            isOpenAccess: Boolean(entry.work.isOpenAccess),
            runInsights: false,
          }),
        });
        if (res.ok) okCount++;
      } catch {
        // Continue with remaining works.
      }
    }
    setSelectedFeedKeys([]);
    setBatchBusy(false);
    invalidatePageReuse(["/labs", "/starred", "/my-research"]);
    void hydrateStarredFromLocalServer();
    refreshLabsData();
    setMsg(`批量必读入库完成：成功 ${okCount} / ${targets.length} 篇（已同步收藏夹并自动迁移旧书签）。`);
  };

  const [feedPage, setFeedPage] = useState(1);
  const [feedShowAll, setFeedShowAll] = useState(false);
  const [piPage, setPiPage] = useState(1);
  const [piShowAll, setPiShowAll] = useState(false);
  useEffect(() => {
    setFeedPage(1);
    setPiPage(1);
  }, [filterQ, highOnly, sortBy, data.domain, feedWindow, hideCollected]);
  const pagedFeed = useMemo(
    () => (feedShowAll ? recentFeed : recentFeed.slice((feedPage - 1) * LABS_PAGE_SIZE, feedPage * LABS_PAGE_SIZE)),
    [recentFeed, feedShowAll, feedPage],
  );
  const pagedPis = useMemo(
    () => (piShowAll ? visiblePis : visiblePis.slice((piPage - 1) * LABS_PAGE_SIZE, piPage * LABS_PAGE_SIZE)),
    [visiblePis, piShowAll, piPage],
  );

  const hiddenLabs = data.hiddenLabs ?? [];
  const recommendedPis = data.recommendedPis ?? [];
  const [showRecs, setShowRecs] = useState(false);
  const [recBusyName, setRecBusyName] = useState<string | null>(null);

  const followRecommendedPi = async (rec: RecommendedPiCandidate) => {
    setRecBusyName(rec.piName);
    setMsg(null);
    try {
      let targetName = rec.piName;
      let targetInst = rec.institution;
      let targetCountry = rec.country;
      let targetOrcid = rec.orcid;
      let targetRor = rec.institutionRor;
      let targetOaId: string | null = null;
      let targetDomain: FocalLabDomain = rec.domain;

      if (!targetInst) {
        const resPi = await fetch(`/api/site/evobio/items/${encodeURIComponent(rec.sampleArticleId)}/resolve-pi`).catch(() => null);
        if (resPi && resPi.ok) {
          const json = (await resPi.json()) as ResolveArticlePiResponse;
          if (json.primary) {
            targetName = json.primary.piName || targetName;
            targetInst = json.primary.institution || targetInst;
            targetCountry = json.primary.country ?? targetCountry;
            targetOrcid = json.primary.orcid ?? targetOrcid;
            targetRor = json.primary.institutionRor ?? targetRor;
            targetOaId = json.primary.openalexAuthorId ?? null;
          }
          if (json.inferredDomain) targetDomain = json.inferredDomain;
        }
      }

      if (!targetInst) {
        setShowAdd(true);
        setSearchQ(targetName);
        setPiName(targetName);
        setDomain(targetDomain);
        setMsg(`暂未自动解析到 ${targetName} 的单位，已为你填入添加面板，请检索或补充机构。`);
        return;
      }

      const res = await fetch("/api/site/evobio/labs", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          piName: targetName,
          institution: targetInst,
          country: targetCountry,
          domain: targetDomain,
          orcid: targetOrcid,
          openalexAuthorId: targetOaId,
          institutionRor: targetRor,
          relevanceToMe: `从高频相关/必读论文《${rec.sampleTitle.slice(0, 60)}》自动推荐加入`,
        }),
      });
      if (!res.ok) {
        setMsg(`关注 ${targetName} 失败（HTTP ${res.status}）`);
        return;
      }
      setMsg(`已将 ${targetName}（${targetInst}）加入大佬追踪并触发多源同步。`);
      refreshLabsData();
    } finally {
      setRecBusyName(null);
    }
  };

  const followAllRecommendedPis = async () => {
    const withInst = recommendedPis.filter((r) => Boolean(r.institution));
    if (withInst.length === 0) return;
    setBusy(true);
    let okCount = 0;
    for (const rec of withInst) {
      try {
        const res = await fetch("/api/site/evobio/labs", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            piName: rec.piName,
            institution: rec.institution,
            country: rec.country,
            domain: rec.domain,
            orcid: rec.orcid,
            institutionRor: rec.institutionRor,
            relevanceToMe: `从高频相关/必读论文《${rec.sampleTitle.slice(0, 60)}》批量推荐加入`,
          }),
        });
        if (res.ok) okCount++;
      } catch {
        // Continue batch.
      }
    }
    setBusy(false);
    setMsg(`已批量关注 ${okCount} / ${withInst.length} 位高频未关注 PI。`);
    refreshLabsData();
  };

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
              <button type="button" disabled={busy} onClick={() => void syncPendingAll()} className="rounded-lg border border-line bg-surface px-3 py-1.5 text-ui-caption font-medium text-ink-2 hover:border-accent hover:text-accent disabled:opacity-50">
                一键同步待更新 PI ({pendingCount})
              </button>
            )}
            <button type="button" onClick={() => setShowAdd((v) => !v)} className="rounded-lg bg-accent px-3 py-1.5 text-ui-caption font-medium text-white hover:opacity-90">
              {showAdd ? "收起面板" : "+ 关注新大佬 PI"}
            </button>
          </div>
        </div>
        <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-ui-caption-lg text-ink-3">
          <span>
            关注 <strong className="num text-ink">{totalLabs}</strong> 位 PI
          </span>
          <button
            type="button"
            onClick={() => {
              setViewTab("feed");
              setFeedWindow("30d");
            }}
            className="text-accent hover:underline"
          >
            近 30 天新发 <strong className="num">{data.recent30dWorks ?? 0}</strong> 篇 →
          </button>
          <button
            type="button"
            onClick={() => {
              setViewTab("feed");
              setFeedWindow("90d");
            }}
            className="text-ink-2 hover:text-accent hover:underline"
          >
            近 90 天新发 <strong className="num">{data.recent90dWorks ?? 0}</strong> 篇
          </button>
          <span className="text-ui-caption text-ink-4">已打通主题 / 趋势 / 软件版本 / 全站卡片 PI 徽章</span>
        </div>
      </header>

      {showAdd && (
        <section className="card mb-5 space-y-3 p-4 text-ui-caption-lg">
          <div className="flex flex-wrap gap-2">
            <input
              type="text"
              value={searchQ}
              onChange={(e) => setSearchQ(e.target.value)}
              placeholder="支持 PI 姓名、ORCID（如 0000-0002-1825-0097）或 OpenAlex ID"
              className="min-w-[220px] flex-1 rounded-lg border border-line bg-bg px-2.5 py-1.5 text-ink placeholder:text-ink-4"
            />
            <button type="button" disabled={busy} onClick={() => void searchPi()} className="rounded-lg border border-line bg-bg-sunk px-3 py-1.5 text-ui-caption font-medium text-ink hover:border-accent disabled:opacity-50">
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

      <nav className="mb-5 flex gap-2 overflow-x-auto pb-1 sm:flex-wrap sm:pb-0">
        <Link to="/labs" className={`shrink-0 rounded-full px-3 py-1.5 text-ui-caption-lg font-medium transition-colors ${data.domain === "all" ? "bg-ink text-bg" : "border border-line bg-surface text-ink-2 hover:text-ink"}`}>
          全部团队 <span className="num ml-1 opacity-70">{totalLabs}</span>
        </Link>
        {data.domains.map((d) => (
          <Link key={d.key} to={`/labs?domain=${d.key}`} className={`shrink-0 rounded-full px-3 py-1.5 text-ui-caption-lg font-medium transition-colors ${data.domain === d.key ? "bg-ink text-bg" : "border border-line bg-surface text-ink-2 hover:text-ink"}`}>
            {d.label} <span className="num ml-1 opacity-70">{d.count}</span>
          </Link>
        ))}
      </nav>

      {data.selectedLab && (
        <LabDetailSection
          lab={data.selectedLab}
          domains={data.domains}
          closeHref={data.domain !== "all" ? `/labs?domain=${encodeURIComponent(data.domain)}` : "/labs"}
          busy={busy}
          starredIds={starredIds}
          onToggleWorkStar={toggleWorkStar}
          onPreviewWork={(w, pn) => setPreviewItem(workToFeedItemSummary(w, pn))}
          onSync={(slug) => void syncLab(slug)}
          onTranslate={(slug) => {
            setBusy(true);
            setMsg("正在批量翻译该 PI 的近期与高被引代表作英文标题（prefilter 低价路由，15 条/批）...");
            void fetch(`/api/site/evobio/labs/${encodeURIComponent(slug)}/translate`, { method: "POST" })
              .then(async (res) => {
                const json = await readJsonSafe<{ ok?: boolean; translated?: number; remaining?: number; skipped?: string; error?: string }>(res);
                if (!res.ok || !json?.ok) setMsg(`翻译失败（HTTP ${res.status}）`);
                else if (json.skipped === "model_calls_disabled") setMsg("MODEL_CALLS_ENABLED 未开启，已跳过标题翻译。");
                else if (json.skipped === "in_progress") setMsg("该 PI 正在后台自动翻译标题，请稍候几秒刷新查看。");
                else if (json.error) {
                  setMsg(`标题翻译受阻（已译 ${json.translated ?? 0} 条）：${json.error}`);
                  if ((json.translated ?? 0) > 0) refreshLabsData();
                } else if ((json.translated ?? 0) === 0 && (json.remaining ?? 0) === 0) {
                  setMsg("该 PI 当前论文标题均已含中文，无需翻译。");
                } else {
                  setMsg(
                    `已完成 ${json.translated ?? 0} 条论文标题中文翻译`
                    + ((json.remaining ?? 0) > 0 ? `，还剩 ${json.remaining} 条待译（可再次点击继续）。` : "。"),
                  );
                  refreshLabsData();
                }
              })
              .catch(() => setMsg("网络异常，标题翻译失败。"))
              .finally(() => setBusy(false));
          }}
          onUpdate={updateLab}
          onImported={refreshLabsData}
          onRemove={(slug) => void removeLab(slug)}
          onNotify={setMsg}
        />
      )}

      {recommendedPis.length > 0 && (
        <section className="mb-4 rounded-xl border border-indigo-400/30 bg-indigo-500/[0.04] p-3 text-ui-caption">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <button type="button" onClick={() => setShowRecs((v) => !v)} className="font-semibold text-indigo-700 dark:text-indigo-300">
              {showRecs ? "▾" : "▸"} 发现 {recommendedPis.length} 位高频相关未关注通讯作者
            </button>
            <div className="flex items-center gap-2">
              {recommendedPis.some((r) => Boolean(r.institution)) && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void followAllRecommendedPis()}
                  className="rounded-md bg-indigo-600 px-2.5 py-1 font-medium text-white hover:opacity-90 disabled:opacity-50"
                >
                  全部一键加入（含单位）
                </button>
              )}
            </div>
          </div>
          {showRecs && (
            <div className="mt-2.5 grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
              {recommendedPis.map((rec) => (
                <div key={`${rec.piName}-${rec.sampleArticleId}`} className="flex flex-col justify-between gap-2 rounded-lg border border-line-soft bg-surface p-2.5">
                  <div className="space-y-0.5">
                    <div className="font-semibold text-ink">{rec.piName}</div>
                    <div className="truncate text-[11px] text-ink-3">
                      {rec.institution ? `${rec.institution}${rec.country ? ` (${rec.country})` : ""}` : "单位待自动识别"}
                    </div>
                    <div className="flex flex-wrap gap-1.5 pt-1 text-[10px]">
                      {rec.mustReadCount > 0 && (
                        <span className="rounded bg-rose-500/15 px-1.5 py-0 text-rose-700 dark:text-rose-300">必读 {rec.mustReadCount}</span>
                      )}
                      {rec.highRelCount > 0 && (
                        <span className="rounded bg-accent/15 px-1.5 py-0 text-accent">高相关 {rec.highRelCount}</span>
                      )}
                      <span className="rounded bg-bg-sunk px-1.5 py-0 text-ink-3">
                        {data.domains.find((d) => d.key === rec.domain)?.label ?? rec.domain}
                      </span>
                    </div>
                  </div>
                  <button
                    type="button"
                    disabled={recBusyName === rec.piName || busy}
                    onClick={() => void followRecommendedPi(rec)}
                    className="w-full rounded-md border border-indigo-400/40 bg-indigo-500/10 py-1 font-medium text-indigo-700 hover:bg-indigo-500/20 disabled:opacity-50 dark:text-indigo-300"
                  >
                    {recBusyName === rec.piName ? "识别添加中..." : rec.institution ? "+ 一键加入追踪" : "识别单位并加入"}
                  </button>
                </div>
              ))}
            </div>
          )}
        </section>
      )}

      <div className="mb-4 flex flex-wrap items-center gap-2 border-b border-line-soft pb-2.5 text-ui-caption">
        <button type="button" onClick={() => setViewTab("pis")} className={`rounded-full px-3.5 py-1.5 font-medium transition-colors ${viewTab === "pis" ? "bg-ink text-bg" : "border border-line bg-surface text-ink-2 hover:text-ink"}`}>
          关注的大佬 PI ({visiblePis.length})
        </button>
        <button type="button" onClick={() => setViewTab("feed")} className={`rounded-full px-3.5 py-1.5 font-medium transition-colors ${viewTab === "feed" ? "bg-ink text-bg" : "border border-line bg-surface text-ink-2 hover:text-ink"}`}>
          大佬近期新发论文流 ({recentFeed.length})
        </button>
        {viewTab === "feed" ? (
          <>
            <div className="inline-flex rounded-full border border-line bg-surface p-0.5">
              {([["all", "全部"], ["30d", "近 30 天"], ["90d", "近 90 天"]] as const).map(([k, lb]) => (
                <button
                  key={k}
                  type="button"
                  onClick={() => setFeedWindow(k)}
                  className={`rounded-full px-2.5 py-0.5 font-medium ${feedWindow === k ? "bg-accent/15 text-accent" : "text-ink-3 hover:text-ink"}`}
                >
                  {lb}
                </button>
              ))}
            </div>
            <button
              type="button"
              onClick={() => setHideCollected((v) => !v)}
              className={`rounded-full border px-3 py-1 font-medium transition-colors ${hideCollected ? "border-accent bg-accent/10 text-accent" : "border-line bg-surface text-ink-3 hover:text-ink"}`}
            >
              {hideCollected ? "✓ 已隐藏已入库/收藏" : "隐藏已入库/收藏"}
            </button>
            {selectedFeedKeys.length > 0 && (
              <button
                type="button"
                disabled={batchBusy}
                onClick={() => void batchPromoteSelected()}
                className="rounded-full bg-rose-600 px-3 py-1 font-medium text-white hover:opacity-90 disabled:opacity-50"
              >
                {batchBusy ? "入库中..." : `批量必读入库 (${selectedFeedKeys.length})`}
              </button>
            )}
          </>
        ) : (
          <>
            <button type="button" onClick={() => setHighOnly((v) => !v)} className={`rounded-full border px-3 py-1 font-medium transition-colors ${highOnly ? "border-accent bg-accent/10 text-accent" : "border-line bg-surface text-ink-3 hover:text-ink"}`}>
              {highOnly ? "✓ 仅看高重合" : "仅看高重合"}
            </button>
            <select value={sortBy} onChange={(e) => setSortBy(e.target.value as "overlap" | "latest" | "hindex" | "cited")} className="rounded-full border border-line bg-surface px-3 py-1 text-ink-2">
              <option value="overlap">按与我相关度</option>
              <option value="latest">按最新发文</option>
              <option value="hindex">按 h-index</option>
              <option value="cited">按总被引</option>
            </select>
          </>
        )}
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
            当前筛选条件下暂无可展示的大佬近期论文。
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
            {pagedFeed.map((entry) => {
              const primaryPi = entry.pis[0]!;
              const checked = selectedFeedKeys.includes(entry.key);
              return (
                <div key={entry.key} className="flex h-full min-w-0 flex-col gap-1">
                  <div className="flex flex-wrap items-center gap-1.5 px-1 text-ui-caption">
                    {!entry.work.localArticleId && (
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => toggleFeedSelect(entry.key)}
                        aria-label={`选择 ${entry.work.title}`}
                        className="size-3.5 cursor-pointer accent-accent"
                      />
                    )}
                    {entry.pis.map((p) => (
                      <Link
                        key={p.slug}
                        to={data.domain === "all" ? `/labs?lab=${encodeURIComponent(p.slug)}` : `/labs?domain=${data.domain}&lab=${encodeURIComponent(p.slug)}`}
                        className={`rounded-full border px-2 py-0.5 font-medium ${AVATAR_PALETTE[p.domain]}`}
                      >
                        {p.piName}
                      </Link>
                    ))}
                    {entry.pis.length > 1 && (
                      <span className="rounded-full bg-amber-500/15 px-1.5 py-0 text-[10px] font-medium text-amber-700 dark:text-amber-300">
                        共著 {entry.pis.length} 位关注 PI
                      </span>
                    )}
                  </div>
                  <PiWorkCard
                    work={entry.work}
                    piName={primaryPi.piName}
                    labSlug={primaryPi.slug}
                    variant="recent"
                    as="div"
                    isStarred={starredIds.has(makePiWorkBookmarkId(entry.work))}
                    onToggleStar={toggleWorkStar}
                    onPreview={(w, pn) => setPreviewItem(workToFeedItemSummary(w, pn))}
                  />
                </div>
              );
            })}
          </div>
        )
      ) : (
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
          {pagedPis.map((lab) => {
            const active = selectedSlug === lab.slug;
            const overlap = getLabOverlap(lab);
            const href = data.domain === "all" ? `/labs?lab=${encodeURIComponent(lab.slug)}` : `/labs?domain=${data.domain}&lab=${encodeURIComponent(lab.slug)}`;
            return (
              <div key={lab.slug} className={`card flex h-full min-w-0 flex-col gap-2.5 p-4 transition-colors hover:border-accent ${active ? "border-accent bg-accent/5" : ""}`}>
                <Link to={href} className="flex items-start gap-2.5">
                  <div className={`flex size-10 shrink-0 items-center justify-center rounded-full border text-ui-caption-lg font-bold ${AVATAR_PALETTE[lab.domain]}`}>
                    {piInitials(lab.piName)}
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center justify-between gap-1.5">
                      <span className="truncate text-ui-body-plus font-semibold text-ink hover:text-accent">{lab.piName}</span>
                      <span className={`shrink-0 rounded-full px-1.5 py-0.5 text-[11px] font-medium ${overlapBadgeCls(overlap.level)}`}>{overlap.label}</span>
                    </div>
                    <div className="truncate text-ui-caption text-ink-4">
                      {lab.institution}{lab.country ? ` · ${lab.country}` : ""}
                      {(lab.recent30dCount ?? 0) > 0 && (
                        <span className="num ml-1.5 text-emerald-700 dark:text-emerald-400">30d +{lab.recent30dCount}</span>
                      )}
                    </div>
                  </div>
                </Link>

                {lab.latestWork ? (
                  <Link to={href} className="rounded-lg border border-line-soft bg-bg-sunk/45 px-2.5 py-1.5 text-ui-caption hover:border-accent/40">
                    <span className="mr-1 font-semibold text-accent">最新</span>
                    <span className="line-clamp-2 text-ink-2">{lab.latestWork.titleZh || lab.latestWork.title}</span>
                    {lab.latestWork.titleZh && lab.latestWork.titleZh !== lab.latestWork.title && (
                      <div className="line-clamp-1 text-[11px] text-ink-4">{lab.latestWork.title}</div>
                    )}
                    <div className="num mt-0.5 text-[11px] text-ink-4">
                      {lab.latestWork.publishedDate || lab.latestWork.year || "—"} · {lab.latestWork.journal ?? "—"}
                    </div>
                  </Link>
                ) : lab.relevanceToMe ? (
                  <p className="line-clamp-2 text-ui-caption-lg leading-relaxed text-ink-2">{lab.relevanceToMe}</p>
                ) : null}

                <div className="flex flex-wrap gap-1">
                  {lab.matchedTools?.slice(0, 2).map((tool) => (
                    tool.softwareSlug ? (
                      <Link
                        key={tool.name}
                        to="/software"
                        className="mono rounded-full border border-indigo-400/35 bg-indigo-500/10 px-2 py-0 text-[10px] font-medium leading-[18px] text-indigo-700 hover:bg-indigo-500/20 dark:text-indigo-300"
                      >
                        {tool.name}{tool.latestVersion ? ` ${tool.latestVersion}` : ""}
                      </Link>
                    ) : null
                  ))}
                  {overlap.matchedTopics.slice(0, 2).map((tp) => (
                    <Link
                      key={tp.slug}
                      to={`/topics/${encodeURIComponent(tp.slug)}`}
                      className="rounded-full border border-accent/30 bg-accent/10 px-2 py-0 text-[10px] font-medium leading-[18px] text-accent hover:bg-accent/20"
                    >
                      #{tp.name}
                    </Link>
                  ))}
                  {overlap.matchedTopics.length === 0 && lab.focusAreas.slice(0, 2).map((fa) => (
                    <span key={fa} className="chip">{fa}</span>
                  ))}
                </div>

                <Link to={href} className="mt-auto flex items-center justify-between gap-2 border-t border-line-soft pt-2">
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
                </Link>
              </div>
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

      {hiddenLabs.length > 0 && (
        <section className="mt-8 rounded-card border border-dashed border-line p-3.5 text-ui-caption">
          <button
            type="button"
            onClick={() => setShowHidden((v) => !v)}
            className="font-medium text-ink-3 hover:text-ink"
          >
            已隐藏的默认 PI ({hiddenLabs.length}) {showHidden ? "▴" : "▾"}
          </button>
          {showHidden && (
            <ul className="mt-2.5 flex flex-wrap gap-2">
              {hiddenLabs.map((h) => (
                <li key={h.slug} className="inline-flex items-center gap-1.5 rounded-full border border-line bg-surface px-2.5 py-1 text-ink-2">
                  <span>{h.piName}</span>
                  <span className="text-ink-4">({h.institution})</span>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void restoreLab(h.slug)}
                    className="ml-1 font-medium text-accent hover:underline disabled:opacity-50"
                  >
                    恢复
                  </button>
                </li>
              ))}
            </ul>
          )}
        </section>
      )}

      <QuickPeekDrawer
        item={previewItem}
        onClose={() => setPreviewItem(null)}
      />
    </div>
  );
}
