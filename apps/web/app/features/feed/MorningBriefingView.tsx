// Magazine-style "Research Morning Briefing" view for EvoBioRadar home page (zero LLM tokens).
import { useEffect, useState } from "react";
import { shortAddresses } from "@aihot/contracts/addresses";
import type { FeedItemSummary, TimelineResponse } from "@aihot/contracts/site";
import { Link } from "../../lib/link";
import { canSyncLocalServer } from "../../lib/local-state";
import { useScholarlyBadge } from "../../lib/scholarly-badges";
import { ScoreLabel } from "../../components/ui/Score";
import { QuadrantMicroPlot, SafeThumb, TrendSparklineSvg } from "../../components/ui/ScholarlyMicroCharts";
import { StarButton } from "./parts";
import type {
  HotNewsResponse,
  SoftwareListResponse,
  TodayBriefingResponse,
  TrendsResponse,
} from "../../../../../modules/evobio/shared/types";

function fmtTokens(n: number): string {
  if (!n || n <= 0) return "0";
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k`;
  return String(Math.round(n));
}

function BriefingPaperCard({ item, rank }: { item: FeedItemSummary; rank: number }) {
  const badge = useScholarlyBadge(item.id);
  const rankLabel = String(rank).padStart(2, "0");
  return (
    <article className="card card-hover flex items-start gap-4 p-4">
      <div className="num w-9 shrink-0 pt-0.5 text-center text-ui-heading-md font-black leading-none text-accent/80">
        {rankLabel}
      </div>
      <div className="min-w-0 flex-1 space-y-1.5">
        <div className="flex flex-wrap items-center gap-1.5 text-ui-caption text-ink-4">
          <span className="font-medium text-ink-2">{badge?.journal || item.source.name}</span>
          {badge?.isPreprint && badge.versionStatus !== "preprint_and_published" && (
            <span className="rounded-full border border-amber-400/35 bg-amber-500/10 px-1.5 py-0 text-amber-700 dark:text-amber-300">预印本</span>
          )}
          {badge?.hasCode && (
            <span className="mono rounded-full border border-line-soft bg-bg-sunk px-1.5 py-0 text-ink-2">&lt;/&gt; 代码</span>
          )}
          <span className="ml-auto flex items-center gap-1.5">
            <ScoreLabel score={item.score} compact />
            {item.score !== null && badge?.relevanceScore !== null && badge?.relevanceScore !== undefined && (
              <QuadrantMicroPlot
                scientificScore={item.score}
                relevanceScore={badge.relevanceScore}
                strategy={badge.strategy}
                size={28}
              />
            )}
            <StarButton item={item} className="size-7" />
          </span>
        </div>
        <h3 className="text-ui-subheading-sm font-semibold leading-snug text-ink">
          <Link to={`/items/${item.id}`} className="hover:text-accent">
            {item.title}
          </Link>
        </h3>
        {badge?.originalTitle && (
          <p className="text-ui-caption leading-snug text-ink-4">{badge.originalTitle}</p>
        )}
        {item.summary && (
          <p className="line-clamp-2 text-ui-body-sm leading-relaxed text-ink-3">{shortAddresses(item.summary)}</p>
        )}
      </div>
      {badge?.imageUrl && (
        <Link to={`/items/${item.id}`} className="hidden shrink-0 sm:block">
          <SafeThumb
            src={badge.imageUrl}
            alt={item.title}
            className="h-[80px] w-[124px] rounded-lg border border-line-soft bg-bg-sunk object-cover"
          />
        </Link>
      )}
    </article>
  );
}

export function MorningBriefingView({
  cards,
  hotNews,
  onSwitchStandard,
}: {
  cards: TimelineResponse["cards"];
  hotNews: HotNewsResponse | null;
  onSwitchStandard: () => void;
}) {
  const [briefing, setBriefing] = useState<TodayBriefingResponse | null>(null);
  const [trends, setTrends] = useState<TrendsResponse | null>(null);
  const [software, setSoftware] = useState<SoftwareListResponse | null>(null);

  useEffect(() => {
    if (!canSyncLocalServer()) return;
    let cancelled = false;
    void Promise.all([
      fetch("/api/site/evobio/briefing").then((r) => (r.ok ? r.json() : null)).catch(() => null),
      fetch("/api/site/evobio/trends?limit=8").then((r) => (r.ok ? r.json() : null)).catch(() => null),
      fetch("/api/site/evobio/software?limit=4").then((r) => (r.ok ? r.json() : null)).catch(() => null),
    ]).then(([b, tr, sw]) => {
      if (cancelled) return;
      if (b) setBriefing(b as TodayBriefingResponse);
      if (tr) setTrends(tr as TrendsResponse);
      if (sw) setSoftware(sw as SoftwareListResponse);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  const topPapers = cards.slice(0, 5);
  const risingTrends = (trends?.items ?? [])
    .filter((i) => i.status === "surging" || i.status === "growing" || i.status === "emerging")
    .slice(0, 3);
  const trendFallback = (trends?.items ?? []).slice(0, 3);
  const shownTrends = risingTrends.length > 0 ? risingTrends : trendFallback;
  const shownHot = (hotNews?.items ?? []).slice(0, 4);
  const shownSoftware = (software?.items ?? []).filter((s) => s.latestVersion).slice(0, 4);

  const dateText = briefing?.date ?? new Date().toISOString().slice(0, 10);

  return (
    <div className="space-y-5 pb-6">
      <section className="card bg-[radial-gradient(120%_100%_at_100%_0%,var(--accent-soft),transparent_58%)] p-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <div className="text-ui-caption font-semibold uppercase tracking-wide text-accent">
              Morning Research Briefing · 5 分钟速览
            </div>
            <h2 className="mt-1 text-ui-heading-md font-semibold text-ink">
              EvoBioRadar 科研晨报 · {dateText}
            </h2>
            <p className="mt-1 text-ui-caption-lg text-ink-3">
              汇总今日 Top 5 必读、升温研究方向、零 Token 热点与关注工具动态，一页滑完今日重点。
            </p>
          </div>
          <button
            type="button"
            onClick={onSwitchStandard}
            className="rounded-full border border-line bg-surface px-3 py-1.5 text-ui-caption font-medium text-ink-2 hover:border-accent hover:text-accent"
          >
            切回标准文献流
          </button>
        </div>

        {briefing && (
          <div className="mt-4 grid grid-cols-2 gap-2.5 sm:grid-cols-5">
            <div className="rounded-lg border border-line-soft bg-surface/80 px-3 py-2">
              <div className="text-[11px] text-ink-4">今日入库</div>
              <div className="num text-ui-body-plus font-semibold text-ink">{briefing.todayArticles}</div>
            </div>
            <div className="rounded-lg border border-line-soft bg-surface/80 px-3 py-2">
              <div className="text-[11px] text-ink-4">今日精选</div>
              <div className="num text-ui-body-plus font-semibold text-accent">{briefing.todaySelected}</div>
            </div>
            <div className="rounded-lg border border-line-soft bg-surface/80 px-3 py-2">
              <div className="text-[11px] text-ink-4">7 天转正</div>
              <div className="num text-ui-body-plus font-semibold text-emerald-700 dark:text-emerald-300">{briefing.recentPreprintUpgrades7d}</div>
            </div>
            <div className="rounded-lg border border-line-soft bg-surface/80 px-3 py-2">
              <div className="text-[11px] text-ink-4">7 天软件更新</div>
              <div className="num text-ui-body-plus font-semibold text-ink">{briefing.recentSoftwareUpdates7d}</div>
            </div>
            <Link to="/console?tab=tokens" className="rounded-lg border border-line-soft bg-surface/80 px-3 py-2 hover:border-accent">
              <div className="text-[11px] text-ink-4">今日 Token</div>
              <div className="num text-ui-body-plus font-semibold text-ink">{fmtTokens(briefing.todayTokens)}</div>
            </Link>
          </div>
        )}
      </section>

      <section className="space-y-2.5">
        <div className="flex items-baseline justify-between gap-2">
          <h3 className="text-ui-body-plus font-semibold text-ink">今日必读精选 Top 5</h3>
          <button type="button" onClick={onSwitchStandard} className="text-ui-caption text-ink-3 hover:text-accent">
            查看全部精选 →
          </button>
        </div>
        {topPapers.length === 0 ? (
          <div className="card p-6 text-center text-ui-label text-ink-3">暂无今日精选文献。</div>
        ) : (
          <div className="space-y-2.5">
            {topPapers.map((c, idx) => (
              <BriefingPaperCard key={c.item.id} item={c.item} rank={idx + 1} />
            ))}
          </div>
        )}
      </section>

      <div className="grid gap-4 lg:grid-cols-2">
        <section className="card space-y-3 p-4">
          <div className="flex items-baseline justify-between gap-2 border-b border-line-soft pb-2">
            <h3 className="text-ui-body-sm font-semibold text-ink">升温研究方向</h3>
            <Link to="/trends" className="text-ui-caption text-accent hover:underline">完整趋势 →</Link>
          </div>
          {shownTrends.length === 0 ? (
            <p className="py-2 text-ui-caption text-ink-4">等待趋势重算更新…</p>
          ) : (
            <ul className="space-y-2.5">
              {shownTrends.map((tp) => (
                <li key={tp.slug} className="flex items-center gap-3">
                  <TrendSparklineSvg
                    yearlyCounts={tp.yearlyCounts}
                    fallbackPoints={[tp.monthlyBaseline, tp.count30d, Math.max(tp.count7d * 4, 0)]}
                    status={tp.status}
                    width={68}
                    height={22}
                  />
                  <div className="min-w-0 flex-1">
                    <Link to={`/trends?topic=${encodeURIComponent(tp.slug)}`} className="block truncate text-ui-body-sm font-medium text-ink hover:text-accent">
                      {tp.name}
                    </Link>
                    <div className="num text-[11px] text-ink-4">
                      {tp.independentTeams30d} 团队 · {tp.count30d} 篇/30d
                    </div>
                  </div>
                  <span className="num shrink-0 rounded-full bg-rose-500/10 px-2 py-0.5 text-ui-caption font-semibold text-rose-700 dark:text-rose-300">
                    {tp.growthFold.toFixed(1)}x
                  </span>
                </li>
              ))}
            </ul>
          )}
        </section>

        <section className="card space-y-3 p-4">
          <div className="flex items-baseline justify-between gap-2 border-b border-line-soft pb-2">
            <h3 className="text-ui-body-sm font-semibold text-ink">生命科学热点快讯</h3>
            <Link to="/hot" className="text-ui-caption text-accent hover:underline">全部热点 →</Link>
          </div>
          {shownHot.length === 0 ? (
            <p className="py-2 text-ui-caption text-ink-4">暂无已同步热点，点击「全部热点」刷新订阅源。</p>
          ) : (
            <ul className="space-y-2.5">
              {shownHot.map((it) => (
                <li key={it.id} className="flex items-start gap-2.5">
                  <a href={it.url} target="_blank" rel="noopener noreferrer" className="min-w-0 flex-1 group">
                    <div className="line-clamp-2 text-ui-body-sm font-medium leading-snug text-ink group-hover:text-accent">
                      {it.title}
                    </div>
                    <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[11px] text-ink-4">
                      <span>{it.feedName}</span>
                      {it.matchedTags[0] && <span className="text-accent">#{it.matchedTags[0]}</span>}
                      <span className="num">{it.publishedAt.slice(5, 10)}</span>
                    </div>
                  </a>
                  {it.imageUrl && (
                    <a href={it.url} target="_blank" rel="noopener noreferrer" className="shrink-0">
                      <SafeThumb
                        src={it.imageUrl}
                        alt={it.title}
                        className="h-[52px] w-[78px] rounded-md border border-line-soft bg-bg-sunk object-cover"
                      />
                    </a>
                  )}
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>

      {shownSoftware.length > 0 && (
        <section className="card space-y-2.5 p-4">
          <div className="flex items-baseline justify-between gap-2">
            <h3 className="text-ui-body-sm font-semibold text-ink">近期生信软件更新</h3>
            <Link to="/software" className="text-ui-caption text-accent hover:underline">软件追踪 →</Link>
          </div>
          <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
            {shownSoftware.map((sw) => (
              <a
                key={sw.slug}
                href={sw.repo ? `https://github.com/${sw.repo}` : (sw.homepage ?? "/software")}
                target={sw.repo || sw.homepage ? "_blank" : undefined}
                rel={sw.repo || sw.homepage ? "noopener noreferrer" : undefined}
                className="rounded-lg border border-line-soft bg-bg-sunk/40 px-3 py-2 text-ui-caption hover:border-accent"
              >
                <div className="truncate font-semibold text-ink">{sw.name}</div>
                <div className="mono mt-0.5 text-accent">{sw.latestVersion}</div>
                {sw.latestReleaseAt && (
                  <div className="num text-[11px] text-ink-4">{sw.latestReleaseAt.slice(0, 10)}</div>
                )}
              </a>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}
