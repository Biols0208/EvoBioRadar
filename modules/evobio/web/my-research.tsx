// EvoBioRadar V9.22 「我的研究工作台」:
// Tab 1: Two-column Project & Grant Workbench (readiness bar, deadline countdown, multi-source import,
//        inline takeaway editing, inline project notes, and isolated DeepSeek Think deep reasoning panel)
// Tab 2: Upgraded Reading Notes & Ideas Hub (inline editing, Markdown+LaTeX preview, export .md, synced annotations)
// Tab 3: Smart Recommendations (2-column cards, quick feedback triage, bookmarking, and QuickPeekDrawer)
import { useEffect, useMemo, useState } from "react";
import { useLoaderData } from "react-router";
import type { FeedItemSummary } from "@aihot/contracts/site";
import { apiGet, clientReusePage } from "@aihot/web/lib/api.server";
import { invalidatePageReuse, pageReuse } from "@aihot/web/lib/page-reuse";
import { Link } from "@aihot/web/lib/link";
import { L } from "@aihot/web/lib/i18n";
import { tryCopyText } from "@aihot/web/lib/clipboard";
import { markRead, toggleStar, useStarred } from "@aihot/web/lib/local-state";
import { patchCachedFeedbackLabel, patchCachedFeedbackNote } from "@aihot/web/lib/scholarly-badges";
import { IconBookmark } from "@aihot/web/components/icons";
import { PhoneBar } from "@aihot/web/components/shell/PhoneBar";
import { QuickPeekDrawer } from "@aihot/web/features/feed/QuickPeekDrawer";
import { ArchiveActionButton } from "@aihot/web/components/ui/ArchiveActionButton";
import {
  invalidateProjectChoicesCache,
  ProjectAttachButton,
} from "@aihot/web/components/ui/ProjectAttachButton";
import { QuickNotePopover } from "@aihot/web/components/ui/QuickNotePopover";
import type { Screen } from "@aihot/web/components/shell/screens";
import { downloadTextFile, readJsonSafe, resolveEvobioDemandResponse, ssrCookieHeaders } from "./client-utils";
import { WriteProtectUnlockBanner } from "./WriteProtectUnlockBanner";
import type {
  ClipItem,
  ClipsListResponse,
  CrossSpeciesOpportunity,
  FeedbackLabel,
  HotNewsEntry,
  HotNewsResponse,
  MyResearchItem,
  MyResearchResponse,
  ProjectItemRole,
  ProjectThinkMode,
  ProjectThinkResponse,
  RelevanceStrategy,
  ResearchNoteItem,
  ResearchNoteType,
  ResearchProjectKind,
  ResearchProjectStatus,
  ResearchProjectSummary,
  WorkspaceOverviewResponse,
  WorkspaceThinkStatusResponse,
} from "../shared/types";
import {
  computeProjectReadiness,
  getPipelineForKind,
  getRoleMetaForKind,
  getThinkModesForKind,
  isPaperProjectKind,
  NOTE_TYPE_META,
  PROJECT_KIND_META,
  PROJECT_ROLE_ORDER,
  PROJECT_STATUS_META,
} from "../shared/workspace-math";
import { MarkdownPreview } from "./MarkdownPreview";
import { UrlPaginationBar } from "./PaginationBar";
import { ProjectLiveRadarPanel } from "./workspace/ProjectLiveRadarPanel";
import { ProjectMatrixAndBibPanel } from "./workspace/ProjectMatrixAndBibPanel";
import { ProjectMilestonesPanel } from "./workspace/ProjectMilestonesPanel";
import { ReviewerResponsePanel } from "./workspace/ReviewerResponsePanel";
import { MethodsDataLedgerPanel } from "./workspace/MethodsDataLedgerPanel";

export const handle: Screen = { tab: "me", name: L("我的研究", "My Research") };
export function headers() {
  return { "Cache-Control": "private, no-store" };
}

const EMPTY_WORKSPACE: WorkspaceOverviewResponse = {
  projects: [],
  items: [],
  notes: [],
  syncedAnnotations: [],
  diskBackupPath: ".data/workspace/evobio-workspace.json",
};

const DEFAULT_THINK_STATUS: WorkspaceThinkStatusResponse = {
  enabled: false,
  configuredModel: "default",
  actualModelName: "",
  isThinkMode: false,
  envVar: "RESEARCH_THINK_MODEL",
  presets: ["deepseek-flash-think", "deepseek-reasoner", "deepseek-chat-think"],
};

const STRATEGY_META: Record<RelevanceStrategy, { label: string; badge: string }> = {
  focus: { label: "重点推荐", badge: "bg-accent/15 text-accent" },
  method: { label: "方法必读", badge: "bg-surface text-ink border border-line-strong" },
  cross_disciplinary: { label: "跨界启发", badge: "bg-amber-500/15 text-amber-600 dark:text-amber-400" },
  frontier: { label: "前沿必读", badge: "bg-blue-500/15 text-blue-600 dark:text-blue-400" },
  data_resource: { label: "数据资源", badge: "bg-emerald-500/15 text-emerald-600 dark:text-emerald-400" },
  general: { label: "一般相关", badge: "bg-bg-sunk text-ink-3" },
};

const FEEDBACK_BADGE: Record<string, { label: string; cls: string }> = {
  must_read: { label: "已标：必读", cls: "bg-rose-500/15 text-rose-700 dark:text-rose-300" },
  useful: { label: "已标：有用", cls: "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300" },
  neutral: { label: "已标：一般", cls: "bg-blue-500/15 text-blue-700 dark:text-blue-300" },
  noise: { label: "已标：噪声", cls: "bg-slate-500/20 text-slate-700 dark:text-slate-300" },
};

const QUICK_FB_OPTIONS: Array<{ key: FeedbackLabel; label: string; activeCls: string }> = [
  { key: "must_read", label: "必读", activeCls: "bg-rose-500/20 font-medium text-rose-700 dark:text-rose-300" },
  { key: "useful", label: "有用", activeCls: "bg-emerald-500/20 font-medium text-emerald-700 dark:text-emerald-300" },
  { key: "neutral", label: "一般", activeCls: "bg-blue-500/20 font-medium text-blue-700 dark:text-blue-300" },
  { key: "noise", label: "噪声", activeCls: "bg-slate-500/25 font-medium text-slate-700 dark:text-slate-300" },
];

const STRATEGY_TABS: Array<{ key: RelevanceStrategy | "all"; label: string }> = [
  { key: "all", label: "全部推荐" },
  { key: "focus", label: "重点推荐" },
  { key: "method", label: "方法必读" },
  { key: "cross_disciplinary", label: "跨界启发" },
  { key: "frontier", label: "前沿必读" },
  { key: "data_resource", label: "数据资源" },
];

const RECOMMEND_PAGE_SIZE = 30;

export const { clientLoader, shouldRevalidate } = pageReuse<typeof loader>();

function downloadTextMarkdown(title: string, body: string) {
  const safe = title.replace(/[^\w\u4e00-\u9fff-]+/g, "_").slice(0, 48) || "research-note";
  downloadTextFile(`${safe}.md`, body);
}

function toFeedItemSummary(it: MyResearchItem): FeedItemSummary {
  const pub = it.publishedAt ?? new Date().toISOString();
  return {
    id: it.articleId,
    title: it.title,
    summary: it.summary,
    reason: it.connectionNote ?? it.crossDomainBridge,
    source: { name: it.journal ?? it.sourceName },
    publishedAt: it.publishedAt,
    timelineAt: pub,
    category: (it.category as FeedItemSummary["category"]) ?? null,
    tags: it.tags ?? [],
    score: it.scientificScore,
    selected: it.strategy === "focus" || it.strategy === "frontier",
    channel: "news",
    x: null,
  };
}

export async function loader({ request }: { request: Request }) {
  const url = new URL(request.url);
  const strategy = url.searchParams.get("strategy") || "all";
  const page = Math.max(1, Number(url.searchParams.get("page") || "1") || 1);
  const offset = (page - 1) * RECOMMEND_PAGE_SIZE;
  const rawTab = url.searchParams.get("tab");
  const initialProjectId = url.searchParams.get("project")?.trim() || null;

  const cookieHeaders = ssrCookieHeaders(request);
  const [data, crossRes, workspace, thinkStatus] = await Promise.all([
    apiGet<MyResearchResponse>(`/api/site/evobio/my-research?strategy=${encodeURIComponent(strategy)}&limit=${RECOMMEND_PAGE_SIZE}&offset=${offset}`, {
      signal: request.signal,
    }),
    apiGet<{ items: CrossSpeciesOpportunity[] }>("/api/site/evobio/cross-links?limit=6", { signal: request.signal }).catch(() => ({ items: [] as CrossSpeciesOpportunity[] })),
    apiGet<WorkspaceOverviewResponse>("/api/site/evobio/workspace", { signal: request.signal, headers: cookieHeaders }).catch(() => EMPTY_WORKSPACE),
    apiGet<WorkspaceThinkStatusResponse>("/api/site/evobio/workspace/think/status", { signal: request.signal, headers: cookieHeaders }).catch(() => DEFAULT_THINK_STATUS),
  ]);

  const requestedProj = initialProjectId
    ? workspace.projects.find((p) => p.id === initialProjectId) ?? null
    : null;
  const initialTab: "papers" | "grants" | "notes" | "recommend" =
    rawTab === "notes" || rawTab === "recommend" || rawTab === "papers" || rawTab === "grants"
      ? rawTab
      : rawTab === "projects"
        ? "grants"
        : requestedProj
          ? (isPaperProjectKind(requestedProj.kind) ? "papers" : "grants")
          : url.searchParams.has("strategy")
            ? "recommend"
            : "papers";

  return clientReusePage(30, { ...data, crossLinks: crossRes.items ?? [], workspace, thinkStatus, initialTab, initialProjectId, page });
}

export function meta() {
  return [{ title: "我的研究工作台 · EvoBioRadar" }];
}

export default function MyResearchPage() {
  const data = useLoaderData<typeof loader>();
  const starred = useStarred();
  const starredIds = useMemo(() => new Set(starred.map((s) => s.id)), [starred]);
  const [tab, setTab] = useState<"papers" | "grants" | "notes" | "recommend">(data.initialTab);
  const [ws, setWs] = useState<WorkspaceOverviewResponse>(data.workspace);
  const [activeProjId, setActiveProjId] = useState<string | null>(() => {
    if (data.initialProjectId && data.workspace.projects.some((p) => p.id === data.initialProjectId)) {
      return data.initialProjectId;
    }
    const initial = data.initialTab === "papers"
      ? data.workspace.projects.find((p) => isPaperProjectKind(p.kind))
      : data.initialTab === "grants"
        ? data.workspace.projects.find((p) => !isPaperProjectKind(p.kind))
        : data.workspace.projects[0];
    return initial?.id ?? data.workspace.projects[0]?.id ?? null;
  });
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [mobileListOpen, setMobileListOpen] = useState(false);

  // Create project form
  const [showNewProj, setShowNewProj] = useState(false);
  const [pTitle, setPTitle] = useState("");
  const [pKind, setPKind] = useState<ResearchProjectKind>("paper");
  const [pStatus, setPStatus] = useState<ResearchProjectStatus>("outlining");
  const [pVenue, setPVenue] = useState("");
  const [pVersion, setPVersion] = useState("");
  const [pDeadline, setPDeadline] = useState("");
  const [pGoal, setPGoal] = useState("");
  const [pHypothesis, setPHypothesis] = useState("");
  const [pMethods, setPMethods] = useState("");
  const [pNotes, setPNotes] = useState("");

  // Edit active project metadata
  const [editingProj, setEditingProj] = useState(false);
  const [epGoal, setEpGoal] = useState("");
  const [epHyp, setEpHyp] = useState("");
  const [epMeth, setEpMeth] = useState("");
  const [epNotes, setEpNotes] = useState("");
  const [epDeadline, setEpDeadline] = useState("");
  const [epVenue, setEpVenue] = useState("");
  const [epVersion, setEpVersion] = useState("");
  const [epStatus, setEpStatus] = useState<ResearchProjectStatus>("active");

  // Stage / review / version log form
  const [showStageLogForm, setShowStageLogForm] = useState(false);
  const [logStage, setLogStage] = useState<ResearchProjectStatus>("drafting");
  const [logVersion, setLogVersion] = useState("");
  const [logVenue, setLogVenue] = useState("");
  const [logNote, setLogNote] = useState("");

  // Multi-source material picker (收藏夹 / 剪藏 / 热点)
  const [showImportPicker, setShowImportPicker] = useState(false);
  const [importTab, setImportTab] = useState<"starred" | "clips" | "hot">("starred");
  const [importRole, setImportRole] = useState<ProjectItemRole>("evidence");
  const [pickerClips, setPickerClips] = useState<ClipItem[]>([]);
  const [pickerClipsLoaded, setPickerClipsLoaded] = useState(false);
  const [pickerHot, setPickerHot] = useState<HotNewsEntry[]>([]);
  const [pickerHotLoaded, setPickerHotLoaded] = useState(false);

  // Inline takeaway editor for attached project items
  const [editingTakeawayId, setEditingTakeawayId] = useState<string | null>(null);
  const [takeawayDraft, setTakeawayDraft] = useState("");

  // Inline new note inside active project
  const [showInlineNote, setShowInlineNote] = useState(false);
  const [inType, setInType] = useState<ResearchNoteType>("idea");
  const [inTitle, setInTitle] = useState("");
  const [inContent, setInContent] = useState("");
  const [inTags, setInTags] = useState("");

  // DeepSeek Think deep reasoning workbench (manual trigger only, 0 background tokens)
  const [projSubTab, setProjSubTab] = useState<"overview" | "materials" | "milestones" | "review" | "runbook" | "think">("overview");
  const [thinkMode, setThinkMode] = useState<ProjectThinkMode>("critique");
  const [thinkQuestion, setThinkQuestion] = useState("");
  const [thinkBusy, setThinkBusy] = useState(false);
  const [thinkResult, setThinkResult] = useState<ProjectThinkResponse | null>(null);
  const [thinkError, setThinkError] = useState<string | null>(null);

  // Standalone notes (Tab 2) + shared inline note editor (Tab 1 & Tab 2)
  const [nType, setNType] = useState<ResearchNoteType>("idea");
  const [nProjectId, setNProjectId] = useState<string>("");
  const [nTitle, setNTitle] = useState("");
  const [nContent, setNContent] = useState("");
  const [nTags, setNTags] = useState("");
  const [noteFilterType, setNoteFilterType] = useState<"all" | ResearchNoteType>("all");
  const [noteFilterProj, setNoteFilterProj] = useState<string>("all");
  const [noteSearch, setNoteSearch] = useState("");
  const [annSourceFilter, setAnnSourceFilter] = useState<"all" | "bookmark" | "feedback" | "hot" | "clip">("all");
  const [promoteTargetProj, setPromoteTargetProj] = useState<string>("");
  const [editingNoteId, setEditingNoteId] = useState<string | null>(null);
  const [editNoteType, setEditNoteType] = useState<ResearchNoteType>("idea");
  const [editNoteProj, setEditNoteProj] = useState<string>("");
  const [editNoteTitle, setEditNoteTitle] = useState("");
  const [editNoteContent, setEditNoteContent] = useState("");
  const [editNoteTags, setEditNoteTags] = useState("");

  // Tab 3 recommendations local state + QuickPeekDrawer
  const [recItems, setRecItems] = useState<MyResearchItem[]>(data.items);
  const [previewIdx, setPreviewIdx] = useState<number | null>(null);

  useEffect(() => {
    setRecItems(data.items);
    setPreviewIdx(null);
  }, [data.items]);

  const totalRecommend = data.counts.focus + data.counts.method + data.counts.cross_disciplinary + data.counts.frontier + data.counts.data_resource;
  const thinkStatus = data.thinkStatus ?? DEFAULT_THINK_STATUS;

  useEffect(() => {
    if (!data.initialProjectId) return;
    const target = ws.projects.find((p) => p.id === data.initialProjectId);
    if (!target) return;
    setTab(isPaperProjectKind(target.kind) ? "papers" : "grants");
    setActiveProjId(target.id);
  }, [data.initialProjectId, ws.projects]);

  const reloadWorkspace = async (selectId?: string | null) => {
    invalidatePageReuse(["/my-research", "/"]);
    if (typeof window !== "undefined") {
      window.dispatchEvent(new CustomEvent("evobio:calendar-changed"));
    }
    const res = await fetch("/api/site/evobio/workspace", { headers: { Accept: "application/json" } });
    if (!res.ok) return;
    const json = (await res.json()) as WorkspaceOverviewResponse;
    setWs(json);
    invalidateProjectChoicesCache();
    if (selectId !== undefined) setActiveProjId(selectId);
    else if (!activeProjId && json.projects[0]) setActiveProjId(json.projects[0].id);
  };

  const paperProjects = useMemo(
    () => ws.projects.filter((p) => isPaperProjectKind(p.kind)),
    [ws.projects],
  );
  const grantProjects = useMemo(
    () => ws.projects.filter((p) => !isPaperProjectKind(p.kind)),
    [ws.projects],
  );
  const displayedProjects = tab === "papers" ? paperProjects : grantProjects;

  const activeProject = useMemo(
    () => displayedProjects.find((p) => p.id === activeProjId) ?? displayedProjects[0] ?? null,
    [displayedProjects, activeProjId],
  );
  const activeIsPaper = activeProject ? isPaperProjectKind(activeProject.kind) : tab === "papers";
  const activePipeline = activeProject ? getPipelineForKind(activeProject.kind) : getPipelineForKind(tab === "papers" ? "paper" : "grant");
  const activeRoleMeta = getRoleMetaForKind(activeProject?.kind ?? (tab === "papers" ? "paper" : "grant"));
  const activeThinkModes = getThinkModesForKind(activeProject?.kind ?? (tab === "papers" ? "paper" : "grant"));
  const activeItems = useMemo(
    () => (activeProject ? ws.items.filter((i) => i.projectId === activeProject.id) : []),
    [ws.items, activeProject],
  );
  const activeNotes = useMemo(
    () => (activeProject ? ws.notes.filter((n) => n.projectId === activeProject.id) : []),
    [ws.notes, activeProject],
  );
  const activeReadiness = useMemo(
    () => (activeProject ? computeProjectReadiness(activeProject, activeItems, activeNotes) : null),
    [activeProject, activeItems, activeNotes],
  );

  // Lazy-load clips / hot items when user switches the multi-source picker tab
  useEffect(() => {
    if (!showImportPicker) return;
    if (importTab === "clips" && !pickerClipsLoaded) {
      void fetch("/api/site/evobio/clips?limit=30&offset=0", { headers: { Accept: "application/json" } })
        .then(async (res) => {
          if (!res.ok) return;
          const json = (await res.json()) as ClipsListResponse;
          setPickerClips(json.items ?? []);
          setPickerClipsLoaded(true);
        })
        .catch(() => {});
    } else if (importTab === "hot" && !pickerHotLoaded) {
      void fetch("/api/site/evobio/hot-news?limit=30&offset=0", { headers: { Accept: "application/json" } })
        .then(async (res) => {
          if (!res.ok) return;
          const json = (await res.json()) as HotNewsResponse;
          setPickerHot(json.items ?? []);
          setPickerHotLoaded(true);
        })
        .catch(() => {});
    }
  }, [showImportPicker, importTab, pickerClipsLoaded, pickerHotLoaded]);

  const openProjectEditor = (p: ResearchProjectSummary) => {
    setEpGoal(p.scientificGoal ?? "");
    setEpHyp(p.hypothesis ?? "");
    setEpMeth(p.keyMethods ?? "");
    setEpNotes(p.notes ?? "");
    setEpDeadline(p.deadline ?? "");
    setEpVenue(p.targetVenue ?? "");
    setEpVersion(p.currentVersion ?? "");
    setEpStatus(p.status);
    setEditingProj(true);
  };

  const applyTemplate = (kind: "ongoing_grant" | "nsfc" | "paper") => {
    setShowNewProj(true);
    if (kind === "ongoing_grant") {
      setTab("grants");
      setPTitle("在研基金：...");
      setPKind("ongoing_grant");
      setPStatus("active");
      setPVenue("国家自然科学基金");
      setPVersion("执行中");
      setPDeadline("2028-12");
      setPGoal("考核指标与年度研究任务（例：完成目标物种高质量单倍型基因组与关键时期性腺单细胞图谱解析）");
      setPHypothesis("核心科学问题进展与阶段性验证结论...");
      setPMethods("当前推进的分析流程、已产出数据与待补充实验/对比物种...");
    } else if (kind === "nsfc") {
      setTab("grants");
      setPTitle("2027 国自然项目：...");
      setPKind("grant");
      setPStatus("preparing");
      setPVenue("NSFC 面上/青年");
      setPVersion("v0.1-outline");
      setPDeadline("2027-03-15");
      setPGoal("待凝练的核心科学问题（例：全基因组复制后 LORe/AORe 区域重复基因的表达分化如何参与性别决定网络重塑？）");
      setPHypothesis("可检验的关键科学假说...");
      setPMethods("T2T 单倍型组装 + 跨物种比较共线性 + 性腺单细胞转录组 + ATAC-seq");
    } else {
      setTab("papers");
      setPTitle("论文稿件：...");
      setPKind("paper");
      setPStatus("outlining");
      setPVenue("Molecular Biology and Evolution");
      setPVersion("v0.1-draft");
      setPDeadline("");
      setPGoal("本研究要回答的关键演化问题...");
      setPHypothesis("");
      setPMethods("");
    }
  };

  const createProject = async () => {
    if (!pTitle.trim()) {
      setMsg("请填写项目或稿件标题。");
      return;
    }
    setBusy(true);
    try {
      const res = await fetch("/api/site/evobio/workspace/projects", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: pTitle.trim(),
          kind: pKind,
          status: pStatus,
          targetVenue: pVenue.trim() || null,
          currentVersion: pVersion.trim() || null,
          deadline: pDeadline.trim() || null,
          scientificGoal: pGoal.trim() || null,
          hypothesis: pHypothesis.trim() || null,
          keyMethods: pMethods.trim() || null,
          notes: pNotes.trim() || null,
        }),
      });
      const out = (await res.json()) as { ok: boolean; id?: string };
      if (!res.ok || !out.ok) {
        setMsg(`创建失败（HTTP ${res.status}）`);
        return;
      }
      setPTitle("");
      setPVenue("");
      setPVersion("");
      setPGoal("");
      setPHypothesis("");
      setPMethods("");
      setPNotes("");
      setPDeadline("");
      setShowNewProj(false);
      setTab(isPaperProjectKind(pKind) ? "papers" : "grants");
      await reloadWorkspace(out.id ?? null);
      setMsg(isPaperProjectKind(pKind) ? "已创建论文稿件工作台（含版本迭代与审稿记录）。" : "已创建基金/项目工作台（同步写入本地数据库与磁盘 JSON 备份）。");
    } finally {
      setBusy(false);
    }
  };

  const saveProjectEdits = async () => {
    if (!activeProject) return;
    setBusy(true);
    try {
      const res = await fetch(`/api/site/evobio/workspace/projects/${encodeURIComponent(activeProject.id)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          status: epStatus,
          targetVenue: epVenue.trim() || null,
          currentVersion: epVersion.trim() || null,
          deadline: epDeadline.trim() || null,
          scientificGoal: epGoal.trim() || null,
          hypothesis: epHyp.trim() || null,
          keyMethods: epMeth.trim() || null,
          notes: epNotes.trim() || null,
        }),
      });
      if (res.ok) {
        setEditingProj(false);
        await reloadWorkspace(activeProject.id);
        setMsg("已保存思路与版本信息更新。");
      }
    } finally {
      setBusy(false);
    }
  };

  const advanceProjectStage = async (nextStage: ResearchProjectStatus) => {
    if (!activeProject || activeProject.status === nextStage) return;
    setBusy(true);
    try {
      const res = await fetch(`/api/site/evobio/workspace/projects/${encodeURIComponent(activeProject.id)}/stage-log`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          stage: nextStage,
          version: activeProject.currentVersion ?? null,
          venue: activeProject.targetVenue ?? null,
          note: `阶段切换为「${PROJECT_STATUS_META[nextStage]?.label ?? nextStage}」`,
        }),
      });
      if (res.ok) {
        await reloadWorkspace(activeProject.id);
        setMsg(`已推进至「${PROJECT_STATUS_META[nextStage]?.label ?? nextStage}」并记录到时间轴。`);
      } else {
        await fetch(`/api/site/evobio/workspace/projects/${encodeURIComponent(activeProject.id)}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ status: nextStage }),
        });
        await reloadWorkspace(activeProject.id);
        setMsg(`已切换状态为「${PROJECT_STATUS_META[nextStage]?.label ?? nextStage}」。`);
      }
    } finally {
      setBusy(false);
    }
  };

  const submitStageLog = async () => {
    if (!activeProject || !logNote.trim()) {
      setMsg("请填写版本改动、返修意见或阶段进展。");
      return;
    }
    setBusy(true);
    try {
      const res = await fetch(`/api/site/evobio/workspace/projects/${encodeURIComponent(activeProject.id)}/stage-log`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          stage: logStage,
          version: logVersion.trim() || null,
          venue: logVenue.trim() || null,
          note: logNote.trim(),
        }),
      });
      const out = (await res.json()) as { ok: boolean; error?: string };
      if (!res.ok || !out.ok) {
        setMsg(out.error ?? `记录失败（HTTP ${res.status}）`);
        return;
      }
      setLogNote("");
      setLogVersion("");
      setLogVenue("");
      setShowStageLogForm(false);
      await reloadWorkspace(activeProject.id);
      setMsg("已追加版本/审稿日志并更新当前阶段。");
    } finally {
      setBusy(false);
    }
  };

  const removeProject = async (id: string) => {
    setBusy(true);
    try {
      const res = await fetch(`/api/site/evobio/workspace/projects/${encodeURIComponent(id)}`, { method: "DELETE" });
      if (res.ok) {
        setThinkResult(null);
        await reloadWorkspace(null);
        setMsg("已删除该项目及其关联清单（独立笔记已保留）。");
      }
    } finally {
      setBusy(false);
    }
  };

  const handleExportProject = async (download: boolean) => {
    if (!activeProject) return;
    const res = await fetch(`/api/site/evobio/workspace/projects/${encodeURIComponent(activeProject.id)}/export`);
    if (!res.ok) return;
    const out = (await res.json()) as { ok: boolean; filename: string; markdown: string };
    if (download) {
      downloadTextMarkdown(out.filename.replace(/\.md$/i, ""), out.markdown);
      setMsg(`已导出 ${out.filename}（零 Token）。`);
    } else {
      const ok = await tryCopyText(out.markdown);
      setMsg(ok ? "已复制项目/基金立项大纲 Markdown（零 Token）。" : "复制失败，请检查剪贴板权限。");
    }
  };

  const saveProjectPatchField = async (patch: Record<string, unknown>, okMsg?: string) => {
    if (!activeProject) return;
    setBusy(true);
    try {
      const res = await fetch(`/api/site/evobio/workspace/projects/${encodeURIComponent(activeProject.id)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(patch),
      });
      if (res.ok) {
        await reloadWorkspace(activeProject.id);
        if (okMsg) setMsg(okMsg);
      } else {
        setMsg(`保存失败（HTTP ${res.status}）`);
      }
    } finally {
      setBusy(false);
    }
  };

  const attachMaterialToActive = async (payload: {
    itemKey: string;
    itemKind: string;
    title: string;
    url: string;
    sourceName: string;
    role?: ProjectItemRole;
  }) => {
    if (!activeProject) return;
    const role = payload.role ?? importRole;
    setBusy(true);
    try {
      const res = await fetch(`/api/site/evobio/workspace/projects/${encodeURIComponent(activeProject.id)}/items`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...payload, role }),
      });
      if (res.ok) {
        await reloadWorkspace(activeProject.id);
        setMsg(`已将《${payload.title.slice(0, 42)}》归入「${activeRoleMeta[role].label}」。`);
      }
    } finally {
      setBusy(false);
    }
  };

  const importStarredIntoActive = async (item: { id: string; title: string; sourceName: string; summary?: string | null }) => {
    const urlMatch = /原文：(https?:\/\/\S+)/.exec(item.summary ?? "");
    const url = item.id.startsWith("pi-work:") && item.id.slice(8).startsWith("10.")
      ? `https://doi.org/${item.id.slice(8)}`
      : urlMatch
        ? urlMatch[1]!
        : `/items/${item.id}`;
    await attachMaterialToActive({
      itemKey: item.id,
      itemKind: item.id.startsWith("hot-item:") ? "hot" : item.id.startsWith("pi-work:") ? "pi_work" : "paper",
      title: item.title,
      url,
      sourceName: item.sourceName,
    });
  };

  const updateItemRole = async (itemId: string, role: ProjectItemRole) => {
    await fetch(`/api/site/evobio/workspace/items/${encodeURIComponent(itemId)}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ role }),
    });
    await reloadWorkspace(activeProject?.id ?? null);
  };

  const saveTakeaway = async (itemId: string) => {
    setBusy(true);
    try {
      const res = await fetch(`/api/site/evobio/workspace/items/${encodeURIComponent(itemId)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ takeaway: takeawayDraft.trim() || null }),
      });
      if (res.ok) {
        setEditingTakeawayId(null);
        await reloadWorkspace(activeProject?.id ?? null);
        setMsg("已保存该素材对本项目的用处说明。");
      }
    } finally {
      setBusy(false);
    }
  };

  const removeItem = async (itemId: string) => {
    await fetch(`/api/site/evobio/workspace/items/${encodeURIComponent(itemId)}`, { method: "DELETE" });
    await reloadWorkspace(activeProject?.id ?? null);
  };

  const runDeepThink = async (forceRefresh = false) => {
    if (!activeProject) return;
    if ((thinkMode === "qa" || thinkMode === "rebuttal") && !thinkQuestion.trim()) {
      setThinkError(thinkMode === "rebuttal" ? "请先粘贴需要回复的审稿/函评意见。" : "请先输入你想追问的具体科研问题。");
      return;
    }
    setThinkBusy(true);
    setThinkError(null);
    setMsg("正在提交后台深度推演任务…");
    try {
      const res = await fetch(`/api/site/evobio/workspace/projects/${encodeURIComponent(activeProject.id)}/think`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          mode: thinkMode,
          question: thinkMode === "qa" || thinkMode === "rebuttal" ? thinkQuestion.trim() : null,
          forceRefresh,
        }),
      });
      const resolved = await resolveEvobioDemandResponse<ProjectThinkResponse>(res, {
        onStatus: (m) => setMsg(m),
        timeoutMs: 240_000,
      });
      if (!resolved.ok || !resolved.data?.ok) {
        setThinkError(resolved.data?.error ?? resolved.error ?? `深度推演失败（HTTP ${resolved.status}）`);
        return;
      }
      setThinkResult(resolved.data);
      setMsg("深度推演完成（已写入项目历史记录）。");
      void reloadWorkspace(activeProject.id);
    } catch {
      setThinkError("网络异常或思考超时（请确认网络稳定，或稍后点击重试）。");
    } finally {
      setThinkBusy(false);
    }
  };

  const saveThinkAsNote = async () => {
    if (!activeProject || !thinkResult) return;
    const modeMeta = activeThinkModes.find((m) => m.key === thinkResult.mode) ?? activeThinkModes[0]!;
    setBusy(true);
    try {
      const res = await fetch("/api/site/evobio/workspace/notes", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          projectId: activeProject.id,
          noteType: modeMeta.defaultNoteType,
          title: thinkResult.title.slice(0, 150),
          content: thinkResult.markdown.slice(0, 7900),
          tags: ["AI深度推演", thinkResult.isThinkModel ? "Think" : thinkResult.modelUsed.slice(0, 16)],
        }),
      });
      if (res.ok) {
        await reloadWorkspace(activeProject.id);
        setMsg("已将深度推演结果保存为本项目笔记（已同步本地磁盘 JSON 备份）。");
      }
    } finally {
      setBusy(false);
    }
  };

  const submitNote = async (inlineForProjectId?: string) => {
    const title = (inlineForProjectId ? inTitle : nTitle).trim();
    const content = (inlineForProjectId ? inContent : nContent).trim();
    const rawTags = inlineForProjectId ? inTags : nTags;
    const noteType = inlineForProjectId ? inType : nType;
    const projectId = inlineForProjectId ?? (nProjectId || null);
    if (!title || !content) {
      setMsg("请填写笔记标题和内容。");
      return;
    }
    setBusy(true);
    try {
      const tags = rawTags.split(/[,，\s]+/).map((s) => s.trim().replace(/^#/, "")).filter(Boolean);
      const res = await fetch("/api/site/evobio/workspace/notes", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ projectId, noteType, title, content, tags }),
      });
      if (res.ok) {
        if (inlineForProjectId) {
          setInTitle("");
          setInContent("");
          setInTags("");
          setShowInlineNote(false);
        } else {
          setNTitle("");
          setNContent("");
          setNTags("");
        }
        await reloadWorkspace(activeProjId);
        setMsg("已保存研究笔记（自动备份到本地磁盘 JSON）。");
      }
    } finally {
      setBusy(false);
    }
  };

  const startEditNote = (n: ResearchNoteItem) => {
    setEditingNoteId(n.id);
    setEditNoteType(n.noteType);
    setEditNoteProj(n.projectId ?? "");
    setEditNoteTitle(n.title);
    setEditNoteContent(n.content);
    setEditNoteTags(n.tags.join(" "));
  };

  const saveEditNote = async (id: string) => {
    if (!editNoteTitle.trim() || !editNoteContent.trim()) {
      setMsg("笔记标题和内容不能为空。");
      return;
    }
    setBusy(true);
    try {
      const tags = editNoteTags.split(/[,，\s]+/).map((s) => s.trim().replace(/^#/, "")).filter(Boolean);
      const res = await fetch(`/api/site/evobio/workspace/notes/${encodeURIComponent(id)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          projectId: editNoteProj || null,
          noteType: editNoteType,
          title: editNoteTitle.trim(),
          content: editNoteContent.trim(),
          tags,
        }),
      });
      if (res.ok) {
        setEditingNoteId(null);
        await reloadWorkspace(activeProjId);
        setMsg("已更新研究笔记并同步到本地备份。");
      }
    } finally {
      setBusy(false);
    }
  };

  const togglePinNote = async (n: ResearchNoteItem) => {
    await fetch(`/api/site/evobio/workspace/notes/${encodeURIComponent(n.id)}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ pinned: !n.pinned }),
    });
    await reloadWorkspace(activeProjId);
  };

  const deleteNote = async (id: string) => {
    await fetch(`/api/site/evobio/workspace/notes/${encodeURIComponent(id)}`, { method: "DELETE" });
    await reloadWorkspace(activeProjId);
  };

  const promoteAnnotationToNote = async (ann: WorkspaceOverviewResponse["syncedAnnotations"][number]) => {
    const targetProjectId = promoteTargetProj === "__none__" ? null : (promoteTargetProj || activeProject?.id || null);
    const res = await fetch("/api/site/evobio/workspace/notes", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        projectId: targetProjectId,
        articleId: ann.articleId,
        articleTitle: ann.title,
        noteType: ann.source === "clip" ? "idea" : "reading",
        title: `精读批注：${ann.title.slice(0, 48)}`,
        content: ann.note,
        tags: ann.tags,
      }),
    });
    if (res.ok) {
      await reloadWorkspace(activeProjId);
      setMsg("已转为正式研究笔记，可在上方列表编辑并绑定项目/基金。");
    }
  };

  const updateSyncedAnnotationInPlace = async (
    ann: WorkspaceOverviewResponse["syncedAnnotations"][number],
    nextNote: string | null,
  ): Promise<boolean> => {
    const res = await fetch("/api/site/evobio/annotations/update", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ source: ann.source, key: ann.key, note: nextNote }),
    });
    if (!res.ok) return false;
    if (ann.source === "bookmark" || ann.source === "feedback") {
      if (!ann.articleId.startsWith("hot-item:") && !ann.articleId.startsWith("clip:") && !ann.articleId.startsWith("pi-work:")) {
        patchCachedFeedbackNote(ann.articleId, nextNote);
      }
    }
    invalidatePageReuse(["/starred", "/hot", "/clips", "/my-research"]);
    setWs((prev) => ({
      ...prev,
      syncedAnnotations: nextNote
        ? prev.syncedAnnotations.map((x) => (x.key === ann.key ? { ...x, note: nextNote, updatedAt: new Date().toISOString() } : x))
        : prev.syncedAnnotations.filter((x) => x.key !== ann.key),
    }));
    setMsg(nextNote ? "已原地修改批注并双向写回原表。" : "已清空该条批注并同步移除。");
    return true;
  };

  const sendRecFeedback = (it: MyResearchItem, label: FeedbackLabel) => {
    setRecItems((prev) => prev.map((x) => (x.articleId === it.articleId ? { ...x, feedbackLabel: label } : x)));
    patchCachedFeedbackLabel(it.articleId, label);
    markRead(it.articleId);
    if (label === "must_read" && !starredIds.has(it.articleId)) {
      toggleStar({
        id: it.articleId,
        title: it.title,
        summary: it.summary,
        sourceName: it.journal ?? it.sourceName,
        publishedAt: it.publishedAt,
        score: it.scientificScore,
        aiSelected: it.strategy === "focus" || it.strategy === "frontier",
      });
    }
    void fetch("/api/site/evobio/feedback", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ articleId: it.articleId, label }),
    }).catch(() => {});
  };

  const toggleRecStar = (it: MyResearchItem) => {
    toggleStar({
      id: it.articleId,
      title: it.title,
      summary: it.summary,
      sourceName: it.journal ?? it.sourceName,
      publishedAt: it.publishedAt,
      score: it.scientificScore,
      aiSelected: it.strategy === "focus" || it.strategy === "frontier",
    });
  };

  const projectNameById = useMemo(() => new Map(ws.projects.map((p) => [p.id, p.title])), [ws.projects]);

  const filteredNotes = useMemo(() => {
    const q = noteSearch.trim().toLowerCase();
    return ws.notes.filter((n) => {
      if (noteFilterType !== "all" && n.noteType !== noteFilterType) return false;
      if (noteFilterProj === "__none__" && n.projectId !== null) return false;
      if (noteFilterProj !== "all" && noteFilterProj !== "__none__" && n.projectId !== noteFilterProj) return false;
      if (q && !`${n.title} ${n.content} ${n.tags.join(" ")} ${n.articleTitle ?? ""}`.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [ws.notes, noteFilterType, noteFilterProj, noteSearch]);

  const annCounts = useMemo(() => {
    const c = { all: ws.syncedAnnotations.length, bookmark: 0, feedback: 0, hot: 0, clip: 0 };
    for (const a of ws.syncedAnnotations) {
      c[a.source]++;
    }
    return c;
  }, [ws.syncedAnnotations]);

  const filteredSyncedAnnotations = useMemo(() => {
    const q = noteSearch.trim().toLowerCase();
    return ws.syncedAnnotations.filter((ann) => {
      if (annSourceFilter !== "all" && ann.source !== annSourceFilter) return false;
      if (q && !`${ann.title} ${ann.note} ${ann.sourceName} ${ann.tags.join(" ")}`.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [ws.syncedAnnotations, annSourceFilter, noteSearch]);

  const renderNoteCard = (n: ResearchNoteItem, showProjectBadge: boolean) => {
    const isEditing = editingNoteId === n.id;
    return (
      <li key={n.id} className={`card space-y-2 p-4 ${n.pinned ? "border-amber-400/50 bg-amber-500/[0.02]" : ""}`}>
        {isEditing ? (
          <div className="space-y-2 text-ui-caption-lg">
            <div className="grid gap-2 sm:grid-cols-[auto_1fr_1.3fr]">
              <select
                value={editNoteType}
                onChange={(e) => setEditNoteType(e.target.value as ResearchNoteType)}
                className="rounded-lg border border-line bg-bg px-2 py-1.5 text-ink"
              >
                <option value="idea">灵感假说</option>
                <option value="reading">文献精读</option>
                <option value="grant">基金思路</option>
                <option value="experiment">分析/实验</option>
              </select>
              <select
                value={editNoteProj}
                onChange={(e) => setEditNoteProj(e.target.value)}
                className="rounded-lg border border-line bg-bg px-2 py-1.5 text-ink"
              >
                <option value="">不绑定特定项目</option>
                {ws.projects.map((p) => (
                  <option key={p.id} value={p.id}>绑定：{p.title}</option>
                ))}
              </select>
              <input
                type="text"
                value={editNoteTitle}
                onChange={(e) => setEditNoteTitle(e.target.value)}
                className="rounded-lg border border-line bg-bg px-2.5 py-1.5 text-ink"
                placeholder="标题"
              />
            </div>
            <textarea
              rows={5}
              value={editNoteContent}
              onChange={(e) => setEditNoteContent(e.target.value)}
              className="mono w-full rounded-lg border border-line bg-bg px-2.5 py-1.5 text-[13px] leading-relaxed text-ink"
              placeholder="支持 Markdown 标题、表格、代码块与 LaTeX 公式（$...$ / $$...$$）"
            />
            <div className="flex flex-wrap items-center gap-2">
              <input
                type="text"
                value={editNoteTags}
                onChange={(e) => setEditNoteTags(e.target.value)}
                placeholder="标签（空格或逗号分隔）"
                className="min-w-[160px] flex-1 rounded-lg border border-line bg-bg px-2.5 py-1 text-ui-caption text-ink"
              />
              <button type="button" onClick={() => setEditingNoteId(null)} className="rounded-lg border border-line px-3 py-1 text-ui-caption text-ink-3">
                取消
              </button>
              <button type="button" disabled={busy} onClick={() => void saveEditNote(n.id)} className="rounded-lg bg-accent px-3 py-1 text-ui-caption font-medium text-white">
                保存修改
              </button>
            </div>
          </div>
        ) : (
          <>
            <div className="flex flex-wrap items-center gap-2 text-ui-caption">
              <span className={`rounded-full border px-2 py-0 font-medium ${NOTE_TYPE_META[n.noteType].cls}`}>
                {NOTE_TYPE_META[n.noteType].label}
              </span>
              {showProjectBadge && n.projectId && projectNameById.get(n.projectId) && (
                <span className="rounded-full bg-bg-sunk px-2 py-0 text-ink-2">{projectNameById.get(n.projectId)}</span>
              )}
              {n.pinned && <span className="text-amber-600 dark:text-amber-300">置顶</span>}
              <span className="num ml-auto text-ink-4">{n.updatedAt.slice(0, 10)}</span>
              <button type="button" onClick={() => startEditNote(n)} className="text-ink-3 hover:text-accent">编辑</button>
              <button
                type="button"
                onClick={() => void tryCopyText(`# ${n.title}\n\n${n.content}`).then((ok) => setMsg(ok ? "已复制笔记 Markdown。" : "复制失败。"))}
                className="text-ink-4 hover:text-accent"
              >
                复制
              </button>
              <button
                type="button"
                onClick={() => downloadTextMarkdown(n.title, `# ${n.title}\n\n${n.content}\n`)}
                className="text-ink-4 hover:text-accent"
              >
                导出.md
              </button>
              <button type="button" onClick={() => void togglePinNote(n)} className="text-ink-4 hover:text-accent">
                {n.pinned ? "取消置顶" : "置顶"}
              </button>
              <button type="button" onClick={() => void deleteNote(n.id)} className="text-ink-4 hover:text-hot">删除</button>
            </div>
            <h3 className="text-ui-body-sm font-semibold text-ink">{n.title}</h3>
            <MarkdownPreview content={n.content} />
            {n.articleId && (
              <div className="text-ui-caption text-ink-3">
                关联文献：<Link to={`/items/${n.articleId}`} className="text-accent hover:underline">{n.articleTitle ?? n.articleId}</Link>
              </div>
            )}
            {n.tags.length > 0 && (
              <div className="flex flex-wrap gap-1">
                {n.tags.map((tag) => <span key={tag} className="chip">#{tag}</span>)}
              </div>
            )}
          </>
        )}
      </li>
    );
  };

  const previewSummaryItem = previewIdx !== null && recItems[previewIdx] ? toFeedItemSummary(recItems[previewIdx]!) : null;

  return (
    <div className="space-y-4 pb-12">
      <PhoneBar back={{ to: "/more", label: L("我的", "Me") }} title="我的研究" />
      <WriteProtectUnlockBanner />
      <header className="pt-2">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h1 data-page-title="" className="text-ui-heading-lg font-semibold text-ink">
            我的研究工作台
          </h1>
          <div className="flex flex-wrap items-center gap-3 text-ui-caption-lg font-medium">
            <span
              className={`rounded-full border px-2.5 py-0.5 text-[11px] font-medium ${
                thinkStatus.isThinkMode
                  ? "border-emerald-500/35 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300"
                  : "border-line bg-surface text-ink-3"
              }`}
              title="可通过 .env 的 RESEARCH_THINK_MODEL 单独配置深度推演思考模型"
            >
              {thinkStatus.isThinkMode ? `Think 就绪 · ${thinkStatus.configuredModel}` : `推演模型：${thinkStatus.configuredModel}`}
            </span>
            <Link to="/console?tab=synthesis" className="text-accent hover:underline">
              AI 选题合成器 →
            </Link>
            <Link to="/starred" className="text-ink-2 hover:text-accent hover:underline">
              收藏看板 →
            </Link>
          </div>
        </div>
        <p className="mt-1 text-ui-label text-ink-3">
          本地服务端双备份存储（PostgreSQL + <code className="mono text-ui-caption">{ws.diskBackupPath}</code>，不依赖浏览器缓存）。深度推演仅在你手动点击时调用模型，后台 0 消耗。
        </p>
      </header>

      <nav className="flex gap-2 overflow-x-auto border-b border-line-soft pb-2.5 text-ui-caption-lg sm:flex-wrap">
        {([
          ["papers", `论文写作与投稿 (${paperProjects.length})`],
          ["grants", `基金申报与在研 (${grantProjects.length})`],
          ["notes", `笔记与全站批注 (${ws.notes.length + ws.syncedAnnotations.length})`],
          ["recommend", `智能推荐 (${totalRecommend})`],
        ] as const).map(([key, label]) => (
          <button
            key={key}
            type="button"
            onClick={() => {
              setTab(key);
              setMobileListOpen(false);
              setEditingProj(false);
              setShowStageLogForm(false);
              setThinkResult(null);
              setThinkError(null);
            }}
            className={`shrink-0 rounded-full px-3.5 py-1.5 font-medium transition-colors ${
              tab === key ? "bg-ink text-bg" : "border border-line bg-surface text-ink-2 hover:text-ink"
            }`}
          >
            {label}
          </button>
        ))}
      </nav>

      {msg && (
        <div role="status" className="flex items-center justify-between gap-2 rounded-tile border border-line bg-surface px-3.5 py-2 text-ui-caption text-ink-2">
          <span>{msg}</span>
          <button type="button" onClick={() => setMsg(null)} className="text-ink-4 hover:text-ink">×</button>
        </div>
      )}

      {/* TAB 1 & TAB 2: SPLIT PAPERS / GRANTS WORKBENCH */}
      {(tab === "papers" || tab === "grants") && (
        <div className="space-y-4">
          {showNewProj && (
            <section className="card space-y-3 border-accent/35 p-4 text-ui-caption-lg">
              <div className="flex items-center justify-between">
                <h2 className="font-semibold text-ink">
                  {isPaperProjectKind(pKind) ? "新建论文稿件工作台" : "新建基金 / 项目工作台"}
                </h2>
                <button type="button" onClick={() => setShowNewProj(false)} className="text-ui-caption text-ink-4 hover:text-ink">收起 ×</button>
              </div>
              <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-[1.6fr_auto_auto_auto]">
                <input
                  type="text"
                  value={pTitle}
                  onChange={(e) => setPTitle(e.target.value)}
                  placeholder={isPaperProjectKind(pKind) ? "稿件标题*（如 比较基因组视角下的性染色体演化与 TE 扩增）" : "项目/基金标题*（如 2027 国自然：全基因组复制与调控演化）"}
                  className="rounded-lg border border-line bg-bg px-2.5 py-1.5 text-ink"
                />
                <select
                  value={pKind}
                  onChange={(e) => {
                    const nextKind = e.target.value as ResearchProjectKind;
                    setPKind(nextKind);
                    setPStatus(nextKind === "paper" ? "outlining" : nextKind === "ongoing_grant" ? "active" : "preparing");
                  }}
                  className="rounded-lg border border-line bg-bg px-2 py-1.5 text-ink"
                >
                  <option value="paper">论文稿件</option>
                  <option value="grant">基金申报</option>
                  <option value="ongoing_grant">在研基金/项目</option>
                  <option value="direction">长期方向</option>
                  <option value="idea">探索构想</option>
                </select>
                <select value={pStatus} onChange={(e) => setPStatus(e.target.value as ResearchProjectStatus)} className="rounded-lg border border-line bg-bg px-2 py-1.5 text-ink">
                  {getPipelineForKind(pKind).map((st) => (
                    <option key={st} value={st}>{PROJECT_STATUS_META[st].label}</option>
                  ))}
                  <option value="paused">暂缓</option>
                  <option value="rejected">拒稿/转投</option>
                </select>
                <input type="text" value={pDeadline} onChange={(e) => setPDeadline(e.target.value)} placeholder="节点/截止（如 2027-03-15）" className="rounded-lg border border-line bg-bg px-2.5 py-1.5 text-ink" />
              </div>
              <div className="grid gap-2 sm:grid-cols-2">
                <input
                  type="text"
                  value={pVenue}
                  onChange={(e) => setPVenue(e.target.value)}
                  placeholder={isPaperProjectKind(pKind) ? "目标期刊（如 MBE / Genome Research / Nature Comms）" : "资助机构/类型（如 NSFC 面上 / 青年 / 省自然）"}
                  className="rounded-lg border border-line bg-bg px-2.5 py-1.5 text-ink"
                />
                <input
                  type="text"
                  value={pVersion}
                  onChange={(e) => setPVersion(e.target.value)}
                  placeholder={isPaperProjectKind(pKind) ? "当前稿件版本（如 v0.1-outline / R1-revised）" : "当前本子版本（如 v0.1-draft / 定稿）"}
                  className="rounded-lg border border-line bg-bg px-2.5 py-1.5 text-ink"
                />
              </div>
              <textarea value={pGoal} onChange={(e) => setPGoal(e.target.value)} rows={2} placeholder="核心科学问题：本研究试图回答什么问题？" className="w-full rounded-lg border border-line bg-bg px-2.5 py-1.5 text-ink" />
              <div className="grid gap-2 md:grid-cols-2">
                <textarea value={pHypothesis} onChange={(e) => setPHypothesis(e.target.value)} rows={2} placeholder="关键假说 / 核心结论（选填）" className="w-full rounded-lg border border-line bg-bg px-2.5 py-1.5 text-ink" />
                <textarea value={pMethods} onChange={(e) => setPMethods(e.target.value)} rows={2} placeholder="拟用方法 / 数据路线（选填）" className="w-full rounded-lg border border-line bg-bg px-2.5 py-1.5 text-ink" />
              </div>
              <div className="flex justify-end gap-2">
                <button type="button" onClick={() => setShowNewProj(false)} className="rounded-lg border border-line px-3 py-1.5 text-ink-3">取消</button>
                <button type="button" disabled={busy} onClick={() => void createProject()} className="rounded-lg bg-ink px-4 py-1.5 font-medium text-bg hover:opacity-90 disabled:opacity-50">
                  {isPaperProjectKind(pKind) ? "创建稿件" : "创建项目"}
                </button>
              </div>
            </section>
          )}

          <div className="grid grid-cols-1 gap-4 lg:grid-cols-[296px_minmax(0,1fr)]">
            <aside className={`${activeProject && !mobileListOpen && !showNewProj ? "hidden lg:block" : "block"} space-y-3 lg:sticky lg:top-4 lg:self-start`}>
              <div className="space-y-2">
                <button
                  type="button"
                  onClick={() => {
                    if (!showNewProj) applyTemplate(tab === "papers" ? "paper" : "nsfc");
                    else setShowNewProj(false);
                  }}
                  className="w-full rounded-lg bg-accent px-3 py-2 text-ui-caption-lg font-medium text-white hover:opacity-90"
                >
                  {showNewProj ? "收起新建表单" : tab === "papers" ? "+ 新建论文稿件" : "+ 新建基金 / 项目"}
                </button>
                {tab === "grants" ? (
                  <div className="grid grid-cols-2 gap-1.5 text-[11px]">
                    <button
                      type="button"
                      onClick={() => applyTemplate("nsfc")}
                      className="rounded-lg border border-line bg-surface px-2 py-1 font-medium text-ink-2 hover:border-accent hover:text-accent"
                    >
                      + 基金申报模板
                    </button>
                    <button
                      type="button"
                      onClick={() => applyTemplate("ongoing_grant")}
                      className="rounded-lg border border-violet-400/40 bg-violet-500/10 px-2 py-1 font-medium text-violet-700 hover:bg-violet-500/15 dark:text-violet-300"
                    >
                      + 在研基金模板
                    </button>
                  </div>
                ) : (
                  <div className="rounded-lg bg-bg-sunk/50 px-2.5 py-1.5 text-[11px] text-ink-4">
                    支持提纲 → 初稿 → 投稿 → 外审 → 大/小修 → 接收 → 发表全周期版本与审稿记录。
                  </div>
                )}
              </div>

              {displayedProjects.length === 0 ? (
                <div className="rounded-card border border-dashed border-line-strong p-5 text-center text-ui-caption text-ink-3">
                  {tab === "papers"
                    ? "还没有论文稿件，点上方「+ 新建论文稿件」即可追踪投稿、外审与返修迭代。"
                    : "还没有基金申报或在研项目，点上方模板 10 秒开始。"}
                </div>
              ) : (
                <div className="space-y-2">
                  {displayedProjects.map((p) => {
                    const active = activeProject?.id === p.id;
                    const pItems = ws.items.filter((i) => i.projectId === p.id);
                    const pNotes = ws.notes.filter((n) => n.projectId === p.id);
                    const rd = computeProjectReadiness(p, pItems, pNotes);
                    const urgentReview = p.status === "major_revision" || p.status === "minor_revision";
                    return (
                      <button
                        key={p.id}
                        type="button"
                        onClick={() => {
                          setActiveProjId(p.id);
                          setMobileListOpen(false);
                          setEditingProj(false);
                          setShowStageLogForm(false);
                          setThinkResult(null);
                          setThinkError(null);
                        }}
                        className={`card flex w-full flex-col gap-1.5 p-3 text-left transition-colors hover:border-accent ${active ? "border-accent ring-1 ring-accent/30 bg-accent/[0.03]" : ""}`}
                      >
                        <div className="flex flex-wrap items-center gap-1 text-[10px]">
                          <span className={`rounded-full border px-1.5 py-0 font-medium ${PROJECT_KIND_META[p.kind].badge}`}>
                            {PROJECT_KIND_META[p.kind].label}
                          </span>
                          <span
                            className={`rounded-full px-1.5 py-0 font-medium ${
                              urgentReview
                                ? "bg-rose-500/15 text-rose-700 dark:text-rose-300"
                                : "bg-bg-sunk text-ink-3"
                            }`}
                          >
                            {PROJECT_STATUS_META[p.status]?.label ?? p.status}
                          </span>
                          {p.currentVersion && (
                            <span className="mono rounded bg-bg-sunk px-1 py-0 text-ink-4">{p.currentVersion}</span>
                          )}
                          {rd.daysLeft !== null && (
                            <span
                              className={`num ml-auto rounded-full px-1.5 py-0 font-medium ${
                                rd.daysLeft < 0
                                  ? "bg-slate-500/15 text-slate-600 dark:text-slate-300"
                                  : rd.deadlineUrgent
                                    ? "bg-rose-500/15 text-rose-700 dark:text-rose-300"
                                    : "bg-amber-500/10 text-amber-700 dark:text-amber-300"
                              }`}
                            >
                              {rd.daysLeft < 0 ? "已过节点" : `剩 ${rd.daysLeft} 天`}
                            </span>
                          )}
                        </div>
                        <div className="line-clamp-2 text-ui-body-sm font-semibold leading-snug text-ink">{p.title}</div>
                        {p.targetVenue && (
                          <div className="truncate text-[11px] text-ink-4">
                            {isPaperProjectKind(p.kind) ? "期刊：" : "资助方："}{p.targetVenue}
                          </div>
                        )}
                        <div className="space-y-1 pt-0.5">
                          <div className="h-1.5 w-full overflow-hidden rounded-full bg-bg-sunk">
                            <div
                              className={`h-full rounded-full transition-all ${rd.scorePct >= 80 ? "bg-emerald-500" : rd.scorePct >= 50 ? "bg-accent" : "bg-amber-400"}`}
                              style={{ width: `${rd.scorePct}%` }}
                            />
                          </div>
                          <div className="num flex items-center justify-between text-[11px] text-ink-4">
                            <span>素材 {p.itemCount} · 笔记 {p.noteCount}</span>
                            <span>完备 {rd.scorePct}%</span>
                          </div>
                        </div>
                      </button>
                    );
                  })}
                </div>
              )}
            </aside>

            <div className="min-w-0 space-y-4">
              {!activeProject ? (
                <div className="rounded-card border border-dashed border-line-strong p-10 text-center text-ui-label text-ink-3">
                  {tab === "papers"
                    ? "点击左侧「+ 新建论文稿件」建起稿件工作台，即可追踪提纲 → 初稿 → 投稿 → 外审 → 大/小修 → 发表的完整版本演进，并用 Reviewer #2 模拟审稿。"
                    : "点击左侧模板建起基金申报或在研项目工作台，即可按角色归拢立项证据、方法与数据资源，并用 DeepSeek 思考模式做函评诊断。"}
                </div>
              ) : (
                <>
                <div className="flex items-center justify-between gap-2 rounded-xl border border-line bg-surface px-3 py-2 text-ui-caption lg:hidden">
                  <button
                    type="button"
                    onClick={() => setMobileListOpen((v) => !v)}
                    className="font-medium text-accent"
                  >
                    {mobileListOpen ? "▴ 收起项目列表" : `← 切换项目 (${displayedProjects.length})`}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      applyTemplate(tab === "papers" ? "paper" : "nsfc");
                      setMobileListOpen(true);
                    }}
                    className="shrink-0 rounded-full border border-line bg-bg px-2.5 py-0.5 font-medium text-ink-2"
                  >
                    + 新建{tab === "papers" ? "稿件" : "项目"}
                  </button>
                </div>
                <section className="card space-y-4 border-accent/30 p-4 lg:p-5">
                  <div className="flex flex-wrap items-start justify-between gap-3 border-b border-line-soft pb-3">
                    <div className="min-w-0 space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className={`rounded-full border px-2 py-0.5 text-ui-caption font-medium ${PROJECT_KIND_META[activeProject.kind].badge}`}>
                          {PROJECT_KIND_META[activeProject.kind].label}
                        </span>
                        <h2 className="text-ui-heading-sm font-semibold text-ink">{activeProject.title}</h2>
                      </div>
                      <div className="num flex flex-wrap items-center gap-x-2 gap-y-0.5 text-ui-caption text-ink-4">
                        <span>阶段：<strong className="text-ink-2">{PROJECT_STATUS_META[activeProject.status]?.label ?? activeProject.status}</strong></span>
                        {activeProject.targetVenue && (
                          <span>· {activeIsPaper ? "目标期刊" : "资助方"}：<strong className="text-ink-2">{activeProject.targetVenue}</strong></span>
                        )}
                        {activeProject.currentVersion && (
                          <span className="mono rounded bg-bg-sunk px-1.5 py-0 text-[11px] text-ink-2">{activeProject.currentVersion}</span>
                        )}
                        {activeProject.deadline && <span>· 节点：{activeProject.deadline}</span>}
                        {activeReadiness?.daysLeft !== null && activeReadiness?.daysLeft !== undefined && (
                          <span className={activeReadiness.deadlineUrgent ? "text-rose-600 dark:text-rose-300" : ""}>
                            {activeReadiness.daysLeft >= 0 ? `（剩 ${activeReadiness.daysLeft} 天）` : "（已过节点）"}
                          </span>
                        )}
                        <span>· 素材 {activeItems.length} · 笔记 {activeNotes.length}</span>
                      </div>
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5 text-ui-caption">
                      <button type="button" onClick={() => void handleExportProject(false)} className="rounded-lg border border-line bg-bg px-2.5 py-1 text-ink-2 hover:border-accent hover:text-accent">
                        复制大纲 (.md)
                      </button>
                      <button type="button" onClick={() => void handleExportProject(true)} className="rounded-lg border border-line bg-bg px-2.5 py-1 text-ink-2 hover:border-accent hover:text-accent">
                        下载素材包
                      </button>
                      <button type="button" onClick={() => { setProjSubTab("overview"); setShowImportPicker((v) => !v); }} className="rounded-lg border border-accent/40 bg-accent/10 px-2.5 py-1 font-medium text-accent">
                        {showImportPicker ? "收起导入" : "+ 导入素材"}
                      </button>
                      <button type="button" onClick={() => (editingProj ? setEditingProj(false) : openProjectEditor(activeProject))} className="rounded-lg border border-line px-2.5 py-1 text-ink-2 hover:text-ink">
                        {editingProj ? "取消编辑" : activeIsPaper ? "编辑稿件" : "编辑思路"}
                      </button>
                      <ArchiveActionButton
                        entityType="project"
                        entityId={activeProject.id}
                        bucket={activeProject.status === "published" || activeProject.status === "completed" || activeProject.status === "accepted" || activeProject.status === "funded" ? "completed" : "shelved"}
                        reason={activeProject.status === "published" ? "published" : activeProject.status === "completed" ? "completed" : "paused"}
                        title={activeProject.title}
                        sourceName={activeIsPaper ? "论文稿件" : "基金项目"}
                        label="封存归档"
                        invalidatePaths={["/my-research"]}
                        className="rounded-lg border border-line px-2 py-1 text-ink-3 hover:border-accent hover:text-accent disabled:opacity-50"
                        onError={(err) => setMsg(err)}
                        onArchived={() => {
                          setThinkResult(null);
                          void reloadWorkspace(null);
                          setMsg(`已将「${activeProject.title.slice(0, 32)}」封存至归档中心（/archive），可随时导出大纲或重新激活。`);
                        }}
                      />
                      <button type="button" onClick={() => void removeProject(activeProject.id)} className="px-1 text-ink-4 hover:text-hot">
                        删除
                      </button>
                    </div>
                  </div>

                  {/* Compact 6-panel project sub-navigation */}
                  <div className="flex items-center gap-1.5 overflow-x-auto border-b border-line-soft pb-2.5 text-ui-caption sm:flex-wrap">
                    {([
                      ["overview", "概览与雷达"],
                      ["materials", `素材与矩阵 (${activeItems.length})`],
                      ["milestones", `子任务 (${activeProject.milestones?.filter((m) => m.done).length ?? 0}/${activeProject.milestones?.length ?? 0})`],
                      ["review", `审稿/函评 (${activeProject.reviewItems?.length ?? 0})`],
                      ["runbook", `生信台账 (${activeProject.runbookEntries?.length ?? 0})`],
                      ["think", `推演与笔记 (${activeNotes.length})`],
                    ] as const).map(([key, label]) => (
                      <button
                        key={key}
                        type="button"
                        onClick={() => setProjSubTab(key)}
                        className={`shrink-0 rounded-full px-3 py-1 font-medium transition-colors ${
                          projSubTab === key ? "bg-ink text-bg" : "border border-line bg-bg text-ink-2 hover:text-ink"
                        }`}
                      >
                        {label}
                      </button>
                    ))}
                  </div>

                  {/* Sub-tab 1: Stage stepper + readiness + core thinking + live radar */}
                  {projSubTab === "overview" && (
                  <div className="space-y-4">
                  {/* Clickable Stage Stepper Pipeline */}
                  <div className="space-y-2 rounded-lg border border-line-soft bg-bg-sunk/30 p-3">
                    <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
                      <span className="font-semibold text-ink-2">
                        {activeIsPaper ? "稿件投稿与审稿流水线（点击节点直接推进并留痕）" : "基金申报 / 执行阶段（点击节点直接推进并留痕）"}
                      </span>
                      <button
                        type="button"
                        onClick={() => {
                          setLogStage(activeProject.status);
                          setLogVersion(activeProject.currentVersion ?? "");
                          setLogVenue(activeProject.targetVenue ?? "");
                          setShowStageLogForm((v) => !v);
                        }}
                        className="font-medium text-accent hover:underline"
                      >
                        {showStageLogForm ? "收起记录框" : activeIsPaper ? "+ 记录版本 / 审稿意见" : "+ 记录节点 / 评议反馈"}
                      </button>
                    </div>
                    <div className="flex items-center gap-1.5 overflow-x-auto pb-1 sm:flex-wrap sm:overflow-visible sm:pb-0">
                      {activePipeline.map((st, idx) => {
                        const curIdx = activePipeline.indexOf(activeProject.status);
                        const isCurrent = activeProject.status === st;
                        const isPassed = curIdx >= 0 && idx < curIdx;
                        return (
                          <button
                            key={st}
                            type="button"
                            disabled={busy}
                            onClick={() => void advanceProjectStage(st)}
                            className={`shrink-0 rounded-full border px-2.5 py-1 text-[11px] font-medium transition-colors disabled:opacity-50 sm:py-0.5 ${
                              isCurrent
                                ? "border-accent bg-accent text-white shadow-xs"
                                : isPassed
                                  ? "border-emerald-500/35 bg-emerald-500/10 text-emerald-700 hover:border-accent dark:text-emerald-300"
                                  : "border-line bg-surface text-ink-3 hover:border-accent hover:text-ink"
                            }`}
                          >
                            {isPassed ? "✓ " : ""}{PROJECT_STATUS_META[st].label}
                          </button>
                        );
                      })}
                      {(activeProject.status === "paused" || activeProject.status === "rejected") && (
                        <span className="rounded-full border border-rose-400/40 bg-rose-500/10 px-2.5 py-0.5 text-[11px] font-medium text-rose-700 dark:text-rose-300">
                          当前：{PROJECT_STATUS_META[activeProject.status].label}
                        </span>
                      )}
                    </div>

                    {showStageLogForm && (
                      <div className="space-y-2 rounded-lg border border-line bg-surface p-2.5 text-ui-caption">
                        <div className="grid gap-2 sm:grid-cols-3">
                          <select value={logStage} onChange={(e) => setLogStage(e.target.value as ResearchProjectStatus)} className="rounded border border-line bg-bg px-2 py-1 text-ink">
                            {activePipeline.map((st) => (
                              <option key={st} value={st}>{PROJECT_STATUS_META[st].label}</option>
                            ))}
                            <option value="paused">暂缓</option>
                            <option value="rejected">拒稿/转投</option>
                          </select>
                          <input
                            type="text"
                            value={logVersion}
                            onChange={(e) => setLogVersion(e.target.value)}
                            placeholder="版本号（如 v0.4 / R1）"
                            className="rounded border border-line bg-bg px-2 py-1 text-ink"
                          />
                          <input
                            type="text"
                            value={logVenue}
                            onChange={(e) => setLogVenue(e.target.value)}
                            placeholder={activeIsPaper ? "期刊（可选更新）" : "资助方（可选更新）"}
                            className="rounded border border-line bg-bg px-2 py-1 text-ink"
                          />
                        </div>
                        <textarea
                          rows={2}
                          value={logNote}
                          onChange={(e) => setLogNote(e.target.value)}
                          placeholder={activeIsPaper ? "粘贴审稿人核心意见、大修返修重点或本版修改摘要…" : "记录函评要点、本子修改摘要或年度考核进展…"}
                          className="w-full rounded border border-line bg-bg px-2.5 py-1.5 text-ink"
                        />
                        <div className="flex justify-end gap-2">
                          <button type="button" onClick={() => setShowStageLogForm(false)} className="rounded border border-line px-2.5 py-1 text-ink-3">取消</button>
                          <button type="button" disabled={busy} onClick={() => void submitStageLog()} className="rounded bg-accent px-3 py-1 font-medium text-white">
                            保存记录
                          </button>
                        </div>
                      </div>
                    )}

                    {(activeProject.stageHistory?.length ?? 0) > 0 && (
                      <details className="pt-1 text-[11px] text-ink-3">
                        <summary className="cursor-pointer font-medium text-ink-2 hover:text-accent">
                          查看版本与{activeIsPaper ? "审稿" : "阶段"}时间轴（{activeProject.stageHistory!.length} 条）
                        </summary>
                        <ul className="mt-2 space-y-1.5 border-l-2 border-line pl-3">
                          {[...activeProject.stageHistory!].reverse().map((h, i) => (
                            <li key={`${h.at}-${i}`} className="space-y-0.5">
                              <div className="flex flex-wrap items-center gap-1.5">
                                <span className="num text-ink-4">{h.at.slice(0, 10)}</span>
                                <span className="rounded bg-surface px-1.5 py-0 font-medium text-ink-2">
                                  {PROJECT_STATUS_META[h.stage]?.label ?? h.stage}
                                </span>
                                {h.version && <span className="mono rounded bg-bg-sunk px-1 py-0 text-ink-4">{h.version}</span>}
                                {h.venue && <span className="text-ink-4">{h.venue}</span>}
                              </div>
                              <p className="whitespace-pre-wrap leading-relaxed text-ink-2">{h.note}</p>
                            </li>
                          ))}
                        </ul>
                      </details>
                    )}
                  </div>

                  {/* Evidence Readiness Checklist Bar */}
                  {activeReadiness && (
                    <div className="flex flex-wrap items-center gap-1.5 rounded-lg bg-bg-sunk/45 px-3 py-2 text-[11px]">
                      <span className="num mr-1 font-semibold text-ink-2">证据完备度 {activeReadiness.scorePct}%</span>
                      {activeReadiness.checks.map((ck) => (
                        <span
                          key={ck.key}
                          className={`rounded-full border px-2 py-0.5 ${
                            ck.passed
                              ? "border-emerald-500/35 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300"
                              : "border-dashed border-line-strong bg-surface text-ink-4"
                          }`}
                        >
                          {ck.passed ? "✓ " : "○ "}{ck.label}
                        </span>
                      ))}
                    </div>
                  )}

                  {/* Multi-source Material Picker (收藏夹 / 剪藏 / 热点) */}
                  {showImportPicker && (
                    <div className="space-y-2.5 rounded-lg border border-accent/25 bg-accent/[0.03] p-3 text-ui-caption">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="inline-flex rounded-full border border-line bg-surface p-0.5">
                          {([
                            ["starred", `收藏夹 (${starred.length})`],
                            ["clips", `剪藏收集箱${pickerClipsLoaded ? ` (${pickerClips.length})` : ""}`],
                            ["hot", `科研热点${pickerHotLoaded ? ` (${pickerHot.length})` : ""}`],
                          ] as const).map(([k, lbl]) => (
                            <button
                              key={k}
                              type="button"
                              onClick={() => setImportTab(k)}
                              className={`rounded-full px-2.5 py-0.5 text-[11px] font-medium transition-colors ${importTab === k ? "bg-ink text-bg" : "text-ink-3 hover:text-ink"}`}
                            >
                              {lbl}
                            </button>
                          ))}
                        </div>
                        <div className="flex flex-wrap items-center gap-1">
                          <span className="text-ink-4">归入为：</span>
                          {PROJECT_ROLE_ORDER.map((r) => (
                            <button
                              key={r}
                              type="button"
                              onClick={() => setImportRole(r)}
                              className={`rounded-full border px-2 py-0.5 text-[11px] ${importRole === r ? activeRoleMeta[r].cls : "border-line bg-surface text-ink-3"}`}
                            >
                              {activeRoleMeta[r]?.label ?? r}
                            </button>
                          ))}
                        </div>
                      </div>

                      {importTab === "starred" && (
                        starred.length === 0 ? (
                          <p className="text-ink-4">收藏夹还是空的。</p>
                        ) : (
                          <ul className="max-h-[240px] space-y-1 overflow-y-auto">
                            {starred.slice(0, 40).map((s) => {
                              const already = activeItems.some((ai) => ai.itemKey === s.id);
                              return (
                                <li key={s.id} className="flex items-center justify-between gap-2 rounded bg-surface px-2.5 py-1.5">
                                  <span className="min-w-0 flex-1 truncate text-ink">{s.title}</span>
                                  <button
                                    type="button"
                                    disabled={busy || already}
                                    onClick={() => void importStarredIntoActive(s)}
                                    className="shrink-0 rounded border border-line px-2 py-0.5 text-ink-2 hover:border-accent hover:text-accent disabled:opacity-45"
                                  >
                                    {already ? "已归入" : `+ ${activeRoleMeta[importRole].label}`}
                                  </button>
                                </li>
                              );
                            })}
                          </ul>
                        )
                      )}

                      {importTab === "clips" && (
                        !pickerClipsLoaded ? (
                          <p className="text-ink-4">正在加载剪藏收集箱…</p>
                        ) : pickerClips.length === 0 ? (
                          <p className="text-ink-4">暂无剪藏记录。</p>
                        ) : (
                          <ul className="max-h-[240px] space-y-1 overflow-y-auto">
                            {pickerClips.map((c) => {
                              const key = `clip:${c.id}`;
                              const already = activeItems.some((ai) => ai.itemKey === key);
                              return (
                                <li key={c.id} className="flex items-center justify-between gap-2 rounded bg-surface px-2.5 py-1.5">
                                  <span className="min-w-0 flex-1 truncate text-ink">{c.title}</span>
                                  <span className="hidden shrink-0 text-[10px] text-ink-4 sm:inline">{c.sourceName || c.kind}</span>
                                  <button
                                    type="button"
                                    disabled={busy || already}
                                    onClick={() => void attachMaterialToActive({
                                      itemKey: key,
                                      itemKind: c.kind,
                                      title: c.title,
                                      url: c.url ?? "/clips",
                                      sourceName: c.sourceName || c.kind,
                                    })}
                                    className="shrink-0 rounded border border-line px-2 py-0.5 text-ink-2 hover:border-accent hover:text-accent disabled:opacity-45"
                                  >
                                    {already ? "已归入" : `+ ${activeRoleMeta[importRole].label}`}
                                  </button>
                                </li>
                              );
                            })}
                          </ul>
                        )
                      )}

                      {importTab === "hot" && (
                        !pickerHotLoaded ? (
                          <p className="text-ink-4">正在加载科研热点…</p>
                        ) : pickerHot.length === 0 ? (
                          <p className="text-ink-4">暂无热点记录。</p>
                        ) : (
                          <ul className="max-h-[240px] space-y-1 overflow-y-auto">
                            {pickerHot.map((h) => {
                              const key = `hot-item:${h.id.replace(/[^A-Za-z0-9._:-]+/g, "").slice(0, 88)}`;
                              const already = activeItems.some((ai) => ai.itemKey === key);
                              return (
                                <li key={h.id} className="flex items-center justify-between gap-2 rounded bg-surface px-2.5 py-1.5">
                                  <span className="min-w-0 flex-1 truncate text-ink">{h.titleZh || h.title}</span>
                                  <span className="hidden shrink-0 text-[10px] text-ink-4 sm:inline">{h.feedName}</span>
                                  <button
                                    type="button"
                                    disabled={busy || already}
                                    onClick={() => void attachMaterialToActive({
                                      itemKey: key,
                                      itemKind: h.contentKind === "paper" || h.contentKind === "preprint" ? "paper" : "hot",
                                      title: h.titleZh || h.title,
                                      url: h.url,
                                      sourceName: h.feedName,
                                    })}
                                    className="shrink-0 rounded border border-line px-2 py-0.5 text-ink-2 hover:border-accent hover:text-accent disabled:opacity-45"
                                  >
                                    {already ? "已归入" : `+ ${activeRoleMeta[importRole].label}`}
                                  </button>
                                </li>
                              );
                            })}
                          </ul>
                        )
                      )}
                    </div>
                  )}

                  {/* Core Thinking Cards / Editor */}
                  {editingProj ? (
                    <div className="space-y-2.5 rounded-lg bg-bg-sunk/40 p-3 text-ui-caption-lg">
                      <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
                        <select value={epStatus} onChange={(e) => setEpStatus(e.target.value as ResearchProjectStatus)} className="rounded-lg border border-line bg-bg px-2 py-1.5 text-ink">
                          {activePipeline.map((st) => (
                            <option key={st} value={st}>{PROJECT_STATUS_META[st].label}</option>
                          ))}
                          <option value="paused">暂缓</option>
                          <option value="rejected">拒稿/转投</option>
                        </select>
                        <input type="text" value={epVenue} onChange={(e) => setEpVenue(e.target.value)} placeholder={activeIsPaper ? "目标期刊" : "资助机构/类型"} className="rounded-lg border border-line bg-bg px-2.5 py-1.5 text-ink" />
                        <input type="text" value={epVersion} onChange={(e) => setEpVersion(e.target.value)} placeholder="当前版本（如 v0.3 / R1）" className="rounded-lg border border-line bg-bg px-2.5 py-1.5 text-ink" />
                        <input type="text" value={epDeadline} onChange={(e) => setEpDeadline(e.target.value)} placeholder="节点/截止日期（如 2027-03-15）" className="rounded-lg border border-line bg-bg px-2.5 py-1.5 text-ink" />
                      </div>
                      <textarea value={epGoal} onChange={(e) => setEpGoal(e.target.value)} rows={2} placeholder="核心科学问题" className="w-full rounded-lg border border-line bg-bg px-2.5 py-1.5 text-ink" />
                      <textarea value={epHyp} onChange={(e) => setEpHyp(e.target.value)} rows={2} placeholder="研究假说" className="w-full rounded-lg border border-line bg-bg px-2.5 py-1.5 text-ink" />
                      <textarea value={epMeth} onChange={(e) => setEpMeth(e.target.value)} rows={2} placeholder="关键方法与技术路线" className="w-full rounded-lg border border-line bg-bg px-2.5 py-1.5 text-ink" />
                      <textarea value={epNotes} onChange={(e) => setEpNotes(e.target.value)} rows={2} placeholder="总体思路备忘" className="w-full rounded-lg border border-line bg-bg px-2.5 py-1.5 text-ink" />
                      <div className="flex justify-end">
                        <button type="button" disabled={busy} onClick={() => void saveProjectEdits()} className="rounded-lg bg-accent px-4 py-1.5 font-medium text-white hover:opacity-90">
                          保存思路
                        </button>
                      </div>
                    </div>
                  ) : (
                    <div className="grid gap-2.5 text-ui-caption-lg md:grid-cols-3">
                      <div className="rounded-lg bg-bg-sunk/50 p-3">
                        <div className="text-ui-caption font-semibold text-ink-3">核心科学问题</div>
                        <p className="mt-1 whitespace-pre-wrap leading-relaxed text-ink-2">{activeProject.scientificGoal || "暂未填写，点右上角「编辑思路」补充。"}</p>
                      </div>
                      <div className="rounded-lg bg-bg-sunk/50 p-3">
                        <div className="text-ui-caption font-semibold text-ink-3">研究假说</div>
                        <p className="mt-1 whitespace-pre-wrap leading-relaxed text-ink-2">{activeProject.hypothesis || "暂未填写。"}</p>
                      </div>
                      <div className="rounded-lg bg-bg-sunk/50 p-3">
                        <div className="text-ui-caption font-semibold text-ink-3">关键方法 / 数据路线</div>
                        <p className="mt-1 whitespace-pre-wrap leading-relaxed text-ink-2">{activeProject.keyMethods || "暂未填写。"}</p>
                      </div>
                    </div>
                  )}

                  <ProjectLiveRadarPanel
                    project={activeProject}
                    roleLabel={activeRoleMeta}
                    defaultRole="evidence"
                    onAttach={attachMaterialToActive}
                    onSaveKeywords={(keywords) =>
                      saveProjectPatchField(
                        { radarConfig: { ...(activeProject.radarConfig ?? {}), keywords } },
                        "已更新课题活体雷达追踪词。",
                      )
                    }
                    onNotify={(m) => setMsg(m)}
                  />
                  </div>
                  )}

                  {/* Sub-tab 3: Actionable Milestones (auto-synced to Home Calendar & WeChat) */}
                  {projSubTab === "milestones" && (
                    <ProjectMilestonesPanel
                      project={activeProject}
                      onSave={(milestones) =>
                        saveProjectPatchField({ milestones }, "已更新子任务里程碑（带日期任务已同步首页科研日历）。")
                      }
                    />
                  )}

                  {/* Sub-tab 4: Point-by-Point Reviewer / NSFC Panel Response Tracker */}
                  {projSubTab === "review" && (
                    <ReviewerResponsePanel
                      project={activeProject}
                      projectItems={activeItems}
                      onSave={(reviewItems) =>
                        saveProjectPatchField({ reviewItems }, "已保存审稿/函评回复进度。")
                      }
                      onAskThinkRebuttal={(commentText) => {
                        setThinkMode("rebuttal");
                        setThinkQuestion(commentText);
                        setThinkError(null);
                        setProjSubTab("think");
                      }}
                      onNotify={(m) => setMsg(m)}
                    />
                  )}

                  {/* Sub-tab 5: Reproducible Methods & Data Ledger */}
                  {projSubTab === "runbook" && (
                    <MethodsDataLedgerPanel
                      project={activeProject}
                      onSave={(runbookEntries) =>
                        saveProjectPatchField({ runbookEntries }, "已保存生信参数与样本数据台账。")
                      }
                      onNotify={(m) => setMsg(m)}
                    />
                  )}

                  {/* Sub-tab 6: Isolated DeepSeek Think Workbench (with persisted history) + Notes */}
                  {projSubTab === "think" && (
                  <div className="space-y-4">
                  {/* Isolated DeepSeek Think Workbench */}
                  <section className="space-y-3 rounded-xl border border-indigo-500/30 bg-indigo-500/[0.03] p-4">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <h3 className="text-ui-body-sm font-semibold text-ink">
                          DeepSeek Think 深度推演台
                        </h3>
                        <p className="text-[11px] text-ink-4">
                          自动整合本项目科学问题、假说、{activeItems.length} 条归入素材（含 10 字段拆解与摘要）与 {activeNotes.length} 条项目笔记；仅手动点击才消耗 Token。
                        </p>
                      </div>
                      <span
                        className={`rounded-full border px-2.5 py-0.5 text-[11px] font-medium ${
                          thinkStatus.isThinkMode
                            ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300"
                            : "border-amber-500/40 bg-amber-500/10 text-amber-800 dark:text-amber-200"
                        }`}
                      >
                        {thinkStatus.isThinkMode
                          ? `✓ 思考模式已启用 · ${thinkStatus.configuredModel}`
                          : `未切思考预设（当前 ${thinkStatus.configuredModel}）`}
                      </span>
                    </div>

                    {!thinkStatus.isThinkMode && (
                      <p className="rounded-lg border border-amber-500/25 bg-surface px-3 py-1.5 text-[11px] text-ink-3">
                        提示：在服务器 <code className="mono">.env</code> 加入 <code className="mono">RESEARCH_THINK_MODEL=deepseek-flash-think</code>（或 <code className="mono">deepseek-reasoner</code> / <code className="mono">deepseek-chat-think</code>）并重启，即可只为本面板开启 DeepSeek 深度思考，全局日常任务仍保持关思考省钱。
                      </p>
                    )}

                    <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 xl:grid-cols-4">
                      {activeThinkModes.map((m) => {
                        const selected = thinkMode === m.key;
                        return (
                          <button
                            key={m.key}
                            type="button"
                            onClick={() => {
                              setThinkMode(m.key);
                              setThinkError(null);
                            }}
                            className={`rounded-lg border px-2.5 py-2 text-left transition-colors ${
                              selected
                                ? "border-indigo-500 bg-indigo-500/10 text-ink"
                                : "border-line bg-surface text-ink-2 hover:border-indigo-400/60"
                            }`}
                          >
                            <div className="text-ui-caption font-semibold">{m.label}</div>
                            <div className="mt-0.5 text-[11px] leading-snug text-ink-4">{m.shortDesc}</div>
                          </button>
                        );
                      })}
                    </div>

                    {(thinkMode === "qa" || thinkMode === "rebuttal") && (
                      <textarea
                        rows={3}
                        value={thinkQuestion}
                        onChange={(e) => setThinkQuestion(e.target.value)}
                        placeholder={thinkMode === "rebuttal" ? "粘贴单条审稿人或函评专家意见，Think 将结合已归入文献起草礼貌且有据的回复策略…" : "输入你的深度追问，例如：结合已归入的文献，如何把 A 文献的分析流程迁移到我手头的物种数据并设计对照？"}
                        className="w-full rounded-lg border border-line bg-surface px-3 py-2 text-ui-caption-lg text-ink placeholder:text-ink-4 focus:border-indigo-500 focus:outline-none"
                      />
                    )}

                    <div className="flex flex-wrap items-center gap-2 text-ui-caption">
                      <button
                        type="button"
                        disabled={thinkBusy || !thinkStatus.enabled}
                        onClick={() => void runDeepThink(false)}
                        className="rounded-lg bg-indigo-600 px-4 py-1.5 font-medium text-white hover:opacity-90 disabled:opacity-50"
                      >
                        {thinkBusy ? "DeepSeek 深度推演中（思考模式约需 20–90 秒）…" : "开始深度推演"}
                      </button>
                      {thinkResult && (
                        <button
                          type="button"
                          disabled={thinkBusy}
                          onClick={() => void runDeepThink(true)}
                          className="rounded-lg border border-line bg-surface px-3 py-1.5 text-ink-2 hover:border-indigo-400 hover:text-ink disabled:opacity-50"
                        >
                          强制重推
                        </button>
                      )}
                      {!thinkStatus.enabled && (
                        <span className="text-rose-600 dark:text-rose-300">未开启 MODEL_CALLS_ENABLED=true</span>
                      )}
                    </div>

                    {thinkError && (
                      <div role="alert" className="rounded-lg border border-rose-400/35 bg-rose-500/[0.06] px-3 py-2 text-ui-caption text-rose-700 dark:text-rose-300">
                        {thinkError}
                      </div>
                    )}

                    {thinkResult && (
                      <div className="space-y-3 rounded-xl border border-line bg-surface p-4">
                        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line-soft pb-2.5 text-ui-caption">
                          <div className="flex flex-wrap items-center gap-2 text-ink-3">
                            <span className="font-semibold text-ink">{thinkResult.title}</span>
                            <span className="num rounded bg-bg-sunk px-1.5 py-0.5 text-[11px]">
                              {thinkResult.modelUsed} · 素材 {thinkResult.paperCount} · 笔记 {thinkResult.noteCount}
                            </span>
                            {(thinkResult.tokensIn > 0 || thinkResult.tokensOut > 0) && (
                              <span className="num text-[11px] text-ink-4">
                                {thinkResult.tokensIn} in / {thinkResult.tokensOut} out tokens
                              </span>
                            )}
                          </div>
                          <div className="flex flex-wrap items-center gap-1.5">
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => void saveThinkAsNote()}
                              className="rounded-md bg-accent px-2.5 py-1 font-medium text-white hover:opacity-90 disabled:opacity-50"
                            >
                              存为本项目笔记
                            </button>
                            <button
                              type="button"
                              onClick={() => void tryCopyText(thinkResult.markdown).then((ok) => setMsg(ok ? "已复制推演结果 Markdown。" : "复制失败。"))}
                              className="rounded-md border border-line px-2 py-1 text-ink-2 hover:border-accent hover:text-accent"
                            >
                              复制 MD
                            </button>
                            <button
                              type="button"
                              onClick={() => downloadTextMarkdown(thinkResult.title, `# ${thinkResult.title}\n\n${thinkResult.markdown}\n`)}
                              className="rounded-md border border-line px-2 py-1 text-ink-2 hover:border-accent hover:text-accent"
                            >
                              下载 .md
                            </button>
                          </div>
                        </div>

                        {thinkResult.reasoning && (
                          <details className="rounded-lg border border-line-soft bg-bg-sunk/40 px-3 py-2 text-ui-caption text-ink-3">
                            <summary className="cursor-pointer font-medium text-ink-2 hover:text-accent">
                              展开模型思考过程（Chain-of-Thought）
                            </summary>
                            <p className="mt-2 whitespace-pre-wrap leading-relaxed text-ink-3">{thinkResult.reasoning}</p>
                          </details>
                        )}

                        <MarkdownPreview content={thinkResult.markdown} variant="article" />
                      </div>
                    )}

                    {(activeProject.radarConfig?.thinkHistory?.length ?? 0) > 0 && (
                      <details className="rounded-lg border border-line-soft bg-surface px-3 py-2 text-ui-caption">
                        <summary className="cursor-pointer font-medium text-ink-2 hover:text-accent">
                          查看本项目历史推演记录（已保存最近 {activeProject.radarConfig!.thinkHistory!.length} 次）
                        </summary>
                        <ul className="mt-2 space-y-1.5">
                          {activeProject.radarConfig!.thinkHistory!.map((h, i) => (
                            <li key={`${h.at}-${i}`} className="flex flex-wrap items-center justify-between gap-2 rounded bg-bg-sunk/40 px-2.5 py-1.5">
                              <span className="min-w-0 flex-1 truncate font-medium text-ink">
                                <span className="num mr-1.5 text-[10px] text-ink-4">{h.at.slice(0, 10)}</span>
                                {h.title}
                              </span>
                              <button
                                type="button"
                                onClick={() => setThinkResult({
                                  ok: true,
                                  mode: h.mode,
                                  projectId: activeProject.id,
                                  projectTitle: activeProject.title,
                                  modelUsed: h.modelUsed,
                                  isThinkModel: true,
                                  title: h.title,
                                  markdown: h.markdown,
                                  tokensIn: h.tokensIn ?? 0,
                                  tokensOut: h.tokensOut ?? 0,
                                  paperCount: activeItems.length,
                                  noteCount: activeNotes.length,
                                })}
                                className="shrink-0 text-accent hover:underline"
                              >
                                回看
                              </button>
                            </li>
                          ))}
                        </ul>
                      </details>
                    )}
                  </section>

                  {/* Inline Project Notes inside think tab */}
                  <div className="space-y-3 border-t border-line-soft pt-4">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <h3 className="text-ui-body-sm font-semibold text-ink">
                        本项目笔记（{activeNotes.length}）
                      </h3>
                      <button
                        type="button"
                        onClick={() => setShowInlineNote((v) => !v)}
                        className="rounded-lg border border-line bg-surface px-2.5 py-1 text-ui-caption font-medium text-ink-2 hover:border-accent hover:text-accent"
                      >
                        {showInlineNote ? "收起编辑框" : "+ 记一条项目笔记"}
                      </button>
                    </div>

                    {showInlineNote && (
                      <div className="space-y-2 rounded-lg border border-line bg-bg-sunk/40 p-3 text-ui-caption-lg">
                        <div className="grid gap-2 sm:grid-cols-[auto_1fr]">
                          <select value={inType} onChange={(e) => setInType(e.target.value as ResearchNoteType)} className="rounded-lg border border-line bg-surface px-2 py-1.5 text-ink">
                            <option value="idea">灵感假说</option>
                            <option value="reading">文献精读</option>
                            <option value="grant">基金思路</option>
                            <option value="experiment">分析/实验</option>
                          </select>
                          <input type="text" value={inTitle} onChange={(e) => setInTitle(e.target.value)} placeholder="笔记标题*" className="rounded-lg border border-line bg-surface px-2.5 py-1.5 text-ink" />
                        </div>
                        <textarea
                          rows={3}
                          value={inContent}
                          onChange={(e) => setInContent(e.target.value)}
                          placeholder="支持 Markdown 与 LaTeX 公式（$...$ / $$...$$）..."
                          className="mono w-full rounded-lg border border-line bg-surface px-2.5 py-1.5 text-[13px] text-ink"
                        />
                        <div className="flex flex-wrap items-center gap-2">
                          <input type="text" value={inTags} onChange={(e) => setInTags(e.target.value)} placeholder="标签（空格或逗号分隔）" className="min-w-[160px] flex-1 rounded-lg border border-line bg-surface px-2.5 py-1 text-ui-caption text-ink" />
                          <button type="button" disabled={busy} onClick={() => void submitNote(activeProject.id)} className="rounded-lg bg-accent px-3.5 py-1 text-ui-caption font-medium text-white">
                            保存到本项目
                          </button>
                        </div>
                      </div>
                    )}

                    {activeNotes.length === 0 ? (
                      <p className="text-ui-caption text-ink-4">暂无绑定到本项目的笔记，可直接点击上方「+ 记一条项目笔记」，或把「DeepSeek 深度推演」结果一键存为笔记。</p>
                    ) : (
                      <ul className="space-y-2.5">
                        {activeNotes.map((n) => renderNoteCard(n, false))}
                      </ul>
                    )}
                  </div>
                  </div>
                  )}

                  {/* Sub-tab 2: Literature Matrix + BibTeX + Direct Add + Role-Grouped Cards */}
                  {projSubTab === "materials" && (
                  <div className="space-y-5">
                  <ProjectMatrixAndBibPanel
                    project={activeProject}
                    roleMeta={activeRoleMeta}
                    onReload={() => reloadWorkspace(activeProject.id)}
                    onNotify={(m) => setMsg(m)}
                    onAttachDirect={attachMaterialToActive}
                  />

                  {/* Role-Grouped Evidence Matrix with inline takeaway editing */}
                  <div className="space-y-3">
                    <div className="flex items-center justify-between">
                      <h3 className="text-ui-body-sm font-semibold text-ink">项目素材清单（按角色归类）</h3>
                      <button type="button" onClick={() => setShowImportPicker(true)} className="text-ui-caption font-medium text-accent hover:underline">
                        + 从收藏/剪藏/热点添加
                      </button>
                    </div>
                    {activeItems.length === 0 ? (
                      <p className="rounded-lg border border-dashed border-line p-5 text-center text-ui-caption-lg text-ink-4">
                        该项目还没有关联文献/素材。点击「+ 导入素材」，或在收藏、剪藏、热点（Google Scholar）、大佬 PI 与推荐页点「+ 归入项目」。
                      </p>
                    ) : (
                      PROJECT_ROLE_ORDER.map((role) => {
                        const group = activeItems.filter((i) => i.role === role);
                        if (group.length === 0) return null;
                        return (
                          <div key={role} className="space-y-1.5">
                            <h4 className="flex items-center gap-2 text-ui-caption-lg font-semibold text-ink">
                              <span className={`rounded-full border px-2 py-0 text-[11px] ${activeRoleMeta[role].cls}`}>
                                {activeRoleMeta[role].label}
                              </span>
                              <span className="num text-ui-caption font-normal text-ink-4">{group.length} 条</span>
                            </h4>
                            <ul className="space-y-1.5">
                              {group.map((it) => {
                                const editingTk = editingTakeawayId === it.id;
                                return (
                                  <li key={it.id} className="space-y-1.5 rounded-lg border border-line-soft bg-bg-sunk/30 px-3 py-2 text-ui-caption-lg">
                                    <div className="flex flex-wrap items-start justify-between gap-2">
                                      <div className="min-w-0 flex-1 space-y-0.5">
                                        {it.url?.startsWith("/") ? (
                                          <Link to={it.url} className="font-medium text-ink hover:text-accent">{it.title}</Link>
                                        ) : it.url ? (
                                          <a href={it.url} target="_blank" rel="noopener noreferrer" className="font-medium text-ink hover:text-accent">{it.title}</a>
                                        ) : (
                                          <span className="font-medium text-ink">{it.title}</span>
                                        )}
                                        <div className="text-[11px] text-ink-4">{it.sourceName ?? it.itemKind}</div>
                                      </div>
                                      <div className="flex shrink-0 items-center gap-1.5 text-[11px]">
                                        <select
                                          value={it.role}
                                          onChange={(e) => void updateItemRole(it.id, e.target.value as ProjectItemRole)}
                                          className="rounded border border-line bg-surface px-1.5 py-0.5 text-ink-2"
                                        >
                                          {PROJECT_ROLE_ORDER.map((r) => (
                                            <option key={r} value={r}>{activeRoleMeta[r].label}</option>
                                          ))}
                                        </select>
                                        <button
                                          type="button"
                                          onClick={() => {
                                            if (editingTk) setEditingTakeawayId(null);
                                            else {
                                              setEditingTakeawayId(it.id);
                                              setTakeawayDraft(it.takeaway ?? "");
                                            }
                                          }}
                                          className="text-ink-3 hover:text-accent"
                                        >
                                          {it.takeaway ? "改用处" : "+ 写用处"}
                                        </button>
                                        <button type="button" onClick={() => void removeItem(it.id)} className="text-ink-4 hover:text-hot">移除</button>
                                      </div>
                                    </div>
                                    {editingTk ? (
                                      <div className="flex flex-wrap gap-1.5 text-ui-caption">
                                        <input
                                          type="text"
                                          value={takeawayDraft}
                                          onChange={(e) => setTakeawayDraft(e.target.value)}
                                          placeholder="写明这篇文献/工具/热点怎么支撑本项目（深度推演会自动读取）..."
                                          className="min-w-[200px] flex-1 rounded border border-line bg-surface px-2.5 py-1 text-ink"
                                        />
                                        <button type="button" disabled={busy} onClick={() => void saveTakeaway(it.id)} className="rounded bg-accent px-2.5 py-1 font-medium text-white">
                                          保存
                                        </button>
                                        <button type="button" onClick={() => setEditingTakeawayId(null)} className="rounded border border-line px-2 py-1 text-ink-3">
                                          取消
                                        </button>
                                      </div>
                                    ) : it.takeaway ? (
                                      <p className="rounded bg-accent/[0.06] px-2 py-1 text-ui-caption text-ink-2">
                                        <span className="font-semibold text-accent">用处：</span>
                                        {it.takeaway}
                                      </p>
                                    ) : null}
                                  </li>
                                );
                              })}
                            </ul>
                          </div>
                        );
                      })
                    )}
                  </div>
                  </div>
                  )}
                </section>
                </>
              )}
            </div>
          </div>
        </div>
      )}

      {/* TAB 2: READING NOTES & IDEAS HUB */}
      {tab === "notes" && (
        <div className="space-y-4">
          <section className="card space-y-2.5 p-4 text-ui-caption-lg">
            <div className="font-semibold text-ink">快速记一条灵感 / 精读笔记 / 基金思路（支持 Markdown &amp; LaTeX 公式）</div>
            <div className="grid gap-2 sm:grid-cols-[auto_1fr_1.4fr]">
              <select value={nType} onChange={(e) => setNType(e.target.value as ResearchNoteType)} className="rounded-lg border border-line bg-bg px-2 py-1.5 text-ink">
                <option value="idea">灵感假说</option>
                <option value="reading">文献精读</option>
                <option value="grant">基金思路</option>
                <option value="experiment">分析/实验</option>
              </select>
              <select value={nProjectId} onChange={(e) => setNProjectId(e.target.value)} className="min-w-0 max-w-full rounded-lg border border-line bg-bg px-2 py-1.5 text-ink">
                <option value="">不绑定特定项目</option>
                {ws.projects.map((p) => (
                  <option key={p.id} value={p.id}>绑定：{p.title}</option>
                ))}
              </select>
              <input type="text" value={nTitle} onChange={(e) => setNTitle(e.target.value)} placeholder="标题*" className="rounded-lg border border-line bg-bg px-2.5 py-1.5 text-ink" />
            </div>
            <textarea value={nContent} onChange={(e) => setNContent(e.target.value)} rows={3} placeholder="写下你的发现、证据边界、方法推导或下一步实验设计（支持 Markdown 表格、代码块与 $...$ 公式）..." className="mono w-full rounded-lg border border-line bg-bg px-2.5 py-1.5 text-[13px] text-ink" />
            <div className="flex flex-wrap items-center gap-2">
              <input type="text" value={nTags} onChange={(e) => setNTags(e.target.value)} placeholder="标签（空格或逗号分隔，如 WGD 性别决定）" className="min-w-[200px] flex-1 rounded-lg border border-line bg-bg px-2.5 py-1 text-ui-caption text-ink" />
              <button type="button" disabled={busy} onClick={() => void submitNote()} className="rounded-lg bg-accent px-4 py-1.5 text-ui-caption font-medium text-white hover:opacity-90 disabled:opacity-50">
                保存笔记
              </button>
            </div>
          </section>

          <div className="flex flex-wrap items-center gap-2 text-ui-caption">
            <select value={noteFilterType} onChange={(e) => setNoteFilterType(e.target.value as "all" | ResearchNoteType)} className="rounded-full border border-line bg-surface px-3 py-1 text-ink-2">
              <option value="all">全部类型</option>
              <option value="idea">灵感假说</option>
              <option value="reading">文献精读</option>
              <option value="grant">基金思路</option>
              <option value="experiment">分析/实验</option>
            </select>
            <select value={noteFilterProj} onChange={(e) => setNoteFilterProj(e.target.value)} className="min-w-0 max-w-full rounded-full border border-line bg-surface px-3 py-1 text-ink-2">
              <option value="all">全部项目</option>
              <option value="__none__">未绑定项目</option>
              {ws.projects.map((p) => (
                <option key={p.id} value={p.id}>{p.title}</option>
              ))}
            </select>
            <input type="search" value={noteSearch} onChange={(e) => setNoteSearch(e.target.value)} placeholder="检索笔记标题、正文或标签..." className="min-w-[180px] flex-1 rounded-full border border-line bg-surface px-3 py-1 text-ink" />
          </div>

          {filteredNotes.length === 0 ? (
            <div className="card p-6 text-center text-ui-caption-lg text-ink-4">暂无符合条件的研究笔记。</div>
          ) : (
            <ul className="space-y-2.5">
              {filteredNotes.map((n) => renderNoteCard(n, true))}
            </ul>
          )}

          {ws.syncedAnnotations.length > 0 && (
            <section className="space-y-2.5 pt-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="text-ui-body-sm font-semibold text-ink">
                  自动汇聚的全站批注 ({filteredSyncedAnnotations.length} / {ws.syncedAnnotations.length})
                </h2>
                <div className="flex flex-wrap items-center gap-2 text-ui-caption">
                  <span className="text-ink-4">转为笔记时默认归入：</span>
                  <select
                    value={promoteTargetProj}
                    onChange={(e) => setPromoteTargetProj(e.target.value)}
                    aria-label="转为笔记的目标项目"
                    className="min-w-0 max-w-full rounded-full border border-line bg-surface px-2.5 py-0.5 text-ink"
                  >
                    <option value="">当前活跃项目（{activeProject?.title ?? "不绑定"}）</option>
                    <option value="__none__">不绑定项目（独立笔记）</option>
                    {ws.projects.map((p) => (
                      <option key={p.id} value={p.id}>{p.title}</option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-1.5 text-ui-caption">
                {([
                  ["all", `全部 (${annCounts.all})`],
                  ["bookmark", `收藏 (${annCounts.bookmark})`],
                  ["feedback", `反馈 (${annCounts.feedback})`],
                  ["hot", `热点 (${annCounts.hot})`],
                  ["clip", `剪藏 (${annCounts.clip})`],
                ] as const).map(([key, label]) => (
                  <button
                    key={key}
                    type="button"
                    onClick={() => setAnnSourceFilter(key)}
                    className={`rounded-full px-2.5 py-1 font-medium transition-colors ${
                      annSourceFilter === key ? "bg-ink text-bg" : "border border-line bg-surface text-ink-2 hover:text-ink"
                    }`}
                  >
                    {label}
                  </button>
                ))}
                <span className="ml-auto text-[11px] text-ink-4">点击批注可原地修改并写回原表</span>
              </div>

              {filteredSyncedAnnotations.length === 0 ? (
                <div className="card p-6 text-center text-ui-caption text-ink-4">当前筛选条件下没有匹配的同步批注。</div>
              ) : (
                <ul className="space-y-2">
                  {filteredSyncedAnnotations.map((ann) => {
                    const sourceBadge =
                      ann.source === "bookmark"
                        ? { text: "收藏批注", cls: "bg-indigo-500/12 text-indigo-700 dark:text-indigo-300" }
                        : ann.source === "feedback"
                          ? { text: `反馈批注${ann.label ? ` · ${ann.label}` : ""}`, cls: "bg-emerald-500/12 text-emerald-700 dark:text-emerald-300" }
                          : ann.source === "hot"
                            ? { text: `热点批注${ann.label ? ` · ${ann.label}` : ""}`, cls: "bg-amber-500/15 text-amber-700 dark:text-amber-300" }
                            : { text: "剪藏批注", cls: "bg-sky-500/12 text-sky-700 dark:text-sky-300" };
                    const targetLink =
                      ann.source === "clip"
                        ? "/clips"
                        : ann.source === "hot"
                          ? "/hot"
                          : (!ann.articleId.startsWith("pi-work:") && !ann.articleId.startsWith("hot-item:") && !ann.articleId.startsWith("clip:"))
                            ? `/items/${ann.articleId}`
                            : null;
                    return (
                      <li key={ann.key} className="card space-y-1.5 p-3.5 text-ui-caption-lg">
                        <div className="flex flex-wrap items-center gap-2 text-ui-caption">
                          <span className={`rounded px-1.5 py-0.5 font-medium ${sourceBadge.cls}`}>
                            {sourceBadge.text}
                          </span>
                          {targetLink ? (
                            <Link to={targetLink} className="font-medium text-ink hover:text-accent">{ann.title}</Link>
                          ) : (
                            <span className="font-medium text-ink">{ann.title}</span>
                          )}
                          {ann.url && /^https?:\/\//.test(ann.url) && (
                            <a href={ann.url} target="_blank" rel="noopener noreferrer" className="text-ink-4 hover:text-accent">
                              原文 ↗
                            </a>
                          )}
                          <span className="num text-[11px] text-ink-4">{ann.updatedAt.slice(0, 10)}</span>
                          <span className="ml-auto flex items-center gap-1.5">
                            <QuickNotePopover
                              note={ann.note}
                              triggerLabel="编辑批注"
                              onSave={(nextNote) => updateSyncedAnnotationInPlace(ann, nextNote)}
                            />
                            <button
                              type="button"
                              onClick={() => void promoteAnnotationToNote(ann)}
                              className="rounded-full border border-line bg-bg px-2.5 py-0.5 text-[11px] font-medium text-ink-2 hover:border-accent hover:text-accent"
                            >
                              转为项目笔记
                            </button>
                          </span>
                        </div>
                        <QuickNotePopover
                          note={ann.note}
                          align="left"
                          onSave={(nextNote) => updateSyncedAnnotationInPlace(ann, nextNote)}
                        >
                          <p className="rounded bg-bg-sunk/55 px-2.5 py-1.5 text-ink-2 transition-colors hover:ring-1 hover:ring-accent/40">
                            {ann.note}
                          </p>
                        </QuickNotePopover>
                        {ann.tags.length > 0 && (
                          <div className="flex flex-wrap gap-1">
                            {ann.tags.map((tg) => (
                              <span key={tg} className="chip text-[10px]">#{tg}</span>
                            ))}
                          </div>
                        )}
                      </li>
                    );
                  })}
                </ul>
              )}
            </section>
          )}
        </div>
      )}

      {/* TAB 3: UPGRADED 2-COL SMART RECOMMENDATIONS */}
      {tab === "recommend" && (
        <div className="space-y-4">
          <nav className="flex gap-2 overflow-x-auto pb-0.5 sm:flex-wrap sm:pb-0">
            {STRATEGY_TABS.map((st) => {
              const active = data.strategy === st.key;
              const count = st.key === "all" ? totalRecommend : data.counts[st.key];
              return (
                <Link
                  key={st.key}
                  to={st.key === "all" ? "/my-research?tab=recommend" : `/my-research?tab=recommend&strategy=${st.key}`}
                  className={`shrink-0 rounded-full px-3 py-1.5 text-ui-caption-lg font-medium transition-colors ${
                    active ? "bg-ink text-bg" : "border border-line bg-surface text-ink-2 hover:text-ink"
                  }`}
                >
                  {st.label}
                  <span className="num ml-1.5 opacity-70">{count}</span>
                </Link>
              );
            })}
          </nav>

          {data.crossLinks.length > 0 && (
            <section className="rounded-xl border border-emerald-500/25 bg-emerald-500/5 p-4">
              <div className="mb-2 flex items-center justify-between gap-2">
                <h2 className="text-ui-body-sm font-semibold text-emerald-800 dark:text-emerald-200">
                  新数据 × 论文 跨物种比较机会（{data.crossLinks.length}）
                </h2>
                <Link to="/datasets" className="text-ui-caption text-emerald-700 hover:underline dark:text-emerald-300">
                  全部数据资源 →
                </Link>
              </div>
              <div className="grid gap-2 md:grid-cols-2">
                {data.crossLinks.map((cl) => (
                  <div key={`${cl.datasetId}-${cl.matchedPaperId}`} className="rounded-lg border border-emerald-500/20 bg-surface p-3 text-ui-caption">
                    <div className="font-medium text-ink">
                      <a href={cl.datasetUrl} target="_blank" rel="noopener noreferrer" className="hover:text-accent">
                        [{cl.repository}] {cl.accession ?? cl.organism ?? "新数据集"}：{cl.datasetTitle.slice(0, 60)}
                      </a>
                    </div>
                    <div className="mt-1 text-ink-3">
                      关联论文：
                      <Link to={`/items/${cl.matchedPaperId}`} className="text-accent hover:underline">
                        {cl.matchedPaperTitle.slice(0, 56)}
                      </Link>
                    </div>
                    <p className="mt-1 text-ink-2">{cl.opportunityNote}</p>
                  </div>
                ))}
              </div>
            </section>
          )}

          {recItems.length === 0 ? (
            <div className="card p-8 text-center text-ui-label text-ink-3">
              暂无匹配的推荐条目。等待 worker 采集并执行 `evobio.sync` 任务后会自动填充。
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
              {recItems.map((item, idx) => {
                const meta = STRATEGY_META[item.strategy];
                const isStar = starredIds.has(item.articleId);
                return (
                  <article key={item.articleId} className="card flex h-full min-w-0 flex-col p-4 transition-colors hover:border-line-strong">
                    <div className="flex flex-wrap items-center gap-1.5 text-ui-caption">
                      <span className={`rounded-full px-2 py-0.5 font-medium ${meta.badge}`}>{meta.label}</span>
                      {item.isPreprint && (
                        <span className="rounded-full bg-amber-500/15 px-2 py-0.5 font-medium text-amber-700 dark:text-amber-300">预印本</span>
                      )}
                      {item.hasInsights && (
                        <span className="rounded-full bg-accent/10 px-2 py-0.5 text-accent">已拆解</span>
                      )}
                      {item.feedbackLabel && FEEDBACK_BADGE[item.feedbackLabel] && (
                        <span className={`rounded-full px-2 py-0.5 font-medium ${FEEDBACK_BADGE[item.feedbackLabel]!.cls}`}>
                          {FEEDBACK_BADGE[item.feedbackLabel]!.label}
                        </span>
                      )}
                      <span className="num ml-auto text-ink-3">
                        科学 <strong className="text-ink">{item.scientificScore ?? "—"}</strong> · 相关 <strong className="text-accent">{item.relevanceScore}</strong>
                      </span>
                    </div>

                    <div className="flex-1 pb-2.5 pt-2">
                      <div className="text-[11px] text-ink-4">
                        {item.journal ?? item.sourceName}
                        {item.publishedAt ? ` · ${item.publishedAt.slice(0, 10)}` : ""}
                      </div>
                      <h2 className="mt-1 line-clamp-2 text-ui-body-plus font-semibold leading-snug text-ink">
                        <Link to={`/items/${item.articleId}`} className="hover:text-accent">
                          {item.title}
                        </Link>
                      </h2>
                      {item.summary && <p className="mt-1.5 line-clamp-2 text-ui-label leading-relaxed text-ink-2">{item.summary}</p>}
                      {item.crossDomainBridge && (
                        <p className="mt-1.5 line-clamp-1 text-ui-caption font-medium text-amber-700 dark:text-amber-300">
                          跨界桥接：{item.crossDomainBridge}
                        </p>
                      )}
                      {item.connectionNote && (
                        <p className="mt-1.5 line-clamp-2 rounded-lg bg-bg-sunk/60 px-2.5 py-1.5 text-ui-caption leading-relaxed text-ink-2">
                          {item.connectionNote}
                        </p>
                      )}
                      {item.matchedTopics.length > 0 && (
                        <div className="mt-2 flex flex-wrap gap-1">
                          {item.matchedTopics.slice(0, 4).map((topic) => (
                            <span key={topic} className="chip">#{topic}</span>
                          ))}
                        </div>
                      )}
                    </div>

                    <footer className="mt-auto flex flex-wrap items-center gap-1 border-t border-line-soft pt-2 text-[11px]">
                      {QUICK_FB_OPTIONS.map((opt) => (
                        <button
                          key={opt.key}
                          type="button"
                          onClick={() => sendRecFeedback(item, opt.key)}
                          className={`rounded px-1.5 py-0.5 transition-colors ${
                            item.feedbackLabel === opt.key ? opt.activeCls : "text-ink-4 hover:bg-bg-sunk hover:text-ink-2"
                          }`}
                        >
                          {opt.label}
                        </button>
                      ))}
                      <button
                        type="button"
                        onClick={() => setPreviewIdx(idx)}
                        className="rounded px-1.5 py-0.5 font-medium text-accent hover:bg-accent/10"
                      >
                        预览
                      </button>
                      <span className="ml-auto flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => toggleRecStar(item)}
                          className={`inline-flex shrink-0 items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-medium transition-colors ${
                            isStar
                              ? "border-accent/40 bg-accent/15 text-accent"
                              : "border-line bg-bg text-ink-3 hover:border-accent hover:text-accent"
                          }`}
                        >
                          <IconBookmark size={11} filled={isStar} />
                          {isStar ? "已收藏" : "收藏"}
                        </button>
                        <ProjectAttachButton
                          itemKey={item.articleId}
                          itemKind="paper"
                          title={item.title}
                          url={`/items/${item.articleId}`}
                          sourceName={item.journal ?? item.sourceName}
                        />
                      </span>
                    </footer>
                  </article>
                );
              })}
            </div>
          )}

          <UrlPaginationBar
            page={data.page}
            pageSize={RECOMMEND_PAGE_SIZE}
            total={data.total ?? totalRecommend}
            buildPageHref={(p) => {
              const qs = new URLSearchParams({ tab: "recommend" });
              if (data.strategy !== "all") qs.set("strategy", data.strategy);
              if (p > 1) qs.set("page", String(p));
              return `/my-research?${qs.toString()}`;
            }}
          />

          <QuickPeekDrawer
            item={previewSummaryItem}
            onClose={() => setPreviewIdx(null)}
            hasPrev={previewIdx !== null && previewIdx > 0}
            hasNext={previewIdx !== null && previewIdx < recItems.length - 1}
            onPrev={() => setPreviewIdx((i) => (i !== null && i > 0 ? i - 1 : i))}
            onNext={() => setPreviewIdx((i) => (i !== null && i < recItems.length - 1 ? i + 1 : i))}
            onArchived={(archivedItem, label) => {
              setRecItems((prev) => prev.map((x) => (x.articleId === archivedItem.id ? { ...x, feedbackLabel: label } : x)));
            }}
          />
        </div>
      )}
    </div>
  );
}
