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
import { invalidatePageReuse } from "../../lib/page-reuse";
import { patchCachedFeedbackLabel, patchCachedFeedbackNote, useScholarlyBadge } from "../../lib/scholarly-badges";
import { QuadrantMicroPlot, SafeThumb } from "../../components/ui/ScholarlyMicroCharts";
import { QuickNotePopover } from "../../components/ui/QuickNotePopover";
import { ProjectAttachButton } from "../../components/ui/ProjectAttachButton";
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
  /** Hide the Selected badge on pages made solely of picks (/). */
  hideSelectedBadge?: boolean;
  /** Highlight the top daily pick subtly. */
  spotlight?: boolean;
  /** Tighter spacing for 3-column desktop grid. */
  dense?: boolean;
}

export const FeedItem = memo(function FeedItem({ item, group, developments, filters, read = false, onOpen, onPreview, onArchived, active = false, showTags = false, tagTopics, currentTopicSlug, fields, at, hideSelectedBadge = false, spotlight = false, dense = false }: FeedItemProps) {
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
  const spotlightCls = spotlight && !fbVisual
    ? "lg:border-accent/45 lg:bg-[linear-gradient(180deg,var(--accent-softer)_0%,transparent_28%)]"
    : "";
  const padCls = dense ? "lg:px-3.5 lg:py-2.5" : "lg:px-4 lg:py-3";

  return (
    <article className={`relative flex h-full min-w-0 flex-col lg:card lg:card-hover ${padCls} ${fbVisual ? fbVisual.cardAccent : ""} ${spotlightCls} ${active ? "lg:ring-1 lg:ring-accent/60" : ""}`} data-item-id={item.id}>
      {/* Tier 1: strict single-line header */}
      <header className="flex min-h-[22px] items-center gap-1.5 text-ui-caption leading-[18px] text-ink-4">
        <div className="flex min-w-0 flex-1 items-center gap-1.5 overflow-hidden">
          {spotlight && (
            <span className="shrink-0 rounded-full bg-accent px-1.5 py-0 text-[10px] font-semibold leading-[16px] text-white">
              今日焦点
            </span>
          )}
          {showJournal && !isX ? (
            <span className="truncate font-medium text-ink-3" title={`${scholarly!.journal} · ${item.source.name}`}>
              {scholarly!.journal}
            </span>
          ) : (
            <SourceLine item={item} className="truncate text-ink-4" />
          )}
          {scholarly?.versionStatus === "preprint_only" && (
            <span className="shrink-0 rounded-full border border-amber-400/35 bg-amber-500/10 px-1.5 py-0 text-[10px] font-medium leading-[16px] text-amber-700 dark:text-amber-300">预印本</span>
          )}
          {scholarly?.versionStatus === "preprint_and_published" && (
            <span className="shrink-0 rounded-full border border-emerald-400/35 bg-emerald-500/10 px-1.5 py-0 text-[10px] font-medium leading-[16px] text-emerald-700 dark:text-emerald-300">已转正</span>
          )}
          {scholarly?.versionStatus === "software_release" && (
            <span className="shrink-0 rounded-full border border-indigo-400/35 bg-indigo-500/10 px-1.5 py-0 text-[10px] font-medium leading-[16px] text-indigo-700 dark:text-indigo-300">软件</span>
          )}
          {at && (
            <time dateTime={at} className="mono hidden shrink-0 text-[11px] sm:inline">
              · {beijingTime(at)}
            </time>
          )}
          {!hideSelectedBadge && item.selected && (
            <span className="hidden shrink-0 lg:inline-flex">
              {item.sameEvent ? <SameEventBadge /> : <SelectedBadge />}
            </span>
          )}
          {fbVisual && (
            <span className={`inline-flex shrink-0 items-center rounded-full px-1.5 py-0 text-[10px] leading-[16px] ${fbVisual.badgeCls}`}>
              {dense ? fbVisual.compactText : fbVisual.badgeText}
            </span>
          )}
        </div>
        <div className="ml-auto flex shrink-0 items-center gap-1 pl-1">
          <ScoreLabel score={item.score} compact />
          {scholarly?.relevanceScore !== null && scholarly?.relevanceScore !== undefined && (
            <span className={`num rounded-full px-1.5 py-0 text-[11px] leading-[18px] ${scholarly.relevanceScore >= 70 ? "border border-accent/30 bg-accent/10 font-medium text-accent" : "border border-line-soft bg-bg-sunk/60 text-ink-4"}`}>
              相关{scholarly.relevanceScore}
            </span>
          )}
          {!dense && item.score !== null && scholarly?.relevanceScore !== null && scholarly?.relevanceScore !== undefined && (
            <span className="hidden xl:inline-flex">
              <QuadrantMicroPlot
                scientificScore={item.score}
                relevanceScore={scholarly.relevanceScore}
                strategy={scholarly.strategy}
                size={26}
              />
            </span>
          )}
          <span className="-my-[8px] -mr-2 inline-flex lg:-my-1 lg:mr-0">
            <StarButton item={item} className="size-9 lg:size-[26px] lg:touch:before:absolute lg:touch:before:-inset-[9px] lg:touch:before:content-['']" />
          </span>
        </div>
      </header>

      {/* Tier 2: focused reading body */}
      <div className="flex-1 pb-2.5">
      {isX ? (
        item.summary ? <p className={`mt-1.5 whitespace-pre-line text-ui-body leading-[1.7] line-clamp-5 lg:mt-2 lg:line-clamp-4 ${readTone(read, "text-ink")}`}>
          <IntentLink viewTransition to={`/items/${item.id}`} onClick={open} className="after:absolute after:inset-0 after:content-['']">
            {shortAddresses(item.summary)}
          </IntentLink>
        </p> : <IntentLink viewTransition to={`/items/${item.id}`} onClick={open} aria-label={t(`查看 ${item.x!.authorName} 的帖子`, `View ${item.x!.authorName}'s post`)} className="absolute inset-0" />
      ) : (
        <div className={scholarly?.imageUrl ? "mt-2 flex items-start gap-3" : "mt-2"}>
          <div className="min-w-0 flex-1">
            <h3 className={`line-clamp-2 ${dense ? "text-ui-body" : "text-ui-body-lg"} font-[650] leading-[1.42] ${readTone(read, "text-ink")}`}>
              <IntentLink viewTransition to={`/items/${item.id}`} onClick={open} className="after:absolute after:inset-0 after:content-['']">
                {item.title}
              </IntentLink>
            </h3>
            {scholarly?.originalTitle && (
              <p className="mt-0.5 line-clamp-1 text-ui-caption leading-snug text-ink-4" title={scholarly.originalTitle}>{scholarly.originalTitle}</p>
            )}
            {item.summary && <p className="mt-1.5 line-clamp-2 text-ui-body-sm leading-[1.6] text-ink-3">{shortAddresses(item.summary)}</p>}
          </div>
          {scholarly?.imageUrl && (
            <SafeThumb
              src={scholarly.imageUrl}
              alt={item.title}
              className={`hidden shrink-0 rounded-lg border border-line-soft bg-bg-sunk object-cover sm:block ${dense ? "h-[58px] w-[84px]" : "h-[68px] w-[100px]"}`}
            />
          )}
        </div>
      )}

      {isX && item.x!.media.length > 0 && <MediaThumbs media={item.x!.media} className="mt-2.5" />}
      {isX && item.x!.quoted?.text && <QuotedLine quoted={item.x!.quoted} />}

      {scholarly?.feedbackNote && (
        <div className="relative z-10 mt-2">
          <QuickNotePopover
            note={scholarly.feedbackNote}
            align="left"
            onSave={async (nextNote) => {
              const res = await fetch(`/api/site/evobio/items/${encodeURIComponent(item.id)}/note`, {
                method: "PATCH",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ note: nextNote }),
              });
              if (!res.ok) return false;
              patchCachedFeedbackNote(item.id, nextNote);
              invalidatePageReuse(["/starred", "/my-research"]);
              return true;
            }}
          >
            <div className="rounded-lg border border-accent/25 bg-accent/[0.06] px-2.5 py-1 text-ui-caption leading-relaxed text-ink-2 transition-colors hover:border-accent/50">
              <p className="line-clamp-2">
                <span className="mr-1 font-semibold text-accent">批注：</span>
                {scholarly.feedbackNote}
              </p>
            </div>
          </QuickNotePopover>
        </div>
      )}

      {item.reason && (
        <div className="mb-2.5 mt-2 rounded-lg bg-bg-sunk/55 px-2.5 py-1.5" title={item.reason}>
          <p className="line-clamp-2 text-ui-caption leading-[1.55] text-note">
            <span className="font-medium text-ink-3">{t(`${ITEM_COPY.reasonLabel}：`, `${ENGLISH?.reasonLabel ?? ITEM_COPY.reasonLabel}: `)}</span>
            {item.reason}
          </p>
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

      {/* Phones: the developments and the duplicate reports open in a sheet. */}
      {folds && <GroupButton group={group} developments={developments} filters={filters} parentId={item.id} />}
      </div>

      {/* Tier 3: fixed bottom action footer */}
      <footer className="relative z-10 mt-auto flex flex-wrap items-center gap-1 border-t border-line-soft pt-2 text-[11px] touch:gap-1.5">
        <span className="inline-flex items-center gap-0.5 touch:gap-1">
          {QUICK_FEEDBACK_OPTIONS.map((opt) => (
            <button
              key={opt.key}
              type="button"
              onClick={(e) => sendQuickFb(opt.key, e)}
              className={`rounded px-1.5 py-0.5 transition-colors touch:min-h-8 touch:rounded-md touch:px-2.5 touch:text-ui-caption ${activeFb === opt.key ? opt.activeCls : "text-ink-4 hover:bg-bg-sunk hover:text-ink-2"}`}
              title={opt.title}
            >
              {opt.label}
            </button>
          ))}
        </span>
        <span className="ml-auto flex flex-wrap items-center gap-1.5">
          {strategyInfo && (
            <span className={`hidden rounded-full px-1.5 py-0 text-[10px] font-medium leading-[16px] sm:inline-flex ${strategyInfo.cls}`}>
              {strategyInfo.label}
            </span>
          )}
          {scholarly?.matchedPis && scholarly.matchedPis.length > 0 && scholarly.matchedPis.slice(0, 1).map((pi) => (
            <Link
              key={pi.slug}
              to={`/labs?lab=${encodeURIComponent(pi.slug)}`}
              onClick={(e) => e.stopPropagation()}
              className="hidden shrink-0 rounded-full border border-indigo-400/35 bg-indigo-500/10 px-1.5 py-0 text-[10px] font-medium leading-[16px] text-indigo-700 hover:bg-indigo-500/20 sm:inline-flex dark:text-indigo-300"
              title={`关注的大佬 PI：${pi.piName}${pi.institution ? `（${pi.institution}）` : ""}`}
            >
              👤 {pi.piName}
            </Link>
          ))}
          {scholarly?.hasCode && (
            <span className="mono rounded-full border border-line-soft bg-bg-sunk/60 px-1.5 py-0 text-[10px] leading-[16px] text-ink-2">&lt;/&gt; 代码</span>
          )}
          {scholarly?.hasData && (
            <span className="hidden rounded-full border border-line-soft bg-bg-sunk/60 px-1.5 py-0 text-[10px] leading-[16px] text-ink-3 sm:inline-flex">数据</span>
          )}
          {scholarly?.citedByCount !== null && scholarly?.citedByCount !== undefined && scholarly.citedByCount >= 5 && (
            <span className="num hidden rounded-full border border-line-soft bg-bg-sunk/50 px-1.5 py-0 text-[10px] leading-[16px] text-ink-4 sm:inline-flex">
              引用 {scholarly.citedByCount}
            </span>
          )}
          <QuickNotePopover
            note={scholarly?.feedbackNote ?? null}
            triggerLabel={scholarly?.feedbackNote ? "✎ 改批注" : "✎ 批注"}
            onSave={async (nextNote) => {
              const res = await fetch(`/api/site/evobio/items/${encodeURIComponent(item.id)}/note`, {
                method: "PATCH",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ note: nextNote }),
              });
              if (!res.ok) return false;
              patchCachedFeedbackNote(item.id, nextNote);
              invalidatePageReuse(["/starred", "/my-research"]);
              return true;
            }}
          />
          <ProjectAttachButton
            itemKey={item.id}
            itemKind="paper"
            title={item.title}
            url={`/items/${item.id}`}
            sourceName={scholarly?.journal || item.source.name}
            ultraCompact
          />
          {onPreview && (
            <button
              type="button"
              onClick={(e) => {
                e.preventDefault();
                e.stopPropagation();
                onPreview(item);
              }}
              className="rounded px-1.5 py-0.5 font-medium text-ink-3 transition-colors hover:bg-bg-sunk hover:text-accent touch:min-h-8 touch:rounded-md touch:px-2.5 touch:text-ui-caption"
              title="快速预览摘要、完整推荐理由与 10 字段拆解"
            >
              预览
            </button>
          )}
        </span>
      </footer>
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
        {scholarly?.matchedPis && scholarly.matchedPis.length > 0 && scholarly.matchedPis.slice(0, 1).map((pi) => (
          <Link
            key={pi.slug}
            to={`/labs?lab=${encodeURIComponent(pi.slug)}`}
            onClick={(e) => e.stopPropagation()}
            className="hidden max-w-[110px] truncate rounded-full border border-indigo-400/35 bg-indigo-500/10 px-1.5 py-0.5 text-[10px] font-medium text-indigo-700 hover:bg-indigo-500/20 lg:inline dark:text-indigo-300"
            title={`关注的大佬 PI：${pi.piName}`}
          >
            👤 {pi.piName}
          </Link>
        ))}
        {scholarly?.hasCode && (
          <span className="mono rounded border border-line-soft px-1 py-0.5 text-[11px] text-ink-2">&lt;/&gt;</span>
        )}
        <QuickNotePopover
          note={scholarly?.feedbackNote ?? null}
          triggerLabel={scholarly?.feedbackNote ? "✎*" : "✎"}
          onSave={async (nextNote) => {
            const res = await fetch(`/api/site/evobio/items/${encodeURIComponent(item.id)}/note`, {
              method: "PATCH",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ note: nextNote }),
            });
            if (!res.ok) return false;
            patchCachedFeedbackNote(item.id, nextNote);
            invalidatePageReuse(["/starred", "/my-research"]);
            return true;
          }}
        />
        <ProjectAttachButton
          itemKey={item.id}
          itemKind="paper"
          title={item.title}
          url={`/items/${item.id}`}
          sourceName={venue}
          ultraCompact
        />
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
