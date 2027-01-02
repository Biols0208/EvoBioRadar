// EvoBioRadar V9.20 /hot: zero-LLM-token, keyword-filtered life-science hot feed (Scheme A + B),
// with in-app formatted reader drawer, hide read / hide annotated, and catch-up / scroll-past auto-read.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useLoaderData, type MetaFunction } from "react-router";
import { cachedPage, loadOr404 } from "../lib/api.server";
import { readRaw, writeRaw } from "../lib/browser-storage";
import { copyText } from "../lib/clipboard";
import { useDrawerMobileErgonomics } from "../lib/drawer-mobile";
import { invalidatePageReuse, pageReuse } from "../lib/page-reuse";
import { PhoneBar } from "../components/shell/PhoneBar";
import { navUp } from "../components/shell/nav";
import type { Screen } from "../components/shell/screens";
import { L, localeOf, translator } from "../lib/i18n";
import { breadcrumbLd, pageMeta } from "../lib/seo";
import { SafeThumb } from "../components/ui/ScholarlyMicroCharts";
import { ProjectAttachButton } from "../components/ui/ProjectAttachButton";
import { QuickNotePopover } from "../components/ui/QuickNotePopover";
import { IconBookmark } from "../components/icons";
import { toggleStar, useStarred } from "../lib/local-state";
import type {
  ContentKind,
  FeedbackLabel,
  HotItemContentResponse,
  HotNewsEntry,
  HotNewsFeedItem,
  HotNewsResponse,
} from "../../../../modules/evobio/shared/types";
import { MarkdownPreview } from "../../../../modules/evobio/web/MarkdownPreview";
import { LoadMoreBar } from "../../../../modules/evobio/web/PaginationBar";

const HOT_PAGE_SIZE = 60;
const HOT_READ_MAX = 3000;
const HOT_READ_KEY = "evobio-hot-read-items-v1";
const HOT_HIDE_READ_KEY = "evobio-hot-hide-read-v1";
const HOT_HIDE_ANNOTATED_KEY = "evobio-hot-hide-annotated-v1";
const HOT_SCROLL_READ_KEY = "evobio-hot-scroll-read-v1";
const HOT_CLICK_MODE_KEY = "evobio-hot-click-mode-v1";

function safeWriteLs(key: string, value: string): void {
  writeRaw(key, value);
}

function safeReadLs(key: string): string | null {
  return readRaw(key);
}

export const { clientLoader, shouldRevalidate } = pageReuse<typeof loader>();

const HOT_KIND_META: Record<ContentKind, { label: string; cls: string }> = {
  paper: { label: "期刊论文", cls: "border-emerald-500/35 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300" },
  preprint: { label: "预印本", cls: "border-teal-500/35 bg-teal-500/10 text-teal-700 dark:text-teal-300" },
  software: { label: "生信软件", cls: "border-violet-500/35 bg-violet-500/10 text-violet-700 dark:text-violet-300" },
  news: { label: "科研新闻", cls: "border-amber-500/35 bg-amber-500/10 text-amber-700 dark:text-amber-300" },
  blog: { label: "博客观点", cls: "border-sky-500/35 bg-sky-500/10 text-sky-700 dark:text-sky-300" },
};

function hotKindOf(it: HotNewsEntry): ContentKind {
  return it.contentKind ?? (it.feedId.includes("scholar") || it.feedId === "sciencenet-life-paper" ? "paper" : it.feedId.includes("blog") ? "blog" : "news");
}

const HOT_FB_OPTIONS: Array<{ key: FeedbackLabel; label: string; activeCls: string }> = [
  { key: "must_read", label: "必读", activeCls: "bg-rose-500/20 font-medium text-rose-700 dark:text-rose-300" },
  { key: "useful", label: "有用", activeCls: "bg-emerald-500/20 font-medium text-emerald-700 dark:text-emerald-300" },
  { key: "neutral", label: "一般", activeCls: "bg-blue-500/20 font-medium text-blue-700 dark:text-blue-300" },
  { key: "noise", label: "噪声", activeCls: "bg-slate-500/25 font-medium text-slate-700 dark:text-slate-300" },
];

const HOT_FB_VISUAL: Record<FeedbackLabel, { text: string; badgeCls: string; borderCls: string }> = {
  must_read: {
    text: "★ 已标·必读",
    badgeCls: "border border-rose-500/40 bg-rose-500/15 font-semibold text-rose-700 dark:text-rose-300",
    borderCls: "border-l-[3px] border-l-rose-500 bg-rose-500/[0.025]",
  },
  useful: {
    text: "✓ 已标·有用",
    badgeCls: "border border-emerald-500/40 bg-emerald-500/15 font-semibold text-emerald-700 dark:text-emerald-300",
    borderCls: "border-l-[3px] border-l-emerald-500 bg-emerald-500/[0.025]",
  },
  neutral: {
    text: "• 已标·一般",
    badgeCls: "border border-blue-400/40 bg-blue-500/15 font-medium text-blue-700 dark:text-blue-300",
    borderCls: "border-l-[3px] border-l-blue-400 bg-blue-500/[0.02]",
  },
  noise: {
    text: "× 已标·噪声",
    badgeCls: "border border-slate-400/40 bg-slate-500/15 font-medium text-slate-600 dark:text-slate-300",
    borderCls: "border-l-[3px] border-l-slate-400 opacity-75",
  },
};

function hotItemBookmarkId(it: HotNewsEntry): string {
  return `hot-item:${it.id.replace(/[^A-Za-z0-9._:-]+/g, "").slice(0, 88)}`;
}

export const handle: Screen = { tab: navUp("/hot").tab, name: L("热点", "Trending") };
export { pageHeaders as headers } from "../lib/api.server";

const EMPTY_HOT_RESPONSE: HotNewsResponse = {
  updatedAt: null,
  counts: { total: 0, zh: 0, en: 0, custom: 0 },
  feeds: [],
  items: [],
};

export async function loader({ request }: { request: Request }) {
  const upstream = new Headers();
  try {
    const data = await loadOr404<HotNewsResponse>(`/api/site/evobio/hot-news?limit=${HOT_PAGE_SIZE}&offset=0`, {
      responseHeaders: upstream,
      signal: request.signal,
    });
    return cachedPage(30, { ...data, loadError: null as string | null }, upstream);
  } catch (err) {
    if (err instanceof Response) throw err;
    return cachedPage(0, {
      ...EMPTY_HOT_RESPONSE,
      loadError: "热点列表加载失败，请确认服务器数据库迁移已完成并检查 api 日志。" as string | null,
    });
  }
}

export const meta: MetaFunction = ({ location }) => {
  const locale = localeOf(location.pathname);
  const t = translator(locale);
  return pageMeta({
    locale,
    title: t("生命科学热点", "Life Science Hot News"),
    description: t("汇聚生命科学与进化基因组学最新学术快讯、高分提醒与社区动态。", "Live life-science and evolutionary genomics research alerts and community updates."),
    path: "/hot",
    jsonLd: breadcrumbLd([{ name: t("生命科学热点", "Life Science Hot News"), path: "/hot" }], locale),
  });
};

const FILTER_MODE_LABEL: Record<HotNewsFeedItem["filterMode"], string> = {
  keyword: "关键词过滤",
  light: "轻度去噪",
  all: "全部显示",
};

export default function HotPage() {
  const initial = useLoaderData<typeof loader>();
  const [items, setItems] = useState<HotNewsEntry[]>(initial.items);
  const [feeds, setFeeds] = useState<HotNewsFeedItem[]>(initial.feeds);
  const [counts, setCounts] = useState(initial.counts);
  const [total, setTotal] = useState<number>(initial.total ?? initial.counts.total);
  const [hasMore, setHasMore] = useState<boolean>(Boolean(initial.hasMore));
  const [loadingMore, setLoadingMore] = useState(false);
  const [updatedAt, setUpdatedAt] = useState(initial.updatedAt);

  const [tab, setTab] = useState<"all" | "zh" | "en" | "custom">("all");
  const [kindFilter, setKindFilter] = useState<"all" | "academic" | "news" | "blog">("all");
  const [feedFilter, setFeedFilter] = useState<string>("all");
  const [searchQ, setSearchQ] = useState("");
  const [panelOpen, setPanelOpen] = useState(false);

  const [newName, setNewName] = useState("");
  const [newUrl, setNewUrl] = useState("");
  const [newLang, setNewLang] = useState<"zh" | "en">("zh");
  const [newMode, setNewMode] = useState<"keyword" | "light" | "all">("light");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(
    (initial as HotNewsResponse & { loadError?: string | null }).loadError ?? null,
  );
  const [hideAnnotatedHot, setHideAnnotatedHot] = useState(false);
  const [hideReadHot, setHideReadHot] = useState(false);
  const [autoReadOnScroll, setAutoReadOnScroll] = useState(true);
  const [clickMode, setClickMode] = useState<"reader" | "external">("reader");
  const [readIds, setReadIds] = useState<Set<string>>(() => new Set());
  const [sessionJustReadIds, setSessionJustReadIds] = useState<Set<string>>(() => new Set());
  const [lastAutoReadBatch, setLastAutoReadBatch] = useState<{ ids: string[]; label: string } | null>(null);
  const [showArchivedHot, setShowArchivedHot] = useState(false);
  const [noteOpenId, setNoteOpenId] = useState<string | null>(null);
  const [noteDraft, setNoteDraft] = useState("");
  const [lastArchivedHot, setLastArchivedHot] = useState<{ item: HotNewsEntry; prevLabel: FeedbackLabel | null } | null>(null);

  // In-app formatted reader drawer states
  const [readerHotId, setReaderHotId] = useState<string | null>(null);
  const [feedsMobileExpanded, setFeedsMobileExpanded] = useState(false);
  const [readerData, setReaderData] = useState<HotItemContentResponse | null>(null);
  const [readerLoading, setReaderLoading] = useState(false);
  const [readerError, setReaderError] = useState<string | null>(null);
  const hotContentCacheRef = useRef<Map<string, HotItemContentResponse>>(new Map());
  const readIdsRef = useRef<Set<string>>(readIds);
  const listRef = useRef<HTMLUListElement | null>(null);
  const lastScrollYRef = useRef(0);
  const isScrollingDownRef = useRef(false);

  useEffect(() => {
    readIdsRef.current = readIds;
  }, [readIds]);

  // Hydrate persisted read & filter preferences safely on client mount (avoids SSR hydration mismatch)
  useEffect(() => {
    const rawRead = safeReadLs(HOT_READ_KEY);
    if (rawRead) {
      try {
        const parsed = JSON.parse(rawRead);
        if (Array.isArray(parsed)) {
          const next = new Set(parsed.filter((x): x is string => typeof x === "string").slice(-HOT_READ_MAX));
          readIdsRef.current = next;
          setReadIds(next);
        }
      } catch {
        // Ignore corrupted read history.
      }
    }
    const rawHideRead = safeReadLs(HOT_HIDE_READ_KEY);
    if (rawHideRead === "1") setHideReadHot(true);
    const rawHideAnn = safeReadLs(HOT_HIDE_ANNOTATED_KEY);
    if (rawHideAnn === "1") setHideAnnotatedHot(true);
    const rawScroll = safeReadLs(HOT_SCROLL_READ_KEY);
    if (rawScroll === "0") setAutoReadOnScroll(false);
    const rawMode = safeReadLs(HOT_CLICK_MODE_KEY);
    if (rawMode === "external" || rawMode === "reader") setClickMode(rawMode);
  }, []);

  const persistReadSet = useCallback((next: Set<string>) => {
    const arr = [...next];
    const trimmed = arr.length > HOT_READ_MAX ? arr.slice(arr.length - HOT_READ_MAX) : arr;
    const finalSet = trimmed.length === arr.length ? next : new Set(trimmed);
    readIdsRef.current = finalSet;
    setReadIds(finalSet);
    safeWriteLs(HOT_READ_KEY, JSON.stringify(trimmed));
  }, []);

  const addReadIds = useCallback((ids: string[], opts?: { keepInSession?: boolean }): string[] => {
    const current = readIdsRef.current;
    const newly: string[] = [];
    for (const id of ids) {
      if (id && !current.has(id) && !newly.includes(id)) newly.push(id);
    }
    if (newly.length === 0) return [];
    const next = new Set(current);
    for (const id of newly) next.add(id);
    persistReadSet(next);
    if (opts?.keepInSession !== false) {
      setSessionJustReadIds((prev) => {
        const s = new Set(prev);
        for (const id of newly) s.add(id);
        return s;
      });
    }
    return newly;
  }, [persistReadSet]);

  const unmarkReadId = useCallback((id: string) => {
    const next = new Set(readIdsRef.current);
    if (!next.delete(id)) return;
    persistReadSet(next);
    setSessionJustReadIds((prev) => {
      if (!prev.has(id)) return prev;
      const s = new Set(prev);
      s.delete(id);
      return s;
    });
  }, [persistReadSet]);

  const undoAutoReadBatch = useCallback(() => {
    if (!lastAutoReadBatch) return;
    const removeSet = new Set(lastAutoReadBatch.ids);
    const next = new Set(readIdsRef.current);
    for (const id of removeSet) next.delete(id);
    persistReadSet(next);
    setSessionJustReadIds((prev) => {
      const s = new Set(prev);
      for (const id of removeSet) s.delete(id);
      return s;
    });
    setLastAutoReadBatch(null);
  }, [lastAutoReadBatch, persistReadSet]);

  const saveHotFeedback = async (it: HotNewsEntry, label: FeedbackLabel | null, note?: string | null): Promise<boolean> => {
    const prevLabel = it.feedbackLabel ?? null;
    const prevNote = it.feedbackNote ?? null;
    const nextNote = note !== undefined ? (note && note.trim() ? note.trim() : null) : prevNote;
    setItems((prev) => prev.map((x) => (x.id === it.id ? { ...x, feedbackLabel: label, feedbackNote: nextNote } : x)));
    invalidatePageReuse("/hot");
    if (label === "must_read" && !starredIds.has(hotItemBookmarkId(it))) {
      toggleHotStar(it);
    }
    if ((label === "neutral" || label === "noise") && !showArchivedHot) {
      setLastArchivedHot({ item: it, prevLabel });
    }
    try {
      const res = await fetch(`/api/site/evobio/hot-news/items/${encodeURIComponent(it.id)}/feedback`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ label, ...(note !== undefined ? { note: nextNote } : {}) }),
      });
      if (!res.ok) {
        setItems((prev) => prev.map((x) => (x.id === it.id ? { ...x, feedbackLabel: prevLabel, feedbackNote: prevNote } : x)));
        setMsg(`标注保存失败（HTTP ${res.status}）`);
        return false;
      }
      if (note !== undefined) {
        setNoteOpenId(null);
        setMsg("已保存热点批注。");
      }
      return true;
    } catch {
      setItems((prev) => prev.map((x) => (x.id === it.id ? { ...x, feedbackLabel: prevLabel, feedbackNote: prevNote } : x)));
      setMsg("网络异常，标注保存失败。");
      return false;
    }
  };

  const archivedHotCount = useMemo(
    () => items.filter((it) => it.feedbackLabel === "neutral" || it.feedbackLabel === "noise").length,
    [items],
  );

  const customFeedIds = useMemo(() => new Set(feeds.filter((f) => f.isCustom).map((f) => f.id)), [feeds]);
  const enabledCount = useMemo(() => feeds.filter((f) => f.enabled).length, [feeds]);
  const customFeeds = useMemo(() => feeds.filter((f) => f.isCustom), [feeds]);
  const starred = useStarred();
  const starredIds = useMemo(() => new Set(starred.map((s) => s.id)), [starred]);

  const toggleHotStar = (it: HotNewsEntry) => {
    const id = hotItemBookmarkId(it);
    const wasStarred = starredIds.has(id);
    toggleStar({
      id,
      title: it.title,
      summary: [it.summary, `原文：${it.url}`].filter(Boolean).join("\n"),
      sourceName: it.feedName,
      publishedAt: it.publishedAt,
      score: null,
      aiSelected: false,
    });
    if (!wasStarred) {
      const tags = it.feedId === "email-google-scholar"
        ? ["Google Scholar", ...it.matchedTags.slice(0, 2)]
        : ["热点", it.feedName.slice(0, 24)];
      void fetch(`/api/site/evobio/bookmarks/${encodeURIComponent(id)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ tags }),
      }).catch(() => {});
      setMsg(`已收藏《${it.title.slice(0, 48)}》，可在「收藏」看板查看、批注与导出引用。`);
    }
  };

  const reloadHot = async (): Promise<boolean> => {
    invalidatePageReuse("/hot");
    try {
      const res = await fetch(`/api/site/evobio/hot-news?limit=${Math.max(HOT_PAGE_SIZE, items.length)}&offset=0`, { headers: { Accept: "application/json" } });
      if (!res.ok) {
        setLoadError(`热点列表读取失败（HTTP ${res.status}），请确认已同步最新迁移并重启 setup/api。`);
        return false;
      }
      const json = (await res.json()) as HotNewsResponse;
      setItems(json.items);
      setFeeds(json.feeds);
      setCounts(json.counts);
      setTotal(json.total ?? json.counts.total);
      setHasMore(Boolean(json.hasMore));
      setUpdatedAt(json.updatedAt);
      setLoadError(null);
      return true;
    } catch {
      setLoadError("热点列表读取失败（网络异常），请检查服务器状态后重试。");
      return false;
    }
  };

  const loadMoreHot = async (batch = HOT_PAGE_SIZE) => {
    setLoadingMore(true);
    try {
      const res = await fetch(`/api/site/evobio/hot-news?limit=${batch}&offset=${items.length}`, { headers: { Accept: "application/json" } });
      if (!res.ok) return;
      const json = (await res.json()) as HotNewsResponse;
      setItems((prev) => {
        const seen = new Set(prev.map((x) => x.id));
        return [...prev, ...json.items.filter((x) => !seen.has(x.id))];
      });
      setFeeds(json.feeds);
      setCounts(json.counts);
      setTotal(json.total ?? json.counts.total);
      setHasMore(Boolean(json.hasMore));
      setUpdatedAt(json.updatedAt);
    } finally {
      setLoadingMore(false);
    }
  };

  const refreshNow = async () => {
    setBusy(true);
    setMsg("正在抓取并按关键词过滤热点 RSS（0 Token）...");
    try {
      const res = await fetch("/api/site/evobio/hot-news/refresh", { method: "POST" });
      if (!res.ok) {
        setMsg(`刷新失败（HTTP ${res.status}）`);
        return;
      }
      const out = (await res.json()) as { fetchedFeeds: number; keptItems: number; errors: Array<{ feedId: string; error: string }> };
      const reloaded = await reloadHot();
      const reloadSuffix = reloaded ? "" : "（但列表重新加载失败，请查看上方错误提示）";
      setMsg(
        (out.errors.length > 0
          ? `已抓取 ${out.fetchedFeeds} 个源，保留 ${out.keptItems} 条；${out.errors.length} 个源暂不可达（${out.errors[0]!.feedId}: ${out.errors[0]!.error}）。`
          : `刷新完成：抓取 ${out.fetchedFeeds} 个源，过滤保留 ${out.keptItems} 条生命科学热点。`)
        + reloadSuffix,
      );
    } catch {
      setMsg("网络异常，请稍后重试。");
    } finally {
      setBusy(false);
    }
  };

  const addFeed = async () => {
    if (!newName.trim() || !newUrl.trim()) {
      setMsg("请填写热点源名称和 RSS 链接。");
      return;
    }
    setBusy(true);
    setMsg(null);
    try {
      const res = await fetch("/api/site/evobio/hot-news/feeds", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: newName.trim(), url: newUrl.trim(), lang: newLang, filterMode: newMode }),
      });
      const out = (await res.json()) as {
        ok: boolean;
        keptItems?: number;
        parsedCount?: number;
        format?: "rss" | "json_feed" | "sitemap" | "html" | "none";
        discoveredFeedUrl?: string;
        error?: string;
      };
      if (!res.ok || !out.ok) {
        setMsg(out.error ?? `添加失败（HTTP ${res.status}）`);
        return;
      }
      setNewName("");
      setNewUrl("");
      await reloadHot();
      const fmtLabel =
        out.format === "rss"
          ? "RSS/Atom"
          : out.format === "json_feed"
            ? "JSON Feed"
            : out.format === "sitemap"
              ? "Sitemap"
              : out.format === "html"
                ? "静态博客 HTML"
                : "";
      const autoNote = out.discoveredFeedUrl ? `（已自动识别：${out.discoveredFeedUrl}）` : "";
      const fmtNote = fmtLabel ? ` [${fmtLabel}]` : "";
      const parsedNote = typeof out.parsedCount === "number" && out.parsedCount > (out.keptItems ?? 0)
        ? `（共解析 ${out.parsedCount} 条，过滤保留 ${out.keptItems ?? 0} 条）`
        : "";
      setMsg(
        out.error
          ? `已添加该源${fmtNote}${autoNote}，但首次抓取提示：${out.error}`
          : `已添加并抓取到 ${out.keptItems ?? 0} 条热点${parsedNote}${fmtNote}${autoNote}。`,
      );
    } catch {
      setMsg("网络异常，请稍后重试。");
    } finally {
      setBusy(false);
    }
  };

  const toggleFeed = async (feed: HotNewsFeedItem) => {
    setBusy(true);
    const nextEnabled = !feed.enabled;
    try {
      const res = await fetch(`/api/site/evobio/hot-news/feeds/${encodeURIComponent(feed.id)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ enabled: nextEnabled }),
      });
      if (res.ok) {
        if (!nextEnabled && feedFilter === feed.id) setFeedFilter("all");
        await reloadHot();
        setMsg(
          nextEnabled
            ? `已开启「${feed.name}」接收与展示（同步生效于精选首页热点区）。`
            : `已关闭「${feed.name}」，该源内容已从热点页与精选首页隐藏。`,
        );
      }
    } finally {
      setBusy(false);
    }
  };

  const removeFeed = async (feed: HotNewsFeedItem) => {
    setBusy(true);
    try {
      const res = await fetch(`/api/site/evobio/hot-news/feeds/${encodeURIComponent(feed.id)}`, { method: "DELETE" });
      if (res.ok) {
        await reloadHot();
        setMsg(`已移除自定义热点源「${feed.name}」。`);
      }
    } finally {
      setBusy(false);
    }
  };

  const kindCounts = useMemo(() => {
    let academic = 0;
    let news = 0;
    let blog = 0;
    for (const it of items) {
      const k = hotKindOf(it);
      if (k === "paper" || k === "preprint") academic++;
      else if (k === "blog") blog++;
      else news++;
    }
    return { academic, news, blog };
  }, [items]);

  const unreadActiveCount = useMemo(
    () => items.filter((it) => it.feedbackLabel !== "neutral" && it.feedbackLabel !== "noise" && !readIds.has(it.id)).length,
    [items, readIds],
  );

  const visibleItems = useMemo(() => {
    const q = searchQ.trim().toLowerCase();
    return items.filter((it) => {
      const isArchived = it.feedbackLabel === "neutral" || it.feedbackLabel === "noise";
      if (showArchivedHot) {
        if (!isArchived) return false;
      } else {
        if (isArchived) return false;
        if (hideAnnotatedHot && it.feedbackLabel) return false;
        if (hideReadHot && readIds.has(it.id) && !sessionJustReadIds.has(it.id)) return false;
      }
      const k = hotKindOf(it);
      if (kindFilter === "academic" && k !== "paper" && k !== "preprint") return false;
      if (kindFilter === "news" && k !== "news" && k !== "software") return false;
      if (kindFilter === "blog" && k !== "blog") return false;
      if (tab === "zh" && it.lang !== "zh") return false;
      if (tab === "en" && it.lang !== "en") return false;
      if (tab === "custom" && !customFeedIds.has(it.feedId)) return false;
      if (feedFilter !== "all" && it.feedId !== feedFilter) return false;
      if (q) {
        const hay = `${it.titleZh ?? ""} ${it.title} ${it.summary ?? ""} ${it.feedbackNote ?? ""} ${it.feedName} ${it.matchedTags.join(" ")}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [items, tab, kindFilter, feedFilter, searchQ, customFeedIds, hideAnnotatedHot, hideReadHot, readIds, sessionJustReadIds, showArchivedHot]);

  const unreadVisibleCount = useMemo(
    () => visibleItems.filter((it) => !readIds.has(it.id)).length,
    [visibleItems, readIds],
  );

  const markReadUpToIndex = useCallback((idx: number, showUndoForSkipped = true) => {
    if (idx < 0 || showArchivedHot) return;
    const ids = visibleItems.slice(0, idx + 1).map((x) => x.id);
    const newly = addReadIds(ids, { keepInSession: true });
    if (showUndoForSkipped && idx > 0 && newly.length >= 2) {
      setLastAutoReadBatch({
        ids: newly,
        label: `已将本条及上方略过的 ${newly.length - 1} 条热点标为已读（共 ${newly.length} 条）`,
      });
    }
  }, [visibleItems, showArchivedHot, addReadIds]);

  const markAllVisibleRead = useCallback(() => {
    const ids = visibleItems.filter((x) => !readIdsRef.current.has(x.id)).map((x) => x.id);
    if (ids.length === 0) return;
    const newly = addReadIds(ids, { keepInSession: false });
    if (newly.length > 0) {
      setLastAutoReadBatch({
        ids: newly,
        label: `已将当前列表中的 ${newly.length} 条热点全部标为已读`,
      });
    }
  }, [visibleItems, addReadIds]);

  const clearSessionJustRead = useCallback(() => {
    setSessionJustReadIds((prev) => (prev.size === 0 ? prev : new Set()));
  }, []);

  // Scroll-past auto-read: mark cards scrolled above the viewport while scrolling down (no scroll jump).
  useEffect(() => {
    if (typeof window === "undefined") return;
    lastScrollYRef.current = window.scrollY;
    const onScroll = () => {
      const y = window.scrollY;
      isScrollingDownRef.current = y > lastScrollYRef.current + 2;
      lastScrollYRef.current = y;
    };
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, []);

  const visibleIdsKey = useMemo(
    () => visibleItems.map((it) => it.id).join(","),
    [visibleItems],
  );

  useEffect(() => {
    if (!autoReadOnScroll || showArchivedHot || readerHotId) return;
    const root = listRef.current;
    if (!root || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver((entries) => {
      if (!isScrollingDownRef.current) return;
      const passed: string[] = [];
      for (const entry of entries) {
        if (!entry.isIntersecting && entry.boundingClientRect.bottom < 0) {
          const id = (entry.target as HTMLElement).dataset.hotId;
          if (id && !readIdsRef.current.has(id)) passed.push(id);
        }
      }
      if (passed.length > 0) addReadIds(passed, { keepInSession: true });
    }, { threshold: 0 });
    for (const el of root.querySelectorAll("li[data-hot-id]")) {
      observer.observe(el);
    }
    return () => observer.disconnect();
  }, [autoReadOnScroll, showArchivedHot, readerHotId, visibleIdsKey, addReadIds]);

  const openHotReader = useCallback(async (it: HotNewsEntry, idx?: number, forceRefresh = false) => {
    if (typeof idx === "number") {
      markReadUpToIndex(idx, true);
    } else {
      addReadIds([it.id], { keepInSession: true });
    }
    setReaderHotId(it.id);
    setReaderError(null);
    if (!forceRefresh && hotContentCacheRef.current.has(it.id)) {
      setReaderData(hotContentCacheRef.current.get(it.id)!);
      setReaderLoading(false);
      return;
    }
    setReaderData(null);
    setReaderLoading(true);
    try {
      const qs = forceRefresh ? "?refresh=1" : "";
      const res = await fetch(`/api/site/evobio/hot-news/items/${encodeURIComponent(it.id)}/content${qs}`, {
        headers: { Accept: "application/json" },
      });
      const json = (await res.json()) as HotItemContentResponse;
      if (!res.ok || !json.ok) {
        setReaderError(json.error ?? `正文读取失败（HTTP ${res.status}）`);
        return;
      }
      hotContentCacheRef.current.set(it.id, json);
      setReaderData(json);
      if (json.sourceType === "article" || json.sourceType === "scholarly_meta" || json.sourceType === "cached") {
        setItems((prev) => prev.map((x) => (x.id === it.id ? { ...x, hasContent: true } : x)));
      }
    } catch {
      setReaderError("网络异常，暂无法读取站内正文，请重试或点击右上角「原文 ↗」。");
    } finally {
      setReaderLoading(false);
    }
  }, [markReadUpToIndex, addReadIds]);

  const readerIndex = useMemo(
    () => (readerHotId ? visibleItems.findIndex((x) => x.id === readerHotId) : -1),
    [readerHotId, visibleItems],
  );
  const readerHot = readerIndex >= 0
    ? visibleItems[readerIndex]!
    : (readerHotId ? items.find((x) => x.id === readerHotId) ?? null : null);

  const closeHotReader = useCallback(() => setReaderHotId(null), []);
  const hotDrawerTouch = useDrawerMobileErgonomics(Boolean(readerHotId), closeHotReader);

  useEffect(() => {
    if (!lastArchivedHot) return;
    const timer = setTimeout(() => setLastArchivedHot(null), 6500);
    return () => clearTimeout(timer);
  }, [lastArchivedHot]);

  return (
    <div className="space-y-4 pb-12">
      <PhoneBar back={{ to: "/", label: L("精选", "Top Picks") }} title="生命科学热点" />
      <header className="flex flex-wrap items-start justify-between gap-3 pt-2">
        <div>
          <h1 data-page-title="" className="text-ui-heading-lg font-semibold text-ink">
            生命科学科研热点
          </h1>
          <p className="mt-1 text-ui-label text-ink-3">
            零 Token · 仅按领域关键词简单过滤直出（科学网中文生命科学 + 进化/基因组英文资讯 + 可扩展自定义 RSS），不占用大模型额度。
          </p>
          {updatedAt && (
            <p className="num mt-0.5 text-ui-caption text-ink-4">
              最近同步：{updatedAt.slice(0, 16).replace("T", " ")} UTC · 每 4 小时自动更新
            </p>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-2 text-ui-caption">
          <button
            type="button"
            disabled={busy}
            onClick={() => void refreshNow()}
            className="rounded-full bg-accent px-3 py-1.5 font-medium text-white hover:opacity-90 disabled:opacity-50"
          >
            {busy ? "同步中..." : "立即刷新热点"}
          </button>
          <button
            type="button"
            onClick={() => setPanelOpen((v) => !v)}
            className={`rounded-full border px-3 py-1.5 font-medium transition-colors ${panelOpen ? "border-accent bg-accent/10 text-accent" : "border-line bg-surface text-ink-2 hover:text-ink"}`}
          >
            + 添加自定义热点 RSS {panelOpen ? "▴" : "▾"}
          </button>
        </div>
      </header>

      {loadError && (
        <div role="alert" className="flex items-center justify-between gap-2 rounded-tile border border-rose-500/40 bg-rose-500/[0.08] px-3.5 py-2 text-ui-caption text-rose-700 dark:text-rose-300">
          <span>{loadError}</span>
          <button type="button" onClick={() => void reloadHot()} className="shrink-0 font-medium underline hover:opacity-80">重试</button>
        </div>
      )}

      {msg && (
        <div role="status" className="flex items-center justify-between gap-2 rounded-tile border border-line bg-surface px-3.5 py-2 text-ui-caption text-ink-2">
          <span>{msg}</span>
          <button type="button" onClick={() => setMsg(null)} className="text-ink-4 hover:text-ink" aria-label="关闭">×</button>
        </div>
      )}

      {feeds.length > 0 && (
        <section aria-label="已订阅热点源" className="space-y-2.5 rounded-xl border border-line bg-surface p-3.5 text-ui-caption">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="font-semibold text-ink">
              已订阅热点源（开启 <span className="num text-accent">{enabledCount}</span> / 共 <span className="num">{feeds.length}</span>）
            </h2>
            <button
              type="button"
              onClick={() => setFeedsMobileExpanded((v) => !v)}
              className="rounded-full border border-line bg-bg px-2.5 py-0.5 text-[11px] font-medium text-ink-2 sm:hidden"
            >
              {feedsMobileExpanded ? "收起开关面板 ▴" : "管理信源开关 ▾"}
            </button>
            <span className="hidden text-ink-4 sm:inline">点击源名筛选，点击开关即可开启/关闭该源接收与展示（同步生效于精选首页热点区）</span>
          </div>
          {!feedsMobileExpanded && (
            <div className="flex items-center gap-1.5 overflow-x-auto pb-1 sm:hidden">
              <button
                type="button"
                onClick={() => setFeedFilter("all")}
                className={`shrink-0 rounded-full border px-2.5 py-1 text-[11px] font-medium ${
                  feedFilter === "all" ? "border-accent bg-accent text-white" : "border-line bg-bg text-ink-3"
                }`}
              >
                全部源
              </button>
              {feeds.filter((f) => f.enabled).map((f) => {
                const active = feedFilter === f.id;
                return (
                  <button
                    key={f.id}
                    type="button"
                    onClick={() => setFeedFilter(active ? "all" : f.id)}
                    className={`shrink-0 rounded-full border px-2.5 py-1 text-[11px] font-medium ${
                      active ? "border-accent bg-accent/15 text-accent" : "border-line-soft bg-bg-sunk/60 text-ink-2"
                    }`}
                  >
                    {f.name} <span className="num opacity-70">{f.itemCount}</span>
                  </button>
                );
              })}
            </div>
          )}
          <div className={`${feedsMobileExpanded ? "grid" : "hidden sm:grid"} gap-2 sm:grid-cols-2 lg:grid-cols-3`}>
            {feeds.map((f) => {
              const active = feedFilter === f.id;
              return (
                <div
                  key={f.id}
                  className={`flex items-center gap-2 rounded-lg border px-2.5 py-2 transition-colors ${
                    active
                      ? "border-accent bg-accent/10"
                      : f.enabled
                        ? "border-line-soft bg-bg-sunk/40 hover:border-line"
                        : "border-line-soft bg-bg-sunk/20 opacity-65"
                  }`}
                >
                  <span
                    className={`size-2 shrink-0 rounded-full ${
                      !f.enabled ? "bg-slate-400" : f.lastError ? "bg-rose-500" : f.lastOkAt ? "bg-emerald-500" : "bg-amber-400"
                    }`}
                    title={!f.enabled ? "已关闭" : f.lastError ? `抓取异常：${f.lastError}` : f.lastOkAt ? "同步正常" : "等待同步"}
                  />
                  <div className="min-w-0 flex-1">
                    <button
                      type="button"
                      disabled={!f.enabled && !active}
                      onClick={() => setFeedFilter(active ? "all" : f.id)}
                      className="block max-w-full truncate text-left font-medium text-ink hover:text-accent disabled:hover:text-ink"
                      title={f.name}
                    >
                      {f.name}
                    </button>
                    <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[11px] text-ink-4">
                      <span className="rounded bg-bg px-1 py-0 text-ink-3">{f.lang === "zh" ? "中" : "EN"}</span>
                      {f.url.startsWith("email://") && (
                        <span className="rounded border border-sky-400/35 bg-sky-500/10 px-1 py-0 text-sky-700 dark:text-sky-300">邮件</span>
                      )}
                      <span className="num">{f.itemCount} 条</span>
                      {f.enabled && f.lastError && (
                        <span className="truncate text-hot" title={f.lastError}>{f.lastError}</span>
                      )}
                    </div>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={f.enabled}
                    aria-label={`${f.enabled ? "关闭" : "开启"} ${f.name}`}
                    disabled={busy}
                    onClick={() => void toggleFeed(f)}
                    className={`inline-flex shrink-0 items-center rounded-full border px-2 py-0.5 text-[11px] font-medium transition-colors disabled:opacity-50 ${
                      f.enabled
                        ? "border-emerald-500/40 bg-emerald-500/15 text-emerald-700 hover:bg-emerald-500/25 dark:text-emerald-300"
                        : "border-line bg-bg text-ink-4 hover:border-accent hover:text-accent"
                    }`}
                  >
                    {f.enabled ? "开" : "关"}
                  </button>
                </div>
              );
            })}
          </div>
        </section>
      )}

      {panelOpen && (
        <section className="space-y-3 rounded-xl border border-line bg-surface p-4 text-ui-caption">
          <div className="space-y-2">
            <div className="font-semibold text-ink">添加自定义热点 RSS（也可在 .env 配置 EVOBIO_HOT_FEEDS=名称|URL）</div>
            <p className="rounded-lg bg-bg-sunk/60 px-2.5 py-1.5 text-ink-3">
              邮件订阅直连（支持生物通、Nature Briefing、Science、领研网邮件与各期刊 eTOC）：在 <code className="mono">.env</code> 配置 <code className="mono">EMAIL_HOT_IMAP_HOST</code>、<code className="mono">EMAIL_HOT_IMAP_USER</code>、<code className="mono">EMAIL_HOT_IMAP_PASS</code>（专用授权码，只读抓取、零 Token），后台 collector 会自动同步到本页。
            </p>
            <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-[1fr_1.5fr_auto_auto_auto]">
              <input
                type="text"
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
                placeholder="热点源名称（如 生物通）"
                className="rounded-lg border border-line bg-bg px-2.5 py-1.5 text-ink placeholder:text-ink-4"
              />
              <input
                type="url"
                value={newUrl}
                onChange={(e) => setNewUrl(e.target.value)}
                placeholder="RSS / Atom 或博客主页 URL（如 https://davetang.org/muse/，支持自动发现 RSS）"
                className="rounded-lg border border-line bg-bg px-2.5 py-1.5 text-ink placeholder:text-ink-4"
              />
              <select
                value={newLang}
                onChange={(e) => setNewLang(e.target.value as "zh" | "en")}
                className="rounded-lg border border-line bg-bg px-2 py-1.5 text-ink"
              >
                <option value="zh">中文</option>
                <option value="en">英文</option>
              </select>
              <select
                value={newMode}
                onChange={(e) => setNewMode(e.target.value as "keyword" | "light" | "all")}
                className="rounded-lg border border-line bg-bg px-2 py-1.5 text-ink"
              >
                <option value="keyword">关键词过滤</option>
                <option value="light">轻度去噪</option>
                <option value="all">全部显示</option>
              </select>
              <button
                type="button"
                disabled={busy}
                onClick={() => void addFeed()}
                className="rounded-lg bg-ink px-3 py-1.5 font-medium text-bg hover:opacity-90 disabled:opacity-50"
              >
                添加并抓取
              </button>
            </div>
          </div>

          {customFeeds.length > 0 && (
            <div className="space-y-1.5 border-t border-line-soft pt-3">
              <div className="font-medium text-ink-2">自定义源管理（{customFeeds.length}）</div>
              <ul className="space-y-1.5">
                {customFeeds.map((f) => (
                  <li key={f.id} className="flex flex-wrap items-center gap-2 rounded-lg border border-line-soft bg-bg-sunk/40 px-2.5 py-1.5">
                    <span className="font-medium text-ink">{f.name}</span>
                    {f.url.startsWith("email://") && (
                      <span className="rounded border border-sky-400/35 bg-sky-500/10 px-1.5 py-0.5 text-sky-700 dark:text-sky-300">邮件订阅</span>
                    )}
                    <span className="rounded bg-bg px-1.5 py-0.5 text-ink-3">{f.lang === "zh" ? "中文" : "EN"}</span>
                    {f.url.startsWith("email://") ? (
                      <span className="rounded bg-bg px-1.5 py-0.5 text-ink-4">{FILTER_MODE_LABEL[f.filterMode]}</span>
                    ) : (
                      <select
                        value={f.filterMode}
                        disabled={busy}
                        onChange={async (e) => {
                          const nextMode = e.target.value as "keyword" | "light" | "all";
                          setBusy(true);
                          try {
                            const r = await fetch(`/api/site/evobio/hot-news/feeds/${encodeURIComponent(f.id)}`, {
                              method: "PATCH",
                              headers: { "Content-Type": "application/json" },
                              body: JSON.stringify({ filterMode: nextMode }),
                            });
                            if (r.ok) {
                              await reloadHot();
                              setMsg(`已将「${f.name}」过滤模式调整为「${FILTER_MODE_LABEL[nextMode]}」并重新同步。`);
                            }
                          } finally {
                            setBusy(false);
                          }
                        }}
                        aria-label={`${f.name} 过滤模式`}
                        className="rounded border border-line-soft bg-bg px-1.5 py-0.5 text-[11px] text-ink-2"
                      >
                        <option value="keyword">关键词过滤</option>
                        <option value="light">轻度去噪</option>
                        <option value="all">全部显示</option>
                      </select>
                    )}
                    <span className="num text-ink-4">{f.itemCount} 条</span>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void removeFeed(f)}
                      className="ml-auto text-ink-4 hover:text-hot"
                    >
                      移除
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </section>
      )}

      <div className="flex flex-wrap items-center gap-1.5 text-ui-caption" role="group" aria-label="内容类型筛选">
        {([
          ["all", `全部类型 (${items.length})`],
          ["academic", `论文与预印本 (${kindCounts.academic})`],
          ["news", `科研新闻 (${kindCounts.news})`],
          ["blog", `博客观点 (${kindCounts.blog})`],
        ] as Array<["all" | "academic" | "news" | "blog", string]>).map(([key, label]) => (
          <button
            key={key}
            type="button"
            onClick={() => {
              clearSessionJustRead();
              setKindFilter(key);
            }}
            className={`rounded-full border px-2.5 py-1 font-medium transition-colors ${
              kindFilter === key ? "border-accent bg-accent text-white" : "border-line bg-surface text-ink-3 hover:border-accent hover:text-ink"
            }`}
          >
            {label}
          </button>
        ))}
        <span className="ml-auto inline-flex items-center overflow-hidden rounded-full border border-line bg-surface p-0.5 text-[11px]" role="group" aria-label="点击标题打开方式">
          <button
            type="button"
            onClick={() => {
              setClickMode("reader");
              safeWriteLs(HOT_CLICK_MODE_KEY, "reader");
            }}
            className={`rounded-full px-2.5 py-0.5 font-medium transition-colors ${
              clickMode === "reader" ? "bg-accent text-white" : "text-ink-3 hover:text-ink"
            }`}
          >
            📖 站内阅读
          </button>
          <button
            type="button"
            onClick={() => {
              setClickMode("external");
              safeWriteLs(HOT_CLICK_MODE_KEY, "external");
            }}
            className={`rounded-full px-2.5 py-0.5 font-medium transition-colors ${
              clickMode === "external" ? "bg-ink text-bg" : "text-ink-3 hover:text-ink"
            }`}
          >
            ↗ 跳原文
          </button>
        </span>
      </div>

      <div className="flex flex-wrap items-center gap-2 text-ui-caption">
        {([
          ["all", `全部 (${counts.total})`],
          ["zh", `中文热点 (${counts.zh})`],
          ["en", `英文热点 (${counts.en})`],
          ...(counts.custom > 0 ? ([["custom", `自定义源 (${counts.custom})`]] as const) : []),
        ] as Array<["all" | "zh" | "en" | "custom", string]>).map(([key, label]) => (
          <button
            key={key}
            type="button"
            onClick={() => {
              clearSessionJustRead();
              setTab(key);
            }}
            className={`rounded-full px-3 py-1.5 font-medium transition-colors ${
              tab === key ? "bg-ink text-bg" : "border border-line bg-surface text-ink-2 hover:text-ink"
            }`}
          >
            {label}
          </button>
        ))}
        {feeds.length > 1 && (
          <select
            value={feedFilter}
            onChange={(e) => {
              clearSessionJustRead();
              setFeedFilter(e.target.value);
            }}
            className="rounded-full border border-line bg-surface px-3 py-1.5 text-ink-2"
          >
            <option value="all">全部来源</option>
            {feeds.filter((f) => f.enabled).map((f) => (
              <option key={f.id} value={f.id}>{f.name}</option>
            ))}
          </select>
        )}
        <input
          type="search"
          value={searchQ}
          onChange={(e) => {
            clearSessionJustRead();
            setSearchQ(e.target.value);
          }}
          placeholder="搜索热点标题、批注或关键词..."
          className="min-w-[180px] flex-1 rounded-full border border-line bg-surface px-3 py-1.5 text-ink placeholder:text-ink-4 focus:border-accent focus:outline-none"
        />
        <button
          type="button"
          onClick={() => {
            clearSessionJustRead();
            setShowArchivedHot(false);
            setHideReadHot((v) => {
              const next = !v;
              safeWriteLs(HOT_HIDE_READ_KEY, next ? "1" : "0");
              return next;
            });
          }}
          className={`rounded-full border px-3 py-1.5 font-medium transition-colors ${
            hideReadHot && !showArchivedHot ? "border-accent bg-accent/15 text-accent" : "border-line bg-surface text-ink-3 hover:text-ink"
          }`}
        >
          隐藏已读 ({unreadActiveCount})
        </button>
        <button
          type="button"
          onClick={() => {
            clearSessionJustRead();
            setShowArchivedHot(false);
            setHideAnnotatedHot((v) => {
              const next = !v;
              safeWriteLs(HOT_HIDE_ANNOTATED_KEY, next ? "1" : "0");
              return next;
            });
          }}
          className={`rounded-full border px-3 py-1.5 font-medium transition-colors ${
            hideAnnotatedHot && !showArchivedHot ? "border-accent bg-accent/15 text-accent" : "border-line bg-surface text-ink-3 hover:text-ink"
          }`}
        >
          隐藏已标注
        </button>
        <button
          type="button"
          onClick={() => {
            setAutoReadOnScroll((v) => {
              const next = !v;
              safeWriteLs(HOT_SCROLL_READ_KEY, next ? "1" : "0");
              return next;
            });
          }}
          className={`rounded-full border px-2.5 py-1.5 font-medium transition-colors ${
            autoReadOnScroll ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300" : "border-line bg-surface text-ink-4 hover:text-ink"
          }`}
          title="向下滑动列表时，划过视口顶部的热点自动记为已读（当前页面原地变淡不跳动）"
        >
          {autoReadOnScroll ? "✓ 划过自动已读" : "划过自动已读"}
        </button>
        <button
          type="button"
          disabled={unreadVisibleCount === 0}
          onClick={markAllVisibleRead}
          className="rounded-full border border-line bg-surface px-2.5 py-1.5 font-medium text-ink-3 hover:border-accent hover:text-accent disabled:opacity-40"
        >
          全部标为已读
        </button>
        {hideReadHot && !showArchivedHot && sessionJustReadIds.size > 0 && (
          <button
            type="button"
            onClick={clearSessionJustRead}
            className="rounded-full border border-accent/40 bg-accent/10 px-2.5 py-1.5 font-medium text-accent hover:bg-accent/20"
          >
            收起本次已读 ({sessionJustReadIds.size})
          </button>
        )}
        <button
          type="button"
          onClick={() => {
            clearSessionJustRead();
            setShowArchivedHot((v) => !v);
          }}
          className={`rounded-full border px-3 py-1.5 font-medium transition-colors ${
            showArchivedHot ? "border-ink bg-ink text-bg" : "border-line bg-surface text-ink-3 hover:text-ink"
          }`}
        >
          一般/噪声 ({archivedHotCount})
        </button>
      </div>

      {lastAutoReadBatch && (
        <div role="status" className="flex flex-wrap items-center gap-2 rounded-tile border border-emerald-500/30 bg-emerald-500/[0.06] px-3.5 py-2 text-ui-caption text-ink-2">
          <span className="min-w-0 flex-1 truncate">{lastAutoReadBatch.label}</span>
          <button
            type="button"
            onClick={undoAutoReadBatch}
            className="shrink-0 font-medium text-accent hover:underline"
          >
            撤销本次已读
          </button>
          <button type="button" onClick={() => setLastAutoReadBatch(null)} className="shrink-0 text-ink-4 hover:text-ink">×</button>
        </div>
      )}

      {lastArchivedHot && (
        <div
          role="status"
          className="fixed inset-x-3 bottom-[calc(62px+env(safe-area-inset-bottom))] z-40 mx-auto flex max-w-lg items-center gap-2.5 rounded-full border border-line-strong bg-ink px-4 py-2.5 text-ui-caption text-bg shadow-xl lg:bottom-6"
        >
          <span className="min-w-0 flex-1 truncate">
            已移入归档：{lastArchivedHot.item.titleZh || lastArchivedHot.item.title}
          </span>
          <button
            type="button"
            onClick={() => {
              const target = lastArchivedHot;
              setLastArchivedHot(null);
              void saveHotFeedback(target.item, target.prevLabel);
            }}
            className="shrink-0 rounded-full bg-accent px-3 py-1 font-semibold text-white hover:opacity-90"
          >
            撤销
          </button>
          <button
            type="button"
            onClick={() => setLastArchivedHot(null)}
            className="shrink-0 px-1 opacity-75 hover:opacity-100"
            aria-label="关闭提示"
          >
            ×
          </button>
        </div>
      )}

      {visibleItems.length === 0 ? (
        <div className="rounded-card border border-dashed border-line-strong px-6 py-12 text-center text-ui-label text-ink-3">
          {items.length === 0 ? (
            <div className="space-y-2">
              <p>暂无已过滤的热点数据，点击右上角「立即刷新热点」即可抓取最新生命科学动态。</p>
            </div>
          ) : (
            <p>当前筛选条件下没有匹配的热点。</p>
          )}
        </div>
      ) : (
        <ul ref={listRef} className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
          {visibleItems.map((it, idx) => {
            const fbVis = it.feedbackLabel ? HOT_FB_VISUAL[it.feedbackLabel] : null;
            const kindKey = hotKindOf(it);
            const kindMeta = HOT_KIND_META[kindKey];
            const isPaperHot = kindKey === "paper" || kindKey === "preprint";
            const isNoteOpen = noteOpenId === it.id;
            const isRead = readIds.has(it.id);
            const dimRead = isRead && it.feedbackLabel !== "must_read" && it.feedbackLabel !== "useful";
            return (
            <li key={it.id} data-hot-id={it.id} className={`card card-hover flex h-full min-w-0 flex-col p-3.5 transition-opacity ${fbVis ? fbVis.borderCls : ""} ${dimRead ? "opacity-75" : ""}`}>
              <div className="flex flex-1 flex-col gap-2">
                <div className="min-w-0 flex-1 space-y-1.5">
                  <div className="flex flex-wrap items-center gap-1.5 text-ui-caption text-ink-4">
                    <span className={`rounded-full border px-2 py-0 text-[11px] leading-[18px] font-medium ${kindMeta.cls}`}>
                      {kindMeta.label}
                    </span>
                    <span className="truncate rounded-full border border-line-soft bg-bg-sunk px-2 py-0.5 font-medium text-ink-2">
                      {it.feedName}
                    </span>
                    <span className="rounded bg-bg-sunk/70 px-1.5 py-0.5 text-[11px] text-ink-3">
                      {it.lang === "zh" ? "中" : "EN"}
                    </span>
                    {it.hasContent && (
                      <span className="rounded bg-emerald-500/10 px-1.5 py-0 text-[10px] leading-[16px] text-emerald-700 dark:text-emerald-300" title="已缓存站内排版正文">
                        已缓存
                      </span>
                    )}
                    {isRead && (
                      <span className="inline-flex items-center gap-1 rounded-full bg-bg-sunk px-1.5 py-0 text-[10px] leading-[16px] text-ink-4">
                        已读
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            unmarkReadId(it.id);
                          }}
                          className="text-ink-4 hover:text-accent"
                          title="标为未读"
                        >
                          ↺
                        </button>
                      </span>
                    )}
                    {fbVis ? (
                      <span className={`rounded-full px-2 py-0 text-[11px] leading-[18px] ${fbVis.badgeCls}`}>
                        {fbVis.text}
                      </span>
                    ) : (
                      <span className="hidden rounded-full border border-dashed border-line px-1.5 py-0 text-[10px] leading-[16px] text-ink-4 sm:inline-flex">
                        待标注
                      </span>
                    )}
                    <span className="num ml-auto">{it.publishedAt.slice(0, 10)}</span>
                  </div>
                  <div className="flex items-start gap-2.5">
                    <div className="min-w-0 flex-1 space-y-1">
                      <h2 className="line-clamp-2 text-ui-body font-semibold leading-snug text-ink">
                        {clickMode === "reader" ? (
                          <button
                            type="button"
                            onClick={() => void openHotReader(it, idx)}
                            className="text-left hover:text-accent"
                          >
                            {it.titleZh || it.title}
                          </button>
                        ) : (
                          <a
                            href={it.url}
                            target="_blank"
                            rel="noopener noreferrer"
                            onClick={() => markReadUpToIndex(idx, true)}
                            className="hover:text-accent"
                          >
                            {it.titleZh || it.title}
                          </a>
                        )}
                      </h2>
                      {it.titleZh && it.titleZh !== it.title && (
                        <p className="line-clamp-1 text-ui-caption leading-snug text-ink-4">
                          {it.title}
                        </p>
                      )}
                    </div>
                    {it.imageUrl && (
                      clickMode === "reader" ? (
                        <button
                          type="button"
                          onClick={() => void openHotReader(it, idx)}
                          className="hidden shrink-0 sm:block"
                          aria-label={`站内阅读：${it.titleZh || it.title}`}
                        >
                          <SafeThumb
                            src={it.imageUrl}
                            alt={it.title}
                            className="h-[58px] w-[86px] rounded-lg border border-line-soft bg-bg-sunk object-cover"
                          />
                        </button>
                      ) : (
                        <a
                          href={it.url}
                          target="_blank"
                          rel="noopener noreferrer"
                          onClick={() => markReadUpToIndex(idx, true)}
                          className="hidden shrink-0 sm:block"
                        >
                          <SafeThumb
                            src={it.imageUrl}
                            alt={it.title}
                            className="h-[58px] w-[86px] rounded-lg border border-line-soft bg-bg-sunk object-cover"
                          />
                        </a>
                      )
                    )}
                  </div>
                  {it.matchedTags.length > 0 && (
                    <div className="flex flex-wrap gap-1">
                      {it.matchedTags.slice(0, 3).map((tag) => (
                        <span key={tag} className="rounded-full border border-accent/25 bg-accent/10 px-2 py-0 text-[11px] text-accent">
                          {tag}
                        </span>
                      ))}
                    </div>
                  )}
                  {it.summary && (
                    <p className="line-clamp-2 text-ui-caption-lg leading-relaxed text-ink-3">{it.summary}</p>
                  )}
                  {it.feedbackNote && (
                    <div className="rounded-lg border border-accent/25 bg-accent/[0.06] px-2.5 py-1 text-ui-caption text-ink-2">
                      <span className="mr-1 font-semibold text-accent">批注：</span>
                      {it.feedbackNote}
                    </div>
                  )}
                  {isNoteOpen && (
                    <div className="flex flex-wrap gap-2 pt-1 text-ui-caption">
                      <input
                        type="text"
                        value={noteDraft}
                        onChange={(e) => setNoteDraft(e.target.value)}
                        maxLength={600}
                        placeholder="记录对这篇热点/Google 学术文献的看法或研究用处..."
                        className="min-w-[160px] flex-1 rounded-lg border border-line bg-bg px-2.5 py-1 text-ink placeholder:text-ink-4 focus:border-accent focus:outline-none"
                      />
                      <button
                        type="button"
                        onClick={() => void saveHotFeedback(it, it.feedbackLabel ?? "useful", noteDraft)}
                        className="rounded-lg bg-ink px-3 py-1 font-medium text-bg hover:opacity-90"
                      >
                        保存批注
                      </button>
                      <button
                        type="button"
                        onClick={() => setNoteOpenId(null)}
                        className="rounded-lg border border-line px-2 py-1 text-ink-3"
                      >
                        取消
                      </button>
                    </div>
                  )}
                </div>
                <div className="mt-auto flex flex-wrap items-center gap-1 border-t border-line-soft pt-2 text-[11px]">
                  {HOT_FB_OPTIONS.map((opt) => (
                    <button
                      key={opt.key}
                      type="button"
                      onClick={() => {
                        markReadUpToIndex(idx, true);
                        void saveHotFeedback(it, opt.key);
                      }}
                      className={`rounded px-1.5 py-0.5 transition-colors ${
                        it.feedbackLabel === opt.key ? opt.activeCls : "text-ink-4 hover:bg-bg-sunk hover:text-ink-2"
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                  <button
                    type="button"
                    onClick={() => {
                      markReadUpToIndex(idx, true);
                      if (isNoteOpen) setNoteOpenId(null);
                      else {
                        setNoteOpenId(it.id);
                        setNoteDraft(it.feedbackNote ?? "");
                      }
                    }}
                    className="rounded px-1.5 py-0.5 text-ink-3 hover:bg-bg-sunk hover:text-accent"
                  >
                    {it.feedbackNote ? "编辑批注" : "写批注"}
                  </button>
                  {it.feedbackLabel && (
                    <button
                      type="button"
                      onClick={() => void saveHotFeedback(it, null)}
                      className="rounded px-1.5 py-0.5 text-ink-4 hover:text-ink"
                    >
                      {it.feedbackLabel === "neutral" || it.feedbackLabel === "noise" ? "放回列表" : "清除标注"}
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => void openHotReader(it, idx)}
                    className="rounded px-1.5 py-0.5 font-medium text-accent hover:bg-accent/10"
                  >
                    阅读
                  </button>
                  <a
                    href={it.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    onClick={() => markReadUpToIndex(idx, true)}
                    className="rounded px-1.5 py-0.5 text-ink-3 hover:bg-bg-sunk hover:text-accent"
                  >
                    原文 ↗
                  </a>
                  <span className="ml-auto flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => {
                        markReadUpToIndex(idx, true);
                        toggleHotStar(it);
                      }}
                      className={`inline-flex shrink-0 items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-medium transition-colors ${
                        starredIds.has(hotItemBookmarkId(it))
                          ? "border-accent/40 bg-accent/15 text-accent"
                          : "border-line bg-bg text-ink-3 hover:border-accent hover:text-accent"
                      }`}
                      title={starredIds.has(hotItemBookmarkId(it)) ? "已在收藏中，点击取消收藏" : "收藏到本地收藏夹"}
                    >
                      <IconBookmark size={12} filled={starredIds.has(hotItemBookmarkId(it))} />
                      {starredIds.has(hotItemBookmarkId(it)) ? "已收藏" : "收藏"}
                    </button>
                    <ProjectAttachButton
                      itemKey={hotItemBookmarkId(it)}
                      itemKind={isPaperHot ? "paper" : "hot"}
                      defaultRole={isPaperHot ? "evidence" : "inspiration"}
                      title={it.titleZh || it.title}
                      url={it.url}
                      sourceName={it.feedName}
                    />
                  </span>
                </div>
              </div>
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
        stepLabel={`加载更多 (+${HOT_PAGE_SIZE})`}
        onLoadMore={() => void loadMoreHot(HOT_PAGE_SIZE)}
        onLoadAll={() => void loadMoreHot(200)}
      />

      {readerHot && (() => {
        const rk = hotKindOf(readerHot);
        const rkMeta = HOT_KIND_META[rk];
        const isPaperHot = rk === "paper" || rk === "preprint";
        const hasPrev = readerIndex > 0;
        const hasNext = readerIndex >= 0 && readerIndex < visibleItems.length - 1;
        const targetUrl = readerData?.url || readerHot.url;
        return (
          <div
            className="fixed inset-0 z-50 flex justify-end bg-black/40 backdrop-blur-[2px]"
            role="dialog"
            aria-modal="true"
            aria-label={readerHot.titleZh || readerHot.title}
            onClick={(e) => {
              if (e.target === e.currentTarget) setReaderHotId(null);
            }}
          >
            <div
              onTouchStart={hotDrawerTouch.onTouchStart}
              onTouchEnd={hotDrawerTouch.onTouchEnd}
              className="flex h-full w-full max-w-[820px] flex-col border-l border-line bg-surface shadow-2xl"
            >
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line-soft bg-bg-sunk/60 px-4 pb-2.5 pt-[max(10px,env(safe-area-inset-top))] text-ui-caption">
                <div className="flex min-w-0 flex-1 items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => setReaderHotId(null)}
                    className="inline-flex min-h-9 shrink-0 items-center rounded-lg border border-line bg-surface px-2.5 py-1 font-medium text-ink sm:hidden"
                    aria-label="返回热点列表"
                  >
                    ← 返回
                  </button>
                  <span className={`shrink-0 rounded-full border px-2 py-0.5 text-[11px] font-medium ${rkMeta.cls}`}>
                    {rkMeta.label}
                  </span>
                  <span className="truncate rounded-full border border-line-soft bg-surface px-2 py-0.5 text-[11px] font-medium text-ink-2">
                    {readerHot.feedName}
                  </span>
                  {readerData?.cached && (
                    <span className="hidden rounded bg-emerald-500/10 px-1.5 py-0 text-[11px] text-emerald-700 sm:inline-flex dark:text-emerald-300">
                      本地缓存
                    </span>
                  )}
                </div>
                <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                  {hasPrev && (
                    <button
                      type="button"
                      onClick={() => void openHotReader(visibleItems[readerIndex - 1]!, readerIndex - 1)}
                      className="hidden rounded-md border border-line bg-surface px-2.5 py-1 text-ink-2 hover:border-accent hover:text-accent sm:inline-flex"
                    >
                      ← 上一篇
                    </button>
                  )}
                  {hasNext && (
                    <button
                      type="button"
                      onClick={() => void openHotReader(visibleItems[readerIndex + 1]!, readerIndex + 1)}
                      className="hidden rounded-md border border-line bg-surface px-2.5 py-1 text-ink-2 hover:border-accent hover:text-accent sm:inline-flex"
                    >
                      下一篇 →
                    </button>
                  )}
                  <button
                    type="button"
                    disabled={readerLoading}
                    onClick={() => void openHotReader(readerHot, readerIndex >= 0 ? readerIndex : undefined, true)}
                    className="rounded-md border border-line bg-surface px-2.5 py-1 font-medium text-ink-2 hover:border-accent hover:text-accent disabled:opacity-50"
                  >
                    重新抓取
                  </button>
                  <button
                    type="button"
                    disabled={!readerData?.contentMd}
                    onClick={() => {
                      if (!readerData?.contentMd) return;
                      void copyText(readerData.contentMd).then(() => setMsg("已复制热点 Markdown 正文。"));
                    }}
                    className="rounded-md border border-line bg-surface px-2.5 py-1 text-ink-2 hover:border-accent hover:text-accent disabled:opacity-50"
                  >
                    复制 MD
                  </button>
                  <a
                    href={targetUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="hidden rounded-md border border-line bg-surface px-2.5 py-1 font-medium text-accent hover:border-accent sm:inline-flex"
                  >
                    原文 ↗
                  </a>
                  <button
                    type="button"
                    onClick={() => setReaderHotId(null)}
                    className="ml-0.5 hidden min-h-8 items-center rounded-md border border-line bg-surface px-3 py-1 font-medium text-ink hover:border-hot hover:text-hot sm:inline-flex"
                  >
                    关闭 ×
                  </button>
                </div>
              </div>

              <div className="flex-1 overflow-y-auto px-6 py-7 sm:px-10">
                <div className="mx-auto max-w-[680px]">
                  <header className="mb-5 border-b border-line-soft pb-4">
                    <h2 className="text-[21px] font-bold leading-snug text-ink">{readerHot.titleZh || readerHot.title}</h2>
                    {readerHot.titleZh && readerHot.titleZh !== readerHot.title && (
                      <p className="mt-1.5 text-ui-body-sm leading-relaxed text-ink-3">{readerHot.title}</p>
                    )}
                    <div className="mt-2.5 flex flex-wrap items-center gap-2 text-ui-caption text-ink-4">
                      <span className="font-medium text-ink-3">{readerHot.feedName}</span>
                      <span className="num">{readerHot.publishedAt.slice(0, 10)}</span>
                      {readerHot.matchedTags.slice(0, 4).map((tag) => (
                        <span key={tag} className="rounded-full border border-accent/25 bg-accent/10 px-2 py-0 text-[11px] text-accent">
                          {tag}
                        </span>
                      ))}
                    </div>
                    {readerHot.feedbackNote && (
                      <div className="mt-3">
                        <QuickNotePopover
                          note={readerHot.feedbackNote}
                          align="left"
                          onSave={async (nextNote) => {
                            return saveHotFeedback(readerHot, readerHot.feedbackLabel ?? null, nextNote);
                          }}
                        >
                          <p className="rounded-lg border border-accent/25 bg-accent/[0.06] px-3 py-2 text-ui-caption text-ink-2 hover:border-accent/50">
                            <span className="mr-1 font-semibold text-accent">批注：</span>
                            {readerHot.feedbackNote}
                          </p>
                        </QuickNotePopover>
                      </div>
                    )}
                  </header>

                  {readerData?.fallbackNote && (
                    <div className="mb-4 rounded-lg border border-amber-500/35 bg-amber-500/[0.08] px-3.5 py-2 text-ui-caption leading-relaxed text-amber-800 dark:text-amber-200">
                      {readerData.fallbackNote}
                    </div>
                  )}

                  {readerLoading ? (
                    <div className="space-y-3 py-6">
                      <div className="h-4 w-full animate-pulse rounded bg-bg-sunk" />
                      <div className="h-4 w-11/12 animate-pulse rounded bg-bg-sunk" />
                      <div className="h-4 w-4/5 animate-pulse rounded bg-bg-sunk" />
                      <div className="h-4 w-5/6 animate-pulse rounded bg-bg-sunk" />
                      <div className="h-4 w-2/3 animate-pulse rounded bg-bg-sunk" />
                      <p className="pt-2 text-ui-caption text-ink-4">正在零 Token 提取规范正文排版（首次抓取后自动缓存在本地数据库）…</p>
                    </div>
                  ) : readerError ? (
                    <div className="space-y-3 rounded-xl border border-rose-400/35 bg-rose-500/[0.06] p-5 text-ui-body-sm text-rose-700 dark:text-rose-300">
                      <p>{readerError}</p>
                      <div className="flex flex-wrap gap-2">
                        <button
                          type="button"
                          onClick={() => void openHotReader(readerHot, readerIndex >= 0 ? readerIndex : undefined, true)}
                          className="rounded-lg border border-rose-400/40 bg-surface px-3 py-1.5 text-ui-caption font-medium text-ink hover:border-accent hover:text-accent"
                        >
                          重试抓取
                        </button>
                        <a
                          href={targetUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="rounded-lg bg-accent px-3 py-1.5 text-ui-caption font-medium text-white hover:opacity-90"
                        >
                          直接打开原文 ↗
                        </a>
                      </div>
                    </div>
                  ) : (
                    <MarkdownPreview content={readerData?.contentMd ?? readerHot.summary ?? ""} variant="article" />
                  )}
                </div>
              </div>

              <div className="space-y-2 border-t border-line-soft bg-bg-sunk/65 px-4 pb-[max(12px,env(safe-area-inset-bottom))] pt-2.5 text-ui-caption">
                <div className="flex flex-wrap items-center gap-1.5">
                  {HOT_FB_OPTIONS.map((opt) => (
                    <button
                      key={opt.key}
                      type="button"
                      onClick={() => void saveHotFeedback(readerHot, opt.key)}
                      className={`min-h-8 rounded-md px-2.5 py-1 transition-colors ${
                        readerHot.feedbackLabel === opt.key ? opt.activeCls : "border border-line bg-surface text-ink-3 hover:text-ink"
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                  <span className="ml-auto flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() => toggleHotStar(readerHot)}
                      className={`inline-flex min-h-8 shrink-0 items-center gap-1 rounded-full border px-2.5 py-1 text-[11px] font-medium transition-colors ${
                        starredIds.has(hotItemBookmarkId(readerHot))
                          ? "border-accent/40 bg-accent/15 text-accent"
                          : "border-line bg-surface text-ink-3 hover:border-accent hover:text-accent"
                      }`}
                    >
                      <IconBookmark size={12} filled={starredIds.has(hotItemBookmarkId(readerHot))} />
                      {starredIds.has(hotItemBookmarkId(readerHot)) ? "已收藏" : "收藏"}
                    </button>
                    <QuickNotePopover
                      note={readerHot.feedbackNote ?? null}
                      placement="top"
                      onSave={async (nextNote) => {
                        return saveHotFeedback(readerHot, readerHot.feedbackLabel ?? null, nextNote);
                      }}
                    />
                    <ProjectAttachButton
                      itemKey={hotItemBookmarkId(readerHot)}
                      itemKind={isPaperHot ? "paper" : "hot"}
                      defaultRole={isPaperHot ? "evidence" : "inspiration"}
                      title={readerHot.titleZh || readerHot.title}
                      url={targetUrl}
                      sourceName={readerHot.feedName}
                      placement="top"
                    />
                    <a
                      href={targetUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex min-h-8 items-center rounded-full border border-line bg-surface px-3 py-1 text-[11px] font-medium text-accent hover:border-accent"
                    >
                      原文 ↗
                    </a>
                  </span>
                </div>
                <div className="flex items-center justify-between gap-2 border-t border-line-soft pt-2">
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      disabled={!hasPrev}
                      onClick={() => hasPrev && void openHotReader(visibleItems[readerIndex - 1]!, readerIndex - 1)}
                      className="inline-flex min-h-10 items-center rounded-lg border border-line bg-surface px-3 py-1.5 font-medium text-ink-2 hover:border-accent hover:text-accent active:bg-bg-sunk disabled:opacity-40"
                    >
                      ← 上一篇
                    </button>
                    <button
                      type="button"
                      disabled={!hasNext}
                      onClick={() => hasNext && void openHotReader(visibleItems[readerIndex + 1]!, readerIndex + 1)}
                      className="inline-flex min-h-10 items-center rounded-lg border border-line bg-surface px-3 py-1.5 font-medium text-ink-2 hover:border-accent hover:text-accent active:bg-bg-sunk disabled:opacity-40"
                    >
                      下一篇 →
                    </button>
                  </div>
                  <button
                    type="button"
                    onClick={() => setReaderHotId(null)}
                    className="inline-flex min-h-10 items-center rounded-lg bg-ink px-4 py-1.5 font-semibold text-bg hover:opacity-90 active:opacity-85"
                  >
                    ✕ 关闭返回
                  </button>
                </div>
              </div>
            </div>
          </div>
        );
      })()}
    </div>
  );
}
