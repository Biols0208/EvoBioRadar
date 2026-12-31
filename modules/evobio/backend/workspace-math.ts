// Pure, zero-DB helpers for EvoBioRadar V9.0 research workspace (projects/grants, materials, notes & Markdown export).
import type {
  ProjectEnrichedMatrixRow,
  ProjectItemRole,
  ProjectMilestoneCategory,
  ProjectMilestoneItem,
  ProjectRadarConfig,
  ProjectReviewCommentItem,
  ProjectReviewStatus,
  ProjectRunbookEntry,
  ProjectRunbookKind,
  ProjectSavedThinkEntry,
  ProjectStageEntry,
  ProjectThinkMode,
  ResearchNoteItem,
  ResearchNoteType,
  ResearchProjectItem,
  ResearchProjectKind,
  ResearchProjectStatus,
  ResearchProjectSummary,
} from "../shared/types.ts";
import { buildBibtexEntry } from "../shared/citation.ts";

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
  { key: "rebuttal", label: "审稿意见回复拟稿", shortDesc: "针对单条审稿意见结合文献起草回复策略", defaultNoteType: "reading", purpose: "project_think_qa" },
  { key: "qa", label: "自由科研追问", shortDesc: "围绕本项目上下文提出任意深度问题", defaultNoteType: "idea", purpose: "project_think_qa" },
];

export function getThinkModesForKind(kind: ResearchProjectKind): typeof PROJECT_THINK_MODES {
  if (kind === "paper") {
    return [
      { key: "critique", label: "Reviewer #2 审稿模拟", shortDesc: "模拟顶刊审稿人挑结论边界、对照缺陷与大修风险", defaultNoteType: "reading", purpose: "project_think_critique" },
      { key: "grant_outline", label: "引言与讨论框架推演", shortDesc: "基于已归入文献组织 Introduction/Discussion 递进逻辑", defaultNoteType: "reading", purpose: "project_think_grant" },
      { key: "methods_plan", label: "方法对照与返修预案", shortDesc: "细化分析流程、补充实验对照与 Response Letter 策略", defaultNoteType: "experiment", purpose: "project_think_methods" },
      { key: "rebuttal", label: "审稿意见回复拟稿", shortDesc: "针对单条审稿意见结合文献起草礼貌且有据的回复", defaultNoteType: "reading", purpose: "project_think_qa" },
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
        case "rebuttal":
          return "请针对【用户具体追问】中的单条审稿意见，严格引用给定文献 [n] 给出：\n1. **审稿人真正关心的核心问题（1–2句）**\n2. **英文礼貌回复草稿（Response）**\n3. **建议补充的对照/分析与正文修改方向（Manuscript Changes）**";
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
      case "rebuttal":
        return "请针对【用户具体追问】中的评审/函评意见，引用给定文献 [n] 输出：\n1. **核心质疑拆解**\n2. **有据可依的回应与论证要点**\n3. **申请书正文建议补充或修改的段落方向**";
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
    ...(opts.mode === "qa" || opts.mode === "rebuttal" ? (opts.question?.trim() ? [`\n【用户具体追问】\n${opts.question.trim()}`] : []) : []),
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
  const title = (opts.mode === "qa" || opts.mode === "rebuttal") && opts.question?.trim()
    ? `${modeMeta.label}：${opts.question.trim().slice(0, 36)}`
    : `${modeMeta.label}：${opts.project.title.slice(0, 40)}`;
  return { title, system, user };
}

// ── V9.32 Workspace Extensions: Milestones, Reviewer Rebuttal, Runbook, Matrix & BibTeX ──

function safeParseJsonArray(raw: unknown): unknown[] {
  let val = raw;
  if (typeof raw === "string") {
    try { val = JSON.parse(raw); } catch { return []; }
  }
  return Array.isArray(val) ? val : [];
}

function safeParseJsonObject(raw: unknown): Record<string, unknown> {
  let val = raw;
  if (typeof raw === "string") {
    try { val = JSON.parse(raw); } catch { return {}; }
  }
  return val && typeof val === "object" && !Array.isArray(val) ? (val as Record<string, unknown>) : {};
}

const MILESTONE_CATEGORIES = new Set<ProjectMilestoneCategory>(["analysis", "experiment", "figure", "writing", "review", "admin"]);

export function normalizeMilestones(raw: unknown): ProjectMilestoneItem[] {
  const out: ProjectMilestoneItem[] = [];
  const seen = new Set<string>();
  for (const item of safeParseJsonArray(raw)) {
    if (!item || typeof item !== "object") continue;
    const o = item as Record<string, unknown>;
    const title = typeof o.title === "string" ? o.title.trim().slice(0, 160) : "";
    if (!title) continue;
    const id = typeof o.id === "string" && o.id.trim() ? o.id.trim().slice(0, 64) : makeWorkspaceSlug("ms", title);
    if (seen.has(id)) continue;
    seen.add(id);
    const cat = typeof o.category === "string" && MILESTONE_CATEGORIES.has(o.category as ProjectMilestoneCategory)
      ? (o.category as ProjectMilestoneCategory)
      : "writing";
    out.push({
      id,
      title,
      done: Boolean(o.done),
      dueDate: typeof o.dueDate === "string" && o.dueDate.trim() ? o.dueDate.trim().slice(0, 32) : null,
      category: cat,
      note: typeof o.note === "string" && o.note.trim() ? o.note.trim().slice(0, 400) : null,
    });
    if (out.length >= 80) break;
  }
  return out;
}

export const MILESTONE_TEMPLATES: Record<"nsfc" | "genome_paper" | "major_revision", { label: string; items: Array<{ title: string; category: ProjectMilestoneCategory }> }> = {
  nsfc: {
    label: "国自然申请检查单",
    items: [
      { title: "凝练核心科学问题与科学假说", category: "writing" },
      { title: "完成立项依据文献梳理与递进式论证", category: "writing" },
      { title: "绘制技术路线图与关键科学假说示意图", category: "figure" },
      { title: "整理前期工作基础与预实验数据图表", category: "analysis" },
      { title: "邀请同行模拟函评并打磨逻辑漏洞", category: "review" },
      { title: "形式审查、经费预算与代表作信息核对", category: "admin" },
    ],
  },
  genome_paper: {
    label: "基因组论文投稿核查单",
    items: [
      { title: "统一全部主图/附图表字号、色盲友好配色与比例尺", category: "figure" },
      { title: "核查统计检验方法、样本量与多重检验校正 (FDR)", category: "analysis" },
      { title: "补齐全部生信软件版本号、数据库版本与关键参数", category: "writing" },
      { title: "确认 NCBI/GSA/Figshare Accession 与代码仓库公开可访问", category: "admin" },
      { title: "核对参考文献正式发表状态（替换已转正预印本）", category: "review" },
      { title: "完成 Cover Letter、Highlights 与目标期刊格式检查", category: "writing" },
    ],
  },
  major_revision: {
    label: "大修返修核查单",
    items: [
      { title: "拆分并编号所有 Reviewer 意见（Major / Minor）", category: "review" },
      { title: "完成必须补充的对照分析或敏感性检验", category: "analysis" },
      { title: "完成补充实验/湿实验验证与结果作图", category: "experiment" },
      { title: "生成 Tracked Changes 修订高亮稿件", category: "writing" },
      { title: "交叉核对 Response Letter 中页码/行号与图表引用", category: "review" },
    ],
  },
};

const REVIEW_STATUSES = new Set<ProjectReviewStatus>(["todo", "analyzing", "revised", "done"]);

export function normalizeReviewItems(raw: unknown): ProjectReviewCommentItem[] {
  const out: ProjectReviewCommentItem[] = [];
  const seen = new Set<string>();
  for (const item of safeParseJsonArray(raw)) {
    if (!item || typeof item !== "object") continue;
    const o = item as Record<string, unknown>;
    const comment = typeof o.comment === "string" ? o.comment.trim().slice(0, 3000) : "";
    if (!comment) continue;
    const id = typeof o.id === "string" && o.id.trim() ? o.id.trim().slice(0, 64) : makeWorkspaceSlug("rev", comment.slice(0, 20));
    if (seen.has(id)) continue;
    seen.add(id);
    const status = typeof o.status === "string" && REVIEW_STATUSES.has(o.status as ProjectReviewStatus)
      ? (o.status as ProjectReviewStatus)
      : "todo";
    const severity = o.severity === "major" || o.severity === "minor" ? o.severity : "general";
    const linkedItemKeys = Array.isArray(o.linkedItemKeys)
      ? [...new Set(o.linkedItemKeys.filter((k): k is string => typeof k === "string" && k.trim().length > 0).map((k) => k.trim()))].slice(0, 20)
      : [];
    out.push({
      id,
      reviewer: typeof o.reviewer === "string" && o.reviewer.trim() ? o.reviewer.trim().slice(0, 60) : "Reviewer #1",
      severity,
      comment,
      status,
      response: typeof o.response === "string" && o.response.trim() ? o.response.trim().slice(0, 4000) : null,
      manuscriptChange: typeof o.manuscriptChange === "string" && o.manuscriptChange.trim() ? o.manuscriptChange.trim().slice(0, 2000) : null,
      linkedItemKeys,
      updatedAt: typeof o.updatedAt === "string" ? o.updatedAt : undefined,
    });
    if (out.length >= 120) break;
  }
  return out;
}

const RUNBOOK_KINDS = new Set<ProjectRunbookKind>(["dataset", "software"]);

export function normalizeRunbookEntries(raw: unknown): ProjectRunbookEntry[] {
  const out: ProjectRunbookEntry[] = [];
  const seen = new Set<string>();
  for (const item of safeParseJsonArray(raw)) {
    if (!item || typeof item !== "object") continue;
    const o = item as Record<string, unknown>;
    const name = typeof o.name === "string" ? o.name.trim().slice(0, 140) : "";
    if (!name) continue;
    const id = typeof o.id === "string" && o.id.trim() ? o.id.trim().slice(0, 64) : makeWorkspaceSlug("rb", name);
    if (seen.has(id)) continue;
    seen.add(id);
    const kind = typeof o.kind === "string" && RUNBOOK_KINDS.has(o.kind as ProjectRunbookKind)
      ? (o.kind as ProjectRunbookKind)
      : "software";
    out.push({
      id,
      kind,
      name,
      versionOrAccession: typeof o.versionOrAccession === "string" && o.versionOrAccession.trim() ? o.versionOrAccession.trim().slice(0, 120) : null,
      speciesOrStep: typeof o.speciesOrStep === "string" && o.speciesOrStep.trim() ? o.speciesOrStep.trim().slice(0, 140) : null,
      paramsOrMetrics: typeof o.paramsOrMetrics === "string" && o.paramsOrMetrics.trim() ? o.paramsOrMetrics.trim().slice(0, 1200) : null,
      url: typeof o.url === "string" && o.url.trim() ? o.url.trim().slice(0, 500) : null,
      note: typeof o.note === "string" && o.note.trim() ? o.note.trim().slice(0, 400) : null,
    });
    if (out.length >= 80) break;
  }
  return out;
}

const THINK_MODES_SET = new Set<ProjectThinkMode>(["critique", "grant_outline", "methods_plan", "qa", "rebuttal"]);

export function normalizeRadarConfig(raw: unknown): ProjectRadarConfig {
  const o = safeParseJsonObject(raw);
  const strList = (v: unknown, max: number) =>
    Array.isArray(v)
      ? [...new Set(v.filter((x): x is string => typeof x === "string").map((x) => x.trim().slice(0, 64)).filter(Boolean))].slice(0, max)
      : [];
  const thinkHistory: ProjectSavedThinkEntry[] = [];
  if (Array.isArray(o.thinkHistory)) {
    for (const h of o.thinkHistory) {
      if (!h || typeof h !== "object") continue;
      const ho = h as Record<string, unknown>;
      const md = typeof ho.markdown === "string" ? ho.markdown.trim() : "";
      if (!md) continue;
      const mode = typeof ho.mode === "string" && THINK_MODES_SET.has(ho.mode as ProjectThinkMode)
        ? (ho.mode as ProjectThinkMode)
        : "critique";
      thinkHistory.push({
        at: typeof ho.at === "string" ? ho.at : new Date().toISOString(),
        mode,
        title: typeof ho.title === "string" ? ho.title.slice(0, 160) : "深度推演记录",
        modelUsed: typeof ho.modelUsed === "string" ? ho.modelUsed.slice(0, 80) : "llm",
        markdown: md.slice(0, 12_000),
        tokensIn: Number.isFinite(Number(ho.tokensIn)) ? Number(ho.tokensIn) : 0,
        tokensOut: Number.isFinite(Number(ho.tokensOut)) ? Number(ho.tokensOut) : 0,
      });
      if (thinkHistory.length >= 8) break;
    }
  }
  return {
    keywords: strList(o.keywords, 16),
    taxa: strList(o.taxa, 10),
    linkedTrendSlugs: strList(o.linkedTrendSlugs, 8),
    linkedLabSlugs: strList(o.linkedLabSlugs, 12),
    thinkHistory,
  };
}

const RADAR_STOPWORDS = new Set([
  "the", "and", "for", "with", "from", "that", "this", "into", "over", "under", "using", "based", "via",
  "study", "studies", "analysis", "analyses", "paper", "project", "grant", "draft", "version", "new",
  "novel", "high", "low", "data", "dataset", "genome", "genomes", "genomic", "gene", "genes", "evolution",
  "evolutionary", "species", "biology", "research", "approach", "method", "methods", "model", "models",
  "thesis", "nsfc", "outline", "major", "minor", "revision", "review",
  "研究", "分析", "基于", "论文", "稿件", "项目", "基金", "申报", "在研", "国自然", "机制", "进化", "演化", "基因组", "版本",
]);

/** Extract up to 12 high-signal keywords for live project radar matching (user keywords first). */
export function extractProjectRadarTokens(
  project: Pick<ResearchProjectSummary, "title" | "scientificGoal" | "hypothesis" | "keyMethods" | "radarConfig">,
  items: readonly Pick<ResearchProjectItem, "title">[] = [],
): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const addToken = (raw: string) => {
    const clean = raw.trim().replace(/^#+/, "");
    const key = clean.toLowerCase();
    if (!clean || clean.length < 2 || seen.has(key) || RADAR_STOPWORDS.has(key)) return;
    if (/^[a-z0-9-]+$/i.test(clean) && clean.length < 3) return;
    seen.add(key);
    out.push(clean);
  };

  for (const kw of project.radarConfig?.keywords ?? []) addToken(kw);
  for (const tx of project.radarConfig?.taxa ?? []) addToken(tx);

  const sources = [
    project.title,
    project.scientificGoal ?? "",
    project.hypothesis ?? "",
    project.keyMethods ?? "",
    ...items.slice(0, 6).map((i) => i.title),
  ].join(" ");

  // Extract meaningful ASCII terms (including hyphenated terms like sex-determining, cis-regulatory)
  const asciiMatches = sources.match(/[A-Za-z][A-Za-z0-9-]{2,28}/g) ?? [];
  const asciiFreq = new Map<string, number>();
  for (const m of asciiMatches) {
    const low = m.toLowerCase();
    if (RADAR_STOPWORDS.has(low) || seen.has(low)) continue;
    asciiFreq.set(m, (asciiFreq.get(m) ?? 0) + 1);
  }
  const topAscii = [...asciiFreq.entries()]
    .sort((a, b) => b[1] - a[1] || b[0].length - a[0].length)
    .map(([k]) => k);
  for (const t of topAscii) {
    if (out.length >= 12) break;
    addToken(t);
  }

  // Extract 2-5 char Chinese domain phrases from title/goal when slots remain
  const cjkPhrases = [
    "全基因组复制", "重二倍化", "性染色体", "性别决定", "性别系统", "性逆转", "转座元件", "转座子",
    "顺式调控", "增强子", "单细胞", "泛基因组", "端粒到端粒", "驯化", "适应性渐渗", "超级基因",
    "染色体倒位", "系统发育", "宏演化", "比较转录组", "三维基因组", "空间转录组", "鲑科", "虹鳟", "硬骨鱼",
  ];
  for (const cp of cjkPhrases) {
    if (out.length >= 12) break;
    if (sources.includes(cp)) addToken(cp);
  }
  return out.slice(0, 12);
}

/** Auto-split raw pasted English/Chinese reviewer letters into structured point-by-point items. */
export function splitRawReviewerComments(rawText: string): ProjectReviewCommentItem[] {
  const text = rawText.replace(/\r\n/g, "\n").trim();
  if (!text) return [];
  const lines = text.split("\n");
  const reviewerHeaderRe = /^(?:#+\s*)?(?:\*\*)?(Reviewer\s*#?\s*\d+|Referee\s*#?\s*\d+|审稿人\s*[#一二三四五1-5]|评审专家\s*[#一二三四五1-5]|专家\s*[一二三四五1-5]|函评专家\s*[一二三四五1-5])(?:\*\*)?[:：.\s-]*$/i;
  const severityHeaderRe = /^(?:#+\s*)?(?:\*\*)?(Major\s+(?:Comments|Concerns|Points|Issues)|Minor\s+(?:Comments|Concerns|Points|Issues)|General\s+Comments|主要意见|次要意见|总体评价)(?:\*\*)?[:：.\s]*$/i;
  const itemStartRe = /^(?:Comment\s*#?\s*\d+[.:：)\s]|Major\s*\d+[.:：)\s]|Minor\s*\d+[.:：)\s]|Q\d+[.:：)\s]|\d+[.、)）]\s+|（\d+）|\(\d+\)\s*)/i;

  let currentReviewer = "Reviewer #1";
  let currentSeverity: "major" | "minor" | "general" = "general";
  let buffer: string[] = [];
  const out: ProjectReviewCommentItem[] = [];

  const flush = () => {
    const body = buffer.join("\n").trim();
    buffer = [];
    if (!body || body.length < 4) return;
    out.push({
      id: `rev-${Date.now().toString(36)}-${out.length + 1}`,
      reviewer: currentReviewer,
      severity: currentSeverity,
      comment: body.slice(0, 3000),
      status: "todo",
      response: null,
      manuscriptChange: null,
      linkedItemKeys: [],
      updatedAt: new Date().toISOString(),
    });
  };

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) {
      if (buffer.length > 0) buffer.push("");
      continue;
    }
    const revMatch = reviewerHeaderRe.exec(line);
    if (revMatch) {
      flush();
      currentReviewer = revMatch[1]!.replace(/\s+/g, " ").trim();
      currentSeverity = "general";
      continue;
    }
    const sevMatch = severityHeaderRe.exec(line);
    if (sevMatch) {
      flush();
      const s = sevMatch[1]!.toLowerCase();
      currentSeverity = /major|主要/.test(s) ? "major" : /minor|次要/.test(s) ? "minor" : "general";
      continue;
    }
    if (itemStartRe.test(line)) {
      flush();
      const cleaned = line.replace(itemStartRe, "").trim();
      buffer.push(cleaned || line);
      continue;
    }
    buffer.push(line);
  }
  flush();

  if (out.length === 0 && text.length >= 4) {
    return [{
      id: `rev-${Date.now().toString(36)}-1`,
      reviewer: "Reviewer #1",
      severity: "general",
      comment: text.slice(0, 3000),
      status: "todo",
      response: null,
      manuscriptChange: null,
      linkedItemKeys: [],
      updatedAt: new Date().toISOString(),
    }];
  }
  return out;
}

export function buildReviewerResponseMarkdown(
  project: Pick<ResearchProjectSummary, "title" | "targetVenue" | "currentVersion">,
  reviewItems: readonly ProjectReviewCommentItem[],
  projectItems: readonly Pick<ResearchProjectItem, "itemKey" | "title" | "url">[] = [],
): string {
  const itemByKey = new Map(projectItems.map((it) => [it.itemKey, it]));
  const grouped = new Map<string, ProjectReviewCommentItem[]>();
  for (const r of reviewItems) {
    const list = grouped.get(r.reviewer) ?? [];
    list.push(r);
    grouped.set(r.reviewer, list);
  }

  const lines: string[] = [
    `# Point-by-Point Response to Reviewers`,
    "",
    `- **Manuscript / Project**: ${project.title}`,
    ...(project.targetVenue ? [`- **Journal / Agency**: ${project.targetVenue}`] : []),
    ...(project.currentVersion ? [`- **Version**: ${project.currentVersion}`] : []),
    `- **Date**: ${new Date().toISOString().slice(0, 10)}`,
    "",
    "We sincerely thank the editor and reviewers for their constructive comments. Below is our point-by-point response.",
    "",
  ];

  for (const [reviewer, list] of grouped.entries()) {
    lines.push(`## ${reviewer}`, "");
    list.forEach((it, idx) => {
      const sevLabel = it.severity === "major" ? " [Major]" : it.severity === "minor" ? " [Minor]" : "";
      lines.push(`### Comment ${idx + 1}${sevLabel}`, "");
      lines.push(`> *${it.comment.replace(/\n+/g, "\n> ")}*`, "");
      lines.push(`**Response:** ${it.response?.trim() || "(To be completed)"}`, "");
      if (it.manuscriptChange?.trim()) {
        lines.push(`**Changes in manuscript:** ${it.manuscriptChange.trim()}`, "");
      }
      if (it.linkedItemKeys && it.linkedItemKeys.length > 0) {
        const refs = it.linkedItemKeys
          .map((k) => itemByKey.get(k))
          .filter((x): x is Pick<ResearchProjectItem, "itemKey" | "title" | "url"> => Boolean(x))
          .map((x) => (x.url ? `[${x.title}](${x.url})` : x.title));
        if (refs.length > 0) lines.push(`**Supporting references:** ${refs.join("; ")}`, "");
      }
    });
  }
  return lines.join("\n");
}

function escapeMdCell(raw: string | null | undefined): string {
  return (raw ?? "—").replace(/[\r\n]+/g, " ").replace(/\|/g, "\\|").trim() || "—";
}

function escapeCsvCell(raw: string | null | undefined): string {
  const s = (raw ?? "").replace(/\r?\n/g, " ").trim();
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function buildLiteratureMatrixMarkdown(projectTitle: string, rows: readonly ProjectEnrichedMatrixRow[]): string {
  const lines = [
    `# ${projectTitle} — 文献证据横向对比矩阵`,
    "",
    "| 角色 | 文献 (期刊/年份) | 核心方法/研究设计 | 主要发现 | 局限与证据边界 | 对本课题的用处 |",
    "| :--- | :--- | :--- | :--- | :--- | :--- |",
  ];
  for (const r of rows) {
    const roleLabel = PROJECT_ROLE_META[r.role]?.label ?? r.role;
    const meta = [r.journal || r.sourceName, r.year, r.doi ? `DOI:${r.doi}` : ""].filter(Boolean).join(" · ");
    const titleCell = `${r.title}${meta ? ` (${meta})` : ""}`;
    const lim = [r.limitations, r.evidenceBoundary].filter(Boolean).join(" / ");
    lines.push(
      `| ${escapeMdCell(roleLabel)} | ${escapeMdCell(titleCell)} | ${escapeMdCell(r.studyDesign)} | ${escapeMdCell(r.coreFindings || r.summary)} | ${escapeMdCell(lim)} | ${escapeMdCell(r.takeaway)} |`,
    );
  }
  return lines.join("\n") + "\n";
}

export function buildLiteratureMatrixCsv(rows: readonly ProjectEnrichedMatrixRow[]): string {
  const header = ["角色", "标题", "原始标题", "作者", "期刊/来源", "年份", "DOI", "预印本状态", "研究设计/方法", "主要发现", "局限与证据边界", "对本课题的用处"];
  const lines = [header.map(escapeCsvCell).join(",")];
  for (const r of rows) {
    lines.push([
      PROJECT_ROLE_META[r.role]?.label ?? r.role,
      r.title,
      r.originalTitle ?? "",
      r.author ?? "",
      r.journal ?? r.sourceName ?? "",
      r.year ?? "",
      r.doi ?? "",
      r.versionStatus ?? (r.isPreprint ? "preprint_only" : ""),
      r.studyDesign ?? "",
      r.coreFindings ?? r.summary ?? "",
      [r.limitations, r.evidenceBoundary].filter(Boolean).join(" / "),
      r.takeaway ?? "",
    ].map(escapeCsvCell).join(","));
  }
  return `\uFEFF${lines.join("\n")}\n`;
}

/** Build a deduplicated .bib bundle reusing shared buildBibtexEntry(). */
export function buildProjectBibtexBundle(rows: readonly ProjectEnrichedMatrixRow[]): { bibtex: string; count: number } {
  const usedKeys = new Set<string>();
  const entries: string[] = [];
  for (const r of rows) {
    const raw = buildBibtexEntry({
      id: r.itemKey,
      title: r.title,
      originalTitle: r.originalTitle,
      sourceName: r.sourceName ?? undefined,
      journal: r.journal,
      author: r.author,
      publishedAt: r.year ? `${r.year}-01-01` : undefined,
      url: r.url,
      doi: r.publishedDoi || r.doi,
      isPreprint: r.versionStatus === "preprint_and_published" ? false : r.isPreprint,
      versionStatus: r.versionStatus,
      note: r.takeaway,
    });
    const keyMatch = /^(@\w+\{)([^,]+),/.exec(raw);
    if (!keyMatch) {
      entries.push(raw);
      continue;
    }
    const baseKey = keyMatch[2]!;
    let finalKey = baseKey;
    let suffix = 0;
    while (usedKeys.has(finalKey)) {
      suffix++;
      finalKey = `${baseKey}${String.fromCharCode(96 + ((suffix - 1) % 26) + 1)}${suffix > 26 ? suffix : ""}`;
    }
    usedKeys.add(finalKey);
    entries.push(raw.replace(keyMatch[0], `${keyMatch[1]}${finalKey},`));
  }
  return { bibtex: `${entries.join("\n\n")}\n`, count: entries.length };
}

/** Generate bilingual (English SCI-ready + Chinese NSFC/thesis-ready) Methods & Data Availability drafts. */
export function buildMethodsAndDataDraft(
  project: Pick<ResearchProjectSummary, "title">,
  entries: readonly ProjectRunbookEntry[],
): { english: string; chinese: string } {
  const software = entries.filter((e) => e.kind === "software");
  const datasets = entries.filter((e) => e.kind === "dataset");

  const swEn = software.length > 0
    ? software.map((s) => {
        const ver = s.versionOrAccession ? ` v${s.versionOrAccession.replace(/^v/i, "")}` : "";
        const step = s.speciesOrStep ? ` for ${s.speciesOrStep}` : "";
        const params = s.paramsOrMetrics ? ` (parameters: \`${s.paramsOrMetrics}\`)` : "";
        return `${s.name}${ver}${step}${params}`;
      }).join("; ")
    : "[No software recorded yet]";
  const dsEn = datasets.length > 0
    ? datasets.map((d) => {
        const acc = d.versionOrAccession ? ` (${d.versionOrAccession})` : "";
        const sp = d.speciesOrStep ? ` [${d.speciesOrStep}]` : "";
        const qc = d.paramsOrMetrics ? `, QC: ${d.paramsOrMetrics}` : "";
        return `${d.name}${acc}${sp}${qc}`;
      }).join("; ")
    : "[No dataset accessions recorded yet]";

  const english = [
    `### Materials & Methods — Software & Parameters (${project.title})`,
    "",
    `All bioinformatic analyses were performed using the following software versions and key parameters: ${swEn}.`,
    "",
    "### Data and Code Availability",
    "",
    `The sequencing datasets and genome assemblies generated or analyzed during this study are deposited/indexed under the following accessions: ${dsEn}. Custom scripts and exact command parameters will be made available upon publication.`,
  ].join("\n");

  const swZh = software.length > 0
    ? software.map((s) => {
        const ver = s.versionOrAccession ? `（版本 ${s.versionOrAccession}）` : "";
        const step = s.speciesOrStep ? `，用于${s.speciesOrStep}` : "";
        const params = s.paramsOrMetrics ? `，关键参数：\`${s.paramsOrMetrics}\`` : "";
        return `${s.name}${ver}${step}${params}`;
      }).join("；")
    : "【尚未录入软件记录】";
  const dsZh = datasets.length > 0
    ? datasets.map((d) => {
        const acc = d.versionOrAccession ? `（编号：${d.versionOrAccession}）` : "";
        const sp = d.speciesOrStep ? `，物种/类型：${d.speciesOrStep}` : "";
        const qc = d.paramsOrMetrics ? `，质控指标：${d.paramsOrMetrics}` : "";
        return `${d.name}${acc}${sp}${qc}`;
      }).join("；")
    : "【尚未录入数据编号记录】";

  const chinese = [
    `### 材料与方法 — 核心软件与参数（${project.title}）`,
    "",
    `本研究所用主要生物信息学分析工具及版本参数如下：${swZh}。`,
    "",
    "### 数据与代码可用性声明",
    "",
    `本研究涉及的测序数据与参考基因组编号汇总如下：${dsZh}。相关分析脚本及完整运行参数将于论文发表时同步公开。`,
  ].join("\n");

  return { english, chinese };
}
