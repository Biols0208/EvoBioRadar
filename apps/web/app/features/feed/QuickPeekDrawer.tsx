// Desktop/mobile slide-over drawer for fast paper preview, insights generation, feedback, and quick note.
import { useEffect, useRef, useState } from "react";
import { shortAddresses } from "@aihot/contracts/addresses";
import type { FeedItemSummary } from "@aihot/contracts/site";
import type { FeedbackLabel, ItemIntelligenceResponse, ResearchInsights } from "../../../../../modules/evobio/shared/types";
import { Link } from "../../lib/link";
import { useDrawerMobileErgonomics } from "../../lib/drawer-mobile";
import { getStarred, markRead, toggleStar } from "../../lib/local-state";
import { invalidatePageReuse } from "../../lib/page-reuse";
import { patchCachedFeedbackLabel, patchCachedFeedbackNote, useScholarlyBadge } from "../../lib/scholarly-badges";
import { InsightLogicChain } from "../../../../../modules/evobio/web/ItemIntelligencePanel";
import { resolveEvobioDemandResponse } from "../../../../../modules/evobio/web/client-utils";
import { ScoreLabel } from "../../components/ui/Score";
import { ProjectAttachButton } from "../../components/ui/ProjectAttachButton";
import { StarButton } from "./parts";

export function QuickPeekDrawer({
  item,
  onClose,
  onPrev,
  onNext,
  hasPrev,
  hasNext,
  onArchived,
}: {
  item: FeedItemSummary | null;
  onClose: () => void;
  onPrev?: () => void;
  onNext?: () => void;
  hasPrev?: boolean;
  hasNext?: boolean;
  onArchived?: (item: FeedItemSummary, label: "neutral" | "noise") => void;
}) {
  const badge = useScholarlyBadge(item?.id ?? "");
  const [detail, setDetail] = useState<ItemIntelligenceResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [insights, setInsights] = useState<ResearchInsights | null>(null);
  const [showAllFields, setShowAllFields] = useState(true);
  const [genBusy, setGenBusy] = useState(false);
  const [genMsg, setGenMsg] = useState<string | null>(null);
  const [fb, setFb] = useState<FeedbackLabel | null>(null);
  const [noteDraft, setNoteDraft] = useState("");
  const [savedNote, setSavedNote] = useState<string | null>(null);
  const [noteMsg, setNoteMsg] = useState<string | null>(null);
  const [noteBusy, setNoteBusy] = useState(false);
  const [mobileNoteOpen, setMobileNoteOpen] = useState(false);
  const noteDirtyRef = useRef(false);

  useEffect(() => {
    if (!item) return;
    const ctrl = new AbortController();
    const initialNote = badge?.feedbackNote ?? "";
    noteDirtyRef.current = false;
    setMobileNoteOpen(false);
    setLoading(true);
    setDetail(null);
    setInsights(null);
    setShowAllFields(true);
    setGenMsg(null);
    setNoteMsg(null);
    setNoteDraft(initialNote);
    setSavedNote(initialNote || null);
    setFb(badge?.feedbackLabel ?? null);

    void fetch(`/api/site/evobio/items/${encodeURIComponent(item.id)}`, { signal: ctrl.signal })
      .then(async (res) => {
        if (!res.ok) return;
        const json = (await res.json()) as ItemIntelligenceResponse;
        if (ctrl.signal.aborted) return;
        setDetail(json);
        setInsights(json.insights ?? null);
        if (json.feedback?.label) {
          setFb(json.feedback.label);
        } else if (badge?.feedbackLabel) {
          setFb(badge.feedbackLabel);
        }
        const serverNote = json.feedback?.note ?? json.bookmarkNote ?? badge?.feedbackNote ?? null;
        setSavedNote(serverNote);
        if (!noteDirtyRef.current) {
          setNoteDraft(serverNote ?? "");
        }
      })
      .catch(() => {})
      .finally(() => {
        if (!ctrl.signal.aborted) setLoading(false);
      });

    return () => ctrl.abort();
  }, [item?.id]);

  const drawerTouch = useDrawerMobileErgonomics(Boolean(item), onClose);

  if (!item) return null;

  const sendFb = async (label: FeedbackLabel) => {
    setFb(label);
    patchCachedFeedbackLabel(item.id, label);
    markRead(item.id);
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
    try {
      await fetch("/api/site/evobio/feedback", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ articleId: item.id, label }),
      });
    } catch {
      // Ignore transient error.
    }
  };

  const generateInsights = async () => {
    setGenBusy(true);
    setGenMsg("正在提交后台拆解任务…");
    try {
      const res = await fetch(`/api/site/evobio/items/${encodeURIComponent(item.id)}/insights`, { method: "POST" });
      const resolved = await resolveEvobioDemandResponse<{ ok: boolean; insights?: ResearchInsights; error?: string }>(res, {
        onStatus: (m) => setGenMsg(m),
      });
      if (!resolved.ok || !resolved.data?.ok || !resolved.data.insights) {
        setGenMsg(resolved.data?.error ?? resolved.error ?? `生成失败（HTTP ${resolved.status}）`);
        return;
      }
      setInsights(resolved.data.insights);
      setGenMsg("已按需生成 10 字段拆解。");
    } catch {
      setGenMsg("网络异常，请稍后重试。");
    } finally {
      setGenBusy(false);
    }
  };

  const saveQuickNote = async () => {
    const trimmed = noteDraft.trim();
    const nextNote = trimmed || null;
    setNoteBusy(true);
    setNoteMsg(null);
    try {
      const res = await fetch(`/api/site/evobio/items/${encodeURIComponent(item.id)}/note`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ note: nextNote }),
      });
      if (res.ok) {
        const json = (await res.json()) as { note?: string | null; synced?: string };
        const persisted = json.note ?? nextNote;
        setSavedNote(persisted);
        setNoteDraft(persisted ?? "");
        noteDirtyRef.current = false;
        patchCachedFeedbackNote(item.id, persisted);
        invalidatePageReuse(["/starred", "/my-research"]);
        setNoteMsg(
          persisted
            ? (json.synced === "bookmarked" ? "已收藏并保存批注" : "批注已双向同步保存")
            : "已清空批注",
        );
      } else {
        setNoteMsg(`保存失败（HTTP ${res.status}）`);
      }
    } catch {
      setNoteMsg("网络异常");
    } finally {
      setNoteBusy(false);
    }
  };

  const doi = detail?.metadata?.doi ?? badge?.doi ?? null;
  const journal = detail?.metadata?.journal ?? badge?.journal ?? null;
  const isPreprint = detail?.metadata?.isPreprint ?? badge?.isPreprint ?? false;
  const repoUrl = detail?.software.find((s) => s.repo || s.homepage)?.repo ?? detail?.software.find((s) => s.homepage)?.homepage ?? null;
  const dateText = (item.publishedAt ?? item.timelineAt)?.slice(0, 10) ?? null;

  return (
    <div className="fixed inset-0 z-50 flex justify-end" role="dialog" aria-modal="true" aria-label="论文快速预览">
      <div className="fixed inset-0 bg-black/35 backdrop-blur-[1px]" onClick={onClose} />
      <aside
        onTouchStart={drawerTouch.onTouchStart}
        onTouchEnd={drawerTouch.onTouchEnd}
        className="relative z-10 flex h-full w-full max-w-[540px] flex-col border-l border-line bg-surface shadow-2xl"
      >
        <header className="flex items-center justify-between gap-2 border-b border-line-soft px-4 pb-2.5 pt-[max(10px,env(safe-area-inset-top))] text-ui-caption">
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={onClose}
              className="inline-flex min-h-9 items-center gap-1 rounded-lg border border-line bg-bg px-2.5 py-1 font-medium text-ink-2 hover:border-accent hover:text-accent sm:hidden"
              aria-label="返回列表"
            >
              ← 返回
            </button>
            <button
              type="button"
              disabled={!hasPrev}
              onClick={onPrev}
              className="hidden rounded-md border border-line px-2 py-1 text-ink-2 hover:border-accent hover:text-accent disabled:opacity-40 sm:inline-flex"
              title="上一篇 (k)"
            >
              ↑ k
            </button>
            <button
              type="button"
              disabled={!hasNext}
              onClick={onNext}
              className="hidden rounded-md border border-line px-2 py-1 text-ink-2 hover:border-accent hover:text-accent disabled:opacity-40 sm:inline-flex"
              title="下一篇 (j)"
            >
              ↓ j
            </button>
          </div>

          <div className="flex items-center gap-2">
            <Link
              to={`/items/${item.id}`}
              onClick={() => {
                drawerTouch.skipNextBack();
                onClose();
              }}
              className="inline-flex min-h-9 items-center rounded-lg border border-line bg-bg px-3 py-1 font-medium text-ink-2 hover:border-accent hover:text-accent"
            >
              完整详情 →
            </Link>
            <StarButton item={item} className="size-9" />
            <button
              type="button"
              onClick={onClose}
              className="inline-flex size-9 items-center justify-center rounded-lg border border-line-soft text-ui-heading-sm text-ink-3 hover:bg-bg-sunk hover:text-ink"
              aria-label="关闭预览"
            >
              ×
            </button>
          </div>
        </header>

        <div className="flex-1 space-y-4 overflow-y-auto px-5 py-4">
          <div className="space-y-2">
            <div className="flex flex-wrap items-center gap-1.5 text-ui-caption text-ink-3">
              <span className="font-medium text-ink-2">{journal || item.source.name}</span>
              {dateText && (
                <span className="num text-ink-4">· {dateText}</span>
              )}
              {isPreprint && (
                <span className="rounded-full border border-amber-400/40 bg-amber-500/10 px-2 py-0.5 text-amber-700 dark:text-amber-300">
                  预印本
                </span>
              )}
              {detail?.metadata?.versionStatus === "preprint_and_published" && (
                <span className="rounded-full border border-emerald-400/40 bg-emerald-500/10 px-2 py-0.5 text-emerald-700 dark:text-emerald-300">
                  已正式发表
                </span>
              )}
            </div>
            <h2 className="text-ui-heading-sm font-semibold leading-[1.45] text-ink">
              {item.title}
            </h2>
            {badge?.originalTitle && (
              <p className="text-ui-caption leading-snug text-ink-4">{badge.originalTitle}</p>
            )}
            <div className="flex flex-wrap items-center gap-2 text-ui-caption">
              <ScoreLabel score={item.score} compact />
              {badge?.relevanceScore !== null && badge?.relevanceScore !== undefined && (
                <span className={`num rounded-full px-2 py-0.5 ${badge.relevanceScore >= 70 ? "bg-accent/15 font-medium text-accent" : "border border-line-soft bg-bg-sunk/60 text-ink-3"}`}>
                  相关 {badge.relevanceScore}
                </span>
              )}
              {doi && (
                <a
                  href={`https://doi.org/${doi}`}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="mono max-w-full break-all rounded-full border border-line-soft bg-bg-sunk/60 px-2 py-0.5 text-ink-2 hover:border-accent hover:text-accent"
                >
                  DOI: {doi}
                </a>
              )}
              {repoUrl && (
                <a
                  href={repoUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="mono rounded-full border border-line-soft bg-bg-sunk/60 px-2 py-0.5 text-ink-2 hover:border-accent hover:text-accent"
                >
                  &lt;/&gt; 代码仓库
                </a>
              )}
            </div>
          </div>

          {item.summary && (
            <div className="space-y-1.5 rounded-xl bg-bg-sunk/60 p-3.5 text-ui-body-sm leading-[1.75] text-ink-2">
              <div className="text-ui-caption font-semibold text-ink-3">中文摘要</div>
              <p>{shortAddresses(item.summary)}</p>
            </div>
          )}

          {item.reason && (
            <p className="rounded-lg border border-line-soft bg-bg px-3 py-2 text-ui-caption-lg leading-relaxed text-note">
              推荐理由：{item.reason}
            </p>
          )}

          <section className="space-y-2.5 rounded-xl border border-line p-3.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-ui-caption-lg font-semibold text-ink">研究逻辑 5 阶段拆解</h3>
              {insights && (
                <button
                  type="button"
                  onClick={() => setShowAllFields((v) => !v)}
                  className="text-ui-caption text-accent hover:underline"
                >
                  {showAllFields ? "精简为 5 步核心" : "展开完整 5 阶段"}
                </button>
              )}
            </div>

            {loading ? (
              <p className="text-ui-caption text-ink-4">正在读取文献情报...</p>
            ) : insights ? (
              <div className="space-y-2 text-ui-caption-lg">
                {insights.abstractOnly && (
                  <p className="rounded bg-amber-500/10 px-2 py-1 text-ui-caption text-amber-700 dark:text-amber-300">
                    基于摘要/短文生成，实验细节与局限需结合原文核对。
                  </p>
                )}
                <InsightLogicChain
                  insights={insights}
                  compact
                  expanded={showAllFields}
                  onSelectStep={() => setShowAllFields(true)}
                />
              </div>
            ) : (
              <div className="space-y-2 text-ui-caption">
                <p className="text-ink-3">尚未生成拆解。点击下方按钮按需消耗 1 次 LLM 调用生成（若遇历史卡住收据会自动释放并重试）。</p>
                <button
                  type="button"
                  disabled={genBusy}
                  onClick={() => void generateInsights()}
                  className="rounded-lg bg-accent px-3 py-1.5 font-medium text-white hover:opacity-90 disabled:opacity-50"
                >
                  {genBusy ? "生成中..." : "手动生成 10 字段拆解"}
                </button>
                {genMsg && <p className="text-ink-2">{genMsg}</p>}
              </div>
            )}
          </section>
        </div>

        <footer className="space-y-2 border-t border-line-soft bg-bg px-4 pb-[max(12px,env(safe-area-inset-bottom))] pt-3 text-ui-caption">
          <div className="flex flex-wrap items-center gap-1.5">
            {([
              { key: "must_read", label: "必读", activeCls: "bg-rose-500/20 text-rose-700 dark:text-rose-300", hoverCls: "hover:border-rose-400" },
              { key: "useful", label: "有用", activeCls: "bg-emerald-500/20 text-emerald-700 dark:text-emerald-300", hoverCls: "hover:border-emerald-400" },
              { key: "neutral", label: "一般", activeCls: "bg-blue-500/20 text-blue-700 dark:text-blue-300", hoverCls: "hover:border-blue-400" },
              { key: "noise", label: "噪声", activeCls: "bg-slate-500/25 text-slate-700 dark:text-slate-300", hoverCls: "hover:border-slate-400" },
            ] as Array<{ key: FeedbackLabel; label: string; activeCls: string; hoverCls: string }>).map((opt) => (
              <button
                key={opt.key}
                type="button"
                onClick={() => void sendFb(opt.key)}
                title="标注并自动设为已读"
                className={`rounded-full px-2.5 py-1 font-medium transition-colors ${
                  fb === opt.key ? opt.activeCls : `border border-line bg-surface text-ink-2 ${opt.hoverCls}`
                }`}
              >
                {opt.label}
              </button>
            ))}
            <span className="ml-auto flex flex-wrap items-center gap-2">
              {!mobileNoteOpen && !savedNote && !noteDraft && (
                <button
                  type="button"
                  onClick={() => setMobileNoteOpen(true)}
                  className="rounded-full border border-line bg-surface px-2.5 py-1 text-[11px] font-medium text-ink-2 sm:hidden"
                >
                  ✎ 批注
                </button>
              )}
              <ProjectAttachButton
                itemKey={item.id}
                itemKind="paper"
                title={item.title}
                url={`/items/${item.id}`}
                sourceName={journal || item.source.name}
                placement="top"
              />
              {noteMsg && <span className="text-accent">{noteMsg}</span>}
            </span>
          </div>
          <div className={`${mobileNoteOpen || savedNote || noteDraft ? "block" : "hidden sm:block"} space-y-1`}>
            {savedNote && (
              <div className="text-[11px] text-ink-4">已有批注 · 可直接修改（不会覆盖未保存内容，清空后点保存可移除）</div>
            )}
            <div className="flex items-end gap-2">
              <textarea
                rows={2}
                value={noteDraft}
                maxLength={600}
                onChange={(e) => {
                  noteDirtyRef.current = true;
                  setNoteDraft(e.target.value);
                }}
                onKeyDown={(e) => {
                  if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
                    e.preventDefault();
                    void saveQuickNote();
                  }
                }}
                placeholder="批注（Cmd/Ctrl + Enter 保存，自动双向同步到卡片、收藏与工作台）..."
                className="flex-1 rounded-lg border border-line bg-surface px-2.5 py-1.5 text-ink placeholder:text-ink-4 focus:border-accent focus:outline-none"
              />
              <button
                type="button"
                disabled={noteBusy || (!noteDraft.trim() && !savedNote)}
                onClick={() => void saveQuickNote()}
                className="rounded-lg bg-ink px-3 py-1.5 font-medium text-bg hover:opacity-90 disabled:opacity-40"
              >
                {noteBusy ? "保存中..." : "保存"}
              </button>
            </div>
          </div>
          <div className="flex items-center justify-between gap-2 border-t border-line-soft pt-2 sm:hidden">
            {(hasPrev || hasNext) && (
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  disabled={!hasPrev}
                  onClick={onPrev}
                  className="inline-flex min-h-10 items-center rounded-lg border border-line bg-surface px-3 py-1.5 font-medium text-ink-2 active:bg-bg-sunk disabled:opacity-40"
                >
                  ← 上一篇
                </button>
                <button
                  type="button"
                  disabled={!hasNext}
                  onClick={onNext}
                  className="inline-flex min-h-10 items-center rounded-lg border border-line bg-surface px-3 py-1.5 font-medium text-ink-2 active:bg-bg-sunk disabled:opacity-40"
                >
                  下一篇 →
                </button>
              </div>
            )}
            <button
              type="button"
              onClick={onClose}
              className="ml-auto inline-flex min-h-10 items-center rounded-lg border border-line-strong bg-ink px-4 py-1.5 font-semibold text-bg active:opacity-85"
            >
              ✕ 关闭返回
            </button>
          </div>
        </footer>
      </aside>
    </div>
  );
}
