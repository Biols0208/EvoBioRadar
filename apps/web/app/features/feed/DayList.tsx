// A page of reports grouped by Beijing day with the same rail and rows as the home timeline
// (全部动态, topics, search results).
import { IntentLink } from "../../components/ui/IntentLink";
import { useCallback, useEffect, useMemo, useState } from "react";
import type { FeedItemSummary, TopicPageRow } from "@aihot/contracts/site";
import { IconChevronRight } from "../../components/icons";
import { beijingDate } from "@aihot/contracts/time";
import { byBeijingDay } from "../../lib/format";
import { markRead, setHideAnnotated, setUnreadOnly, useHideAnnotated, useReadSet, useUnreadOnly } from "../../lib/local-state";
import { clearArchivedFeedbackId, useArchivedFeedbackIds, useScholarlyBadges } from "../../lib/scholarly-badges";
import { ToggleChip } from "../../components/ui/Controls";
import { Link } from "../../lib/link";
import { DayHeader } from "./Timeline";
import { CompactFeedRow, FeedItem } from "./FeedItem";
import { QuickPeekDrawer } from "./QuickPeekDrawer";
import { feedGridClass, matchesScholarlyFilter, ScholarlyFeedToolbar, useFeedViewMode, type ScholarlyQuickFilter } from "./ScholarlyFeedToolbar";
import { useT } from "../../lib/i18n";

export function DayList({ items, rows, todayCount = null, headerAside, tagTopics, currentTopicSlug, fields, collapsible = false }: {
  items: FeedItemSummary[];
  /** Each item's row, as home folds it (topic pages): placed by the row's time, with its counts and developments. */
  rows?: TopicPageRow[];
  todayCount?: number | null;
  headerAside?: React.ReactNode;
  tagTopics?: Record<string, string>;
  currentTopicSlug?: string;
  fields?: string[];
  collapsible?: boolean;
}) {
  const readSet = useReadSet();
  const unreadOnly = useUnreadOnly();
  const hideAnnotated = useHideAnnotated();
  const archivedIds = useArchivedFeedbackIds();
  const today = beijingDate(Date.now());
  const t = useT();
  const [quickFilter, setQuickFilter] = useState<ScholarlyQuickFilter>("all");
  const [viewMode, setViewMode] = useFeedViewMode();
  const [previewItem, setPreviewItem] = useState<FeedItemSummary | null>(null);
  const [focusedId, setFocusedId] = useState<string | null>(null);
  const [lastArchived, setLastArchived] = useState<{ item: FeedItemSummary; label: "neutral" | "noise" } | null>(null);

  const badgeIds = useMemo(() => items.map((it) => it.id), [items]);
  const badges = useScholarlyBadges(badgeIds);

  const nonArchivedEntries = useMemo(() => {
    const mapped = items.map((it, i) => ({ it, row: rows?.[i], at: rows?.[i]?.anchorAt ?? it.timelineAt }));
    return mapped.filter((e) => {
      if (archivedIds.has(e.it.id)) return false;
      const fb = badges[e.it.id]?.feedbackLabel;
      return fb !== "neutral" && fb !== "noise";
    });
  }, [items, rows, archivedIds, badges]);

  const hiddenReadCount = useMemo(
    () => nonArchivedEntries.filter((e) => readSet.has(e.it.id)).length,
    [nonArchivedEntries, readSet],
  );
  const hiddenAnnotatedCount = useMemo(
    () => nonArchivedEntries.filter((e) => Boolean(badges[e.it.id]?.feedbackLabel)).length,
    [nonArchivedEntries, badges],
  );

  const visiblePool = useMemo(
    () =>
      nonArchivedEntries.filter(
        (e) =>
          (!unreadOnly || !readSet.has(e.it.id)) &&
          (!hideAnnotated || !badges[e.it.id]?.feedbackLabel),
      ),
    [nonArchivedEntries, unreadOnly, hideAnnotated, readSet, badges],
  );

  const quickCounts = useMemo<Record<ScholarlyQuickFilter, number>>(() => {
    const out: Record<ScholarlyQuickFilter, number> = { all: visiblePool.length, preprint: 0, published: 0, code: 0, high_rel: 0, unread: 0 };
    for (const e of visiblePool) {
      const b = badges[e.it.id];
      if (!readSet.has(e.it.id)) out.unread++;
      if (b?.versionStatus === "preprint_only" || b?.isPreprint) out.preprint++;
      if (b?.versionStatus === "published" || b?.versionStatus === "preprint_and_published") out.published++;
      if (b?.hasCode) out.code++;
      if (b?.relevanceScore !== null && b?.relevanceScore !== undefined && b.relevanceScore >= 70) out.high_rel++;
    }
    return out;
  }, [visiblePool, badges, readSet]);

  const entries = useMemo(() => {
    if (quickFilter === "all") return visiblePool;
    return visiblePool.filter((e) => matchesScholarlyFilter(e.it, badges[e.it.id], quickFilter, readSet.has(e.it.id)));
  }, [visiblePool, quickFilter, badges, readSet]);

  const flatItems = useMemo(() => entries.map((e) => e.it), [entries]);
  const days = useMemo(() => byBeijingDay(entries, (e) => e.at), [entries]);

  useEffect(() => {
    if (flatItems.length === 0) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.tagName === "SELECT" || target.isContentEditable)) return;
      if (e.key === "Escape" && previewItem) {
        setPreviewItem(null);
        return;
      }
      if (e.key === "j" || e.key === "k") {
        e.preventDefault();
        const currentId = previewItem?.id ?? focusedId;
        const idx = currentId ? flatItems.findIndex((it) => it.id === currentId) : -1;
        const nextIdx = e.key === "j" ? Math.min(flatItems.length - 1, idx + 1) : Math.max(0, idx <= 0 ? 0 : idx - 1);
        const nextItem = flatItems[nextIdx];
        if (!nextItem) return;
        setFocusedId(nextItem.id);
        if (previewItem) setPreviewItem(nextItem);
        const el = document.querySelector<HTMLElement>(`[data-item-id="${nextItem.id}"]`);
        el?.scrollIntoView({ block: "nearest", behavior: "smooth" });
      } else if (e.key === "Enter" && !previewItem && focusedId) {
        const match = flatItems.find((it) => it.id === focusedId);
        if (match) {
          e.preventDefault();
          setPreviewItem(match);
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [flatItems, focusedId, previewItem]);

  const previewIdx = previewItem ? flatItems.findIndex((it) => it.id === previewItem.id) : -1;
  const openPreview = useCallback((it: FeedItemSummary) => {
    setFocusedId(it.id);
    setPreviewItem(it);
  }, []);

  const handleArchived = useCallback((item: FeedItemSummary, label: "neutral" | "noise") => {
    setLastArchived({ item, label });
    setPreviewItem((cur) => (cur?.id === item.id ? null : cur));
  }, []);

  useEffect(() => {
    if (!lastArchived) return;
    const timer = setTimeout(() => setLastArchived(null), 6500);
    return () => clearTimeout(timer);
  }, [lastArchived]);

  const undoArchive = useCallback(() => {
    if (!lastArchived) return;
    const { item } = lastArchived;
    clearArchivedFeedbackId(item.id);
    setLastArchived(null);
    void fetch(`/api/site/evobio/feedback/${encodeURIComponent(item.id)}`, { method: "DELETE" }).catch(() => {});
  }, [lastArchived]);
  const [collapsedDays, setCollapsedDays] = useState<Record<string, boolean>>({});
  const allCollapsed = collapsible && days.length > 0 && days.every(({ day }) => collapsedDays[day]);
  const toggleDay = (day: string) => setCollapsedDays((prev) => ({ ...prev, [day]: !prev[day] }));
  const toggleAll = () => {
    if (allCollapsed) {
      setCollapsedDays({});
    } else {
      const next: Record<string, boolean> = {};
      for (const { day } of days) next[day] = true;
      setCollapsedDays(next);
    }
  };
  return (
    <div>
      {lastArchived && (
        <div
          role="status"
          className="fixed inset-x-3 bottom-[calc(62px+env(safe-area-inset-bottom))] z-40 mx-auto flex max-w-lg items-center gap-2.5 rounded-full border border-line-strong bg-ink px-4 py-2.5 text-ui-caption text-bg shadow-xl lg:bottom-6"
        >
          <span className="min-w-0 flex-1 truncate">
            已归档（{lastArchived.label === "noise" ? "噪声" : "一般"}）：{lastArchived.item.title}
          </span>
          <button
            type="button"
            onClick={undoArchive}
            className="shrink-0 rounded-full bg-accent px-3 py-1 font-semibold text-white hover:opacity-90"
          >
            撤销
          </button>
          <Link to="/archive" className="hidden shrink-0 opacity-80 hover:opacity-100 sm:inline">
            归档中心 →
          </Link>
          <button
            type="button"
            onClick={() => setLastArchived(null)}
            className="shrink-0 px-1 opacity-75 hover:opacity-100"
            aria-label="关闭提示"
          >
            ×
          </button>
        </div>
      )}
      {items.length > 0 && (
        <ScholarlyFeedToolbar
          filter={quickFilter}
          onFilterChange={setQuickFilter}
          viewMode={viewMode}
          onViewModeChange={setViewMode}
          counts={quickCounts}
          showUnreadChip={false}
          extraControls={
            <div className="inline-flex flex-wrap items-center gap-1.5 text-ui-caption text-ink-3">
              <ToggleChip on={unreadOnly} onToggle={() => setUnreadOnly(!unreadOnly)}>
                自动隐藏已读
              </ToggleChip>
              <ToggleChip on={hideAnnotated} onToggle={() => setHideAnnotated(!hideAnnotated)}>
                隐藏已标注
              </ToggleChip>
              {((unreadOnly && hiddenReadCount > 0) || (hideAnnotated && hiddenAnnotatedCount > 0)) && (
                <span className="num text-ink-4">
                  已藏
                  {unreadOnly && hiddenReadCount > 0 ? ` ${hiddenReadCount}已读` : ""}
                  {hideAnnotated && hiddenAnnotatedCount > 0 ? ` ${hiddenAnnotatedCount}已标` : ""}
                </span>
              )}
              <Link to="/archive" className="px-1 text-ink-3 hover:text-accent">
                归档箱 →
              </Link>
            </div>
          }
        />
      )}
      {days.length === 0 && items.length > 0 && (
        <div className="space-y-2 rounded-card border border-dashed border-line-strong px-4 py-8 text-center text-ui-label text-ink-3">
          {(unreadOnly || hideAnnotated) && nonArchivedEntries.length > 0 && visiblePool.length === 0 ? (
            <>
              <p>本页 {nonArchivedEntries.length} 篇文献均已被当前筛选（已读/已标注）隐藏，请翻到下一页或关闭过滤开关。</p>
              <div className="flex flex-wrap items-center justify-center gap-3">
                {unreadOnly && (
                  <button type="button" onClick={() => setUnreadOnly(false)} className="text-ui-caption font-medium text-accent hover:underline">
                    显示已读
                  </button>
                )}
                {hideAnnotated && (
                  <button type="button" onClick={() => setHideAnnotated(false)} className="text-ui-caption font-medium text-accent hover:underline">
                    显示已标注
                  </button>
                )}
              </div>
            </>
          ) : nonArchivedEntries.length === 0 ? (
            <>
              <p>本页文献均已归档（一般/噪声）。</p>
              <Link to="/archive" className="inline-block text-ui-caption font-medium text-accent hover:underline">
                前往归档箱查看或放回 →
              </Link>
            </>
          ) : (
            <p>当前页没有符合该快捷筛选的文献，可切换回「全部」或翻到下一页。</p>
          )}
        </div>
      )}
      {collapsible && days.length > 1 && (
        <div className="mb-2 flex justify-end">
          <button
            type="button"
            onClick={toggleAll}
            className="text-ui-caption font-medium text-ink-3 transition-colors hover:text-accent"
          >
            {allCollapsed ? t("展开全部日期", "Expand all days") : t("折叠全部日期", "Collapse all days")}
          </button>
        </div>
      )}
      {days.map(({ day, entries: list }, i) => {
        const isCollapsed = collapsible && Boolean(collapsedDays[day]);
        const foldBtn = collapsible ? (
          <button
            type="button"
            onClick={() => toggleDay(day)}
            aria-expanded={!isCollapsed}
            className="inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-ui-caption text-ink-3 transition-colors hover:bg-bg-sunk hover:text-ink"
          >
            {isCollapsed ? t(`展开 (${list.length})`, `Show (${list.length})`) : t("折叠", "Hide")}
          </button>
        ) : undefined;
        return (
          // Relevance can split a day into several runs. Keep the key stable when a new report tops the day.
          <section key={`${day}:${i}`} aria-label={day}>
            <DayHeader
              day={day}
              today={today}
              count={day === today ? todayCount : null}
              aside={foldBtn ?? (i === 0 ? headerAside : undefined)}
            />
            {!isCollapsed && (
              viewMode === "compact" ? (
                <div className="divide-y divide-line-soft overflow-hidden rounded-card border border-line bg-surface lg:mt-1">
                  {list.map(({ it }) => (
                    <CompactFeedRow
                      key={it.id}
                      item={it}
                      read={readSet.has(it.id)}
                      onOpen={markRead}
                      onPreview={openPreview}
                      onArchived={handleArchived}
                      active={focusedId === it.id}
                    />
                  ))}
                </div>
              ) : (
                <ol className={feedGridClass(viewMode)}>
                  {list.map(({ it, row, at }) => (
                    <li key={it.id} data-card-key={it.id} className="min-w-0 border-b border-line-soft py-3 last:border-b-0 lg:border-b-0 lg:py-0">
                      <FeedItem item={it} group={row?.group} developments={row?.developments} read={readSet.has(it.id)} onOpen={markRead} onPreview={openPreview} onArchived={handleArchived} active={focusedId === it.id} showTags tagTopics={tagTopics} currentTopicSlug={currentTopicSlug} fields={fields} at={at} dense={viewMode === "card3"} />
                    </li>
                  ))}
                </ol>
              )
            )}
          </section>
        );
      })}
      <QuickPeekDrawer
        item={previewItem}
        onClose={() => setPreviewItem(null)}
        onArchived={handleArchived}
        hasPrev={previewIdx > 0}
        hasNext={previewIdx >= 0 && previewIdx < flatItems.length - 1}
        onPrev={() => {
          if (previewIdx > 0) {
            const it = flatItems[previewIdx - 1]!;
            setFocusedId(it.id);
            setPreviewItem(it);
          }
        }}
        onNext={() => {
          if (previewIdx >= 0 && previewIdx < flatItems.length - 1) {
            const it = flatItems[previewIdx + 1]!;
            setFocusedId(it.id);
            setPreviewItem(it);
          }
        }}
      />
    </div>
  );
}

/**
 * Numbered pages (the list stays crawlable), with previous / next at the ends. Phones show previous,
 * "2 / 50" and next as large buttons; the numbers stay in the page for crawlers.
 */
export function Pagination({ page, pageCount, href }: { page: number; pageCount: number; href: (p: number) => string }) {
  const t = useT();
  if (pageCount <= 1) return null;
  const pages = [...new Set([1, pageCount, page - 2, page - 1, page, page + 1, page + 2].filter((p) => p >= 1 && p <= pageCount))].sort((a, b) => a - b);
  const btn = "inline-flex h-9 min-w-9 items-center justify-center rounded-full px-2.5 transition-colors touch:h-11 touch:min-w-11";
  return (
    <nav aria-label={t("分页", "Pages")} className="mt-6 flex flex-wrap items-center justify-center gap-3 lg:gap-1">
      {page > 1 && (
        <IntentLink to={href(page - 1)} className={`${btn} h-11 border border-line-strong bg-surface px-5 text-ui-body-sm text-ink-2 active:bg-bg-sunk lg:h-9 touch:h-11 lg:px-3 lg:text-ui-label lg:text-ink-3 lg:hover:border-ink-4 lg:hover:text-ink`}>
          {t("上一页", "Previous")}
        </IntentLink>
      )}
      <span className="num px-1 text-ui-label text-ink-4 lg:hidden">
        {page} / {pageCount}
      </span>
      {pages.map((p, i) => (
        <span key={p} className="hidden items-center gap-1 lg:flex">
          {i > 0 && p - pages[i - 1]! > 1 && <span className="px-0.5 text-ink-4">…</span>}
          <IntentLink
            to={href(p)}
            aria-current={p === page ? "page" : undefined}
            className={`num ${btn} text-ui-label ${p === page ? "bg-ink font-semibold text-bg" : "text-ink-3 hover:bg-bg-sunk hover:text-ink"}`}
          >
            {p}
          </IntentLink>
        </span>
      ))}
      {page < pageCount && (
        <IntentLink to={href(page + 1)} className={`${btn} h-11 gap-0.5 border border-line-strong bg-surface px-5 text-ui-body-sm text-ink-2 active:bg-bg-sunk lg:h-9 touch:h-11 lg:px-3 lg:text-ui-label lg:text-ink-3 lg:hover:border-ink-4 lg:hover:text-ink`}>
          {t("下一页", "Next")} <IconChevronRight size={14} />
        </IntentLink>
      )}
    </nav>
  );
}
