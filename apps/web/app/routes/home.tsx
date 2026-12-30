import { useEffect, useState } from "react";
import { redirect, useLoaderData } from "react-router";
import { SITE } from "@aihot/site";
import type { Route } from "./+types/home";
import type { TimelineResponse } from "@aihot/contracts/site";
import { displayTagIn } from "@aihot/contracts/taxonomy";
import { apiGet, cachedPage, loadOr404, pagePathname } from "../lib/api.server";
import { pageReuse } from "../lib/page-reuse";
import { filterKeep, filterParams, hasFeedFilters, itemListLd, listPath, pageMeta, readFilters, siteLd } from "../lib/seo";
import { hotInNav } from "../components/shell/nav";
import type { Screen } from "../components/shell/screens";
import { Timeline } from "../features/feed/Timeline";
import { HotTopics } from "../features/feed/HotTopics";
import { MorningBriefingView } from "../features/feed/MorningBriefingView";
import { ResearchCalendarStrip } from "../features/feed/ResearchCalendarStrip";
import { TodayBriefingBar } from "../components/ui/TodayBriefingBar";
import { ActiveFilters, CategoryTabs, FeedBar, SearchField, TagClear } from "../features/feed/Filters";
import { apiIn, L, localeOf, localizePath, translator, useLocale, useT } from "../lib/i18n";
import type { HotNewsResponse } from "../../../../modules/evobio/shared/types";

export const handle: Screen = { tab: "featured", name: L("精选", "Top Picks") };
export { pageHeaders as headers } from "../lib/api.server";
export const { clientLoader, shouldRevalidate } = pageReuse<typeof loader>();

export async function loader({ request }: Route.LoaderArgs) {
  const url = new URL(request.url);
  const locale = localeOf(pagePathname(request));
  const q = url.searchParams.get("q");
  // Search lives on /all; keep the parameters so old links still land on results.
  if (q && q.trim()) throw redirect(localizePath(`/all${url.search}`, locale));
  const filters = readFilters(url.searchParams);
  const upstream = new Headers();
  const [data, hotNews] = await Promise.all([
    loadOr404<TimelineResponse>(listPath(apiIn("/timeline", locale), filterParams(filters)), { responseHeaders: upstream, signal: request.signal }),
    apiGet<HotNewsResponse>("/api/site/evobio/hot-news?limit=8", { signal: request.signal }).catch(() => null),
  ]);
  // A minute at most, here and on /all: new selections must not wait longer at the edge or in a browser.
  return cachedPage(60, { data, filters, hotNews }, upstream);
}

export function meta({ loaderData, location }: Route.MetaArgs) {
  const locale = localeOf(location.pathname);
  const t = translator(locale);
  const path = listPath("/", loaderData ? filterParams(loaderData.filters) : {});
  const titles = loaderData?.data.cards.map((c) => c.item.title) ?? [];
  const jsonLd = path === "/" ? [...siteLd(locale), itemListLd("/", t("精选", "Top Picks"), titles, locale)] : undefined;
  const tags = pageMeta({
    locale,
    path,
    markdown: path === "/" ? "/api/v1/agent/latest" : undefined,
    markdownEn: path === "/" ? "/api/v1/agent/latest?lang=en" : undefined,
    noindex: hasFeedFilters(loaderData?.filters),
    jsonLd,
  });
  // Webmaster platforms look for their verification tag on the (Chinese) home page only.
  if (path !== "/" || locale === "en") return tags;
  return [...tags, ...Object.entries(SITE.siteVerification).map(([name, content]) => ({ name, content }))];
}

const HOME_MODE_KEY = "evobio:home-mode:v1";

export default function Home() {
  const { data, filters, hotNews } = useLoaderData<typeof loader>();
  const t = useT();
  const locale = useLocale();
  const shownTag = filters.tag ? displayTagIn(filters.tag, locale) : null;
  const unfiltered = !hasFeedFilters(filters);
  const [homeMode, setHomeMode] = useState<"standard" | "briefing">("standard");

  useEffect(() => {
    try {
      const saved = localStorage.getItem(HOME_MODE_KEY);
      if (saved === "briefing") setHomeMode("briefing");
    } catch {
      // Ignore storage access errors.
    }
  }, []);

  const setMode = (next: "standard" | "briefing") => {
    setHomeMode(next);
    try {
      localStorage.setItem(HOME_MODE_KEY, next);
    } catch {
      // Ignore storage access errors.
    }
  };

  return (
    <div className="pb-6">
      {/* Phones: the bar (精选 | 全部, filter, search), the filter in use, today's hot topics, the feed. */}
      <FeedBar base="/" category={filters.category} channel={filters.channel} />
      <ActiveFilters base="/" category={filters.category} channel={filters.channel} tag={filters.tag} />
      <div className="flex flex-wrap items-center gap-2 lg:flex-nowrap lg:gap-3">
        <h1 className="sr-only lg:not-sr-only lg:shrink-0 lg:text-ui-heading-lg lg:font-semibold lg:leading-[1.3] lg:text-ink">
          {shownTag ? `#${shownTag}` : t("精选", "Top Picks")}
        </h1>
        {filters.tag && <TagClear base="/" tag={filters.tag} />}
        {unfiltered && <TodayBriefingBar variant="inline" />}
        {unfiltered && (
          <div className="mb-2 mt-1 inline-flex shrink-0 rounded-full border border-line bg-surface p-0.5 text-ui-caption lg:mb-0 lg:ml-auto lg:mt-0">
            <button
              type="button"
              onClick={() => setMode("standard")}
              className={`rounded-full px-2.5 py-1 font-medium transition-colors ${
                homeMode === "standard" ? "bg-ink text-bg" : "text-ink-3 hover:text-ink"
              }`}
            >
              标准文献流
            </button>
            <button
              type="button"
              onClick={() => setMode("briefing")}
              className={`rounded-full px-2.5 py-1 font-medium transition-colors ${
                homeMode === "briefing" ? "bg-accent text-white" : "text-ink-3 hover:text-ink"
              }`}
            >
              ☀ 研究晨报
            </button>
          </div>
        )}
      </div>
      <div className="mb-3 mt-3 hidden items-center justify-between gap-4 lg:flex">
        <CategoryTabs base="/" category={filters.category} channel={filters.channel} layoutId="home-cat-desk" className="min-w-0" />
        <SearchField keep={filterKeep(filters)} />
      </div>

      {unfiltered && <ResearchCalendarStrip />}

      {unfiltered && homeMode === "briefing" ? (
        <MorningBriefingView
          cards={data.cards}
          hotNews={hotNews}
          onSwitchStandard={() => setMode("standard")}
        />
      ) : (
        <>
          {hotInNav && unfiltered && <HotTopics entries={data.hot ?? []} hotNews={hotNews} />}

          <Timeline initial={data} filters={data.filters} />
        </>
      )}
    </div>
  );
}
