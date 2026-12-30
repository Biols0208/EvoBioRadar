import { useCallback, useEffect, useRef, useState } from "react";
import type { HotStripEntry } from "@aihot/contracts/site";
import { IconArrowRight, IconMinus, IconTrendDown, IconTrendUp } from "../../components/icons";
import { Faces } from "../hot/Faces";
import { copyText } from "../../lib/clipboard";
import { useDrawerMobileErgonomics } from "../../lib/drawer-mobile";
import { formatCount } from "../../lib/format";
import { Link } from "../../lib/link";
import { useLocale, useT } from "../../lib/i18n";
import { canSyncLocalServer } from "../../lib/local-state";
import type {
  HotItemContentResponse,
  HotNewsEntry,
  HotNewsFeedItem,
  HotNewsResponse,
} from "../../../../../modules/evobio/shared/types";
import { MarkdownPreview } from "../../../../../modules/evobio/web/MarkdownPreview";

const HOME_HOT_EXPANDED_KEY = "evobio:home-hot-expanded:v1";

// As on the original list: the top three in the ranking colours at the heaviest weight.
const RANK_COLOR = ["text-ui-body font-black text-rank-1", "text-ui-body font-black text-rank-2", "text-ui-body font-black text-rank-3"];

function hrefOf(e: HotStripEntry): string {
  return e.storyPublicId ? `/story/${e.storyPublicId}` : e.itemId ? `/items/${e.itemId}` : "/hot";
}

/** Where the heat is heading, as a small arrow (a "新" mark for a story new to the ranking). */
function TrendMark({ trend }: { trend: HotStripEntry["trend"] }) {
  const t = useT();
  if (trend === "up") return <IconTrendUp size={14} strokeWidth={2.2} className="text-hot" aria-label={t("热度上升", "Rising")} />;
  if (trend === "down") return <IconTrendDown size={14} strokeWidth={2.2} className="text-ink-4" aria-label={t("热度回落", "Cooling")} />;
  if (trend === "new") return <span className="rounded-full bg-accent-soft px-1.5 text-ui-micro-8 font-semibold leading-4 text-accent">{t("新", "New")}</span>;
  if (trend === "unknown") return null; // sources behind on collection: no comparison to show
  return <IconMinus size={14} strokeWidth={2.2} className="text-ink-4" aria-label={t("热度持平", "Steady")} />;
}

/**
 * The top of the hot ranking on the home page, kept quiet: a live dot, coloured ranks and titles, then
 * columns of fixed width so every row lines up — who is talking (精选组 faces, from sm), "N 热度" and an arrow for
 * where it is heading. The whole row lights up on hover. Phones show the top three in one line each, so
 * the feed starts on the first screen.
 */
export function HotTopics({ entries, hotNews }: { entries: HotStripEntry[]; hotNews?: HotNewsResponse | null }) {
  const t = useT();
  const locale = useLocale();
  const [liveHot, setLiveHot] = useState<HotNewsResponse | null>(hotNews ?? null);
  const [expanded, setExpanded] = useState(false);
  const [feedsOpen, setFeedsOpen] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);

  // In-app formatted reader drawer states (reuses /hot's 0-token content API)
  const [readerIdx, setReaderIdx] = useState<number | null>(null);
  const [readerData, setReaderData] = useState<HotItemContentResponse | null>(null);
  const [readerLoading, setReaderLoading] = useState(false);
  const [readerError, setReaderError] = useState<string | null>(null);
  const [copiedMsg, setCopiedMsg] = useState<string | null>(null);
  const readerCacheRef = useRef<Map<string, HotItemContentResponse>>(new Map());
  const closeReader = useCallback(() => setReaderIdx(null), []);
  const drawerTouch = useDrawerMobileErgonomics(readerIdx !== null, closeReader);

  useEffect(() => {
    try {
      if (localStorage.getItem(HOME_HOT_EXPANDED_KEY) === "1") setExpanded(true);
    } catch {
      // Ignore storage access errors.
    }
  }, []);

  const toggleExpanded = useCallback(() => {
    setExpanded((prev) => {
      const next = !prev;
      if (!next) setFeedsOpen(false);
      try {
        localStorage.setItem(HOME_HOT_EXPANDED_KEY, next ? "1" : "0");
      } catch {
        // Ignore storage access errors.
      }
      return next;
    });
  }, []);

  useEffect(() => {
    if (hotNews !== undefined) setLiveHot(hotNews);
  }, [hotNews]);

  const reloadLiveHot = async () => {
    const res = await fetch("/api/site/evobio/hot-news?limit=8", { headers: { Accept: "application/json" } });
    if (!res.ok) return;
    const json = (await res.json()) as HotNewsResponse;
    setLiveHot(json);
  };

  const toggleSource = async (feed: HotNewsFeedItem) => {
    setBusyId(feed.id);
    try {
      const res = await fetch(`/api/site/evobio/hot-news/feeds/${encodeURIComponent(feed.id)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ enabled: !feed.enabled }),
      });
      if (res.ok) await reloadLiveHot();
    } finally {
      setBusyId(null);
    }
  };

  const openReader = useCallback(async (it: HotNewsEntry, idx: number, forceRefresh = false) => {
    setReaderIdx(idx);
    setReaderError(null);
    setCopiedMsg(null);
    if (!forceRefresh && readerCacheRef.current.has(it.id)) {
      setReaderData(readerCacheRef.current.get(it.id)!);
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
      const json = (await res.json().catch(() => null)) as HotItemContentResponse | null;
      if (!res.ok || !json?.ok) {
        setReaderError(json?.error ?? `正文读取失败（HTTP ${res.status}）`);
        return;
      }
      readerCacheRef.current.set(it.id, json);
      setReaderData(json);
    } catch {
      setReaderError("网络异常，暂无法读取站内正文，请重试或点击右上角「原文 ↗」。");
    } finally {
      setReaderLoading(false);
    }
  }, []);

  if (hotNews !== null && hotNews !== undefined && liveHot) {
    const enabledCount = liveHot.feeds.filter((f) => f.enabled).length;
    const shownItems = liveHot.items.slice(0, 6);
    const totalHotCount = liveHot.counts.total || liveHot.items.length;
    const topItem = shownItems[0];
    const readerItem = readerIdx !== null ? (shownItems[readerIdx] ?? null) : null;
    const readerTargetUrl = readerData?.url || readerItem?.url || "";
    return (
      <>
        <section
          aria-labelledby="hot-topics"
          className="card relative mb-3 overflow-hidden bg-[radial-gradient(120%_90%_at_100%_0%,var(--hot-soft),transparent_55%)] px-3.5 py-2 lg:px-4"
        >
          <div className="flex min-w-0 items-center justify-between gap-2">
            <div className="flex min-w-0 flex-1 items-center gap-2">
              <button
                type="button"
                onClick={toggleExpanded}
                aria-expanded={expanded}
                className="inline-flex shrink-0 items-center gap-2 text-left text-ui-body-sm font-semibold text-ink hover:text-accent"
              >
                <span className="live-dot text-hot" aria-hidden="true" />
                <span id="hot-topics">{t("当前热点", "Trending now")}</span>
              </button>
              {totalHotCount > 0 && (
                <span className="num shrink-0 rounded-full border border-line-soft bg-bg-sunk px-2 py-0 text-[11px] leading-[18px] text-ink-3">
                  {totalHotCount} 条
                </span>
              )}
              {!expanded && topItem && (
                <button
                  type="button"
                  onClick={() => void openReader(topItem, 0)}
                  className="hidden min-w-0 flex-1 truncate text-left text-ui-caption text-ink-3 transition-colors hover:text-accent md:inline-block"
                  title={topItem.titleZh || topItem.title}
                >
                  <span className="mr-1 font-semibold text-rank-1">1.</span>
                  {topItem.titleZh || topItem.title}
                </button>
              )}
            </div>
            <div className="flex shrink-0 items-center gap-2 text-ui-caption">
              {expanded && liveHot.feeds.length > 0 && (
                <button
                  type="button"
                  onClick={() => setFeedsOpen((v) => !v)}
                  className={`rounded-full border px-2 py-0.5 text-[11px] font-medium transition-colors ${
                    feedsOpen ? "border-accent bg-accent/10 text-accent" : "border-line bg-surface text-ink-3 hover:text-ink"
                  }`}
                >
                  订阅源 ({enabledCount}/{liveHot.feeds.length}) {feedsOpen ? "▴" : "▾"}
                </button>
              )}
              <button
                type="button"
                onClick={toggleExpanded}
                aria-expanded={expanded}
                className="rounded-full border border-line bg-surface px-2.5 py-0.5 text-[11px] font-medium text-ink-2 transition-colors hover:border-accent hover:text-accent"
              >
                {expanded ? "收起 ▴" : shownItems.length > 0 ? `展开 (${shownItems.length}) ▾` : "展开 ▾"}
              </button>
              <Link to="/hot" className="group inline-flex items-center gap-1 text-ink-3 transition-colors hover:text-accent">
                <span className="hidden sm:inline">{t("完整热点", "Full list")}</span>
                <span className="sm:hidden">{t("全部", "All")}</span>
                <IconArrowRight size={13} className="transition-transform group-hover:translate-x-0.5" />
              </Link>
            </div>
          </div>

          {expanded && (
            <>
              {feedsOpen && liveHot.feeds.length > 0 && (
                <div className="my-2 flex flex-wrap gap-1.5 rounded-lg border border-line-soft bg-bg-sunk/40 p-2 text-[11px]">
                  {liveHot.feeds.map((f) => (
                    <button
                      key={f.id}
                      type="button"
                      role="switch"
                      aria-checked={f.enabled}
                      disabled={busyId === f.id}
                      onClick={() => void toggleSource(f)}
                      className={`inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 transition-colors disabled:opacity-50 ${
                        f.enabled
                          ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-800 hover:bg-emerald-500/20 dark:text-emerald-200"
                          : "border-line bg-surface text-ink-4 hover:border-accent hover:text-accent"
                      }`}
                    >
                      <span className={`size-1.5 rounded-full ${f.enabled ? "bg-emerald-500" : "bg-slate-400"}`} />
                      <span className="max-w-[160px] truncate">{f.name}</span>
                      <span className="font-semibold">{f.enabled ? "开" : "关"}</span>
                    </button>
                  ))}
                </div>
              )}

              {shownItems.length === 0 ? (
                <p className="mt-2 py-1.5 text-ui-caption text-ink-3">
                  暂无已同步热点，前往{" "}
                  <Link to="/hot" className="font-medium text-accent hover:underline">
                    热点页
                  </Link>{" "}
                  点击「立即刷新热点」或开启订阅源 →
                </p>
              ) : (
                <ol className="mt-2.5 grid grid-cols-1 gap-2 pb-1 sm:grid-cols-2 lg:grid-cols-3">
                  {shownItems.map((it, i) => (
                    <li key={it.id} className={i >= 3 ? "max-sm:hidden" : undefined}>
                      <div
                        role="button"
                        tabIndex={0}
                        onClick={() => void openReader(it, i)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter" || e.key === " ") {
                            e.preventDefault();
                            void openReader(it, i);
                          }
                        }}
                        className="group flex h-full min-w-0 cursor-pointer flex-col justify-between rounded-lg border border-line-soft bg-surface/75 px-3 py-2 transition-colors hover:border-accent/50 hover:bg-bg-sunk/70 active:bg-bg-sunk dark:hover:bg-bg-muted/40"
                      >
                        <div className="flex min-w-0 items-start gap-2">
                          <span className={`num mt-0.5 w-4 shrink-0 text-center leading-none ${RANK_COLOR[i] ?? "text-ui-body-sm font-bold text-rank-rest"}`}>
                            {i + 1}
                          </span>
                          <div className="min-w-0 flex-1">
                            <span className="line-clamp-2 block text-[13px] font-semibold leading-snug text-ink transition-colors group-hover:text-accent">
                              {it.titleZh || it.title}
                            </span>
                            {it.titleZh && it.titleZh !== it.title && (
                              <span className="mt-0.5 line-clamp-1 block text-[11px] leading-snug text-ink-4" title={it.title}>
                                {it.title}
                              </span>
                            )}
                          </div>
                        </div>
                        <div className="mt-2 flex items-center gap-1.5 pl-6 text-[11px] text-ink-4">
                          <span className="max-w-[105px] truncate rounded-full border border-line-soft bg-bg-sunk px-1.5 py-0 text-ink-2">
                            {it.feedName}
                          </span>
                          {it.matchedTags[0] && (
                            <span className="max-w-[72px] truncate rounded-full bg-accent-soft px-1.5 py-0 text-accent">
                              {it.matchedTags[0]}
                            </span>
                          )}
                          <span className="num ml-auto shrink-0 text-[11px] text-ink-4">{it.publishedAt.slice(5, 10)}</span>
                          <a
                            href={it.url}
                            target="_blank"
                            rel="noopener noreferrer"
                            onClick={(e) => e.stopPropagation()}
                            className="shrink-0 rounded px-1 py-0 text-ink-4 hover:bg-bg-sunk hover:text-accent"
                            title="直接打开原文"
                          >
                            ↗
                          </a>
                        </div>
                      </div>
                    </li>
                  ))}
                </ol>
              )}
            </>
          )}
        </section>

        {readerItem && (
          <div
            className="fixed inset-0 z-50 flex justify-end bg-black/40 backdrop-blur-[2px]"
            role="dialog"
            aria-modal="true"
            aria-label={readerItem.titleZh || readerItem.title}
            onClick={(e) => {
              if (e.target === e.currentTarget) setReaderIdx(null);
            }}
          >
            <div
              onTouchStart={drawerTouch.onTouchStart}
              onTouchEnd={drawerTouch.onTouchEnd}
              className="flex h-full w-full max-w-[820px] flex-col border-l border-line bg-surface shadow-2xl"
            >
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line-soft bg-bg-sunk/60 px-4 pb-2.5 pt-[max(10px,env(safe-area-inset-top))] text-ui-caption">
                <div className="flex min-w-0 flex-1 items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => setReaderIdx(null)}
                    className="inline-flex min-h-9 shrink-0 items-center rounded-lg border border-line bg-surface px-2.5 py-1 font-medium text-ink sm:hidden"
                    aria-label="返回"
                  >
                    ← 返回
                  </button>
                  <span className="truncate rounded-full border border-line-soft bg-surface px-2 py-0.5 text-[11px] font-medium text-ink-2">
                    {readerItem.feedName}
                  </span>
                  {readerData?.cached && (
                    <span className="hidden rounded bg-emerald-500/10 px-1.5 py-0 text-[11px] text-emerald-700 sm:inline-flex dark:text-emerald-300">
                      本地缓存
                    </span>
                  )}
                  {copiedMsg && (
                    <span className="text-[11px] font-medium text-emerald-700 dark:text-emerald-300">{copiedMsg}</span>
                  )}
                </div>
                <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                  {readerIdx !== null && readerIdx > 0 && (
                    <button
                      type="button"
                      onClick={() => void openReader(shownItems[readerIdx - 1]!, readerIdx - 1)}
                      className="hidden rounded border border-line bg-surface px-2.5 py-1 text-ink-2 hover:border-accent hover:text-accent sm:inline-flex"
                    >
                      ← 上一篇
                    </button>
                  )}
                  {readerIdx !== null && readerIdx < shownItems.length - 1 && (
                    <button
                      type="button"
                      onClick={() => void openReader(shownItems[readerIdx + 1]!, readerIdx + 1)}
                      className="hidden rounded border border-line bg-surface px-2.5 py-1 text-ink-2 hover:border-accent hover:text-accent sm:inline-flex"
                    >
                      下一篇 →
                    </button>
                  )}
                  <button
                    type="button"
                    disabled={readerLoading}
                    onClick={() => readerIdx !== null && void openReader(readerItem, readerIdx, true)}
                    className="rounded-md border border-line bg-surface px-2.5 py-1 font-medium text-ink-2 hover:border-accent hover:text-accent disabled:opacity-50"
                  >
                    重新抓取
                  </button>
                  <button
                    type="button"
                    disabled={!readerData?.contentMd}
                    onClick={() => {
                      if (!readerData?.contentMd) return;
                      void copyText(readerData.contentMd).then(() => setCopiedMsg("已复制 MD"));
                    }}
                    className="rounded-md border border-line bg-surface px-2.5 py-1 text-ink-2 hover:border-accent hover:text-accent disabled:opacity-50"
                  >
                    复制 MD
                  </button>
                  <a
                    href={readerTargetUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="hidden rounded-md border border-line bg-surface px-2.5 py-1 font-medium text-accent hover:border-accent sm:inline-flex"
                  >
                    原文 ↗
                  </a>
                  <button
                    type="button"
                    onClick={() => setReaderIdx(null)}
                    className="ml-0.5 hidden min-h-8 items-center rounded-md border border-line bg-surface px-3 py-1 font-medium text-ink hover:border-hot hover:text-hot sm:inline-flex"
                  >
                    关闭 ×
                  </button>
                </div>
              </div>

              <div className="flex-1 overflow-y-auto px-6 py-7 sm:px-10">
                <div className="mx-auto max-w-[680px]">
                  <header className="mb-5 border-b border-line-soft pb-4">
                    <h2 className="text-[21px] font-bold leading-snug text-ink">{readerItem.titleZh || readerItem.title}</h2>
                    {readerItem.titleZh && readerItem.titleZh !== readerItem.title && (
                      <p className="mt-1.5 text-ui-body-sm leading-relaxed text-ink-3">{readerItem.title}</p>
                    )}
                    <div className="mt-2.5 flex flex-wrap items-center gap-2 text-ui-caption text-ink-4">
                      <span className="font-medium text-ink-3">{readerItem.feedName}</span>
                      <span className="num">{readerItem.publishedAt.slice(0, 10)}</span>
                      {readerItem.matchedTags.slice(0, 4).map((tag) => (
                        <span key={tag} className="rounded-full border border-accent/25 bg-accent/10 px-2 py-0 text-[11px] text-accent">
                          {tag}
                        </span>
                      ))}
                    </div>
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
                      <p className="pt-2 text-ui-caption text-ink-4">正在零 Token 提取规范正文排版（首次抓取后自动缓存在本地数据库）…</p>
                    </div>
                  ) : readerError ? (
                    <div className="space-y-3 rounded-xl border border-rose-400/35 bg-rose-500/[0.06] p-5 text-ui-body-sm text-rose-700 dark:text-rose-300">
                      <p>{readerError}</p>
                      <div className="flex flex-wrap gap-2">
                        <button
                          type="button"
                          onClick={() => readerIdx !== null && void openReader(readerItem, readerIdx, true)}
                          className="rounded-lg border border-rose-400/40 bg-surface px-3 py-1.5 text-ui-caption font-medium text-ink hover:border-accent hover:text-accent"
                        >
                          重试抓取
                        </button>
                        <a
                          href={readerTargetUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="rounded-lg bg-accent px-3 py-1.5 text-ui-caption font-medium text-white hover:opacity-90"
                        >
                          直接打开原文 ↗
                        </a>
                      </div>
                    </div>
                  ) : (
                    <MarkdownPreview content={readerData?.contentMd ?? readerItem.summary ?? ""} variant="article" />
                  )}
                </div>
              </div>

              <div className="flex items-center justify-between gap-2 border-t border-line-soft bg-bg-sunk/70 px-4 pb-[max(12px,env(safe-area-inset-bottom))] pt-2.5 text-ui-caption">
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    disabled={readerIdx === null || readerIdx <= 0}
                    onClick={() => readerIdx !== null && readerIdx > 0 && void openReader(shownItems[readerIdx - 1]!, readerIdx - 1)}
                    className="inline-flex min-h-10 items-center rounded-lg border border-line bg-surface px-3 py-1.5 font-medium text-ink-2 hover:border-accent hover:text-accent active:bg-bg-sunk disabled:opacity-40"
                  >
                    ← 上一篇
                  </button>
                  <button
                    type="button"
                    disabled={readerIdx === null || readerIdx >= shownItems.length - 1}
                    onClick={() => readerIdx !== null && readerIdx < shownItems.length - 1 && void openReader(shownItems[readerIdx + 1]!, readerIdx + 1)}
                    className="inline-flex min-h-10 items-center rounded-lg border border-line bg-surface px-3 py-1.5 font-medium text-ink-2 hover:border-accent hover:text-accent active:bg-bg-sunk disabled:opacity-40"
                  >
                    下一篇 →
                  </button>
                </div>
                <div className="flex items-center gap-2">
                  <a
                    href={readerTargetUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex min-h-10 items-center rounded-lg border border-line bg-surface px-3 py-1.5 font-medium text-accent hover:border-accent"
                  >
                    原文 ↗
                  </a>
                  <button
                    type="button"
                    onClick={() => setReaderIdx(null)}
                    className="inline-flex min-h-10 items-center rounded-lg bg-ink px-4 py-1.5 font-semibold text-bg hover:opacity-90 active:opacity-85"
                  >
                    ✕ 关闭返回
                  </button>
                </div>
              </div>
            </div>
          </div>
        )}
      </>
    );
  }

  if (entries.length === 0) return null;
  const legacyShown = entries.slice(0, 6);
  const legacyTop = legacyShown[0];
  return (
    <section
      aria-labelledby="hot-topics"
      className="card relative mb-3 overflow-hidden bg-[radial-gradient(120%_90%_at_100%_0%,var(--hot-soft),transparent_55%)] px-3.5 py-2 lg:px-4"
    >
      <div className="flex min-w-0 items-center justify-between gap-2">
        <div className="flex min-w-0 flex-1 items-center gap-2">
          <button
            type="button"
            onClick={toggleExpanded}
            aria-expanded={expanded}
            className="inline-flex shrink-0 items-center gap-2 text-ui-body-sm font-semibold text-ink hover:text-accent"
          >
            <span className="live-dot text-hot" aria-hidden="true" />
            <span id="hot-topics">{t("当前热点", "Trending now")}</span>
          </button>
          {!expanded && legacyTop && (
            <Link viewTransition to={hrefOf(legacyTop)} className="hidden min-w-0 flex-1 truncate text-ui-caption text-ink-3 hover:text-accent md:inline-block">
              <span className="mr-1 font-semibold text-rank-1">1.</span>
              {legacyTop.title}
            </Link>
          )}
        </div>
        <div className="flex shrink-0 items-center gap-2 text-ui-caption">
          <button
            type="button"
            onClick={toggleExpanded}
            aria-expanded={expanded}
            className="rounded-full border border-line bg-surface px-2.5 py-0.5 text-[11px] font-medium text-ink-2 transition-colors hover:border-accent hover:text-accent"
          >
            {expanded ? "收起 ▴" : `展开 (${legacyShown.length}) ▾`}
          </button>
          <Link to="/hot" className="group inline-flex items-center gap-1 text-ink-3 transition-colors hover:text-accent">
            {t("完整榜单", "Full list")} <IconArrowRight size={13} className="transition-transform group-hover:translate-x-0.5" />
          </Link>
        </div>
      </div>
      {expanded && (
        <ol className="mt-2.5 grid grid-cols-1 gap-2 pb-1 sm:grid-cols-2 lg:grid-cols-3">
          {legacyShown.map((e, i) => (
            <li key={e.storyPublicId ?? e.itemId ?? e.rank} className={i >= 3 ? "max-sm:hidden" : undefined}>
              <Link viewTransition
                to={hrefOf(e)}
                className="group flex h-full min-w-0 flex-col justify-between rounded-lg border border-line-soft bg-surface/75 px-3 py-2 transition-colors hover:border-accent/50 hover:bg-bg-sunk/70 active:bg-bg-sunk dark:hover:bg-bg-muted/40"
              >
                <div className="flex min-w-0 items-start gap-2">
                  <span className={`num mt-0.5 w-4 shrink-0 text-center leading-none ${RANK_COLOR[i] ?? "text-ui-body-sm font-bold text-rank-rest"}`}>{e.rank}</span>
                  <span className="line-clamp-2 min-w-0 flex-1 text-[13px] font-semibold leading-snug text-ink transition-colors group-hover:text-accent">{e.title}</span>
                </div>
                <div className="mt-2 flex items-center justify-between gap-2 pl-6 text-[11px] text-ink-4">
                  <Faces participants={e.participants} total={e.participantCount} size={16} interactive={false} />
                  <span className="ml-auto flex shrink-0 items-center gap-1.5">
                    <span className="whitespace-nowrap text-right" title={t("热度指数", "Heat index")}>
                      <span className="num font-semibold text-ink-2">{formatCount(Math.round(e.heat), locale)}</span> {t("热度", "heat")}
                    </span>
                    <span className="flex w-4 justify-center">
                      <TrendMark trend={e.trend} />
                    </span>
                  </span>
                </div>
              </Link>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}
