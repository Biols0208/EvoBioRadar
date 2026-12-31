import { useState } from "react";
import { MILESTONE_TEMPLATES } from "../../backend/workspace-math";
import type {
  ProjectMilestoneCategory,
  ProjectMilestoneItem,
  ResearchProjectSummary,
} from "../../shared/types";

const CAT_LABELS: Record<ProjectMilestoneCategory, string> = {
  analysis: "分析",
  experiment: "实验",
  figure: "绘图",
  writing: "写作",
  review: "核查/审稿",
  admin: "行政/提交",
};

export function ProjectMilestonesPanel({
  project,
  onSave,
}: {
  project: ResearchProjectSummary;
  onSave: (milestones: ProjectMilestoneItem[]) => Promise<void>;
}) {
  const milestones = project.milestones ?? [];
  const [title, setTitle] = useState("");
  const [dueDate, setDueDate] = useState("");
  const [category, setCategory] = useState<ProjectMilestoneCategory>("writing");
  const [busy, setBusy] = useState(false);

  const persist = async (next: ProjectMilestoneItem[]) => {
    setBusy(true);
    try {
      await onSave(next);
    } finally {
      setBusy(false);
    }
  };

  const addOne = async () => {
    const clean = title.trim();
    if (!clean) return;
    const item: ProjectMilestoneItem = {
      id: `ms-${Date.now().toString(36)}`,
      title: clean.slice(0, 160),
      done: false,
      dueDate: dueDate.trim() || null,
      category,
    };
    setTitle("");
    setDueDate("");
    await persist([...milestones, item]);
  };

  const applyTemplate = async (key: keyof typeof MILESTONE_TEMPLATES) => {
    const tpl = MILESTONE_TEMPLATES[key];
    const existingTitles = new Set(milestones.map((m) => m.title));
    const added = tpl.items
      .filter((it) => !existingTitles.has(it.title))
      .map((it, i) => ({
        id: `ms-${key}-${Date.now().toString(36)}-${i}`,
        title: it.title,
        done: false,
        category: it.category,
      }));
    if (added.length > 0) await persist([...milestones, ...added]);
  };

  const doneCount = milestones.filter((m) => m.done).length;
  const pct = milestones.length > 0 ? Math.round((doneCount / milestones.length) * 100) : 0;

  return (
    <section className="space-y-3 text-ui-caption">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <h3 className="text-ui-body-sm font-semibold text-ink">子任务里程碑清单</h3>
          <span className="num rounded-full bg-bg-sunk px-2 py-0.5 text-[11px] text-ink-2">
            {doneCount} / {milestones.length} ({pct}%)
          </span>
        </div>
        <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
          {(Object.keys(MILESTONE_TEMPLATES) as Array<keyof typeof MILESTONE_TEMPLATES>).map((k) => (
            <button
              key={k}
              type="button"
              disabled={busy}
              onClick={() => void applyTemplate(k)}
              className="rounded-full border border-line bg-surface px-2.5 py-0.5 text-ink-2 hover:border-accent hover:text-accent disabled:opacity-50"
            >
              + {MILESTONE_TEMPLATES[k].label}
            </button>
          ))}
        </div>
      </div>

      {milestones.length > 0 && (
        <div className="h-1.5 w-full overflow-hidden rounded-full bg-bg-sunk">
          <div className="h-full rounded-full bg-emerald-500 transition-all" style={{ width: `${pct}%` }} />
        </div>
      )}

      <div className="flex flex-wrap items-center gap-2 rounded-lg border border-line-soft bg-bg-sunk/30 p-2.5">
        <select
          value={category}
          onChange={(e) => setCategory(e.target.value as ProjectMilestoneCategory)}
          className="rounded-md border border-line bg-surface px-2 py-1 text-ink-2"
        >
          {(Object.keys(CAT_LABELS) as ProjectMilestoneCategory[]).map((k) => (
            <option key={k} value={k}>{CAT_LABELS[k]}</option>
          ))}
        </select>
        <input
          type="text"
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter") void addOne(); }}
          placeholder="新增子任务（设日期后自动同步至首页科研日历与微信早报）"
          className="min-w-[200px] flex-1 rounded-md border border-line bg-surface px-2.5 py-1 text-ink"
        />
        <input
          type="date"
          value={dueDate}
          onChange={(e) => setDueDate(e.target.value)}
          className="rounded-md border border-line bg-surface px-2 py-1 text-ink-2"
        />
        <button
          type="button"
          disabled={busy || !title.trim()}
          onClick={() => void addOne()}
          className="rounded-md bg-accent px-3 py-1 font-medium text-white hover:opacity-90 disabled:opacity-50"
        >
          添加
        </button>
      </div>

      {milestones.length === 0 ? (
        <p className="rounded-lg border border-dashed border-line p-5 text-center text-ink-4">
          暂无子任务。可点击上方预设模板一键导入，带日期的未完成任务会自动进入首页日历条与微信早报倒计时。
        </p>
      ) : (
        <ul className="space-y-1.5">
          {milestones.map((m) => (
            <li
              key={m.id}
              className={`flex flex-wrap items-center gap-2 rounded-lg border px-3 py-2 ${
                m.done ? "border-line-soft bg-bg-sunk/30 opacity-75" : "border-line-soft bg-surface"
              }`}
            >
              <input
                type="checkbox"
                checked={m.done}
                disabled={busy}
                onChange={() => void persist(milestones.map((x) => (x.id === m.id ? { ...x, done: !x.done } : x)))}
                className="size-4 accent-emerald-600"
              />
              <span className="rounded bg-bg-sunk px-1.5 py-0 text-[10px] text-ink-3">
                {CAT_LABELS[m.category ?? "writing"]}
              </span>
              <span className={`min-w-[160px] flex-1 text-ui-caption-lg ${m.done ? "line-through text-ink-4" : "text-ink"}`}>
                {m.title}
              </span>
              <input
                type="date"
                value={m.dueDate ?? ""}
                disabled={busy}
                onChange={(e) => void persist(milestones.map((x) => (x.id === m.id ? { ...x, dueDate: e.target.value || null } : x)))}
                className="num rounded border border-line bg-bg px-1.5 py-0.5 text-[11px] text-ink-3"
              />
              <button
                type="button"
                disabled={busy}
                onClick={() => void persist(milestones.filter((x) => x.id !== m.id))}
                className="text-ink-4 hover:text-hot"
              >
                删除
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
