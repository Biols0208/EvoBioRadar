import { useEffect, useMemo, useState } from "react";
import { REPORTS, SEO_TITLES, SITE } from "@aihot/site";
import { ENGLISH, needsEnglish } from "@aihot/contracts/english";
import { TOPIC_GROUP_EN } from "@aihot/industry/english";
import { topicDefinition, topicName } from "@aihot/contracts/taxonomy";
import { data, redirect, useLoaderData, useNavigation } from "react-router";
import type { Route } from "./+types/topic";
import type { FeedItemSummary, TopicPage } from "@aihot/contracts/site";
import type { SynthesisResponse, TopicPoolResponse, TopicsEnrichmentResponse } from "../../../../modules/evobio/shared/types";
import { resolveEvobioDemandResponse } from "../../../../modules/evobio/web/client-utils";
import { apiGet, cachedPage, loadOr404, pagePathname } from "../lib/api.server";
import { pageReuse } from "../lib/page-reuse";
import { breadcrumbLd, pageMeta, titled, topicLd } from "../lib/seo";
import { poolTabValue } from "@aihot/contracts/pool-filters";
import { Link } from "../lib/link";
import { DayList, Pagination } from "../features/feed/DayList";
import { CompactFeedRow, FeedItem } from "../features/feed/FeedItem";
import { QuickPeekDrawer } from "../features/feed/QuickPeekDrawer";
import {
  feedGridClass,
  matchesScholarlyFilter,
  ScholarlyFeedToolbar,
  useFeedViewMode,
  type ScholarlyQuickFilter,
} from "../features/feed/ScholarlyFeedToolbar";
import { BrandMark } from "../components/BrandMark";
import { EmptyState } from "../components/ui/Page";
import { MarkdownPreview } from "../../../../modules/evobio/web/MarkdownPreview";
import { TrendSparklineSvg } from "../components/ui/ScholarlyMicroCharts";
import { beijingDate } from "@aihot/contracts/time";
import { monthDay, monthDayTime } from "../lib/format";
import { useReadSet } from "../lib/local-state";
import { useArchivedFeedbackIds, useScholarlyBadges } from "../lib/scholarly-badges";
import { BackLink } from "../components/shell/BackLink";
import { PhoneBar } from "../components/shell/PhoneBar";
import { navUp } from "../components/shell/nav";
import type { Screen } from "../components/shell/screens";
import type { TopicPagePart } from "../modules";
import { apiIn, localeOf, localizePath, pagePath, translator, useLocale, useT, type Locale } from "../lib/i18n";

const UP = navUp("/topics");
export const handle: Screen = { home: UP.tab };
export { pageHeaders as headers } from "../lib/api.server";
export const { clientLoader, shouldRevalidate } = pageReuse<typeof loader>();

const TREND_STATUS_LABEL: Record<string, { label: string; cls: string }> = {
  surging: { label: "快速增长", cls: "bg-rose-500/15 text-rose-700 dark:text-rose-300" },
  emerging: { label: "潜在新兴", cls: "bg-amber-500/15 text-amber-700 dark:text-amber-300" },
  growing: { label: "持续增长", cls: "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300" },
  single_lab_spike: { label: "单一团队集中", cls: "bg-purple-500/15 text-purple-700 dark:text-purple-300" },
  stable: { label: "相对稳定", cls: "bg-blue-500/15 text-blue-700 dark:text-blue-300" },
  cooling: { label: "热度回落", cls: "bg-slate-500/15 text-slate-700 dark:text-slate-300" },
  low_base: { label: "样本积累中", cls: "bg-bg-sunk text-ink-3" },
};

export async function loader({ params, request }: Route.LoaderArgs) {
  const upstream = new Headers();
  if (/[\u0000-\u001f\u007f]/.test(params.slug)) throw data({ message: "not_found" }, { status: 404 });
  const page = params.page ? Number(params.page) : 1;
  if (params.page !== undefined && (!/^\d+$/.test(params.page) || page < 1)) throw data({ message: "not_found" }, { status: 404 });
  const locale = localeOf(pagePathname(request));
  const url = new URL(request.url);
  const requestedView = url.searchParams.get("view") === "pool" ? "pool" : "selected";
  const pageAt = (p: string) => localizePath(p === "1" ? `/topics/${encodeURIComponent(params.slug)}` : `/topics/${encodeURIComponent(params.slug)}/page/${p}`, locale);
  if (params.page === "1") throw redirect(pageAt("1"), 308);

  const [pageData, enrichment] = await Promise.all([
    loadOr404<TopicPage>(apiIn(`/topics/${encodeURIComponent(params.slug)}?page=${page}`, locale), { responseHeaders: upstream, signal: request.signal, merged: pageAt }),
    apiGet<TopicsEnrichmentResponse>("/api/site/evobio/topics/enrichment", { signal: request.signal }).catch(() => null),
  ]);

  const shouldPrefetchPool = requestedView === "pool" || (pageData.items.length === 0 && page === 1);
  const initialPool = shouldPrefetchPool
    ? await apiGet<TopicPoolResponse>(`/api/site/evobio/topics/${encodeURIComponent(params.slug)}/pool?page=1&limit=24`, { signal: request.signal }).catch(() => null)
    : null;

  return cachedPage(
    page === 1 ? 300 : 120,
    {
      data: pageData,
      enrichment: enrichment?.bySlug[params.slug] ?? null,
      initialView: (shouldPrefetchPool && (requestedView === "pool" || (initialPool?.total ?? 0) > 0)) ? "pool" : "selected",
      initialPool,
    },
    upstream,
  );
}

const PARTS = Object.values(import.meta.glob<readonly { name: string; part: TopicPagePart }[]>(
  "../../../../site/modules/web-topic.ts", { eager: true, import: "topicParts" },
)).flat();

type Part = TopicPagePart & { key: string; data: unknown };

function partsOf(data: TopicPage): Part[] {
  return PARTS.flatMap(({ name, part }) => {
    const value = data.modules[name];
    return value !== undefined && part.shows(value, data.topic) ? [{ ...part, key: name, data: value }] : [];
  });
}

function description(data: TopicPage, parts: Part[], locale: Locale): string {
  const { topic } = data;
  const t = translator(locale);
  let text = topicDefinition(topic.slug, topic.definition, locale);
  const partHeadlines = parts.flatMap((p) => p.news(p.data));
  const enHeadlines = locale === "en"
    ? [...new Set([...partHeadlines, ...data.items.map((item) => item.title)])]
      .map((title) => title.trim().replace(/[。.]$/u, ""))
      .filter((title) => title && !needsEnglish(title))
      .slice(0, 2)
    : [];
  const news = locale === "zh"
    ? partHeadlines.slice(0, 2).map((title) => title.replace(/[。.]$/u, "")).join(t("；", "; "))
    : enHeadlines.join("; ");
  if (news && topic.latest) {
    text = t(
      `${monthDay(beijingDate(topic.latest.at))}更新：${news}。${topic.definition}`,
      `Updated ${monthDay(beijingDate(topic.latest.at), Date.now(), "en")}: ${news}. ${text}`,
    );
  } else if (locale === "en" && news) {
    text = `${news}. ${text}`;
  } else if (locale === "en" && partHeadlines.length && topic.latest) {
    text = `Updated ${monthDay(beijingDate(topic.latest.at), Date.now(), "en")}. ${text}`;
  }
  return text.length > 150 ? `${text.slice(0, 149)}…` : text;
}

export function meta({ loaderData, location }: Route.MetaArgs) {
  const locale = localeOf(location.pathname);
  const t = translator(locale);
  if (!loaderData) return [{ title: titled(t("主题不存在", "Topic not found")) }, { name: "robots", content: "noindex" }];
  const data = loaderData.data;
  const { topic, page } = data;
  const name = topicName(topic.slug, topic.name, locale);
  const parts = partsOf(data);
  const path = page > 1 ? `/topics/${topic.slug}/page/${page}` : `/topics/${topic.slug}`;
  const text = page > 1 ? t(`${topic.name} 精选归档（第 ${page} 页）。${topic.definition}`, `${name}: top picks archive, page ${page}. ${topicDefinition(topic.slug, topic.definition, locale)}`) : description(data, parts, locale);
  const crumbs = breadcrumbLd([{ name: SITE.name, path: "/" }, ...UP.crumbs, { name, path: `/topics/${topic.slug}` }], locale);
  const updated = topic.latest ? monthDay(beijingDate(topic.latest.at), Date.now(), locale) : null;
  return pageMeta({
    locale,
    title: page > 1
      ? t(`${topic.name} 精选 · 第 ${page} 页`, `${name} Top Picks · Page ${page}`)
      : t(SEO_TITLES.topic(topic.name, topic.group, updated), ENGLISH?.seoTitles.topic(name, topic.group, updated) ?? SEO_TITLES.topic(name, topic.group, updated)),
    description: text,
    path,
    image: `/og/topics/${topic.slug}.png`,
    noindex: !topic.indexable || page > 1,
    jsonLd: page > 1
      ? crumbs
      : [
          topicLd({
            locale,
            path,
            name: t(`${topic.name} 最新动态`, `${name}: Latest News`),
            description: text,
            dateModified: topic.latest?.at ?? null,
            lists: parts.map((p) => ({ name: t(p.name), entries: p.entries(p.data) })),
          }),
          crumbs,
        ],
  });
}

export default function TopicRoute() {
  const t = useT();
  const locale = useLocale();
  const { data, enrichment, initialView, initialPool } = useLoaderData<typeof loader>();
  const { topic, items, page, pageCount, pageSize } = data;
  const name = topicName(topic.slug, topic.name, locale);
  const selectedEn = ENGLISH?.reports.metricUnits.selectedCount;
  const parts = partsOf(data);
  const href = (p: number) => (p <= 1 ? `/topics/${topic.slug}` : `/topics/${topic.slug}/page/${p}`);
  const first = (page - 1) * pageSize + 1;
  const last = first + items.length - 1;
  const navigation = useNavigation();
  const paging = navigation.state === "loading" && !!navigation.location && pagePath(navigation.location.pathname).startsWith(`/topics/${topic.slug}`);

  const [viewModeTab, setViewModeTab] = useState<"selected" | "pool">(initialView as "selected" | "pool");
  const [poolState, setPoolState] = useState<{
    page: number;
    total: number;
    pageCount: number;
    items: FeedItemSummary[];
    loading: boolean;
    error: string | null;
  }>({
    page: initialPool?.page ?? 1,
    total: initialPool?.total ?? enrichment?.poolTotal ?? topic.poolTotal,
    pageCount: initialPool?.pageCount ?? 1,
    items: (initialPool?.items as FeedItemSummary[] | undefined) ?? [],
    loading: false,
    error: null,
  });
  const [poolQuery, setPoolQuery] = useState("");
  const [quickFilter, setQuickFilter] = useState<ScholarlyQuickFilter>("all");
  const [feedViewMode, setFeedViewMode] = useFeedViewMode();
  const [hideRead, setHideRead] = useState(false);
  const [hideAnnotated, setHideAnnotated] = useState(false);
  const [peekIndex, setPeekIndex] = useState<number | null>(null);
  const [synBusy, setSynBusy] = useState(false);
  const [synResult, setSynResult] = useState<SynthesisResponse | null>(null);

  const readIds = useReadSet();
  const archivedIds = useArchivedFeedbackIds();
  const poolItemIds = useMemo(() => poolState.items.map((x) => x.id), [poolState.items]);
  const badges = useScholarlyBadges(poolItemIds);

  useEffect(() => {
    setViewModeTab(initialView as "selected" | "pool");
    setPoolState({
      page: initialPool?.page ?? 1,
      total: initialPool?.total ?? enrichment?.poolTotal ?? topic.poolTotal,
      pageCount: initialPool?.pageCount ?? 1,
      items: (initialPool?.items as FeedItemSummary[] | undefined) ?? [],
      loading: false,
      error: null,
    });
    setSynResult(null);
    setPeekIndex(null);
  }, [topic.slug, initialView, initialPool]);

  const loadPoolPage = async (nextPage: number, qOverride?: string) => {
    const q = (qOverride !== undefined ? qOverride : poolQuery).trim();
    setPoolState((prev) => ({ ...prev, loading: true, error: null }));
    try {
      const qs = new URLSearchParams({ page: String(nextPage), limit: "24" });
      if (q) qs.set("q", q);
      const res = await fetch(`/api/site/evobio/topics/${encodeURIComponent(topic.slug)}/pool?${qs.toString()}`);
      if (!res.ok) {
        setPoolState((prev) => ({ ...prev, loading: false, error: `加载失败（HTTP ${res.status}）` }));
        return;
      }
      const json = (await res.json()) as TopicPoolResponse;
      setPoolState({
        page: json.page,
        total: json.total,
        pageCount: json.pageCount,
        items: (json.items as FeedItemSummary[]) ?? [],
        loading: false,
        error: null,
      });
    } catch {
      setPoolState((prev) => ({ ...prev, loading: false, error: "网络异常，请稍后重试。" }));
    }
  };

  const switchToPool = () => {
    setViewModeTab("pool");
    if (poolState.items.length === 0 && !poolState.loading) {
      void loadPoolPage(1);
    }
  };

  const runTopicSynthesis = async () => {
    setSynBusy(true);
    setSynResult(null);
    try {
      const res = await fetch("/api/site/evobio/synthesis/generate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          mode: "deterministic",
          sourceType: "industry_topic",
          sourceValue: topic.slug,
          limit: 15,
        }),
      });
      const resolved = await resolveEvobioDemandResponse<SynthesisResponse>(res);
      if (!resolved.ok || !resolved.data) {
        setSynResult({
          ok: false,
          mode: "deterministic",
          paperCount: 0,
          title: `专题综述：${topic.name}`,
          markdown: "",
          tokensUsed: 0,
          error: resolved.error ?? "生成失败，请稍后重试。",
        });
        return;
      }
      setSynResult(resolved.data);
    } catch {
      setSynResult({
        ok: false,
        mode: "deterministic",
        paperCount: 0,
        title: `专题综述：${topic.name}`,
        markdown: "",
        tokensUsed: 0,
        error: "生成失败，请稍后重试。",
      });
    } finally {
      setSynBusy(false);
    }
  };

  const poolFilterCounts = useMemo(() => {
    const out: Record<ScholarlyQuickFilter, number> = {
      all: poolState.items.length,
      preprint: 0,
      published: 0,
      code: 0,
      high_rel: 0,
      unread: 0,
    };
    for (const it of poolState.items) {
      const b = badges[it.id];
      const isRead = readIds.has(it.id);
      if (!isRead) out.unread++;
      if (b?.versionStatus === "preprint_only" || b?.isPreprint) out.preprint++;
      if (b?.versionStatus === "published" || b?.versionStatus === "preprint_and_published") out.published++;
      if (b?.hasCode) out.code++;
      if (b?.relevanceScore !== null && b?.relevanceScore !== undefined && b.relevanceScore >= 70) out.high_rel++;
    }
    return out;
  }, [poolState.items, badges, readIds]);

  const visiblePoolItems = useMemo(() => {
    return poolState.items.filter((it) => {
      if (archivedIds.has(it.id)) return false;
      const isRead = readIds.has(it.id);
      const b = badges[it.id];
      if (hideRead && isRead) return false;
      if (hideAnnotated && Boolean(b?.feedbackLabel)) return false;
      return matchesScholarlyFilter(it, b, quickFilter, isRead);
    });
  }, [poolState.items, archivedIds, readIds, badges, hideRead, hideAnnotated, quickFilter]);

  const effectivePoolTotal = enrichment?.poolTotal ?? topic.poolTotal;
  const trendMeta = enrichment?.trend ? (TREND_STATUS_LABEL[enrichment.trend.status] ?? { label: enrichment.trend.status, cls: "bg-bg-sunk text-ink-3" }) : null;
  const allSearchHref = topic.group === "field"
    ? `/all?tab=${poolTabValue({ fields: [topic.slug] })}`
    : `/all?q=${encodeURIComponent(topic.name.split(" / ")[0] ?? topic.name)}`;

  return (
    <div className="pb-10">
      <PhoneBar back={{ to: UP.to, label: UP.back }} title={name} />
      <BackLink to={UP.to} label={t(`返回${t(UP.back)}`, `Back to ${t(UP.name)}`)} showPrevious={false} />
      <header className="flex flex-wrap items-end justify-between gap-x-6 gap-y-2 pb-4 pt-3 lg:pt-1">
        <div className="min-w-0 max-w-[820px]">
          <p className="flex flex-wrap items-center gap-2 text-ui-caption font-semibold tracking-[0.08em] text-accent">
            <span>{t(topic.groupName, TOPIC_GROUP_EN[topic.group]?.name ?? topic.groupName)}</span>
            {enrichment?.isCoreFocus && (
              <span className="rounded-full border border-amber-400/40 bg-amber-500/15 px-2 py-0 text-[11px] font-medium tracking-normal text-amber-700 dark:text-amber-300">
                ★ 核心关注
              </span>
            )}
          </p>
          <h1 data-page-title="" className="mt-1.5 flex items-center gap-3 text-ui-heading-lg font-bold leading-[1.3] tracking-[-0.01em] text-ink lg:text-ui-title-2">
            {topic.brand && <BrandMark brand={topic.brand} size={34} />}
            <span>
              {t(
                <>
                  {topic.name}{" "}
                  <span className="whitespace-nowrap font-semibold text-ink-4">专题动态</span>
                </>,
                <>{name}</>,
              )}
            </span>
          </h1>
          <p className="mt-1.5 text-pretty text-ui-label-lg leading-relaxed text-ink-3">{topicDefinition(topic.slug, topic.definition, locale)}</p>
          <p className="mt-2.5 flex flex-wrap gap-x-4 gap-y-1 text-ui-caption-lg text-ink-4">
            <span>
              <span className="num font-semibold text-ink-2">{effectivePoolTotal.toLocaleString(t("zh-CN", "en-US"))}</span> 篇入库
            </span>
            <span>
              <span className="num font-semibold text-ink-2">{topic.total.toLocaleString(t("zh-CN", "en-US"))}</span>{t(` ${REPORTS.metricUnits.selectedCount}`, ` ${selectedEn ? (topic.total === 1 ? selectedEn.one : selectedEn.many) : REPORTS.metricUnits.selectedCount}`)}
            </span>
            <span>
              近 30 天入库 <span className="num font-semibold text-ink-2">{(enrichment?.poolRecent ?? topic.recent).toLocaleString("zh-CN")}</span> 条
            </span>
            <Link to={allSearchHref} rel="nofollow" className="relative text-accent hover:underline">
              去全部论文检索 <span aria-hidden="true">→</span>
            </Link>
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2 text-ui-caption">
          <button
            type="button"
            disabled={synBusy}
            onClick={() => void runTopicSynthesis()}
            className="rounded-full border border-accent/40 bg-accent/10 px-3 py-1.5 font-medium text-accent transition-colors hover:bg-accent/20 disabled:opacity-50"
          >
            {synBusy ? "生成综述中..." : "0-Token 专题进展综述"}
          </button>
          {topic.latest && (
            <span className="text-ink-4">
              {t(
                <><time dateTime={topic.latest.at} className="num">{monthDayTime(topic.latest.at)}</time> 更新</>,
                <>Updated <time dateTime={topic.latest.at} className="num">{monthDayTime(topic.latest.at, "en")}</time> GMT+8</>,
              )}
            </span>
          )}
        </div>
      </header>

      {/* Topic linkage & briefing strip */}
      {(enrichment?.personalHint || enrichment?.trend || enrichment?.software) && (
        <section className="mb-5 flex flex-wrap items-center justify-between gap-3 rounded-card border border-line bg-surface px-4 py-3 text-ui-caption-lg">
          <div className="min-w-0 flex-1 space-y-1">
            {enrichment.personalHint && (
              <p className="text-ink-2">
                <span className="mr-1.5 rounded bg-amber-500/15 px-1.5 py-0.5 text-[11px] font-medium text-amber-700 dark:text-amber-300">
                  研究关联提示
                </span>
                {enrichment.personalHint}
              </p>
            )}
            <div className="flex flex-wrap items-center gap-2 text-ui-caption">
              {enrichment.trend && trendMeta && (
                <>
                  <span className={`rounded-full px-2 py-0.5 font-medium ${trendMeta.cls}`}>
                    趋势：{trendMeta.label}
                  </span>
                  <span className="num text-ink-3">
                    {enrichment.trend.growthFold.toFixed(2)}x · 近 30 天 {enrichment.trend.count30d} 篇
                  </span>
                  <Link
                    to={`/trends?topic=${encodeURIComponent(enrichment.trend.slug)}`}
                    className="font-medium text-accent hover:underline"
                  >
                    查看 10 年趋势详情 →
                  </Link>
                </>
              )}
              {enrichment.software && (
                <>
                  <span className="mono rounded border border-line-soft bg-bg-sunk px-2 py-0.5 text-ink-2">
                    {enrichment.software.name}
                    {enrichment.software.latestVersion ? ` ${enrichment.software.latestVersion}` : ""}
                  </span>
                  <Link to="/software" className="font-medium text-accent hover:underline">
                    前往软件追踪 →
                  </Link>
                </>
              )}
            </div>
          </div>
          {enrichment.trend && enrichment.trend.sparkline.length >= 2 && (
            <TrendSparklineSvg
              fallbackPoints={enrichment.trend.sparkline}
              status={enrichment.trend.status}
              width={120}
              height={32}
            />
          )}
        </section>
      )}

      {/* Zero-token synthesis panel */}
      {synResult && (
        <section className="mb-5 space-y-3 rounded-card border border-accent/35 bg-surface p-4 text-ui-caption-lg">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line-soft pb-2">
            <span className="font-semibold text-ink">
              {synResult.title}
              <span className="num ml-2 text-ui-caption font-normal text-ink-4">纳入 {synResult.paperCount} 篇 · 0 Token</span>
            </span>
            <div className="flex items-center gap-2 text-ui-caption">
              {synResult.markdown && (
                <button
                  type="button"
                  onClick={() => {
                    const blob = new Blob([synResult.markdown], { type: "text/markdown;charset=utf-8" });
                    const a = document.createElement("a");
                    a.href = URL.createObjectURL(blob);
                    a.download = `topic-${topic.slug}-synthesis.md`;
                    a.click();
                    URL.revokeObjectURL(a.href);
                  }}
                  className="rounded border border-line px-2 py-0.5 text-ink-2 hover:border-accent hover:text-accent"
                >
                  下载 .md
                </button>
              )}
              <button type="button" onClick={() => setSynResult(null)} className="text-ink-4 hover:text-ink">
                关闭 ×
              </button>
            </div>
          </div>
          {synResult.error ? (
            <p className="text-hot">{synResult.error}</p>
          ) : (
            <div className="max-h-[420px] overflow-y-auto pr-1">
              <MarkdownPreview content={synResult.markdown} />
            </div>
          )}
        </section>
      )}

      {/* View toggle: Top 5% Selected vs Full Pool */}
      <div className="mb-4 flex flex-wrap items-center justify-between gap-2 border-b border-line-soft pb-3 text-ui-caption">
        <div className="inline-flex rounded-full border border-line bg-surface p-0.5">
          <button
            type="button"
            onClick={() => setViewModeTab("selected")}
            className={`rounded-full px-3 py-1.5 font-medium transition-colors ${
              viewModeTab === "selected" ? "bg-ink text-bg" : "text-ink-2 hover:text-ink"
            }`}
          >
            精选 Top 5% <span className="num ml-1 opacity-75">{topic.total}</span>
          </button>
          <button
            type="button"
            onClick={switchToPool}
            className={`rounded-full px-3 py-1.5 font-medium transition-colors ${
              viewModeTab === "pool" ? "bg-ink text-bg" : "text-ink-2 hover:text-ink"
            }`}
          >
            全部入库 <span className="num ml-1 opacity-75">{effectivePoolTotal}</span>
          </button>
        </div>

        {viewModeTab === "pool" && (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void loadPoolPage(1);
            }}
            className="flex flex-1 flex-wrap items-center justify-end gap-2 sm:max-w-[360px]"
          >
            <input
              type="search"
              value={poolQuery}
              onChange={(e) => setPoolQuery(e.target.value)}
              placeholder="在本主题内检索标题或摘要..."
              className="min-w-[160px] flex-1 rounded-full border border-line bg-surface px-3 py-1 text-ink placeholder:text-ink-4 focus:border-accent focus:outline-none"
            />
            <button
              type="submit"
              disabled={poolState.loading}
              className="rounded-full bg-accent px-3 py-1 font-medium text-white hover:opacity-90 disabled:opacity-50"
            >
              筛选
            </button>
          </form>
        )}
      </div>

      {viewModeTab === "selected" ? (
        <>
          {parts.map((p) => (
            <div key={`${p.key}:${topic.slug}`} className="mb-8">
              <p.Block data={p.data} topic={topic} />
            </div>
          ))}

          <h2 className="sr-only">{page === 1 ? t(`${topic.name}的精选`, `Top picks on ${name}`) : t(`精选归档 · 第 ${page} 页`, `Top picks archive · Page ${page}`)}</h2>
          <div className={`transition-opacity ${paging ? "opacity-55 delay-150" : ""}`}>
            {items.length === 0 ? (
              <div className="space-y-3 rounded-card border border-dashed border-line-strong px-6 py-12 text-center">
                <p className="text-ui-label text-ink-3">该主题当前暂无进入 Top 5% 精选的论文。</p>
                {effectivePoolTotal > 0 && (
                  <button
                    type="button"
                    onClick={switchToPool}
                    className="rounded-full bg-accent px-4 py-1.5 text-ui-caption font-medium text-white hover:opacity-90"
                  >
                    查看全部入库 ({effectivePoolTotal} 篇) →
                  </button>
                )}
              </div>
            ) : (
              <DayList
                items={items}
                rows={data.rows}
                tagTopics={data.tagTopics}
                currentTopicSlug={topic.slug}
                headerAside={<span className="num whitespace-nowrap">{t(
                  <>第 {first}–{last} 条<span className="hidden sm:inline"> · 共 {topic.total.toLocaleString("zh-CN")} 条</span></>,
                  <>Items {first.toLocaleString("en-US")}–{last.toLocaleString("en-US")}<span className="hidden sm:inline"> of {topic.total.toLocaleString("en-US")}</span></>,
                )}</span>}
              />
            )}
          </div>
          <Pagination page={page} pageCount={pageCount} href={href} />
        </>
      ) : (
        <div className="space-y-3">
          <ScholarlyFeedToolbar
            filter={quickFilter}
            onFilterChange={setQuickFilter}
            viewMode={feedViewMode}
            onViewModeChange={setFeedViewMode}
            counts={poolFilterCounts}
            extraControls={
              <>
                <button
                  type="button"
                  onClick={() => setHideRead((v) => !v)}
                  className={`rounded-full px-2.5 py-1 font-medium transition-colors ${
                    hideRead ? "bg-accent/15 text-accent" : "text-ink-3 hover:bg-bg-sunk hover:text-ink"
                  }`}
                >
                  {hideRead ? "✓ 已隐藏已读" : "隐藏已读"}
                </button>
                <button
                  type="button"
                  onClick={() => setHideAnnotated((v) => !v)}
                  className={`rounded-full px-2.5 py-1 font-medium transition-colors ${
                    hideAnnotated ? "bg-accent/15 text-accent" : "text-ink-3 hover:bg-bg-sunk hover:text-ink"
                  }`}
                >
                  {hideAnnotated ? "✓ 已隐藏已标" : "隐藏已标"}
                </button>
              </>
            }
          />

          {poolState.error && (
            <div className="rounded-lg border border-rose-400/35 bg-rose-500/[0.06] px-3 py-2 text-ui-caption text-rose-700 dark:text-rose-300">
              {poolState.error}
            </div>
          )}

          {poolState.loading ? (
            <div className="card p-10 text-center text-ui-label text-ink-3">正在加载本主题全部入库文献…</div>
          ) : visiblePoolItems.length === 0 ? (
            <div className="lg:card">
              <EmptyState title="当前筛选条件下暂无匹配的入库文献" />
            </div>
          ) : feedViewMode === "compact" ? (
            <div className="divide-y divide-line-soft overflow-hidden rounded-card border border-line bg-surface">
              {visiblePoolItems.map((it, idx) => (
                <CompactFeedRow
                  key={it.id}
                  item={it}
                  read={readIds.has(it.id)}
                  onPreview={() => setPeekIndex(idx)}
                />
              ))}
            </div>
          ) : (
            <div className={feedGridClass(feedViewMode)}>
              {visiblePoolItems.map((it, idx) => (
                <FeedItem
                  key={it.id}
                  item={it}
                  read={readIds.has(it.id)}
                  showTags
                  currentTopicSlug={topic.slug}
                  dense={feedViewMode === "card3"}
                  onPreview={() => setPeekIndex(idx)}
                />
              ))}
            </div>
          )}

          {poolState.pageCount > 1 && (
            <div className="flex items-center justify-center gap-3 pt-4 text-ui-caption">
              <button
                type="button"
                disabled={poolState.page <= 1 || poolState.loading}
                onClick={() => void loadPoolPage(poolState.page - 1)}
                className="rounded-full border border-line bg-surface px-3 py-1.5 text-ink-2 hover:border-accent hover:text-accent disabled:opacity-40"
              >
                ← 上一页
              </button>
              <span className="num text-ink-3">
                第 {poolState.page} / {poolState.pageCount} 页 · 共 {poolState.total} 篇
              </span>
              <button
                type="button"
                disabled={poolState.page >= poolState.pageCount || poolState.loading}
                onClick={() => void loadPoolPage(poolState.page + 1)}
                className="rounded-full border border-line bg-surface px-3 py-1.5 text-ink-2 hover:border-accent hover:text-accent disabled:opacity-40"
              >
                下一页 →
              </button>
            </div>
          )}
        </div>
      )}

      <QuickPeekDrawer
        item={peekIndex !== null ? (visiblePoolItems[peekIndex] ?? null) : null}
        onClose={() => setPeekIndex(null)}
        hasPrev={peekIndex !== null && peekIndex > 0}
        hasNext={peekIndex !== null && peekIndex < visiblePoolItems.length - 1}
        onPrev={() => setPeekIndex((i) => (i !== null && i > 0 ? i - 1 : i))}
        onNext={() => setPeekIndex((i) => (i !== null && i < visiblePoolItems.length - 1 ? i + 1 : i))}
      />
    </div>
  );
}
