// EvoBioRadar V8.3 Archive Box (/archive): holds papers marked 一般 (neutral) or 噪声 (noise),
// with note editing, label switching, and 1-click restore back to 精选 / 全部.
import { useMemo, useState } from "react";
import { useLoaderData } from "react-router";
import { apiGet, clientReusePage } from "@aihot/web/lib/api.server";
import { invalidatePageReuse, pageReuse } from "@aihot/web/lib/page-reuse";
import { Link } from "@aihot/web/lib/link";
import { L } from "@aihot/web/lib/i18n";
import { clearArchivedFeedbackId, patchCachedFeedbackLabel } from "@aihot/web/lib/scholarly-badges";
import { PhoneBar } from "@aihot/web/components/shell/PhoneBar";
import type { Screen } from "@aihot/web/components/shell/screens";
import type { ArchivedFeedbackItem, ArchivedFeedbackResponse, FeedbackLabel } from "../shared/types";
import { LoadMoreBar } from "./PaginationBar";

export const handle: Screen = { tab: "me", name: L("归档箱", "Archive") };
export { pageHeaders as headers } from "@aihot/web/lib/api.server";

const ARCHIVE_PAGE_SIZE = 48;

export const { clientLoader, shouldRevalidate } = pageReuse<typeof loader>();

export async function loader({ request }: { request: Request }) {
  const url = new URL(request.url);
  const label = url.searchParams.get("label") ?? "all";
  const q = url.searchParams.get("q") ?? "";
  const qs = new URLSearchParams({ limit: String(ARCHIVE_PAGE_SIZE), offset: "0" });
  if (label === "neutral" || label === "noise") qs.set("label", label);
  if (q.trim()) qs.set("q", q.trim());
  const data = await apiGet<ArchivedFeedbackResponse>(`/api/site/evobio/archive?${qs.toString()}`, {
    signal: request.signal,
  });
  return clientReusePage(20, data);
}

export function meta() {
  return [{ title: "归档箱 · EvoBioRadar" }];
}

const ARCHIVE_BADGE: Record<"neutral" | "noise", { label: string; cls: string }> = {
  neutral: { label: "一般", cls: "border border-blue-400/40 bg-blue-500/10 text-blue-700 dark:text-blue-300" },
  noise: { label: "噪声", cls: "border border-slate-400/40 bg-slate-500/15 text-slate-700 dark:text-slate-300" },
};

export default function ArchivePage() {
  const initial = useLoaderData<typeof loader>();
  const [items, setItems] = useState<ArchivedFeedbackItem[]>(initial.items);
  const [counts, setCounts] = useState(initial.counts);
  const [filterLabel, setFilterLabel] = useState<"all" | "neutral" | "noise">(initial.filterLabel);
  const [searchQ, setSearchQ] = useState("");
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draftNote, setDraftNote] = useState("");
  const [busyId, setBusyId] = useState<string | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [total, setTotal] = useState<number>(initial.total ?? initial.counts.total);
  const [hasMore, setHasMore] = useState<boolean>(Boolean(initial.hasMore));
  const [notice, setNotice] = useState<string | null>(null);

  const loadMoreArchive = async (batch = ARCHIVE_PAGE_SIZE) => {
    setLoadingMore(true);
    try {
      const qs = new URLSearchParams({ limit: String(batch), offset: String(items.length) });
      const res = await fetch(`/api/site/evobio/archive?${qs.toString()}`, { headers: { Accept: "application/json" } });
      if (!res.ok) return;
      const json = (await res.json()) as ArchivedFeedbackResponse;
      setItems((prev) => {
        const seen = new Set(prev.map((x) => x.articleId));
        return [...prev, ...json.items.filter((x) => !seen.has(x.articleId))];
      });
      setCounts(json.counts);
      setTotal(json.total ?? json.counts.total);
      setHasMore(Boolean(json.hasMore));
    } finally {
      setLoadingMore(false);
    }
  };

  const visibleItems = useMemo(() => {
    const q = searchQ.trim().toLowerCase();
    return items.filter((it) => {
      if (filterLabel !== "all" && it.label !== filterLabel) return false;
      if (q) {
        const hay = `${it.title} ${it.journal ?? ""} ${it.sourceName} ${it.note ?? ""}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [items, filterLabel, searchQ]);

  const recalcCounts = (list: readonly ArchivedFeedbackItem[]) => {
    let neutral = 0;
    let noise = 0;
    for (const x of list) {
      if (x.label === "neutral") neutral++;
      else noise++;
    }
    return { total: neutral + noise, neutral, noise };
  };

  const restoreToFeed = async (item: ArchivedFeedbackItem) => {
    setBusyId(item.articleId);
    setNotice(null);
    try {
      const res = await fetch(`/api/site/evobio/feedback/${encodeURIComponent(item.articleId)}`, {
        method: "DELETE",
      });
      if (!res.ok) {
        setNotice(`放回失败（HTTP ${res.status}）`);
        return;
      }
      setItems((prev) => {
        const next = prev.filter((x) => x.articleId !== item.articleId);
        setCounts(recalcCounts(next));
        return next;
      });
      clearArchivedFeedbackId(item.articleId);
      invalidatePageReuse("/archive");
      setNotice(`已将《${item.title}》放回信息流，精选与全部页面将重新显示。`);
    } catch {
      setNotice("网络异常，请稍后重试。");
    } finally {
      setBusyId(null);
    }
  };

  const updateFeedback = async (
    item: ArchivedFeedbackItem,
    nextLabel: FeedbackLabel,
    nextNote?: string | null,
  ) => {
    setBusyId(item.articleId);
    setNotice(null);
    const noteToSave = nextNote !== undefined ? nextNote : item.note;
    try {
      const res = await fetch("/api/site/evobio/feedback", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          articleId: item.articleId,
          label: nextLabel,
          note: noteToSave && noteToSave.trim() ? noteToSave.trim() : null,
        }),
      });
      if (!res.ok) {
        setNotice(`操作失败（HTTP ${res.status}）`);
        return;
      }
      const cleanNote = noteToSave && noteToSave.trim() ? noteToSave.trim() : null;
      patchCachedFeedbackLabel(item.articleId, nextLabel, cleanNote);
      invalidatePageReuse("/archive");
      if (nextLabel === "must_read" || nextLabel === "useful") {
        setItems((prev) => {
          const next = prev.filter((x) => x.articleId !== item.articleId);
          setCounts(recalcCounts(next));
          return next;
        });
        setNotice(`已改标为「${nextLabel === "must_read" ? "必读" : "有用"}」并移出归档箱，重新回到信息流。`);
      } else {
        setItems((prev) => {
          const next = prev.map((x) =>
            x.articleId === item.articleId
              ? { ...x, label: nextLabel, note: noteToSave && noteToSave.trim() ? noteToSave.trim() : null, updatedAt: new Date().toISOString() }
              : x,
          );
          setCounts(recalcCounts(next));
          return next;
        });
        setEditingId(null);
        setNotice(nextNote !== undefined ? "已保存批注。" : `已切换为「${nextLabel === "noise" ? "噪声" : "一般"}」。`);
      }
    } catch {
      setNotice("网络异常，请稍后重试。");
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="space-y-5 pb-12">
      <PhoneBar back={{ to: "/more", label: L("我的", "Me") }} title="归档箱" />
      <header className="pt-2">
        <h1 data-page-title="" className="text-ui-heading-lg font-semibold text-ink">
          归档箱（一般 / 噪声）
        </h1>
        <p className="mt-1.5 text-ui-label text-ink-3">
          被判定为「一般」或「噪声」的文献会自动收纳于此，不再出现在「精选」和「全部」中。可在此补充批注、切换标签，或一键放回信息流以防误点。
        </p>
      </header>

      <div className="flex flex-wrap items-center gap-2 text-ui-caption">
        {([
          ["all", `全部归档 (${counts.total})`],
          ["neutral", `一般 (${counts.neutral})`],
          ["noise", `噪声 (${counts.noise})`],
        ] as const).map(([key, label]) => (
          <button
            key={key}
            type="button"
            onClick={() => setFilterLabel(key)}
            className={`rounded-full px-3 py-1.5 font-medium transition-colors ${
              filterLabel === key ? "bg-ink text-bg" : "border border-line bg-surface text-ink-2 hover:text-ink"
            }`}
          >
            {label}
          </button>
        ))}
        <input
          type="search"
          value={searchQ}
          onChange={(e) => setSearchQ(e.target.value)}
          placeholder="搜索标题、期刊或批注..."
          className="min-w-[200px] flex-1 rounded-full border border-line bg-surface px-3 py-1.5 text-ink placeholder:text-ink-4 focus:border-accent focus:outline-none"
        />
      </div>

      {notice && (
        <div role="status" className="flex items-center justify-between gap-2 rounded-tile border border-accent/30 bg-accent-soft px-3.5 py-2 text-ui-caption-lg text-accent-ink dark:text-accent">
          <span>{notice}</span>
          <button type="button" onClick={() => setNotice(null)} className="text-ink-3 hover:text-ink" aria-label="关闭">
            ×
          </button>
        </div>
      )}

      {visibleItems.length === 0 ? (
        <div className="rounded-card border border-dashed border-line-strong px-6 py-12 text-center text-ui-label text-ink-3">
          {items.length === 0
            ? "归档箱为空。在精选或全部列表中点「一般」或「噪声」的文献会自动进入这里。"
            : "当前筛选条件下没有匹配的归档文献。"}
        </div>
      ) : (
        <ul className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
          {visibleItems.map((item) => {
            const badge = ARCHIVE_BADGE[item.label];
            const isEditing = editingId === item.articleId;
            const busy = busyId === item.articleId;
            return (
              <li key={item.articleId} className="card flex h-full min-w-0 flex-col space-y-2 p-3.5">
                <div className="flex flex-wrap items-center gap-2 text-ui-caption text-ink-4">
                  <span className={`rounded-full px-2 py-0.5 font-medium ${badge.cls}`}>{badge.label}</span>
                  <span className="font-medium text-ink-3">{item.journal || item.sourceName}</span>
                  {item.publishedAt && <span className="num">· {item.publishedAt.slice(0, 10)}</span>}
                  {item.scientificScore !== null && <span className="num">· 科学分 {item.scientificScore}</span>}
                  {item.relevanceScore !== null && <span className="num">· 相关 {item.relevanceScore}</span>}
                  <span className="num ml-auto">归档于 {item.updatedAt.slice(0, 16).replace("T", " ")}</span>
                </div>

                <h2 className="line-clamp-2 text-ui-body font-semibold leading-snug text-ink">
                  <Link to={`/items/${item.articleId}`} className="hover:text-accent">
                    {item.title}
                  </Link>
                </h2>

                {item.summary && (
                  <p className="line-clamp-2 text-ui-body-sm leading-relaxed text-ink-3">{item.summary}</p>
                )}

                {item.note && !isEditing && (
                  <p className="rounded-lg bg-bg-sunk px-3 py-1.5 text-ui-caption-lg text-ink-2">
                    批注：{item.note}
                  </p>
                )}

                <div className="mt-auto flex flex-wrap items-center gap-1.5 border-t border-line-soft pt-2.5 text-ui-caption">
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void restoreToFeed(item)}
                    className="rounded-md bg-accent px-2.5 py-1 font-medium text-white hover:opacity-90 disabled:opacity-50"
                  >
                    放回信息流
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void updateFeedback(item, "must_read")}
                    className="rounded-md border border-rose-400/40 bg-rose-500/10 px-2.5 py-1 font-medium text-rose-700 hover:bg-rose-500/20 disabled:opacity-50 dark:text-rose-300"
                  >
                    改为必读
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void updateFeedback(item, "useful")}
                    className="rounded-md border border-emerald-400/40 bg-emerald-500/10 px-2.5 py-1 font-medium text-emerald-700 hover:bg-emerald-500/20 disabled:opacity-50 dark:text-emerald-300"
                  >
                    改为有用
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void updateFeedback(item, item.label === "noise" ? "neutral" : "noise")}
                    className="rounded-md border border-line bg-bg px-2.5 py-1 text-ink-2 hover:border-accent hover:text-accent disabled:opacity-50"
                  >
                    切为{item.label === "noise" ? "一般" : "噪声"}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      if (isEditing) {
                        setEditingId(null);
                      } else {
                        setEditingId(item.articleId);
                        setDraftNote(item.note ?? "");
                      }
                    }}
                    className="ml-auto text-ink-3 hover:text-accent"
                  >
                    {isEditing ? "收起批注" : "编辑批注"}
                  </button>
                </div>

                {isEditing && (
                  <div className="space-y-2 rounded-lg border border-line bg-bg p-3 text-ui-caption">
                    <textarea
                      rows={2}
                      value={draftNote}
                      onChange={(e) => setDraftNote(e.target.value)}
                      placeholder="记录为什么判定为一般/噪声，方便后续校准阈值..."
                      className="w-full rounded-md border border-line bg-surface px-2.5 py-1.5 text-ink focus:border-accent focus:outline-none"
                    />
                    <div className="flex gap-2">
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void updateFeedback(item, item.label, draftNote)}
                        className="rounded-md bg-ink px-3 py-1 font-medium text-bg hover:opacity-90 disabled:opacity-50"
                      >
                        保存批注
                      </button>
                      <button
                        type="button"
                        onClick={() => setEditingId(null)}
                        className="rounded-md border border-line px-3 py-1 text-ink-2 hover:text-ink"
                      >
                        取消
                      </button>
                    </div>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
      <LoadMoreBar
        loaded={items.length}
        total={Math.max(total, counts.total)}
        hasMore={hasMore}
        loading={loadingMore}
        stepLabel={`加载更多 (+${ARCHIVE_PAGE_SIZE})`}
        onLoadMore={() => void loadMoreArchive(ARCHIVE_PAGE_SIZE)}
        onLoadAll={() => void loadMoreArchive(200)}
      />
    </div>
  );
}
