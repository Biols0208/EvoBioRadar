// EvoBioRadar V9.26 Unified Extensible Archive Center (/archive).
// Aggregates papers (filtered), hot news (filtered), clips (completed), projects/papers/grants,
// focal PIs (hidden), archived bookmarks, plus generic archive entries (software, datasets, notes, custom).
import { useMemo, useState } from "react";
import { useLoaderData } from "react-router";
import type { FeedItemSummary } from "@aihot/contracts/site";
import { apiGet, clientReusePage } from "@aihot/web/lib/api.server";
import { invalidatePageReuse, pageReuse } from "@aihot/web/lib/page-reuse";
import { copyText } from "@aihot/web/lib/clipboard";
import { useDrawerMobileErgonomics } from "@aihot/web/lib/drawer-mobile";
import { hydrateStarredFromLocalServer } from "@aihot/web/lib/local-state";
import { Link } from "@aihot/web/lib/link";
import { L } from "@aihot/web/lib/i18n";
import { clearArchivedFeedbackId, patchCachedFeedbackLabel, patchCachedFeedbackNote } from "@aihot/web/lib/scholarly-badges";
import { PhoneBar } from "@aihot/web/components/shell/PhoneBar";
import { QuickPeekDrawer } from "@aihot/web/features/feed/QuickPeekDrawer";
import { ProjectAttachButton } from "@aihot/web/components/ui/ProjectAttachButton";
import { QuickNotePopover } from "@aihot/web/components/ui/QuickNotePopover";
import type { Screen } from "@aihot/web/components/shell/screens";
import type {
  ArchiveBucket,
  ArchiveUnifiedEntry,
  ClipItem,
  UnifiedArchiveResponse,
} from "../shared/types";
import { downloadTextFile, readJsonSafe, ssrCookieHeaders } from "./client-utils";
import { WriteProtectUnlockBanner } from "./WriteProtectUnlockBanner";
import {
  ARCHIVE_BUCKET_META,
  ARCHIVE_REASON_LABEL,
  getArchiveTypeStyle,
} from "../backend/archive-math";
import { MarkdownPreview } from "./MarkdownPreview";
import { LoadMoreBar } from "./PaginationBar";

export const handle: Screen = { tab: "me", name: L("归档箱", "Archive") };
export function headers() {
  return { "Cache-Control": "private, no-store" };
}

const ARCHIVE_PAGE_SIZE = 48;

export const { clientLoader, shouldRevalidate } = pageReuse<typeof loader>();

function downloadMarkdown(filename: string, content: string) {
  downloadTextFile(filename, content);
}

function toPreviewSummary(entry: ArchiveUnifiedEntry): FeedItemSummary {
  const pub = entry.publishedAt ?? entry.archivedAt;
  return {
    id: entry.entityId,
    title: entry.title,
    summary: entry.summary ?? null,
    reason: null,
    source: { name: entry.sourceName ?? "文献" },
    publishedAt: entry.publishedAt ?? null,
    timelineAt: pub,
    category: null,
    tags: entry.tags ?? [],
    score: entry.scientificScore ?? null,
    selected: false,
    channel: "news",
    x: null,
  };
}

const EMPTY_ARCHIVE_LOCKED: UnifiedArchiveResponse & { authLocked: true } = {
  authLocked: true,
  type: "all",
  bucket: "all",
  reason: "all",
  counts: {
    total: 0,
    byBucket: { filtered: 0, completed: 0, shelved: 0, hidden: 0 },
    byType: {},
  },
  registeredTypes: [],
  noiseInsights: [],
  items: [],
  total: 0,
  limit: ARCHIVE_PAGE_SIZE,
  offset: 0,
  hasMore: false,
};

export async function loader({ request }: { request: Request }) {
  const url = new URL(request.url);
  const qs = new URLSearchParams({ limit: String(ARCHIVE_PAGE_SIZE), offset: "0" });
  for (const k of ["type", "bucket", "reason", "label", "q", "sort"] as const) {
    const v = url.searchParams.get(k);
    if (v) qs.set(k, v);
  }
  const data = await apiGet<UnifiedArchiveResponse>(`/api/site/evobio/archive?${qs.toString()}`, {
    signal: request.signal,
    headers: ssrCookieHeaders(request),
  }).catch(() => EMPTY_ARCHIVE_LOCKED);
  return clientReusePage(15, data);
}

export function meta() {
  return [{ title: "统一归档中心 · EvoBioRadar" }];
}

const INVALIDATE_BY_TYPE: Record<string, string[]> = {
  paper: ["/", "/all", "/archive"],
  hot: ["/hot", "/", "/archive"],
  clip: ["/clips", "/archive"],
  project: ["/my-research", "/archive"],
  lab: ["/labs", "/archive"],
  bookmark: ["/starred", "/archive"],
  software: ["/software", "/archive"],
  dataset: ["/datasets", "/archive"],
};

export default function ArchivePage() {
  const initial = useLoaderData<typeof loader>();
  const [data, setData] = useState<UnifiedArchiveResponse>(initial);
  const [typeFilter, setTypeFilter] = useState<string>(initial.type ?? "all");
  const [bucketFilter, setBucketFilter] = useState<"all" | ArchiveBucket>(initial.bucket ?? "all");
  const [reasonFilter, setReasonFilter] = useState<string>(initial.reason ?? "all");
  const [sortBy, setSortBy] = useState<"recent" | "score">("recent");
  const [searchQ, setSearchQ] = useState("");
  const [showMoreTypes, setShowMoreTypes] = useState(false);

  const [selectedUids, setSelectedUids] = useState<Set<string>>(() => new Set());
  const [busyUid, setBusyUid] = useState<string | null>(null);
  const [batchBusy, setBatchBusy] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  // Preview drawers
  const [previewEntry, setPreviewEntry] = useState<ArchiveUnifiedEntry | null>(null);
  const [clipModal, setClipModal] = useState<{ entry: ArchiveUnifiedEntry; contentMd: string | null; loading: boolean } | null>(null);
  const closeClipModal = () => setClipModal(null);
  const modalTouch = useDrawerMobileErgonomics(Boolean(clipModal), closeClipModal);

  const fetchArchive = async (opts?: {
    type?: string;
    bucket?: "all" | ArchiveBucket;
    reason?: string;
    q?: string;
    sort?: "recent" | "score";
    limit?: number;
    offset?: number;
    append?: boolean;
  }) => {
    const nextType = opts?.type ?? typeFilter;
    const nextBucket = opts?.bucket ?? bucketFilter;
    const nextReason = opts?.reason ?? reasonFilter;
    const nextQ = opts?.q ?? searchQ;
    const nextSort = opts?.sort ?? sortBy;
    const nextLimit = opts?.limit ?? ARCHIVE_PAGE_SIZE;
    const offset = opts?.offset ?? 0;

    const qs = new URLSearchParams({
      limit: String(nextLimit),
      offset: String(offset),
      sort: nextSort,
    });
    if (nextType !== "all") qs.set("type", nextType);
    if (nextBucket !== "all") qs.set("bucket", nextBucket);
    if (nextReason !== "all") qs.set("reason", nextReason);
    if (nextQ.trim()) qs.set("q", nextQ.trim());

    if (opts?.append) setLoadingMore(true);
    try {
      const res = await fetch(`/api/site/evobio/archive?${qs.toString()}`, {
        headers: { Accept: "application/json" },
      });
      if (!res.ok) return;
      const json = (await res.json()) as UnifiedArchiveResponse;
      if (opts?.append) {
        setData((prev) => {
          const seen = new Set(prev.items.map((x) => x.uid));
          return { ...json, items: [...prev.items, ...json.items.filter((x) => !seen.has(x.uid))] };
        });
      } else {
        setData(json);
        setSelectedUids(new Set());
      }
    } finally {
      if (opts?.append) setLoadingMore(false);
    }
  };

  const applyFilter = (patch: { type?: string; bucket?: "all" | ArchiveBucket; reason?: string; sort?: "recent" | "score" }) => {
    const t = patch.type ?? typeFilter;
    const b = patch.bucket ?? bucketFilter;
    const r = patch.reason ?? reasonFilter;
    const s = patch.sort ?? sortBy;
    setTypeFilter(t);
    setBucketFilter(b);
    setReasonFilter(r);
    setSortBy(s);
    void fetchArchive({ type: t, bucket: b, reason: r, sort: s, offset: 0 });
  };

  const visibleItems = useMemo(() => {
    const q = searchQ.trim().toLowerCase();
    if (!q) return data.items;
    return data.items.filter((e) => {
      const hay = `${e.title} ${e.subtitle ?? ""} ${e.sourceName ?? ""} ${e.summary ?? ""} ${e.note ?? ""} ${e.tags.join(" ")}`.toLowerCase();
      return hay.includes(q);
    });
  }, [data.items, searchQ]);

  const primaryTypes = useMemo(
    () => data.registeredTypes.filter((rt) => rt.core || rt.count > 0 || rt.type === typeFilter),
    [data.registeredTypes, typeFilter],
  );
  const foldedTypes = useMemo(
    () => data.registeredTypes.filter((rt) => !rt.core && rt.count === 0 && rt.type !== typeFilter),
    [data.registeredTypes, typeFilter],
  );

  const toggleSelect = (uid: string) => {
    setSelectedUids((prev) => {
      const next = new Set(prev);
      if (next.has(uid)) next.delete(uid);
      else next.add(uid);
      return next;
    });
  };

  const restoreOne = async (entry: ArchiveUnifiedEntry) => {
    setBusyUid(entry.uid);
    setNotice(null);
    try {
      const res = await fetch("/api/site/evobio/archive/restore", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ items: [{ entityType: entry.entityType, entityId: entry.entityId }] }),
      });
      if (!res.ok) {
        setNotice(`放回失败（HTTP ${res.status}）`);
        return;
      }
      if (entry.entityType === "paper") clearArchivedFeedbackId(entry.entityId);
      if (entry.entityType === "bookmark") void hydrateStarredFromLocalServer();
      invalidatePageReuse(INVALIDATE_BY_TYPE[entry.entityType] ?? ["/archive"]);
      await fetchArchive({ offset: 0 });
      setNotice(`已将《${entry.title.slice(0, 40)}》放回原模块。`);
    } finally {
      setBusyUid(null);
    }
  };

  const restoreBatch = async () => {
    const targets = data.items.filter((x) => selectedUids.has(x.uid));
    if (targets.length === 0) return;
    setBatchBusy(true);
    setNotice(null);
    try {
      const res = await fetch("/api/site/evobio/archive/restore", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          items: targets.map((t) => ({ entityType: t.entityType, entityId: t.entityId })),
        }),
      });
      const out = await readJsonSafe<{ restored?: number }>(res);
      if (!res.ok) {
        setNotice(`批量放回失败（HTTP ${res.status}）`);
        return;
      }
      const touched = new Set<string>(["/archive"]);
      let needsBookmarkSync = false;
      for (const t of targets) {
        if (t.entityType === "paper") clearArchivedFeedbackId(t.entityId);
        if (t.entityType === "bookmark") needsBookmarkSync = true;
        for (const p of INVALIDATE_BY_TYPE[t.entityType] ?? []) touched.add(p);
      }
      if (needsBookmarkSync) void hydrateStarredFromLocalServer();
      invalidatePageReuse([...touched]);
      await fetchArchive({ offset: 0 });
      setNotice(`已批量放回 ${out?.restored ?? targets.length} 条记录到各自原模块。`);
    } finally {
      setBatchBusy(false);
    }
  };

  const reclassifyOne = async (entry: ArchiveUnifiedEntry, reason: string) => {
    setBusyUid(entry.uid);
    setNotice(null);
    try {
      const res = await fetch("/api/site/evobio/archive/reclassify", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ entityType: entry.entityType, entityId: entry.entityId, reason }),
      });
      if (!res.ok) {
        setNotice(`改标失败（HTTP ${res.status}）`);
        return;
      }
      if (entry.entityType === "paper" && ["must_read", "useful", "neutral", "noise"].includes(reason)) {
        patchCachedFeedbackLabel(entry.entityId, reason as "must_read" | "useful" | "neutral" | "noise", entry.note ?? null);
        if (reason === "must_read") void hydrateStarredFromLocalServer();
      }
      invalidatePageReuse(INVALIDATE_BY_TYPE[entry.entityType] ?? ["/archive"]);
      await fetchArchive({ offset: 0 });
      setNotice(
        reason === "must_read" || reason === "useful"
          ? `已改标为「${reason === "must_read" ? "必读" : "有用"}」并移出归档箱${reason === "must_read" && entry.entityType === "paper" ? "（已同步加入收藏）" : ""}。`
          : `已切换为「${ARCHIVE_REASON_LABEL[reason] ?? reason}」。`,
      );
    } finally {
      setBusyUid(null);
    }
  };

  const saveEntryNote = async (entry: ArchiveUnifiedEntry, nextNote: string | null): Promise<boolean> => {
    const res = await fetch("/api/site/evobio/archive/note", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ entityType: entry.entityType, entityId: entry.entityId, note: nextNote }),
    });
    if (!res.ok) return false;
    if (entry.entityType === "paper" || entry.entityType === "bookmark") {
      patchCachedFeedbackNote(entry.entityId, nextNote);
    }
    invalidatePageReuse([...(INVALIDATE_BY_TYPE[entry.entityType] ?? ["/archive"]), "/my-research"]);
    setData((prev) => ({
      ...prev,
      items: prev.items.map((x) => (x.uid === entry.uid ? { ...x, note: nextNote } : x)),
    }));
    setNotice(nextNote ? "已保存批注并双向写回原模块。" : "已清空批注。");
    return true;
  };

  const purgeOne = async (entry: ArchiveUnifiedEntry) => {
    if (!window.confirm(`确定要永久删除「${entry.title}」吗？此操作无法撤销。`)) return;
    setBusyUid(entry.uid);
    setNotice(null);
    try {
      const res = await fetch("/api/site/evobio/archive/purge", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ entityType: entry.entityType, entityId: entry.entityId }),
      });
      if (!res.ok) {
        setNotice(`永久删除失败（HTTP ${res.status}）`);
        return;
      }
      invalidatePageReuse(INVALIDATE_BY_TYPE[entry.entityType] ?? ["/archive"]);
      await fetchArchive({ offset: 0 });
      setNotice(`已永久删除「${entry.title.slice(0, 40)}」。`);
    } finally {
      setBusyUid(null);
    }
  };

  const openClipSnapshot = async (entry: ArchiveUnifiedEntry) => {
    setClipModal({ entry, contentMd: null, loading: true });
    try {
      const res = await fetch(`/api/site/evobio/clips/${encodeURIComponent(entry.entityId)}`);
      if (!res.ok) {
        setClipModal({ entry, contentMd: entry.summary ?? "未找到剪藏正文。", loading: false });
        return;
      }
      const json = (await res.json()) as { item?: ClipItem };
      setClipModal({ entry, contentMd: json.item?.contentMd || entry.summary || "该剪藏暂无正文快照。", loading: false });
    } catch {
      setClipModal({ entry, contentMd: "网络异常，暂无法读取正文快照。", loading: false });
    }
  };

  const exportProjectMd = async (entry: ArchiveUnifiedEntry) => {
    const res = await fetch(`/api/site/evobio/workspace/projects/${encodeURIComponent(entry.entityId)}/export`);
    if (!res.ok) {
      setNotice("导出项目大纲失败。");
      return;
    }
    const out = (await res.json()) as { filename: string; markdown: string };
    downloadMarkdown(out.filename, out.markdown);
    setNotice(`已导出 ${out.filename}。`);
  };

  const exportArchiveList = async () => {
    const qs = new URLSearchParams();
    if (typeFilter !== "all") qs.set("type", typeFilter);
    if (bucketFilter !== "all") qs.set("bucket", bucketFilter);
    if (reasonFilter !== "all") qs.set("reason", reasonFilter);
    if (searchQ.trim()) qs.set("q", searchQ.trim());
    const res = await fetch(`/api/site/evobio/archive/export?${qs.toString()}`);
    if (!res.ok) {
      setNotice("导出归档清单失败。");
      return;
    }
    const out = (await res.json()) as { filename: string; markdown: string; count: number };
    downloadMarkdown(out.filename, out.markdown);
    setNotice(`已导出 ${out.count} 条归档清单到 ${out.filename}。`);
  };

  const reasonOptions = useMemo(() => {
    const set = new Set<string>(["neutral", "noise", "completed", "done", "published", "paused", "hidden", "ignored"]);
    for (const it of data.items) if (it.reason) set.add(it.reason);
    return [...set];
  }, [data.items]);

  return (
    <div className="space-y-4 pb-12">
      <PhoneBar back={{ to: "/more", label: L("我的", "Me") }} title="归档中心" />
      <WriteProtectUnlockBanner initialLocked={Boolean((initial as { authLocked?: boolean }).authLocked)} />
      <header className="pt-2">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h1 data-page-title="" className="text-ui-heading-lg font-semibold text-ink">
            统一归档中心
          </h1>
          <div className="flex flex-wrap items-center gap-2 text-ui-caption">
            <button
              type="button"
              onClick={() => void exportArchiveList()}
              className="rounded-lg border border-line bg-surface px-3 py-1.5 font-medium text-ink-2 hover:border-accent hover:text-accent"
            >
              导出当前清单 (.md)
            </button>
            <Link to="/calibration" className="rounded-lg border border-line bg-surface px-3 py-1.5 font-medium text-accent hover:border-accent">
              校准与反馈 →
            </Link>
          </div>
        </div>
        <p className="mt-1.5 text-ui-label text-ink-3">
          统一汇聚全站降噪分流（一般/噪声）、完成封存（剪藏/论文/基金/收藏）与暂存搁置（隐藏 PI/忽略软件与数据），并预留适配器接口承接未来新类别。
        </p>
      </header>

      {/* Top 4 Bucket Summary Cards */}
      <section className="grid grid-cols-2 gap-2.5 lg:grid-cols-4">
        <button
          type="button"
          onClick={() => applyFilter({ bucket: "all", reason: "all" })}
          className={`rounded-xl border px-3.5 py-2.5 text-left transition-colors ${bucketFilter === "all" ? "border-ink bg-ink/[0.04]" : "border-line bg-surface hover:border-line-strong"}`}
        >
          <div className="text-[11px] text-ink-4">全部归档</div>
          <div className="num mt-0.5 text-ui-heading-sm font-semibold text-ink">{data.counts.total}</div>
          <div className="text-[11px] text-ink-4">共 {data.registeredTypes.length} 个已注册类别</div>
        </button>
        {(["filtered", "completed", "shelved"] as const).map((b) => {
          const meta = ARCHIVE_BUCKET_META[b];
          const active = bucketFilter === b;
          return (
            <button
              key={b}
              type="button"
              onClick={() => applyFilter({ bucket: active ? "all" : b, reason: "all" })}
              className={`rounded-xl border px-3.5 py-2.5 text-left transition-colors ${active ? "border-accent ring-1 ring-accent/30 " + meta.cardAccent : meta.cardAccent + " hover:border-accent"}`}
            >
              <div className="text-[11px] font-medium text-ink-2">{meta.label}</div>
              <div className="num mt-0.5 text-ui-heading-sm font-semibold text-ink">{data.counts.byBucket[b] ?? 0}</div>
              <div className="truncate text-[11px] text-ink-4">{meta.desc}</div>
            </button>
          );
        })}
      </section>

      {/* 30-day Noise Insight Bar -> Calibration Linkage */}
      {data.noiseInsights.length > 0 && (
        <section className="flex flex-wrap items-center gap-2 rounded-xl border border-amber-400/35 bg-amber-500/[0.05] px-3.5 py-2 text-ui-caption">
          <span className="font-semibold text-amber-800 dark:text-amber-300">近 30 天高频降噪来源：</span>
          {data.noiseInsights.map((ins) => (
            <button
              key={ins.sourceName}
              type="button"
              onClick={() => {
                setSearchQ(ins.sourceName);
                void fetchArchive({ q: ins.sourceName, bucket: "filtered", offset: 0 });
                setBucketFilter("filtered");
              }}
              className="num rounded-full border border-amber-400/40 bg-surface px-2.5 py-0.5 text-ink-2 hover:border-accent hover:text-accent"
            >
              {ins.sourceName} ({ins.count}{ins.noiseCount > 0 ? ` · 噪声 ${ins.noiseCount}` : ""})
            </button>
          ))}
          <Link to="/calibration" className="ml-auto font-medium text-accent hover:underline">
            去校准页降权 →
          </Link>
        </section>
      )}

      {/* Dynamic Registered Type Tabs */}
      <div className="flex flex-wrap items-center gap-1.5 text-ui-caption">
        <button
          type="button"
          onClick={() => applyFilter({ type: "all" })}
          className={`rounded-full px-3 py-1.5 font-medium transition-colors ${
            typeFilter === "all" ? "bg-ink text-bg" : "border border-line bg-surface text-ink-2 hover:text-ink"
          }`}
        >
          全部类别 <span className="num opacity-70">{data.counts.total}</span>
        </button>
        {primaryTypes.map((rt) => (
          <button
            key={rt.type}
            type="button"
            onClick={() => applyFilter({ type: rt.type })}
            className={`rounded-full px-3 py-1.5 font-medium transition-colors ${
              typeFilter === rt.type ? "bg-ink text-bg" : "border border-line bg-surface text-ink-2 hover:text-ink"
            }`}
          >
            {rt.label} <span className="num opacity-70">{rt.count}</span>
          </button>
        ))}
        {foldedTypes.length > 0 && (
          <button
            type="button"
            onClick={() => setShowMoreTypes((v) => !v)}
            className="rounded-full border border-dashed border-line-strong bg-surface px-2.5 py-1.5 text-ink-3 hover:border-accent hover:text-accent"
          >
            更多类别 ({foldedTypes.length}) {showMoreTypes ? "▴" : "▾"}
          </button>
        )}
      </div>
      {showMoreTypes && foldedTypes.length > 0 && (
        <div className="flex flex-wrap gap-1.5 text-ui-caption">
          {foldedTypes.map((rt) => (
            <button
              key={rt.type}
              type="button"
              onClick={() => applyFilter({ type: rt.type })}
              className="chip hover:border-accent hover:text-accent"
            >
              {rt.label} <span className="num opacity-60">{rt.count}</span>
            </button>
          ))}
        </div>
      )}

      {/* Search / Filter / Sort / Batch Actions Toolbar */}
      <div className="flex flex-wrap items-center gap-2 text-ui-caption">
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void fetchArchive({ q: searchQ, offset: 0 });
          }}
          className="flex min-w-[220px] flex-1 items-center gap-1.5"
        >
          <input
            type="search"
            value={searchQ}
            onChange={(e) => setSearchQ(e.target.value)}
            placeholder="搜索标题、来源、标签或批注..."
            className="w-full rounded-full border border-line bg-surface px-3 py-1.5 text-ink placeholder:text-ink-4 focus:border-accent focus:outline-none"
          />
          <button
            type="submit"
            className="shrink-0 rounded-full border border-line bg-surface px-3 py-1.5 text-ink-2 hover:border-accent hover:text-accent"
          >
            检索
          </button>
        </form>
        <select
          value={reasonFilter}
          onChange={(e) => applyFilter({ reason: e.target.value })}
          aria-label="归档原因"
          className="rounded-full border border-line bg-surface px-3 py-1.5 text-ink-2"
        >
          <option value="all">全部原因</option>
          {reasonOptions.map((r) => (
            <option key={r} value={r}>{ARCHIVE_REASON_LABEL[r] ?? r}</option>
          ))}
        </select>
        <select
          value={sortBy}
          onChange={(e) => applyFilter({ sort: e.target.value as "recent" | "score" })}
          aria-label="排序方式"
          className="rounded-full border border-line bg-surface px-3 py-1.5 text-ink-2"
        >
          <option value="recent">按最新归档</option>
          <option value="score">按科学/相关分</option>
        </select>
        {visibleItems.length > 0 && (
          <button
            type="button"
            onClick={() => {
              if (selectedUids.size === visibleItems.length) setSelectedUids(new Set());
              else setSelectedUids(new Set(visibleItems.map((x) => x.uid)));
            }}
            className="rounded-full border border-line bg-surface px-3 py-1.5 text-ink-2 hover:border-accent hover:text-accent"
          >
            {selectedUids.size === visibleItems.length && visibleItems.length > 0 ? "取消全选" : "全选本页"}
          </button>
        )}
      </div>

      {selectedUids.size > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-tile border border-accent/35 bg-accent/10 px-3.5 py-2 text-ui-caption">
          <span className="font-medium text-accent">已选中 {selectedUids.size} 条归档记录</span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={batchBusy}
              onClick={() => void restoreBatch()}
              className="rounded-md bg-accent px-3 py-1 font-medium text-white hover:opacity-90 disabled:opacity-50"
            >
              {batchBusy ? "放回中..." : `批量放回原模块 (${selectedUids.size})`}
            </button>
            <button type="button" onClick={() => setSelectedUids(new Set())} className="text-ink-3 hover:text-ink">
              清除选择
            </button>
          </div>
        </div>
      )}

      {notice && (
        <div role="status" className="flex items-center justify-between gap-2 rounded-tile border border-accent/30 bg-accent-soft px-3.5 py-2 text-ui-caption-lg text-accent-ink dark:text-accent">
          <span>{notice}</span>
          <button type="button" onClick={() => setNotice(null)} className="text-ink-3 hover:text-ink" aria-label="关闭">×</button>
        </div>
      )}

      {visibleItems.length === 0 ? (
        <div className="rounded-card border border-dashed border-line-strong px-6 py-12 text-center text-ui-label text-ink-3">
          {data.counts.total === 0
            ? "归档中心为空。在文献、热点、剪藏、研究工作台、收藏、大佬 PI、软件或数据资源中点击归档或标记「一般/噪声」，会自动汇聚于此。"
            : "当前筛选条件下没有匹配的归档记录。"}
        </div>
      ) : (
        <ul className="grid grid-cols-1 gap-3.5 md:grid-cols-2 xl:grid-cols-3">
          {visibleItems.map((entry) => {
            const typeStyle = getArchiveTypeStyle(entry.entityType);
            const bucketMeta = ARCHIVE_BUCKET_META[entry.bucket];
            const isSelected = selectedUids.has(entry.uid);
            const busy = busyUid === entry.uid;
            const hasAct = (a: string) => entry.actions.includes(a as ArchiveUnifiedEntry["actions"][number]);
            const projectItemKey =
              entry.entityType === "hot"
                ? `hot-item:${entry.entityId}`
                : entry.entityType === "clip"
                  ? `clip:${entry.entityId}`
                  : entry.entityType === "software"
                    ? `software:${entry.entityId}`
                    : entry.entityType === "dataset"
                      ? `dataset:${entry.entityId}`
                      : entry.entityId;
            return (
              <li
                key={entry.uid}
                className={`card flex h-full min-w-0 flex-col space-y-2 border-l-[3px] p-3.5 transition-colors ${typeStyle.stripe} ${isSelected ? "ring-1 ring-accent bg-accent/[0.03]" : ""}`}
              >
                <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-ink-4">
                  <input
                    type="checkbox"
                    checked={isSelected}
                    onChange={() => toggleSelect(entry.uid)}
                    aria-label={`选择 ${entry.title}`}
                    className="accent-accent"
                  />
                  <span className={`rounded-full px-2 py-0 font-medium ${typeStyle.badge}`}>
                    {typeStyle.label}
                  </span>
                  <span className={`rounded-full border px-1.5 py-0 ${bucketMeta.badgeCls}`}>
                    {ARCHIVE_REASON_LABEL[entry.reason] ?? entry.reason}
                  </span>
                  {entry.sourceName && <span className="truncate max-w-[140px] text-ink-3">{entry.sourceName}</span>}
                  <span className="num ml-auto">{entry.archivedAt.slice(0, 10)}</span>
                </div>

                <h2 className="line-clamp-2 text-ui-body-sm font-semibold leading-snug text-ink">
                  {entry.url?.startsWith("/") ? (
                    <Link to={entry.url} className="hover:text-accent">{entry.title}</Link>
                  ) : entry.url && /^https?:\/\//.test(entry.url) ? (
                    <a href={entry.url} target="_blank" rel="noopener noreferrer" className="hover:text-accent">{entry.title}</a>
                  ) : (
                    entry.title
                  )}
                </h2>

                {entry.subtitle && (
                  <p className="line-clamp-1 text-[11px] text-ink-4">{entry.subtitle}</p>
                )}

                {entry.summary && (
                  <p className="line-clamp-2 text-ui-caption leading-relaxed text-ink-3">{entry.summary}</p>
                )}

                {(entry.scientificScore != null || entry.relevanceScore != null) && (
                  <div className="num text-[11px] text-ink-3">
                    {entry.scientificScore != null && <>科学分 <strong className="text-ink">{entry.scientificScore}</strong></>}
                    {entry.scientificScore != null && entry.relevanceScore != null && " · "}
                    {entry.relevanceScore != null && <>相关 <strong className="text-accent">{entry.relevanceScore}</strong></>}
                  </div>
                )}

                {entry.note && (
                  <p className="line-clamp-2 rounded-lg bg-bg-sunk/70 px-2.5 py-1.5 text-ui-caption text-ink-2">
                    批注：{entry.note}
                  </p>
                )}

                {entry.tags.length > 0 && (
                  <div className="flex flex-wrap gap-1">
                    {entry.tags.slice(0, 4).map((t) => <span key={t} className="chip text-[10px]">#{t}</span>)}
                  </div>
                )}

                <div className="mt-auto flex flex-wrap items-center gap-1.5 border-t border-line-soft pt-2.5 text-[11px]">
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void restoreOne(entry)}
                    className="rounded-md bg-accent px-2 py-0.5 font-medium text-white hover:opacity-90 disabled:opacity-50"
                  >
                    放回
                  </button>
                  {hasAct("promote_must_read") && (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void reclassifyOne(entry, "must_read")}
                      className="rounded-md border border-rose-400/40 bg-rose-500/10 px-2 py-0.5 font-medium text-rose-700 hover:bg-rose-500/20 dark:text-rose-300"
                    >
                      必读
                    </button>
                  )}
                  {hasAct("promote_useful") && (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void reclassifyOne(entry, "useful")}
                      className="rounded-md border border-emerald-400/40 bg-emerald-500/10 px-2 py-0.5 font-medium text-emerald-700 hover:bg-emerald-500/20 dark:text-emerald-300"
                    >
                      有用
                    </button>
                  )}
                  {hasAct("toggle_noise") && (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void reclassifyOne(entry, entry.reason === "noise" ? "neutral" : "noise")}
                      className="rounded-md border border-line bg-bg px-2 py-0.5 text-ink-2 hover:border-accent hover:text-accent"
                    >
                      切{entry.reason === "noise" ? "一般" : "噪声"}
                    </button>
                  )}
                  {hasAct("preview") && (
                    <button
                      type="button"
                      onClick={() => setPreviewEntry(entry)}
                      className="rounded px-1.5 py-0.5 font-medium text-accent hover:bg-accent/10"
                    >
                      预览
                    </button>
                  )}
                  {hasAct("view_clip") && (
                    <button
                      type="button"
                      onClick={() => void openClipSnapshot(entry)}
                      className="rounded px-1.5 py-0.5 font-medium text-accent hover:bg-accent/10"
                    >
                      看快照
                    </button>
                  )}
                  {hasAct("export_md") && (
                    <button
                      type="button"
                      onClick={() => void exportProjectMd(entry)}
                      className="rounded px-1.5 py-0.5 text-ink-2 hover:text-accent"
                    >
                      导出.md
                    </button>
                  )}
                  {hasAct("edit_note") && (
                    <QuickNotePopover
                      note={entry.note ?? null}
                      triggerLabel={entry.note ? "✎ 改批注" : "✎ 批注"}
                      onSave={(nextNote) => saveEntryNote(entry, nextNote)}
                    />
                  )}
                  {hasAct("attach_project") && (
                    <ProjectAttachButton
                      itemKey={projectItemKey}
                      itemKind={entry.entityType === "bookmark" ? "paper" : entry.entityType}
                      title={entry.title}
                      url={entry.url ?? "/archive"}
                      sourceName={entry.sourceName ?? entry.entityType}
                    />
                  )}
                  {hasAct("purge") && (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void purgeOne(entry)}
                      className="ml-auto text-ink-4 hover:text-hot disabled:opacity-50"
                    >
                      彻底删除
                    </button>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      )}

      <LoadMoreBar
        loaded={data.items.length}
        total={Math.max(data.total, data.items.length)}
        hasMore={data.hasMore}
        loading={loadingMore}
        stepLabel={`加载更多 (+${ARCHIVE_PAGE_SIZE})`}
        onLoadMore={() => void fetchArchive({ offset: data.items.length, append: true })}
        onLoadAll={() => void fetchArchive({ offset: data.items.length, limit: 200, append: true })}
      />

      {/* QuickPeekDrawer for archived papers & bookmarks */}
      <QuickPeekDrawer
        item={previewEntry ? toPreviewSummary(previewEntry) : null}
        onClose={() => setPreviewEntry(null)}
        hasPrev={false}
        hasNext={false}
        onPrev={() => {}}
        onNext={() => {}}
      />

      {/* Clip Markdown Snapshot Reader Modal */}
      {clipModal && (
        <div
          className="fixed inset-0 z-50 flex items-end justify-center bg-black/50 sm:items-center sm:p-4"
          onClick={() => setClipModal(null)}
        >
          <div
            onTouchStart={modalTouch.onTouchStart}
            onTouchEnd={modalTouch.onTouchEnd}
            className="flex max-h-[90dvh] w-full max-w-3xl flex-col overflow-hidden rounded-t-2xl border border-line bg-surface shadow-xl sm:max-h-[85vh] sm:rounded-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-3 border-b border-line-soft px-5 py-3.5">
              <div className="min-w-0">
                <h3 className="line-clamp-2 text-ui-heading-sm font-semibold text-ink">{clipModal.entry.title}</h3>
                <div className="mt-0.5 text-ui-caption text-ink-4">{clipModal.entry.sourceName}</div>
              </div>
              <div className="flex shrink-0 items-center gap-2 text-ui-caption">
                {clipModal.contentMd && (
                  <button
                    type="button"
                    onClick={() => void copyText(clipModal.contentMd!).then((ok) => setNotice(ok ? "已复制剪藏 Markdown。" : "复制失败。"))}
                    className="rounded-md border border-line px-2.5 py-1.5 text-ink-2 hover:border-accent"
                  >
                    复制 MD
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setClipModal(null)}
                  className="hidden rounded-md border border-line px-3 py-1.5 text-ink-2 hover:text-ink sm:inline-flex"
                >
                  关闭
                </button>
              </div>
            </div>
            <div className="flex-1 overflow-y-auto px-5 py-4">
              {clipModal.loading ? (
                <p className="text-ui-label text-ink-4">正在读取剪藏正文快照…</p>
              ) : (
                <MarkdownPreview content={clipModal.contentMd ?? ""} variant="article" />
              )}
            </div>
            <div className="flex items-center justify-end border-t border-line-soft bg-bg-sunk/60 px-4 pb-[max(12px,env(safe-area-inset-bottom))] pt-2.5 sm:hidden">
              <button
                type="button"
                onClick={() => setClipModal(null)}
                className="inline-flex min-h-10 items-center rounded-lg bg-ink px-5 py-1.5 text-ui-caption font-semibold text-bg active:opacity-85"
              >
                ✕ 关闭阅读
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
