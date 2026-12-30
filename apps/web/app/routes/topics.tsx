import { useMemo, useState } from "react";
import { namesEn } from "@aihot/contracts/i18n";
import { useLoaderData } from "react-router";
import { SITE, subjectAfter, withSubject } from "@aihot/site";
import { ENGLISH } from "@aihot/contracts/english";
import { TOPIC_GROUP_EN } from "@aihot/industry/english";
import { topicDefinition, topicName } from "@aihot/contracts/taxonomy";
import type { Route } from "./+types/topics";
import type { TopicGroup, TopicSummary, TopicsResponse } from "@aihot/contracts/site";
import type { TopicEnrichmentEntry, TopicsEnrichmentResponse } from "../../../../modules/evobio/shared/types";
import { apiGet, cachedPage, loadOr404, pagePathname } from "../lib/api.server";
import { pageReuse } from "../lib/page-reuse";
import { breadcrumbLd, pageMeta, siteUrl, titled } from "../lib/seo";
import { formatCount, relativeTime } from "../lib/format";
import { IconChevronRight } from "../components/icons";
import { IntentLink } from "../components/ui/IntentLink";
import { BrandMark } from "../components/BrandMark";
import { TrendSparklineSvg } from "../components/ui/ScholarlyMicroCharts";
import { PhoneBar } from "../components/shell/PhoneBar";
import { navUp } from "../components/shell/nav";
import type { Screen } from "../components/shell/screens";
import { apiIn, L, localeOf, localizePath, translator, useLocale, useT, type Locale } from "../lib/i18n";

export const handle: Screen = { home: navUp("/topics").tab, name: L("主题", "Topics") };
export { pageHeaders as headers } from "../lib/api.server";
export const { clientLoader, shouldRevalidate } = pageReuse<typeof loader>();

type TopicFilterMode = "all" | "active" | "core" | "rising";
type TopicSortMode = "core" | "recent" | "pool" | "growth";

const TREND_BADGE_META: Record<string, { label: string; cls: string }> = {
  surging: { label: "快速增长", cls: "bg-rose-500/15 text-rose-700 dark:text-rose-300" },
  emerging: { label: "潜在新兴", cls: "bg-amber-500/15 text-amber-700 dark:text-amber-300" },
  growing: { label: "持续增长", cls: "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300" },
  single_lab_spike: { label: "单团队集中", cls: "bg-purple-500/15 text-purple-700 dark:text-purple-300" },
};

const GROUP_DISPLAY_ORDER: Record<string, number> = {
  field: 0,
  company: 1,
  genre: 2,
};

export async function loader({ request }: { request: Request }) {
  const url = new URL(request.url);
  const rawMode = url.searchParams.get("mode");
  const mode: TopicFilterMode =
    rawMode === "active" || rawMode === "core" || rawMode === "rising" ? rawMode : "all";
  const [payload, enrichment] = await Promise.all([
    loadOr404<TopicsResponse>(apiIn("/topics", localeOf(pagePathname(request))), { signal: request.signal }),
    apiGet<TopicsEnrichmentResponse>("/api/site/evobio/topics/enrichment", { signal: request.signal }).catch(() => null),
  ]);
  return cachedPage(300, { ...payload, enrichment, mode });
}

function groupIn(g: TopicGroup, locale: Locale): TopicGroup {
  const en = locale === "en" ? TOPIC_GROUP_EN[g.key] : undefined;
  return en ? { ...g, name: en.name, blurb: en.blurb } : g;
}

export function meta({ loaderData, location }: Route.MetaArgs) {
  const locale = localeOf(location.pathname);
  const t = translator(locale);
  const title = t(SITE.topicsTitle, ENGLISH?.topicsTitle ?? SITE.topicsTitle);
  if (!loaderData) return [{ title: titled(title) }];
  const { groups, topics } = loaderData;
  const by = t(groups.map((g) => g.name).join("、"), namesEn(groups.map((g) => groupIn(g, locale).name)));
  const indexed = topics.filter((topic) => topic.indexable);
  const shown = indexed.length > 0 ? indexed : topics;
  const named = indexed.slice(0, 6).map((topic) => topicName(topic.slug, topic.name, locale).split(" / ")[0]).join(t("、", ", "));
  const base = siteUrl();
  const url = (path: string) => `${base}${localizePath(path, locale)}`;
  return pageMeta({
    locale,
    title,
    description: t(
      `按${by}整理 ${shown.length} 个${withSubject("主题")}${named ? `（含 ${named} 等）` : ""}，集中看各方向最新入库、精选与趋势走势。`,
      `${shown.length} ${SITE.subject} topics across ${by}${named ? `, including ${named}` : ""}: the latest ingested papers, top picks, and trends in each.`,
    ),
    path: "/topics",
    image: "/og/pages/topics.png",
    jsonLd: [
      {
        "@context": "https://schema.org",
        "@type": "CollectionPage",
        "@id": `${url("/topics")}#collection`,
        url: url("/topics"),
        name: t(withSubject("主题"), `${SITE.subject} Topics`),
        inLanguage: locale === "en" ? "en" : SITE.locale,
        isPartOf: { "@id": `${url("/")}#website` },
        mainEntity: {
          "@type": "ItemList",
          numberOfItems: indexed.length,
          itemListElement: indexed.map((topic, i) => ({ "@type": "ListItem", position: i + 1, name: topicName(topic.slug, topic.name, locale), url: url(`/topics/${topic.slug}`) })),
        },
      },
      breadcrumbLd([{ name: SITE.name, path: "/" }, { name: L("主题", "Topics"), path: "/topics" }], locale),
    ],
  });
}

const BACK = { to: "/more", label: L("我的", "Me") };

function isRisingTrend(enr: TopicEnrichmentEntry | undefined): boolean {
  const st = enr?.trend?.status;
  return st === "surging" || st === "emerging" || st === "growing";
}

function TopicCard({ topic, enr }: { topic: TopicSummary; enr?: TopicEnrichmentEntry }) {
  const t = useT();
  const locale = useLocale();
  const poolTotal = enr?.poolTotal ?? topic.total;
  const poolRecent = enr?.poolRecent ?? topic.recent;
  const latest = topic.latest ?? enr?.latestPool ?? null;
  const latestIsPoolFallback = !topic.latest && Boolean(enr?.latestPool);
  const trendBadge = enr?.trend ? TREND_BADGE_META[enr.trend.status] : null;
  const hasSpark = Boolean(enr?.trend?.sparkline && enr.trend.sparkline.length >= 2);
  const hasPoolOnly = topic.total === 0 && poolTotal > 0;
  const targetUrl = hasPoolOnly ? `/topics/${topic.slug}?view=pool` : `/topics/${topic.slug}`;

  return (
    <IntentLink
      viewTransition
      to={targetUrl}
      className={`group flex h-full items-center gap-3 py-3 pl-4 pr-3 transition-colors active:bg-bg-sunk md:card md:card-hover md:flex-col md:items-stretch md:gap-0 md:p-4 md:active:bg-surface ${
        enr?.isCoreFocus ? "md:border-accent/35 md:bg-accent/[0.02]" : ""
      }`}
    >
      {topic.brand && (
        <span className="flex shrink-0 md:hidden">
          <BrandMark brand={topic.brand} size={30} />
        </span>
      )}
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="flex flex-wrap items-center gap-1.5 text-ui-body-plus font-semibold text-ink transition-colors group-hover:text-accent md:text-ui-body-sm md:font-bold">
          {topic.brand && (
            <span className="hidden shrink-0 md:flex">
              <BrandMark brand={topic.brand} size={18} />
            </span>
          )}
          <span className="min-w-0 truncate">{topicName(topic.slug, topic.name, locale)}</span>
          {enr?.isCoreFocus && (
            <span
              className="shrink-0 rounded-full border border-amber-400/40 bg-amber-500/15 px-1.5 py-0 text-[10px] font-medium leading-[16px] text-amber-700 dark:text-amber-300"
              title="个人研究画像核心关注方向"
            >
              ★ 核心
            </span>
          )}
          {trendBadge && (
            <span className={`shrink-0 rounded-full px-1.5 py-0 text-[10px] font-medium leading-[16px] ${trendBadge.cls}`}>
              {trendBadge.label}
            </span>
          )}
          {enr?.software?.latestVersion && (
            <span className="mono shrink-0 rounded border border-line-soft bg-bg-sunk px-1.5 py-0 text-[10px] leading-[16px] text-ink-3">
              {enr.software.latestVersion}
            </span>
          )}
        </span>

        <span className="mt-1 line-clamp-2 min-h-[2.6em] flex-1 text-ui-caption-lg leading-[1.55] text-ink-3 md:mt-2 md:text-ui-caption md:text-ink-2">
          {latest ? (
            <>
              {latestIsPoolFallback && (
                <span className="mr-1 rounded bg-bg-sunk px-1 py-0 text-[10px] text-ink-4">最新入库</span>
              )}
              {latest.title}
            </>
          ) : (
            topicDefinition(topic.slug, topic.definition, locale)
          )}
        </span>

        {hasSpark && (
          <span className="mt-2 hidden items-center justify-between gap-2 md:flex">
            <TrendSparklineSvg
              fallbackPoints={enr!.trend!.sparkline}
              status={enr!.trend!.status}
              width={96}
              height={22}
            />
            <span className="num text-[10px] text-ink-4">
              {enr!.trend!.growthFold > 0 ? `${enr!.trend!.growthFold.toFixed(1)}x` : ""}
              {enr!.trend!.count30d > 0 ? ` · 30d ${enr!.trend!.count30d}` : ""}
            </span>
          </span>
        )}

        <span className="mt-2 flex flex-wrap items-center justify-between gap-x-2 gap-y-1 border-t border-line-soft/80 pt-2 text-[11px] text-ink-4 md:mt-2.5">
          <span className="num flex flex-wrap items-center gap-x-2">
            <span>
              入库 <strong className="font-semibold text-ink-2">{formatCount(poolTotal, locale)}</strong>
            </span>
            <span>
              精选 <strong className="font-semibold text-ink-3">{formatCount(topic.total, locale)}</strong>
            </span>
            {poolRecent > 0 && (
              <span className="text-emerald-700 dark:text-emerald-400">
                30d +{formatCount(poolRecent, locale)}
              </span>
            )}
          </span>
          {latest ? (
            <time dateTime={latest.at} suppressHydrationWarning className="shrink-0 text-[10px]">
              {relativeTime(latest.at, Date.now(), locale)}
            </time>
          ) : (
            <span className="text-[10px]">{t("待入库", "Pending")}</span>
          )}
        </span>
      </span>
      <IconChevronRight size={16} className="shrink-0 text-ink-4 md:hidden" />
    </IntentLink>
  );
}

export default function TopicsPage() {
  const t = useT();
  const locale = useLocale();
  const { groups, topics, enrichment, mode } = useLoaderData<typeof loader>();
  const [filterMode, setFilterMode] = useState<TopicFilterMode>(mode);
  const [sortMode, setSortMode] = useState<TopicSortMode>("core");
  const [query, setQuery] = useState("");
  const enrichMap = enrichment?.bySlug ?? {};

  const counts = useMemo(() => {
    let active = 0;
    let core = 0;
    let rising = 0;
    for (const tp of topics) {
      const enr = enrichMap[tp.slug];
      if ((enr?.poolTotal ?? tp.total) > 0) active++;
      if (enr?.isCoreFocus) core++;
      if (isRisingTrend(enr)) rising++;
    }
    return { all: topics.length, active, core, rising };
  }, [topics, enrichMap]);

  const visible = useMemo(() => {
    const q = query.trim().toLowerCase();
    return topics.filter((tp) => {
      const enr = enrichMap[tp.slug];
      if (filterMode === "active" && (enr?.poolTotal ?? tp.total) <= 0) return false;
      if (filterMode === "core" && !enr?.isCoreFocus) return false;
      if (filterMode === "rising" && !isRisingTrend(enr)) return false;
      if (q) {
        const hay = `${tp.name} ${tp.definition} ${tp.slug} ${enr?.trend?.name ?? ""} ${enr?.software?.name ?? ""}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [topics, enrichMap, filterMode, query]);

  const sortedGroups = useMemo(() => {
    return [...groups]
      .sort((a, b) => (GROUP_DISPLAY_ORDER[a.key] ?? 9) - (GROUP_DISPLAY_ORDER[b.key] ?? 9))
      .map((g) => {
        const items = [...visible.filter((tp) => tp.group === g.key)].sort((a, b) => {
          const ea = enrichMap[a.slug];
          const eb = enrichMap[b.slug];
          if (sortMode === "core") {
            const wa = ea?.personalWeight ?? 0;
            const wb = eb?.personalWeight ?? 0;
            if (wb !== wa) return wb - wa;
            const ra = ea?.poolRecent ?? a.recent;
            const rb = eb?.poolRecent ?? b.recent;
            if (rb !== ra) return rb - ra;
            return (eb?.poolTotal ?? b.total) - (ea?.poolTotal ?? a.total);
          }
          if (sortMode === "recent") {
            const ra = ea?.poolRecent ?? a.recent;
            const rb = eb?.poolRecent ?? b.recent;
            if (rb !== ra) return rb - ra;
            return (eb?.poolTotal ?? b.total) - (ea?.poolTotal ?? a.total);
          }
          if (sortMode === "pool") {
            return (eb?.poolTotal ?? b.total) - (ea?.poolTotal ?? a.total);
          }
          const ga = ea?.trend?.growthGAdj ?? -99;
          const gb = eb?.trend?.growthGAdj ?? -99;
          if (gb !== ga) return gb - ga;
          return (eb?.poolRecent ?? b.recent) - (ea?.poolRecent ?? a.recent);
        });
        return { ...groupIn(g, locale), items };
      })
      .filter((g) => g.items.length > 0);
  }, [groups, visible, enrichMap, sortMode, locale]);

  return (
    <div className="pb-12">
      <PhoneBar back={BACK} title={t("主题", "Topics")} />
      <header className="space-y-3 pb-2 pt-3 lg:pt-1">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <div>
            <h1 data-page-title="" className="text-ui-heading-lg font-semibold leading-[1.3] text-ink">
              {t(subjectAfter("按主题看"), `Browse ${SITE.subject} by Topic`)}
            </h1>
            <p className="mt-1 text-ui-label leading-relaxed text-ink-3">
              {t(
                "双口径展示全部入库量与 Top 5% 精选数，已打通科研趋势曲线、个人研究权重与生信软件版本。",
                "Dual counts for full pool and Top 5% picks, connected to trends, focus weights, and software versions.",
              )}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2 text-ui-caption">
            <IntentLink to="/trends" className="rounded-full border border-line bg-surface px-3 py-1 font-medium text-ink-2 hover:border-accent hover:text-accent">
              {t("科研趋势 →", "Trends →")}
            </IntentLink>
            <IntentLink to="/software" className="rounded-full border border-line bg-surface px-3 py-1 font-medium text-ink-2 hover:border-accent hover:text-accent">
              {t("软件追踪 →", "Software →")}
            </IntentLink>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 rounded-tile border border-line-soft bg-surface/85 p-2.5 text-ui-caption">
          <div className="flex flex-wrap items-center gap-1.5">
            {([
              ["all", `全部 (${counts.all})`],
              ["active", `已有入库 (${counts.active})`],
              ["core", `★ 核心关注 (${counts.core})`],
              ["rising", `趋势升温 (${counts.rising})`],
            ] as const).map(([key, label]) => (
              <button
                key={key}
                type="button"
                onClick={() => setFilterMode(key)}
                className={`rounded-full px-2.5 py-1 font-medium transition-colors ${
                  filterMode === key ? "bg-ink text-bg" : "border border-line bg-bg text-ink-2 hover:text-ink"
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="过滤主题名、定义或英文 slug..."
            className="min-w-[180px] flex-1 rounded-full border border-line bg-bg px-3 py-1 text-ink placeholder:text-ink-4 focus:border-accent focus:outline-none"
          />

          <select
            value={sortMode}
            onChange={(e) => setSortMode(e.target.value as TopicSortMode)}
            aria-label="排序方式"
            className="rounded-full border border-line bg-bg px-2.5 py-1 text-ink-2 focus:border-accent focus:outline-none"
          >
            <option value="core">排序：核心关注优先</option>
            <option value="recent">排序：近 30 天最活跃</option>
            <option value="pool">排序：总入库最多</option>
            <option value="growth">排序：趋势增速最快</option>
          </select>
        </div>

        {sortedGroups.length > 1 && (
          <div className="flex flex-wrap items-center gap-2 text-ui-caption text-ink-4">
            <span>快速跳转：</span>
            {sortedGroups.map((g) => (
              <a
                key={g.key}
                href={`#topics-${g.key}`}
                className="rounded-full bg-bg-sunk px-2.5 py-0.5 text-ink-2 transition-colors hover:bg-accent/15 hover:text-accent"
              >
                {g.name} <span className="num opacity-70">{g.items.length}</span>
              </a>
            ))}
          </div>
        )}
      </header>

      {sortedGroups.length === 0 ? (
        <div className="mt-6 rounded-card border border-dashed border-line-strong px-6 py-12 text-center text-ui-label text-ink-3">
          没有匹配的主题，请尝试清空筛选词或切换到「全部」。
        </div>
      ) : (
        sortedGroups.map((g) => (
          <section key={g.key} aria-labelledby={`topics-${g.key}`} className="scroll-mt-20 pt-7">
            <div className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5">
              <h2 id={`topics-${g.key}`} className="text-ui-body font-bold text-ink">
                {g.name}
                <span className="num ml-1.5 text-ui-caption font-normal text-ink-4">({g.items.length})</span>
              </h2>
              <p className="text-ui-caption text-ink-4">{g.blurb}</p>
            </div>
            <ul className="mt-3 divide-y divide-line-soft overflow-hidden rounded-card border border-line bg-surface md:mt-3.5 md:grid md:grid-cols-2 md:gap-3 md:divide-y-0 md:overflow-visible md:rounded-none md:border-0 md:bg-transparent lg:grid-cols-3 xl:grid-cols-4">
              {g.items.map((topic) => (
                <li key={topic.slug} className="min-w-0">
                  <TopicCard topic={topic} enr={enrichMap[topic.slug]} />
                </li>
              ))}
            </ul>
          </section>
        ))
      )}
    </div>
  );
}
