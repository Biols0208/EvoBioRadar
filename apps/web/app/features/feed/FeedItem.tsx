// One report in a feed. Desktop (≥ 700px): a white card beside the time rail. Phones: a compact row with
// the time in the source line, the bookmark at hand, the reason in one line and duplicate reports
// behind one button that opens a sheet. One markup, two presentations. The card is a link as a whole, so
// addresses in its text read short as plain words.
import { memo } from "react";
import { shortAddresses } from "@aihot/contracts/addresses";
import { IntentLink } from "../../components/ui/IntentLink";
import type { GroupInfo, GroupReport, FeedItemSummary, TimelineFilters } from "@aihot/contracts/site";
import { categoryLabel, displayTagIn } from "@aihot/contracts/taxonomy";
import { ITEM_COPY } from "@aihot/site";
import { ENGLISH } from "@aihot/contracts/english";
import { SameEventBadge, SelectedBadge } from "../../components/ui/Badge";
import { ScoreLabel } from "../../components/ui/Score";
import { beijingTime } from "@aihot/contracts/time";
import { MediaThumbs, SourceLine, StarButton, readTone } from "./parts";
import { GroupButton, GroupSources, showsSources } from "./ReadingGroup";
import { QuotedLine } from "../item/QuotedPost";
import { rememberPreview } from "../item/preview";
import { Link } from "../../lib/link";
import { useLocale, useT } from "../../lib/i18n";
import { getStarred, markRead, toggleStar } from "../../lib/local-state";
import { patchCachedFeedbackLabel, useScholarlyBadge } from "../../lib/scholarly-badges";
import { QuadrantMicroPlot, SafeThumb } from "../../components/ui/ScholarlyMicroCharts";
import type { FeedbackLabel } from "../../../../../modules/evobio/shared/types";

const QUICK_FEEDBACK_OPTIONS: Array<{ key: FeedbackLabel; label: string; title: string; activeCls: string }> = [
  { key: "must_read", label: "必读", title: "标记为必读并自动设为已读（用于阈值校准）", activeCls: "bg-rose-500/20 font-medium text-rose-700 dark:text-rose-300" },
  { key: "useful", label: "有用", title: "标记为有用并自动设为已读（用于阈值校准）", activeCls: "bg-emerald-500/20 font-medium text-emerald-700 dark:text-emerald-300" },
  { key: "neutral", label: "一般", title: "标记为一般并自动设为已读（用于阈值校准）", activeCls: "bg-blue-500/20 font-medium text-blue-700 dark:text-blue-300" },
  { key: "noise", label: "噪声", title: "标记为噪声误判并自动设为已读（用于阈值校准）", activeCls: "bg-slate-500/25 font-medium text-slate-700 dark:text-slate-300" },
];

const FEEDBACK_VISUAL: Record<FeedbackLabel, {
  badgeText: string;
  compactText: string;
  badgeCls: string;
  cardAccent: string;
  rowAccent: string;
}> = {
  must_read: {
    badgeText: "★ 已标·必读",
    compactText: "必读",
    badgeCls: "border border-rose-500/40 bg-rose-500/15 font-semibold text-rose-700 dark:text-rose-300",
    cardAccent: "lg:border-l-[3px] lg:border-l-rose-500 bg-rose-500/[0.03] dark:bg-rose-500/[0.06]",
    rowAccent: "border-l-[3px] border-l-rose-500 bg-rose-500/[0.04]",
  },
  useful: {
    badgeText: "✓ 已标·有用",
    compactText: "有用",
    badgeCls: "border border-emerald-500/40 bg-emerald-500/15 font-semibold text-emerald-700 dark:text-emerald-300",
    cardAccent: "lg:border-l-[3px] lg:border-l-emerald-500 bg-emerald-500/[0.03] dark:bg-emerald-500/[0.06]",
    rowAccent: "border-l-[3px] border-l-emerald-500 bg-emerald-500/[0.04]",
  },
  neutral: {
    badgeText: "• 已标·一般",
    compactText: "一般",
    badgeCls: "border border-blue-400/40 bg-blue-500/15 font-medium text-blue-700 dark:text-blue-300",
    cardAccent: "lg:border-l-[3px] lg:border-l-blue-400 bg-blue-500/[0.025]",
    rowAccent: "border-l-[3px] border-l-blue-400 bg-blue-500/[0.03]",
  },
  noise: {
    badgeText: "× 已标·噪声",
    compactText: "噪声",
    badgeCls: "border border-slate-400/40 bg-slate-500/15 font-medium text-slate-600 dark:text-slate-300",
    cardAccent: "lg:border-l-[3px] lg:border-l-slate-400 opacity-75",
    rowAccent: "border-l-[3px] border-l-slate-400 opacity-75",
  },
};

const STRATEGY_BADGE: Record<string, { label: string; cls: string }> = {
  focus: { label: "重点推荐", cls: "border border-accent/30 bg-accent/10 text-accent" },
  method: { label: "方法必读", cls: "border border-indigo-400/35 bg-indigo-500/10 text-indigo-700 dark:text-indigo-300" },
  cross_disciplinary: { label: "跨界启发", cls: "border border-amber-400/35 bg-amber-500/10 text-amber-700 dark:text-amber-300" },
  frontier: { label: "前沿必读", cls: "border border-rose-400/35 bg-rose-500/10 text-rose-700 dark:text-rose-300" },
};

export interface FeedItemProps {
  item: FeedItemSummary;
  group?: GroupInfo | null;
  /** The event's other developments of the day, folded under this card (the home timeline). */
  developments?: GroupReport[];
  filters?: TimelineFilters;
  read?: boolean;
  onOpen?: (id: string) => void;
  onPreview?: (item: FeedItemSummary) => void;
  onArchived?: (item: FeedItemSummary, label: "neutral" | "noise") => void;
  active?: boolean;
  /** Show category and tags under the text (全部动态, topics, search). */
  showTags?: boolean;
  /** Tags that belong to a topic page: those link to /topics/<slug> instead of a noindex filter. */
  tagTopics?: Record<string, string>;
  /** Current topic page's slug, so cards there do not repeat a self-link tag. */
  currentTopicSlug?: string;
  /** Show the fields that matched the reader's filters before other tags. */
  fields?: string[];
  /** The time the item sits at in its list; phones show it in the source line (desktop: on the rail). */
  at?: string;
}

export const FeedItem = memo(function FeedItem({ item, group, developments, filters, read = false, onOpen, onPreview, onArchived, active = false, showTags = false, tagTopics, currentTopicSlug, fields, at }: FeedItemProps) {
  const t = useT();
  const locale = useLocale();
  const isX = item.channel === "x" && !!item.x;
  const scholarly = useScholarlyBadge(item.id);
  const activeFb: FeedbackLabel | null = scholarly?.feedbackLabel ?? null;
  const sendQuickFb = (label: FeedbackLabel, e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    patchCachedFeedbackLabel(item.id, label);
    markRead(item.id);
    onOpen?.(item.id);
    if (label === "must_read" && !getStarred().some((s) => s.id === item.id)) {
      toggleStar({
        id: item.id,
        title: item.title,
        summary: item.summary ?? null,
        sourceName: item.source.name,
        publishedAt: item.publishedAt ?? item.timelineAt ?? null,
        score: item.score ?? null,
        aiSelected: item.selected === true,
      });
    }
    if (label === "neutral" || label === "noise") onArchived?.(item, label);
    void fetch("/api/site/evobio/feedback", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ articleId: item.id, label }),
    }).catch(() => {});
  };
  const strategyInfo = scholarly?.strategy ? STRATEGY_BADGE[scholarly.strategy] : undefined;
  const showJournal = Boolean(scholarly?.journal && scholarly.journal.trim().toLowerCase() !== item.source.name.trim().toLowerCase());
  const showScholarlyRow = Boolean(
    scholarly && (
      showJournal
      || scholarly.versionStatus === "preprint_only"
      || scholarly.versionStatus === "preprint_and_published"
      || scholarly.versionStatus === "software_release"
      || scholarly.relevanceScore !== null
      || scholarly.hasCode
      || scholarly.hasData
      || (scholarly.citedByCount !== null && scholarly.citedByCount >= 5)
    ),
  );
  const open = () => {
    rememberPreview(item);
    onOpen?.(item.id);
  };
  const folds = showsSources(group) || !!developments?.length;
  const match = (tag: string) => Number(fields?.includes(tagTopics?.[tag] ?? ""));
  const tags = showTags
    ? (fields?.length ? [...item.tags].sort((a, b) => match(b) - match(a)) : item.tags)
        .flatMap((tag) => {
          if (currentTopicSlug && tagTopics?.[tag] === currentTopicSlug) return [];
          const label = displayTagIn(tag, locale);
          if (!label) return [];
          const slug = tagTopics?.[tag];
          return [{ tag, label, to: slug ? `/topics/${slug}` : `/all?tag=${encodeURIComponent(tag)}`, nofollow: !slug }];
        })
        .slice(0, 3)
    : [];

  const fbVisual = activeFb ? FEEDBACK_VISUAL[activeFb] : null;
  return (
    <article className={`relative flex h-full min-w-0 flex-col lg:card lg:card-hover lg:px-4 lg:py-3 ${fbVisual ? fbVisual.cardAccent : ""} ${active ? "lg:ring-1 lg:ring-accent/60" : ""}`} data-item-id={item.id}>
      <header className="flex min-h-[22px] flex-wrap items-center gap-x-1.5 gap-y-1 text-ui-caption-lg leading-[18px] text-ink-4 lg:min-h-[18px] lg:gap-x-2">
        <SourceLine item={item} className="text-ink-4" />
        {at && (
          <time dateTime={at} className="mono shrink-0 text-ui-caption">
            · {beijingTime(at)}
          </time>
        )}
        {/* Every pick wears its badge, also in lists made only of picks (精选, a topic): the card looks the same wherever it appears. */}
        {item.selected && (
          <span className="hidden lg:inline-flex">
            {item.sameEvent ? <SameEventBadge /> : <SelectedBadge />}
          </span>
        )}
        {fbVisual ? (
          <span className={`inline-flex shrink-0 items-center rounded-full px-2 py-0 text-[11px] leading-[18px] ${fbVisual.badgeCls}`}>
            {fbVisual.badgeText}
          </span>
        ) : (
          <span className="hidden shrink-0 items-center rounded-full border border-dashed border-line px-1.5 py-0 text-[10px] leading-[16px] text-ink-4 lg:inline-flex">
            待标注
          </span>
        )}
        <span className="relative z-10 inline-flex shrink-0 items-center gap-0.5 text-[11px]">
          {QUICK_FEEDBACK_OPTIONS.map((opt) => (
            <button
              key={opt.key}
              type="button"
              onClick={(e) => sendQuickFb(opt.key, e)}
              className={`rounded px-1.5 py-0.5 transition-colors ${activeFb === opt.key ? opt.activeCls : "text-ink-4 hover:bg-bg-sunk hover:text-ink-2"}`}
              title={opt.title}
            >
              {opt.label}
            </button>
          ))}
        </span>
        <span className="ml-auto flex shrink-0 items-center gap-1 pl-2 lg:gap-1.5">
          <span className="hidden lg:inline-flex">
            <ScoreLabel score={item.score} />
          </span>
          <span className="lg:hidden">
            <ScoreLabel score={item.score} compact />
          </span>
          <span className="-my-[11px] -mr-3 inline-flex lg:-my-1 lg:mr-0">
            <StarButton item={item} className="size-11 lg:size-[26px] lg:touch:before:absolute lg:touch:before:-inset-[9px] lg:touch:before:content-['']" />
          </span>
        </span>
      </header>

      {isX ? (
        item.summary ? <p className={`mt-1.5 whitespace-pre-line text-ui-body leading-[1.75] line-clamp-5 lg:mt-2 lg:line-clamp-4 ${readTone(read, "text-ink")}`}>
          <IntentLink viewTransition to={`/items/${item.id}`} onClick={open} className="after:absolute after:inset-0 after:content-['']">
            {shortAddresses(item.summary)}
          </IntentLink>
        </p> : <IntentLink viewTransition to={`/items/${item.id}`} onClick={open} aria-label={t(`查看 ${item.x!.authorName} 的帖子`, `View ${item.x!.authorName}'s post`)} className="absolute inset-0" />
      ) : (
        <div className={scholarly?.imageUrl ? "mt-1.5 flex items-start gap-3" : undefined}>
          <div className="min-w-0 flex-1">
            <h3 className={`line-clamp-2 text-ui-body-lg font-[650] leading-[1.45] ${scholarly?.imageUrl ? "" : "mt-1.5"} ${readTone(read, "text-ink")}`}>
              <IntentLink viewTransition to={`/items/${item.id}`} onClick={open} className="after:absolute after:inset-0 after:content-['']">
                {item.title}
              </IntentLink>
            </h3>
            {scholarly?.originalTitle && (
              <p className="mt-0.5 line-clamp-1 text-ui-caption leading-snug text-ink-4" title={scholarly.originalTitle}>{scholarly.originalTitle}</p>
            )}
            {item.summary && <p className="mt-1.5 line-clamp-2 text-ui-body-sm leading-[1.65] text-ink-3">{shortAddresses(item.summary)}</p>}
          </div>
          {scholarly?.imageUrl && (
            <SafeThumb
              src={scholarly.imageUrl}
              alt={item.title}
              className="hidden h-[68px] w-[100px] shrink-0 rounded-lg border border-line-soft bg-bg-sunk object-cover sm:block"
            />
          )}
        </div>
      )}

      {isX && item.x!.media.length > 0 && <MediaThumbs media={item.x!.media} className="mt-2.5" />}
      {isX && item.x!.quoted?.text && <QuotedLine quoted={item.x!.quoted} />}

      {scholarly?.feedbackNote && (
        <div className="relative z-10 mt-2 rounded-lg border border-accent/25 bg-accent/[0.06] px-2.5 py-1.5 text-ui-caption leading-relaxed text-ink-2">
          <span className="mr-1 font-semibold text-accent">批注：</span>
          {scholarly.feedbackNote}
        </div>
      )}

      {(showScholarlyRow || onPreview) && (
        <div className="relative z-10 mt-auto flex flex-wrap items-center gap-1.5 pt-2 text-ui-caption">
          {showScholarlyRow && scholarly && (
            <>
              {scholarly.versionStatus === "preprint_only" && (
                <span className="rounded-full border border-amber-400/35 bg-amber-500/10 px-2 py-0.5 font-medium text-amber-700 dark:text-amber-300">预印本</span>
              )}
              {scholarly.versionStatus === "preprint_and_published" && (
                <span className="rounded-full border border-emerald-400/35 bg-emerald-500/10 px-2 py-0.5 font-medium text-emerald-700 dark:text-emerald-300">已正式发表</span>
              )}
              {scholarly.versionStatus === "software_release" && (
                <span className="rounded-full border border-indigo-400/35 bg-indigo-500/10 px-2 py-0.5 font-medium text-indigo-700 dark:text-indigo-300">软件更新</span>
              )}
              {scholarly.relevanceScore !== null && scholarly.relevanceScore >= 70 && (
                <span className="num rounded-full border border-accent/30 bg-accent/10 px-2 py-0.5 font-medium text-accent">
                  相关 {scholarly.relevanceScore}
                </span>
              )}
              {strategyInfo && (
                <span className={`rounded-full px-2 py-0.5 font-medium ${strategyInfo.cls}`}>{strategyInfo.label}</span>
              )}
              {showJournal && (
                <span className="rounded-full border border-line-soft bg-bg-sunk/60 px-2 py-0.5 text-ink-3">{scholarly.journal}</span>
              )}
              {scholarly.relevanceScore !== null && scholarly.relevanceScore < 70 && (
                <span className="num rounded-full border border-line-soft bg-bg-sunk/50 px-2 py-0.5 text-ink-4">
                  相关 {scholarly.relevanceScore}
                </span>
              )}
              {scholarly.hasCode && (
                <span className="mono rounded-full border border-line-soft bg-bg-sunk/60 px-2 py-0.5 text-ink-2">&lt;/&gt; 代码</span>
              )}
              {scholarly.hasData && (
                <span className="rounded-full border border-line-soft bg-bg-sunk/60 px-2 py-0.5 text-ink-3">数据</span>
              )}
              {scholarly.citedByCount !== null && scholarly.citedByCount >= 5 && (
                <span className="num rounded-full border border-line-soft bg-bg-sunk/50 px-2 py-0.5 text-ink-4">引用 {scholarly.citedByCount}</span>
              )}
              {item.score !== null && scholarly.relevanceScore !== null && (
                <span className="hidden sm:inline-flex">
                  <QuadrantMicroPlot
                    scientificScore={item.score}
                    relevanceScore={scholarly.relevanceScore}
                    strategy={scholarly.strategy}
                    size={32}
                  />
                </span>
              )}
            </>
          )}
          {onPreview && (
            <span className="ml-auto inline-flex items-center gap-1">
              <button
                type="button"
                onClick={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  onPreview(item);
                }}
                className="rounded px-1.5 py-0.5 text-ink-3 transition-colors hover:bg-bg-sunk hover:text-accent"
                title="快速预览摘要与 10 字段拆解"
              >
                预览
              </button>
            </span>
          )}
        </div>
      )}

      {(tags.length > 0 || (showTags && item.category)) && (
        <div className="relative z-10 mt-2 hidden flex-wrap gap-x-2.5 gap-y-1 text-ui-caption text-ink-4 lg:flex">
          {showTags && item.category && (
            <Link to={`/all?category=${item.category}`} rel="nofollow" className="hover:text-accent">
              {categoryLabel(item.category, locale)}
            </Link>
          )}
          {tags.map(({ tag, label, to, nofollow }) => (
            <Link key={tag} to={to} rel={nofollow ? "nofollow" : undefined} className="hover:text-accent">
              #{label}
            </Link>
          ))}
        </div>
      )}

      {item.sameEvent && (
        <p className="relative z-10 mt-2 line-clamp-1 text-ui-caption-lg text-ink-4">
          {t("同一件事，精选收录的是", "Same story in Top Picks: ")}
          <Link viewTransition to={`/items/${item.sameEvent.id}`} className="text-ink-3 transition-colors hover:text-accent">
            {t(`《${item.sameEvent.title}》`, `“${item.sameEvent.title}”`)}
          </Link>
        </p>
      )}
      {folds && (
        <div className="mt-2 hidden lg:block">
          <GroupSources group={group} developments={developments} filters={filters} parentId={item.id} />
        </div>
      )}

      {item.reason && (
        <div className="mt-1 lg:mt-3 lg:border-t lg:border-line-soft lg:pt-3">
          <p className="line-clamp-1 text-ui-label leading-[1.65] text-note lg:line-clamp-none lg:leading-[1.75]">{t(`${ITEM_COPY.reasonLabel}：`, `${ENGLISH?.reasonLabel ?? ITEM_COPY.reasonLabel}: `)}{item.reason}</p>
        </div>
      )}

      {/* Phones: the developments and the duplicate reports open in a sheet. */}
      {folds && <GroupButton group={group} developments={developments} filters={filters} parentId={item.id} />}
    </article>
  );
});

/** High-density single-row layout for scanning 15-20 papers per screen. */
export const CompactFeedRow = memo(function CompactFeedRow({
  item,
  read = false,
  onOpen,
  onPreview,
  onArchived,
  active = false,
}: {
  item: FeedItemSummary;
  read?: boolean;
  onOpen?: (id: string) => void;
  onPreview?: (item: FeedItemSummary) => void;
  onArchived?: (item: FeedItemSummary, label: "neutral" | "noise") => void;
  active?: boolean;
}) {
  const scholarly = useScholarlyBadge(item.id);
  const activeFb: FeedbackLabel | null = scholarly?.feedbackLabel ?? null;
  const sendQuickFb = (label: FeedbackLabel, e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    patchCachedFeedbackLabel(item.id, label);
    markRead(item.id);
    onOpen?.(item.id);
    if (label === "must_read" && !getStarred().some((s) => s.id === item.id)) {
      toggleStar({
        id: item.id,
        title: item.title,
        summary: item.summary ?? null,
        sourceName: item.source.name,
        publishedAt: item.publishedAt ?? item.timelineAt ?? null,
        score: item.score ?? null,
        aiSelected: item.selected === true,
      });
    }
    if (label === "neutral" || label === "noise") onArchived?.(item, label);
    void fetch("/api/site/evobio/feedback", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ articleId: item.id, label }),
    }).catch(() => {});
  };
  const open = () => {
    rememberPreview(item);
    onOpen?.(item.id);
  };
  const venue = scholarly?.journal || item.source.name;

  const fbVisual = activeFb ? FEEDBACK_VISUAL[activeFb] : null;
  return (
    <div
      data-item-id={item.id}
      className={`group flex flex-wrap items-center gap-x-2.5 gap-y-1 px-3 py-2 text-ui-caption-lg transition-colors hover:bg-bg-sunk/60 sm:flex-nowrap ${fbVisual ? fbVisual.rowAccent : ""} ${active ? "bg-accent/5 ring-1 ring-inset ring-accent/50" : ""}`}
    >
      <div className="flex shrink-0 items-center gap-1.5">
        {fbVisual ? (
          <span className={`rounded-full px-1.5 py-0 text-[10px] leading-[16px] ${fbVisual.badgeCls}`}>
            {fbVisual.compactText}
          </span>
        ) : (
          <span className="hidden rounded-full border border-dashed border-line px-1.5 py-0 text-[10px] leading-[16px] text-ink-4 sm:inline">
            未标
          </span>
        )}
        <span className="inline-flex items-center gap-0.5 text-[11px]">
          {QUICK_FEEDBACK_OPTIONS.map((opt) => (
            <button
              key={opt.key}
              type="button"
              onClick={(e) => sendQuickFb(opt.key, e)}
              className={`rounded px-1 py-0.5 transition-colors ${activeFb === opt.key ? opt.activeCls : "text-ink-4 hover:bg-surface hover:text-ink"}`}
              title={opt.title}
            >
              {opt.label}
            </button>
          ))}
        </span>
        <ScoreLabel score={item.score} compact />
        {scholarly?.relevanceScore !== null && scholarly?.relevanceScore !== undefined && (
          <span className={`num rounded px-1.5 py-0.5 text-ui-caption ${scholarly.relevanceScore >= 70 ? "bg-accent/12 font-medium text-accent" : "text-ink-4"}`}>
            相关{scholarly.relevanceScore}
          </span>
        )}
      </div>

      <div className="min-w-0 flex-1">
        <IntentLink
          viewTransition
          to={`/items/${item.id}`}
          onClick={open}
          className={`line-clamp-2 font-medium hover:text-accent sm:line-clamp-1 ${readTone(read, "text-ink")}`}
        >
          {item.title}
        </IntentLink>
        {scholarly?.originalTitle && (
          <div className="line-clamp-1 text-[11px] leading-snug text-ink-4" title={scholarly.originalTitle}>
            {scholarly.originalTitle}
          </div>
        )}
      </div>

      <div className="flex shrink-0 items-center gap-1.5 text-ui-caption text-ink-4">
        <span className="hidden max-w-[140px] truncate lg:inline">{venue}</span>
        {scholarly?.versionStatus === "preprint_only" && (
          <span className="rounded border border-amber-400/35 bg-amber-500/10 px-1 py-0.5 text-[11px] text-amber-700 dark:text-amber-300">预印</span>
        )}
        {scholarly?.feedbackNote && (
          <span
            className="hidden max-w-[140px] truncate rounded bg-accent/10 px-1.5 py-0.5 text-[11px] text-accent xl:inline"
            title={`批注：${scholarly.feedbackNote}`}
          >
            批注：{scholarly.feedbackNote}
          </span>
        )}
        {scholarly?.hasCode && (
          <span className="mono rounded border border-line-soft px-1 py-0.5 text-[11px] text-ink-2">&lt;/&gt;</span>
        )}
        {onPreview && (
          <button
            type="button"
            onClick={(e) => {
              e.preventDefault();
              e.stopPropagation();
              onPreview(item);
            }}
            className="rounded px-1.5 py-0.5 text-ink-3 hover:bg-surface hover:text-accent"
          >
            预览
          </button>
        )}
        <StarButton item={item} className="size-7" />
      </div>
    </div>
  );
});
