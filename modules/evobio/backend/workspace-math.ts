// Pure, zero-DB helpers for EvoBioRadar V9.0 research workspace (projects/grants, materials, notes & Markdown export).
import type {
  ProjectItemRole,
  ResearchNoteItem,
  ResearchNoteType,
  ResearchProjectItem,
  ResearchProjectKind,
  ResearchProjectStatus,
  ResearchProjectSummary,
} from "../shared/types.ts";

export const PROJECT_KIND_META: Record<ResearchProjectKind, { label: string; badge: string }> = {
  ongoing_grant: { label: "在研基金/项目", badge: "border-violet-400/40 bg-violet-500/10 text-violet-700 dark:text-violet-300" },
  grant: { label: "基金申报", badge: "border-rose-400/40 bg-rose-500/10 text-rose-700 dark:text-rose-300" },
  paper: { label: "在研论文", badge: "border-sky-400/40 bg-sky-500/10 text-sky-700 dark:text-sky-300" },
  direction: { label: "长期方向", badge: "border-emerald-400/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300" },
  idea: { label: "探索构想", badge: "border-amber-400/40 bg-amber-500/10 text-amber-700 dark:text-amber-300" },
};

export const PROJECT_STATUS_META: Record<ResearchProjectStatus, { label: string }> = {
  active: { label: "推进中" },
  drafting: { label: "撰写/凝练" },
  paused: { label: "暂缓" },
  completed: { label: "已结题/发表" },
};

export const PROJECT_ROLE_ORDER: readonly ProjectItemRole[] = [
  "evidence",
  "controversy",
  "method",
  "comparison",
  "inspiration",
];

export const PROJECT_ROLE_META: Record<ProjectItemRole, { label: string; heading: string; cls: string }> = {
  evidence: { label: "立项依据", heading: "一、立项依据与背景文献", cls: "border-sky-400/40 bg-sky-500/10 text-sky-700 dark:text-sky-300" },
  controversy: { label: "争议空白", heading: "二、科学空白与争议焦点", cls: "border-rose-400/40 bg-rose-500/10 text-rose-700 dark:text-rose-300" },
  method: { label: "方法参考", heading: "三、拟借鉴方法与软件工具", cls: "border-indigo-400/40 bg-indigo-500/10 text-indigo-700 dark:text-indigo-300" },
  comparison: { label: "对比数据", heading: "四、可对比物种与数据资源", cls: "border-emerald-400/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300" },
  inspiration: { label: "跨界灵感", heading: "五、跨领域启发与迁移思路", cls: "border-amber-400/40 bg-amber-500/10 text-amber-700 dark:text-amber-300" },
};

export const NOTE_TYPE_META: Record<ResearchNoteType, { label: string; cls: string }> = {
  idea: { label: "灵感假说", cls: "border-amber-400/40 bg-amber-500/10 text-amber-700 dark:text-amber-300" },
  reading: { label: "文献精读", cls: "border-sky-400/40 bg-sky-500/10 text-sky-700 dark:text-sky-300" },
  grant: { label: "基金思路", cls: "border-rose-400/40 bg-rose-500/10 text-rose-700 dark:text-rose-300" },
  experiment: { label: "分析/实验", cls: "border-emerald-400/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300" },
};

export function normalizeProjectKind(raw: string | undefined): ResearchProjectKind {
  return raw === "ongoing_grant" || raw === "grant" || raw === "paper" || raw === "direction" || raw === "idea" ? raw : "grant";
}

export function normalizeProjectStatus(raw: string | undefined): ResearchProjectStatus {
  return raw === "active" || raw === "drafting" || raw === "paused" || raw === "completed" ? raw : "active";
}

export function normalizeItemRole(raw: string | undefined): ProjectItemRole {
  return raw === "evidence" || raw === "method" || raw === "comparison" || raw === "controversy" || raw === "inspiration"
    ? raw
    : "evidence";
}

export function normalizeNoteType(raw: string | undefined): ResearchNoteType {
  return raw === "idea" || raw === "reading" || raw === "grant" || raw === "experiment" ? raw : "idea";
}

export function normalizeWorkspaceTags(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== "string") continue;
    const tag = item.trim().slice(0, 32);
    if (!tag || seen.has(tag)) continue;
    seen.add(tag);
    out.push(tag);
    if (out.length >= 10) break;
  }
  return out;
}

export function makeWorkspaceSlug(prefix: string, title: string): string {
  const safe = title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 28) || "item";
  return `${prefix}-${safe}-${Date.now().toString(36)}`;
}

export function buildProjectBriefMarkdown(
  project: Pick<ResearchProjectSummary, "title" | "kind" | "status" | "scientificGoal" | "hypothesis" | "keyMethods" | "deadline" | "notes">,
  items: readonly ResearchProjectItem[],
  notes: readonly ResearchNoteItem[],
): string {
  const kindLabel = PROJECT_KIND_META[project.kind]?.label ?? project.kind;
  const statusLabel = PROJECT_STATUS_META[project.status]?.label ?? project.status;
  const lines: string[] = [
    `# ${project.title}`,
    "",
    `- **类型**：${kindLabel}　｜　**状态**：${statusLabel}${project.deadline ? `　｜　**节点/截止**：${project.deadline}` : ""}`,
    `- **关联素材**：${items.length} 条　｜　**关联笔记**：${notes.length} 条`,
    "",
  ];

  if (project.scientificGoal?.trim()) {
    lines.push("## 核心科学问题", "", project.scientificGoal.trim(), "");
  }
  if (project.hypothesis?.trim()) {
    lines.push("## 研究假说", "", project.hypothesis.trim(), "");
  }
  if (project.keyMethods?.trim()) {
    lines.push("## 关键方法与技术路线", "", project.keyMethods.trim(), "");
  }
  if (project.notes?.trim()) {
    lines.push("## 总体思路备忘", "", project.notes.trim(), "");
  }

  for (const role of PROJECT_ROLE_ORDER) {
    const group = items.filter((i) => i.role === role);
    if (group.length === 0) continue;
    lines.push(`## ${PROJECT_ROLE_META[role].heading}`, "");
    for (const it of group) {
      const linkPart = it.url ? `[${it.title}](${it.url})` : it.title;
      const meta = it.sourceName ? ` *(${it.sourceName})*` : "";
      lines.push(`- ${linkPart}${meta}`);
      if (it.takeaway?.trim()) {
        lines.push(`  - **对本项目的用处**：${it.takeaway.trim()}`);
      }
    }
    lines.push("");
  }

  if (notes.length > 0) {
    lines.push("## 六、项目笔记与灵感记录", "");
    for (const n of notes) {
      const tLabel = NOTE_TYPE_META[n.noteType]?.label ?? n.noteType;
      const tagStr = n.tags.length > 0 ? ` \`${n.tags.map((t) => `#${t}`).join(" ")}\`` : "";
      lines.push(`### [${tLabel}] ${n.title}${tagStr}`, "", n.content.trim(), "");
      if (n.articleTitle) {
        lines.push(`> 关联文献：${n.articleTitle}`, "");
      }
    }
  }

  lines.push("---", `*由 EvoBioRadar 研究工作台零 Token 自动导出 · ${new Date().toISOString().slice(0, 10)}*`);
  return lines.join("\n");
}
