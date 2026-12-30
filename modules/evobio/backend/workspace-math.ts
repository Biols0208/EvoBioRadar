// Pure, zero-DB helpers for EvoBioRadar V9.0 research workspace (projects/grants, materials, notes & Markdown export).
import type {
  ProjectItemRole,
  ProjectStageEntry,
  ProjectThinkMode,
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
  paper: { label: "论文稿件", badge: "border-sky-400/40 bg-sky-500/10 text-sky-700 dark:text-sky-300" },
  direction: { label: "长期方向", badge: "border-emerald-400/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300" },
  idea: { label: "探索构想", badge: "border-amber-400/40 bg-amber-500/10 text-amber-700 dark:text-amber-300" },
};

export const PROJECT_STATUS_META: Record<ResearchProjectStatus, { label: string }> = {
  active: { label: "推进中" },
  drafting: { label: "撰写/凝练" },
  paused: { label: "暂缓" },
  completed: { label: "已结题/发表" },
  outlining: { label: "提纲/构思" },
  revising: { label: "修改打磨" },
  submitted: { label: "已投稿/已提交" },
  under_review: { label: "外审中" },
  major_revision: { label: "大修" },
  minor_revision: { label: "小修" },
  accepted: { label: "已接收" },
  published: { label: "已发表" },
  rejected: { label: "拒稿/转投" },
  preparing: { label: "选题筹备" },
  review: { label: "函评/会评" },
  funded: { label: "已获批" },
  midpoint: { label: "中期检查" },
  closing: { label: "结题验收" },
};

export const ALL_PROJECT_STATUSES: readonly ResearchProjectStatus[] = [
  "active",
  "drafting",
  "paused",
  "completed",
  "outlining",
  "revising",
  "submitted",
  "under_review",
  "major_revision",
  "minor_revision",
  "accepted",
  "published",
  "rejected",
  "preparing",
  "review",
  "funded",
  "midpoint",
  "closing",
];

export const PAPER_STAGE_PIPELINE: readonly ResearchProjectStatus[] = [
  "outlining",
  "drafting",
  "revising",
  "submitted",
  "under_review",
  "major_revision",
  "minor_revision",
  "accepted",
  "published",
];

export const GRANT_APPLY_PIPELINE: readonly ResearchProjectStatus[] = [
  "preparing",
  "drafting",
  "submitted",
  "review",
  "funded",
];

export const GRANT_ONGOING_PIPELINE: readonly ResearchProjectStatus[] = [
  "funded",
  "active",
  "midpoint",
  "closing",
  "completed",
];

export function isPaperProjectKind(kind: ResearchProjectKind): boolean {
  return kind === "paper";
}

export function getPipelineForKind(kind: ResearchProjectKind): readonly ResearchProjectStatus[] {
  if (kind === "paper") return PAPER_STAGE_PIPELINE;
  if (kind === "ongoing_grant") return GRANT_ONGOING_PIPELINE;
  if (kind === "grant") return GRANT_APPLY_PIPELINE;
  return ["preparing", "drafting", "active", "paused", "completed"];
}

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

export function getRoleMetaForKind(
  kind: ResearchProjectKind,
): Record<ProjectItemRole, { label: string; heading: string; cls: string }> {
  if (kind === "paper") {
    return {
      evidence: { label: "引言背景", heading: "一、引言背景与核心文献", cls: "border-sky-400/40 bg-sky-500/10 text-sky-700 dark:text-sky-300" },
      controversy: { label: "争议缺口", heading: "二、科学空白与争议焦点", cls: "border-rose-400/40 bg-rose-500/10 text-rose-700 dark:text-rose-300" },
      method: { label: "方法与代码", heading: "三、方法与软件工具引用", cls: "border-indigo-400/40 bg-indigo-500/10 text-indigo-700 dark:text-indigo-300" },
      comparison: { label: "对比结果", heading: "四、对比结果与公共数据集", cls: "border-emerald-400/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300" },
      inspiration: { label: "讨论延伸", heading: "五、讨论延伸与机制启发", cls: "border-amber-400/40 bg-amber-500/10 text-amber-700 dark:text-amber-300" },
    };
  }
  return PROJECT_ROLE_META;
}

export function normalizeProjectKind(raw: string | undefined): ResearchProjectKind {
  return raw === "ongoing_grant" || raw === "grant" || raw === "paper" || raw === "direction" || raw === "idea" ? raw : "grant";
}

export function normalizeProjectStatus(raw: string | undefined): ResearchProjectStatus {
  return raw && (ALL_PROJECT_STATUSES as readonly string[]).includes(raw)
    ? (raw as ResearchProjectStatus)
    : "active";
}

export function normalizeStageHistory(raw: unknown): ProjectStageEntry[] {
  let list: unknown = raw;
  if (typeof raw === "string") {
    try {
      list = JSON.parse(raw);
    } catch {
      return [];
    }
  }
  if (!Array.isArray(list)) return [];
  const out: ProjectStageEntry[] = [];
  for (const item of list) {
    if (!item || typeof item !== "object") continue;
    const obj = item as Record<string, unknown>;
    const note = typeof obj.note === "string" ? obj.note.trim().slice(0, 2000) : "";
    if (!note) continue;
    out.push({
      at: typeof obj.at === "string" ? obj.at : new Date().toISOString(),
      stage: normalizeProjectStatus(typeof obj.stage === "string" ? obj.stage : undefined),
      version: typeof obj.version === "string" && obj.version.trim() ? obj.version.trim().slice(0, 60) : null,
      venue: typeof obj.venue === "string" && obj.venue.trim() ? obj.venue.trim().slice(0, 120) : null,
      note,
    });
  }
  return out.slice(-100);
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
  project: Pick<ResearchProjectSummary, "title" | "kind" | "status" | "scientificGoal" | "hypothesis" | "keyMethods" | "deadline" | "notes" | "targetVenue" | "currentVersion" | "stageHistory">,
  items: readonly ResearchProjectItem[],
  notes: readonly ResearchNoteItem[],
): string {
  const kindLabel = PROJECT_KIND_META[project.kind]?.label ?? project.kind;
  const statusLabel = PROJECT_STATUS_META[project.status]?.label ?? project.status;
  const roleMeta = getRoleMetaForKind(project.kind);
  const metaParts = [
    `**类型**：${kindLabel}`,
    `**状态**：${statusLabel}`,
    ...(project.targetVenue?.trim() ? [`**${project.kind === "paper" ? "目标期刊" : "资助机构/类型"}**：${project.targetVenue.trim()}`] : []),
    ...(project.currentVersion?.trim() ? [`**当前版本**：${project.currentVersion.trim()}`] : []),
    ...(project.deadline ? [`**节点/截止**：${project.deadline}`] : []),
  ];
  const lines: string[] = [
    `# ${project.title}`,
    "",
    `- ${metaParts.join("　｜　")}`,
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
    lines.push(`## ${roleMeta[role].heading}`, "");
    for (const it of group) {
      const linkPart = it.url ? `[${it.title}](${it.url})` : it.title;
      const meta = it.sourceName ? ` *(${it.sourceName})*` : "";
      lines.push(`- ${linkPart}${meta}`);
      if (it.takeaway?.trim()) {
        lines.push(`  - **对本${project.kind === "paper" ? "稿件" : "项目"}的用处**：${it.takeaway.trim()}`);
      }
    }
    lines.push("");
  }

  if (project.stageHistory && project.stageHistory.length > 0) {
    lines.push(`## ${project.kind === "paper" ? "版本迭代与审稿意见记录" : "申报与进展节点记录"}`, "");
    for (const entry of project.stageHistory) {
      const st = PROJECT_STATUS_META[entry.stage]?.label ?? entry.stage;
      const tags = [entry.version ? `版本 ${entry.version}` : "", entry.venue || ""].filter(Boolean).join(" · ");
      lines.push(`- **${entry.at.slice(0, 10)}** [${st}]${tags ? ` *(${tags})*` : ""}：${entry.note}`);
    }
    lines.push("");
  }

  if (notes.length > 0) {
    lines.push("## 六、笔记与灵感记录", "");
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

export const PROJECT_THINK_MODES: ReadonlyArray<{
  key: ProjectThinkMode;
  label: string;
  shortDesc: string;
  defaultNoteType: ResearchNoteType;
  purpose: string;
}> = [
  { key: "critique", label: "函评 / 审稿人诊断", shortDesc: "挑逻辑断层、假说可证伪性与证据盲区", defaultNoteType: "grant", purpose: "project_think_critique" },
  { key: "grant_outline", label: "立项依据与假说推演", shortDesc: "基于已归入文献凝练递进式立项框架", defaultNoteType: "grant", purpose: "project_think_grant" },
  { key: "methods_plan", label: "技术路线与风险预案", shortDesc: "结合方法文献细化对照、分析与审稿应对", defaultNoteType: "experiment", purpose: "project_think_methods" },
  { key: "qa", label: "自由科研追问", shortDesc: "围绕本项目上下文提出任意深度问题", defaultNoteType: "idea", purpose: "project_think_qa" },
];

export function getThinkModesForKind(kind: ResearchProjectKind): typeof PROJECT_THINK_MODES {
  if (kind === "paper") {
    return [
      { key: "critique", label: "Reviewer #2 审稿模拟", shortDesc: "模拟顶刊审稿人挑结论边界、对照缺陷与大修风险", defaultNoteType: "reading", purpose: "project_think_critique" },
      { key: "grant_outline", label: "引言与讨论框架推演", shortDesc: "基于已归入文献组织 Introduction/Discussion 递进逻辑", defaultNoteType: "reading", purpose: "project_think_grant" },
      { key: "methods_plan", label: "方法对照与返修预案", shortDesc: "细化分析流程、补充实验对照与 Response Letter 策略", defaultNoteType: "experiment", purpose: "project_think_methods" },
      { key: "qa", label: "自由论文追问", shortDesc: "围绕本稿件文献、审稿记录与版本进展深度追问", defaultNoteType: "idea", purpose: "project_think_qa" },
    ];
  }
  return PROJECT_THINK_MODES;
}

export interface ProjectReadinessCheck {
  key: "goal" | "hypothesis" | "evidence" | "method" | "controversy" | "notes";
  label: string;
  passed: boolean;
}

export interface ProjectReadinessResult {
  scorePct: number;
  passed: number;
  total: number;
  checks: ProjectReadinessCheck[];
  daysLeft: number | null;
  deadlineUrgent: boolean;
}

export function parseDeadlineDaysLeft(deadline: string | null | undefined, nowMs = Date.now()): number | null {
  if (!deadline) return null;
  const trimmed = deadline.trim();
  const fullMatch = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(trimmed);
  let targetMs: number | null = null;
  if (fullMatch) {
    const y = Number(fullMatch[1]);
    const m = Number(fullMatch[2]);
    const d = Number(fullMatch[3]);
    targetMs = Date.UTC(y, m - 1, d, 23, 59, 59);
  } else {
    const ymMatch = /^(\d{4})-(\d{1,2})$/.exec(trimmed);
    if (ymMatch) {
      const y = Number(ymMatch[1]);
      const m = Number(ymMatch[2]);
      // Last day of the given month (day 0 of next month)
      targetMs = Date.UTC(y, m, 0, 23, 59, 59);
    }
  }
  if (targetMs === null || !Number.isFinite(targetMs)) return null;
  return Math.ceil((targetMs - nowMs) / 86_400_000);
}

export function computeProjectReadiness(
  project: Pick<ResearchProjectSummary, "scientificGoal" | "hypothesis" | "deadline">,
  items: readonly Pick<ResearchProjectItem, "role">[],
  notes: readonly unknown[],
  nowMs = Date.now(),
): ProjectReadinessResult {
  let evidenceCount = 0;
  let methodCount = 0;
  let controversyCount = 0;
  for (const it of items) {
    if (it.role === "evidence") evidenceCount++;
    else if (it.role === "method") methodCount++;
    else if (it.role === "controversy") controversyCount++;
  }
  const checks: ProjectReadinessCheck[] = [
    { key: "goal", label: "核心科学问题", passed: Boolean(project.scientificGoal?.trim()) },
    { key: "hypothesis", label: "研究假说", passed: Boolean(project.hypothesis?.trim()) },
    { key: "evidence", label: "立项依据 ≥ 2", passed: evidenceCount >= 2 },
    { key: "method", label: "方法参考 ≥ 1", passed: methodCount >= 1 },
    { key: "controversy", label: "争议/空白 ≥ 1", passed: controversyCount >= 1 },
    { key: "notes", label: "项目笔记 ≥ 1", passed: notes.length >= 1 },
  ];
  const passed = checks.filter((c) => c.passed).length;
  const daysLeft = parseDeadlineDaysLeft(project.deadline, nowMs);
  return {
    scorePct: Math.round((passed / checks.length) * 100),
    passed,
    total: checks.length,
    checks,
    daysLeft,
    deadlineUrgent: daysLeft !== null && daysLeft <= 30,
  };
}

export interface EnrichedProjectContextItem extends ResearchProjectItem {
  journal?: string | null;
  doi?: string | null;
  publishedAt?: string | null;
  excerpt?: string | null;
  coreQuestion?: string | null;
  evidenceBoundary?: string | null;
  methodTransfer?: string | null;
}

export function buildProjectThinkPrompt(opts: {
  mode: ProjectThinkMode;
  project: Pick<ResearchProjectSummary, "title" | "kind" | "status" | "scientificGoal" | "hypothesis" | "keyMethods" | "deadline" | "notes" | "targetVenue" | "currentVersion" | "stageHistory">;
  items: readonly EnrichedProjectContextItem[];
  notes: readonly ResearchNoteItem[];
  question?: string | null;
}): { title: string; system: string; user: string } {
  const isPaper = opts.project.kind === "paper";
  const modesForKind = getThinkModesForKind(opts.project.kind);
  const modeMeta = modesForKind.find((m) => m.key === opts.mode) ?? modesForKind[0]!;
  const roleMeta = getRoleMetaForKind(opts.project.kind);
  const kindLabel = PROJECT_KIND_META[opts.project.kind]?.label ?? opts.project.kind;
  const statusLabel = PROJECT_STATUS_META[opts.project.status]?.label ?? opts.project.status;

  const taskInstruction = (() => {
    if (isPaper) {
      switch (opts.mode) {
        case "critique":
          return "请作为目标期刊的 Reviewer #2，按以下结构给出尖锐但建设性的审稿意见：\n1. **Overall Summary & Significance**（创新性与期刊匹配度评估）\n2. **Major Comments（关键逻辑与证据缺陷）**（指出论证跳跃、对照缺失、替代解释未排除之处）\n3. **Minor Comments（表述与细节改进）**\n4. **三条最优先的返修补强动作与建议补查文献方向**";
        case "grant_outline":
          return "请按顶刊论文逻辑输出 Introduction 与 Discussion 递进框架：\n1. **Introduction 三段式递进脉络**（背景→瓶颈→本研究切入，引用 [n]）\n2. **核心发现与替代解释排除清单**\n3. **Discussion 对比现有研究与局限性边界**\n4. **已引用素材编号表**";
        case "methods_plan":
          return "请输出面向返修/投稿的方法验证与 Response Letter 预案：\n1. **分析流程与关键参数核查清单**\n2. **必须补充的阳性/阴性对照与敏感性分析**\n3. **常见审稿质疑点与逐点回复思路（Point-by-Point）**";
        case "qa":
          return "请紧扣用户的论文追问，严格基于稿件设定、审稿记录、关联文献 [n] 与笔记，给出深度可执行的修改与回复建议。";
      }
    }
    switch (opts.mode) {
      case "critique":
        return "请按以下结构输出严格的函评/审稿人诊断：\n1. **科学问题凝练度评估**（是否清晰、有价值、可聚焦）\n2. **假说可证伪性与逻辑漏洞清单**（指出跳跃论证、替代解释未排除处）\n3. **当前文献证据缺口与潜在反证风险**（指出缺少哪类证据或争议文献）\n4. **三条最高优先级的修改与补充检索动作**";
      case "grant_outline":
        return "请按递进论证结构输出立项依据与假说推演框架：\n1. **生物学问题与重要意义**\n2. **国内外研究现状与关键瓶颈**（引用给定文献编号 [n]）\n3. **本项目切入点、核心假说与创新之处**\n4. **分层次研究内容（2–3 块）与关键科学问题**\n5. **已引用文献编号对应表**（仅列实际引用的给定素材）";
      case "methods_plan":
        return "请输出可执行的技术路线与风险预案：\n1. **数据与样本设计**\n2. **核心生信/实验流程**（结合已归入方法文献/软件 [n]）\n3. **关键对照与验证策略**\n4. **审稿人/评审最可能质疑的 3 个技术风险与应对预案**";
      case "qa":
        return "请紧扣用户的科研追问，严格基于给定项目背景、文献 [n] 与笔记，给出深度、结构化、可落地的分析与下一步行动建议。";
    }
  })();

  const system = [
    isPaper
      ? "你是一名进化生物学、比较基因组学及生命科学领域的顶刊（Nature/Science 子刊、MBE、Genome Research 等）资深审稿人（Reviewer #2）与编辑。"
      : "你是一名进化生物学、比较基因组学及生命科学领域的资深基金函评专家与顶刊审稿人。",
    "硬性准则：",
    "1. 严禁编造任何给定材料之外的文献、作者、年份、DOI 或实验数据。",
    "2. 引用给定素材必须使用 `[1]`, `[2]` 编号（与下方清单一一对应）。",
    "3. 当证据或信息不足时，必须明确标注「⚠️ 当前素材证据缺口」，并给出建议补充检索的方向或关键词。",
    "4. 直接输出规范、克制、信息密度高的中文科研 Markdown（使用分级标题、要点、必要时用表格对比），不要包裹 ```markdown 外框，也不要输出 JSON。",
  ].join("\n");

  const headerLines = [
    `【推演任务】${modeMeta.label}`,
    `【${isPaper ? "稿件标题" : "项目名称"}】${opts.project.title}`,
    `【类型/阶段】${kindLabel} / ${statusLabel}${opts.project.targetVenue?.trim() ? ` · ${isPaper ? "目标期刊" : "资助方"}：${opts.project.targetVenue.trim()}` : ""}${opts.project.currentVersion?.trim() ? ` · 版本：${opts.project.currentVersion.trim()}` : ""}${opts.project.deadline ? `（节点：${opts.project.deadline}）` : ""}`,
    `【核心科学问题】${opts.project.scientificGoal?.trim() || "（暂未填写）"}`,
    `【研究假说】${opts.project.hypothesis?.trim() || "（暂未填写）"}`,
    `【关键方法与技术路线】${opts.project.keyMethods?.trim() || "（暂未填写）"}`,
    ...(opts.project.notes?.trim() ? [`【总体备忘】${opts.project.notes.trim().slice(0, 600)}`] : []),
    ...(opts.project.stageHistory && opts.project.stageHistory.length > 0
      ? [
          `\n【近期版本与审稿记录】`,
          ...opts.project.stageHistory.slice(-6).map((h) => `- ${h.at.slice(0, 10)} [${PROJECT_STATUS_META[h.stage]?.label ?? h.stage}]${h.version ? ` (${h.version})` : ""}：${h.note.slice(0, 260)}`),
        ]
      : []),
    ...(opts.mode === "qa" && opts.question?.trim() ? [`\n【用户具体追问】\n${opts.question.trim()}`] : []),
  ];

  const itemLines = opts.items.slice(0, 20).map((it, i) => {
    const roleLabel = roleMeta[it.role]?.label ?? it.role;
    const meta = [it.journal || it.sourceName || it.itemKind, it.publishedAt?.slice(0, 10), it.doi ? `DOI:${it.doi}` : ""].filter(Boolean).join(" · ");
    const details = [
      it.takeaway?.trim() ? `  - 用户标注用处：${it.takeaway.trim()}` : "",
      it.coreQuestion?.trim() ? `  - 核心科学问题：${it.coreQuestion.trim().slice(0, 260)}` : "",
      it.evidenceBoundary?.trim() ? `  - 证据边界：${it.evidenceBoundary.trim().slice(0, 240)}` : "",
      it.methodTransfer?.trim() ? `  - 方法迁移：${it.methodTransfer.trim().slice(0, 220)}` : "",
      !it.coreQuestion && it.excerpt?.trim() ? `  - 摘要/摘录：${it.excerpt.trim().slice(0, 320)}` : "",
    ].filter(Boolean);
    return [`[${i + 1}] [${roleLabel}] ${it.title}${meta ? ` (${meta})` : ""}`, ...details].join("\n");
  });

  const noteLines = opts.notes.slice(0, 12).map((n, i) => {
    const tLabel = NOTE_TYPE_META[n.noteType]?.label ?? n.noteType;
    return `N${i + 1}. [${tLabel}] ${n.title}：${n.content.trim().slice(0, 420)}`;
  });

  const rawUser = [
    headerLines.join("\n"),
    "",
    `【已归入项目素材（共 ${opts.items.length} 条，以下展示前 ${Math.min(opts.items.length, 20)} 条）】`,
    itemLines.length > 0 ? itemLines.join("\n\n") : "（当前项目尚未归入任何文献或素材）",
    "",
    `【项目笔记与灵感（共 ${opts.notes.length} 条，以下展示前 ${Math.min(opts.notes.length, 12)} 条）】`,
    noteLines.length > 0 ? noteLines.join("\n") : "（当前项目暂无绑定笔记）",
    "",
    "【输出要求】",
    taskInstruction,
  ].join("\n");

  const user = rawUser.length > 14_000 ? `${rawUser.slice(0, 13_960)}\n\n…（上下文已截断以控制 Token）` : rawUser;
  const title = opts.mode === "qa" && opts.question?.trim()
    ? `${modeMeta.label}：${opts.question.trim().slice(0, 36)}`
    : `${modeMeta.label}：${opts.project.title.slice(0, 40)}`;
  return { title, system, user };
}
