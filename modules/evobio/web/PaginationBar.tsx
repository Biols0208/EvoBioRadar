// Unified lightweight pagination bars for EvoBioRadar V9.14.
// Supports SSR URL pagination (?page=N), backend append ("load more"), and client-side paging.
import { Link } from "@aihot/web/lib/link";

function pageWindow(current: number, totalPages: number): number[] {
  if (totalPages <= 5) {
    return Array.from({ length: totalPages }, (_, i) => i + 1);
  }
  const start = Math.max(1, Math.min(current - 2, totalPages - 4));
  return Array.from({ length: 5 }, (_, i) => start + i);
}

export function UrlPaginationBar({
  page,
  pageSize,
  total,
  buildPageHref,
}: {
  page: number;
  pageSize: number;
  total: number;
  buildPageHref: (p: number) => string;
}) {
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  if (total <= pageSize && page <= 1) return null;
  const current = Math.max(1, Math.min(page, totalPages));
  const pages = pageWindow(current, totalPages);

  return (
    <nav aria-label="分页导航" className="mt-5 flex flex-wrap items-center justify-between gap-3 border-t border-line-soft pt-3.5 text-ui-caption text-ink-3">
      <span className="num">
        共 <strong className="text-ink">{total}</strong> 条 · 第 <strong className="text-ink">{current}</strong> / {totalPages} 页
      </span>
      <div className="flex flex-wrap items-center gap-1.5">
        {current > 1 && (
          <>
            <Link to={buildPageHref(1)} className="rounded-md border border-line bg-surface px-2.5 py-1 hover:border-accent hover:text-accent">
              首页
            </Link>
            <Link to={buildPageHref(current - 1)} className="rounded-md border border-line bg-surface px-2.5 py-1 hover:border-accent hover:text-accent">
              上一页
            </Link>
          </>
        )}
        {pages.map((p) => (
          <Link
            key={p}
            to={buildPageHref(p)}
            aria-current={p === current ? "page" : undefined}
            className={`num rounded-md px-2.5 py-1 font-medium transition-colors ${
              p === current
                ? "bg-ink text-bg"
                : "border border-line bg-surface text-ink-2 hover:border-accent hover:text-accent"
            }`}
          >
            {p}
          </Link>
        ))}
        {current < totalPages && (
          <>
            <Link to={buildPageHref(current + 1)} className="rounded-md border border-line bg-surface px-2.5 py-1 hover:border-accent hover:text-accent">
              下一页
            </Link>
            <Link to={buildPageHref(totalPages)} className="rounded-md border border-line bg-surface px-2.5 py-1 hover:border-accent hover:text-accent">
              末页
            </Link>
          </>
        )}
      </div>
    </nav>
  );
}

export function LoadMoreBar({
  loaded,
  total,
  hasMore,
  loading,
  stepLabel,
  onLoadMore,
  onLoadAll,
}: {
  loaded: number;
  total: number;
  hasMore: boolean;
  loading: boolean;
  stepLabel?: string;
  onLoadMore: () => void;
  onLoadAll?: () => void;
}) {
  if (loaded === 0 && total === 0) return null;
  const remaining = Math.max(0, total - loaded);

  return (
    <div className="mt-5 flex flex-wrap items-center justify-between gap-3 border-t border-line-soft pt-3.5 text-ui-caption text-ink-3">
      <span className="num">
        已加载 <strong className="text-ink">{loaded}</strong>
        {total > 0 ? <> / 共 <strong className="text-ink">{total}</strong> 条</> : " 条"}
      </span>
      {hasMore ? (
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={loading}
            onClick={onLoadMore}
            className="rounded-md bg-ink px-3 py-1.5 font-medium text-bg transition-opacity hover:opacity-90 disabled:opacity-50"
          >
            {loading ? "加载中..." : (stepLabel ?? "加载更多")}
          </button>
          {onLoadAll && remaining > 0 && remaining <= 300 && (
            <button
              type="button"
              disabled={loading}
              onClick={onLoadAll}
              className="rounded-md border border-line bg-surface px-3 py-1.5 text-ink-2 transition-colors hover:border-accent hover:text-accent disabled:opacity-50"
            >
              一次加载全部（+{remaining}）
            </button>
          )}
        </div>
      ) : (
        <span className="text-ink-4">已显示全部 {loaded} 条</span>
      )}
    </div>
  );
}

export function ClientPaginationBar({
  page,
  pageSize,
  total,
  showAll,
  onPageChange,
  onToggleShowAll,
}: {
  page: number;
  pageSize: number;
  total: number;
  showAll: boolean;
  onPageChange: (p: number) => void;
  onToggleShowAll: () => void;
}) {
  if (total <= pageSize) return null;
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const current = Math.max(1, Math.min(page, totalPages));
  const pages = pageWindow(current, totalPages);

  return (
    <div className="mt-5 flex flex-wrap items-center justify-between gap-3 border-t border-line-soft pt-3.5 text-ui-caption text-ink-3">
      <span className="num">
        共 <strong className="text-ink">{total}</strong> 条
        {!showAll && <> · 第 <strong className="text-ink">{current}</strong> / {totalPages} 页</>}
      </span>
      <div className="flex flex-wrap items-center gap-1.5">
        {!showAll && current > 1 && (
          <button
            type="button"
            onClick={() => onPageChange(current - 1)}
            className="rounded-md border border-line bg-surface px-2.5 py-1 hover:border-accent hover:text-accent"
          >
            上一页
          </button>
        )}
        {!showAll && pages.map((p) => (
          <button
            key={p}
            type="button"
            onClick={() => onPageChange(p)}
            aria-current={p === current ? "page" : undefined}
            className={`num rounded-md px-2.5 py-1 font-medium transition-colors ${
              p === current
                ? "bg-ink text-bg"
                : "border border-line bg-surface text-ink-2 hover:border-accent hover:text-accent"
            }`}
          >
            {p}
          </button>
        ))}
        {!showAll && current < totalPages && (
          <button
            type="button"
            onClick={() => onPageChange(current + 1)}
            className="rounded-md border border-line bg-surface px-2.5 py-1 hover:border-accent hover:text-accent"
          >
            下一页
          </button>
        )}
        <button
          type="button"
          onClick={onToggleShowAll}
          className="rounded-md border border-line bg-surface px-2.5 py-1 text-ink-2 hover:border-accent hover:text-accent"
        >
          {showAll ? "恢复分页" : "展开全部"}
        </button>
      </div>
    </div>
  );
}
