import { useEffect, useState } from "react";
import { useLoaderData } from "react-router";
import type { FeedItemSummary } from "@aihot/contracts/site";
import { apiGet, cachedPage } from "@aihot/web/lib/api.server";
import { invalidatePageReuse, pageReuse } from "@aihot/web/lib/page-reuse";
import { patchCachedFeedbackNote } from "@aihot/web/lib/scholarly-badges";
import { Link, useNavigate } from "@aihot/web/lib/link";
import { L } from "@aihot/web/lib/i18n";
import { PhoneBar } from "@aihot/web/components/shell/PhoneBar";
import { QuickPeekDrawer } from "@aihot/web/features/feed/QuickPeekDrawer";
import { ProjectAttachButton } from "@aihot/web/components/ui/ProjectAttachButton";
import { QuickNotePopover } from "@aihot/web/components/ui/QuickNotePopover";
import type { Screen } from "@aihot/web/components/shell/screens";
import type { PaperVersionItem, PaperVersionsResponse } from "../shared/types";
import { UrlPaginationBar } from "./PaginationBar";

export const handle: Screen = { tab: "me", name: L("文献版本", "Versions") };
export { pageHeaders as headers } from "@aihot/web/lib/api.server";

const PAGE_SIZE = 36;

export const { clientLoader, shouldRevalidate } = pageReuse<typeof loader>();

const STATUS_TABS = [
  { key: "all", label: "全部文献" },
  { key: "preprint_and_published", label: "已转正式发表" },
  { key: "preprint_only", label: "仅预印本" },
  { key: "published", label: "正式发表" },
  { key: "with_insights", label: "已拆解思路" },
];

const STATUS_LABEL: Record<string, string> = {
  preprint_and_published: "预印本 + 正式版",
  preprint_only: "预印本（未评审）",
  published: "正式发表",
};

function toPreviewSummary(item: PaperVersionItem): FeedItemSummary {
  const pub = item.onlineDate ?? item.preprintDate ?? item.firstSeenAt;
  return {
    id: item.articleId,
    title: item.title,
    summary: null,
    reason: null,
    source: { name: item.journal ?? item.sourceName },
    publishedAt: item.onlineDate ?? item.preprintDate,
    timelineAt: pub,
    category: null,
    tags: item.doi ? [item.doi] : [],
    score: item.scientificScore ?? null,
    selected: (item.relevanceScore ?? 0) >= 65,
    channel: "news",
    x: null,
  };
}

function buildHref(status: string, opts?: { page?: number; q?: string; focusOnly?: boolean; sort?: string }) {
  const qs = new URLSearchParams();
  if (status !== "all") qs.set("status", status);
  if (opts?.q?.trim()) qs.set("q", opts.q.trim());
  if (opts?.focusOnly) qs.set("focusOnly", "1");
  if (opts?.sort && opts.sort !== "recent") qs.set("sort", opts.sort);
  if ((opts?.page ?? 1) > 1) qs.set("page", String(opts!.page));
  const q = qs.toString();
  return q ? `/versions?${q}` : "/versions";
}

export async function loader({ request }: { request: Request }) {
  const url = new URL(request.url);
  const status = url.searchParams.get("status") || "all";
  const q = url.searchParams.get("q") || "";
  const focusOnly = url.searchParams.get("focusOnly") === "1";
  const sort = url.searchParams.get("sort") || "recent";
  const page = Math.max(1, Number(url.searchParams.get("page") || "1") || 1);
  const offset = (page - 1) * PAGE_SIZE;
  const qs = new URLSearchParams({ status, sort, limit: String(PAGE_SIZE), offset: String(offset) });
  if (q.trim()) qs.set("q", q.trim());
  if (focusOnly) qs.set("focusOnly", "1");
  const data = await apiGet<PaperVersionsResponse>(`/api/site/evobio/versions?${qs.toString()}`, { signal: request.signal });
  return cachedPage(60, { ...data, page, q, focusOnly, sort });
}

export function meta() {
  return [{ title: "文献版本与时间线 · EvoBioRadar" }];
}

export default function VersionsPage() {
  const data = useLoaderData<typeof loader>();
  const navigate = useNavigate();
  const [items, setItems] = useState<PaperVersionItem[]>(data.items);
  const [searchDraft, setSearchDraft] = useState(data.q ?? "");
  const [previewIdx, setPreviewIdx] = useState<number | null>(null);
  useEffect(() => {
    setItems(data.items);
    setSearchDraft(data.q ?? "");
    setPreviewIdx(null);
  }, [data.items, data.q]);

  const saveQuickNote = async (articleId: string, note: string | null): Promise<boolean> => {
    const res = await fetch(`/api/site/evobio/items/${encodeURIComponent(articleId)}/note`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ note }),
    });
    if (!res.ok) return false;
    patchCachedFeedbackNote(articleId, note);
    invalidatePageReuse(["/versions", "/my-research"]);
    setItems((prev) => prev.map((x) => (x.articleId === articleId ? { ...x, feedbackNote: note } : x)));
    return true;
  };

  const previewSummary = previewIdx !== null && items[previewIdx] ? toPreviewSummary(items[previewIdx]!) : null;

  return (
    <div className="pb-10">
      <PhoneBar back={{ to: "/more", label: L("我的", "Me") }} title="文献版本" />
      <header className="mb-4 pt-2">
        <h1 data-page-title="" className="text-ui-heading-lg font-semibold text-ink">
          文献版本识别与转正时间轴
        </h1>
        <p className="mt-1.5 text-ui-label text-ink-3">
          自动双向关联预印本与正式发表版本，可视化追踪从预印本到同行评审发表的时间跨度。
        </p>
      </header>

      {/* Preprint-to-Published Radar Strip */}
      <section className="mb-4 grid grid-cols-2 gap-2.5 sm:grid-cols-4">
        <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/[0.04] px-3.5 py-2.5">
          <div className="text-[11px] text-emerald-700 dark:text-emerald-300">近 30 天转正发表</div>
          <div className="num mt-0.5 text-ui-heading-sm font-semibold text-emerald-800 dark:text-emerald-200">{data.radar?.upgradedRecent30d ?? 0}</div>
        </div>
        <button
          type="button"
          onClick={() => navigate(buildHref("preprint_and_published", { focusOnly: true, sort: "upgrade" }))}
          className="rounded-xl border border-amber-400/40 bg-amber-500/[0.05] px-3.5 py-2.5 text-left transition-colors hover:border-accent"
        >
          <div className="text-[11px] text-amber-800 dark:text-amber-300">收藏 / 有用已转正 ★</div>
          <div className="num mt-0.5 text-ui-heading-sm font-semibold text-amber-900 dark:text-amber-200">{data.radar?.starredUpgraded ?? 0}</div>
        </button>
        <div className="rounded-xl border border-line bg-surface px-3.5 py-2.5">
          <div className="text-[11px] text-ink-4">平均评审转正周期</div>
          <div className="num mt-0.5 text-ui-heading-sm font-semibold text-ink">
            {data.radar?.avgLagDays !== null && data.radar?.avgLagDays !== undefined ? `${data.radar.avgLagDays} 天` : "—"}
          </div>
        </div>
        <div className="rounded-xl border border-line bg-surface px-3.5 py-2.5">
          <div className="text-[11px] text-ink-4">追踪中纯预印本</div>
          <div className="num mt-0.5 text-ui-heading-sm font-semibold text-ink">{data.radar?.trackedPreprints ?? data.counts.preprint_only ?? 0}</div>
        </div>
      </section>

      <nav className="mb-3 flex flex-wrap gap-2">
        {STATUS_TABS.map((tab) => {
          const active = data.status === tab.key;
          const count =
            tab.key === "all"
              ? (data.counts.preprint_only ?? 0) + (data.counts.published ?? 0) + (data.counts.preprint_and_published ?? 0)
              : data.counts[tab.key] ?? 0;
          return (
            <Link
              key={tab.key}
              to={buildHref(tab.key, { q: data.q, focusOnly: data.focusOnly, sort: data.sort })}
              className={`rounded-full px-3 py-1.5 text-ui-caption-lg font-medium transition-colors ${
                active ? "bg-ink text-bg" : "border border-line bg-surface text-ink-2 hover:text-ink"
              }`}
            >
              {tab.label}
              <span className="num ml-1.5 opacity-70">{count}</span>
            </Link>
          );
        })}
      </nav>

      <div className="mb-5 flex flex-wrap items-center gap-2 text-ui-caption">
        <form
          onSubmit={(e) => {
            e.preventDefault();
            navigate(buildHref(data.status, { q: searchDraft, focusOnly: data.focusOnly, sort: data.sort }));
          }}
          className="flex min-w-[200px] flex-1 items-center gap-1.5"
        >
          <input
            type="search"
            value={searchDraft}
            onChange={(e) => setSearchDraft(e.target.value)}
            placeholder="搜索标题、DOI 或期刊…"
            className="w-full rounded-full border border-line bg-surface px-3 py-1 text-ink placeholder:text-ink-4"
          />
          <button type="submit" className="shrink-0 rounded-full border border-line bg-surface px-3 py-1 text-ink-2 hover:border-accent hover:text-accent">
            检索
          </button>
        </form>
        <select
          value={data.sort}
          onChange={(e) => navigate(buildHref(data.status, { q: data.q, focusOnly: data.focusOnly, sort: e.target.value }))}
          aria-label="排序方式"
          className="rounded-full border border-line bg-surface px-3 py-1 text-ink-2"
        >
          <option value="recent">按最新收录</option>
          <option value="upgrade">按最新转正优先</option>
          <option value="score">按综合分优先</option>
        </select>
        <button
          type="button"
          onClick={() => navigate(buildHref(data.status, { q: data.q, focusOnly: !data.focusOnly, sort: data.sort }))}
          className={`rounded-full border px-3 py-1 font-medium transition-colors ${
            data.focusOnly ? "border-accent bg-accent/15 text-accent" : "border-line bg-surface text-ink-2 hover:border-accent"
          }`}
        >
          {data.focusOnly ? "✓ 仅收藏/高相关" : "仅收藏/高相关"}
        </button>
      </div>

      {items.length === 0 ? (
        <div className="card p-8 text-center text-ui-label text-ink-3">当前筛选条件下暂无文献版本记录。</div>
      ) : (
        <div className="grid grid-cols-1 gap-3.5 md:grid-cols-2 xl:grid-cols-3">
          {items.map((item, idx) => {
            const isUpgraded = item.versionStatus === "preprint_and_published";
            const isStarHighlight = isUpgraded && (item.isStarred || item.feedbackLabel === "must_read" || item.feedbackLabel === "useful");
            return (
              <article
                key={item.articleId}
                className={`card flex h-full min-w-0 flex-col p-4 transition-colors hover:border-line-strong ${
                  isStarHighlight ? "border-amber-400/60 bg-amber-500/[0.02]" : isUpgraded ? "border-l-2 border-l-emerald-500/70" : ""
                }`}
              >
                <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                  <span
                    className={`rounded-full px-2 py-0.5 font-medium ${
                      isUpgraded
                        ? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300"
                        : item.isPreprint
                          ? "bg-amber-500/15 text-amber-700 dark:text-amber-300"
                          : "bg-blue-500/15 text-blue-700 dark:text-blue-300"
                    }`}
                  >
                    {STATUS_LABEL[item.versionStatus] ?? item.versionStatus}
                  </span>
                  {item.isStarred && <span className="rounded-full bg-amber-500/15 px-1.5 py-0.5 font-medium text-amber-800 dark:text-amber-300">★ 已收藏</span>}
                  {item.hasInsights && <span className="rounded-full bg-accent/10 px-2 py-0.5 text-accent">已拆解</span>}
                  {(item.scientificScore !== null && item.scientificScore !== undefined) || (item.relevanceScore !== null && item.relevanceScore !== undefined) ? (
                    <span className="num ml-auto text-ink-3">
                      {item.scientificScore != null ? <>科学 <strong className="text-ink">{item.scientificScore}</strong></> : null}
                      {item.scientificScore != null && item.relevanceScore != null ? " · " : ""}
                      {item.relevanceScore != null ? <>相关 <strong className="text-accent">{item.relevanceScore}</strong></> : null}
                    </span>
                  ) : null}
                </div>

                <h2 className="mt-2 line-clamp-2 text-ui-body-sm font-semibold leading-snug text-ink">
                  <Link to={`/items/${item.articleId}`} className="hover:text-accent">
                    {item.title}
                  </Link>
                </h2>
                {item.originalTitle && item.originalTitle !== item.title && (
                  <p className="mt-0.5 line-clamp-1 text-[11px] leading-snug text-ink-4">{item.originalTitle}</p>
                )}

                <div className="mt-1 flex flex-wrap items-center gap-2 text-[11px] text-ink-4">
                  {item.journal && <span className="truncate text-ink-3">{item.journal}</span>}
                  {item.doi && <span className="mono truncate max-w-[200px]">DOI: {item.doi}</span>}
                </div>

                {/* Visual 3-node timeline */}
                <div className="my-3 rounded-lg bg-bg-sunk/45 px-3 py-2 text-[10px]">
                  <div className="flex items-center justify-between gap-1">
                    <div className="flex flex-col items-start">
                      <span className={`font-medium ${item.preprintDate ? "text-amber-700 dark:text-amber-300" : "text-ink-4"}`}>
                        ● 预印本
                      </span>
                      <span className="num text-ink-3">{item.preprintDate ?? "—"}</span>
                    </div>
                    <div className="flex flex-1 flex-col items-center px-1">
                      <div className={`h-0.5 w-full ${isUpgraded ? "bg-emerald-500/70" : "bg-line"}`} />
                      {typeof item.lagDays === "number" && (
                        <span className="num mt-0.5 whitespace-nowrap text-[10px] font-medium text-emerald-700 dark:text-emerald-300">
                          {item.lagDays} 天
                        </span>
                      )}
                    </div>
                    <div className="flex flex-col items-center">
                      <span className={`font-medium ${item.onlineDate ? "text-emerald-700 dark:text-emerald-300" : "text-ink-4"}`}>
                        ● 正式版
                      </span>
                      <span className="num text-ink-3">{item.onlineDate ?? "待发表"}</span>
                    </div>
                    <div className={`h-0.5 flex-1 ${item.indexedDate ? "bg-blue-400/70" : "bg-line"}`} />
                    <div className="flex flex-col items-end">
                      <span className={`font-medium ${item.indexedDate ? "text-blue-700 dark:text-blue-300" : "text-ink-4"}`}>
                        ● 收录
                      </span>
                      <span className="num text-ink-3">{item.indexedDate ?? item.firstSeenAt.slice(0, 10)}</span>
                    </div>
                  </div>
                </div>

                {item.linkedArticleId && item.linkedTitle && (
                  <div className="mb-2.5 rounded-lg bg-bg-sunk px-2.5 py-1.5 text-[11px] text-ink-2">
                    <span className="text-ink-4">双向关联：</span>
                    <Link to={`/items/${item.linkedArticleId}`} className="line-clamp-1 font-medium text-accent hover:underline">
                      {item.linkedTitle}
                    </Link>
                  </div>
                )}

                {item.feedbackNote && (
                  <p className="mb-2 line-clamp-1 rounded bg-accent/[0.06] px-2 py-1 text-[11px] text-ink-2">
                    ✎ {item.feedbackNote}
                  </p>
                )}

                <footer className="mt-auto flex flex-wrap items-center gap-2 border-t border-line-soft pt-2 text-[11px]">
                  <button
                    type="button"
                    onClick={() => setPreviewIdx(idx)}
                    className="rounded px-1.5 py-0.5 font-medium text-accent hover:bg-accent/10"
                  >
                    预览
                  </button>
                  <QuickNotePopover
                    note={item.feedbackNote ?? null}
                    triggerLabel={item.feedbackNote ? "✎ 改批注" : "✎ 批注"}
                    onSave={(nextNote) => saveQuickNote(item.articleId, nextNote)}
                  />
                  <span className="ml-auto">
                    <ProjectAttachButton
                      itemKey={item.articleId}
                      itemKind="paper"
                      title={item.title}
                      url={`/items/${item.articleId}`}
                      sourceName={item.journal ?? item.sourceName}
                    />
                  </span>
                </footer>
              </article>
            );
          })}
        </div>
      )}

      <UrlPaginationBar
        page={data.page}
        pageSize={PAGE_SIZE}
        total={data.total ?? data.items.length}
        buildPageHref={(p) => buildHref(data.status, { page: p, q: data.q, focusOnly: data.focusOnly, sort: data.sort })}
      />

      <QuickPeekDrawer
        item={previewSummary}
        onClose={() => setPreviewIdx(null)}
        hasPrev={previewIdx !== null && previewIdx > 0}
        hasNext={previewIdx !== null && previewIdx < items.length - 1}
        onPrev={() => setPreviewIdx((i) => (i !== null && i > 0 ? i - 1 : i))}
        onNext={() => setPreviewIdx((i) => (i !== null && i < items.length - 1 ? i + 1 : i))}
      />
    </div>
  );
}
