import { useEffect, useState } from "react";
import type { HotStripEntry } from "@aihot/contracts/site";
import { IconArrowRight, IconMinus, IconTrendDown, IconTrendUp } from "../../components/icons";
import { Faces } from "../hot/Faces";
import { formatCount } from "../../lib/format";
import { Link } from "../../lib/link";
import { useLocale, useT } from "../../lib/i18n";
import { canSyncLocalServer } from "../../lib/local-state";
import type { HotNewsFeedItem, HotNewsResponse } from "../../../../../modules/evobio/shared/types";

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
  const [feedsOpen, setFeedsOpen] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);

  useEffect(() => {
    if (hotNews !== undefined) setLiveHot(hotNews);
  }, [hotNews]);

  useEffect(() => {
    if (hotNews === undefined || hotNews === null) return;
    if (!canSyncLocalServer()) return;
    let cancelled = false;
    void fetch("/api/site/evobio/hot-news?limit=8", { headers: { Accept: "application/json" } })
      .then(async (res) => {
        if (!res.ok) return;
        const json = (await res.json()) as HotNewsResponse;
        if (!cancelled) setLiveHot(json);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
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

  if (hotNews !== null && hotNews !== undefined && liveHot) {
    const enabledCount = liveHot.feeds.filter((f) => f.enabled).length;
    return (
      <section
        aria-labelledby="hot-topics"
        className="card relative mb-4 overflow-hidden bg-[radial-gradient(120%_90%_at_100%_0%,var(--hot-soft),transparent_55%)] px-3.5 pb-3 pt-2.5 lg:mb-6 lg:px-5 lg:pb-3.5 lg:pt-3"
      >
        <div className="flex flex-wrap items-center justify-between gap-2 lg:mb-1">
          <div className="flex min-w-0 items-center gap-2">
            <h2 id="hot-topics" className="flex items-center gap-2 text-ui-body-sm font-semibold text-ink">
              <span className="live-dot text-hot" aria-hidden="true" />
              {t("当前热点", "Trending now")}
            </h2>
            {liveHot.feeds.length > 0 && (
              <span className="num rounded-full border border-line-soft bg-bg-sunk px-2 py-0.5 text-[11px] text-ink-3">
                {enabledCount}/{liveHot.feeds.length} 源已开启
              </span>
            )}
          </div>
          <div className="flex items-center gap-3 text-ui-caption-lg">
            {liveHot.feeds.length > 0 && (
              <button
                type="button"
                onClick={() => setFeedsOpen((v) => !v)}
                className={`rounded-full border px-2 py-0.5 text-[11px] font-medium transition-colors ${
                  feedsOpen ? "border-accent bg-accent/10 text-accent" : "border-line bg-surface text-ink-3 hover:text-ink"
                }`}
              >
                订阅源开关 {feedsOpen ? "▴" : "▾"}
              </button>
            )}
            <Link to="/hot" className="group -my-2.5 -mr-1.5 inline-flex h-11 items-center gap-1 px-1.5 text-ink-3 transition-colors hover:text-accent lg:my-0 lg:mr-0 lg:h-auto lg:px-0 touch:h-11">
              {t("完整热点", "Full list")} <IconArrowRight size={13} className="transition-transform group-hover:translate-x-0.5" />
            </Link>
          </div>
        </div>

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

        {liveHot.items.length === 0 ? (
          <p className="py-2 text-ui-caption text-ink-3">
            暂无已同步热点，前往{" "}
            <Link to="/hot" className="font-medium text-accent hover:underline">
              热点页
            </Link>{" "}
            点击「立即刷新热点」或开启订阅源 →
          </p>
        ) : (
          <ol className="mt-2 grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
            {liveHot.items.slice(0, 6).map((it, i) => (
              <li key={it.id} className={i >= 3 ? "max-sm:hidden" : undefined}>
                <a
                  href={it.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="group flex h-full min-w-0 flex-col justify-between rounded-lg border border-line-soft bg-surface/75 px-3 py-2 transition-colors hover:border-accent/50 hover:bg-bg-sunk/70 active:bg-bg-sunk dark:hover:bg-bg-muted/40"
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
                    <span className="max-w-[115px] truncate rounded-full border border-line-soft bg-bg-sunk px-1.5 py-0 text-ink-2">
                      {it.feedName}
                    </span>
                    {it.matchedTags[0] && (
                      <span className="max-w-[80px] truncate rounded-full bg-accent-soft px-1.5 py-0 text-accent">
                        {it.matchedTags[0]}
                      </span>
                    )}
                    <span className="num ml-auto shrink-0 text-[11px] text-ink-4">{it.publishedAt.slice(5, 10)}</span>
                  </div>
                </a>
              </li>
            ))}
          </ol>
        )}
      </section>
    );
  }

  if (entries.length === 0) return null;
  return (
    <section
      aria-labelledby="hot-topics"
      className="card relative mb-4 overflow-hidden bg-[radial-gradient(120%_90%_at_100%_0%,var(--hot-soft),transparent_55%)] px-3.5 pb-3 pt-2.5 lg:mb-6 lg:px-5 lg:pb-3.5 lg:pt-3"
    >
      <div className="flex items-center justify-between lg:mb-1">
        <h2 id="hot-topics" className="flex items-center gap-2 text-ui-body-sm font-semibold text-ink">
          <span className="live-dot text-hot" aria-hidden="true" />
          {t("当前热点", "Trending now")}
        </h2>
        <Link to="/hot" className="group -my-2.5 -mr-1.5 inline-flex h-11 items-center gap-1 px-1.5 text-ui-caption-lg text-ink-3 transition-colors hover:text-accent lg:my-0 lg:mr-0 lg:h-auto lg:px-0 touch:h-11">
          {t("完整榜单", "Full list")} <IconArrowRight size={13} className="transition-transform group-hover:translate-x-0.5" />
        </Link>
      </div>
      <ol className="mt-2 grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
        {entries.slice(0, 6).map((e, i) => (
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
    </section>
  );
}
