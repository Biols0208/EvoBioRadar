import { useEffect, useState } from "react";
import { Link } from "@aihot/web/lib/link";
import { copyText } from "@aihot/web/lib/clipboard";
import { clearArchivedFeedbackId, patchCachedFeedbackLabel, patchCachedFeedbackNote } from "@aihot/web/lib/scholarly-badges";
import { invalidatePageReuse } from "@aihot/web/lib/page-reuse";
import { SafeThumb } from "@aihot/web/components/ui/ScholarlyMicroCharts";
import { ProjectAttachButton } from "@aihot/web/components/ui/ProjectAttachButton";
import { MarkdownPreview } from "./MarkdownPreview";
import type {
  FeedbackLabel,
  FocalLabDomain,
  ItemIntelligenceResponse,
  MatchedPiBadge,
  ResearchInsights,
  ResearchNoteItem,
  ResearchNoteType,
} from "../shared/types";
import { buildBibtexEntry, buildMarkdownNote, makeCiteKey, type CitationInput } from "../shared/citation";
import { extractCorrespondingAuthorName } from "../shared/labs-id";
import { NOTE_TYPE_META } from "../backend/workspace-math";

export function InsightLogicChain({
  insights,
  compact = false,
  onSelectStep,
}: {
  insights: ResearchInsights;
  compact?: boolean;
  onSelectStep?: () => void;
}) {
  const steps = [
    {
      num: "01",
      title: "科学问题",
      badge: "问题",
      cls: "border-sky-500/30 bg-sky-500/[0.05]",
      badgeCls: "bg-sky-500/15 text-sky-700 dark:text-sky-300",
      text: insights.coreQuestion || insights.theoryBackground,
    },
    {
      num: "02",
      title: "假说设计",
      badge: "设计",
      cls: "border-indigo-500/30 bg-indigo-500/[0.05]",
      badgeCls: "bg-indigo-500/15 text-indigo-700 dark:text-indigo-300",
      text: insights.keyHypothesis || insights.studyDesign,
    },
    {
      num: "03",
      title: "实证发现",
      badge: "实证",
      cls: "border-emerald-500/30 bg-emerald-500/[0.05]",
      badgeCls: "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300",
      text: insights.coreFindings || insights.innovation,
    },
    {
      num: "04",
      title: "证据边界",
      badge: "边界",
      cls: "border-amber-500/30 bg-amber-500/[0.05]",
      badgeCls: "bg-amber-500/15 text-amber-700 dark:text-amber-300",
      text: insights.evidenceBoundary || insights.limitations,
    },
    {
      num: "05",
      title: "迁移启发",
      badge: "迁移",
      cls: "border-accent/35 bg-accent/[0.05]",
      badgeCls: "bg-accent/15 text-accent",
      text: insights.methodTransfer || insights.openQuestions,
    },
  ].filter((s) => Boolean(s.text && s.text.trim()));

  if (steps.length < 2) return null;

  return (
    <div className={compact ? "grid grid-cols-2 gap-1.5 sm:grid-cols-5" : "grid gap-2 md:grid-cols-5"} aria-label="科研逻辑链图">
      {steps.map((step, idx) => (
        <button
          key={step.num}
          type="button"
          onClick={onSelectStep}
          className={`relative flex flex-col gap-1 rounded-lg border p-2 text-left transition-colors hover:border-accent ${step.cls}`}
          title={`${step.title}：${step.text}`}
        >
          <div className="flex items-center justify-between gap-1 text-[11px]">
            <span className="num font-semibold text-ink-3">{step.num} {step.title}</span>
            <span className={`rounded px-1 py-0 text-[10px] font-medium ${step.badgeCls}`}>{step.badge}</span>
          </div>
          <p className={`${compact ? "line-clamp-2 text-[11px]" : "line-clamp-3 text-ui-caption"} leading-snug text-ink-2`}>
            {step.text}
          </p>
          {idx < steps.length - 1 && (
            <span className="pointer-events-none hidden text-ink-4 md:block md:absolute md:-right-2 md:top-1/2 md:-translate-y-1/2 md:text-xs" aria-hidden="true">
              ›
            </span>
          )}
        </button>
      ))}
    </div>
  );
}

const STRATEGY_LABEL: Record<string, string> = {
  focus: "重点推荐",
  method: "方法必读",
  cross_disciplinary: "跨界启发",
  frontier: "前沿必读",
  data_resource: "数据资源",
  general: "一般相关",
};

const VERSION_LABEL: Record<string, string> = {
  preprint_and_published: "预印本 + 正式发表",
  preprint_only: "预印本（未经同行评审）",
  published: "正式发表",
  software_release: "软件版本更新",
  community: "学术社区动态",
};

const TREND_STATUS_LABEL: Record<string, string> = {
  surging: "快速增长",
  emerging: "潜在新兴",
  growing: "持续增长",
  single_lab_spike: "单一团队集中",
  stable: "相对稳定",
  cooling: "热度回落",
  low_base: "积累中",
};

const FEEDBACK_OPTIONS: Array<{ key: FeedbackLabel; label: string; activeCls: string }> = [
  { key: "must_read", label: "必读收藏", activeCls: "bg-rose-500/15 text-rose-700 border-rose-500/40 dark:text-rose-300" },
  { key: "useful", label: "有用", activeCls: "bg-emerald-500/15 text-emerald-700 border-emerald-500/40 dark:text-emerald-300" },
  { key: "neutral", label: "一般", activeCls: "bg-blue-500/15 text-blue-700 border-blue-500/40 dark:text-blue-300" },
  { key: "noise", label: "噪声误判", activeCls: "bg-slate-500/20 text-slate-700 border-slate-500/40 dark:text-slate-300" },
];

export interface ItemArticleContext {
  title: string;
  originalTitle?: string | null;
  summary?: string | null;
  reason?: string | null;
  sourceName?: string;
  author?: string | null;
  publishedAt?: string | null;
  url?: string | null;
}

export function ItemIntelligencePanel({ data, article }: { data: ItemIntelligenceResponse; article?: ItemArticleContext }) {
  const { metadata, relevance, insights, software, dataResources, topics, enrichment, feedback } = data;
  const [fbLabel, setFbLabel] = useState<FeedbackLabel | null>(feedback?.label ?? null);
  const [fbNote, setFbNote] = useState<string>(feedback?.note ?? data.bookmarkNote ?? "");
  const [showNoteMeta, setShowNoteMeta] = useState(false);
  const [matchedPis, setMatchedPis] = useState<MatchedPiBadge[]>(data.matchedPis ?? []);
  const [showFollowPi, setShowFollowPi] = useState(false);
  const [followPiName, setFollowPiName] = useState(() => extractCorrespondingAuthorName(article?.author) ?? "");
  const [followPiInst, setFollowPiInst] = useState(data.enrichment?.institutionName ?? "");
  const [followPiDomain, setFollowPiDomain] = useState<FocalLabDomain>("wgd_fish");
  const [followPiBusy, setFollowPiBusy] = useState(false);
  const [followPiMsg, setFollowPiMsg] = useState<string | null>(null);
  const [fbSaving, setFbSaving] = useState(false);
  const [fbMsg, setFbMsg] = useState<string | null>(null);
  const [exportMsg, setExportMsg] = useState<string | null>(null);
  const [localInsights, setLocalInsights] = useState(insights);
  const [showAllInsights, setShowAllInsights] = useState(false);
  const [genBusy, setGenBusy] = useState(false);
  const [genMsg, setGenMsg] = useState<string | null>(null);

  // Free-form reading notes & ideas persisted in local PostgreSQL + JSON mirror
  const [articleNotes, setArticleNotes] = useState<ResearchNoteItem[]>(data.notes ?? []);
  const [projectChoices, setProjectChoices] = useState<Array<{ id: string; title: string }>>([]);
  const [noteType, setNoteType] = useState<ResearchNoteType>("reading");
  const [noteProjectId, setNoteProjectId] = useState("");
  const [noteTitle, setNoteTitle] = useState("");
  const [noteContent, setNoteContent] = useState("");
  const [noteTags, setNoteTags] = useState("");
  const [noteBusy, setNoteBusy] = useState(false);
  const [noteMsg, setNoteMsg] = useState<string | null>(null);
  const [editingNoteId, setEditingNoteId] = useState<string | null>(null);
  const [editNoteType, setEditNoteType] = useState<ResearchNoteType>("reading");
  const [editNoteProjectId, setEditNoteProjectId] = useState("");
  const [editNoteTitle, setEditNoteTitle] = useState("");
  const [editNoteContent, setEditNoteContent] = useState("");

  useEffect(() => {
    setArticleNotes(data.notes ?? []);
    setMatchedPis(data.matchedPis ?? []);
    setShowFollowPi(false);
    setFollowPiMsg(null);
    setFollowPiName(extractCorrespondingAuthorName(article?.author) ?? "");
    setFollowPiInst(data.enrichment?.institutionName ?? "");
  }, [data.articleId, data.notes, data.matchedPis]);

  const submitFollowPi = async () => {
    if (!followPiName.trim() || !followPiInst.trim()) {
      setFollowPiMsg("请填写 PI 姓名和所在机构。");
      return;
    }
    setFollowPiBusy(true);
    setFollowPiMsg(null);
    try {
      const res = await fetch("/api/site/evobio/labs", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          piName: followPiName.trim(),
          institution: followPiInst.trim(),
          country: enrichment?.institutionCountry ?? null,
          domain: followPiDomain,
          orcid: enrichment?.correspondingOrcid ?? null,
          institutionRor: enrichment?.institutionRor ?? null,
          relevanceToMe: `从精读论文《${citationInput.title.slice(0, 60)}》一键关注`,
        }),
      });
      if (!res.ok) {
        setFollowPiMsg(`关注失败（HTTP ${res.status}）`);
        return;
      }
      const created = (await res.json()) as { slug: string; synced: boolean };
      setMatchedPis((prev) => [
        ...prev.filter((p) => p.slug !== created.slug),
        { slug: created.slug, piName: followPiName.trim(), institution: followPiInst.trim() },
      ]);
      invalidatePageReuse("/labs");
      setShowFollowPi(false);
      setFollowPiMsg(created.synced ? "已关注并完成 OpenAlex 脉络同步。" : "已关注，后续将自动同步最新发文。");
    } catch {
      setFollowPiMsg("网络异常，请重试。");
    } finally {
      setFollowPiBusy(false);
    }
  };

  useEffect(() => {
    let cancelled = false;
    fetch("/api/site/evobio/workspace/projects", { headers: { Accept: "application/json" } })
      .then((res) => (res.ok ? res.json() : null))
      .then((json: { items?: Array<{ id: string; title: string }> } | null) => {
        if (!cancelled && json && Array.isArray(json.items)) setProjectChoices(json.items);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  const refreshArticleNotes = async () => {
    const res = await fetch(`/api/site/evobio/items/${encodeURIComponent(data.articleId)}`, {
      headers: { Accept: "application/json" },
    });
    if (!res.ok) return;
    const json = (await res.json()) as ItemIntelligenceResponse;
    if (Array.isArray(json.notes)) setArticleNotes(json.notes);
  };

  const saveNewNote = async () => {
    const content = noteContent.trim();
    if (!content) {
      setNoteMsg("请先输入笔记或想法内容。");
      return;
    }
    setNoteBusy(true);
    setNoteMsg(null);
    try {
      const title = noteTitle.trim() || `精读笔记：${citationInput.title.slice(0, 48)}`;
      const tags = noteTags.split(/[,，]/).map((s) => s.trim().replace(/^#+/, "")).filter(Boolean).slice(0, 10);
      const res = await fetch("/api/site/evobio/workspace/notes", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          projectId: noteProjectId || null,
          articleId: data.articleId,
          articleTitle: citationInput.title.slice(0, 240),
          noteType,
          title: title.slice(0, 160),
          content: content.slice(0, 8000),
          tags,
        }),
      });
      if (!res.ok) {
        setNoteMsg(`保存失败（HTTP ${res.status}）`);
        return;
      }
      setNoteTitle("");
      setNoteContent("");
      setNoteTags("");
      setShowNoteMeta(false);
      invalidatePageReuse(["/my-research", "/starred"]);
      await refreshArticleNotes();
      setNoteMsg("已保存到本地数据库与磁盘 JSON 镜像，并同步至「我的研究 → 笔记与灵感」。");
    } catch {
      setNoteMsg("网络异常，保存失败。");
    } finally {
      setNoteBusy(false);
    }
  };

  const startEditNote = (n: ResearchNoteItem) => {
    setEditingNoteId(n.id);
    setEditNoteType(n.noteType);
    setEditNoteProjectId(n.projectId ?? "");
    setEditNoteTitle(n.title);
    setEditNoteContent(n.content);
  };

  const saveEditNote = async (id: string) => {
    if (!editNoteContent.trim()) return;
    setNoteBusy(true);
    setNoteMsg(null);
    try {
      const res = await fetch(`/api/site/evobio/workspace/notes/${encodeURIComponent(id)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          noteType: editNoteType,
          projectId: editNoteProjectId || null,
          title: editNoteTitle.trim() || "精读笔记",
          content: editNoteContent.trim().slice(0, 8000),
        }),
      });
      if (res.ok) {
        setEditingNoteId(null);
        await refreshArticleNotes();
        setNoteMsg("已更新笔记。");
      }
    } finally {
      setNoteBusy(false);
    }
  };

  const togglePinArticleNote = async (n: ResearchNoteItem) => {
    await fetch(`/api/site/evobio/workspace/notes/${encodeURIComponent(n.id)}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ pinned: !n.pinned }),
    });
    await refreshArticleNotes();
  };

  const deleteArticleNote = async (id: string) => {
    await fetch(`/api/site/evobio/workspace/notes/${encodeURIComponent(id)}`, { method: "DELETE" });
    await refreshArticleNotes();
  };

  const generateInsightsNow = async () => {
    setGenBusy(true);
    setGenMsg(null);
    try {
      const res = await fetch(`/api/site/evobio/items/${encodeURIComponent(data.articleId)}/insights`, { method: "POST" });
      const json = (await res.json()) as { ok: boolean; insights?: typeof insights; error?: string };
      if (!res.ok || !json.ok || !json.insights) {
        setGenMsg(json.error ?? `生成失败（HTTP ${res.status}）`);
        return;
      }
      setLocalInsights(json.insights);
      setGenMsg("已按需生成 10 字段创新思路拆解。");
    } catch {
      setGenMsg("网络异常，请稍后重试。");
    } finally {
      setGenBusy(false);
    }
  };

  const citationInput: CitationInput = {
    id: data.articleId,
    title: article?.title || metadata?.linkedTitle || data.articleId,
    originalTitle: article?.originalTitle ?? null,
    summary: article?.summary ?? null,
    reason: article?.reason ?? null,
    sourceName: article?.sourceName ?? "",
    journal: metadata?.journal ?? null,
    author: article?.author ?? null,
    publishedAt: metadata?.onlineDate ?? metadata?.preprintDate ?? article?.publishedAt ?? null,
    url: article?.url ?? (metadata?.doi ? `https://doi.org/${metadata.doi}` : null),
    doi: metadata?.doi ?? null,
    isPreprint: metadata?.isPreprint ?? false,
    versionStatus: metadata?.versionStatus ?? null,
    scientificScore: relevance?.scientificScore ?? null,
    relevanceScore: relevance?.relevanceScore ?? null,
    strategy: relevance?.strategy ?? null,
    matchedTopics: relevance?.matchedTopics ?? [],
    repoUrls: software.map((s) => (s.repo ? `https://github.com/${s.repo}` : s.homepage)).filter((u): u is string => Boolean(u)),
    dataResources: dataResources.map((d) => ({ repository: d.repository, accession: d.accession, url: d.url })),
    insights: localInsights ? (localInsights as unknown as Record<string, unknown>) : null,
  };

  const handleCopyBibtex = async () => {
    const ok = await copyText(buildBibtexEntry(citationInput));
    setExportMsg(ok ? "已复制 BibTeX 引用" : "复制失败，请检查剪贴板权限");
  };

  const handleCopyMarkdown = async () => {
    const ok = await copyText(buildMarkdownNote(citationInput));
    setExportMsg(ok ? "已复制 Obsidian / Markdown 文献笔记" : "复制失败，请检查剪贴板权限");
  };

  const handleDownloadMarkdown = () => {
    const md = buildMarkdownNote(citationInput);
    const key = makeCiteKey(citationInput);
    const blob = new Blob([md], { type: "text/markdown;charset=utf-8" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `${key}.md`;
    a.click();
    URL.revokeObjectURL(a.href);
    setExportMsg(`已下载 ${key}.md`);
  };

  const saveNoteOnly = async () => {
    setFbSaving(true);
    setFbMsg(null);
    const cleaned = fbNote.trim() || null;
    try {
      const res = await fetch(`/api/site/evobio/items/${encodeURIComponent(data.articleId)}/note`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ note: cleaned }),
      });
      if (!res.ok) {
        setFbMsg(`保存失败（HTTP ${res.status}）`);
        return;
      }
      patchCachedFeedbackNote(data.articleId, cleaned);
      invalidatePageReuse(["/starred", "/my-research"]);
      setFbMsg(cleaned ? "批注已保存并同步至收藏与工作台。" : "已清空批注。");
    } catch {
      setFbMsg("网络异常，请稍后重试。");
    } finally {
      setFbSaving(false);
    }
  };

  const saveFeedback = async (nextLabel: FeedbackLabel) => {
    setFbSaving(true);
    setFbMsg(null);
    try {
      const res = await fetch("/api/site/evobio/feedback", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ articleId: data.articleId, label: nextLabel, note: fbNote.trim() || null }),
      });
      if (!res.ok) {
        setFbMsg(`保存失败（HTTP ${res.status}）`);
        return;
      }
      setFbLabel(nextLabel);
      patchCachedFeedbackLabel(data.articleId, nextLabel, fbNote.trim() || null);
      invalidatePageReuse(["/starred", "/my-research"]);
      setFbMsg("已保存标注，将用于 SelectBench 阈值与权重校准。");
    } catch {
      setFbMsg("网络异常，请稍后重试。");
    } finally {
      setFbSaving(false);
    }
  };

  const clearFeedback = async () => {
    setFbSaving(true);
    setFbMsg(null);
    try {
      const res = await fetch(`/api/site/evobio/feedback/${encodeURIComponent(data.articleId)}`, { method: "DELETE" });
      if (!res.ok) {
        setFbMsg(`清除失败（HTTP ${res.status}）`);
        return;
      }
      setFbLabel(null);
      setFbNote("");
      clearArchivedFeedbackId(data.articleId);
      setFbMsg("已清除阅读标注。");
    } catch {
      setFbMsg("网络异常，请稍后重试。");
    } finally {
      setFbSaving(false);
    }
  };
  const insightRows = localInsights
    ? ([
        ["核心科学问题", localInsights.coreQuestion],
        ["理论背景", localInsights.theoryBackground],
        ["关键假设", localInsights.keyHypothesis],
        ["研究设计", localInsights.studyDesign],
        ["核心发现", localInsights.coreFindings],
        ["创新之处", localInsights.innovation],
        ["证据边界", localInsights.evidenceBoundary],
        ["潜在局限", localInsights.limitations],
        ["方法迁移", localInsights.methodTransfer],
        ["后续问题", localInsights.openQuestions],
      ] as Array<[string, string]>).filter(([, v]) => Boolean(v && v.trim()))
    : [];
  const HIGHLIGHT_LABELS = new Set(["核心科学问题", "创新之处", "证据边界", "方法迁移"]);
  const primaryInsightRows = insightRows.filter(([label]) => HIGHLIGHT_LABELS.has(label));
  const extraInsightRows = insightRows.filter(([label]) => !HIGHLIGHT_LABELS.has(label));

  return (
    <section className="mt-7 space-y-4 rounded-xl border border-line bg-surface p-4 lg:p-5">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line-soft pb-3">
        <div className="text-ui-body-sm font-semibold text-ink">科研情报与研究思路</div>
        {metadata && (
          <div className="flex flex-wrap items-center gap-2 text-ui-caption">
            <span className={`rounded-full px-2 py-0.5 font-medium ${metadata.isPreprint && metadata.versionStatus !== "preprint_and_published" ? "bg-amber-500/15 text-amber-700 dark:text-amber-300" : "bg-bg-sunk text-ink-2"}`}>
              {VERSION_LABEL[metadata.versionStatus] ?? metadata.versionStatus}
            </span>
            {metadata.doi && <span className="mono text-ink-4">DOI: {metadata.doi}</span>}
          </div>
        )}
      </div>

      <div className="flex flex-wrap items-center gap-2 text-ui-caption">
        <button
          type="button"
          onClick={() => void handleCopyBibtex()}
          className="rounded-lg border border-line bg-bg px-2.5 py-1 text-ink-2 transition-colors hover:border-accent hover:text-accent"
        >
          复制 BibTeX
        </button>
        <button
          type="button"
          onClick={() => void handleCopyMarkdown()}
          className="rounded-lg border border-line bg-bg px-2.5 py-1 text-ink-2 transition-colors hover:border-accent hover:text-accent"
        >
          复制 Markdown 笔记
        </button>
        <button
          type="button"
          onClick={handleDownloadMarkdown}
          className="rounded-lg border border-line bg-bg px-2.5 py-1 text-ink-2 transition-colors hover:border-accent hover:text-accent"
        >
          下载 .md
        </button>
        <ProjectAttachButton
          itemKey={data.articleId}
          itemKind="paper"
          title={citationInput.title}
          url={`/items/${data.articleId}`}
          sourceName={metadata?.journal ?? article?.sourceName ?? null}
          compact={false}
        />
        {exportMsg && <span className="text-accent">{exportMsg}</span>}
      </div>

      {metadata && (metadata.preprintDate || metadata.onlineDate || metadata.indexedDate || metadata.linkedArticleId) && (
        <div className="space-y-2 text-ui-caption-lg text-ink-3">
          <div className="flex flex-wrap gap-x-4 gap-y-1">
            {metadata.preprintDate && <span>预印本日期：{metadata.preprintDate}</span>}
            {metadata.onlineDate && <span>在线发表：{metadata.onlineDate}</span>}
            {metadata.indexedDate && <span>收录/发现：{metadata.indexedDate}</span>}
            {metadata.journal && <span>期刊：{metadata.journal}</span>}
          </div>
          {metadata.linkedArticleId && metadata.linkedTitle && (
            <div className="rounded-lg bg-bg-sunk px-3 py-1.5 text-ink-2">
              关联版本：
              <Link to={`/items/${metadata.linkedArticleId}`} className="font-medium text-accent hover:underline">
                {metadata.linkedTitle}
              </Link>
            </div>
          )}
        </div>
      )}

      {metadata?.imageUrl && (
        <div className="overflow-hidden rounded-lg border border-line-soft bg-bg-sunk/40 p-2">
          <div className="mb-1.5 text-ui-caption text-ink-4">论文图文摘要 / 封面缩略图</div>
          <SafeThumb
            src={metadata.imageUrl}
            alt={article?.title ?? "Graphical Abstract"}
            className="max-h-[260px] w-full rounded object-contain"
          />
        </div>
      )}

      {relevance && (
        <div className="rounded-lg bg-bg-sunk px-3 py-2.5 text-ui-caption-lg">
          <div className="flex flex-wrap items-center gap-2">
            <span className="rounded-full bg-accent/15 px-2 py-0.5 font-medium text-accent">
              {STRATEGY_LABEL[relevance.strategy] ?? relevance.strategy}
            </span>
            <span className="num text-ink-2">
              科学价值 <strong className="text-ink">{relevance.scientificScore ?? "—"}</strong>
            </span>
            <span className="num text-ink-2">
              个人相关 <strong className="text-ink">{relevance.relevanceScore}</strong>
            </span>
            {relevance.crossDomainBridge && (
              <span className="font-medium text-amber-700 dark:text-amber-300">
                跨界：{relevance.crossDomainBridge}
              </span>
            )}
          </div>
          {relevance.connectionNote && <p className="mt-1.5 leading-relaxed text-ink-2">{relevance.connectionNote}</p>}
          {relevance.matchedTopics.length > 0 && (
            <div className="mt-2 flex flex-wrap gap-1.5">
              {relevance.matchedTopics.map((topic) => (
                <span key={topic} className="chip">#{topic}</span>
              ))}
            </div>
          )}
        </div>
      )}

      {insightRows.length > 0 ? (
        <div className="space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="text-ui-caption font-semibold text-ink-3">创新思路拆解</h3>
              {localInsights?.abstractOnly && (
                <span className="rounded-full bg-amber-500/15 px-2 py-0.5 text-ui-caption text-amber-700 dark:text-amber-300">
                  仅基于摘要初步判断，实验对照与局限需核查全文
                </span>
              )}
            </div>
            {extraInsightRows.length > 0 && (
              <button
                type="button"
                onClick={() => setShowAllInsights((v) => !v)}
                className="text-ui-caption text-accent hover:underline"
              >
                {showAllInsights ? "收起其余拆解 ▴" : `展开其余 ${extraInsightRows.length} 项深度拆解 ▾`}
              </button>
            )}
          </div>
          {localInsights && (
            <InsightLogicChain
              insights={localInsights}
              onSelectStep={() => setShowAllInsights(true)}
            />
          )}
          <dl className="grid gap-2.5 md:grid-cols-2">
            {primaryInsightRows.map(([label, value]) => (
              <div key={label} className="rounded-lg border border-accent/25 bg-accent/5 p-3">
                <dt className="text-ui-caption font-semibold text-accent">{label}</dt>
                <dd className="mt-1 text-ui-caption-lg leading-relaxed text-ink">{value}</dd>
              </div>
            ))}
            {showAllInsights && extraInsightRows.map(([label, value]) => (
              <div key={label} className="rounded-lg border border-line-soft p-3">
                <dt className="text-ui-caption font-semibold text-ink-3">{label}</dt>
                <dd className="mt-1 text-ui-caption-lg leading-relaxed text-ink-2">{value}</dd>
              </div>
            ))}
          </dl>
        </div>
      ) : (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-dashed border-line px-3 py-2.5 text-ui-caption">
          <span className="text-ink-3">当前为按需省钱模式：后台不自动消耗 Token 拆解，需要精读本篇时点击右侧按钮手动生成。</span>
          <button
            type="button"
            disabled={genBusy}
            onClick={() => void generateInsightsNow()}
            className="rounded-md bg-accent px-3 py-1 font-medium text-white hover:opacity-90 disabled:opacity-50"
          >
            {genBusy ? "生成中..." : "手动生成 10 字段拆解"}
          </button>
          {genMsg && <span className="w-full text-ink-2">{genMsg}</span>}
        </div>
      )}

      {topics && topics.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5 text-ui-caption-lg">
          <span className="text-ink-4">趋势方向：</span>
          {topics.map((topic) => (
            <Link
              key={topic.slug}
              to={`/trends?topic=${encodeURIComponent(topic.slug)}`}
              className="chip hover:border-accent hover:text-accent"
            >
              {topic.name}
              <span className="ml-1 opacity-70">· {TREND_STATUS_LABEL[topic.status] ?? topic.status}</span>
            </Link>
          ))}
        </div>
      )}

      {(matchedPis.length > 0 || article?.author || enrichment?.correspondingOrcid) && (
        <div className="space-y-2 rounded-lg border border-indigo-400/25 bg-indigo-500/[0.04] px-3 py-2 text-ui-caption-lg">
          <div className="flex flex-wrap items-center gap-2">
            {matchedPis.length > 0 ? (
              <>
                <span className="font-semibold text-indigo-700 dark:text-indigo-300">关注的大佬 PI：</span>
                {matchedPis.map((pi) => (
                  <Link
                    key={pi.slug}
                    to={`/labs?lab=${encodeURIComponent(pi.slug)}`}
                    className="rounded-full border border-indigo-400/40 bg-indigo-500/10 px-2.5 py-0.5 text-ui-caption font-medium text-indigo-700 hover:bg-indigo-500/20 dark:text-indigo-300"
                  >
                    👤 {pi.piName}{pi.institution ? ` · ${pi.institution}` : ""} →
                  </Link>
                ))}
              </>
            ) : (
              <>
                <span className="text-ink-3">作者未在已关注 PI 列表中</span>
                <button
                  type="button"
                  onClick={() => setShowFollowPi((v) => !v)}
                  className="rounded-full border border-indigo-400/40 bg-surface px-2.5 py-0.5 text-ui-caption font-medium text-indigo-700 hover:bg-indigo-500/10 dark:text-indigo-300"
                >
                  {showFollowPi ? "收起 ▴" : "+ 关注该 PI"}
                </button>
              </>
            )}
            {followPiMsg && <span className="text-ui-caption text-emerald-700 dark:text-emerald-300">{followPiMsg}</span>}
          </div>
          {showFollowPi && (
            <div className="flex flex-wrap items-center gap-2 border-t border-indigo-400/20 pt-2 text-ui-caption">
              <input
                type="text"
                value={followPiName}
                onChange={(e) => setFollowPiName(e.target.value)}
                placeholder="PI 姓名（建议末位通讯作者）"
                className="min-w-[140px] flex-1 rounded-md border border-line bg-surface px-2 py-1 text-ink"
              />
              <input
                type="text"
                value={followPiInst}
                onChange={(e) => setFollowPiInst(e.target.value)}
                placeholder="所在机构*"
                className="min-w-[150px] flex-1 rounded-md border border-line bg-surface px-2 py-1 text-ink"
              />
              <select
                value={followPiDomain}
                onChange={(e) => setFollowPiDomain(e.target.value as FocalLabDomain)}
                className="rounded-md border border-line bg-surface px-2 py-1 text-ink"
              >
                <option value="wgd_fish">鲑科 / 鱼类 WGD</option>
                <option value="sex_evolution">性别与性染色体演化</option>
                <option value="assembly_methods">组装与生信算法</option>
                <option value="regulatory_singlecell">调控与跨物种单细胞</option>
                <option value="te_polyploidy_cross">TE / 多倍体 / 跨界方法</option>
              </select>
              <button
                type="button"
                disabled={followPiBusy}
                onClick={() => void submitFollowPi()}
                className="rounded-md bg-indigo-600 px-3 py-1 font-medium text-white hover:opacity-90 disabled:opacity-50"
              >
                {followPiBusy ? "关注中..." : "确认关注"}
              </button>
            </div>
          )}
        </div>
      )}

      {enrichment && (enrichment.openalexId || enrichment.institutionName || enrichment.pmcid || enrichment.citedByCount !== null) && (
        <div className="space-y-1.5 rounded-lg border border-line-soft bg-bg-sunk/40 px-3 py-2.5 text-ui-caption-lg">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <span className="font-semibold text-ink-3">学术图谱与全文证据</span>
            {enrichment.openalexId && (
              <a
                href={`https://openalex.org/${enrichment.openalexId}`}
                target="_blank"
                rel="noopener noreferrer"
                className="text-accent hover:underline"
              >
                OpenAlex {enrichment.openalexId}
              </a>
            )}
            {enrichment.citedByCount !== null && (
              <span className="num text-ink-2">引用 <strong className="text-ink">{enrichment.citedByCount}</strong></span>
            )}
            {enrichment.referencedWorksCount !== null && (
              <span className="num text-ink-2">参考文献 <strong className="text-ink">{enrichment.referencedWorksCount}</strong></span>
            )}
            {enrichment.pmcid && (
              <a
                href={`https://europepmc.org/article/PMC/${enrichment.pmcid.replace(/^PMC/i, "")}`}
                target="_blank"
                rel="noopener noreferrer"
                className="rounded-full bg-emerald-500/15 px-2 py-0.5 text-ui-caption font-medium text-emerald-700 hover:underline dark:text-emerald-300"
              >
                {enrichment.hasOaFulltext
                  ? `OA 全文已提取${enrichment.oaSectionsFound.length ? `（${enrichment.oaSectionsFound.join("/")}）` : ""}`
                  : enrichment.pmcid}
              </a>
            )}
          </div>
          {(enrichment.institutionName || enrichment.institutionCountry || enrichment.correspondingOrcid) && (
            <div className="flex flex-wrap gap-x-3 gap-y-1 text-ui-caption text-ink-3">
              {enrichment.institutionName && (
                <span>
                  机构：{enrichment.institutionName}
                  {enrichment.institutionCountry ? `（${enrichment.institutionCountry}）` : ""}
                </span>
              )}
              {enrichment.correspondingOrcid && <span className="mono">ORCID: {enrichment.correspondingOrcid}</span>}
            </div>
          )}
        </div>
      )}

      {(software.length > 0 || dataResources.length > 0) && (
        <div className="flex flex-wrap gap-4 border-t border-line-soft pt-3 text-ui-caption-lg">
          {software.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-ink-4">关联软件：</span>
              {software.map((sw) => (
                <a
                  key={sw.slug}
                  href={sw.homepage ?? (sw.repo ? `https://github.com/${sw.repo}` : "/software")}
                  target={sw.homepage || sw.repo ? "_blank" : undefined}
                  rel={sw.homepage || sw.repo ? "noopener noreferrer" : undefined}
                  className="chip hover:border-accent hover:text-accent"
                >
                  {sw.name}{sw.latestVersion ? ` ${sw.latestVersion}` : ""}
                </a>
              ))}
            </div>
          )}
          {dataResources.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-ink-4">数据编号：</span>
              {dataResources.map((d) => (
                <a
                  key={d.id}
                  href={d.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="mono chip hover:border-accent hover:text-accent"
                >
                  {d.repository}: {d.accession ?? d.resourceType}
                </a>
              ))}
            </div>
          )}
        </div>
      )}
      <div className="space-y-2 border-t border-line-soft pt-3 text-ui-caption-lg">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="font-semibold text-ink-3">阅读反馈与校准标注</span>
          <Link to="/calibration" className="text-ui-caption text-accent hover:underline">
            查看校准报告 →
          </Link>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          {FEEDBACK_OPTIONS.map((opt) => {
            const active = fbLabel === opt.key;
            return (
              <button
                key={opt.key}
                type="button"
                disabled={fbSaving}
                onClick={() => void saveFeedback(opt.key)}
                className={`rounded-full border px-2.5 py-1 text-ui-caption font-medium transition-colors ${
                  active ? opt.activeCls : "border-line bg-surface text-ink-2 hover:text-ink"
                }`}
              >
                {opt.label}
              </button>
            );
          })}
          {fbLabel && (
            <button
              type="button"
              disabled={fbSaving}
              onClick={() => void clearFeedback()}
              className="px-2 py-1 text-ui-caption text-ink-4 hover:text-ink"
            >
              清除
            </button>
          )}
        </div>
        <div className="flex flex-wrap items-end gap-2">
          <textarea
            rows={2}
            value={fbNote}
            onChange={(e) => setFbNote(e.target.value)}
            onKeyDown={(e) => {
              if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
                e.preventDefault();
                if (fbLabel) void saveFeedback(fbLabel);
                else void saveNoteOnly();
              }
            }}
            maxLength={600}
            placeholder="可选批注（支持 Cmd/Ctrl + Enter 直接保存，无需先打标签）：方法设计可迁移到鲑科性腺单细胞 / 仅扩大样本量"
            className="min-w-[220px] flex-1 rounded-lg border border-line bg-surface px-2.5 py-1.5 text-ui-caption-lg leading-relaxed text-ink placeholder:text-ink-4 focus:border-accent focus:outline-none"
          />
          <button
            type="button"
            disabled={fbSaving}
            onClick={() => (fbLabel ? void saveFeedback(fbLabel) : void saveNoteOnly())}
            className="rounded-lg bg-ink px-3 py-1.5 text-ui-caption font-medium text-bg hover:opacity-90 disabled:opacity-50"
          >
            {fbLabel ? "更新批注" : "保存批注"}
          </button>
        </div>
        {fbMsg && <p className="text-ui-caption text-ink-3">{fbMsg}</p>}
      </div>

      <div className="space-y-3 border-t border-line-soft pt-3 text-ui-caption-lg">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-semibold text-ink-3">精读笔记与灵感想法</span>
            <span className="num rounded-full bg-bg-sunk px-2 py-0.5 text-[11px] text-ink-4">{articleNotes.length}</span>
            <span className="text-[11px] text-ink-4">服务端本地保存 · 同步至我的研究工作台</span>
          </div>
          <Link to="/my-research?tab=notes" className="text-ui-caption text-accent hover:underline">
            查看全部笔记 →
          </Link>
        </div>

        {articleNotes.length > 0 && (
          <ul className="space-y-2">
            {articleNotes.map((n) => {
              const meta = NOTE_TYPE_META[n.noteType] ?? NOTE_TYPE_META.reading;
              const projName = n.projectId ? projectChoices.find((p) => p.id === n.projectId)?.title : null;
              const isEditing = editingNoteId === n.id;
              return (
                <li key={n.id} className="space-y-1.5 rounded-lg border border-line-soft bg-bg p-3">
                  {isEditing ? (
                    <div className="space-y-2 overflow-hidden">
                      <div className="grid grid-cols-1 gap-2 text-ui-caption sm:grid-cols-[120px_minmax(0,1fr)]">
                        <select value={editNoteType} onChange={(e) => setEditNoteType(e.target.value as ResearchNoteType)} className="w-full min-w-0 rounded border border-line bg-surface px-2 py-1 text-ink">
                          <option value="reading">文献精读</option>
                          <option value="idea">灵感假说</option>
                          <option value="grant">基金思路</option>
                          <option value="experiment">分析/实验</option>
                        </select>
                        <select value={editNoteProjectId} onChange={(e) => setEditNoteProjectId(e.target.value)} className="w-full min-w-0 rounded border border-line bg-surface px-2 py-1 text-ink">
                          <option value="">不绑定项目</option>
                          {projectChoices.map((p) => <option key={p.id} value={p.id}>{p.title}</option>)}
                        </select>
                      </div>
                      <input type="text" value={editNoteTitle} onChange={(e) => setEditNoteTitle(e.target.value)} className="w-full min-w-0 rounded border border-line bg-surface px-2 py-1 text-ui-caption text-ink" />
                      <textarea rows={4} value={editNoteContent} onChange={(e) => setEditNoteContent(e.target.value)} className="w-full min-w-0 rounded border border-line bg-surface px-2.5 py-2 text-ink" />
                      <div className="flex justify-end gap-2 text-ui-caption">
                        <button type="button" onClick={() => setEditingNoteId(null)} className="rounded border border-line px-2.5 py-1 text-ink-3">取消</button>
                        <button type="button" disabled={noteBusy} onClick={() => void saveEditNote(n.id)} className="rounded bg-ink px-3 py-1 font-medium text-bg">保存修改</button>
                      </div>
                    </div>
                  ) : (
                    <>
                      <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                        <span className={`rounded-full border px-2 py-0 font-medium ${meta.cls}`}>{meta.label}</span>
                        {n.pinned && <span className="rounded-full bg-amber-500/15 px-1.5 py-0 text-amber-700 dark:text-amber-300">置顶</span>}
                        {projName && <span className="rounded-full bg-bg-sunk px-2 py-0 text-ink-2">项目：{projName}</span>}
                        <span className="font-semibold text-ink">{n.title}</span>
                        <span className="num ml-auto text-ink-4">{n.updatedAt.slice(0, 16).replace("T", " ")}</span>
                      </div>
                      <div className="rounded-md bg-bg-sunk/30 px-2.5 py-1.5">
                        <MarkdownPreview content={n.content} />
                      </div>
                      <div className="flex flex-wrap items-center gap-2 text-[11px]">
                        {n.tags.map((t) => <span key={t} className="chip">#{t}</span>)}
                        <div className="ml-auto flex items-center gap-2 text-ink-4">
                          <button type="button" onClick={() => startEditNote(n)} className="hover:text-accent">编辑</button>
                          <button type="button" onClick={() => void togglePinArticleNote(n)} className="hover:text-accent">{n.pinned ? "取消置顶" : "置顶"}</button>
                          <button type="button" onClick={() => void deleteArticleNote(n.id)} className="hover:text-hot">删除</button>
                        </div>
                      </div>
                    </>
                  )}
                </li>
              );
            })}
          </ul>
        )}

        <div className="space-y-2 overflow-hidden rounded-lg border border-dashed border-line bg-bg-sunk/30 p-3">
          <div className="flex flex-wrap items-center gap-2 text-ui-caption">
            <select value={noteType} onChange={(e) => setNoteType(e.target.value as ResearchNoteType)} className="rounded-lg border border-line bg-surface px-2 py-1.5 text-ink">
              <option value="reading">文献精读</option>
              <option value="idea">灵感假说</option>
              <option value="grant">基金思路</option>
              <option value="experiment">分析/实验</option>
            </select>
            <select value={noteProjectId} onChange={(e) => setNoteProjectId(e.target.value)} className="min-w-[160px] flex-1 rounded-lg border border-line bg-surface px-2 py-1.5 text-ink">
              <option value="">不绑定项目/基金（独立笔记）</option>
              {projectChoices.map((p) => <option key={p.id} value={p.id}>{p.title}</option>)}
            </select>
            <button
              type="button"
              onClick={() => setShowNoteMeta((v) => !v)}
              className="rounded-lg border border-line bg-surface px-2.5 py-1.5 text-ink-3 hover:border-accent hover:text-accent"
            >
              {showNoteMeta ? "收起标题/标签 ▴" : "+ 标题与标签"}
            </button>
          </div>
          {showNoteMeta && (
            <div className="grid grid-cols-1 gap-2 text-ui-caption sm:grid-cols-2">
              <input type="text" value={noteTitle} onChange={(e) => setNoteTitle(e.target.value)} maxLength={160} placeholder="可选标题（留空自动生成）" className="w-full min-w-0 rounded-lg border border-line bg-surface px-2.5 py-1.5 text-ink placeholder:text-ink-4" />
              <input type="text" value={noteTags} onChange={(e) => setNoteTags(e.target.value)} placeholder="标签（逗号分隔）" className="w-full min-w-0 rounded-lg border border-line bg-surface px-2.5 py-1.5 text-ink placeholder:text-ink-4" />
            </div>
          )}
          <textarea
            rows={4}
            value={noteContent}
            onChange={(e) => setNoteContent(e.target.value)}
            onKeyDown={(e) => {
              if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
                e.preventDefault();
                void saveNewNote();
              }
            }}
            maxLength={8000}
            placeholder="支持 Markdown 与 LaTeX 公式（Cmd/Ctrl + Enter 快速保存）：自由记录精读要点、可迁移思路、复现想法..."
            className="w-full min-w-0 rounded-lg border border-line bg-surface px-3 py-2 text-ui-caption-lg leading-relaxed text-ink placeholder:text-ink-4 focus:border-accent focus:outline-none"
          />
          <div className="flex flex-wrap items-center justify-between gap-2 text-ui-caption">
            <span className="text-ink-4">{noteMsg ?? "支持多行自由输入，保存后自动镜像到服务端 .data/workspace/evobio-workspace.json"}</span>
            <button
              type="button"
              disabled={noteBusy}
              onClick={() => void saveNewNote()}
              className="rounded-lg bg-ink px-3.5 py-1.5 font-medium text-bg hover:opacity-90 disabled:opacity-50"
            >
              {noteBusy ? "保存中..." : "保存笔记到工作台 (0 Token)"}
            </button>
          </div>
        </div>
      </div>
    </section>
  );
}
