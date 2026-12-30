// Scholarly quick filter chips + card/compact view switch for Timeline and DayList.
import { useEffect, useState } from "react";
import type { FeedItemSummary } from "@aihot/contracts/site";
import type { CardScholarlyBadge } from "../../../../../modules/evobio/shared/types";

export type ScholarlyQuickFilter = "all" | "preprint" | "published" | "code" | "high_rel" | "unread";
export type FeedViewMode = "card2" | "card3" | "compact";

const VIEW_MODE_KEY = "evobio-feed-view-mode";

export function feedGridClass(viewMode: FeedViewMode): string {
  return viewMode === "card3"
    ? "grid grid-cols-1 gap-2.5 lg:grid-cols-2 lg:gap-3 lg:pt-1 xl:grid-cols-3"
    : "grid grid-cols-1 gap-2.5 lg:grid-cols-2 lg:gap-3 lg:pt-1";
}

export function useFeedViewMode(): [FeedViewMode, (m: FeedViewMode) => void] {
  const [mode, setMode] = useState<FeedViewMode>("card2");

  useEffect(() => {
    try {
      const raw = window.localStorage.getItem(VIEW_MODE_KEY);
      if (raw === "card") setMode("card2");
      else if (raw === "card2" || raw === "card3" || raw === "compact") setMode(raw);
    } catch {
      // Ignore storage failures.
    }
  }, []);

  const update = (next: FeedViewMode) => {
    setMode(next);
    try {
      window.localStorage.setItem(VIEW_MODE_KEY, next);
    } catch {
      // Ignore storage failures.
    }
  };

  return [mode, update];
}

export function matchesScholarlyFilter(
  item: FeedItemSummary,
  badge: CardScholarlyBadge | null | undefined,
  filter: ScholarlyQuickFilter,
  isRead: boolean,
): boolean {
  if (filter === "all") return true;
  if (filter === "unread") return !isRead;
  if (!badge) return false;
  if (filter === "preprint") return badge.versionStatus === "preprint_only" || badge.isPreprint;
  if (filter === "published") return badge.versionStatus === "published" || badge.versionStatus === "preprint_and_published";
  if (filter === "code") return Boolean(badge.hasCode);
  if (filter === "high_rel") return badge.relevanceScore !== null && badge.relevanceScore >= 70;
  return true;
}

export function ScholarlyFeedToolbar({
  filter,
  onFilterChange,
  viewMode,
  onViewModeChange,
  counts,
  showUnreadChip = true,
  extraControls,
}: {
  filter: ScholarlyQuickFilter;
  onFilterChange: (next: ScholarlyQuickFilter) => void;
  viewMode: FeedViewMode;
  onViewModeChange: (next: FeedViewMode) => void;
  counts: Record<ScholarlyQuickFilter, number>;
  showUnreadChip?: boolean;
  extraControls?: React.ReactNode;
}) {
  const chips: Array<{ key: ScholarlyQuickFilter; label: string }> = [
    { key: "all", label: "全部" },
    { key: "preprint", label: "仅预印本" },
    { key: "published", label: "仅正式发表" },
    { key: "code", label: "含代码" },
    { key: "high_rel", label: "高相关 ≥70" },
    ...(showUnreadChip ? ([{ key: "unread", label: "未读" }] as const) : []),
  ];

  return (
    <div className="mb-3 flex flex-wrap items-center justify-between gap-2 rounded-tile border border-line-soft bg-surface/80 px-2.5 py-1.5 text-ui-caption">
      <div className="flex flex-wrap items-center gap-1" role="group" aria-label="文献快捷筛选">
        {chips.map((c) => {
          const active = filter === c.key;
          const count = counts[c.key] ?? 0;
          return (
            <button
              key={c.key}
              type="button"
              onClick={() => onFilterChange(active && c.key !== "all" ? "all" : c.key)}
              className={`rounded-full px-2.5 py-1 font-medium transition-colors ${
                active
                  ? "bg-ink text-bg"
                  : "text-ink-3 hover:bg-bg-sunk hover:text-ink"
              }`}
            >
              {c.label}
              {(c.key === "all" || count > 0) && (
                <span className="num ml-1 opacity-70">{count}</span>
              )}
            </button>
          );
        })}
      </div>

      <div className="ml-auto flex flex-wrap items-center gap-2">
        {extraControls}
        <span className="hidden text-ink-4 2xl:inline">j/k 切换 · Enter 预览</span>
        {/* Desktop: 2列 / 3列 / 紧凑 */}
        <div className="hidden rounded-full border border-line bg-bg p-0.5 lg:inline-flex" role="group" aria-label="桌面阅读列数切换">
          <button
            type="button"
            onClick={() => onViewModeChange("card2")}
            className={`rounded-full px-2.5 py-0.5 font-medium transition-colors ${
              viewMode === "card2" ? "bg-surface text-ink shadow-sm" : "text-ink-4 hover:text-ink"
            }`}
          >
            2列
          </button>
          <button
            type="button"
            onClick={() => onViewModeChange("card3")}
            className={`rounded-full px-2.5 py-0.5 font-medium transition-colors ${
              viewMode === "card3" ? "bg-surface text-ink shadow-sm" : "text-ink-4 hover:text-ink"
            }`}
          >
            3列
          </button>
          <button
            type="button"
            onClick={() => onViewModeChange("compact")}
            className={`rounded-full px-2.5 py-0.5 font-medium transition-colors ${
              viewMode === "compact" ? "bg-surface text-ink shadow-sm" : "text-ink-4 hover:text-ink"
            }`}
          >
            紧凑
          </button>
        </div>
        {/* Mobile: 卡片 / 紧凑 */}
        <div className="inline-flex rounded-full border border-line bg-bg p-0.5 lg:hidden" role="group" aria-label="手机阅读视图切换">
          <button
            type="button"
            onClick={() => onViewModeChange("card2")}
            className={`rounded-full px-2.5 py-0.5 font-medium transition-colors ${
              viewMode !== "compact" ? "bg-surface text-ink shadow-sm" : "text-ink-4 hover:text-ink"
            }`}
          >
            卡片
          </button>
          <button
            type="button"
            onClick={() => onViewModeChange("compact")}
            className={`rounded-full px-2.5 py-0.5 font-medium transition-colors ${
              viewMode === "compact" ? "bg-surface text-ink shadow-sm" : "text-ink-4 hover:text-ink"
            }`}
          >
            紧凑
          </button>
        </div>
      </div>
    </div>
  );
}
