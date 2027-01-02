import { useState } from "react";
import { tryCopyText } from "@aihot/web/lib/clipboard";
import {
  buildReviewerResponseMarkdown,
  splitRawReviewerComments,
} from "../../shared/workspace-math";
import type {
  ProjectReviewCommentItem,
  ProjectReviewStatus,
  ResearchProjectItem,
  ResearchProjectSummary,
} from "../../shared/types";
import { downloadTextFile } from "../client-utils";

const STATUS_META: Record<ProjectReviewStatus, { label: string; cls: string }> = {
  todo: { label: "待处理", cls: "bg-slate-500/15 text-slate-700 dark:text-slate-300" },
  analyzing: { label: "补分析/实验中", cls: "bg-amber-500/15 text-amber-700 dark:text-amber-300" },
  revised: { label: "已改稿", cls: "bg-sky-500/15 text-sky-700 dark:text-sky-300" },
  done: { label: "已完成", cls: "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300" },
};

export function ReviewerResponsePanel({
  project,
  projectItems,
  onSave,
  onAskThinkRebuttal,
  onNotify,
}: {
  project: ResearchProjectSummary;
  projectItems: readonly ResearchProjectItem[];
  onSave: (items: ProjectReviewCommentItem[]) => Promise<void>;
  onAskThinkRebuttal: (commentText: string) => void;
  onNotify: (msg: string) => void;
}) {
  const items = project.reviewItems ?? [];
  const [rawPaste, setRawPaste] = useState("");
  const [showPaste, setShowPaste] = useState(false);
  const [filterStatus, setFilterStatus] = useState<"all" | ProjectReviewStatus>("all");
  const [busy, setBusy] = useState(false);

  const persist = async (next: ProjectReviewCommentItem[]) => {
    setBusy(true);
    try {
      await onSave(next);
    } finally {
      setBusy(false);
    }
  };

  const handleSplitPaste = async () => {
    const parsed = splitRawReviewerComments(rawPaste);
    if (parsed.length === 0) {
      onNotify("未识别到可拆分的意见文本。");
      return;
    }
    await persist([...items, ...parsed]);
    setRawPaste("");
    setShowPaste(false);
    onNotify(`已自动拆分为 ${parsed.length} 条审稿/函评意见卡片。`);
  };

  const addEmpty = async () => {
    await persist([
      ...items,
      {
        id: `rev-${Date.now().toString(36)}`,
        reviewer: "Reviewer #1",
        severity: "major",
        comment: "请填写审稿人意见或专家函评问题…",
        status: "todo",
        response: null,
        manuscriptChange: null,
        linkedItemKeys: [],
        updatedAt: new Date().toISOString(),
      },
    ]);
  };

  const updateItem = (id: string, patch: Partial<ProjectReviewCommentItem>) =>
    items.map((x) => (x.id === id ? { ...x, ...patch, updatedAt: new Date().toISOString() } : x));

  const doneCount = items.filter((i) => i.status === "done").length;
  const visible = filterStatus === "all" ? items : items.filter((i) => i.status === filterStatus);

  const handleExport = (download: boolean) => {
    const md = buildReviewerResponseMarkdown(project, items, projectItems);
    if (download) {
      downloadTextFile("Response_to_Reviewers.md", md);
      onNotify("已导出 Response_to_Reviewers.md（0 Token）。");
    } else {
      void tryCopyText(md).then((ok) => onNotify(ok ? "已复制返修回复信 Markdown。" : "复制失败。"));
    }
  };

  return (
    <section className="space-y-3 text-ui-caption">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <h3 className="text-ui-body-sm font-semibold text-ink">审稿意见 / 函评逐点回复追踪</h3>
          <span className="num rounded-full bg-bg-sunk px-2 py-0.5 text-[11px] text-ink-2">
            销项 {doneCount} / {items.length}
          </span>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={() => setShowPaste((v) => !v)}
            className="rounded-md border border-accent/40 bg-accent/10 px-2.5 py-1 font-medium text-accent"
          >
            {showPaste ? "收起粘贴框" : "批量粘贴自动拆条"}
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => void addEmpty()}
            className="rounded-md border border-line bg-surface px-2.5 py-1 text-ink-2 hover:border-accent"
          >
            + 单条
          </button>
          {items.length > 0 && (
            <>
              <button type="button" onClick={() => handleExport(false)} className="rounded-md border border-line bg-surface px-2.5 py-1 text-ink-2 hover:border-accent">复制回复信</button>
              <button type="button" onClick={() => handleExport(true)} className="rounded-md border border-line bg-surface px-2.5 py-1 text-ink-2 hover:border-accent">导出 .md</button>
            </>
          )}
        </div>
      </div>

      {showPaste && (
        <div className="space-y-2 rounded-lg border border-accent/25 bg-accent/[0.03] p-3">
          <textarea
            rows={5}
            value={rawPaste}
            onChange={(e) => setRawPaste(e.target.value)}
            placeholder={"直接粘贴整段审稿信或基金函评（支持 Reviewer #1 / #2、Major/Minor Comments、专家一/二、1. / Comment 1 自动切分）…"}
            className="w-full rounded-md border border-line bg-surface px-2.5 py-2 text-ink"
          />
          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => setShowPaste(false)} className="rounded border border-line px-3 py-1 text-ink-3">取消</button>
            <button type="button" disabled={busy || !rawPaste.trim()} onClick={() => void handleSplitPaste()} className="rounded bg-accent px-3 py-1 font-medium text-white disabled:opacity-50">
              自动切分入表
            </button>
          </div>
        </div>
      )}

      {items.length > 0 && (
        <div className="flex flex-wrap gap-1.5 text-[11px]">
          {(["all", "todo", "analyzing", "revised", "done"] as const).map((k) => {
            const count = k === "all" ? items.length : items.filter((i) => i.status === k).length;
            return (
              <button
                key={k}
                type="button"
                onClick={() => setFilterStatus(k)}
                className={`rounded-full px-2.5 py-0.5 ${filterStatus === k ? "bg-ink text-bg" : "bg-bg-sunk text-ink-3 hover:text-ink"}`}
              >
                {k === "all" ? "全部" : STATUS_META[k].label} {count}
              </button>
            );
          })}
        </div>
      )}

      {visible.length === 0 ? (
        <p className="rounded-lg border border-dashed border-line p-5 text-center text-ink-4">
          暂无审稿或函评意见记录。点击「批量粘贴自动拆条」即可逐点管理返修进度并一键生成 Response_to_Reviewers.md。
        </p>
      ) : (
        <ul className="space-y-3">
          {visible.map((it, idx) => (
            <li key={it.id} className="space-y-2 rounded-xl border border-line-soft bg-surface p-3.5">
              <div className="flex flex-wrap items-center gap-2">
                <span className="num text-[11px] font-semibold text-ink-4">#{idx + 1}</span>
                <input
                  type="text"
                  defaultValue={it.reviewer}
                  onBlur={(e) => {
                    const v = e.target.value.trim();
                    if (v && v !== it.reviewer) void persist(updateItem(it.id, { reviewer: v }));
                  }}
                  className="w-[120px] rounded border border-line bg-bg px-2 py-0.5 text-[11px] font-medium text-ink"
                />
                <select
                  value={it.severity ?? "general"}
                  onChange={(e) => void persist(updateItem(it.id, { severity: e.target.value as "major" | "minor" | "general" }))}
                  className="rounded border border-line bg-bg px-1.5 py-0.5 text-[11px] text-ink-2"
                >
                  <option value="major">Major</option>
                  <option value="minor">Minor</option>
                  <option value="general">General</option>
                </select>
                <select
                  value={it.status}
                  onChange={(e) => void persist(updateItem(it.id, { status: e.target.value as ProjectReviewStatus }))}
                  className={`rounded-full border-0 px-2.5 py-0.5 text-[11px] font-medium ${STATUS_META[it.status].cls}`}
                >
                  {(Object.keys(STATUS_META) as ProjectReviewStatus[]).map((st) => (
                    <option key={st} value={st}>{STATUS_META[st].label}</option>
                  ))}
                </select>
                <button
                  type="button"
                  onClick={() => onAskThinkRebuttal(it.comment)}
                  className="ml-auto rounded border border-indigo-400/40 bg-indigo-500/10 px-2 py-0.5 text-[11px] font-medium text-indigo-700 hover:bg-indigo-500/20 dark:text-indigo-300"
                >
                  Think 辅助回复
                </button>
                <button
                  type="button"
                  onClick={() => void persist(items.filter((x) => x.id !== it.id))}
                  className="text-ink-4 hover:text-hot"
                >
                  删除
                </button>
              </div>
              <textarea
                rows={2}
                defaultValue={it.comment}
                onBlur={(e) => {
                  const v = e.target.value.trim();
                  if (v && v !== it.comment) void persist(updateItem(it.id, { comment: v }));
                }}
                className="w-full rounded-md border border-line-soft bg-bg-sunk/40 px-2.5 py-1.5 text-ink"
              />
              <div className="grid gap-2 md:grid-cols-2">
                <textarea
                  rows={2}
                  defaultValue={it.response ?? ""}
                  onBlur={(e) => {
                    const v = e.target.value.trim() || null;
                    if (v !== (it.response ?? null)) void persist(updateItem(it.id, { response: v }));
                  }}
                  placeholder="我方回复要点 (Response)..."
                  className="w-full rounded-md border border-line bg-bg px-2.5 py-1.5 text-ink"
                />
                <textarea
                  rows={2}
                  defaultValue={it.manuscriptChange ?? ""}
                  onBlur={(e) => {
                    const v = e.target.value.trim() || null;
                    if (v !== (it.manuscriptChange ?? null)) void persist(updateItem(it.id, { manuscriptChange: v }));
                  }}
                  placeholder="正文修改位置与内容 (e.g. Page 6, Line 142)..."
                  className="w-full rounded-md border border-line bg-bg px-2.5 py-1.5 text-ink"
                />
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
