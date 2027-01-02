import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useLocation } from "react-router";
import type { ItemAvailability } from "@aihot/contracts/site";
import { shortAddresses } from "@aihot/contracts/addresses";
import { SITE } from "@aihot/site";
import type { Route } from "./+types/starred";
import { Collapse } from "../components/ui/Presence";
import { edgeTtl } from "../lib/api.server";
import { useHydrated } from "../lib/hydration";
import { pageMeta } from "../lib/seo";
import type { StarredItem } from "@aihot/contracts/sync";
import {
  exportBundle,
  hydrateStarredFromLocalServer,
  importBundle,
  ImportError,
  removeLocalStarOnly,
  removeStar,
  restoreStar,
  toggleStar,
  useStarred,
  type ImportReport,
  type LocalBookmarkSyncResult,
} from "../lib/local-state";
import { fullDateTime } from "../lib/format";
import { tryCopyText } from "../lib/clipboard";
import { IconBookmark, IconDownload, IconClose } from "../components/icons";
import { ArchiveActionButton } from "../components/ui/ArchiveActionButton";
import { ProjectAttachButton } from "../components/ui/ProjectAttachButton";
import { QuickNotePopover } from "../components/ui/QuickNotePopover";
import { invalidatePageReuse } from "../lib/page-reuse";
import { patchCachedFeedbackLabel, patchCachedFeedbackNote } from "../lib/scholarly-badges";
import { buildBibtexEntry, buildMarkdownNote } from "../../../../modules/evobio/shared/citation";
import type { BookmarkReadingStatus, ContentKind, PositiveFeedbackItem, PositiveFeedbackResponse, SynthesisResponse } from "../../../../modules/evobio/shared/types";
import { ClientPaginationBar, LoadMoreBar } from "../../../../modules/evobio/web/PaginationBar";
import { resolveEvobioDemandResponse } from "../../../../modules/evobio/web/client-utils";
import { WriteProtectUnlockBanner } from "../../../../modules/evobio/web/WriteProtectUnlockBanner";

const POS_PAGE_SIZE = 60;
const STARRED_PAGE_SIZE = 36;

const CONTENT_KIND_META: Record<ContentKind, { label: string; cls: string }> = {
  paper: { label: "期刊论文", cls: "border-emerald-500/35 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300" },
  preprint: { label: "预印本", cls: "border-teal-500/35 bg-teal-500/10 text-teal-700 dark:text-teal-300" },
  software: { label: "生信软件", cls: "border-violet-500/35 bg-violet-500/10 text-violet-700 dark:text-violet-300" },
  news: { label: "科研新闻", cls: "border-amber-500/35 bg-amber-500/10 text-amber-700 dark:text-amber-300" },
  blog: { label: "博客观点", cls: "border-sky-500/35 bg-sky-500/10 text-sky-700 dark:text-sky-300" },
};
type KindFilterKey = "all" | "paper" | "preprint" | "software" | "news_blog";
function matchesKindFilter(kind: ContentKind, filter: KindFilterKey): boolean {
  if (filter === "all") return true;
  if (filter === "news_blog") return kind === "news" || kind === "blog";
  return kind === filter;
}
function inferBookmarkKind(id: string, sourceName: string, metaKind?: ContentKind): ContentKind {
  if (metaKind) return metaKind;
  if (id.startsWith("pi-work:")) return "paper";
  if (id.startsWith("hot-item:")) {
    if (/scholar|科学网论文/i.test(sourceName)) return "paper";
    if (/blog|heng li|molecular ecologist|nf-core/i.test(sourceName)) return "blog";
    return "news";
  }
  return "paper";
}
import { readSnapshot, restoreAnchor, useSaveOnLeave } from "../lib/restore";
import { PhoneBar } from "../components/shell/PhoneBar";
import type { Screen } from "../components/shell/screens";
import { webModules } from "../site-modules";
import { Link } from "../lib/link";
import { apiIn, L, localeOf, translator, useLocale, useT, type Text, type Translate } from "../lib/i18n";

export const handle: Screen = { tab: "me", name: L("收藏", "Saved") };

export function headers() {
  return edgeTtl(300);
}

export function meta({ location }: Route.MetaArgs) {
  const locale = localeOf(location.pathname);
  const t = translator(locale);
  return pageMeta({ locale, title: t("我的收藏", "Saved"), description: t(`收藏的 ${SITE.name} 内容，适合稍后阅读和回看。`, `What you've saved on ${SITE.name}, to read later or come back to.`), path: "/starred", noindex: true });
}

const BACK = { to: "/more", label: L("我的", "Me") };
const PRESET_TAGS = ["基金素材", "WGD", "性别演化", "生信方法", "待复现软件", "跨界启发"] as const;
const READING_STATUS_META: Record<BookmarkReadingStatus, { label: string; cls: string }> = {
  to_read: { label: "待读", cls: "border-line bg-bg-sunk text-ink-3" },
  reading: { label: "精读中", cls: "border-amber-400/40 bg-amber-500/10 text-amber-700 dark:text-amber-300" },
  annotated: { label: "已写笔记", cls: "border-sky-400/40 bg-sky-500/10 text-sky-700 dark:text-sky-300" },
  citable: { label: "可引用", cls: "border-emerald-400/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300" },
};
const READING_STATUS_ORDER: readonly BookmarkReadingStatus[] = ["to_read", "reading", "annotated", "citable"];
const items = (n: number) => `${n} ${n === 1 ? "item" : "items"}`;

function externalUrlForBookmark(s: StarredItem): { url: string; badge: string } | null {
  if (s.id.startsWith("pi-work:")) {
    const m = /原文：(https?:\/\/\S+)/.exec(s.summary ?? "");
    if (m) return { url: m[1]!, badge: "大佬PI论文 ↗" };
    const raw = s.id.slice("pi-work:".length);
    if (raw.startsWith("10.")) {
      const normalized = raw.includes("/") ? raw : raw.replace(/^(10\.\d+)_/, "$1/");
      return { url: `https://doi.org/${normalized}`, badge: "大佬PI论文 ↗" };
    }
    return null;
  }
  if (s.id.startsWith("hot-item:")) {
    const m = /原文：(https?:\/\/\S+)/.exec(s.summary ?? "");
    if (!m) return null;
    return {
      url: m[1]!,
      badge: s.sourceName.includes("Google Scholar") ? "Google Scholar ↗" : "热点收藏 ↗",
    };
  }
  return null;
}

function reportText(r: ImportReport, t: Translate): string {
  const parts = [t(`新增收藏 ${r.starredAdded} 条`, `${items(r.starredAdded)} saved`), t(`已读记录 ${r.readAdded} 条`, `${items(r.readAdded)} marked read`)];
  if (r.starredSkipped || r.readSkipped) parts.push(t(`有 ${r.starredSkipped + r.readSkipped} 条没导入（超出数量上限或格式不对）`, `${items(r.starredSkipped + r.readSkipped)} not imported (over the limit or in the wrong format)`));
  if (r.themeApplied) parts.push(t("已沿用导入的深浅色设置", "appearance setting applied"));
  if (r.fontApplied) parts.push(t("已沿用导入的字体设置", "font setting applied"));
  if (r.readFailed) parts.push(t("已读记录没能保存（浏览器存储已满或不可用）", "read history couldn't be saved (browser storage is full or unavailable)"));
  return parts.join(t("，", ", "));
}

export default function StarredPage() {
  const t = useT();
  const locale = useLocale();
  const starred = useStarred();
  const mounted = useHydrated();
  const [availability, setAvailability] = useState<Record<string, ItemAvailability>>({});
  const [notice, setNotice] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  const [serverSync, setServerSync] = useState<LocalBookmarkSyncResult | null>(null);
  const [pageView, setPageView] = useState<"bookmarks" | "positive">("bookmarks");
  const [posItems, setPosItems] = useState<PositiveFeedbackItem[]>([]);
  const [posCounts, setPosCounts] = useState({ total: 0, mustRead: 0, useful: 0 });
  const [posTotal, setPosTotal] = useState(0);
  const [posHasMore, setPosHasMore] = useState(false);
  const [posLoadingMore, setPosLoadingMore] = useState(false);
  const [bookmarkPage, setBookmarkPage] = useState(1);
  const [bookmarkShowAll, setBookmarkShowAll] = useState(false);
  const [posFilter, setPosFilter] = useState<"all" | "must_read" | "useful">("all");
  const [posKindFilter, setPosKindFilter] = useState<KindFilterKey>("all");
  const [posSearch, setPosSearch] = useState("");
  const [posLoading, setPosLoading] = useState(false);
  const [posBusyId, setPosBusyId] = useState<string | null>(null);
  const [bookmarkMeta, setBookmarkMeta] = useState<Record<string, {
    tags: string[];
    note: string | null;
    readingStatus: BookmarkReadingStatus;
    originalTitle?: string | null;
    hasInsights?: boolean;
    doi?: string | null;
    journal?: string | null;
    feedbackLabel?: string | null;
    feedbackNote?: string | null;
    contentKind?: ContentKind;
    projectNames?: string[];
    noteCount?: number;
  }>>({});
  const [enrichBusy, setEnrichBusy] = useState(false);
  const autoEnrichStartedRef = useRef(false);
  const [posEditId, setPosEditId] = useState<string | null>(null);
  const [posNoteDraft, setPosNoteDraft] = useState("");

  // Custom paper import by DOI (0 Token: Europe PMC -> Crossref -> OpenAlex)
  const [doiInput, setDoiInput] = useState("");
  const [doiShowMore, setDoiShowMore] = useState(false);
  const [doiTags, setDoiTags] = useState("");
  const [doiNote, setDoiNote] = useState("");
  const [doiMustRead, setDoiMustRead] = useState(true);
  const [doiBusy, setDoiBusy] = useState(false);
  const [doiResult, setDoiResult] = useState<{ articleId: string; title: string; provider: string } | null>(null);

  // Batch / Zotero export import (CSL-JSON / BibTeX / RIS / CSV / DOI list)
  const [showBatch, setShowBatch] = useState(false);
  const [batchText, setBatchText] = useState("");
  const [batchFile, setBatchFile] = useState<string | null>(null);
  const [batchBusy, setBatchBusy] = useState(false);
  const [batchRes, setBatchRes] = useState<{
    format: string;
    total: number;
    created: number;
    reused: number;
    failed: number;
    items: Array<{ title: string; doi: string | null; articleId: string | null; status: string; error?: string }>;
  } | null>(null);
  const zoteroFileRef = useRef<HTMLInputElement | null>(null);

  const onZoteroFilePicked = async (file: File | undefined) => {
    if (!file) return;
    const text = await file.text();
    setBatchFile(file.name);
    setBatchText(text);
    setBatchRes(null);
  };

  const runBatchImport = async () => {
    const text = batchText.trim();
    if (!text) {
      setNotice({ kind: "error", text: "请先选择 Zotero 导出文件（.bib/.ris/.csv/.json）或粘贴文献列表。" });
      return;
    }
    setBatchBusy(true);
    setBatchRes(null);
    try {
      const tags = doiTags.split(/[,，]/).map((s) => s.trim().replace(/^#+/, "")).filter(Boolean).slice(0, 10);
      const res = await fetch("/api/site/evobio/bookmarks/batch-import", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          text,
          filename: batchFile ?? undefined,
          tags: tags.length > 0 ? tags : undefined,
          markMustRead: doiMustRead,
        }),
      });
      const json = (await res.json()) as {
        ok?: boolean;
        format?: string;
        total?: number;
        created?: number;
        reused?: number;
        failed?: number;
        items?: Array<{ title: string; doi: string | null; articleId: string | null; status: string; error?: string }>;
        error?: string;
      };
      if (!res.ok || !json.ok) {
        setNotice({ kind: "error", text: json.error ?? `批量导入失败（HTTP ${res.status}）` });
        return;
      }
      setBatchRes({
        format: json.format ?? "doi_list",
        total: json.total ?? 0,
        created: json.created ?? 0,
        reused: json.reused ?? 0,
        failed: json.failed ?? 0,
        items: json.items ?? [],
      });
      setNotice({
        kind: (json.failed ?? 0) > 0 && (json.created ?? 0) + (json.reused ?? 0) === 0 ? "error" : "ok",
        text: `批量导入完成：识别 ${json.total ?? 0} 篇，新入库 ${json.created ?? 0} 篇，复用已有 ${json.reused ?? 0} 篇，失败 ${json.failed ?? 0} 篇。`,
      });
      await hydrateStarredFromLocalServer();
      await Promise.all([loadBookmarkMeta(), loadPositiveFeedback()]);
    } catch {
      setNotice({ kind: "error", text: "网络异常，批量导入失败。" });
    } finally {
      setBatchBusy(false);
    }
  };

  const importByDoi = async () => {
    const raw = doiInput.trim();
    if (!raw) {
      setNotice({ kind: "error", text: "请输入要添加的 DOI 号或 https://doi.org/... 链接。" });
      return;
    }
    setDoiBusy(true);
    setDoiResult(null);
    try {
      const tags = doiTags.split(/[,，]/).map((s) => s.trim().replace(/^#+/, "")).filter(Boolean).slice(0, 10);
      const res = await fetch("/api/site/evobio/bookmarks/by-doi", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          doi: raw,
          tags: tags.length > 0 ? tags : undefined,
          note: doiNote.trim() || null,
          markMustRead: doiMustRead,
        }),
      });
      const json = (await res.json()) as {
        ok?: boolean;
        articleId?: string;
        title?: string;
        provider?: string;
        autoTrackedJournal?: { name: string; issn: string } | null;
        error?: string;
      };
      if (!res.ok || !json.ok || !json.articleId) {
        setNotice({ kind: "error", text: json.error ?? `按 DOI 添加失败（HTTP ${res.status}）` });
        return;
      }
      setDoiInput("");
      setDoiTags("");
      setDoiNote("");
      setDoiResult({ articleId: json.articleId, title: json.title ?? raw, provider: json.provider ?? "DOI" });
      const journalNote = json.autoTrackedJournal
        ? ` 并已自动将未收录期刊《${json.autoTrackedJournal.name}》(${json.autoTrackedJournal.issn}) 加入追踪目录，后续将自动抓取更新。`
        : "";
      setNotice({ kind: "ok", text: `已添加《${json.title ?? raw}》到本地收藏夹（来源：${json.provider ?? "DOI"}，0 Token）。${journalNote}` });
      await hydrateStarredFromLocalServer();
      await Promise.all([loadBookmarkMeta(), loadPositiveFeedback()]);
    } catch {
      setNotice({ kind: "error", text: "网络异常，请稍后重试。" });
    } finally {
      setDoiBusy(false);
    }
  };

  const loadPositiveFeedback = async () => {
    setPosLoading(true);
    try {
      const res = await fetch(`/api/site/evobio/feedback/positive?limit=${POS_PAGE_SIZE}&offset=0`, { headers: { Accept: "application/json" } });
      if (!res.ok) return;
      const data = (await res.json()) as PositiveFeedbackResponse;
      setPosItems(data.items);
      setPosCounts(data.counts);
      setPosTotal(data.total ?? data.counts.total);
      setPosHasMore(Boolean(data.hasMore));
    } catch {
      // Ignore offline errors.
    } finally {
      setPosLoading(false);
    }
  };

  const loadMorePositive = async (batch = POS_PAGE_SIZE) => {
    setPosLoadingMore(true);
    try {
      const res = await fetch(`/api/site/evobio/feedback/positive?limit=${batch}&offset=${posItems.length}`, { headers: { Accept: "application/json" } });
      if (!res.ok) return;
      const data = (await res.json()) as PositiveFeedbackResponse;
      setPosItems((prev) => {
        const seen = new Set(prev.map((x) => x.articleId));
        return [...prev, ...data.items.filter((x) => !seen.has(x.articleId))];
      });
      setPosCounts(data.counts);
      setPosTotal(data.total ?? data.counts.total);
      setPosHasMore(Boolean(data.hasMore));
    } catch {
      // Ignore offline errors.
    } finally {
      setPosLoadingMore(false);
    }
  };

  useEffect(() => {
    if (mounted) void loadPositiveFeedback();
  }, [mounted]);

  const promoteToStarred = (item: PositiveFeedbackItem) => {
    if (!starred.some((s) => s.id === item.articleId)) {
      toggleStar({
        id: item.articleId,
        title: item.title,
        summary: item.summary,
        sourceName: item.journal || item.sourceName,
        publishedAt: item.publishedAt,
        score: item.scientificScore,
        aiSelected: false,
      });
    }
    setPosItems((prev) => prev.map((x) => (x.articleId === item.articleId ? { ...x, isStarred: true } : x)));
    setNotice({ kind: "ok", text: `已将《${item.title}》加入收藏看板。` });
  };

  const changePositiveLabel = async (item: PositiveFeedbackItem, nextLabel: "must_read" | "useful" | "neutral" | "noise") => {
    setPosBusyId(item.articleId);
    try {
      const res = item.origin === "hot" && item.hotItemId
        ? await fetch(`/api/site/evobio/hot-news/items/${encodeURIComponent(item.hotItemId)}/feedback`, {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ label: nextLabel, note: item.note }),
          })
        : await fetch("/api/site/evobio/feedback", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ articleId: item.articleId, label: nextLabel, note: item.note }),
          });
      if (res.ok) {
        if (item.origin !== "hot") {
          patchCachedFeedbackLabel(item.articleId, nextLabel, item.note ?? null);
        }
        await loadPositiveFeedback();
        if (nextLabel === "neutral" || nextLabel === "noise") {
          setNotice({ kind: "ok", text: item.origin === "hot" ? "已移入热点页「一般/噪声」归档。" : "已移入归档箱（/archive）。" });
        } else if (nextLabel === "must_read") {
          promoteToStarred(item);
        }
      }
    } finally {
      setPosBusyId(null);
    }
  };

  const posKindCounts = useMemo(() => {
    const out = { paper: 0, preprint: 0, software: 0, news_blog: 0 };
    for (const it of posItems) {
      const k = it.contentKind ?? "paper";
      if (k === "news" || k === "blog") out.news_blog++;
      else out[k]++;
    }
    return out;
  }, [posItems]);

  const visiblePosItems = useMemo(() => {
    const q = posSearch.trim().toLowerCase();
    return posItems.filter((it) => {
      if (posFilter !== "all" && it.label !== posFilter) return false;
      const k = it.contentKind ?? "paper";
      if (!matchesKindFilter(k, posKindFilter)) return false;
      if (q && !`${it.title} ${it.titleOriginal ?? ""} ${it.journal ?? ""} ${it.sourceName} ${it.note ?? ""}`.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [posItems, posFilter, posKindFilter, posSearch]);
  const [activeTag, setActiveTag] = useState<string>("all");
  const [activeStatus, setActiveStatus] = useState<"all" | BookmarkReadingStatus>("all");
  const [activeKind, setActiveKind] = useState<KindFilterKey>("all");
  const [searchQ, setSearchQ] = useState<string>("");
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [synBusy, setSynBusy] = useState(false);
  const [synResult, setSynResult] = useState<SynthesisResponse | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draftTags, setDraftTags] = useState<string>("");
  const [draftNote, setDraftNote] = useState<string>("");
  const [metaBusy, setMetaBusy] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  const savePositiveNote = async (item: PositiveFeedbackItem) => {
    setPosBusyId(item.articleId);
    const clean = posNoteDraft.trim() || null;
    try {
      const res = item.origin === "hot" && item.hotItemId
        ? await fetch(`/api/site/evobio/hot-news/items/${encodeURIComponent(item.hotItemId)}/feedback`, {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ label: item.label, note: clean }),
          })
        : await fetch("/api/site/evobio/feedback", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ articleId: item.articleId, label: item.label, note: clean }),
          });
      if (res.ok) {
        if (item.origin !== "hot") {
          patchCachedFeedbackLabel(item.articleId, item.label, clean);
        }
        await fetch(`/api/site/evobio/bookmarks/${encodeURIComponent(item.articleId)}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ note: clean }),
        }).catch(() => {});
        setPosEditId(null);
        await Promise.all([loadPositiveFeedback(), loadBookmarkMeta()]);
        setNotice({ kind: "ok", text: "已更新批注并同步到收藏看板与本地 JSON 备份。" });
      }
    } finally {
      setPosBusyId(null);
    }
  };

  const runEnrichBookmarks = async (silent = false) => {
    if (enrichBusy) return;
    setEnrichBusy(true);
    if (!silent) setNotice({ kind: "ok", text: "正在将热点收藏入库、批量翻译英文标题并执行 10 字段自动解析..." });
    try {
      const res = await fetch("/api/site/evobio/bookmarks/enrich", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ forceRetry: !silent }),
      });
      if (!res.ok) {
        if (!silent) setNotice({ kind: "error", text: `翻译与解析失败（HTTP ${res.status}）` });
        return;
      }
      const json = (await res.json()) as {
        promoted?: number;
        translated?: number;
        parsed?: number;
        remainingTranslate?: number;
        remainingInsights?: number;
        releasedReceipts?: number;
        translateError?: string | null;
        autoAddedJournals?: Array<{ name: string; issn: string }>;
        skipped?: string;
      };
      const addedJournals = json.autoAddedJournals ?? [];
      if ((json.promoted ?? 0) > 0 || (json.translated ?? 0) > 0 || (json.parsed ?? 0) > 0 || addedJournals.length > 0 || !silent) {
        await hydrateStarredFromLocalServer();
        await Promise.all([loadBookmarkMeta(), loadPositiveFeedback()]);
      }
      const journalMsg = addedJournals.length > 0
        ? ` · 已自动补录未收录期刊：${addedJournals.map((j) => `《${j.name}》(${j.issn})`).join("、")}`
        : "";
      const releaseMsg = (json.releasedReceipts ?? 0) > 0 ? `已释放 ${json.releasedReceipts} 条卡住收据 · ` : "";
      if (!silent) {
        if (json.skipped === "model_calls_disabled") {
          setNotice({ kind: "ok", text: `已入库学术热点 ${json.promoted ?? 0} 篇${journalMsg}；当前 MODEL_CALLS_ENABLED 未开启，已跳过自动翻译与解析。` });
        } else {
          const tail = (json.remainingTranslate ?? 0) > 0 || (json.remainingInsights ?? 0) > 0
            ? `（队列仍剩待译 ${json.remainingTranslate ?? 0} / 待解析 ${json.remainingInsights ?? 0}，稍后刷新或后台自动继续）`
            : "";
          const errMsg = json.translateError ? ` · 翻译异常：${json.translateError}` : "";
          setNotice({
            kind: json.translateError ? "error" : "ok",
            text: `${releaseMsg}已完成：论文热点入库 ${json.promoted ?? 0} 篇 · 标题翻译 ${json.translated ?? 0} 篇 · 10字段解析 ${json.parsed ?? 0} 篇${journalMsg}${errMsg}${tail}`,
          });
        }
      } else if (addedJournals.length > 0) {
        setNotice({
          kind: "ok",
          text: `已自动将收藏中的未收录期刊加入追踪目录（/all 期刊目录）：${addedJournals.map((j) => `《${j.name}》(${j.issn})`).join("、")}，后续将自动抓取更新。`,
        });
      }
    } catch {
      if (!silent) setNotice({ kind: "error", text: "网络异常，自动翻译与解析暂未完成。" });
    } finally {
      setEnrichBusy(false);
    }
  };

  const loadBookmarkMeta = async () => {
    try {
      const res = await fetch("/api/site/evobio/bookmarks", { headers: { Accept: "application/json" } });
      if (!res.ok) return;
      const data = (await res.json()) as {
        items?: Array<{
          id: string;
          title?: string;
          tags?: string[];
          note?: string | null;
          readingStatus?: BookmarkReadingStatus;
          originalTitle?: string | null;
          hasInsights?: boolean;
          doi?: string | null;
          journal?: string | null;
          feedbackLabel?: string | null;
          feedbackNote?: string | null;
          contentKind?: ContentKind;
          projectNames?: string[];
          noteCount?: number;
        }>;
      };
      const map: Record<string, {
        tags: string[];
        note: string | null;
        readingStatus: BookmarkReadingStatus;
        originalTitle?: string | null;
        hasInsights?: boolean;
        doi?: string | null;
        journal?: string | null;
        feedbackLabel?: string | null;
        feedbackNote?: string | null;
        contentKind?: ContentKind;
        projectNames?: string[];
        noteCount?: number;
      }> = {};
      let needsEnrich = false;
      for (const item of data.items ?? []) {
        const hasZh = /[\u4e00-\u9fff]/.test(item.title ?? "");
        const kind = item.contentKind ?? "paper";
        const isPaper = kind === "paper" || kind === "preprint";
        if (item.id.startsWith("hot-item:") && isPaper) needsEnrich = true;
        else if (!item.id.startsWith("pi-work:") && !item.id.startsWith("hot-item:") && isPaper && (!hasZh || !item.hasInsights)) needsEnrich = true;
        else if (item.id.startsWith("hot-item:") && !hasZh) needsEnrich = true;
        map[item.id] = {
          tags: Array.isArray(item.tags) ? item.tags : [],
          note: item.note ?? item.feedbackNote ?? null,
          readingStatus: item.readingStatus && item.readingStatus in READING_STATUS_META ? item.readingStatus : "to_read",
          originalTitle: item.originalTitle ?? null,
          hasInsights: Boolean(item.hasInsights),
          doi: item.doi ?? null,
          journal: item.journal ?? null,
          feedbackLabel: item.feedbackLabel ?? null,
          feedbackNote: item.feedbackNote ?? null,
          contentKind: kind,
          projectNames: Array.isArray(item.projectNames) ? item.projectNames : [],
          noteCount: Number(item.noteCount ?? 0),
        };
      }
      setBookmarkMeta(map);
      if (needsEnrich && !autoEnrichStartedRef.current) {
        autoEnrichStartedRef.current = true;
        void runEnrichBookmarks(true);
      }
    } catch {
      // Ignore offline errors.
    }
  };

  const updateReadingStatus = async (id: string, nextStatus: BookmarkReadingStatus) => {
    const prev = bookmarkMeta[id] ?? { tags: [], note: null, readingStatus: "to_read" as BookmarkReadingStatus };
    setBookmarkMeta((p) => ({ ...p, [id]: { ...prev, readingStatus: nextStatus } }));
    try {
      const res = await fetch(`/api/site/evobio/bookmarks/${encodeURIComponent(id)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ readingStatus: nextStatus }),
      });
      if (!res.ok) {
        setBookmarkMeta((p) => ({ ...p, [id]: prev }));
        setNotice({ kind: "error", text: `更新阅读状态失败（HTTP ${res.status}）` });
      }
    } catch {
      setBookmarkMeta((p) => ({ ...p, [id]: prev }));
      setNotice({ kind: "error", text: "网络异常，请稍后重试。" });
    }
  };

  const toggleSelect = (id: string) => {
    setSelectedIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  const runBatchSynthesis = async (mode: "deterministic" | "llm") => {
    if (selectedIds.length === 0) return;
    setSynBusy(true);
    setSynResult(null);
    setNotice({ kind: "ok", text: mode === "llm" ? "正在提交后台综述合成任务…" : "正在生成零 Token 综述草稿…" });
    try {
      const res = await fetch("/api/site/evobio/synthesis/generate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          mode,
          sourceType: "bookmark_ids",
          articleIds: selectedIds.slice(0, 25),
          limit: Math.min(25, selectedIds.length),
        }),
      });
      const resolved = await resolveEvobioDemandResponse<SynthesisResponse>(res, {
        onStatus: (m) => setNotice({ kind: "ok", text: m }),
      });
      if (!resolved.ok || !resolved.data) {
        setNotice({ kind: "error", text: resolved.error ?? `合并合成失败（HTTP ${resolved.status}）` });
        return;
      }
      setSynResult(resolved.data);
      setNotice({
        kind: resolved.data.ok ? "ok" : "error",
        text: resolved.data.error ?? `已合并生成综述草稿（纳入 ${resolved.data.paperCount} 篇，消耗约 ${resolved.data.tokensUsed} tokens）。`,
      });
    } catch {
      setNotice({ kind: "error", text: "合并合成请求失败，请稍后重试。" });
    } finally {
      setSynBusy(false);
    }
  };

  useEffect(() => {
    if (!mounted) return;
    let cancelled = false;
    void hydrateStarredFromLocalServer().then((res) => {
      if (!cancelled) setServerSync(res);
      if (!cancelled && res.ok) void loadBookmarkMeta();
    });
    return () => {
      cancelled = true;
    };
  }, [mounted]);

  const allUserTags = useMemo(() => {
    const set = new Set<string>(PRESET_TAGS);
    for (const meta of Object.values(bookmarkMeta)) {
      for (const tag of meta.tags) set.add(tag);
    }
    return [...set];
  }, [bookmarkMeta]);

  const openMetaEditor = (id: string) => {
    const meta = bookmarkMeta[id] ?? { tags: [], note: null, readingStatus: "to_read" as BookmarkReadingStatus };
    setEditingId(id);
    setDraftTags(meta.tags.join(", "));
    setDraftNote(meta.note ?? "");
  };

  const toggleDraftTag = (tag: string) => {
    const list = draftTags.split(/[,，]/).map((s) => s.trim()).filter(Boolean);
    const exists = list.some((t) => t.toLowerCase() === tag.toLowerCase());
    const next = exists ? list.filter((t) => t.toLowerCase() !== tag.toLowerCase()) : [...list, tag];
    setDraftTags(next.join(", "));
  };

  const saveBookmarkMeta = async (id: string) => {
    setMetaBusy(true);
    try {
      const tags = draftTags.split(/[,，]/).map((s) => s.trim().replace(/^#+/, "")).filter(Boolean).slice(0, 10);
      const note = draftNote.trim() || null;
      const res = await fetch(`/api/site/evobio/bookmarks/${encodeURIComponent(id)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ tags, note }),
      });
      if (!res.ok) {
        setNotice({ kind: "error", text: `保存标签/批注失败（HTTP ${res.status}）` });
        return;
      }
      setBookmarkMeta((prev) => ({
        ...prev,
        [id]: {
          ...prev[id],
          tags,
          note,
          feedbackNote: note,
          readingStatus: prev[id]?.readingStatus && prev[id].readingStatus !== "to_read"
            ? prev[id].readingStatus
            : (note ? "annotated" : (prev[id]?.readingStatus ?? "to_read")),
        },
      }));
      const fbLabel = bookmarkMeta[id]?.feedbackLabel;
      if (fbLabel === "must_read" || fbLabel === "useful" || fbLabel === "neutral" || fbLabel === "noise") {
        patchCachedFeedbackLabel(id, fbLabel, note);
      }
      setEditingId(null);
      setNotice({ kind: "ok", text: "已保存标签与批注，并同步到本地 JSON 与阅读反馈库。" });
    } catch {
      setNotice({ kind: "error", text: "网络异常，请稍后重试。" });
    } finally {
      setMetaBusy(false);
    }
  };
  // EvoBioRadar V6.0: analyze localStorage starred items to gently nudge personal research preferences.
  type StarAnalysis = {
    analyzedCount: number;
    topTopics: Array<{ slug: string; label: string; starHits: number; stepDelta: number; nextDelta: number; currentWeight: number; nextWeight: number }>;
    suggestedKeywords: string[];
    suggestedLabs: Array<{ name: string; count: number; sampleTitle: string }>;
    currentCustomKeywords: string[];
    currentCustomTaxa: string[];
  };
  const [prefBusy, setPrefBusy] = useState(false);
  const [prefMsg, setPrefMsg] = useState<string | null>(null);
  const [starAnalysis, setStarAnalysis] = useState<StarAnalysis | null>(null);
  const [pickedKw, setPickedKw] = useState<Record<string, boolean>>({});

  const analyzeStars = async () => {
    setPrefBusy(true);
    setPrefMsg(null);
    try {
      const res = await fetch("/api/site/evobio/preferences/analyze-stars", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ articleIds: starred.map((s) => s.id) }),
      });
      if (!res.ok) {
        setPrefMsg(`解析失败（HTTP ${res.status}）`);
        return;
      }
      const json = (await res.json()) as StarAnalysis;
      setStarAnalysis(json);
      const nextPicked: Record<string, boolean> = {};
      for (const kw of json.suggestedKeywords) nextPicked[kw] = true;
      setPickedKw(nextPicked);
      setPrefMsg(`已解析 ${json.analyzedCount} 篇有效研究（含收藏与正向阅读标注）。确认下方小步长微调后点击「采纳本次微调」。`);
    } catch {
      setPrefMsg("网络异常，请稍后重试。");
    } finally {
      setPrefBusy(false);
    }
  };

  const applyStarNudge = async () => {
    if (!starAnalysis) return;
    setPrefBusy(true);
    setPrefMsg(null);
    try {
      const deltas: Record<string, number> = {};
      for (const t of starAnalysis.topTopics) {
        if (t.nextDelta !== 0) deltas[t.slug] = t.nextDelta;
      }
      const chosenKw = starAnalysis.suggestedKeywords.filter((kw) => pickedKw[kw]);
      const mergedKw = [...new Set([...starAnalysis.currentCustomKeywords, ...chosenKw])];
      const res = await fetch("/api/site/evobio/preferences/apply", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          topicWeightDeltas: deltas,
          customKeywords: mergedKw,
          source: "starred",
          starredCount: starred.length,
          note: `收藏解析渐进微调（${starAnalysis.analyzedCount} 篇）`,
        }),
      });
      if (!res.ok) {
        setPrefMsg(`应用失败（HTTP ${res.status}）`);
        return;
      }
      const done = (await res.json()) as { rescored: number };
      setPrefMsg(`已采纳小步长偏好微调，并重算最近 ${done.rescored} 篇论文的相关性分。随时可一键撤销。`);
      setStarAnalysis(null);
    } catch {
      setPrefMsg("网络异常，请稍后重试。");
    } finally {
      setPrefBusy(false);
    }
  };

  const rollbackPref = async () => {
    setPrefBusy(true);
    setPrefMsg(null);
    try {
      const res = await fetch("/api/site/evobio/preferences/rollback", { method: "POST" });
      if (!res.ok) {
        setPrefMsg(`回滚失败（HTTP ${res.status}）`);
        return;
      }
      const done = (await res.json()) as { ok: boolean; rescored: number };
      setPrefMsg(done.ok ? `已撤销上次偏好微调并重算最近 ${done.rescored} 篇。` : "暂无可撤销的历史微调记录。");
    } catch {
      setPrefMsg("网络异常，请稍后重试。");
    } finally {
      setPrefBusy(false);
    }
  };
  // A row taken out here stays where it was, faded, for as long as the reader is on this page: pressing its
  // bookmark again puts it back as it was. It is gone the next time the page opens.
  const [removed, setRemoved] = useState<Array<{ item: StarredItem; index: number }>>([]);
  const [archivedLocalIds, setArchivedLocalIds] = useState<Set<string>>(() => new Set());
  const kindCounts = useMemo(() => {
    const out = { paper: 0, preprint: 0, software: 0, news_blog: 0 };
    for (const s of starred) {
      const k = inferBookmarkKind(s.id, s.sourceName, bookmarkMeta[s.id]?.contentKind);
      if (k === "news" || k === "blog") out.news_blog++;
      else out[k]++;
    }
    return out;
  }, [starred, bookmarkMeta]);

  const rows = useMemo(() => {
    const list = starred.map((item) => ({ item, on: true }));
    for (const r of [...removed].sort((a, b) => a.index - b.index)) {
      if (!starred.some((s) => s.id === r.item.id)) list.splice(Math.min(r.index, list.length), 0, { item: r.item, on: false });
    }
    const q = searchQ.trim().toLowerCase();
    return list.filter(({ item }) => {
      if (archivedLocalIds.has(item.id)) return false;
      const meta = bookmarkMeta[item.id] ?? { tags: [], note: null, readingStatus: "to_read" as BookmarkReadingStatus };
      const k = inferBookmarkKind(item.id, item.sourceName, meta.contentKind);
      if (!matchesKindFilter(k, activeKind)) return false;
      if (activeStatus !== "all" && meta.readingStatus !== activeStatus) return false;
      if (activeTag !== "all" && !meta.tags.some((tag) => tag.toLowerCase() === activeTag.toLowerCase())) return false;
      if (q) {
        const hay = `${item.title} ${meta.originalTitle ?? ""} ${item.summary ?? ""} ${item.sourceName} ${meta.tags.join(" ")} ${meta.note ?? ""} ${(meta.projectNames ?? []).join(" ")}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [starred, removed, archivedLocalIds, activeKind, activeTag, activeStatus, searchQ, bookmarkMeta]);
  useEffect(() => {
    setBookmarkPage(1);
  }, [activeKind, activeTag, activeStatus, searchQ]);
  const pagedRows = useMemo(
    () => (bookmarkShowAll ? rows : rows.slice((bookmarkPage - 1) * STARRED_PAGE_SIZE, bookmarkPage * STARRED_PAGE_SIZE)),
    [rows, bookmarkShowAll, bookmarkPage],
  );
  const unstar = (item: StarredItem, index: number) => {
    setRemoved((rs) => [...rs.filter((r) => r.item.id !== item.id), { item, index }]);
    removeStar(item.id);
  };
  // Put back, its bookmark bumps as it does on a card.
  const [bumped, setBumped] = useState<Record<string, number>>({});
  const restar = (item: StarredItem) => {
    if (restoreStar(item)) {
      setRemoved((rs) => rs.filter((r) => r.item.id !== item.id));
      setBumped((b) => ({ ...b, [item.id]: (b[item.id] ?? 0) + 1 }));
    }
    else setNotice({ kind: "error", text: t("没能放回收藏：收藏已满 500 条，或浏览器存储不可用。", "Couldn't put it back: Saved is full (500 items), or browser storage isn't available.") });
  };

  const starredIds = starred.map((s) => s.id).join(",");
  const checked = useRef(new Set<string>());
  const localeRequest = useRef<AbortController | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    localeRequest.current = controller;
    checked.current = new Set();
    setAvailability({});
    return () => controller.abort();
  }, [locale]);

  useEffect(() => {
    if (!mounted || !starredIds) return;
    const signal = localeRequest.current!.signal;
    const fetched = checked.current;
    const ids = starredIds.split(",").filter((id) => !id.startsWith("pi-work:") && !id.startsWith("hot-item:") && !fetched.has(id));
    for (let i = 0; i < ids.length; i += 100) {
      const batch = ids.slice(i, i + 100);
      for (const id of batch) fetched.add(id);
      void fetch(apiIn(`/items/availability?ids=${encodeURIComponent(batch.join(","))}`, locale), { signal })
        .then(async (res) => {
          if (!res.ok) throw new Error(String(res.status));
          const part = await res.json() as Record<string, ItemAvailability>;
          if (!signal.aborted) setAvailability((old) => ({ ...old, ...part }));
        }).catch(() => {
          for (const id of batch) fetched.delete(id);
        });
    }
  }, [mounted, starredIds, locale]);

  // Back from an item: the list renders only after mounting (it lives in this browser), so the
  // position comes back once it is there, by the same card anchor the other lists use.
  const historyKey = useLocation().key;
  useLayoutEffect(() => {
    if (!mounted || starred.length === 0) return;
    const snap = readSnapshot<null>(historyKey);
    if (snap) restoreAnchor(snap.anchor, snap.scrollY);
  }, [mounted, historyKey]);
  useSaveOnLeave(historyKey, () => null);

  const doExport = () => {
    const blob = new Blob([JSON.stringify(exportBundle(), null, 2)], { type: "application/json" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `${SITE.mcpPrefix}-local-data-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(a.href);
  };

  const doImport = async (file: File | undefined) => {
    if (!file) return;
    try {
      const report = importBundle(await file.text());
      setNotice({ kind: report.readFailed ? "error" : "ok", text: t(`导入完成：${reportText(report, t)}`, `Import complete: ${reportText(report, t)}.`) });
    } catch (e) {
      setNotice({ kind: "error", text: e instanceof ImportError ? t(e.reason) : t(e instanceof Error ? e.message : "导入失败", "Import failed.") });
    }
  };

  // Imports from elsewhere that the site's modules offer.
  const importFrom = (run: () => Promise<{ ok: boolean; text: Text }>) =>
    run().then(
      (r) => setNotice({ kind: r.ok ? "ok" : "error", text: t(r.text) }),
      (err: Error) => setNotice({ kind: "error", text: err.message }),
    );
  // A module's import named in Chinese only (its site was Chinese only) stays off English pages.
  const imports = webModules().flatMap((m) => m.starredImports ?? []).filter((i) => locale === "zh" || typeof i.label !== "string");

  const action = "inline-flex min-h-11 items-center text-ui-caption-lg text-ink-3 transition-colors hover:text-accent lg:min-h-0 touch:min-h-11";
  const Account = webModules().find((m) => m.account)?.account;
  const localNote = (
    <div className="flex flex-col gap-2 rounded-tile border border-line bg-surface px-4 py-2.5 text-ui-caption-lg text-ink-3 sm:flex-row sm:items-center sm:justify-between">
      <p>
        {t(
          "无需登录、不上传外部云端：收藏自动双写保存到本机 PostgreSQL 数据库与本地 JSON 文件（.data/bookmarks/evobio-bookmarks.json），清除浏览器缓存或换本机浏览器也不会丢失。",
          "No sign-in or external cloud: saved items are dual-written to local PostgreSQL and a local JSON file (.data/bookmarks/evobio-bookmarks.json), so clearing browser cache or switching local browsers won't lose them.",
        )}
        {serverSync?.ok && (
          <span className="ml-2 inline-flex items-center rounded-full bg-bg-sunk px-2 py-0.5 text-ui-caption text-ink-2">
            {t(
              `本机已同步 ${serverSync.serverCount} 条${serverSync.restoredFromServer > 0 ? `（刚从本机恢复 ${serverSync.restoredFromServer} 条）` : ""}${serverSync.pushedToServer > 0 ? `（刚补传 ${serverSync.pushedToServer} 条）` : ""}`,
              `${serverSync.serverCount} synced locally${serverSync.restoredFromServer > 0 ? ` (restored ${serverSync.restoredFromServer})` : ""}${serverSync.pushedToServer > 0 ? ` (backed up ${serverSync.pushedToServer})` : ""}`,
            )}
          </span>
        )}
      </p>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 shrink-0">
        <a
          href={`/api/site/evobio/bookmarks/export?format=bibtex${activeTag !== "all" ? `&tag=${encodeURIComponent(activeTag)}` : ""}`}
          download="evobioradar-bookmarks.bib"
          className="text-ui-caption font-medium text-accent hover:text-accent-ink"
        >
          {t("导出 BibTeX", "BibTeX (.bib)")}
        </a>
        <a
          href={`/api/site/evobio/bookmarks/export?format=markdown${activeTag !== "all" ? `&tag=${encodeURIComponent(activeTag)}` : ""}`}
          download="evobioradar-bookmarks.md"
          className="text-ui-caption font-medium text-accent hover:text-accent-ink"
        >
          {t("导出 Markdown", "Markdown (.md)")}
        </a>
        <a
          href="/api/site/evobio/bookmarks/export"
          download="evobioradar-bookmarks.json"
          className="text-ui-caption font-medium text-ink-2 hover:text-accent"
        >
          {t("JSON 备份", "JSON backup")}
        </a>
      </div>
    </div>
  );
  return (
    <div className="pb-12">
      <PhoneBar back={BACK} title={t("收藏", "Saved")} />
      <WriteProtectUnlockBanner />
      <header className="flex flex-col gap-2 pb-4 pt-3 sm:flex-row sm:items-start sm:justify-between lg:pt-1">
        <div>
          <h1 data-page-title="" className="text-ui-heading-lg font-semibold leading-[1.3] text-ink">{t("收藏", "Saved")}</h1>
          <p className="mt-1.5 text-ui-label text-ink-3">{t(`收藏的 ${SITE.name} 内容，适合稍后阅读和回看。`, `What you've saved on ${SITE.name}, to read later or come back to.`)}</p>
        </div>
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 sm:pt-1.5">
          {imports.map((i) => (
            <button key={t(i.label)} type="button" onClick={() => importFrom(i.run)} className={action}>
              {t(i.label)}
            </button>
          ))}
          <button type="button" onClick={() => fileRef.current?.click()} className={action}>
            {t("导入文件", "Import file")}
          </button>
          {mounted && starred.length > 0 && (
            <button type="button" onClick={doExport} className={`${action} inline-flex items-center gap-1`}>
              {t(<><IconDownload size={13} /> 导出</>, <><IconDownload size={13} /> Export</>)}
            </button>
          )}
          <input ref={fileRef} type="file" accept="application/json,.json" className="sr-only" onChange={(e) => { void doImport(e.target.files?.[0]); e.target.value = ""; }} />
        </div>
      </header>
      {Account ? <Account place="starred" /> : localNote}
      <nav className="mt-3 flex flex-wrap gap-2 text-ui-caption">
        <button
          type="button"
          onClick={() => setPageView("bookmarks")}
          className={`rounded-full px-3.5 py-1.5 font-medium transition-colors ${pageView === "bookmarks" ? "bg-ink text-bg" : "border border-line bg-surface text-ink-2 hover:text-ink"}`}
        >
          ★ 收藏看板 ({starred.length})
        </button>
        <button
          type="button"
          onClick={() => setPageView("positive")}
          className={`rounded-full px-3.5 py-1.5 font-medium transition-colors ${pageView === "positive" ? "bg-ink text-bg" : "border border-line bg-surface text-ink-2 hover:text-ink"}`}
        >
          必读 / 有用 标注库 ({posCounts.total})
        </button>
        {mounted && starred.length > 0 && (
          <button
            type="button"
            disabled={enrichBusy}
            onClick={() => void runEnrichBookmarks(false)}
            className="ml-auto rounded-full border border-accent/40 bg-accent/10 px-3 py-1.5 font-medium text-accent transition-colors hover:bg-accent/15 disabled:opacity-50"
            title="自动入库热点收藏、批量翻译英文标题并执行 10 字段解析（受控制台 Token 监控）"
          >
            {enrichBusy ? "正在翻译与解析..." : "↻ 刷新翻译与解析"}
          </button>
        )}
      </nav>
      {pageView === "positive" && (
        <section className="mt-3 space-y-3">
          <div className="flex flex-wrap items-center gap-1.5 text-ui-caption" role="group" aria-label="标注内容分类筛选">
            {([
              ["all", `全部类型 (${posItems.length})`],
              ["paper", `期刊论文 (${posKindCounts.paper})`],
              ["preprint", `预印本 (${posKindCounts.preprint})`],
              ["software", `生信软件 (${posKindCounts.software})`],
              ["news_blog", `资讯与博客 (${posKindCounts.news_blog})`],
            ] as Array<[KindFilterKey, string]>).map(([key, label]) => (
              <button
                key={key}
                type="button"
                onClick={() => setPosKindFilter(key)}
                className={`rounded-full border px-2.5 py-1 font-medium transition-colors ${posKindFilter === key ? "border-accent bg-accent text-white" : "border-line bg-surface text-ink-3 hover:border-accent hover:text-ink"}`}
              >
                {label}
              </button>
            ))}
          </div>
          <div className="flex flex-wrap items-center gap-2 text-ui-caption">
            {([
              ["all", `全部 (${posCounts.total})`],
              ["must_read", `必读 (${posCounts.mustRead})`],
              ["useful", `有用 (${posCounts.useful})`],
            ] as const).map(([key, label]) => (
              <button
                key={key}
                type="button"
                onClick={() => setPosFilter(key)}
                className={`rounded-full px-2.5 py-1 font-medium transition-colors ${posFilter === key ? "bg-accent text-white" : "border border-line bg-surface text-ink-3 hover:text-ink"}`}
              >
                {label}
              </button>
            ))}
            <input
              type="search"
              value={posSearch}
              onChange={(e) => setPosSearch(e.target.value)}
              placeholder="搜标题、期刊或批注..."
              className="min-w-[200px] flex-1 rounded-full border border-line bg-surface px-3 py-1 text-ink placeholder:text-ink-4 focus:border-accent focus:outline-none"
            />
          </div>
          {posLoading && posItems.length === 0 ? (
            <p className="py-8 text-center text-ui-caption text-ink-4">正在读取必读与有用标注...</p>
          ) : visiblePosItems.length === 0 ? (
            <div className="rounded-card border border-dashed border-line-strong px-6 py-10 text-center text-ui-label text-ink-3">
              暂无「必读」或「有用」标注。在精选、全部或热点列表中点「必读」会自动加入收藏，点「有用」会集中收在这里并按论文/资讯分开展示。
            </div>
          ) : (
            <ul className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
              {visiblePosItems.map((it) => {
                const alreadyStarred = it.isStarred || starred.some((s) => s.id === it.articleId);
                const k = it.contentKind ?? "paper";
                const kMeta = CONTENT_KIND_META[k];
                return (
                  <li key={it.articleId} className="card flex h-full min-w-0 flex-col space-y-2 p-3.5">
                    <div className="flex flex-wrap items-center gap-2 text-ui-caption text-ink-4">
                      <span className={`rounded-full border px-2 py-0.5 text-[11px] font-medium ${kMeta.cls}`}>
                        {kMeta.label}
                      </span>
                      <span className={`rounded-full px-2 py-0.5 font-medium ${it.label === "must_read" ? "border border-rose-400/40 bg-rose-500/10 text-rose-700 dark:text-rose-300" : "border border-emerald-400/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300"}`}>
                        {it.label === "must_read" ? "必读" : "有用"}
                      </span>
                      <span className="font-medium text-ink-3">{it.journal || it.sourceName}</span>
                      {it.publishedAt && <span className="num">· {it.publishedAt.slice(0, 10)}</span>}
                      {it.scientificScore !== null && <span className="num">· 科学分 {it.scientificScore}</span>}
                      {it.relevanceScore !== null && <span className="num">· 相关 {it.relevanceScore}</span>}
                      {alreadyStarred && <span className="ml-auto text-accent">★ 已在收藏</span>}
                    </div>
                    <h2 className="line-clamp-2 text-ui-body-plus font-semibold leading-snug text-ink">
                      {it.origin === "hot" && it.url ? (
                        <a href={it.url} target="_blank" rel="noopener noreferrer" className="hover:text-accent">
                          {it.title}
                          <span className="ml-1.5 inline-block rounded border border-sky-400/35 bg-sky-500/10 px-1.5 py-0 text-[11px] font-medium text-sky-700 dark:text-sky-300">
                            外链 ↗
                          </span>
                        </a>
                      ) : (
                        <Link to={`/items/${it.articleId}`} className="hover:text-accent">{it.title}</Link>
                      )}
                    </h2>
                    {it.titleOriginal && (
                      <p className="text-ui-caption leading-snug text-ink-4">{it.titleOriginal}</p>
                    )}
                    {it.summary && <p className="line-clamp-2 text-ui-body-sm leading-relaxed text-ink-3">{it.summary}</p>}
                    {it.note && <p className="rounded-lg bg-bg-sunk px-2.5 py-1.5 text-ui-caption-lg text-ink-2">批注：{it.note}</p>}
                    {posEditId === it.articleId && (
                      <div className="flex flex-wrap gap-2 text-ui-caption">
                        <input
                          type="text"
                          value={posNoteDraft}
                          onChange={(e) => setPosNoteDraft(e.target.value)}
                          maxLength={600}
                          placeholder="输入或修改本篇批注..."
                          className="min-w-[200px] flex-1 rounded-lg border border-line bg-bg px-2.5 py-1 text-ink focus:border-accent focus:outline-none"
                        />
                        <button
                          type="button"
                          disabled={posBusyId === it.articleId}
                          onClick={() => void savePositiveNote(it)}
                          className="rounded-md bg-ink px-3 py-1 font-medium text-bg hover:opacity-90 disabled:opacity-50"
                        >
                          保存批注
                        </button>
                        <button type="button" onClick={() => setPosEditId(null)} className="rounded-md border border-line px-2 py-1 text-ink-3">
                          取消
                        </button>
                      </div>
                    )}
                    <div className="mt-auto flex flex-wrap items-center gap-2 border-t border-line-soft pt-2 text-ui-caption">
                      {!alreadyStarred && (
                        <button
                          type="button"
                          onClick={() => promoteToStarred(it)}
                          className="rounded-md bg-accent px-2.5 py-1 font-medium text-white hover:opacity-90"
                        >
                          ★ 加入收藏
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => {
                          if (posEditId === it.articleId) setPosEditId(null);
                          else {
                            setPosEditId(it.articleId);
                            setPosNoteDraft(it.note ?? "");
                          }
                        }}
                        className="rounded-md border border-line bg-bg px-2.5 py-1 text-ink-2 hover:border-accent hover:text-accent"
                      >
                        {it.note ? "修改批注" : "添加批注"}
                      </button>
                      <button
                        type="button"
                        disabled={posBusyId === it.articleId}
                        onClick={() => void changePositiveLabel(it, it.label === "must_read" ? "useful" : "must_read")}
                        className="rounded-md border border-line bg-bg px-2.5 py-1 text-ink-2 hover:border-accent hover:text-accent disabled:opacity-50"
                      >
                        改为{it.label === "must_read" ? "有用" : "必读"}
                      </button>
                      <button
                        type="button"
                        disabled={posBusyId === it.articleId}
                        onClick={() => void changePositiveLabel(it, "neutral")}
                        className="rounded-md border border-line bg-bg px-2.5 py-1 text-ink-3 hover:text-ink disabled:opacity-50"
                      >
                        移入归档（一般）
                      </button>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
          <LoadMoreBar
            loaded={posItems.length}
            total={Math.max(posTotal, posCounts.total)}
            hasMore={posHasMore}
            loading={posLoadingMore}
            stepLabel={`加载更多 (+${POS_PAGE_SIZE})`}
            onLoadMore={() => void loadMorePositive(POS_PAGE_SIZE)}
            onLoadAll={() => void loadMorePositive(200)}
          />
        </section>
      )}
      {pageView === "bookmarks" && mounted && (
        <section className="mt-3 space-y-2.5 rounded-tile border border-line bg-surface p-3.5 text-ui-caption-lg">
          <div className="flex flex-wrap items-center gap-2">
            <span className="shrink-0 font-semibold text-ink">+ 按 DOI 添加文献</span>
            <input
              type="text"
              value={doiInput}
              onChange={(e) => setDoiInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  void importByDoi();
                }
              }}
              placeholder="粘贴 DOI，如 10.1038/s41586-024-00001-x 或 https://doi.org/..."
              className="min-w-[220px] flex-1 rounded-lg border border-line bg-bg px-3 py-1.5 text-ink placeholder:text-ink-4 focus:border-accent focus:outline-none"
            />
            <button
              type="button"
              disabled={doiBusy}
              onClick={() => void importByDoi()}
              className="rounded-lg bg-accent px-3 py-1.5 text-ui-caption font-medium text-white hover:opacity-90 disabled:opacity-50"
            >
              {doiBusy ? "检索入库中..." : "检索并收藏 (0 Token)"}
            </button>
            <button
              type="button"
              onClick={() => setDoiShowMore((v) => !v)}
              className="rounded-lg border border-line bg-bg px-2.5 py-1.5 text-ui-caption text-ink-3 hover:text-ink"
            >
              {doiShowMore ? "收起选项 ▴" : "标签/批注 ▾"}
            </button>
            <button
              type="button"
              onClick={() => setShowBatch((v) => !v)}
              className={`rounded-lg border px-2.5 py-1.5 text-ui-caption font-medium transition-colors ${
                showBatch ? "border-accent bg-accent/10 text-accent" : "border-line bg-bg text-ink-2 hover:border-accent hover:text-accent"
              }`}
            >
              {showBatch ? "收起批量导入 ▴" : "批量导入 / Zotero ▾"}
            </button>
          </div>
          {showBatch && (
            <div className="space-y-2.5 border-t border-line-soft pt-2.5 text-ui-caption">
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => zoteroFileRef.current?.click()}
                  className="rounded-lg border border-line bg-bg px-2.5 py-1 font-medium text-ink-2 hover:border-accent hover:text-accent"
                >
                  选择 Zotero 导出文件（.bib / .ris / .csv / .json）
                </button>
                <input
                  ref={zoteroFileRef}
                  type="file"
                  accept=".bib,.ris,.csv,.json,.txt"
                  className="sr-only"
                  onChange={(e) => {
                    void onZoteroFilePicked(e.target.files?.[0]);
                    e.target.value = "";
                  }}
                />
                {batchFile && <span className="rounded bg-bg-sunk px-2 py-0.5 text-ink-2">已加载：{batchFile}</span>}
                <span className="text-ink-4">或直接在下方粘贴（单次最多 100 篇，自动去重）</span>
              </div>
              <textarea
                rows={5}
                value={batchText}
                onChange={(e) => setBatchText(e.target.value)}
                placeholder="支持粘贴 Zotero 导出的 BibTeX (@article{...})、RIS (TY  - JOUR)、CSV、CSL JSON，或每行一个 DOI / https://doi.org/..."
                className="w-full rounded-lg border border-line bg-bg px-3 py-2 font-mono text-[12px] leading-relaxed text-ink placeholder:font-sans placeholder:text-ink-4 focus:border-accent focus:outline-none"
              />
              <div className="flex flex-wrap items-center justify-between gap-2">
                <label className="inline-flex cursor-pointer items-center gap-1.5 text-ink-2">
                  <input type="checkbox" checked={doiMustRead} onChange={(e) => setDoiMustRead(e.target.checked)} className="accent-accent" />
                  全部同时标为必读（复用上方「标签/批注」栏中的共同标签）
                </label>
                <div className="flex items-center gap-2">
                  {batchText && (
                    <button type="button" onClick={() => { setBatchText(""); setBatchFile(null); setBatchRes(null); }} className="rounded-lg border border-line px-2.5 py-1 text-ink-3 hover:text-ink">
                      清空
                    </button>
                  )}
                  <button
                    type="button"
                    disabled={batchBusy}
                    onClick={() => void runBatchImport()}
                    className="rounded-lg bg-ink px-3.5 py-1.5 font-medium text-bg hover:opacity-90 disabled:opacity-50"
                  >
                    {batchBusy ? "正在批量检索入库..." : "开始批量导入 (0 Token)"}
                  </button>
                </div>
              </div>
              {batchRes && (
                <div className="space-y-1.5 rounded-lg border border-line-soft bg-bg-sunk/40 p-2.5">
                  <div className="num font-medium text-ink">
                    格式：{batchRes.format.toUpperCase()} · 共 {batchRes.total} 篇 · 新入库 {batchRes.created} · 复用 {batchRes.reused} · 失败 {batchRes.failed}
                  </div>
                  {batchRes.items.length > 0 && (
                    <ul className="max-h-[180px] space-y-1 overflow-y-auto pr-1 text-[11px]">
                      {batchRes.items.map((it, idx) => (
                        <li key={`${it.doi ?? it.title}-${idx}`} className="flex items-center gap-2">
                          <span className={`shrink-0 rounded px-1.5 py-0 ${
                            it.status === "created" ? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300" :
                            it.status === "reused" ? "bg-sky-500/15 text-sky-700 dark:text-sky-300" :
                            "bg-rose-500/15 text-rose-700 dark:text-rose-300"
                          }`}>
                            {it.status === "created" ? "新入库" : it.status === "reused" ? "已复用" : "失败"}
                          </span>
                          {it.articleId ? (
                            <Link to={`/items/${it.articleId}`} className="min-w-0 flex-1 truncate text-ink hover:text-accent hover:underline">
                              {it.title}
                            </Link>
                          ) : (
                            <span className="min-w-0 flex-1 truncate text-ink-3" title={it.error}>{it.title}{it.error ? `（${it.error}）` : ""}</span>
                          )}
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              )}
            </div>
          )}
          {doiShowMore && (
            <div className="grid gap-2 border-t border-line-soft pt-2.5 text-ui-caption sm:grid-cols-[1fr_1.4fr_auto]">
              <input
                type="text"
                value={doiTags}
                onChange={(e) => setDoiTags(e.target.value)}
                placeholder="可选标签（逗号分隔，如 WGD, 基金素材）"
                className="rounded-lg border border-line bg-bg px-2.5 py-1.5 text-ink placeholder:text-ink-4"
              />
              <input
                type="text"
                value={doiNote}
                onChange={(e) => setDoiNote(e.target.value)}
                placeholder="可选初始批注（如：核心方法对比文献）"
                className="rounded-lg border border-line bg-bg px-2.5 py-1.5 text-ink placeholder:text-ink-4"
              />
              <label className="inline-flex cursor-pointer items-center gap-1.5 px-1 text-ink-2">
                <input type="checkbox" checked={doiMustRead} onChange={(e) => setDoiMustRead(e.target.checked)} className="accent-accent" />
                同时标为必读
              </label>
            </div>
          )}
          {doiResult && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-emerald-500/30 bg-emerald-500/[0.06] px-3 py-2 text-ui-caption">
              <span className="min-w-0 flex-1 truncate text-ink-2">
                已入库：<strong className="text-ink">{doiResult.title}</strong>
                <span className="ml-1.5 text-ink-4">({doiResult.provider})</span>
              </span>
              <Link to={`/items/${doiResult.articleId}`} className="shrink-0 font-medium text-accent hover:underline">
                进入精读与拆解 →
              </Link>
            </div>
          )}
        </section>
      )}
      {pageView === "bookmarks" && mounted && starred.length > 0 && (
        <section className="mt-3 space-y-2.5 rounded-tile border border-line bg-surface p-4 text-ui-caption-lg">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <div className="font-semibold text-ink">从收藏渐进微调研究偏好</div>
              <p className="mt-0.5 text-ui-caption text-ink-3">
                解析你收藏的论文（合并正向阅读标注），以阻尼小步长（单次 ±2~4 分）慢慢微调专题权重与自定义词，防止信息茧房。
              </p>
            </div>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                disabled={prefBusy}
                onClick={() => void analyzeStars()}
                className="rounded-lg bg-accent px-3 py-1.5 text-ui-caption font-medium text-white hover:opacity-90 disabled:opacity-50"
              >
                解析我的收藏 ({starred.length})
              </button>
              <button
                type="button"
                disabled={prefBusy}
                onClick={() => void rollbackPref()}
                className="rounded-lg border border-line px-2.5 py-1.5 text-ui-caption text-ink-2 hover:text-ink disabled:opacity-50"
              >
                撤销上次微调
              </button>
            </div>
          </div>
          {prefMsg && <p className="rounded-lg bg-bg-sunk px-3 py-1.5 text-ui-caption text-ink-2">{prefMsg}</p>}
          {starAnalysis && (
            <div className="space-y-3 border-t border-line-soft pt-2.5">
              {starAnalysis.topTopics.some((t) => t.stepDelta !== 0 || t.starHits > 0) && (
                <div>
                  <div className="mb-1 text-ui-caption font-semibold text-ink-3">建议小步长权重变化（预览）</div>
                  <div className="flex flex-wrap gap-1.5">
                    {starAnalysis.topTopics
                      .filter((t) => t.stepDelta !== 0 || t.starHits > 0)
                      .slice(0, 8)
                      .map((t) => (
                        <span key={t.slug} className="rounded-md bg-bg-sunk px-2 py-1 text-ui-caption text-ink-2">
                          {t.label}：{t.currentWeight} → <strong className={t.stepDelta > 0 ? "text-emerald-700 dark:text-emerald-400" : t.stepDelta < 0 ? "text-rose-700 dark:text-rose-400" : "text-ink"}>{t.nextWeight}</strong>
                          {t.stepDelta !== 0 ? ` (${t.stepDelta > 0 ? "+" : ""}${t.stepDelta})` : ""}
                        </span>
                      ))}
                  </div>
                </div>
              )}
              {starAnalysis.suggestedKeywords.length > 0 && (
                <div>
                  <div className="mb-1 text-ui-caption font-semibold text-ink-3">新出现的候选关注词（勾选后加入）</div>
                  <div className="flex flex-wrap gap-2">
                    {starAnalysis.suggestedKeywords.map((kw) => (
                      <label key={kw} className="inline-flex cursor-pointer items-center gap-1 rounded-full border border-line px-2.5 py-0.5 text-ui-caption">
                        <input
                          type="checkbox"
                          checked={Boolean(pickedKw[kw])}
                          onChange={(e) => setPickedKw((prev) => ({ ...prev, [kw]: e.target.checked }))}
                        />
                        {kw}
                      </label>
                    ))}
                  </div>
                </div>
              )}
              {starAnalysis.suggestedLabs.length > 0 && (
                <div>
                  <div className="mb-1 text-ui-caption font-semibold text-ink-3">收藏中反复出现的机构（可前往 /labs 追踪）</div>
                  <div className="flex flex-wrap gap-1.5">
                    {starAnalysis.suggestedLabs.map((l) => (
                      <Link key={l.name} to="/labs" className="chip hover:border-accent hover:text-accent">
                        {l.name} ({l.count})
                      </Link>
                    ))}
                  </div>
                </div>
              )}
              <div className="flex flex-wrap gap-2 pt-1">
                <button
                  type="button"
                  disabled={prefBusy}
                  onClick={() => void applyStarNudge()}
                  className="rounded-lg bg-ink px-3 py-1.5 text-ui-caption font-medium text-bg hover:opacity-90 disabled:opacity-50"
                >
                  采纳本次微调
                </button>
                <button
                  type="button"
                  onClick={() => setStarAnalysis(null)}
                  className="px-2 py-1.5 text-ui-caption text-ink-4 hover:text-ink"
                >
                  取消预览
                </button>
              </div>
            </div>
          )}
        </section>
      )}
      {/* The gap above is padding inside the block, so it opens and closes with the notice. */}
      <Collapse open={!!notice}>
        <div className="pt-3">
          <div
            role="status"
            className={`flex items-start justify-between gap-3 rounded-tile px-4 py-2.5 text-ui-label ${notice?.kind === "ok" ? "bg-accent-soft text-accent-ink dark:text-accent" : "bg-hot-soft text-hot"}`}
          >
            {notice?.text}
            <button type="button" aria-label={t("关闭", "Close")} onClick={() => setNotice(null)} className="relative shrink-0 opacity-70 transition-opacity before:absolute before:-inset-[15px] before:content-[''] hover:opacity-100">
              <IconClose size={14} />
            </button>
          </div>
        </div>
      </Collapse>
      {pageView === "bookmarks" && mounted && starred.length > 0 && (
        <div className="mt-3 space-y-2.5">
          <div className="flex flex-wrap items-center gap-1.5 text-ui-caption" role="group" aria-label="内容类型筛选">
            {([
              ["all", `全部类型 (${starred.length})`],
              ["paper", `期刊论文 (${kindCounts.paper})`],
              ["preprint", `预印本 (${kindCounts.preprint})`],
              ["software", `生信软件 (${kindCounts.software})`],
              ["news_blog", `资讯与博客 (${kindCounts.news_blog})`],
            ] as Array<[KindFilterKey, string]>).map(([key, label]) => (
              <button
                key={key}
                type="button"
                onClick={() => setActiveKind(key)}
                className={`rounded-full border px-2.5 py-1 font-medium transition-colors ${activeKind === key ? "border-accent bg-accent text-white" : "border-line bg-surface text-ink-3 hover:border-accent hover:text-ink"}`}
              >
                {label}
              </button>
            ))}
          </div>
          <div className="flex flex-wrap items-center gap-2 text-ui-caption">
            <div className="flex flex-wrap items-center gap-1" role="group" aria-label="阅读状态筛选">
              <button
                type="button"
                onClick={() => setActiveStatus("all")}
                className={`rounded-full px-2.5 py-1 font-medium transition-colors ${activeStatus === "all" ? "bg-ink text-bg" : "border border-line bg-surface text-ink-3 hover:text-ink"}`}
              >
                全部状态 ({starred.length})
              </button>
              {READING_STATUS_ORDER.map((st) => {
                const count = starred.filter((s) => (bookmarkMeta[s.id]?.readingStatus ?? "to_read") === st).length;
                const active = activeStatus === st;
                return (
                  <button
                    key={st}
                    type="button"
                    onClick={() => setActiveStatus(active ? "all" : st)}
                    className={`rounded-full border px-2.5 py-1 font-medium transition-colors ${active ? "border-accent bg-accent text-white" : `${READING_STATUS_META[st].cls} hover:border-accent`}`}
                  >
                    {READING_STATUS_META[st].label}
                    {count > 0 ? ` (${count})` : ""}
                  </button>
                );
              })}
            </div>
            <input
              type="search"
              value={searchQ}
              onChange={(e) => setSearchQ(e.target.value)}
              placeholder="搜标题、标签或批注内容..."
              className="min-w-[200px] flex-1 rounded-full border border-line bg-surface px-3 py-1 text-ink placeholder:text-ink-4 focus:border-accent focus:outline-none"
            />
          </div>

          <div className="flex flex-wrap items-center gap-1.5 text-ui-caption">
            <button
              type="button"
              onClick={() => setActiveTag("all")}
              className={`rounded-full px-2.5 py-1 transition-colors ${activeTag === "all" ? "bg-accent font-medium text-white" : "border border-line bg-surface text-ink-3 hover:text-ink"}`}
            >
              {t("全部标签", "All tags")}
            </button>
            {allUserTags.map((tag) => {
              const count = starred.filter((s) => (bookmarkMeta[s.id]?.tags ?? []).some((x) => x.toLowerCase() === tag.toLowerCase())).length;
              const active = activeTag.toLowerCase() === tag.toLowerCase();
              return (
                <button
                  key={tag}
                  type="button"
                  onClick={() => setActiveTag(active ? "all" : tag)}
                  className={`rounded-full px-2.5 py-1 transition-colors ${active ? "bg-accent font-medium text-white" : "border border-line bg-surface text-ink-3 hover:text-ink"}`}
                >
                  #{tag}{count > 0 ? ` (${count})` : ""}
                </button>
              );
            })}
          </div>

          {selectedIds.length > 0 && (
            <div className="flex flex-wrap items-center gap-2 rounded-tile border border-accent/35 bg-accent/5 px-3.5 py-2 text-ui-caption">
              <span className="font-semibold text-ink">已选 {selectedIds.length} 篇</span>
              <button
                type="button"
                onClick={() => setSelectedIds(rows.filter((r) => r.on).map((r) => r.item.id))}
                className="text-ink-3 hover:text-accent"
              >
                全选当前 ({rows.filter((r) => r.on).length})
              </button>
              <button type="button" onClick={() => setSelectedIds([])} className="text-ink-3 hover:text-ink">
                清空
              </button>
              <span className="ml-auto flex flex-wrap items-center gap-2">
                <a
                  href={`/api/site/evobio/bookmarks/export?format=bibtex&ids=${encodeURIComponent(selectedIds.join(","))}`}
                  download="evobioradar-selected.bib"
                  className="rounded-md border border-line bg-surface px-2.5 py-1 font-medium text-ink-2 hover:border-accent hover:text-accent"
                >
                  导出 BibTeX
                </a>
                <a
                  href={`/api/site/evobio/bookmarks/export?format=markdown&ids=${encodeURIComponent(selectedIds.join(","))}`}
                  download="evobioradar-selected.md"
                  className="rounded-md border border-line bg-surface px-2.5 py-1 font-medium text-ink-2 hover:border-accent hover:text-accent"
                >
                  导出 Markdown
                </a>
                <button
                  type="button"
                  disabled={synBusy}
                  onClick={() => void runBatchSynthesis("deterministic")}
                  className="rounded-md border border-line bg-surface px-2.5 py-1 font-medium text-ink-2 hover:border-accent hover:text-accent disabled:opacity-50"
                >
                  {synBusy ? "合成中..." : "综述草稿 (0 Token)"}
                </button>
                <button
                  type="button"
                  disabled={synBusy}
                  onClick={() => void runBatchSynthesis("llm")}
                  className="rounded-md bg-accent px-2.5 py-1 font-medium text-white hover:opacity-90 disabled:opacity-50"
                >
                  AI 深度合成
                </button>
              </span>
            </div>
          )}

          {synResult && (
            <div className="space-y-2 rounded-tile border border-line bg-surface p-3.5 text-ui-caption-lg">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-semibold text-ink">{synResult.title}（{synResult.paperCount} 篇）</span>
                <div className="flex items-center gap-2 text-ui-caption">
                  <button
                    type="button"
                    onClick={async () => {
                      const ok = await tryCopyText(synResult.markdown);
                      setNotice({ kind: ok ? "ok" : "error", text: ok ? "已复制综述草稿 Markdown。" : "复制失败。" });
                    }}
                    className="rounded border border-line px-2 py-0.5 text-ink-2 hover:border-accent hover:text-accent"
                  >
                    复制 Markdown
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      const blob = new Blob([synResult.markdown], { type: "text/markdown;charset=utf-8" });
                      const a = document.createElement("a");
                      a.href = URL.createObjectURL(blob);
                      a.download = `evobioradar-selected-synthesis-${new Date().toISOString().slice(0, 10)}.md`;
                      a.click();
                      URL.revokeObjectURL(a.href);
                    }}
                    className="rounded border border-line px-2 py-0.5 text-ink-2 hover:border-accent hover:text-accent"
                  >
                    下载 .md
                  </button>
                  <button type="button" onClick={() => setSynResult(null)} className="text-ink-4 hover:text-ink">
                    关闭 ×
                  </button>
                </div>
              </div>
              <pre className="max-h-72 overflow-y-auto whitespace-pre-wrap rounded-lg bg-bg-sunk p-3 text-ui-caption leading-relaxed text-ink-2">
                {synResult.markdown}
              </pre>
            </div>
          )}
        </div>
      )}
      {pageView !== "bookmarks" ? null : !mounted ? null : rows.length === 0 ? (
        <div className="mt-3 flex flex-col items-center rounded-card border border-dashed border-line-strong px-6 py-12 text-center">
          <IconBookmark size={20} className="text-ink-4" />
          <p className="mt-3 text-ui-label text-ink-3">{t("还没有收藏。点卡片或文章里的书签，就能收进来。", "Nothing saved yet. Select the bookmark on any story to save it here.")}</p>
          <Link to="/" className="mt-4 text-ui-caption-lg font-medium text-accent hover:text-accent-ink">
            {t("去看精选 →", "See Top Picks →")}
          </Link>
        </div>
      ) : (
        <ul className="mt-3 grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
          {pagedRows.map(({ item: s, on }, index) => {
            const current = availability[s.id];
            const status = current?.status;
            const unavailable = status === "unavailable";
            // A local snapshot keeps the wording of the language it was saved in.
            const title = current?.title ?? s.title;
            const summary = current?.title !== undefined ? current.summary ?? null : s.summary;
            return (
              <li key={s.id} data-card-key={s.id} className={`relative flex h-full min-w-0 flex-col border-b border-line-soft py-4 transition-opacity md:card md:px-4 md:py-3.5 ${!on ? "opacity-50" : unavailable ? "opacity-70" : "md:card-hover"}`}>
                <div className="flex flex-wrap items-center gap-1.5 text-ui-caption text-ink-4">
                  <input
                    type="checkbox"
                    checked={selectedIds.includes(s.id)}
                    onChange={() => toggleSelect(s.id)}
                    aria-label={`选择 ${title}`}
                    className="relative z-10 size-3.5 shrink-0 cursor-pointer accent-accent"
                  />
                  <span className={`shrink-0 rounded-full border px-2 py-0 text-[11px] font-medium ${CONTENT_KIND_META[inferBookmarkKind(s.id, s.sourceName, bookmarkMeta[s.id]?.contentKind)].cls}`}>
                    {CONTENT_KIND_META[inferBookmarkKind(s.id, s.sourceName, bookmarkMeta[s.id]?.contentKind)].label}
                  </span>
                  <span className="min-w-0 truncate text-ink-3">{current?.sourceName ?? s.sourceName}</span>
                  {s.publishedAt && <span className="num shrink-0">· {fullDateTime(s.publishedAt)}</span>}
                  <select
                    value={bookmarkMeta[s.id]?.readingStatus ?? "to_read"}
                    onChange={(e) => void updateReadingStatus(s.id, e.target.value as BookmarkReadingStatus)}
                    aria-label="阅读状态"
                    className={`relative z-10 shrink-0 rounded-full border px-2 py-0.5 text-ui-caption font-medium focus:outline-none ${READING_STATUS_META[bookmarkMeta[s.id]?.readingStatus ?? "to_read"].cls}`}
                  >
                    {READING_STATUS_ORDER.map((st) => (
                      <option key={st} value={st}>{READING_STATUS_META[st].label}</option>
                    ))}
                  </select>
                  <span className="ml-auto hidden shrink-0 sm:inline">
                    {t(<>收藏于 <span className="num">{fullDateTime(s.savedAt)}</span></>, <>Saved <span className="num">{fullDateTime(s.savedAt)}</span></>)}
                  </span>
                  {/* The same bookmark as on every card: pressed again, it saves the item back. */}
                  <button
                    type="button"
                    aria-pressed={on}
                    aria-label={on ? t("取消收藏", "Remove from Saved") : t("收藏", "Save")}
                    title={on ? t("取消收藏", "Remove from Saved") : t("收藏", "Save")}
                    onClick={() => (on ? unstar(s, index) : restar(s))}
                    className={`relative z-10 -my-[11px] -mr-3 ml-auto grid size-11 shrink-0 place-items-center rounded-control press sm:ml-0 lg:-my-1 lg:mr-0 lg:size-[26px] lg:touch:before:absolute lg:touch:before:-inset-[9px] lg:touch:before:content-[''] ${on ? "text-accent" : "text-ink-4 hover:bg-bg-sunk hover:text-ink-2"}`}
                  >
                    <span key={bumped[s.id] ?? 0} className={`flex ${bumped[s.id] ? "anim-bump" : ""}`}>
                      <IconBookmark size={16} filled={on} />
                    </span>
                  </button>
                </div>
                <h2 className="mt-1.5 line-clamp-2 text-ui-body font-[650] leading-snug text-ink">
                  {(() => {
                    const ext = externalUrlForBookmark(s);
                    if (ext) {
                      return (
                        <a href={ext.url} target="_blank" rel="noopener noreferrer" className="transition-colors after:absolute after:inset-0 after:content-[''] hover:text-accent">
                          {title}
                          <span className="ml-1.5 inline-block rounded border border-sky-400/35 bg-sky-500/10 px-1.5 py-0 text-[11px] font-medium text-sky-700 dark:text-sky-300">
                            {ext.badge}
                          </span>
                        </a>
                      );
                    }
                    return unavailable ? (
                      title
                    ) : (
                      <Link viewTransition to={`/items/${s.id}`} className="transition-colors after:absolute after:inset-0 after:content-[''] hover:text-accent">
                        {title}
                      </Link>
                    );
                  })()}
                </h2>
                {bookmarkMeta[s.id]?.originalTitle && (
                  <p className="mt-0.5 text-ui-caption leading-snug text-ink-4">{bookmarkMeta[s.id]!.originalTitle}</p>
                )}
                {(() => {
                  const meta = bookmarkMeta[s.id];
                  const kind = inferBookmarkKind(s.id, s.sourceName, meta?.contentKind);
                  const isPaper = kind === "paper" || kind === "preprint";
                  const showInsightBadge = isPaper && !s.id.startsWith("pi-work:") && !s.id.startsWith("hot-item:");
                  const projNames = meta?.projectNames ?? [];
                  if (!showInsightBadge && !meta?.doi && projNames.length === 0) return null;
                  return (
                    <div className="relative z-10 mt-1 flex flex-wrap items-center gap-1.5 text-[11px]">
                      {showInsightBadge && (meta?.hasInsights ? (
                        <span className="rounded-full border border-emerald-500/35 bg-emerald-500/10 px-2 py-0 font-medium text-emerald-700 dark:text-emerald-300">
                          ✓ 10字段已拆解
                        </span>
                      ) : (
                        <span className="rounded-full border border-amber-400/35 bg-amber-500/10 px-2 py-0 text-amber-700 dark:text-amber-300">
                          待自动翻译/解析
                        </span>
                      ))}
                      {meta?.doi && (
                        <span className="mono text-ink-4">DOI: {meta.doi}</span>
                      )}
                      {projNames.map((pname) => (
                        <Link
                          key={pname}
                          to="/my-research?tab=projects"
                          className="rounded-full border border-indigo-400/35 bg-indigo-500/10 px-2 py-0 font-medium text-indigo-700 hover:bg-indigo-500/20 dark:text-indigo-300"
                        >
                          已归入：{pname}
                        </Link>
                      ))}
                      {(meta?.noteCount ?? 0) > 0 && (
                        <Link
                          to={s.id.startsWith("hot-item:") || s.id.startsWith("pi-work:") ? "/my-research?tab=notes" : `/items/${s.id}`}
                          className="rounded-full border border-sky-400/35 bg-sky-500/10 px-2 py-0 font-medium text-sky-700 hover:bg-sky-500/20 dark:text-sky-300"
                        >
                          📝 {meta!.noteCount} 条精读笔记 →
                        </Link>
                      )}
                    </div>
                  );
                })()}
                {summary && <p className="mt-1.5 line-clamp-2 text-ui-body-sm leading-[1.75] text-ink-3">{shortAddresses(summary)}</p>}
                {(() => {
                  const meta = bookmarkMeta[s.id] ?? { tags: [], note: null };
                  const isEditing = editingId === s.id;
                  const citeInput = {
                    id: s.id,
                    title,
                    summary,
                    sourceName: current?.sourceName ?? s.sourceName,
                    publishedAt: s.publishedAt,
                    scientificScore: s.score,
                    tags: meta.tags,
                    note: meta.note,
                  };
                  return (
                    <div className="relative z-10 mt-auto flex flex-col gap-2 pt-2">
                      {(meta.tags.length > 0 || meta.note) && (
                        <div className="space-y-1">
                          {meta.tags.length > 0 && (
                            <div className="flex flex-wrap gap-1.5">
                              {meta.tags.map((tag) => (
                                <button
                                  key={tag}
                                  type="button"
                                  onClick={() => setActiveTag(tag)}
                                  className="rounded-full bg-accent/10 px-2 py-0.5 text-ui-caption text-accent hover:bg-accent/20"
                                >
                                  #{tag}
                                </button>
                              ))}
                            </div>
                          )}
                          {meta.note && (
                            <QuickNotePopover
                              note={meta.note}
                              align="left"
                              onSave={async (nextNote) => {
                                const res = await fetch(`/api/site/evobio/bookmarks/${encodeURIComponent(s.id)}`, {
                                  method: "PATCH",
                                  headers: { "Content-Type": "application/json" },
                                  body: JSON.stringify({ note: nextNote }),
                                });
                                if (!res.ok) return false;
                                setBookmarkMeta((prev) => ({
                                  ...prev,
                                  [s.id]: { ...prev[s.id], note: nextNote, feedbackNote: nextNote },
                                }));
                                patchCachedFeedbackNote(s.id, nextNote);
                                invalidatePageReuse(["/my-research", "/starred"]);
                                setNotice({ kind: "ok", text: nextNote ? "已原地更新批注并同步。" : "已清空批注。" });
                                return true;
                              }}
                            >
                              <p className="rounded-lg bg-bg-sunk px-2.5 py-1.5 text-ui-caption-lg text-ink-2 transition-colors hover:ring-1 hover:ring-accent/40">
                                {meta.note}
                              </p>
                            </QuickNotePopover>
                          )}
                        </div>
                      )}
                      <div className="flex flex-wrap items-center gap-3 text-ui-caption text-ink-3">
                        <ProjectAttachButton
                          itemKey={s.id}
                          itemKind={s.id.startsWith("hot-item:") ? "hot" : s.id.startsWith("pi-work:") ? "pi_work" : "paper"}
                          title={title}
                          url={externalUrlForBookmark(s)?.url ?? `/items/${s.id}`}
                          sourceName={current?.sourceName ?? s.sourceName}
                        />
                        <button type="button" onClick={() => (isEditing ? setEditingId(null) : openMetaEditor(s.id))} className="font-medium text-ink-2 hover:text-accent">
                          {isEditing ? "收起编辑" : (meta.note ? "修改批注 / 标签" : "添加批注 / 标签")}
                        </button>
                        <button
                          type="button"
                          onClick={async () => {
                            const ok = await tryCopyText(buildBibtexEntry(citeInput));
                            setNotice({ kind: ok ? "ok" : "error", text: ok ? "已复制 BibTeX。" : "复制失败。" });
                          }}
                          className="hover:text-accent"
                        >
                          复制 BibTeX
                        </button>
                        <button
                          type="button"
                          onClick={async () => {
                            const ok = await tryCopyText(buildMarkdownNote(citeInput));
                            setNotice({ kind: ok ? "ok" : "error", text: ok ? "已复制 Markdown 笔记。" : "复制失败。" });
                          }}
                          className="hover:text-accent"
                        >
                          复制 Markdown
                        </button>
                        <ArchiveActionButton
                          entityType="bookmark"
                          entityId={s.id}
                          bucket="completed"
                          reason="done"
                          title={title}
                          sourceName={current?.sourceName ?? s.sourceName}
                          label="封存归档"
                          invalidatePaths={["/starred"]}
                          className="ml-auto text-ink-4 hover:text-accent disabled:opacity-50"
                          onError={(err) => setNotice({ kind: "error", text: err })}
                          onArchived={() => {
                            removeLocalStarOnly(s.id);
                            setArchivedLocalIds((prev) => new Set(prev).add(s.id));
                            setNotice({ kind: "ok", text: `已将《${title.slice(0, 32)}》封存至归档中心（/archive），保留全部批注与记录，随时可放回。` });
                          }}
                        />
                      </div>
                      {isEditing && (
                        <div className="space-y-2 rounded-lg border border-line bg-bg p-3 text-ui-caption">
                          <div className="flex flex-wrap gap-1.5">
                            {PRESET_TAGS.map((tag) => (
                              <button
                                key={tag}
                                type="button"
                                onClick={() => toggleDraftTag(tag)}
                                className="rounded-full border border-line px-2 py-0.5 text-ink-2 hover:border-accent hover:text-accent"
                              >
                                +{tag}
                              </button>
                            ))}
                          </div>
                          <input
                            type="text"
                            value={draftTags}
                            onChange={(e) => setDraftTags(e.target.value)}
                            placeholder="标签（逗号分隔，如：基金素材, WGD）"
                            className="w-full rounded-md border border-line bg-surface px-2.5 py-1.5 text-ink"
                          />
                          <textarea
                            rows={2}
                            value={draftNote}
                            onChange={(e) => setDraftNote(e.target.value)}
                            onKeyDown={(e) => {
                              if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
                                e.preventDefault();
                                void saveBookmarkMeta(s.id);
                              }
                            }}
                            placeholder="一句话批注（Cmd/Ctrl + Enter 保存，如：可借鉴其比较基因组分析思路用于讨论部分）"
                            className="w-full rounded-md border border-line bg-surface px-2.5 py-1.5 text-ink"
                          />
                          <div className="flex gap-2">
                            <button
                              type="button"
                              disabled={metaBusy}
                              onClick={() => void saveBookmarkMeta(s.id)}
                              className="rounded-md bg-accent px-3 py-1 font-medium text-white hover:opacity-90 disabled:opacity-50"
                            >
                              保存
                            </button>
                            <button
                              type="button"
                              onClick={() => setEditingId(null)}
                              className="rounded-md border border-line px-3 py-1 text-ink-2 hover:text-ink"
                            >
                              取消
                            </button>
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })()}
                {unavailable && <p className="mt-2 text-ui-caption-lg text-hot">{t("这条内容已经下架，收藏会一直保留，直到你手动移除。", "This story has been taken down. It stays in Saved until you remove it.")}</p>}
                {status === "summary-only" && <p className="mt-2 text-ui-caption-lg text-amber-ink">{t("这条内容现在只提供摘要。", "Only the summary of this story is available now.")}</p>}
              </li>
            );
          })}
        </ul>
      )}
      {pageView === "bookmarks" && mounted && (
        <ClientPaginationBar
          page={bookmarkPage}
          pageSize={STARRED_PAGE_SIZE}
          total={rows.length}
          showAll={bookmarkShowAll}
          onPageChange={setBookmarkPage}
          onToggleShowAll={() => setBookmarkShowAll((v) => !v)}
        />
      )}
    </div>
  );
}
