// EvoBioRadar V9.9 /clips: local inbox for WeChat OA articles (single quick-save + chat-log batch import),
// ChatGPT/AI chat links & Markdown transcripts, local .md uploads, and web clips.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useLoaderData } from "react-router";
import { apiGet, clientReusePage } from "@aihot/web/lib/api.server";
import { invalidatePageReuse, pageReuse } from "@aihot/web/lib/page-reuse";
import { copyText } from "@aihot/web/lib/clipboard";
import { useDrawerMobileErgonomics } from "@aihot/web/lib/drawer-mobile";
import { Link } from "@aihot/web/lib/link";
import { L } from "@aihot/web/lib/i18n";
import { PhoneBar } from "@aihot/web/components/shell/PhoneBar";
import { ArchiveActionButton } from "@aihot/web/components/ui/ArchiveActionButton";
import { ProjectAttachButton } from "@aihot/web/components/ui/ProjectAttachButton";
import { QuickNotePopover } from "@aihot/web/components/ui/QuickNotePopover";
import type { Screen } from "@aihot/web/components/shell/screens";
import type { ClipCategory, ClipItem, ClipKind, ClipsListResponse } from "../shared/types";
import { MarkdownPreview } from "./MarkdownPreview";
import { ssrCookieHeaders } from "./client-utils";
import { WriteProtectUnlockBanner } from "./WriteProtectUnlockBanner";
import { LoadMoreBar } from "./PaginationBar";
import { downloadTextFile } from "./client-utils";

const CLIPS_PAGE_SIZE = 24;

export const { clientLoader, shouldRevalidate } = pageReuse<typeof loader>();

function clipHasFulltext(clip: ClipItem): boolean {
  return Boolean(clip.hasContent || clip.contentMd);
}

function formatCharHint(len?: number): string {
  if (!len || len < 200) return "";
  return len >= 1000 ? ` (${(len / 1000).toFixed(1)}k字)` : ` (${len}字)`;
}

const CATEGORY_ORDER: readonly ClipCategory[] = [
  "paper_reading",
  "evobio_genomics",
  "bioinfo_methods",
  "ai_coding",
  "grant_writing",
  "cross_science",
  "general",
];

const CATEGORY_META: Record<ClipCategory, { label: string; cls: string }> = {
  paper_reading: { label: "文献解读", cls: "border-indigo-500/35 bg-indigo-500/10 text-indigo-700 dark:text-indigo-300" },
  evobio_genomics: { label: "进化与基因组", cls: "border-emerald-500/35 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300" },
  bioinfo_methods: { label: "生信与生统方法", cls: "border-cyan-500/35 bg-cyan-500/10 text-cyan-700 dark:text-cyan-300" },
  ai_coding: { label: "AI 与编程工具", cls: "border-violet-500/35 bg-violet-500/10 text-violet-700 dark:text-violet-300" },
  grant_writing: { label: "科研写作与基金", cls: "border-rose-500/35 bg-rose-500/10 text-rose-700 dark:text-rose-300" },
  cross_science: { label: "跨学科与科普", cls: "border-amber-500/35 bg-amber-500/10 text-amber-700 dark:text-amber-300" },
  general: { label: "通用与生活杂记", cls: "border-slate-400/35 bg-slate-500/10 text-slate-700 dark:text-slate-300" },
};

function clipCatsOf(clip: ClipItem): ClipCategory[] {
  if (Array.isArray(clip.categories) && clip.categories.length > 0) return clip.categories;
  return [clip.category ?? "general"];
}

export const handle: Screen = { tab: "me", name: L("剪藏收集箱", "Clips") };
export function headers() {
  return { "Cache-Control": "private, no-store" };
}

const KIND_META: Record<ClipKind, { label: string; cls: string }> = {
  wechat: { label: "微信公众号", cls: "border-emerald-500/35 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300" },
  ai_chat: { label: "AI 对话", cls: "border-indigo-500/35 bg-indigo-500/10 text-indigo-700 dark:text-indigo-300" },
  markdown: { label: "Markdown", cls: "border-sky-500/35 bg-sky-500/10 text-sky-700 dark:text-sky-300" },
  web: { label: "网页剪藏", cls: "border-amber-500/35 bg-amber-500/10 text-amber-700 dark:text-amber-300" },
};

const FETCH_BADGE: Record<ClipItem["fetchStatus"], { label: string; cls: string } | null> = {
  ok: { label: "✓ 本地全文快照", cls: "bg-emerald-500/10 text-emerald-700 dark:text-emerald-300" },
  pending: { label: "待抓取正文", cls: "bg-amber-500/15 text-amber-700 dark:text-amber-300" },
  failed: { label: "待重试抓取", cls: "bg-rose-500/10 text-rose-700 dark:text-rose-300" },
  bookmark_only: { label: "仅书签/链接", cls: "bg-bg-sunk text-ink-4" },
};

const EMPTY_CLIPS: ClipsListResponse = {
  items: [],
  counts: { total: 0, wechat: 0, ai_chat: 0, markdown: 0, web: 0, pendingFetch: 0 },
  diskBackupPath: ".data/clips/evobio-clips.json",
};

export async function loader({ request }: { request: Request }) {
  const data = await apiGet<ClipsListResponse>(`/api/site/evobio/clips?limit=${CLIPS_PAGE_SIZE}&offset=0`, {
    signal: request.signal,
    headers: ssrCookieHeaders(request),
  }).catch(() => ({ ...EMPTY_CLIPS, authLocked: true }));
  return clientReusePage(30, data);
}

export function meta() {
  return [{ title: "剪藏与笔记收集箱 · EvoBioRadar" }];
}

function downloadMarkdown(clip: ClipItem) {
  const fm = [
    "---",
    `title: ${JSON.stringify(clip.title)}`,
    `kind: ${clip.kind}`,
    ...(clip.sourceName ? [`source: ${JSON.stringify(clip.sourceName)}`] : []),
    ...(clip.publishedAt ? [`date: ${JSON.stringify(clip.publishedAt)}`] : []),
    ...(clip.url ? [`url: ${JSON.stringify(clip.url)}`] : []),
    ...(clip.tags.length > 0 ? [`tags: [${clip.tags.map((t) => JSON.stringify(t)).join(", ")}]`] : []),
    "---",
    "",
  ].join("\n");
  const content = `${fm}${clip.note ? `> 批注：${clip.note}\n\n` : ""}${clip.contentMd || clip.summary || ""}\n`;
  const safeName = clip.title.replace(/[\\/:*?"<>|]+/g, "_").slice(0, 48) || clip.id;
  downloadTextFile(`${safeName}.md`, content);
}

export default function ClipsPage() {
  const initial = useLoaderData<typeof loader>();
  const [items, setItems] = useState<ClipItem[]>(initial.items);
  const [counts, setCounts] = useState(initial.counts);
  const [total, setTotal] = useState<number>(initial.total ?? initial.counts.total);
  const [hasMore, setHasMore] = useState<boolean>(Boolean(initial.hasMore));
  const [loadingMore, setLoadingMore] = useState(false);
  const [activeTab, setActiveTab] = useState<"wechat" | "batch" | "ai_chat" | "markdown">("wechat");
  const [filterKind, setFilterKind] = useState<"all" | ClipKind>("all");
  const [filterCategory, setFilterCategory] = useState<"all" | ClipCategory>("all");
  const [filterTag, setFilterTag] = useState<string>("all");
  const [searchQ, setSearchQ] = useState("");
  const [showGuide, setShowGuide] = useState(false);
  const [mobileComposerOpen, setMobileComposerOpen] = useState(false);

  // Single WeChat / web URL form
  const [singleUrl, setSingleUrl] = useState("");
  const [singleTitle, setSingleTitle] = useState("");
  const [singleTags, setSingleTags] = useState("");
  const [singleNote, setSingleNote] = useState("");

  // WeChat group chat-log batch import
  const [batchText, setBatchText] = useState("");
  const [batchTags, setBatchTags] = useState("");
  const batchFileRef = useRef<HTMLInputElement>(null);

  // AI chat link / Markdown transcript form
  const [aiUrl, setAiUrl] = useState("");
  const [aiTitle, setAiTitle] = useState("");
  const [aiSource, setAiSource] = useState("ChatGPT");
  const [aiTags, setAiTags] = useState("");
  const [aiNote, setAiNote] = useState("");
  const [aiMd, setAiMd] = useState("");

  // Markdown upload
  const mdFileRef = useRef<HTMLInputElement>(null);
  const [mdTags, setMdTags] = useState("");
  const [mdKind, setMdKind] = useState<"markdown" | "ai_chat">("markdown");

  // UI states
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [readerClipId, setReaderClipId] = useState<string | null>(null);
  const [readerLoading, setReaderLoading] = useState(false);
  const [readerError, setReaderError] = useState<string | null>(null);
  const [serverSearchActive, setServerSearchActive] = useState(false);
  const clipContentCacheRef = useRef<Map<string, string | null>>(new Map());
  const [rawModeIds, setRawModeIds] = useState<Record<string, boolean>>({});
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editTitle, setEditTitle] = useState("");
  const [editCategories, setEditCategories] = useState<ClipCategory[]>(["general"]);
  const [editTags, setEditTags] = useState("");
  const [editNote, setEditNote] = useState("");

  const ensureClipContent = async (clip: ClipItem, force = false): Promise<string | null> => {
    if (!force && clip.contentMd) {
      clipContentCacheRef.current.set(clip.id, clip.contentMd);
      return clip.contentMd;
    }
    if (!force && clipContentCacheRef.current.has(clip.id)) {
      return clipContentCacheRef.current.get(clip.id) ?? null;
    }
    const res = await fetch(`/api/site/evobio/clips/${encodeURIComponent(clip.id)}`, {
      headers: { Accept: "application/json" },
    });
    if (!res.ok) {
      throw new Error(`HTTP ${res.status}`);
    }
    const json = (await res.json()) as { ok?: boolean; item?: ClipItem };
    if (!json.ok || !json.item) {
      throw new Error("未找到剪藏正文");
    }
    const md = json.item.contentMd ?? null;
    clipContentCacheRef.current.set(clip.id, md);
    setItems((prev) => prev.map((x) => (
      x.id === clip.id
        ? {
          ...x,
          contentMd: md,
          hasContent: Boolean(md || json.item!.hasContent),
          contentLength: md ? md.length : (json.item!.contentLength ?? x.contentLength),
        }
        : x
    )));
    return md;
  };

  const openClipReader = async (clip: ClipItem) => {
    setReaderClipId(clip.id);
    setReaderError(null);
    if (clip.contentMd || clipContentCacheRef.current.has(clip.id)) {
      setReaderLoading(false);
      return;
    }
    setReaderLoading(true);
    try {
      await ensureClipContent(clip);
    } catch (err) {
      setReaderError(err instanceof Error ? `正文加载失败（${err.message}）` : "正文加载失败，请重试。");
    } finally {
      setReaderLoading(false);
    }
  };

  const handleDownloadMarkdown = async (clip: ClipItem) => {
    if (clipHasFulltext(clip) && !clip.contentMd) {
      try {
        const md = await ensureClipContent(clip);
        downloadMarkdown({ ...clip, contentMd: md });
        return;
      } catch {
        setMsg("拉取全文失败，暂仅导出摘要与元信息。");
      }
    }
    downloadMarkdown(clip);
  };

  const runServerSearch = async (query = searchQ) => {
    const trimmed = query.trim();
    if (!trimmed) {
      setServerSearchActive(false);
      await reloadClips();
      return;
    }
    setBusy(true);
    try {
      const res = await fetch(`/api/site/evobio/clips?q=${encodeURIComponent(trimmed)}&limit=40&offset=0`, {
        headers: { Accept: "application/json" },
      });
      if (!res.ok) {
        setMsg(`全文检索失败（HTTP ${res.status}）`);
        return;
      }
      const json = (await res.json()) as ClipsListResponse;
      setItems(json.items);
      setCounts(json.counts);
      setTotal(json.total ?? json.counts.total);
      setHasMore(Boolean(json.hasMore));
      setServerSearchActive(true);
    } finally {
      setBusy(false);
    }
  };

  const reloadClips = async () => {
    invalidatePageReuse("/clips");
    const res = await fetch(`/api/site/evobio/clips?limit=${Math.max(CLIPS_PAGE_SIZE, items.length)}&offset=0`, { headers: { Accept: "application/json" } });
    if (!res.ok) return;
    const json = (await res.json()) as ClipsListResponse;
    setItems(json.items);
    setCounts(json.counts);
    setTotal(json.total ?? json.counts.total);
    setHasMore(Boolean(json.hasMore));
    setServerSearchActive(false);
  };

  const loadMoreClips = async (batch = CLIPS_PAGE_SIZE) => {
    setLoadingMore(true);
    try {
      const res = await fetch(`/api/site/evobio/clips?limit=${batch}&offset=${items.length}`, { headers: { Accept: "application/json" } });
      if (!res.ok) return;
      const json = (await res.json()) as ClipsListResponse;
      setItems((prev) => {
        const seen = new Set(prev.map((x) => x.id));
        return [...prev, ...json.items.filter((x) => !seen.has(x.id))];
      });
      setCounts(json.counts);
      setTotal(json.total ?? json.counts.total);
      setHasMore(Boolean(json.hasMore));
    } finally {
      setLoadingMore(false);
    }
  };

  const allTags = useMemo(() => {
    const set = new Set<string>();
    for (const it of items) for (const tg of it.tags) set.add(tg);
    return [...set].slice(0, 24);
  }, [items]);

  const localCategoryCounts = useMemo(() => {
    const out: Record<ClipCategory, number> = {
      paper_reading: 0,
      evobio_genomics: 0,
      bioinfo_methods: 0,
      ai_coding: 0,
      grant_writing: 0,
      cross_science: 0,
      general: 0,
    };
    if (counts.byCategory) {
      for (const k of CATEGORY_ORDER) out[k] = counts.byCategory[k] ?? 0;
      return out;
    }
    for (const it of items) {
      for (const ck of clipCatsOf(it)) out[ck]++;
    }
    return out;
  }, [counts.byCategory, items]);

  const visibleItems = useMemo(() => {
    const q = searchQ.trim().toLowerCase();
    return items.filter((it) => {
      if (filterKind !== "all" && it.kind !== filterKind) return false;
      if (filterCategory !== "all" && !clipCatsOf(it).includes(filterCategory)) return false;
      if (filterTag !== "all" && !it.tags.includes(filterTag)) return false;
      if (q) {
        const hay = `${it.title} ${it.sourceName} ${it.summary ?? ""} ${it.contentMd ?? ""} ${it.note ?? ""} ${it.tags.join(" ")}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [items, filterKind, filterCategory, filterTag, searchQ]);

  const readerIndex = useMemo(
    () => (readerClipId ? visibleItems.findIndex((x) => x.id === readerClipId) : -1),
    [readerClipId, visibleItems],
  );
  const readerClip = readerIndex >= 0
    ? visibleItems[readerIndex]!
    : (readerClipId ? items.find((x) => x.id === readerClipId) ?? null : null);

  const closeClipReader = useCallback(() => setReaderClipId(null), []);
  const clipDrawerTouch = useDrawerMobileErgonomics(Boolean(readerClipId), closeClipReader);

  const submitSingleUrl = async () => {
    if (!singleUrl.trim()) {
      setMsg("请粘贴微信公众号或网页链接。");
      return;
    }
    setBusy(true);
    setMsg("正在保存并尝试抓取本地 Markdown 快照...");
    try {
      const res = await fetch("/api/site/evobio/clips", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          url: singleUrl.trim(),
          title: singleTitle.trim() || null,
          tags: singleTags,
          note: singleNote.trim() || null,
          fetchContent: true,
        }),
      });
      const json = (await res.json()) as { ok?: boolean; item?: ClipItem; created?: boolean; error?: string };
      if (!res.ok || !json.ok || !json.item) {
        setMsg(json.error ?? `保存失败（HTTP ${res.status}）`);
        return;
      }
      setSingleUrl("");
      setSingleTitle("");
      setSingleNote("");
      await reloadClips();
      setMsg(
        json.created
          ? `已保存《${json.item.title}》${json.item.fetchStatus === "ok" ? "并已生成本地 Markdown 快照（防删文）。" : "（已保存链接，若需正文可稍后点「重试抓取」或粘贴内容）。"}`
          : `该链接已存在，已合并更新标签/批注：《${json.item.title}》。`,
      );
    } catch {
      setMsg("网络异常，请稍后重试。");
    } finally {
      setBusy(false);
    }
  };

  const submitWechatBatch = async () => {
    if (!batchText.trim()) {
      setMsg("请先粘贴微信群聊天记录文本或选择导出文件（.txt / .html / .json / .csv）。");
      return;
    }
    setBusy(true);
    setMsg("正在提取全部 mp.weixin.qq.com 链接并去重入库...");
    try {
      const res = await fetch("/api/site/evobio/clips/import-wechat-batch", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text: batchText, tags: batchTags, fetchNowLimit: 6 }),
      });
      const json = (await res.json()) as {
        ok?: boolean;
        extracted?: number;
        created?: number;
        skipped?: number;
        fetchedNow?: number;
        pendingRemaining?: number;
        error?: string;
      };
      if (!res.ok || !json.ok) {
        setMsg(json.error ?? `批量导入失败（HTTP ${res.status}）`);
        return;
      }
      setBatchText("");
      await reloadClips();
      setMsg(
        `批量提取完成：共识别 ${json.extracted ?? 0} 条不重复公众号链接，新入库 ${json.created ?? 0} 条（跳过已存 ${json.skipped ?? 0} 条），已先抓取正文 ${json.fetchedNow ?? 0} 条`
        + ((json.pendingRemaining ?? 0) > 0 ? `，仍剩 ${json.pendingRemaining} 条待抓取（可点击下方「补抓待抓取正文」温和续抓）。` : "。"),
      );
    } catch {
      setMsg("网络异常，请稍后重试。");
    } finally {
      setBusy(false);
    }
  };

  const runFetchPending = async () => {
    setBusy(true);
    setMsg("正在温和限速补抓待抓取的公众号文章标题与正文...");
    try {
      const res = await fetch("/api/site/evobio/clips/fetch-pending", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ limit: 10 }),
      });
      const json = (await res.json()) as { checked?: number; fetched?: number; failed?: number; remaining?: number };
      await reloadClips();
      setMsg(`补抓完成：检查 ${json.checked ?? 0} 条，成功 ${json.fetched ?? 0} 条，失败 ${json.failed ?? 0} 条，剩余待抓取 ${json.remaining ?? 0} 条。`);
    } catch {
      setMsg("网络异常，补抓失败。");
    } finally {
      setBusy(false);
    }
  };

  const submitAiChat = async () => {
    if (!aiUrl.trim() && !aiMd.trim()) {
      setMsg("请填写 ChatGPT/AI 对话分享链接，或直接粘贴对话 Markdown 正文。");
      return;
    }
    setBusy(true);
    setMsg(null);
    try {
      const res = await fetch("/api/site/evobio/clips", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          kind: "ai_chat",
          url: aiUrl.trim() || null,
          title: aiTitle.trim() || null,
          sourceName: aiSource.trim() || "ChatGPT",
          tags: aiTags,
          note: aiNote.trim() || null,
          contentMd: aiMd.trim() || null,
          fetchContent: false,
        }),
      });
      const json = (await res.json()) as { ok?: boolean; item?: ClipItem; error?: string };
      if (!res.ok || !json.ok || !json.item) {
        setMsg(json.error ?? `保存失败（HTTP ${res.status}）`);
        return;
      }
      setAiUrl("");
      setAiTitle("");
      setAiNote("");
      setAiMd("");
      await reloadClips();
      setMsg(`已保存 AI 对话：《${json.item.title}》。`);
    } catch {
      setMsg("网络异常，请稍后重试。");
    } finally {
      setBusy(false);
    }
  };

  const onBatchFilePicked = async (file: File | undefined) => {
    if (!file) return;
    const text = await file.text();
    setBatchText(text);
    setMsg(`已加载聊天记录文件「${file.name}」，点击「提取并批量导入」即可自动识别全部公众号链接。`);
  };

  const onMarkdownFilesPicked = async (fileList: FileList | null) => {
    if (!fileList || fileList.length === 0) return;
    setBusy(true);
    setMsg(`正在导入 ${fileList.length} 个文件...`);
    try {
      const files: Array<{ filename: string; content: string }> = [];
      for (const f of Array.from(fileList).slice(0, 30)) {
        files.push({ filename: f.name, content: await f.text() });
      }
      const res = await fetch("/api/site/evobio/clips/import-markdown", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ files, kind: mdKind, tags: mdTags }),
      });
      const json = (await res.json()) as { ok?: boolean; imported?: number; error?: string };
      if (!res.ok || !json.ok) {
        setMsg(json.error ?? `导入失败（HTTP ${res.status}）`);
        return;
      }
      await reloadClips();
      setMsg(`已导入 ${json.imported ?? 0} 个 Markdown 文档到本地收集箱与 .data/clips/md/。`);
    } catch {
      setMsg("网络异常，文件导入失败。");
    } finally {
      setBusy(false);
    }
  };

  const saveClipNoteOnly = async (clipId: string, nextNote: string | null): Promise<boolean> => {
    const res = await fetch(`/api/site/evobio/clips/${encodeURIComponent(clipId)}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ note: nextNote }),
    });
    if (!res.ok) return false;
    setItems((prev) => prev.map((x) => (x.id === clipId ? { ...x, note: nextNote } : x)));
    invalidatePageReuse(["/clips", "/my-research"]);
    setMsg(nextNote ? "已更新剪藏批注并同步到「我的研究」。" : "已清空剪藏批注。");
    return true;
  };

  const promoteClipToNote = async (clip: ClipItem) => {
    setBusy(true);
    try {
      const content = [
        clip.note ? `批注：${clip.note}` : null,
        clip.summary ? clip.summary : null,
        clip.url ? `原文：${clip.url}` : null,
      ].filter(Boolean).join("\n\n") || clip.title;
      const res = await fetch("/api/site/evobio/workspace/notes", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          articleId: `clip:${clip.id}`,
          articleTitle: clip.title.slice(0, 240),
          noteType: clip.kind === "ai_chat" ? "idea" : "reading",
          title: `剪藏精读：${clip.title.slice(0, 48)}`,
          content: content.slice(0, 8000),
          tags: clip.tags.slice(0, 8),
        }),
      });
      if (res.ok) {
        invalidatePageReuse("/my-research");
        setMsg("已将当前剪藏转为「我的研究 → 笔记与灵感」条目。");
      } else {
        setMsg(`转换失败（HTTP ${res.status}）`);
      }
    } finally {
      setBusy(false);
    }
  };

  const saveEdit = async (id: string) => {
    setBusy(true);
    try {
      const res = await fetch(`/api/site/evobio/clips/${encodeURIComponent(id)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: editTitle.trim(),
          categories: editCategories.length > 0 ? editCategories : ["general"],
          tags: editTags,
          note: editNote.trim() || null,
        }),
      });
      if (res.ok) {
        setEditingId(null);
        await reloadClips();
        setMsg("已更新剪藏信息、多标签分类与本地 Markdown 快照。");
      }
    } finally {
      setBusy(false);
    }
  };

  const toggleEditCategory = (ck: ClipCategory) => {
    setEditCategories((prev) => {
      if (ck === "general") return ["general"];
      const base = prev.filter((x) => x !== "general");
      if (base.includes(ck)) {
        const next = base.filter((x) => x !== ck);
        return next.length > 0 ? next : ["general"];
      }
      return [...base, ck].slice(0, 3);
    });
  };

  const reclassifyClipsNow = async (mode: "rules" | "ai" = "rules") => {
    setBusy(true);
    setMsg(
      mode === "ai"
        ? "正在使用轻量模型进行多标签 AI 智能分类（每批最多 20 条）..."
        : "正在按 7 大领域重新智能多标签分类全部剪藏（0 Token）...",
    );
    try {
      const res = await fetch("/api/site/evobio/clips/reclassify", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(mode === "ai" ? { mode: "ai", limit: 20, onlyGeneral: false } : { mode: "rules" }),
      });
      if (!res.ok) {
        setMsg(`重分类失败（HTTP ${res.status}）`);
        return;
      }
      const json = (await res.json()) as { checked: number; updated?: number; classified?: number; skipped?: string };
      await reloadClips();
      if (mode === "ai") {
        if (json.skipped === "model_calls_disabled") {
          setMsg("当前未开启 MODEL_CALLS_ENABLED=true，已可直接使用左侧「规则重分类 (0 Token)」。");
        } else {
          setMsg(`AI 智能分类完成：共检查 ${json.checked} 条，更新 ${json.classified ?? 0} 条多标签分类。`);
        }
      } else {
        setMsg(`规则智能重分类完成：共检查 ${json.checked} 条，更新 ${json.updated ?? 0} 条分类。`);
      }
    } finally {
      setBusy(false);
    }
  };

  const refetchOne = async (id: string) => {
    setBusy(true);
    clipContentCacheRef.current.delete(id);
    try {
      const res = await fetch(`/api/site/evobio/clips/${encodeURIComponent(id)}/refetch`, { method: "POST" });
      const json = (await res.json()) as { ok?: boolean; item?: ClipItem; error?: string };
      if (json.ok && json.item?.contentMd) {
        clipContentCacheRef.current.set(id, json.item.contentMd);
      }
      await reloadClips();
      setMsg(json.ok ? "已重新抓取正文并更新本地快照。" : (json.error ?? "重新抓取未成功。"));
    } finally {
      setBusy(false);
    }
  };

  const removeOne = async (clip: ClipItem) => {
    setBusy(true);
    try {
      const res = await fetch(`/api/site/evobio/clips/${encodeURIComponent(clip.id)}`, { method: "DELETE" });
      if (res.ok) {
        await reloadClips();
        setMsg(`已删除剪藏《${clip.title}》。`);
      }
    } finally {
      setBusy(false);
    }
  };

  const quickEndpoint = typeof window !== "undefined"
    ? `${window.location.origin}/api/site/evobio/clips/quick`
    : "http://<YOUR_SERVER_IP>:3000/api/site/evobio/clips/quick";

  return (
    <div className="space-y-4 pb-12">
      <PhoneBar back={{ to: "/more", label: L("我的", "Me") }} title="剪藏收集箱" />
      <WriteProtectUnlockBanner initialLocked={Boolean((initial as { authLocked?: boolean }).authLocked)} />
      <header className="flex flex-wrap items-start justify-between gap-3 pt-2">
        <div>
          <h1 data-page-title="" className="text-ui-heading-lg font-semibold text-ink">
            剪藏与笔记收集箱
          </h1>
          <p className="mt-1 text-ui-label text-ink-3">
            独立保存微信公众号文章（本地快照防删文）、ChatGPT/AI 对话、本地 Markdown 与网页剪藏；不与学术论文和趋势统计混淆，可一键「+ 归入项目」。
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2 text-ui-caption">
          {counts.pendingFetch > 0 && (
            <button
              type="button"
              disabled={busy}
              onClick={() => void runFetchPending()}
              className="rounded-full bg-amber-500/15 px-3 py-1.5 font-medium text-amber-800 hover:bg-amber-500/25 disabled:opacity-50 dark:text-amber-300"
            >
              补抓待抓取正文 ({counts.pendingFetch})
            </button>
          )}
          <button
            type="button"
            disabled={busy}
            onClick={() => void reclassifyClipsNow("rules")}
            className="rounded-full border border-line bg-surface px-3 py-1.5 font-medium text-ink-2 hover:border-accent hover:text-accent disabled:opacity-50"
          >
            规则重分类 (0 Token)
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => void reclassifyClipsNow("ai")}
            className="rounded-full border border-accent/35 bg-accent/10 px-3 py-1.5 font-medium text-accent hover:bg-accent/15 disabled:opacity-50"
          >
            AI 智能多标签分类
          </button>
          <button
            type="button"
            onClick={() => setShowGuide((v) => !v)}
            className="rounded-full border border-line bg-surface px-3 py-1.5 font-medium text-ink-2 hover:border-accent hover:text-accent"
          >
            iPhone 快捷指令速存配置 {showGuide ? "▴" : "▾"}
          </button>
        </div>
      </header>

      {showGuide && (
        <section className="card space-y-3 border-accent/35 p-4 text-ui-caption leading-relaxed text-ink-2">
          <div className="space-y-1.5">
            <h2 className="font-semibold text-ink">1. 一键导入两份快捷指令（AirDrop 到 iPhone）</h2>
            <p className="text-ink-3">
              项目内置脚本 <code className="mono">scripts/build-ios-shortcut.py</code> 可一键生成并签名两份指令到 <code className="mono">deploy/</code>：
            </p>
            <ul className="list-disc space-y-1 pl-4 text-ink-3">
              <li>
                <strong className="text-ink">EvoBioRadar速存.shortcut</strong>（分享表单 + 剪贴板二合一）：微信 / Safari 点「分享 → 保存」，无共享输入时自动读剪贴板。
              </li>
              <li>
                <strong className="text-ink">EvoBioRadar剪贴板自动存.shortcut</strong>（自动检测复制的公众号链接）：自动检查剪贴板是否包含 <code className="mono">mp.weixin.qq.com/s</code>，命中才传回并仅在首次新保存时弹通知。
              </li>
            </ul>
            <div className="flex flex-wrap items-center gap-2 rounded-lg bg-bg-sunk px-3 py-2 font-mono text-[12px] text-ink">
              <span className="min-w-0 flex-1 break-all">POST {quickEndpoint}</span>
              <button
                type="button"
                onClick={() => void copyText(quickEndpoint).then(() => setMsg("已复制快捷指令接口地址。"))}
                className="shrink-0 rounded border border-line bg-surface px-2 py-0.5 font-sans text-ui-caption text-accent hover:border-accent"
              >
                复制 URL
              </button>
            </div>
            <p className="text-ink-4">
              如需自定义地址或携带 <code className="mono">EVOBIO_CLIP_TOKEN</code>，在 MacBook 执行：
              <code className="mono ml-1">python3 scripts/build-ios-shortcut.py --url &lt;接口地址&gt; --token &lt;口令&gt;</code>
            </p>
          </div>
          <div className="space-y-1.5 border-t border-line-soft pt-3">
            <h2 className="font-semibold text-ink">2. 离开微信自动检测剪贴板 + 方案 A（Tailscale 用完即断）</h2>
            <ul className="list-disc space-y-1.5 pl-4 text-ink-3">
              <li>
                <strong className="text-ink">配置自动拉起 Tailscale（零常驻耗电）：</strong>
                打开「EvoBioRadar剪贴板自动存」→ 编辑 → 在外层「如果」<strong>内部</strong>、「获取 URL 内容」<strong>之前</strong>插入 <code className="mono">设置 VPN → 连接「Tailscale」</code> + <code className="mono">等待 2 秒</code>，在 POST 后插入 <code className="mono">设置 VPN → 断开连接「Tailscale」</code>。没复制公众号链接时完全不会唤醒 VPN。
              </li>
              <li>
                <strong className="text-ink">绑定微信自动触发（或轻点背面两下）：</strong>
                iPhone「快捷指令」→「自动化」→「+」→「App」选 <strong>微信</strong> → 仅勾选「<strong>已关闭</strong>」+「<strong>立即运行</strong>」（关闭运行前询问）→ 选择「运行『EvoBioRadar剪贴板自动存』」。以后在微信复制任意公众号链接，切出微信即自动入库。
              </li>
              <li>
                <strong className="text-ink">备选方案：</strong>
                同 Wi-Fi 局域网可直接用 <code className="mono">http://&lt;局域网IP&gt;:3000/api/site/evobio/clips/quick</code>。若确需公网暴露（如 <code className="mono">tailscale funnel --bg 3000</code>），<strong>务必先在 <code className="mono">.env</code> 开启 <code className="mono">EVOBIO_WRITE_PROTECT=true</code> 并配置独立的 <code className="mono">EVOBIO_ADMIN_TOKEN</code> 与 <code className="mono">EVOBIO_CLIP_TOKEN</code></strong>；日常仍最推荐仅用 Tailscale 组网内网访问。
              </li>
            </ul>
          </div>
        </section>
      )}

      <button
        type="button"
        onClick={() => setMobileComposerOpen((v) => !v)}
        className="flex w-full items-center justify-between rounded-xl border border-accent/35 bg-accent/10 px-3.5 py-2 text-ui-caption-lg font-medium text-accent sm:hidden"
      >
        <span>+ 新增剪藏 / 微信群批量导入 / 上传 .md</span>
        <span>{mobileComposerOpen ? "收起 ▴" : "展开 ▾"}</span>
      </button>

      <section className={`${mobileComposerOpen ? "block" : "hidden sm:block"} card space-y-3 p-4 text-ui-caption-lg`}>
        <div className="flex gap-1.5 overflow-x-auto pb-0.5 text-ui-caption sm:flex-wrap">
          {([
            ["wechat", "微信公众号 / 网页"],
            ["batch", "微信群聊天记录批量提取"],
            ["ai_chat", "ChatGPT / AI 对话"],
            ["markdown", "上传 .md 文件"],
          ] as const).map(([key, label]) => (
            <button
              key={key}
              type="button"
              onClick={() => setActiveTab(key)}
              className={`shrink-0 rounded-full px-3 py-1.5 font-medium transition-colors ${
                activeTab === key ? "bg-ink text-bg" : "border border-line bg-bg text-ink-2 hover:text-ink"
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        {activeTab === "wechat" && (
          <div className="space-y-2.5 text-ui-caption">
            <div className="grid gap-2 sm:grid-cols-[1.8fr_1fr]">
              <input
                type="url"
                value={singleUrl}
                onChange={(e) => setSingleUrl(e.target.value)}
                placeholder="粘贴微信公众号文章链接（https://mp.weixin.qq.com/s/...）或任意网页链接"
                className="rounded-lg border border-line bg-bg px-3 py-2 text-ink placeholder:text-ink-4 focus:border-accent focus:outline-none"
              />
              <input
                type="text"
                value={singleTitle}
                onChange={(e) => setSingleTitle(e.target.value)}
                placeholder="可选标题（留空自动抓取）"
                className="rounded-lg border border-line bg-bg px-3 py-2 text-ink placeholder:text-ink-4 focus:border-accent focus:outline-none"
              />
            </div>
            <div className="grid gap-2 sm:grid-cols-[1fr_1.5fr_auto]">
              <input
                type="text"
                value={singleTags}
                onChange={(e) => setSingleTags(e.target.value)}
                placeholder="标签（逗号分隔，如 生信教程, WGD）"
                className="rounded-lg border border-line bg-bg px-3 py-1.5 text-ink placeholder:text-ink-4"
              />
              <input
                type="text"
                value={singleNote}
                onChange={(e) => setSingleNote(e.target.value)}
                placeholder="一句话批注（如：可用于脚本绘图的思路）"
                className="rounded-lg border border-line bg-bg px-3 py-1.5 text-ink placeholder:text-ink-4"
              />
              <button
                type="button"
                disabled={busy}
                onClick={() => void submitSingleUrl()}
                className="rounded-lg bg-accent px-4 py-1.5 font-medium text-white hover:opacity-90 disabled:opacity-50"
              >
                {busy ? "保存中..." : "保存并抓取快照"}
              </button>
            </div>
          </div>
        )}

        {activeTab === "batch" && (
          <div className="space-y-2.5 text-ui-caption">
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => batchFileRef.current?.click()}
                className="rounded-lg border border-line bg-bg px-3 py-1.5 font-medium text-ink-2 hover:border-accent hover:text-accent"
              >
                选择聊天记录导出文件（.txt / .html / .json / .csv）
              </button>
              <input
                ref={batchFileRef}
                type="file"
                accept=".txt,.html,.htm,.json,.csv,.md"
                className="sr-only"
                onChange={(e) => {
                  void onBatchFilePicked(e.target.files?.[0]);
                  e.target.value = "";
                }}
              />
              <span className="text-ink-4">或直接从微信群多选复制 / 电脑端导出文本粘贴下方（自动去除追踪参数并去重，单次最多 200 条）</span>
            </div>
            <textarea
              rows={5}
              value={batchText}
              onChange={(e) => setBatchText(e.target.value)}
              placeholder={"粘贴微信群聊天记录，自动识别所有 https://mp.weixin.qq.com/s/... 链接。\n支持短链接与长链接（__biz / mid / idx / sn），以及相邻的《文章标题》提示。"}
              className="w-full rounded-lg border border-line bg-bg px-3 py-2 font-mono text-[12px] text-ink placeholder:font-sans placeholder:text-ink-4 focus:border-accent focus:outline-none"
            />
            <div className="flex flex-wrap items-center gap-2">
              <input
                type="text"
                value={batchTags}
                onChange={(e) => setBatchTags(e.target.value)}
                placeholder="统一标签（如 微信群存档）"
                className="min-w-[200px] flex-1 rounded-lg border border-line bg-bg px-3 py-1.5 text-ink placeholder:text-ink-4"
              />
              <button
                type="button"
                disabled={busy}
                onClick={() => void submitWechatBatch()}
                className="rounded-lg bg-accent px-4 py-1.5 font-medium text-white hover:opacity-90 disabled:opacity-50"
              >
                {busy ? "提取导入中..." : "提取并批量导入"}
              </button>
            </div>
          </div>
        )}

        {activeTab === "ai_chat" && (
          <div className="space-y-2.5 text-ui-caption">
            <div className="grid gap-2 sm:grid-cols-[1.6fr_1fr_0.7fr]">
              <input
                type="url"
                value={aiUrl}
                onChange={(e) => setAiUrl(e.target.value)}
                placeholder="ChatGPT / Claude / Gemini 分享链接（https://chatgpt.com/share/...）"
                className="rounded-lg border border-line bg-bg px-3 py-1.5 text-ink placeholder:text-ink-4"
              />
              <input
                type="text"
                value={aiTitle}
                onChange={(e) => setAiTitle(e.target.value)}
                placeholder="对话主题标题（如：鲑科 LORe 实验设计讨论）"
                className="rounded-lg border border-line bg-bg px-3 py-1.5 text-ink placeholder:text-ink-4"
              />
              <input
                type="text"
                value={aiSource}
                onChange={(e) => setAiSource(e.target.value)}
                placeholder="平台（ChatGPT）"
                className="rounded-lg border border-line bg-bg px-3 py-1.5 text-ink placeholder:text-ink-4"
              />
            </div>
            <textarea
              rows={4}
              value={aiMd}
              onChange={(e) => setAiMd(e.target.value)}
              placeholder="可选：直接粘贴导出的对话 Markdown 正文或关键结论（防原链接失效，支持全文检索）"
              className="w-full rounded-lg border border-line bg-bg px-3 py-2 text-ink placeholder:text-ink-4 focus:border-accent focus:outline-none"
            />
            <div className="grid gap-2 sm:grid-cols-[1fr_1.4fr_auto]">
              <input
                type="text"
                value={aiTags}
                onChange={(e) => setAiTags(e.target.value)}
                placeholder="标签（如 基金思路, 脚本调试）"
                className="rounded-lg border border-line bg-bg px-3 py-1.5 text-ink placeholder:text-ink-4"
              />
              <input
                type="text"
                value={aiNote}
                onChange={(e) => setAiNote(e.target.value)}
                placeholder="核心要点批注（选填）"
                className="rounded-lg border border-line bg-bg px-3 py-1.5 text-ink placeholder:text-ink-4"
              />
              <button
                type="button"
                disabled={busy}
                onClick={() => void submitAiChat()}
                className="rounded-lg bg-accent px-4 py-1.5 font-medium text-white hover:opacity-90 disabled:opacity-50"
              >
                保存 AI 对话
              </button>
            </div>
          </div>
        )}

        {activeTab === "markdown" && (
          <div className="space-y-2.5 text-ui-caption">
            <div className="flex flex-wrap items-center gap-2">
              <select
                value={mdKind}
                onChange={(e) => setMdKind(e.target.value as "markdown" | "ai_chat")}
                className="rounded-lg border border-line bg-bg px-2.5 py-1.5 text-ink"
              >
                <option value="markdown">保存为：本地 Markdown</option>
                <option value="ai_chat">保存为：AI 对话记录</option>
              </select>
              <input
                type="text"
                value={mdTags}
                onChange={(e) => setMdTags(e.target.value)}
                placeholder="附加标签（可选，自动合并 YAML frontmatter 标签）"
                className="min-w-[200px] flex-1 rounded-lg border border-line bg-bg px-3 py-1.5 text-ink placeholder:text-ink-4"
              />
              <button
                type="button"
                disabled={busy}
                onClick={() => mdFileRef.current?.click()}
                className="rounded-lg bg-accent px-4 py-1.5 font-medium text-white hover:opacity-90 disabled:opacity-50"
              >
                选择 .md / .txt 文件（支持多选）
              </button>
              <input
                ref={mdFileRef}
                type="file"
                multiple
                accept=".md,.markdown,.txt"
                className="sr-only"
                onChange={(e) => {
                  void onMarkdownFilesPicked(e.target.files);
                  e.target.value = "";
                }}
              />
            </div>
            <p className="text-ink-4">自动解析 YAML frontmatter（title / tags / date / url / source / author）与一级标题，落盘保存到本机 `.data/clips/md/`。</p>
          </div>
        )}
      </section>

      {msg && (
        <div role="status" className="flex items-center justify-between gap-2 rounded-tile border border-line bg-surface px-3.5 py-2 text-ui-caption text-ink-2">
          <span>{msg}</span>
          <button type="button" onClick={() => setMsg(null)} className="text-ink-4 hover:text-ink" aria-label="关闭">×</button>
        </div>
      )}

      <div className="space-y-2 text-ui-caption sm:flex sm:flex-wrap sm:items-center sm:gap-2 sm:space-y-0">
        <div className="flex gap-1.5 overflow-x-auto pb-0.5 sm:flex-wrap sm:pb-0">
          {([
            ["all", `全部 (${counts.total})`],
            ["wechat", `微信公众号 (${counts.wechat})`],
            ["ai_chat", `AI 对话 (${counts.ai_chat})`],
            ["markdown", `Markdown (${counts.markdown})`],
            ["web", `网页剪藏 (${counts.web})`],
          ] as Array<["all" | ClipKind, string]>).map(([key, label]) => (
            <button
              key={key}
              type="button"
              onClick={() => setFilterKind(key)}
              className={`shrink-0 rounded-full px-3 py-1.5 font-medium transition-colors ${
                filterKind === key ? "bg-ink text-bg" : "border border-line bg-surface text-ink-2 hover:text-ink"
              }`}
            >
              {label}
            </button>
          ))}
        </div>
        <div className="flex min-w-0 flex-1 items-center gap-1.5 sm:min-w-[220px]">
          <input
            type="search"
            value={searchQ}
            onChange={(e) => {
              const v = e.target.value;
              setSearchQ(v);
              if (!v.trim() && serverSearchActive) void reloadClips();
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter") void runServerSearch(searchQ);
            }}
            placeholder="搜索标题/标签/批注，回车搜正文全文..."
            className="min-w-0 flex-1 rounded-full border border-line bg-surface px-3 py-1.5 text-ink placeholder:text-ink-4 focus:border-accent focus:outline-none"
          />
          <button
            type="button"
            disabled={busy}
            onClick={() => void runServerSearch(searchQ)}
            className="shrink-0 rounded-full border border-line bg-surface px-2.5 py-1.5 text-ink-2 hover:border-accent hover:text-accent disabled:opacity-50"
            title="在服务端数据库中检索全部剪藏正文"
          >
            {serverSearchActive ? "重搜" : "搜全文"}
          </button>
        </div>
      </div>

      <div className="flex items-center gap-1.5 overflow-x-auto pb-0.5 text-ui-caption sm:flex-wrap sm:pb-0">
        <button
          type="button"
          onClick={() => setFilterCategory("all")}
          className={`shrink-0 rounded-full px-2.5 py-1 transition-colors ${
            filterCategory === "all" ? "bg-accent font-medium text-white" : "border border-line bg-surface text-ink-3 hover:text-ink"
          }`}
        >
          全部领域
        </button>
        {CATEGORY_ORDER.map((catKey) => {
          const cMeta = CATEGORY_META[catKey];
          const n = localCategoryCounts[catKey] ?? 0;
          return (
            <button
              key={catKey}
              type="button"
              onClick={() => setFilterCategory(filterCategory === catKey ? "all" : catKey)}
              className={`shrink-0 rounded-full px-2.5 py-1 transition-colors ${
                filterCategory === catKey
                  ? "bg-accent font-medium text-white"
                  : "border border-line bg-surface text-ink-3 hover:border-accent hover:text-ink"
              }`}
            >
              {cMeta.label} <span className="num opacity-75">{n}</span>
            </button>
          );
        })}
      </div>

      {allTags.length > 0 && (
        <div className="flex gap-1.5 overflow-x-auto pb-0.5 text-ui-caption sm:flex-wrap sm:pb-0">
          <button
            type="button"
            onClick={() => setFilterTag("all")}
            className={`shrink-0 rounded-full px-2.5 py-0.5 ${filterTag === "all" ? "bg-accent font-medium text-white" : "border border-line bg-surface text-ink-3"}`}
          >
            全部标签
          </button>
          {allTags.map((tg) => (
            <button
              key={tg}
              type="button"
              onClick={() => setFilterTag(filterTag === tg ? "all" : tg)}
              className={`shrink-0 rounded-full px-2.5 py-0.5 ${filterTag === tg ? "bg-accent font-medium text-white" : "border border-line bg-surface text-ink-3 hover:border-accent"}`}
            >
              #{tg}
            </button>
          ))}
        </div>
      )}

      {visibleItems.length === 0 ? (
        <div className="rounded-card border border-dashed border-line-strong px-6 py-12 text-center text-ui-label text-ink-3">
          暂无剪藏记录。可在上方粘贴公众号链接、批量导入微信群聊天记录、保存 ChatGPT 链接或上传 `.md` 文件。
        </div>
      ) : (
        <ul className="grid grid-cols-1 gap-3.5 xl:grid-cols-2">
          {visibleItems.map((clip) => {
            const kMeta = KIND_META[clip.kind];
            const cats = clipCatsOf(clip);
            const fBadge = FETCH_BADGE[clip.fetchStatus];
            const isEditing = editingId === clip.id;
            return (
              <li key={clip.id} className="card flex h-full min-w-0 flex-col space-y-2 p-4">
                <div className="flex flex-wrap items-center gap-1.5 text-ui-caption text-ink-4">
                  {cats.map((ck) => (
                    <span key={ck} className={`rounded-full border px-2 py-0 text-[11px] font-medium ${CATEGORY_META[ck].cls}`}>
                      {CATEGORY_META[ck].label}
                    </span>
                  ))}
                  <span className={`rounded-full border px-2 py-0 text-[11px] font-medium ${kMeta.cls}`}>
                    {kMeta.label}
                  </span>
                  {clip.sourceName && <span className="font-medium text-ink-3">{clip.sourceName}</span>}
                  {fBadge && (
                    <span className={`rounded-full px-2 py-0 text-[11px] ${fBadge.cls}`}>
                      {fBadge.label}
                    </span>
                  )}
                  {(clip.projectNames ?? []).map((pn) => (
                    <Link
                      key={pn}
                      to="/my-research?tab=projects"
                      className="rounded-full border border-indigo-400/35 bg-indigo-500/10 px-2 py-0 text-[11px] font-medium text-indigo-700 dark:text-indigo-300"
                    >
                      已归入：{pn}
                    </Link>
                  ))}
                  <span className="num ml-auto">{clip.publishedAt || clip.createdAt.slice(0, 10)}</span>
                </div>

                <h2 className="line-clamp-2 text-ui-body-plus font-semibold leading-snug text-ink">
                  {clipHasFulltext(clip) ? (
                    <button
                      type="button"
                      onClick={() => void openClipReader(clip)}
                      className="text-left hover:text-accent"
                    >
                      {clip.title}
                    </button>
                  ) : clip.url ? (
                    <a href={clip.url} target="_blank" rel="noopener noreferrer" className="hover:text-accent">
                      {clip.title}
                    </a>
                  ) : (
                    clip.title
                  )}
                </h2>

                {clip.summary && (
                  <p className="line-clamp-2 text-ui-body-sm leading-relaxed text-ink-3">{clip.summary}</p>
                )}

                {clip.note && (
                  <QuickNotePopover
                    note={clip.note}
                    align="left"
                    onSave={(nextNote) => saveClipNoteOnly(clip.id, nextNote)}
                  >
                    <p className="rounded-lg border border-accent/25 bg-accent/[0.05] px-2.5 py-1.5 text-ui-caption text-ink-2 transition-colors hover:border-accent/50">
                      <span className="mr-1 font-semibold text-accent">批注：</span>
                      {clip.note}
                    </p>
                  </QuickNotePopover>
                )}

                {clip.tags.length > 0 && (
                  <div className="flex flex-wrap gap-1.5">
                    {clip.tags.map((tg) => (
                      <button
                        key={tg}
                        type="button"
                        onClick={() => setFilterTag(tg)}
                        className="rounded-full bg-accent/10 px-2 py-0.5 text-[11px] text-accent hover:bg-accent/20"
                      >
                        #{tg}
                      </button>
                    ))}
                  </div>
                )}

                {isEditing && (
                  <div className="space-y-2 rounded-lg border border-line bg-bg p-3 text-ui-caption">
                    <input
                      type="text"
                      value={editTitle}
                      onChange={(e) => setEditTitle(e.target.value)}
                      className="w-full rounded border border-line bg-surface px-2.5 py-1.5 text-ink"
                      placeholder="标题"
                    />
                    <div className="space-y-1.5">
                      <div className="text-[11px] text-ink-4">所属分类（可多选，最多 3 个）：</div>
                      <div className="flex flex-wrap gap-1.5">
                        {CATEGORY_ORDER.map((ck) => {
                          const active = editCategories.includes(ck);
                          return (
                            <button
                              key={ck}
                              type="button"
                              onClick={() => toggleEditCategory(ck)}
                              className={`rounded-full border px-2 py-0.5 text-[11px] font-medium transition-colors ${
                                active ? "border-accent bg-accent text-white" : `${CATEGORY_META[ck].cls} opacity-75 hover:opacity-100`
                              }`}
                            >
                              {active ? "✓ " : ""}{CATEGORY_META[ck].label}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                    <input
                      type="text"
                      value={editTags}
                      onChange={(e) => setEditTags(e.target.value)}
                      className="w-full rounded border border-line bg-surface px-2.5 py-1.5 text-ink"
                      placeholder="自定义标签（逗号分隔）"
                    />
                    <textarea
                      rows={2}
                      value={editNote}
                      onChange={(e) => setEditNote(e.target.value)}
                      className="w-full rounded border border-line bg-surface px-2.5 py-1.5 text-ink"
                      placeholder="批注"
                    />
                    <div className="flex gap-2">
                      <button type="button" disabled={busy} onClick={() => void saveEdit(clip.id)} className="rounded bg-accent px-3 py-1 font-medium text-white">保存</button>
                      <button type="button" onClick={() => setEditingId(null)} className="rounded border border-line px-3 py-1 text-ink-3">取消</button>
                    </div>
                  </div>
                )}

                <div className="mt-auto flex flex-wrap items-center gap-3 border-t border-line-soft pt-2 text-ui-caption text-ink-3">
                  <QuickNotePopover
                    note={clip.note}
                    onSave={(nextNote) => saveClipNoteOnly(clip.id, nextNote)}
                  />
                  <ProjectAttachButton
                    itemKey={`clip:${clip.id}`}
                    itemKind={clip.kind}
                    defaultRole="inspiration"
                    title={clip.title}
                    url={clip.url ?? "/clips"}
                    sourceName={clip.sourceName}
                  />
                  {clipHasFulltext(clip) && (
                    <button
                      type="button"
                      onClick={() => void openClipReader(clip)}
                      className="font-medium text-accent hover:underline"
                    >
                      阅读全文{formatCharHint(clip.contentLength)} →
                    </button>
                  )}
                  {clip.url && (
                    <a href={clip.url} target="_blank" rel="noopener noreferrer" className="hover:text-accent">
                      原文 ↗
                    </a>
                  )}
                  <button
                    type="button"
                    onClick={() => {
                      if (isEditing) setEditingId(null);
                      else {
                        setEditingId(clip.id);
                        setEditTitle(clip.title);
                        setEditCategories(clipCatsOf(clip));
                        setEditTags(clip.tags.join(", "));
                        setEditNote(clip.note ?? "");
                      }
                    }}
                    className="hover:text-accent"
                  >
                    编辑
                  </button>
                  <button type="button" onClick={() => void handleDownloadMarkdown(clip)} className="hover:text-accent">
                    导出 .md
                  </button>
                  {clip.url && clip.kind !== "ai_chat" && (
                    <button type="button" disabled={busy} onClick={() => void refetchOne(clip.id)} className="hover:text-accent disabled:opacity-50">
                      重抓
                    </button>
                  )}
                  <ArchiveActionButton
                    entityType="clip"
                    entityId={clip.id}
                    bucket="completed"
                    reason="completed"
                    title={clip.title}
                    sourceName={clip.sourceName}
                    label="封存归档"
                    invalidatePaths={["/clips"]}
                    className="ml-auto text-ink-3 hover:text-accent disabled:opacity-50"
                    onError={(err) => setMsg(err)}
                    onArchived={() => {
                      setItems((prev) => prev.filter((x) => x.id !== clip.id));
                      setMsg(`已封存归档剪藏《${clip.title.slice(0, 36)}》，可随时前往 /archive 查看或放回。`);
                    }}
                  />
                  <button type="button" disabled={busy} onClick={() => void removeOne(clip)} className="text-ink-4 hover:text-hot disabled:opacity-50">
                    删除
                  </button>
                </div>
              </li>
            );
          })}
        </ul>
      )}
      <LoadMoreBar
        loaded={items.length}
        total={Math.max(total, counts.total)}
        hasMore={hasMore}
        loading={loadingMore}
        stepLabel={`加载更多 (+${CLIPS_PAGE_SIZE})`}
        onLoadMore={() => void loadMoreClips(CLIPS_PAGE_SIZE)}
        onLoadAll={() => void loadMoreClips(200)}
      />

      {readerClip && (() => {
        const rkMeta = KIND_META[readerClip.kind];
        const rCats = clipCatsOf(readerClip);
        const isRaw = Boolean(rawModeIds[readerClip.id]);
        const readerContentMd = readerClip.contentMd ?? clipContentCacheRef.current.get(readerClip.id) ?? null;
        const hasPrev = readerIndex > 0;
        const hasNext = readerIndex >= 0 && readerIndex < visibleItems.length - 1;
        return (
          <div
            className="fixed inset-0 z-50 flex justify-end bg-black/40 backdrop-blur-[2px]"
            role="dialog"
            aria-modal="true"
            aria-label={readerClip.title}
            onClick={(e) => {
              if (e.target === e.currentTarget) setReaderClipId(null);
            }}
          >
            <div
              onTouchStart={clipDrawerTouch.onTouchStart}
              onTouchEnd={clipDrawerTouch.onTouchEnd}
              className="flex h-full w-full max-w-[820px] flex-col border-l border-line bg-surface shadow-2xl"
            >
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line-soft bg-bg-sunk/60 px-4 pb-2.5 pt-[max(10px,env(safe-area-inset-top))] text-ui-caption">
                <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => setReaderClipId(null)}
                    className="inline-flex min-h-9 shrink-0 items-center rounded-lg border border-line bg-surface px-2.5 py-1 font-medium text-ink sm:hidden"
                    aria-label="返回"
                  >
                    ← 返回
                  </button>
                  {rCats.slice(0, 2).map((ck) => (
                    <span key={ck} className={`rounded-full border px-2 py-0 text-[11px] font-medium ${CATEGORY_META[ck].cls}`}>
                      {CATEGORY_META[ck].label}
                    </span>
                  ))}
                  <span className={`truncate rounded-full border px-2 py-0 text-[11px] font-medium ${rkMeta.cls}`}>
                    {readerClip.sourceName || rkMeta.label}
                  </span>
                  <span className="hidden text-ink-4 sm:inline">
                    {isRaw
                      ? "原始 Markdown 源码"
                      : readerClip.kind === "wechat" || readerClip.kind === "web"
                        ? "文章阅读视图"
                        : readerClip.kind === "ai_chat"
                          ? "对话阅读视图"
                          : "文档阅读视图"}
                  </span>
                </div>
                <div className="flex flex-wrap items-center gap-1.5">
                  {hasPrev && (
                    <button
                      type="button"
                      onClick={() => void openClipReader(visibleItems[readerIndex - 1]!)}
                      className="hidden rounded-md border border-line bg-surface px-2.5 py-1 text-ink-2 hover:border-accent hover:text-accent sm:inline-flex"
                    >
                      ← 上一篇
                    </button>
                  )}
                  {hasNext && (
                    <button
                      type="button"
                      onClick={() => void openClipReader(visibleItems[readerIndex + 1]!)}
                      className="hidden rounded-md border border-line bg-surface px-2.5 py-1 text-ink-2 hover:border-accent hover:text-accent sm:inline-flex"
                    >
                      下一篇 →
                    </button>
                  )}
                  {(readerClip.kind === "wechat" || readerClip.kind === "web") && readerClip.url && (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void refetchOne(readerClip.id)}
                      className="rounded-md border border-line bg-surface px-2 py-1 font-medium text-ink-2 hover:border-accent hover:text-accent disabled:opacity-50"
                    >
                      重新抓取
                    </button>
                  )}
                  <button
                    type="button"
                    disabled={!readerContentMd}
                    onClick={() => setRawModeIds((prev) => ({ ...prev, [readerClip.id]: !prev[readerClip.id] }))}
                    className="rounded-md border border-line bg-surface px-2 py-1 font-medium text-ink-2 hover:border-accent hover:text-accent disabled:opacity-50"
                  >
                    {isRaw ? "阅读视图" : "源码"}
                  </button>
                  <button
                    type="button"
                    disabled={!readerContentMd}
                    onClick={() => {
                      if (!readerContentMd) return;
                      void copyText(readerContentMd).then(() => setMsg("已复制 Markdown 正文。"));
                    }}
                    className="rounded-md border border-line bg-surface px-2 py-1 text-ink-2 hover:border-accent hover:text-accent disabled:opacity-50"
                  >
                    复制 MD
                  </button>
                  <button
                    type="button"
                    disabled={readerLoading && !readerContentMd}
                    onClick={() => void handleDownloadMarkdown({ ...readerClip, contentMd: readerContentMd })}
                    className="inline-flex rounded-md border border-line bg-surface px-2 py-1 text-ink-2 hover:border-accent hover:text-accent disabled:opacity-50"
                  >
                    下载 .md
                  </button>
                  <button
                    type="button"
                    onClick={() => setReaderClipId(null)}
                    className="ml-0.5 hidden min-h-8 items-center rounded-md border border-line bg-surface px-3 py-1 font-medium text-ink hover:border-hot hover:text-hot sm:inline-flex"
                  >
                    关闭 ×
                  </button>
                </div>
              </div>
              <div className="flex-1 overflow-y-auto px-6 py-7 sm:px-10">
                <div className="mx-auto max-w-[680px]">
                  {readerLoading && !readerContentMd ? (
                    <div className="space-y-3 py-8">
                      <div className="h-6 w-3/4 animate-pulse rounded bg-bg-sunk" />
                      <div className="h-4 w-1/3 animate-pulse rounded bg-bg-sunk" />
                      <div className="h-4 w-full animate-pulse rounded bg-bg-sunk" />
                      <div className="h-4 w-5/6 animate-pulse rounded bg-bg-sunk" />
                      <div className="h-4 w-4/5 animate-pulse rounded bg-bg-sunk" />
                      <p className="pt-2 text-ui-caption text-ink-4">正在按需拉取本地全文快照…</p>
                    </div>
                  ) : readerError && !readerContentMd ? (
                    <div className="space-y-3 rounded-xl border border-rose-400/35 bg-rose-500/[0.06] p-5 text-ui-body-sm text-rose-700 dark:text-rose-300">
                      <p>{readerError}</p>
                      <button
                        type="button"
                        onClick={() => void openClipReader(readerClip)}
                        className="rounded-lg border border-rose-400/40 bg-surface px-3 py-1.5 text-ui-caption font-medium text-ink hover:border-accent hover:text-accent"
                      >
                        重试加载
                      </button>
                    </div>
                  ) : isRaw ? (
                    <pre className="mono whitespace-pre-wrap text-[12px] leading-relaxed text-ink-2">{readerContentMd ?? ""}</pre>
                  ) : (
                    <>
                      <header className="mb-5 border-b border-line-soft pb-4">
                        <h2 className="text-[21px] font-bold leading-snug text-ink">{readerClip.title}</h2>
                        <div className="mt-2.5 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-ui-caption text-ink-4">
                          {readerClip.sourceName && <span className="font-medium text-ink-3">{readerClip.sourceName}</span>}
                          {readerClip.author && <span>作者：{readerClip.author}</span>}
                          <span className="num">{readerClip.publishedAt || readerClip.createdAt.slice(0, 10)}</span>
                          {readerClip.url && (
                            <a href={readerClip.url} target="_blank" rel="noopener noreferrer" className="text-accent hover:underline">
                              原文链接 ↗
                            </a>
                          )}
                        </div>
                        {readerClip.note && (
                          <div className="mt-3">
                            <QuickNotePopover
                              note={readerClip.note}
                              align="left"
                              onSave={(nextNote) => saveClipNoteOnly(readerClip.id, nextNote)}
                            >
                              <p className="rounded-lg border border-accent/25 bg-accent/[0.06] px-3 py-2 text-ui-caption text-ink-2 hover:border-accent/50">
                                <span className="mr-1 font-semibold text-accent">批注：</span>
                                {readerClip.note}
                              </p>
                            </QuickNotePopover>
                          </div>
                        )}
                      </header>
                      <MarkdownPreview
                        content={readerContentMd ?? readerClip.summary ?? ""}
                        variant={readerClip.kind === "wechat" || readerClip.kind === "web" ? "article" : "default"}
                      />
                    </>
                  )}
                </div>
              </div>
              <div className="space-y-2 border-t border-line-soft bg-bg-sunk/65 px-4 pb-[max(12px,env(safe-area-inset-bottom))] pt-2.5 text-ui-caption">
                <div className="flex flex-wrap items-center gap-2">
                  <QuickNotePopover
                    note={readerClip.note}
                    align="left"
                    placement="top"
                    onSave={(nextNote) => saveClipNoteOnly(readerClip.id, nextNote)}
                  />
                  <ProjectAttachButton
                    itemKey={`clip:${readerClip.id}`}
                    itemKind={readerClip.kind}
                    defaultRole="inspiration"
                    title={readerClip.title}
                    url={readerClip.url ?? "/clips"}
                    sourceName={readerClip.sourceName}
                    placement="top"
                  />
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void promoteClipToNote(readerClip)}
                    className="rounded-full border border-line bg-surface px-2.5 py-1 text-[11px] font-medium text-ink-2 hover:border-accent hover:text-accent disabled:opacity-50"
                  >
                    + 转为精读笔记
                  </button>
                  {readerClip.url && (
                    <a
                      href={readerClip.url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="ml-auto rounded-full border border-line bg-surface px-3 py-1 text-[11px] font-medium text-accent hover:border-accent"
                    >
                      原文 ↗
                    </a>
                  )}
                </div>
                <div className="flex items-center justify-between gap-2 border-t border-line-soft pt-2">
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      disabled={!hasPrev}
                      onClick={() => hasPrev && void openClipReader(visibleItems[readerIndex - 1]!)}
                      className="inline-flex min-h-10 items-center rounded-lg border border-line bg-surface px-3 py-1.5 font-medium text-ink-2 hover:border-accent hover:text-accent active:bg-bg-sunk disabled:opacity-40"
                    >
                      ← 上一篇
                    </button>
                    <button
                      type="button"
                      disabled={!hasNext}
                      onClick={() => hasNext && void openClipReader(visibleItems[readerIndex + 1]!)}
                      className="inline-flex min-h-10 items-center rounded-lg border border-line bg-surface px-3 py-1.5 font-medium text-ink-2 hover:border-accent hover:text-accent active:bg-bg-sunk disabled:opacity-40"
                    >
                      下一篇 →
                    </button>
                  </div>
                  <button
                    type="button"
                    onClick={() => setReaderClipId(null)}
                    className="inline-flex min-h-10 items-center rounded-lg bg-ink px-4 py-1.5 font-semibold text-bg hover:opacity-90 active:opacity-85"
                  >
                    ✕ 关闭返回
                  </button>
                </div>
              </div>
            </div>
          </div>
        );
      })()}
    </div>
  );
}
