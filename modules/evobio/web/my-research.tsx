// EvoBioRadar V9.0 「我的研究工作台」:
// Tab 1: Projects & Grants (custom NSFC/paper/direction boards, role-grouped materials, 0-token .md dossier export)
// Tab 2: Reading Notes & Ideas Hub (standalone notes + auto-aggregated sitewide bookmark & feedback annotations)
// Tab 3: Smart Recommendations & Cross-Species Opportunities (existing 5-strategy feed with + 归入项目)
import { useMemo, useState } from "react";
import { useLoaderData } from "react-router";
import { apiGet, clientReusePage } from "@aihot/web/lib/api.server";
import { invalidatePageReuse, pageReuse } from "@aihot/web/lib/page-reuse";
import { Link } from "@aihot/web/lib/link";
import { L } from "@aihot/web/lib/i18n";
import { copyText } from "@aihot/web/lib/clipboard";
import { useStarred } from "@aihot/web/lib/local-state";
import { PhoneBar } from "@aihot/web/components/shell/PhoneBar";
import {
  invalidateProjectChoicesCache,
  ProjectAttachButton,
} from "@aihot/web/components/ui/ProjectAttachButton";
import type { Screen } from "@aihot/web/components/shell/screens";
import type {
  CrossSpeciesOpportunity,
  MyResearchResponse,
  ProjectItemRole,
  RelevanceStrategy,
  ResearchNoteItem,
  ResearchNoteType,
  ResearchProjectKind,
  ResearchProjectStatus,
  ResearchProjectSummary,
  WorkspaceOverviewResponse,
} from "../shared/types";
import {
  NOTE_TYPE_META,
  PROJECT_KIND_META,
  PROJECT_ROLE_META,
  PROJECT_ROLE_ORDER,
  PROJECT_STATUS_META,
} from "../backend/workspace-math";

export const handle: Screen = { tab: "me", name: L("我的研究", "My Research") };
export { pageHeaders as headers } from "@aihot/web/lib/api.server";

const EMPTY_WORKSPACE: WorkspaceOverviewResponse = {
  projects: [],
  items: [],
  notes: [],
  syncedAnnotations: [],
  diskBackupPath: ".data/workspace/evobio-workspace.json",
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

const STRATEGY_TABS: Array<{ key: RelevanceStrategy | "all"; label: string }> = [
  { key: "all", label: "全部推荐" },
  { key: "focus", label: "重点推荐" },
  { key: "method", label: "方法必读" },
  { key: "cross_disciplinary", label: "跨界启发" },
  { key: "frontier", label: "前沿必读" },
  { key: "data_resource", label: "数据资源" },
];

import { UrlPaginationBar } from "./PaginationBar";

const RECOMMEND_PAGE_SIZE = 30;

export const { clientLoader, shouldRevalidate } = pageReuse<typeof loader>();

export async function loader({ request }: { request: Request }) {
  const url = new URL(request.url);
  const strategy = url.searchParams.get("strategy") || "all";
  const page = Math.max(1, Number(url.searchParams.get("page") || "1") || 1);
  const offset = (page - 1) * RECOMMEND_PAGE_SIZE;
  const rawTab = url.searchParams.get("tab");
  const initialTab: "projects" | "notes" | "recommend" =
    rawTab === "notes" || rawTab === "recommend" || rawTab === "projects"
      ? rawTab
      : url.searchParams.has("strategy")
        ? "recommend"
        : "projects";

  const [data, crossRes, workspace] = await Promise.all([
    apiGet<MyResearchResponse>(`/api/site/evobio/my-research?strategy=${encodeURIComponent(strategy)}&limit=${RECOMMEND_PAGE_SIZE}&offset=${offset}`, {
      signal: request.signal,
    }),
    apiGet<{ items: CrossSpeciesOpportunity[] }>("/api/site/evobio/cross-links?limit=6", { signal: request.signal }).catch(() => ({ items: [] as CrossSpeciesOpportunity[] })),
    apiGet<WorkspaceOverviewResponse>("/api/site/evobio/workspace", { signal: request.signal }).catch(() => EMPTY_WORKSPACE),
  ]);
  return clientReusePage(30, { ...data, crossLinks: crossRes.items ?? [], workspace, initialTab, page });
}

export function meta() {
  return [{ title: "我的研究工作台 · EvoBioRadar" }];
}

export default function MyResearchPage() {
  const data = useLoaderData<typeof loader>();
  const starred = useStarred();
  const [tab, setTab] = useState<"projects" | "notes" | "recommend">(data.initialTab);
  const [ws, setWs] = useState<WorkspaceOverviewResponse>(data.workspace);
  const [activeProjId, setActiveProjId] = useState<string | null>(data.workspace.projects[0]?.id ?? null);
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // Create project form
  const [showNewProj, setShowNewProj] = useState(false);
  const [pTitle, setPTitle] = useState("");
  const [pKind, setPKind] = useState<ResearchProjectKind>("grant");
  const [pStatus, setPStatus] = useState<ResearchProjectStatus>("drafting");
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
  const [epStatus, setEpStatus] = useState<ResearchProjectStatus>("active");

  // Import from local starred
  const [showStarImport, setShowStarImport] = useState(false);
  const [importRole, setImportRole] = useState<ProjectItemRole>("evidence");

  // Standalone notes
  const [nType, setNType] = useState<ResearchNoteType>("idea");
  const [nProjectId, setNProjectId] = useState<string>("");
  const [nTitle, setNTitle] = useState("");
  const [nContent, setNContent] = useState("");
  const [nTags, setNTags] = useState("");
  const [noteFilterType, setNoteFilterType] = useState<"all" | ResearchNoteType>("all");
  const [noteFilterProj, setNoteFilterProj] = useState<string>("all");
  const [noteSearch, setNoteSearch] = useState("");

  const totalRecommend = data.counts.focus + data.counts.method + data.counts.cross_disciplinary + data.counts.frontier + data.counts.data_resource;

  const reloadWorkspace = async (selectId?: string | null) => {
    invalidatePageReuse("/my-research");
    const res = await fetch("/api/site/evobio/workspace", { headers: { Accept: "application/json" } });
    if (!res.ok) return;
    const json = (await res.json()) as WorkspaceOverviewResponse;
    setWs(json);
    invalidateProjectChoicesCache();
    if (selectId !== undefined) setActiveProjId(selectId);
    else if (!activeProjId && json.projects[0]) setActiveProjId(json.projects[0].id);
  };

  const activeProject = useMemo(
    () => ws.projects.find((p) => p.id === activeProjId) ?? ws.projects[0] ?? null,
    [ws.projects, activeProjId],
  );
  const activeItems = useMemo(
    () => (activeProject ? ws.items.filter((i) => i.projectId === activeProject.id) : []),
    [ws.items, activeProject],
  );
  const activeNotes = useMemo(
    () => (activeProject ? ws.notes.filter((n) => n.projectId === activeProject.id) : []),
    [ws.notes, activeProject],
  );

  const openProjectEditor = (p: ResearchProjectSummary) => {
    setEpGoal(p.scientificGoal ?? "");
    setEpHyp(p.hypothesis ?? "");
    setEpMeth(p.keyMethods ?? "");
    setEpNotes(p.notes ?? "");
    setEpDeadline(p.deadline ?? "");
    setEpStatus(p.status);
    setEditingProj(true);
  };

  const applyTemplate = (kind: "ongoing_grant" | "nsfc" | "paper") => {
    setShowNewProj(true);
    if (kind === "ongoing_grant") {
      setPTitle("在研基金：...");
      setPKind("ongoing_grant");
      setPStatus("active");
      setPDeadline("中期/结题：2028-12");
      setPGoal("考核指标与年度研究任务（例：完成目标物种高质量单倍型基因组与关键时期性腺单细胞图谱解析）");
      setPHypothesis("核心科学问题进展与阶段性验证结论...");
      setPMethods("当前推进的分析流程、已产出数据与待补充实验/对比物种...");
    } else if (kind === "nsfc") {
      setPTitle("2027 国自然项目：...");
      setPKind("grant");
      setPStatus("drafting");
      setPDeadline("2027-03-15");
      setPGoal("待凝练的核心科学问题（例：全基因组复制后 LORe/AORe 区域重复基因的表达分化如何参与性别决定网络重塑？）");
      setPHypothesis("可检验的关键科学假说...");
      setPMethods("T2T 单倍型组装 + 跨物种比较共线性 + 性腺单细胞转录组 + ATAC-seq");
    } else {
      setPTitle("在研论文：...");
      setPKind("paper");
      setPStatus("active");
      setPDeadline("");
      setPGoal("本研究要回答的关键演化问题...");
      setPHypothesis("");
      setPMethods("");
    }
  };

  const createProject = async () => {
    if (!pTitle.trim()) {
      setMsg("请填写项目或基金标题。");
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
      setPGoal("");
      setPHypothesis("");
      setPMethods("");
      setPNotes("");
      setPDeadline("");
      setShowNewProj(false);
      await reloadWorkspace(out.id ?? null);
      setMsg("已创建项目/基金工作台（同步写入本地数据库与磁盘 JSON 备份）。");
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
        setMsg("已保存项目思路更新。");
      }
    } finally {
      setBusy(false);
    }
  };

  const removeProject = async (id: string) => {
    setBusy(true);
    try {
      const res = await fetch(`/api/site/evobio/workspace/projects/${encodeURIComponent(id)}`, { method: "DELETE" });
      if (res.ok) {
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
      const blob = new Blob([out.markdown], { type: "text/markdown;charset=utf-8" });
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = out.filename;
      a.click();
      URL.revokeObjectURL(a.href);
      setMsg(`已导出 ${out.filename}（零 Token）。`);
    } else {
      const ok = await copyText(out.markdown);
      setMsg(ok ? "已复制项目/基金立项大纲 Markdown（零 Token）。" : "复制失败，请检查剪贴板权限。");
    }
  };

  const importStarredIntoActive = async (item: { id: string; title: string; sourceName: string; summary?: string | null }) => {
    if (!activeProject) return;
    setBusy(true);
    try {
      const urlMatch = /原文：(https?:\/\/\S+)/.exec(item.summary ?? "");
      const url = item.id.startsWith("pi-work:") && item.id.slice(8).startsWith("10.")
        ? `https://doi.org/${item.id.slice(8)}`
        : urlMatch
          ? urlMatch[1]!
          : `/items/${item.id}`;
      const res = await fetch(`/api/site/evobio/workspace/projects/${encodeURIComponent(activeProject.id)}/items`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          itemKey: item.id,
          itemKind: item.id.startsWith("hot-item:") ? "hot" : item.id.startsWith("pi-work:") ? "pi_work" : "paper",
          title: item.title,
          url,
          sourceName: item.sourceName,
          role: importRole,
        }),
      });
      if (res.ok) {
        await reloadWorkspace(activeProject.id);
        setMsg(`已将《${item.title.slice(0, 42)}》归入「${PROJECT_ROLE_META[importRole].label}」。`);
      }
    } finally {
      setBusy(false);
    }
  };

  const updateItemRole = async (itemId: string, role: ProjectItemRole) => {
    await fetch(`/api/site/evobio/workspace/items/${encodeURIComponent(itemId)}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ role }),
    });
    await reloadWorkspace(activeProject?.id ?? null);
  };

  const removeItem = async (itemId: string) => {
    await fetch(`/api/site/evobio/workspace/items/${encodeURIComponent(itemId)}`, { method: "DELETE" });
    await reloadWorkspace(activeProject?.id ?? null);
  };

  const submitNote = async () => {
    if (!nTitle.trim() || !nContent.trim()) {
      setMsg("请填写笔记标题和内容。");
      return;
    }
    setBusy(true);
    try {
      const tags = nTags.split(/[,，\s]+/).map((s) => s.trim().replace(/^#/, "")).filter(Boolean);
      const res = await fetch("/api/site/evobio/workspace/notes", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          projectId: nProjectId || null,
          noteType: nType,
          title: nTitle.trim(),
          content: nContent.trim(),
          tags,
        }),
      });
      if (res.ok) {
        setNTitle("");
        setNContent("");
        setNTags("");
        await reloadWorkspace(activeProjId);
        setMsg("已保存研究笔记（自动备份到本地磁盘 JSON）。");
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
    const res = await fetch("/api/site/evobio/workspace/notes", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        projectId: activeProject?.id ?? null,
        articleId: ann.articleId,
        articleTitle: ann.title,
        noteType: "reading",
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

  return (
    <div className="space-y-4 pb-12">
      <PhoneBar back={{ to: "/more", label: L("我的", "Me") }} title="我的研究" />
      <header className="pt-2">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h1 data-page-title="" className="text-ui-heading-lg font-semibold text-ink">
            我的研究工作台
          </h1>
          <div className="flex flex-wrap gap-3 text-ui-caption-lg font-medium">
            <Link to="/console?tab=synthesis" className="text-accent hover:underline">
              AI 选题合成器 →
            </Link>
            <Link to="/starred" className="text-ink-2 hover:text-accent hover:underline">
              收藏看板 →
            </Link>
          </div>
        </div>
        <p className="mt-1 text-ui-label text-ink-3">
          零 Token 本地服务端存储（<strong>不依赖浏览器缓存</strong>：Mac mini PostgreSQL + <code className="mono text-ui-caption">{ws.diskBackupPath}</code> 自动镜像双备份，换浏览器或清缓存零丢失）。
        </p>
      </header>

      <nav className="flex flex-wrap gap-2 border-b border-line-soft pb-2.5 text-ui-caption-lg">
        {([
          ["projects", `项目与基金 (${ws.projects.length})`],
          ["notes", `笔记与灵感 (${ws.notes.length + ws.syncedAnnotations.length})`],
          ["recommend", `智能推荐 (${totalRecommend})`],
        ] as const).map(([key, label]) => (
          <button
            key={key}
            type="button"
            onClick={() => setTab(key)}
            className={`rounded-full px-3.5 py-1.5 font-medium transition-colors ${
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

      {/* TAB 1: PROJECTS & GRANTS */}
      {tab === "projects" && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center gap-2 text-ui-caption">
            <button
              type="button"
              onClick={() => setShowNewProj((v) => !v)}
              className="rounded-lg bg-accent px-3 py-1.5 font-medium text-white hover:opacity-90"
            >
              {showNewProj ? "收起新建表单" : "+ 新建项目 / 基金"}
            </button>
            <button
              type="button"
              onClick={() => applyTemplate("ongoing_grant")}
              className="rounded-lg border border-violet-400/40 bg-violet-500/10 px-3 py-1.5 font-medium text-violet-700 hover:bg-violet-500/15 dark:text-violet-300"
            >
              + 在研基金模板
            </button>
            <button
              type="button"
              onClick={() => applyTemplate("nsfc")}
              className="rounded-lg border border-line bg-surface px-3 py-1.5 font-medium text-ink-2 hover:border-accent hover:text-accent"
            >
              + 基金申报模板
            </button>
            <button
              type="button"
              onClick={() => applyTemplate("paper")}
              className="rounded-lg border border-line bg-surface px-3 py-1.5 font-medium text-ink-2 hover:border-accent hover:text-accent"
            >
              + 在研论文模板
            </button>
          </div>

          {showNewProj && (
            <section className="card space-y-3 p-4 text-ui-caption-lg">
              <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-[1.6fr_auto_auto_auto]">
                <input type="text" value={pTitle} onChange={(e) => setPTitle(e.target.value)} placeholder="项目/基金标题*（如 2027 国自然：鲑科 WGD 与性别决定）" className="rounded-lg border border-line bg-bg px-2.5 py-1.5 text-ink" />
                <select value={pKind} onChange={(e) => setPKind(e.target.value as ResearchProjectKind)} className="rounded-lg border border-line bg-bg px-2 py-1.5 text-ink">
                  <option value="ongoing_grant">在研基金/项目</option>
                  <option value="grant">基金申报</option>
                  <option value="paper">在研论文</option>
                  <option value="direction">长期方向</option>
                  <option value="idea">探索构想</option>
                </select>
                <select value={pStatus} onChange={(e) => setPStatus(e.target.value as ResearchProjectStatus)} className="rounded-lg border border-line bg-bg px-2 py-1.5 text-ink">
                  <option value="drafting">撰写/凝练</option>
                  <option value="active">推进中</option>
                  <option value="paused">暂缓</option>
                  <option value="completed">已结题/发表</option>
                </select>
                <input type="text" value={pDeadline} onChange={(e) => setPDeadline(e.target.value)} placeholder="截止/节点（如 2027-03）" className="rounded-lg border border-line bg-bg px-2.5 py-1.5 text-ink" />
              </div>
              <textarea value={pGoal} onChange={(e) => setPGoal(e.target.value)} rows={2} placeholder="核心科学问题：本项目试图解决什么问题？" className="w-full rounded-lg border border-line bg-bg px-2.5 py-1.5 text-ink" />
              <div className="grid gap-2 md:grid-cols-2">
                <textarea value={pHypothesis} onChange={(e) => setPHypothesis(e.target.value)} rows={2} placeholder="关键假说（选填）" className="w-full rounded-lg border border-line bg-bg px-2.5 py-1.5 text-ink" />
                <textarea value={pMethods} onChange={(e) => setPMethods(e.target.value)} rows={2} placeholder="拟用方法 / 数据路线（选填）" className="w-full rounded-lg border border-line bg-bg px-2.5 py-1.5 text-ink" />
              </div>
              <div className="flex justify-end gap-2">
                <button type="button" onClick={() => setShowNewProj(false)} className="rounded-lg border border-line px-3 py-1.5 text-ink-3">取消</button>
                <button type="button" disabled={busy} onClick={() => void createProject()} className="rounded-lg bg-ink px-4 py-1.5 font-medium text-bg hover:opacity-90 disabled:opacity-50">创建项目</button>
              </div>
            </section>
          )}

          {ws.projects.length === 0 ? (
            <div className="rounded-card border border-dashed border-line-strong p-8 text-center text-ui-label text-ink-3">
              还没有创建任何研究项目或基金申报池。点击上方「+ 国自然基金模板」即可 10 秒建起你的第一个工作台，然后就能在收藏、热点（Google Scholar）、大佬 PI 和论文详情页一键「+ 归入项目」。
            </div>
          ) : (
            <div className="grid gap-3 md:grid-cols-2 lg:grid-cols-3">
              {ws.projects.map((p) => {
                const active = activeProject?.id === p.id;
                return (
                  <button
                    key={p.id}
                    type="button"
                    onClick={() => {
                      setActiveProjId(p.id);
                      setEditingProj(false);
                    }}
                    className={`card flex flex-col gap-2 p-3.5 text-left transition-colors hover:border-accent ${active ? "border-accent ring-1 ring-accent/30 bg-accent/[0.03]" : ""}`}
                  >
                    <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                      <span className={`rounded-full border px-2 py-0 font-medium ${PROJECT_KIND_META[p.kind].badge}`}>
                        {PROJECT_KIND_META[p.kind].label}
                      </span>
                      <span className="rounded-full bg-bg-sunk px-2 py-0 text-ink-3">{PROJECT_STATUS_META[p.status].label}</span>
                      {p.deadline && <span className="num ml-auto text-ink-4">{p.deadline}</span>}
                    </div>
                    <div className="text-ui-body-sm font-semibold leading-snug text-ink">{p.title}</div>
                    {p.scientificGoal && <p className="line-clamp-2 text-ui-caption text-ink-3">{p.scientificGoal}</p>}
                    <div className="num mt-auto flex flex-wrap gap-2 border-t border-line-soft pt-2 text-[11px] text-ink-4">
                      <span>素材 {p.itemCount}</span>
                      <span>笔记 {p.noteCount}</span>
                      {p.roleCounts.evidence > 0 && <span>依据 {p.roleCounts.evidence}</span>}
                      {p.roleCounts.method > 0 && <span>方法 {p.roleCounts.method}</span>}
                    </div>
                  </button>
                );
              })}
            </div>
          )}

          {activeProject && (
            <section className="card space-y-4 border-accent/35 p-4 lg:p-5">
              <div className="flex flex-wrap items-start justify-between gap-3 border-b border-line-soft pb-3">
                <div className="space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className={`rounded-full border px-2 py-0.5 text-ui-caption font-medium ${PROJECT_KIND_META[activeProject.kind].badge}`}>
                      {PROJECT_KIND_META[activeProject.kind].label}
                    </span>
                    <h2 className="text-ui-heading-sm font-semibold text-ink">{activeProject.title}</h2>
                  </div>
                  <div className="num text-ui-caption text-ink-4">
                    状态：{PROJECT_STATUS_META[activeProject.status].label}
                    {activeProject.deadline ? ` · 节点：${activeProject.deadline}` : ""}
                    {` · 素材 ${activeItems.length} 条 · 笔记 ${activeNotes.length} 条`}
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-2 text-ui-caption">
                  <button type="button" onClick={() => void handleExportProject(false)} className="rounded-lg border border-line bg-bg px-2.5 py-1 text-ink-2 hover:border-accent hover:text-accent">
                    复制立项大纲 (.md)
                  </button>
                  <button type="button" onClick={() => void handleExportProject(true)} className="rounded-lg border border-line bg-bg px-2.5 py-1 text-ink-2 hover:border-accent hover:text-accent">
                    下载素材包 (.md)
                  </button>
                  <button type="button" onClick={() => setShowStarImport((v) => !v)} className="rounded-lg border border-accent/40 bg-accent/10 px-2.5 py-1 font-medium text-accent">
                    {showStarImport ? "收起收藏导入" : "+ 从收藏导入"}
                  </button>
                  <button type="button" onClick={() => (editingProj ? setEditingProj(false) : openProjectEditor(activeProject))} className="rounded-lg border border-line px-2.5 py-1 text-ink-2 hover:text-ink">
                    {editingProj ? "取消编辑" : "编辑思路"}
                  </button>
                  <button type="button" onClick={() => void removeProject(activeProject.id)} className="px-1 text-ink-4 hover:text-hot">
                    删除
                  </button>
                </div>
              </div>

              {editingProj ? (
                <div className="space-y-2.5 rounded-lg bg-bg-sunk/40 p-3 text-ui-caption-lg">
                  <div className="grid gap-2 sm:grid-cols-2">
                    <select value={epStatus} onChange={(e) => setEpStatus(e.target.value as ResearchProjectStatus)} className="rounded-lg border border-line bg-bg px-2 py-1.5 text-ink">
                      <option value="drafting">撰写/凝练</option>
                      <option value="active">推进中</option>
                      <option value="paused">暂缓</option>
                      <option value="completed">已结题/发表</option>
                    </select>
                    <input type="text" value={epDeadline} onChange={(e) => setEpDeadline(e.target.value)} placeholder="节点/截止日期" className="rounded-lg border border-line bg-bg px-2.5 py-1.5 text-ink" />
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
                <div className="grid gap-2.5 md:grid-cols-3 text-ui-caption-lg">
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

              {showStarImport && (
                <div className="space-y-2 rounded-lg border border-accent/25 bg-accent/[0.03] p-3 text-ui-caption">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-semibold text-ink">从本地收藏夹一键归入（共 {starred.length} 条）</span>
                    <div className="flex flex-wrap items-center gap-1">
                      <span className="text-ink-4">归入为：</span>
                      {PROJECT_ROLE_ORDER.map((r) => (
                        <button
                          key={r}
                          type="button"
                          onClick={() => setImportRole(r)}
                          className={`rounded-full border px-2 py-0.5 text-[11px] ${importRole === r ? PROJECT_ROLE_META[r].cls : "border-line bg-surface text-ink-3"}`}
                        >
                          {PROJECT_ROLE_META[r].label}
                        </button>
                      ))}
                    </div>
                  </div>
                  {starred.length === 0 ? (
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
                              {already ? "已归入" : `+ ${PROJECT_ROLE_META[importRole].label}`}
                            </button>
                          </li>
                        );
                      })}
                    </ul>
                  )}
                </div>
              )}

              <div className="space-y-3">
                {activeItems.length === 0 ? (
                  <p className="rounded-lg border border-dashed border-line p-5 text-center text-ui-caption-lg text-ink-4">
                    该项目还没有关联文献/素材。你可以点上方「+ 从收藏导入」，或在热点（Google Scholar）、大佬 PI、收藏和论文详情页点「+ 归入项目」。
                  </p>
                ) : (
                  PROJECT_ROLE_ORDER.map((role) => {
                    const group = activeItems.filter((i) => i.role === role);
                    if (group.length === 0) return null;
                    return (
                      <div key={role} className="space-y-1.5">
                        <h3 className="flex items-center gap-2 text-ui-caption-lg font-semibold text-ink">
                          <span className={`rounded-full border px-2 py-0 text-[11px] ${PROJECT_ROLE_META[role].cls}`}>
                            {PROJECT_ROLE_META[role].label}
                          </span>
                          <span className="num text-ui-caption font-normal text-ink-4">{group.length} 条</span>
                        </h3>
                        <ul className="space-y-1.5">
                          {group.map((it) => (
                            <li key={it.id} className="flex flex-wrap items-start justify-between gap-2 rounded-lg border border-line-soft bg-bg-sunk/30 px-3 py-2 text-ui-caption-lg">
                              <div className="min-w-0 flex-1 space-y-0.5">
                                {it.url?.startsWith("/") ? (
                                  <Link to={it.url} className="font-medium text-ink hover:text-accent">{it.title}</Link>
                                ) : it.url ? (
                                  <a href={it.url} target="_blank" rel="noopener noreferrer" className="font-medium text-ink hover:text-accent">{it.title}</a>
                                ) : (
                                  <span className="font-medium text-ink">{it.title}</span>
                                )}
                                <div className="text-[11px] text-ink-4">{it.sourceName ?? it.itemKind}</div>
                                {it.takeaway && <p className="text-ui-caption text-ink-2">用处：{it.takeaway}</p>}
                              </div>
                              <div className="flex shrink-0 items-center gap-1.5 text-[11px]">
                                <select
                                  value={it.role}
                                  onChange={(e) => void updateItemRole(it.id, e.target.value as ProjectItemRole)}
                                  className="rounded border border-line bg-surface px-1.5 py-0.5 text-ink-2"
                                >
                                  {PROJECT_ROLE_ORDER.map((r) => (
                                    <option key={r} value={r}>{PROJECT_ROLE_META[r].label}</option>
                                  ))}
                                </select>
                                <button type="button" onClick={() => void removeItem(it.id)} className="text-ink-4 hover:text-hot">移除</button>
                              </div>
                            </li>
                          ))}
                        </ul>
                      </div>
                    );
                  })
                )}
              </div>
            </section>
          )}
        </div>
      )}

      {/* TAB 2: READING NOTES & IDEAS HUB */}
      {tab === "notes" && (
        <div className="space-y-4">
          <section className="card space-y-2.5 p-4 text-ui-caption-lg">
            <div className="font-semibold text-ink">快速记一条灵感 / 精读笔记 / 基金思路</div>
            <div className="grid gap-2 sm:grid-cols-[auto_1fr_1.4fr]">
              <select value={nType} onChange={(e) => setNType(e.target.value as ResearchNoteType)} className="rounded-lg border border-line bg-bg px-2 py-1.5 text-ink">
                <option value="idea">灵感假说</option>
                <option value="reading">文献精读</option>
                <option value="grant">基金思路</option>
                <option value="experiment">分析/实验</option>
              </select>
              <select value={nProjectId} onChange={(e) => setNProjectId(e.target.value)} className="rounded-lg border border-line bg-bg px-2 py-1.5 text-ink">
                <option value="">不绑定特定项目</option>
                {ws.projects.map((p) => (
                  <option key={p.id} value={p.id}>绑定：{p.title}</option>
                ))}
              </select>
              <input type="text" value={nTitle} onChange={(e) => setNTitle(e.target.value)} placeholder="标题*" className="rounded-lg border border-line bg-bg px-2.5 py-1.5 text-ink" />
            </div>
            <textarea value={nContent} onChange={(e) => setNContent(e.target.value)} rows={3} placeholder="写下你的发现、证据边界、与银鲑/虹鳟/WGD 研究的关联，或下一步实验设计..." className="w-full rounded-lg border border-line bg-bg px-2.5 py-1.5 text-ink" />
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
            <select value={noteFilterProj} onChange={(e) => setNoteFilterProj(e.target.value)} className="rounded-full border border-line bg-surface px-3 py-1 text-ink-2">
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
              {filteredNotes.map((n) => (
                <li key={n.id} className={`card space-y-2 p-4 ${n.pinned ? "border-amber-400/50 bg-amber-500/[0.02]" : ""}`}>
                  <div className="flex flex-wrap items-center gap-2 text-ui-caption">
                    <span className={`rounded-full border px-2 py-0 font-medium ${NOTE_TYPE_META[n.noteType].cls}`}>
                      {NOTE_TYPE_META[n.noteType].label}
                    </span>
                    {n.projectId && projectNameById.get(n.projectId) && (
                      <span className="rounded-full bg-bg-sunk px-2 py-0 text-ink-2">{projectNameById.get(n.projectId)}</span>
                    )}
                    {n.pinned && <span className="text-amber-600 dark:text-amber-300">置顶</span>}
                    <span className="num ml-auto text-ink-4">{n.updatedAt.slice(0, 10)}</span>
                    <button type="button" onClick={() => void togglePinNote(n)} className="text-ink-4 hover:text-accent">
                      {n.pinned ? "取消置顶" : "置顶"}
                    </button>
                    <button type="button" onClick={() => void deleteNote(n.id)} className="text-ink-4 hover:text-hot">删除</button>
                  </div>
                  <h3 className="text-ui-body-sm font-semibold text-ink">{n.title}</h3>
                  <p className="whitespace-pre-wrap text-ui-caption-lg leading-relaxed text-ink-2">{n.content}</p>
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
                </li>
              ))}
            </ul>
          )}

          {ws.syncedAnnotations.length > 0 && (
            <section className="space-y-2.5 pt-2">
              <div className="flex items-baseline justify-between">
                <h2 className="text-ui-body-sm font-semibold text-ink">
                  自动汇聚的全站论文批注 ({ws.syncedAnnotations.length})
                </h2>
                <span className="text-ui-caption text-ink-4">来自收藏夹与阅读反馈中的文字批注</span>
              </div>
              <ul className="space-y-2">
                {ws.syncedAnnotations.map((ann) => (
                  <li key={ann.key} className="card space-y-1.5 p-3.5 text-ui-caption-lg">
                    <div className="flex flex-wrap items-center gap-2 text-ui-caption">
                      <span className="rounded bg-bg-sunk px-1.5 py-0.5 text-ink-3">
                        {ann.source === "bookmark" ? "收藏批注" : `反馈批注${ann.label ? ` · ${ann.label}` : ""}`}
                      </span>
                      {ann.articleId.startsWith("pi-work:") || ann.articleId.startsWith("hot-item:") ? (
                        <span className="font-medium text-ink">{ann.title}</span>
                      ) : (
                        <Link to={`/items/${ann.articleId}`} className="font-medium text-ink hover:text-accent">{ann.title}</Link>
                      )}
                      <button
                        type="button"
                        onClick={() => void promoteAnnotationToNote(ann)}
                        className="ml-auto rounded border border-line px-2 py-0.5 text-ink-2 hover:border-accent hover:text-accent"
                      >
                        转为项目笔记
                      </button>
                    </div>
                    <p className="rounded bg-bg-sunk/50 px-2.5 py-1.5 text-ink-2">{ann.note}</p>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </div>
      )}

      {/* TAB 3: SMART RECOMMENDATIONS */}
      {tab === "recommend" && (
        <div className="space-y-4">
          <nav className="flex flex-wrap gap-2">
            {STRATEGY_TABS.map((st) => {
              const active = data.strategy === st.key;
              const count = st.key === "all" ? totalRecommend : data.counts[st.key];
              return (
                <Link
                  key={st.key}
                  to={st.key === "all" ? "/my-research?tab=recommend" : `/my-research?tab=recommend&strategy=${st.key}`}
                  className={`rounded-full px-3 py-1.5 text-ui-caption-lg font-medium transition-colors ${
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

          {data.items.length === 0 ? (
            <div className="card p-8 text-center text-ui-label text-ink-3">
              暂无匹配的推荐条目。等待 worker 采集并执行 `evobio.sync` 任务后会自动填充。
            </div>
          ) : (
            <div className="space-y-3">
              {data.items.map((item) => {
                const meta = STRATEGY_META[item.strategy];
                return (
                  <article key={item.articleId} className="card p-4 transition-colors hover:border-line-strong">
                    <div className="flex flex-wrap items-center gap-2 text-ui-caption-md">
                      <span className={`rounded-full px-2 py-0.5 font-medium ${meta.badge}`}>{meta.label}</span>
                      {item.isPreprint && (
                        <span className="rounded-full bg-amber-500/15 px-2 py-0.5 font-medium text-amber-700 dark:text-amber-300">预印本</span>
                      )}
                      {item.hasInsights && (
                        <span className="rounded-full bg-accent/10 px-2 py-0.5 text-accent">已拆解思路</span>
                      )}
                      {item.feedbackLabel && FEEDBACK_BADGE[item.feedbackLabel] && (
                        <span className={`rounded-full px-2 py-0.5 font-medium ${FEEDBACK_BADGE[item.feedbackLabel]!.cls}`}>
                          {FEEDBACK_BADGE[item.feedbackLabel]!.label}
                        </span>
                      )}
                      <span className="num text-ink-3">
                        科学价值 <strong className="text-ink">{item.scientificScore ?? "—"}</strong>
                      </span>
                      <span className="num text-ink-3">
                        个人相关 <strong className="text-ink">{item.relevanceScore}</strong>
                      </span>
                      <span className="text-ink-4">
                        {item.journal ?? item.sourceName}
                        {item.publishedAt ? ` · ${item.publishedAt.slice(0, 10)}` : ""}
                      </span>
                      <span className="ml-auto">
                        <ProjectAttachButton
                          itemKey={item.articleId}
                          itemKind="paper"
                          title={item.title}
                          url={`/items/${item.articleId}`}
                          sourceName={item.journal ?? item.sourceName}
                        />
                      </span>
                    </div>

                    <h2 className="mt-2 text-ui-body-plus font-semibold leading-snug text-ink">
                      <Link to={`/items/${item.articleId}`} className="hover:text-accent">
                        {item.title}
                      </Link>
                    </h2>

                    {item.summary && <p className="mt-1.5 line-clamp-2 text-ui-label leading-relaxed text-ink-2">{item.summary}</p>}

                    {item.crossDomainBridge && (
                      <p className="mt-2 text-ui-caption-lg font-medium text-amber-700 dark:text-amber-300">
                        跨界桥接：{item.crossDomainBridge}
                      </p>
                    )}

                    {item.connectionNote && (
                      <p className="mt-1.5 rounded-lg bg-bg-sunk px-3 py-2 text-ui-caption-lg leading-relaxed text-ink-2">
                        {item.connectionNote}
                      </p>
                    )}

                    {item.matchedTopics.length > 0 && (
                      <div className="mt-2.5 flex flex-wrap gap-1.5">
                        {item.matchedTopics.map((topic) => (
                          <span key={topic} className="chip">
                            #{topic}
                          </span>
                        ))}
                      </div>
                    )}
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
        </div>
      )}
    </div>
  );
}
