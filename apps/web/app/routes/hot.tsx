// EvoBioRadar V8.4 /hot: zero-LLM-token, keyword-filtered life-science hot feed (Scheme A + B).
// Replaces legacy hot_signal/X/Reddit pipelines with clean Chinese + English RSS feeds & custom RSS management.
import { useMemo, useState } from "react";
import { useLoaderData } from "react-router";
import { apiGet, cachedPage } from "../lib/api.server";
import { PhoneBar } from "../components/shell/PhoneBar";
import { navUp } from "../components/shell/nav";
import type { Screen } from "../components/shell/screens";
import { L } from "../lib/i18n";
import { SafeThumb } from "../components/ui/ScholarlyMicroCharts";
import { ProjectAttachButton } from "../components/ui/ProjectAttachButton";
import { IconBookmark } from "../components/icons";
import { toggleStar, useStarred } from "../lib/local-state";
import type { ContentKind, FeedbackLabel, HotNewsEntry, HotNewsFeedItem, HotNewsResponse } from "../../../../modules/evobio/shared/types";
import { LoadMoreBar } from "../../../../modules/evobio/web/PaginationBar";

const HOT_PAGE_SIZE = 60;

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
  const data = await apiGet<HotNewsResponse>(`/api/site/evobio/hot-news?limit=${HOT_PAGE_SIZE}&offset=0`, { signal: request.signal })
    .catch(() => EMPTY_HOT_RESPONSE);
  return cachedPage(0, data);
}

export function meta() {
  return [{ title: "生命科学热点 · EvoBioRadar" }];
}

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
  const [newMode, setNewMode] = useState<"keyword" | "light" | "all">("keyword");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [hideAnnotatedHot, setHideAnnotatedHot] = useState(false);
  const [showArchivedHot, setShowArchivedHot] = useState(false);
  const [noteOpenId, setNoteOpenId] = useState<string | null>(null);
  const [noteDraft, setNoteDraft] = useState("");
  const [lastArchivedHot, setLastArchivedHot] = useState<{ item: HotNewsEntry; prevLabel: FeedbackLabel | null } | null>(null);

  const saveHotFeedback = async (it: HotNewsEntry, label: FeedbackLabel | null, note?: string | null) => {
    const prevLabel = it.feedbackLabel ?? null;
    const prevNote = it.feedbackNote ?? null;
    const nextNote = note !== undefined ? (note && note.trim() ? note.trim() : null) : prevNote;
    setItems((prev) => prev.map((x) => (x.id === it.id ? { ...x, feedbackLabel: label, feedbackNote: nextNote } : x)));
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
        return;
      }
      if (note !== undefined) {
        setNoteOpenId(null);
        setMsg("已保存热点批注。");
      }
    } catch {
      setItems((prev) => prev.map((x) => (x.id === it.id ? { ...x, feedbackLabel: prevLabel, feedbackNote: prevNote } : x)));
      setMsg("网络异常，标注保存失败。");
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

  const reloadHot = async () => {
    const res = await fetch(`/api/site/evobio/hot-news?limit=${Math.max(HOT_PAGE_SIZE, items.length)}&offset=0`, { headers: { Accept: "application/json" } });
    if (!res.ok) return;
    const json = (await res.json()) as HotNewsResponse;
    setItems(json.items);
    setFeeds(json.feeds);
    setCounts(json.counts);
    setTotal(json.total ?? json.counts.total);
    setHasMore(Boolean(json.hasMore));
    setUpdatedAt(json.updatedAt);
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
      await reloadHot();
      setMsg(
        out.errors.length > 0
          ? `已抓取 ${out.fetchedFeeds} 个源，保留 ${out.keptItems} 条；${out.errors.length} 个源暂不可达（${out.errors[0]!.feedId}: ${out.errors[0]!.error}）。`
          : `刷新完成：抓取 ${out.fetchedFeeds} 个源，过滤保留 ${out.keptItems} 条生命科学热点。`,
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
      const out = (await res.json()) as { ok: boolean; keptItems?: number; discoveredFeedUrl?: string; error?: string };
      if (!res.ok || !out.ok) {
        setMsg(out.error ?? `添加失败（HTTP ${res.status}）`);
        return;
      }
      setNewName("");
      setNewUrl("");
      await reloadHot();
      const autoNote = out.discoveredFeedUrl ? `（已自动发现 RSS：${out.discoveredFeedUrl}）` : "";
      setMsg(out.error ? `已添加该源${autoNote}，但首次抓取异常：${out.error}` : `已添加并抓取到 ${out.keptItems ?? 0} 条匹配热点${autoNote}。`);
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

  const visibleItems = useMemo(() => {
    const q = searchQ.trim().toLowerCase();
    return items.filter((it) => {
      const isArchived = it.feedbackLabel === "neutral" || it.feedbackLabel === "noise";
      if (showArchivedHot) {
        if (!isArchived) return false;
      } else {
        if (isArchived) return false;
        if (hideAnnotatedHot && it.feedbackLabel) return false;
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
  }, [items, tab, kindFilter, feedFilter, searchQ, customFeedIds, hideAnnotatedHot, showArchivedHot]);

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

      {msg && (
        <div role="status" className="flex items-center justify-between gap-2 rounded-tile border border-line bg-surface px-3.5 py-2 text-ui-caption text-ink-2">
          <span>{msg}</span>
          <button type="button" onClick={() => setMsg(null)} className="text-ink-4 hover:text-ink" aria-label="关闭">×</button>
        </div>
      )}

      {feeds.length > 0 && (
        <section aria-label="已订阅热点源" className="space-y-2.5 rounded-xl border border-line bg-surface p-3.5 text-ui-caption">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h2 className="font-semibold text-ink">
              已订阅热点源（开启 <span className="num text-accent">{enabledCount}</span> / 共 <span className="num">{feeds.length}</span>）
            </h2>
            <span className="text-ink-4">点击源名筛选，点击开关即可开启/关闭该源接收与展示（同步生效于精选首页热点区）</span>
          </div>
          <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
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
                    <span className="rounded bg-bg px-1.5 py-0.5 text-ink-4">{FILTER_MODE_LABEL[f.filterMode]}</span>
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
            onClick={() => setKindFilter(key)}
            className={`rounded-full border px-2.5 py-1 font-medium transition-colors ${
              kindFilter === key ? "border-accent bg-accent text-white" : "border-line bg-surface text-ink-3 hover:border-accent hover:text-ink"
            }`}
          >
            {label}
          </button>
        ))}
        <span className="ml-auto hidden text-[11px] text-ink-4 sm:inline">
          仅「论文/预印本」收藏后会入库并做 10 字段拆解；新闻与博客保持轻量化独立收藏。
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
            onClick={() => setTab(key)}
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
            onChange={(e) => setFeedFilter(e.target.value)}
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
          onChange={(e) => setSearchQ(e.target.value)}
          placeholder="搜索热点标题、批注或关键词..."
          className="min-w-[180px] flex-1 rounded-full border border-line bg-surface px-3 py-1.5 text-ink placeholder:text-ink-4 focus:border-accent focus:outline-none"
        />
        <button
          type="button"
          onClick={() => {
            setShowArchivedHot(false);
            setHideAnnotatedHot((v) => !v);
          }}
          className={`rounded-full border px-3 py-1.5 font-medium transition-colors ${
            hideAnnotatedHot && !showArchivedHot ? "border-accent bg-accent/15 text-accent" : "border-line bg-surface text-ink-3 hover:text-ink"
          }`}
        >
          隐藏已标注
        </button>
        <button
          type="button"
          onClick={() => setShowArchivedHot((v) => !v)}
          className={`rounded-full border px-3 py-1.5 font-medium transition-colors ${
            showArchivedHot ? "border-ink bg-ink text-bg" : "border-line bg-surface text-ink-3 hover:text-ink"
          }`}
        >
          一般/噪声 ({archivedHotCount})
        </button>
      </div>

      {lastArchivedHot && (
        <div role="status" className="flex flex-wrap items-center gap-2 rounded-tile border border-line bg-surface px-3.5 py-2 text-ui-caption text-ink-2">
          <span className="min-w-0 flex-1 truncate">
            已将热点《{lastArchivedHot.item.titleZh || lastArchivedHot.item.title}》移入「一般/噪声」。
          </span>
          <button
            type="button"
            onClick={() => {
              const target = lastArchivedHot;
              setLastArchivedHot(null);
              void saveHotFeedback(target.item, target.prevLabel);
            }}
            className="shrink-0 font-medium text-accent hover:underline"
          >
            撤销
          </button>
          <button type="button" onClick={() => setLastArchivedHot(null)} className="shrink-0 text-ink-4 hover:text-ink">×</button>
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
        <ul className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
          {visibleItems.map((it) => {
            const fbVis = it.feedbackLabel ? HOT_FB_VISUAL[it.feedbackLabel] : null;
            const kindKey = hotKindOf(it);
            const kindMeta = HOT_KIND_META[kindKey];
            const isPaperHot = kindKey === "paper" || kindKey === "preprint";
            const isNoteOpen = noteOpenId === it.id;
            return (
            <li key={it.id} className={`card card-hover flex h-full min-w-0 flex-col p-3.5 ${fbVis ? fbVis.borderCls : ""}`}>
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
                        <a
                          href={it.url}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="hover:text-accent"
                        >
                          {it.titleZh || it.title}
                        </a>
                      </h2>
                      {it.titleZh && it.titleZh !== it.title && (
                        <p className="line-clamp-1 text-ui-caption leading-snug text-ink-4">
                          {it.title}
                        </p>
                      )}
                    </div>
                    {it.imageUrl && (
                      <a href={it.url} target="_blank" rel="noopener noreferrer" className="hidden shrink-0 sm:block">
                        <SafeThumb
                          src={it.imageUrl}
                          alt={it.title}
                          className="h-[58px] w-[86px] rounded-lg border border-line-soft bg-bg-sunk object-cover"
                        />
                      </a>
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
                      onClick={() => void saveHotFeedback(it, opt.key)}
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
                  <span className="ml-auto flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => toggleHotStar(it)}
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
    </div>
  );
}
