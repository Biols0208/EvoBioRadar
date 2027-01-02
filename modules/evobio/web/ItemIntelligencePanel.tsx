import { useEffect, useRef, useState } from "react";
import { Link } from "@aihot/web/lib/link";
import { tryCopyText } from "@aihot/web/lib/clipboard";
import { clearArchivedFeedbackId, patchCachedFeedbackLabel, patchCachedFeedbackNote } from "@aihot/web/lib/scholarly-badges";
import { invalidatePageReuse } from "@aihot/web/lib/page-reuse";
import { SafeThumb } from "@aihot/web/components/ui/ScholarlyMicroCharts";
import { ProjectAttachButton } from "@aihot/web/components/ui/ProjectAttachButton";
import { MarkdownPreview } from "./MarkdownPreview";
import {
  FOCAL_LAB_DOMAINS,
  type FeedbackLabel,
  type FocalLabDomain,
  type ItemIntelligenceResponse,
  type MatchedPiBadge,
  type ResearchInsights,
  type ResearchNoteItem,
  type ResearchNoteType,
  type ResolveArticlePiResponse,
  type ResolvedPiCandidate,
} from "../shared/types";
import { buildBibtexEntry, buildMarkdownNote, makeCiteKey, type CitationInput } from "../shared/citation";
import { extractCorrespondingAuthorName } from "../shared/labs-id";
import { buildInsightStages } from "../shared/insights-stages";
import { downloadTextFile, resolveEvobioDemandResponse } from "./client-utils";
import { NOTE_TYPE_META } from "../shared/workspace-math";

export function InsightLogicChain({
  insights,
  compact = false,
  expanded = false,
  onSelectStep,
}: {
  insights: ResearchInsights;
  compact?: boolean;
  expanded?: boolean;
  onSelectStep?: () => void;
}) {
  const stages = buildInsightStages(insights);
  if (stages.length === 0) return null;

  if (expanded) {
    return (
      <div
        className={compact ? "space-y-2" : "grid gap-2.5 md:grid-cols-2"}
        aria-label="科研逻辑五阶段拆解"
      >
        {stages.map((stage, idx) => {
          const spanFull = !compact && stages.length % 2 === 1 && idx === stages.length - 1;
          return (
            <div
              key={stage.num}
              className={`rounded-lg border p-3 ${stage.cls} ${spanFull ? "md:col-span-2" : ""}`}
            >
              <div className="mb-1.5 flex items-center justify-between gap-2 text-[11px]">
                <span className="num font-semibold text-ink-2">
                  {stage.num} {stage.title}
                </span>
                <span className={`rounded px-1.5 py-0 text-[10px] font-medium ${stage.badgeCls}`}>
                  {stage.primaryLabel}
                </span>
              </div>
              <p className={`${compact ? "text-ui-caption" : "text-ui-caption-lg"} leading-relaxed text-ink`}>
                {stage.primaryText}
              </p>
              {stage.secondaryText && stage.secondaryLabel && (
                <div className="mt-2 border-t border-line-soft/80 pt-2">
                  <div className={`text-[11px] font-semibold ${stage.accentCls}`}>
                    {stage.secondaryLabel}
                  </div>
                  <p className={`mt-0.5 ${compact ? "text-ui-caption" : "text-ui-caption-lg"} leading-relaxed text-ink-2`}>
                    {stage.secondaryText}
                  </p>
                </div>
              )}
            </div>
          );
        })}
      </div>
    );
  }

  return (
    <div className={compact ? "grid grid-cols-2 gap-1.5 sm:grid-cols-5" : "grid gap-2 md:grid-cols-5"} aria-label="科研逻辑链图">
      {stages.map((step, idx) => (
        <button
          key={step.num}
          type="button"
          onClick={onSelectStep}
          className={`relative flex flex-col gap-1 rounded-lg border p-2 text-left transition-colors hover:border-accent ${step.cls}`}
          title={`${step.title}：${step.primaryText}`}
        >
          <div className="flex items-center justify-between gap-1 text-[11px]">
            <span className="num font-semibold text-ink-3">{step.num} {step.title}</span>
            <span className={`rounded px-1 py-0 text-[10px] font-medium ${step.badgeCls}`}>{step.badge}</span>
          </div>
          <p className={`${compact ? "line-clamp-2 text-[11px]" : "line-clamp-3 text-ui-caption"} leading-snug text-ink-2`}>
            {step.primaryText}
          </p>
          {idx < stages.length - 1 && (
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
  const [followPiCountry, setFollowPiCountry] = useState<string | null>(data.enrichment?.institutionCountry ?? null);
  const [followPiOrcid, setFollowPiOrcid] = useState<string | null>(data.enrichment?.correspondingOrcid ?? null);
  const [followPiOaId, setFollowPiOaId] = useState<string | null>(null);
  const [followPiRor, setFollowPiRor] = useState<string | null>(data.enrichment?.institutionRor ?? null);
  const [followPiDomain, setFollowPiDomain] = useState<FocalLabDomain>("wgd_fish");
  const [followPiResolving, setFollowPiResolving] = useState(false);
  const [followPiCandidates, setFollowPiCandidates] = useState<ResolvedPiCandidate[]>([]);
  const [followPiResolvedOnce, setFollowPiResolvedOnce] = useState(false);
  const [followPiBusy, setFollowPiBusy] = useState(false);
  const [followPiMsg, setFollowPiMsg] = useState<string | null>(null);
  const activeArticleIdRef = useRef(data.articleId);
  const resolveAbortRef = useRef<AbortController | null>(null);
  const [fbSaving, setFbSaving] = useState(false);
  const [fbMsg, setFbMsg] = useState<string | null>(null);
  const [exportMsg, setExportMsg] = useState<string | null>(null);
  const [localInsights, setLocalInsights] = useState(insights);
  const [showAllInsights, setShowAllInsights] = useState(true);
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
    activeArticleIdRef.current = data.articleId;
    resolveAbortRef.current?.abort();
    resolveAbortRef.current = null;
    setLocalInsights(insights);
    setShowAllInsights(true);
    setArticleNotes(data.notes ?? []);
    setMatchedPis(data.matchedPis ?? []);
    setShowFollowPi(false);
    setFollowPiResolving(false);
    setFollowPiMsg(null);
    setFollowPiCandidates([]);
    setFollowPiResolvedOnce(false);
    setFollowPiDomain("wgd_fish");
    setFollowPiName(extractCorrespondingAuthorName(article?.author) ?? "");
    setFollowPiInst(data.enrichment?.institutionName ?? "");
    setFollowPiCountry(data.enrichment?.institutionCountry ?? null);
    setFollowPiOrcid(data.enrichment?.correspondingOrcid ?? null);
    setFollowPiOaId(null);
    setFollowPiRor(data.enrichment?.institutionRor ?? null);
    return () => {
      resolveAbortRef.current?.abort();
    };
  }, [data.articleId, insights, data.notes, data.matchedPis]);

  const applyPiCandidate = (c: ResolvedPiCandidate) => {
    if (c.piName) setFollowPiName(c.piName);
    if (c.institution) setFollowPiInst(c.institution);
    setFollowPiCountry(c.country ?? null);
    setFollowPiOrcid(c.orcid ?? null);
    setFollowPiOaId(c.openalexAuthorId ?? null);
    setFollowPiRor(c.institutionRor ?? null);
  };

  const resolvePiInfo = async () => {
    const reqArticleId = data.articleId;
    resolveAbortRef.current?.abort();
    const ctrl = new AbortController();
    resolveAbortRef.current = ctrl;
    setFollowPiResolving(true);
    setFollowPiMsg(null);
    try {
      const res = await fetch(`/api/site/evobio/items/${encodeURIComponent(reqArticleId)}/resolve-pi`, {
        headers: { Accept: "application/json" },
        signal: ctrl.signal,
      });
      if (ctrl.signal.aborted || activeArticleIdRef.current !== reqArticleId) return;
      if (!res.ok) {
        setFollowPiMsg("自动识别暂不可用，可手动填写机构后关注。");
        return;
      }
      const json = (await res.json()) as ResolveArticlePiResponse;
      if (ctrl.signal.aborted || activeArticleIdRef.current !== reqArticleId) return;
      setFollowPiResolvedOnce(true);
      setFollowPiDomain(json.inferredDomain);
      setFollowPiCandidates(json.candidates ?? []);
      if (json.primary) {
        applyPiCandidate(json.primary);
        setFollowPiMsg(
          json.primary.institution
            ? `已自动识别：${json.primary.piName} · ${json.primary.institution}`
            : "已识别作者姓名，暂未检索到机构，请手动补充。",
        );
      } else {
        setFollowPiMsg("暂未自动匹配到单位，可手动填写机构后关注。");
      }
    } catch {
      if (ctrl.signal.aborted || activeArticleIdRef.current !== reqArticleId) return;
      setFollowPiMsg("自动识别网络异常，请手动补充。");
    } finally {
      if (activeArticleIdRef.current === reqArticleId && !ctrl.signal.aborted) {
        setFollowPiResolving(false);
      }
    }
  };

  const openFollowPiPanel = () => {
    const next = !showFollowPi;
    setShowFollowPi(next);
    if (next && !followPiResolvedOnce) {
      void resolvePiInfo();
    }
  };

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
          country: followPiCountry ?? enrichment?.institutionCountry ?? null,
          domain: followPiDomain,
          orcid: followPiOrcid ?? enrichment?.correspondingOrcid ?? null,
          openalexAuthorId: followPiOaId ?? null,
          institutionRor: followPiRor ?? enrichment?.institutionRor ?? null,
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
      setFollowPiMsg(created.synced ? "已关注并完成多源研究脉络同步。" : "已关注，后续将自动同步最新发文。");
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
    setGenMsg("正在提交后台拆解任务…");
    try {
      const res = await fetch(`/api/site/evobio/items/${encodeURIComponent(data.articleId)}/insights`, { method: "POST" });
      const resolved = await resolveEvobioDemandResponse<{ ok: boolean; insights?: typeof insights; error?: string }>(res, {
        onStatus: (m) => setGenMsg(m),
      });
      if (!resolved.ok || !resolved.data?.ok || !resolved.data.insights) {
        setGenMsg(resolved.data?.error ?? resolved.error ?? `生成失败（HTTP ${resolved.status}）`);
        return;
      }
      setLocalInsights(resolved.data.insights);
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
    const ok = await tryCopyText(buildBibtexEntry(citationInput));
    setExportMsg(ok ? "已复制 BibTeX 引用" : "复制失败，请检查剪贴板权限");
  };

  const handleCopyMarkdown = async () => {
    const ok = await tryCopyText(buildMarkdownNote(citationInput));
    setExportMsg(ok ? "已复制 Obsidian / Markdown 文献笔记" : "复制失败，请检查剪贴板权限");
  };

  const handleDownloadMarkdown = () => {
    const md = buildMarkdownNote(citationInput);
    const key = makeCiteKey(citationInput);
    downloadTextFile(`${key}.md`, md);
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
  const insightFieldCount = localInsights
    ? [
        localInsights.coreQuestion,
        localInsights.theoryBackground,
        localInsights.keyHypothesis,
        localInsights.studyDesign,
        localInsights.coreFindings,
        localInsights.innovation,
        localInsights.evidenceBoundary,
        localInsights.limitations,
        localInsights.methodTransfer,
        localInsights.openQuestions,
      ].filter((v) => Boolean(v && v.trim())).length
    : 0;

  return (
    <section className="mt-7 space-y-4 rounded-xl border border-line bg-surface p-4 lg:p-5">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line-soft pb-3">
        <div className="text-ui-body-sm font-semibold text-ink">科研情报与研究思路</div>
        {metadata && (
          <div className="flex flex-wrap items-center gap-2 text-ui-caption">
            <span className={`rounded-full px-2 py-0.5 font-medium ${metadata.isPreprint && metadata.versionStatus !== "preprint_and_published" ? "bg-amber-500/15 text-amber-700 dark:text-amber-300" : "bg-bg-sunk text-ink-2"}`}>
              {VERSION_LABEL[metadata.versionStatus] ?? metadata.versionStatus}
            </span>
            {metadata.doi && <span className="mono break-all text-ink-4">DOI: {metadata.doi}</span>}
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

      {insightFieldCount > 0 && localInsights ? (
        <div className="space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="text-ui-caption font-semibold text-ink-3">研究逻辑 5 阶段拆解</h3>
              {localInsights.abstractOnly && (
                <span className="rounded-full bg-amber-500/15 px-2 py-0.5 text-ui-caption text-amber-700 dark:text-amber-300">
                  仅基于摘要初步判断，实验对照与局限需核查全文
                </span>
              )}
            </div>
            <button
              type="button"
              onClick={() => setShowAllInsights((v) => !v)}
              className="text-ui-caption text-accent hover:underline"
            >
              {showAllInsights ? "精简为 5 步核心 ▴" : "展开完整 5 阶段 ▾"}
            </button>
          </div>
          <InsightLogicChain
            insights={localInsights}
            expanded={showAllInsights}
            onSelectStep={() => setShowAllInsights(true)}
          />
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
                <span className="text-ink-3">
                  作者未在已关注 PI 列表中
                  {followPiName && followPiInst ? ` · 识别：${followPiName}（${followPiInst}）` : ""}
                </span>
                <button
                  type="button"
                  onClick={openFollowPiPanel}
                  className="rounded-full border border-indigo-400/40 bg-surface px-2.5 py-0.5 text-ui-caption font-medium text-indigo-700 hover:bg-indigo-500/10 dark:text-indigo-300"
                >
                  {showFollowPi ? "收起 ▴" : "+ 关注该 PI"}
                </button>
              </>
            )}
            {followPiMsg && <span className="text-ui-caption text-emerald-700 dark:text-emerald-300">{followPiMsg}</span>}
          </div>
          {showFollowPi && (
            <div className="space-y-2 border-t border-indigo-400/20 pt-2 text-ui-caption">
              <div className="flex flex-wrap items-center gap-2">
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
                  {FOCAL_LAB_DOMAINS.map((d) => (
                    <option key={d.key} value={d.key}>{d.label}</option>
                  ))}
                </select>
                <button
                  type="button"
                  disabled={followPiResolving}
                  onClick={() => void resolvePiInfo()}
                  className="rounded-md border border-indigo-400/40 bg-surface px-2.5 py-1 text-indigo-700 hover:bg-indigo-500/10 disabled:opacity-50 dark:text-indigo-300"
                >
                  {followPiResolving ? "识别中..." : "自动识别单位"}
                </button>
                <button
                  type="button"
                  disabled={followPiBusy}
                  onClick={() => void submitFollowPi()}
                  className="rounded-md bg-indigo-600 px-3 py-1 font-medium text-white hover:opacity-90 disabled:opacity-50"
                >
                  {followPiBusy ? "关注中..." : "确认关注"}
                </button>
              </div>
              {followPiCandidates.length > 1 && (
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="text-ink-4">同名候选：</span>
                  {followPiCandidates.map((cand, idx) => (
                    <button
                      key={`${cand.openalexAuthorId ?? cand.orcid ?? cand.piName}-${idx}`}
                      type="button"
                      onClick={() => applyPiCandidate(cand)}
                      className={`rounded-full border px-2 py-0.5 transition-colors ${
                        (cand.openalexAuthorId && cand.openalexAuthorId === followPiOaId)
                          || (!followPiOaId && cand.institution && cand.institution === followPiInst)
                          ? "border-indigo-500 bg-indigo-500/15 text-indigo-700 dark:text-indigo-300"
                          : "border-line bg-surface text-ink-2 hover:border-indigo-400"
                      }`}
                    >
                      {cand.piName}
                      {cand.institution ? ` · ${cand.institution}` : ""}
                      {cand.worksCount ? ` (${cand.worksCount}篇)` : ""}
                    </button>
                  ))}
                </div>
              )}
              {(followPiOrcid || followPiOaId) && (
                <div className="flex flex-wrap gap-3 text-[11px] text-ink-4">
                  {followPiOaId && <span className="mono">OpenAlex: {followPiOaId}</span>}
                  {followPiOrcid && <span className="mono">ORCID: {followPiOrcid}</span>}
                </div>
              )}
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
                        <select value={editNoteProjectId} onChange={(e) => setEditNoteProjectId(e.target.value)} className="w-full min-w-0 max-w-full rounded border border-line bg-surface px-2 py-1 text-ink">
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
            <select value={noteProjectId} onChange={(e) => setNoteProjectId(e.target.value)} className="min-w-0 max-w-full flex-1 rounded-lg border border-line bg-surface px-2 py-1.5 text-ink">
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
