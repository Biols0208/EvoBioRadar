import { useEffect, useRef, useState } from "react";
import { redirect, useLoaderData, useNavigation, useSearchParams } from "react-router";
import type { Route } from "./+types/all";
import type { PoolResponse } from "@aihot/contracts/site";
import { parsePoolTab, poolTabValue } from "@aihot/contracts/pool-filters";
import { displayTagIn } from "@aihot/contracts/taxonomy";
import { SEO_TITLES, SITE, subjectAfter } from "@aihot/site";
import { ENGLISH } from "@aihot/contracts/english";
import { beijingTime } from "@aihot/contracts/time";
import { apiGet, cachedPage, loadOr404, pagePathname } from "../lib/api.server";
import { pageReuse } from "../lib/page-reuse";
import { feedListPath, filterParams, hasFeedFilters, itemListLd, listPath, pageMeta, readFilters } from "../lib/seo";
import { ActiveFilters, CategoryTabs, FeedBar, FilterButton, PoolFilterButton, PoolFilterSummary, SearchField, TagClear } from "../features/feed/Filters";
import { PillTabs } from "../components/ui/Tabs";
import { DayList, Pagination } from "../features/feed/DayList";
import { EmptyState } from "../components/ui/Page";
import { IconSearch } from "../components/icons";
import { PhoneBar } from "../components/shell/PhoneBar";
import { isPhone, type Screen } from "../components/shell/screens";
import { openSearch } from "../features/search/SearchOverlay";
import { addRecentSearch } from "../lib/local-state";
import { formatCount } from "../lib/format";
import { Link } from "../lib/link";
import { apiIn, L, localeOf, localizePath, pagePath, translator, useLocale, useT } from "../lib/i18n";
import type { TrackedJournalCatalogResponse, TrackedJournalGroup } from "../../../../modules/evobio/shared/types";

export const handle: Screen = { tab: "featured", name: L("全部", "All") };
export { pageHeaders as headers } from "../lib/api.server";
export const { clientLoader, shouldRevalidate } = pageReuse<typeof loader>();

const ALL_TITLE = L(subjectAfter("全部", "动态"), `All ${SITE.subject} News`);

type ArchiveYear = { year: number; total: number; months: Array<{ month: number; count: number }> };
type CustomJournalMode = "epmc_issn" | "crossref_issn" | "openalex_issn" | "rss";
type CustomJournal = {
  id: string;
  sourceId: string;
  name: string;
  issn: string | null;
  feedUrl: string | null;
  mode: CustomJournalMode;
  tier: string;
  enabled: boolean;
  health: string;
  articleCount?: number;
  fetchStatus?: { status: string; found: number; created: number; fallbackUsed?: CustomJournalMode; error?: string };
};
const JOURNAL_MODE_LABEL: Record<CustomJournalMode, string> = {
  epmc_issn: "Europe PMC",
  crossref_issn: "Crossref",
  openalex_issn: "OpenAlex",
  rss: "RSS",
};
type JournalHit = { name: string; issn: string | null; homepage: string | null; worksCount: number; publisher: string | null };

export async function loader({ request }: Route.LoaderArgs) {
  const upstream = new Headers();
  const url = new URL(request.url);
  const locale = localeOf(pagePathname(request));
  const q = url.searchParams.get("q")?.trim().slice(0, 200) || null;
  const view = parsePoolTab(url.searchParams.get("tab"));
  const tab = poolTabValue({ ...view, tab: q ? view.tab : "time" });
  const rawYear = url.searchParams.get("year");
  const rawMonth = url.searchParams.get("month");
  const year = rawYear && /^\d{4}$/.test(rawYear) ? Number(rawYear) : null;
  const month = year && rawMonth && /^(?:[1-9]|1[0-2])$/.test(rawMonth) ? Number(rawMonth) : null;
  // Older deep-paging parameters (deep, anchorAt) still open a normal page.
  const page = Math.min(Math.max(Number.parseInt(url.searchParams.get("page") ?? "1", 10) || 1, 1), 50);
  const [data, archiveRes, journalRes, journalCatalog] = await Promise.all([
    loadOr404<PoolResponse>(
      listPath(apiIn("/pool", locale), { ...filterParams(readFilters(url.searchParams)), q, tab, year: year ? String(year) : null, month: month ? String(month) : null, page: page > 1 ? page : null }),
      // The busy page keeps the search, so it can be tried again as it was.
      { responseHeaders: upstream, signal: request.signal, busyRedirect: localizePath(`/all/search-busy${url.search}`, locale) },
    ),
    apiGet<{ years: ArchiveYear[] }>("/api/site/evobio/archive-months", { signal: request.signal }).catch(() => ({ years: [] as ArchiveYear[] })),
    apiGet<{ items: CustomJournal[] }>("/api/site/evobio/journals", { signal: request.signal }).catch(() => ({ items: [] as CustomJournal[] })),
    apiGet<TrackedJournalCatalogResponse>("/api/site/evobio/journals/catalog", { signal: request.signal }).catch(() => null),
  ]);
  // Past the last page of what there is: the last page, with the same search and filters.
  if (data.total > 0 && data.page > data.pageCount) throw redirect(localizePath(pageHref(url.searchParams, data.pageCount), locale));
  // Only searches display the site-wide update time. An unrelated publication must not
  // change a filtered list's validator. Searches, in turn, never show the daily count.
  const pageData = q ? { ...data, todayCount: null } : { ...data, freshness: null };
  return cachedPage(60, { data: pageData, archiveYears: archiveRes.years ?? [], customJournals: journalRes.items ?? [], journalCatalog }, upstream);
}

export function meta({ loaderData, location }: Route.MetaArgs) {
  const locale = localeOf(location.pathname);
  const t = translator(locale);
  const f = loaderData?.data.filters;
  const q = f?.q;
  const page = loaderData?.data.page ?? 1;
  const path = listPath("/all", { ...(f && filterParams(f)), q, tab: f && poolTabValue({ ...f, tab: q ? f.tab : "time" }), page: page > 1 ? page : null });
  const filtered = !!q || hasFeedFilters(f);
  const title = `${q ? t(`搜索：${q}`, `Search: ${q}`) : filtered ? t(ALL_TITLE) : t(SEO_TITLES.all, ENGLISH?.seoTitles.all ?? SEO_TITLES.all)}${page > 1 ? t(` · 第 ${page} 页`, ` · Page ${page}`) : ""}`;
  // The first page stands in search for the whole list; later pages only shift its reports along, and
  // their links stay followed so every report is still reached.
  const noindex = filtered || page > 1;
  return pageMeta({
    locale,
    title,
    description: t(
      `${SITE.name} 收录的${subjectAfter("全部", "相关动态")}，可按频道、类别与标签筛选，支持中英文搜索。`,
      `Every ${SITE.subject} story ${SITE.name} tracks, newest first: filter by channel, category and tag, or search in English or Chinese.`,
    ),
    path,
    noindex,
    jsonLd: noindex ? undefined : itemListLd(path, title, loaderData?.data.items.map((i) => i.title) ?? [], locale),
  });
}

const ALL_BACK = L("全部", "All");

function pageHref(params: URLSearchParams, page: number) {
  return feedListPath("/all", params, { page: page > 1 ? page : null });
}

export default function AllPage() {
  const { data, archiveYears, customJournals: initialJournals, journalCatalog: initialCatalog } = useLoaderData<typeof loader>();
  const [params] = useSearchParams();
  const navigation = useNavigation();
  const t = useT();
  const locale = useLocale();
  const f = data.filters;
  const busy = navigation.state === "loading" && !!navigation.location && pagePath(navigation.location.pathname) === "/all";
  const { channel, category } = filterParams(f);
  // A new search from here keeps the list's filter and, for a search, the chosen order (as the phone search does).
  const keep = { channel, category, tab: poolTabValue(f) };
  const searchTabHref = (tab: "time" | "relevance") => feedListPath("/all", params, { tab: tab === "relevance" ? tab : null });
  const shownTag = f.tag ? displayTagIn(f.tag, locale) : null;
  const filtered = hasFeedFilters(f);
  const clearFilters = feedListPath("/all", params, { category: null, channel: null, tag: null, fields: null, minScore: null, year: null, month: null });
  const title = f.q ? t(`搜索“${f.q}”`, `Search: “${f.q}”`) : f.tag ? (shownTag ? `#${shownTag}` : t("标签筛选", "Tag filter")) : null;
  const updated = data.freshness && beijingTime(data.freshness);
  const found = data.total >= 2000 ? t("2000+", "2,000+") : formatCount(data.total, locale);

  // Collapsible Year/Month archive state.
  const [timelineOpen, setTimelineOpen] = useState(Boolean(f.year));
  const [openYears, setOpenYears] = useState<Record<number, boolean>>(() => (f.year ? { [f.year]: true } : archiveYears[0] ? { [archiveYears[0].year]: true } : {}));
  // Interactive custom journals state.
  const [journalPanelOpen, setJournalPanelOpen] = useState(false);
  const [journals, setJournals] = useState<CustomJournal[]>(initialJournals);
  // Full tracked journals directory state.
  const [catalogOpen, setCatalogOpen] = useState(() => params.get("journals") === "1");
  const [catalog, setCatalog] = useState<TrackedJournalCatalogResponse | null>(initialCatalog);
  const [catalogLoading, setCatalogLoading] = useState(false);
  const [catalogError, setCatalogError] = useState<string | null>(null);
  const [catalogGroup, setCatalogGroup] = useState<"all" | TrackedJournalGroup>("all");
  const [catalogQ, setCatalogQ] = useState("");

  const loadCatalog = async () => {
    setCatalogLoading(true);
    setCatalogError(null);
    try {
      const res = await fetch("/api/site/evobio/journals/catalog", { headers: { Accept: "application/json" } });
      if (!res.ok) {
        setCatalogError(`加载期刊目录失败（HTTP ${res.status}）`);
        return;
      }
      const json = (await res.json()) as TrackedJournalCatalogResponse;
      setCatalog(json);
    } catch {
      setCatalogError("网络异常，暂时无法加载在检期刊目录。");
    } finally {
      setCatalogLoading(false);
    }
  };

  useEffect(() => {
    if (!initialCatalog || journals.length !== initialJournals.length) {
      void loadCatalog();
    }
  }, [journals.length, initialCatalog, initialJournals.length]);

  const filteredCatalog = (catalog?.items ?? []).filter((j) => {
    if (catalogGroup !== "all" && j.group !== catalogGroup) return false;
    const q = catalogQ.trim().toLowerCase();
    if (q && !`${j.name} ${j.issn ?? ""} ${j.sourceName}`.toLowerCase().includes(q)) return false;
    return true;
  });
  const [jQuery, setJQuery] = useState("");
  const [jHits, setJHits] = useState<JournalHit[]>([]);
  const [jName, setJName] = useState("");
  const [jIssn, setJIssn] = useState("");
  const [jFeedUrl, setJFeedUrl] = useState("");
  const [jTier, setJTier] = useState<"T1" | "T1_5" | "T2">("T1_5");
  const [jBusy, setJBusy] = useState(false);
  const [jNotice, setJNotice] = useState<{ kind: "ok" | "error" | "info"; text: string } | null>(null);
  const [backfillingId, setBackfillingId] = useState<string | null>(null);
  const [backfillResultById, setBackfillResultById] = useState<Record<string, { ok: boolean; complete?: boolean; text: string }>>({});
  const [showDomainBf, setShowDomainBf] = useState(false);
  const [domainStartYear, setDomainStartYear] = useState(2018);
  const [domainEndYear, setDomainEndYear] = useState(() => new Date().getFullYear() - 1);
  const [domainGroup, setDomainGroup] = useState("all");
  const [domainPerYear, setDomainPerYear] = useState(150);
  const [domainSort, setDomainSort] = useState<"cited" | "date">("cited");
  const [domainKeywordsText, setDomainKeywordsText] = useState("");
  const [domainGroupCounts, setDomainGroupCounts] = useState<Record<string, number> | null>(null);
  const [domainBfRunning, setDomainBfRunning] = useState(false);
  const [domainBfMsg, setDomainBfMsg] = useState<{ kind: "ok" | "error" | "info"; text: string } | null>(null);
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const loadDomainBackfillDefaults = async (force = false) => {
    try {
      const res = await fetch("/api/site/evobio/journals/domain-backfill/defaults", {
        headers: { Accept: "application/json" },
      });
      if (!mountedRef.current) return;
      if (!res.ok) {
        setDomainBfMsg({ kind: "error", text: `加载默认关键词失败（HTTP ${res.status}），也可手动输入或直接留空启动（后端会自动兜底）` });
        return;
      }
      const json = (await res.json()) as {
        defaultKeywords?: string[];
        groupCounts?: Record<string, number>;
        currentJob?: { status: "running" | "done" | "error"; phase: string; result?: { ok: boolean; fetched: number; created: number; reused: number; journalCount: number } | null; error?: string | null } | null;
      };
      if (Array.isArray(json.defaultKeywords) && (force || !domainKeywordsText.trim())) {
        setDomainKeywordsText(json.defaultKeywords.join("\n"));
      }
      if (json.groupCounts) setDomainGroupCounts(json.groupCounts);
      if (json.currentJob?.status === "running") {
        setDomainBfRunning(true);
        setDomainBfMsg({ kind: "info", text: json.currentJob.phase });
      } else if (force) {
        setDomainBfMsg({ kind: "ok", text: `已载入 ${json.defaultKeywords?.length ?? 0} 个个人画像默认英文关键词。` });
      }
    } catch {
      if (mountedRef.current) {
        setDomainBfMsg({ kind: "error", text: "加载默认关键词请求异常，请确认服务正常运行。" });
      }
    }
  };

  const startDomainBackfill = async () => {
    const kws = domainKeywordsText.split(/[\n,，;；]+/).map((s) => s.trim()).filter(Boolean);
    setDomainBfRunning(true);
    setDomainBfMsg({
      kind: "info",
      text: kws.length > 0
        ? `正在后台启动 ${domainStartYear}–${domainEndYear} 年领域关键词历史回填（0 Token）...`
        : `未手动填词，将自动使用个人画像默认英文关键词启动 ${domainStartYear}–${domainEndYear} 年回填（0 Token）...`,
    });
    try {
      const startRes = await fetch("/api/site/evobio/journals/domain-backfill", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          startYear: domainStartYear,
          endYear: domainEndYear,
          journalGroup: domainGroup,
          perYear: domainPerYear,
          sort: domainSort,
          ...(kws.length > 0 ? { keywords: kws } : {}),
        }),
      });
      if (!startRes.ok) {
        if (mountedRef.current) setDomainBfMsg({ kind: "error", text: `启动失败（HTTP ${startRes.status}）` });
        return;
      }
      const started = (await startRes.json()) as { ok: boolean; error?: string };
      if (!started.ok) {
        if (mountedRef.current) setDomainBfMsg({ kind: "error", text: started.error ?? "启动失败" });
        return;
      }
      const deadline = Date.now() + 360_000;
      while (Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 2000));
        if (!mountedRef.current) return;
        const stRes = await fetch("/api/site/evobio/journals/domain-backfill/status", {
          headers: { Accept: "application/json" },
        });
        if (!mountedRef.current) return;
        if (!stRes.ok) continue;
        const stJson = (await stRes.json()) as {
          ok: boolean;
          job: {
            status: "running" | "done" | "error";
            phase: string;
            result: { ok: boolean; startYear: number; endYear: number; journalCount: number; keywordsUsed?: string[]; fetched: number; created: number; reused: number; trendsUpdated: boolean; error?: string } | null;
            error: string | null;
          } | null;
        };
        const job = stJson.job;
        if (!job) continue;
        if (job.status === "running") {
          setDomainBfMsg({ kind: "info", text: job.phase });
          continue;
        }
        if (job.status === "done" && job.result?.ok) {
          const out = job.result;
          if (!domainKeywordsText.trim() && Array.isArray(out.keywordsUsed) && out.keywordsUsed.length > 0) {
            setDomainKeywordsText(out.keywordsUsed.join("\n"));
          }
          setDomainBfMsg({
            kind: "ok",
            text: `✓ ${out.startYear}–${out.endYear} 年完成！覆盖 ${out.journalCount} 本期刊，拉取 ${out.fetched} 篇，新入库 ${out.created} 篇（复用 ${out.reused} 篇）${out.trendsUpdated ? "，趋势正在后台重算。" : "。"}`,
          });
          void loadCatalog();
        } else {
          setDomainBfMsg({ kind: "error", text: `回填失败：${job.error ?? job.result?.error ?? "未知错误"}` });
        }
        return;
      }
      if (mountedRef.current) {
        setDomainBfMsg({ kind: "info", text: "后台任务仍在运行中，稍后重新打开面板可继续查看结果。" });
      }
    } catch (err) {
      if (mountedRef.current) {
        setDomainBfMsg({ kind: "error", text: `请求异常：${err instanceof Error ? err.message : String(err)}` });
      }
    } finally {
      if (mountedRef.current) setDomainBfRunning(false);
    }
  };

  const loadJournals = async () => {
    try {
      const res = await fetch("/api/site/evobio/journals", { headers: { Accept: "application/json" } });
      if (!res.ok) return;
      const json = (await res.json()) as { items?: CustomJournal[] };
      if (Array.isArray(json.items)) setJournals(json.items);
    } catch {
      // Ignore refresh errors.
    }
  };

  const searchJournals = async () => {
    if (!jQuery.trim()) return;
    setJBusy(true);
    setJNotice(null);
    try {
      const res = await fetch(`/api/site/evobio/journals/search?q=${encodeURIComponent(jQuery.trim())}`);
      if (!res.ok) {
        setJNotice({ kind: "error", text: `检索失败（HTTP ${res.status}）` });
        return;
      }
      const json = (await res.json()) as { items?: JournalHit[] };
      setJHits(json.items ?? []);
      if ((json.items ?? []).length === 0) setJNotice({ kind: "info", text: "未检索到匹配期刊，可手动填写 ISSN 或 RSS。" });
    } catch {
      setJNotice({ kind: "error", text: "网络异常，请稍后重试。" });
    } finally {
      setJBusy(false);
    }
  };

  const submitJournal = async () => {
    if (!jName.trim() || (!jIssn.trim() && !jFeedUrl.trim())) {
      setJNotice({ kind: "error", text: "请填写期刊名称，并提供 ISSN 或 RSS 地址。" });
      return;
    }
    setJBusy(true);
    setJNotice(null);
    try {
      const res = await fetch("/api/site/evobio/journals", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: jName.trim(), issn: jIssn.trim() || null, feedUrl: jFeedUrl.trim() || null, tier: jTier }),
      });
      if (!res.ok) {
        const errBody = (await res.json().catch(() => null)) as { detail?: unknown; code?: string } | null;
        const detailText = typeof errBody?.detail === "string" ? errBody.detail : (errBody?.code ?? `HTTP ${res.status}`);
        setJNotice({ kind: "error", text: `添加失败：${detailText}` });
        return;
      }
      const created = (await res.json()) as CustomJournal;
      setJournals((prev) => [created, ...prev.filter((j) => j.id !== created.id)]);
      setJName("");
      setJIssn("");
      setJFeedUrl("");
      setJHits([]);
      const fs = created.fetchStatus;
      const fbText = fs?.fallbackUsed ? `，已自动切换至 ${JOURNAL_MODE_LABEL[fs.fallbackUsed]} 通道` : "";
      const bfHint = created.issn ? " 后台正在自动回填该刊近 3 年历史文献（0 Token）并纳入 /all 历史年月与 /trends 趋势评估。" : "";
      if (fs?.status === "ok") {
        setJNotice({ kind: "ok", text: `已添加「${created.name}」，并完成首次抓取（发现 ${fs.found} 篇，新入库 ${fs.created} 篇${fbText}）。${bfHint}` });
      } else if (fs?.error) {
        setJNotice({ kind: "info", text: `已添加「${created.name}」（首次抓取提示：${fs.error}，后台会继续自动重试）。${bfHint}` });
      } else {
        setJNotice({ kind: "ok", text: `已添加期刊「${created.name}」，后台将按周期自动采集。${bfHint}` });
      }
    } catch {
      setJNotice({ kind: "error", text: "网络异常，请稍后重试。" });
    } finally {
      setJBusy(false);
    }
  };

  const fetchJournalNow = async (j: CustomJournal) => {
    setJBusy(true);
    setJNotice({ kind: "info", text: `正在抓取「${j.name}」...` });
    try {
      const res = await fetch(`/api/site/evobio/journals/${encodeURIComponent(j.id)}/fetch`, { method: "POST" });
      if (!res.ok) {
        setJNotice({ kind: "error", text: `抓取失败（HTTP ${res.status}）` });
        return;
      }
      const out = (await res.json()) as {
        ok: boolean;
        status: string;
        found: number;
        created: number;
        mode?: CustomJournalMode;
        fallbackUsed?: CustomJournalMode;
        health?: string;
        error?: string;
      };
      if (out.health || out.mode) {
        setJournals((prev) =>
          prev.map((item) =>
            item.id === j.id
              ? { ...item, ...(out.health ? { health: out.health } : {}), ...(out.mode ? { mode: out.mode } : {}) }
              : item,
          ),
        );
      }
      const fbText = out.fallbackUsed ? `（已自动切换至 ${JOURNAL_MODE_LABEL[out.fallbackUsed]} 通道）` : "";
      setJNotice(
        out.ok
          ? { kind: "ok", text: `「${j.name}」抓取完成：发现 ${out.found} 篇，新入库 ${out.created} 篇。${fbText}` }
          : { kind: "error", text: `「${j.name}」抓取未成功：${out.error ?? out.status}` },
      );
      void loadJournals();
    } catch {
      setJNotice({ kind: "error", text: "网络异常，请稍后重试。" });
    } finally {
      setJBusy(false);
    }
  };

  const backfillJournalNow = async (j: CustomJournal) => {
    setJBusy(true);
    setBackfillingId(j.id);
    setBackfillResultById((prev) => ({ ...prev, [j.id]: { ok: true, text: "⏳ 正在后台启动全量补录..." } }));
    setJNotice({ kind: "info", text: `正在后台启动「${j.name}」近 3 年全量历史文献补录（每年上限 500 篇，0 Token）...` });
    try {
      const startRes = await fetch(`/api/site/evobio/journals/${encodeURIComponent(j.id)}/backfill`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ years: 3, perYear: 500, async: true }),
      });
      if (!startRes.ok) {
        const txt = `启动补录失败（HTTP ${startRes.status}）`;
        setBackfillResultById((prev) => ({ ...prev, [j.id]: { ok: false, text: `✕ ${txt}` } }));
        setJNotice({ kind: "error", text: `「${j.name}」${txt}` });
        return;
      }
      const started = (await startRes.json()) as {
        ok: boolean;
        error?: string;
        job?: {
          status: "running" | "done" | "error";
          phase: string;
          result?: {
            ok: boolean;
            fetched: number;
            created: number;
            reused: number;
            totalAvailable?: number;
            complete?: boolean;
            provider: string;
            trendsUpdated: boolean;
            error?: string;
          } | null;
          error?: string | null;
        };
      };
      if (!started.ok) {
        const txt = `补录未能启动：${started.error ?? "未知错误"}`;
        setBackfillResultById((prev) => ({ ...prev, [j.id]: { ok: false, text: `✕ ${txt}` } }));
        setJNotice({ kind: "error", text: `「${j.name}」${txt}` });
        return;
      }

      // Poll job status every 1.8s for up to 240s so Fastify 65s requestTimeout never breaks full-journal backfills.
      const deadline = Date.now() + 240_000;
      while (Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 1800));
        if (!mountedRef.current) return;
        const stRes = await fetch(`/api/site/evobio/journals/${encodeURIComponent(j.id)}/backfill-status`, {
          headers: { Accept: "application/json" },
        });
        if (!mountedRef.current) return;
        if (!stRes.ok) continue;
        const stJson = (await stRes.json()) as {
          ok: boolean;
          job: {
            status: "running" | "done" | "error";
            phase: string;
            result: {
              ok: boolean;
              fetched: number;
              created: number;
              reused: number;
              totalAvailable?: number;
              complete?: boolean;
              provider: string;
              trendsUpdated: boolean;
              error?: string;
            } | null;
            error: string | null;
          } | null;
        };
        const job = stJson.job;
        if (!job) continue;
        if (job.status === "running") {
          setBackfillResultById((prev) => ({ ...prev, [j.id]: { ok: true, text: `⏳ ${job.phase}` } }));
          setJNotice({ kind: "info", text: `「${j.name}」${job.phase}` });
          continue;
        }
        if (job.status === "done" && job.result?.ok) {
          const out = job.result;
          const totalPart = out.totalAvailable && out.totalAvailable > out.fetched ? `/${out.totalAvailable}` : "";
          const rowTxt = out.created === 0 && out.reused > 0
            ? (out.complete
                ? `✓ 近3年已全量收齐（共 ${out.fetched} 篇，均已在库 · ${out.provider}）`
                : `✓ 已同步 ${out.fetched}${totalPart} 篇（均已在库 · ${out.provider}）`)
            : `✓ ${out.complete ? "已全量补齐" : "补录完成"} · 新增 ${out.created} / 共 ${out.fetched}${totalPart} 篇（${out.provider}）`;
          const noticeTxt = out.created === 0 && out.reused > 0
            ? `「${j.name}」近 3 年文献已核对完成：拉取 ${out.fetched}${totalPart} 篇，全部 ${out.reused} 篇均已在本地库中（通道：${out.provider}）。`
            : `「${j.name}」近 3 年历史文献补录完成！拉取 ${out.fetched}${totalPart} 篇，新入库 ${out.created} 篇，复用已有 ${out.reused} 篇（通道：${out.provider}）${out.trendsUpdated ? "，趋势正在后台同步更新。" : "。"}`;
          setBackfillResultById((prev) => ({ ...prev, [j.id]: { ok: true, complete: out.complete, text: rowTxt } }));
          setJNotice({ kind: "ok", text: noticeTxt });
        } else {
          const errText = job.error ?? job.result?.error ?? "未知错误";
          setBackfillResultById((prev) => ({ ...prev, [j.id]: { ok: false, text: `✕ 补录失败：${errText}` } }));
          setJNotice({ kind: "error", text: `「${j.name}」补录未成功：${errText}` });
        }
        void loadCatalog();
        void loadJournals();
        return;
      }

      setBackfillResultById((prev) => ({ ...prev, [j.id]: { ok: true, text: "⏳ 后台仍在补录中，稍后刷新查看库内篇数" } }));
      setJNotice({ kind: "info", text: `「${j.name}」后台补录耗时较长但仍在运行中，请稍后刷新页面查看「库内 N 篇」。` });
      void loadJournals();
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err);
      setBackfillResultById((prev) => ({ ...prev, [j.id]: { ok: false, text: `✕ 请求异常：${detail}` } }));
      setJNotice({ kind: "error", text: `「${j.name}」请求异常：${detail}（请确认 Mac mini 服务正常运行）` });
    } finally {
      if (mountedRef.current) {
        setJBusy(false);
        setBackfillingId(null);
      }
    }
  };

  const updateJournalTier = async (j: CustomJournal, tier: "T1" | "T1_5" | "T2") => {
    setJBusy(true);
    try {
      const res = await fetch(`/api/site/evobio/journals/${encodeURIComponent(j.id)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ tier }),
      });
      if (res.ok) {
        const updated = (await res.json()) as CustomJournal;
        setJournals((prev) => prev.map((item) => (item.id === j.id ? updated : item)));
        setJNotice({ kind: "ok", text: `已更新「${j.name}」等级为 ${tier}。` });
      } else {
        setJNotice({ kind: "error", text: `更新失败（HTTP ${res.status}）` });
      }
    } finally {
      setJBusy(false);
    }
  };

  const removeJournal = async (id: string) => {
    setJBusy(true);
    try {
      const res = await fetch(`/api/site/evobio/journals/${encodeURIComponent(id)}`, { method: "DELETE" });
      if (res.ok) setJournals((prev) => prev.filter((j) => j.id !== id));
    } finally {
      setJBusy(false);
    }
  };
  // Searches are remembered in this browser for the phone search (listed in the privacy notice).
  useEffect(() => {
    if (f.q) addRecentSearch(f.q);
  }, [f.q]);
  // Older phone links (/all?search=1) opened the search field; they open the search now.
  useEffect(() => {
    if (params.get("search") === "1" && isPhone()) openSearch(f.q ?? "");
  }, []);

  return (
    <div className="pb-6">
      {/* Phones: the feed bar, or for a search the query (tap to change it) and back to 全部. */}
      {f.q ? (
        <PhoneBar
          back={{ to: feedListPath("/all", params, { q: null }), label: ALL_BACK }}
          center={
            <button type="button" onClick={(event) => openSearch(f.q ?? "", event.currentTarget)} className="flex h-11 min-w-0 max-w-full items-center gap-2 rounded-full bg-well px-3.5 text-ui-body text-ink ring-1 ring-inset ring-line-soft">
              <IconSearch size={16} className="shrink-0 text-ink-4" />
              <span className="truncate">{f.q}</span>
            </button>
          }
          actions={<FilterButton base="/all" category={f.category} channel={f.channel} />}
        />
      ) : (
        <FeedBar base="/all" category={f.category} channel={f.channel} />
      )}
      <ActiveFilters base="/all" category={f.category} channel={f.channel} tag={f.tag} />

      {/* Desktop, as on 精选: the title, then one filter row with the search field aligned on the right. */}
      <div className="lg:flex lg:items-center lg:gap-1.5">
        <h1 className="sr-only lg:not-sr-only lg:min-w-0 lg:wrap-anywhere lg:text-ui-heading-lg lg:font-semibold lg:leading-[1.3] lg:text-ink">{title ?? t(ALL_TITLE)}</h1>
        {f.tag && !f.q && <TagClear base="/all" tag={f.tag} />}
        <PoolFilterButton />
      </div>
      <div className="mb-5 mt-4 hidden items-center justify-between gap-4 lg:flex">
        <CategoryTabs base="/all" category={f.category} channel={f.channel} layoutId="all-cat-desk" className="min-w-0" />
        <SearchField defaultValue={f.q ?? ""} keep={keep} />
      </div>
      <PoolFilterSummary />

      {(archiveYears.length > 0 || f.year || journals.length > 0 || true) && (
        <div className="mb-4 space-y-2.5">
          <div className="flex flex-wrap items-center gap-2 text-ui-caption">
            <button
              type="button"
              onClick={() => setTimelineOpen((v) => !v)}
              className={`rounded-full border px-3 py-1 font-medium transition-colors ${timelineOpen || f.year ? "border-accent bg-accent/10 text-accent" : "border-line bg-surface text-ink-2 hover:text-ink"}`}
            >
              {f.year ? `时间定位：${f.year}年${f.month ? `${f.month}月` : ""}` : "年月时间线折叠导航"} {timelineOpen ? "▴" : "▾"}
            </button>
            {f.year && (
              <Link to={feedListPath("/all", params, { year: null, month: null })} className="rounded-full bg-bg-sunk px-2.5 py-1 text-ink-3 hover:text-ink">
                清除年月 ×
              </Link>
            )}
            <button
              type="button"
              onClick={() => setJournalPanelOpen((v) => !v)}
              className={`rounded-full border px-3 py-1 font-medium transition-colors ${journalPanelOpen ? "border-accent bg-accent/10 text-accent" : "border-line bg-surface text-ink-2 hover:text-ink"}`}
            >
              + 管理/添加额外期刊{journals.length > 0 ? ` (${journals.length})` : ""} {journalPanelOpen ? "▴" : "▾"}
            </button>
            <button
              type="button"
              onClick={() => setCatalogOpen((v) => !v)}
              className={`rounded-full border px-3 py-1 font-medium transition-colors ${catalogOpen ? "border-accent bg-accent/10 text-accent" : "border-line bg-surface text-ink-2 hover:text-ink"}`}
            >
              在检期刊目录{catalog ? ` (${catalog.total})` : ""} {catalogOpen ? "▴" : "▾"}
            </button>
            <Link
              to="/archive"
              className="rounded-full border border-line bg-surface px-3 py-1 font-medium text-ink-2 transition-colors hover:border-accent hover:text-accent"
            >
              归档箱（一般/噪声）
            </Link>
          </div>

          {catalogOpen && (
            <div className="space-y-3 rounded-xl border border-line bg-surface p-3.5 text-ui-caption-lg">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <div className="font-semibold text-ink">
                    当前正在检索的期刊与预印本通道
                    {catalog && (
                      <span className="num ml-2 text-ui-caption font-normal text-ink-3">
                        共 {catalog.total} 个（内置 {catalog.builtinCount} · 自定义 {catalog.customCount}）
                      </span>
                    )}
                  </div>
                  <p className="mt-0.5 text-ui-caption text-ink-4">
                    涵盖直连 RSS 核心期刊、Europe PMC 按 ISSN 追踪的领域期刊群、预印本通道以及你在本页添加的额外期刊。
                  </p>
                </div>
                <input
                  type="search"
                  value={catalogQ}
                  onChange={(e) => setCatalogQ(e.target.value)}
                  placeholder="过滤期刊名或 ISSN..."
                  className="min-w-[200px] rounded-full border border-line bg-bg px-3 py-1 text-ui-caption text-ink placeholder:text-ink-4 focus:border-accent focus:outline-none"
                />
              </div>

              {catalog && (
                <div className="flex flex-wrap gap-1.5 text-ui-caption">
                  <button
                    type="button"
                    onClick={() => setCatalogGroup("all")}
                    className={`rounded-full px-2.5 py-1 transition-colors ${catalogGroup === "all" ? "bg-ink font-medium text-bg" : "bg-bg-sunk text-ink-3 hover:text-ink"}`}
                  >
                    全部 ({catalog.total})
                  </button>
                  {catalog.groups.map((g) => (
                    <button
                      key={g.key}
                      type="button"
                      onClick={() => setCatalogGroup(g.key)}
                      className={`rounded-full px-2.5 py-1 transition-colors ${catalogGroup === g.key ? "bg-ink font-medium text-bg" : "bg-bg-sunk text-ink-3 hover:text-ink"}`}
                    >
                      {g.label} ({g.count})
                    </button>
                  ))}
                </div>
              )}

              {catalogLoading && !catalog ? (
                <p className="py-4 text-center text-ui-caption text-ink-4">正在加载在检期刊目录...</p>
              ) : catalogError && !catalog ? (
                <div className="flex flex-wrap items-center justify-center gap-2 py-4 text-ui-caption text-hot">
                  <span>{catalogError}</span>
                  <button
                    type="button"
                    onClick={() => void loadCatalog()}
                    className="rounded border border-line bg-bg px-2 py-0.5 text-ink-2 hover:border-accent hover:text-accent"
                  >
                    重试
                  </button>
                </div>
              ) : filteredCatalog.length === 0 ? (
                <p className="py-4 text-center text-ui-caption text-ink-4">没有匹配的期刊。</p>
              ) : (
                <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
                  {filteredCatalog.map((j) => {
                    const dotCls = !j.enabled
                      ? "bg-slate-400"
                      : j.health === "ok"
                        ? "bg-emerald-500"
                        : j.health === "failing"
                          ? "bg-rose-500"
                          : "bg-amber-400";
                    const channelText = j.channel === "preprint_rss"
                      ? "预印本 RSS"
                      : j.channel === "rss"
                        ? "直连 RSS"
                        : j.channel === "epmc_issn"
                          ? "Europe PMC 单刊"
                          : j.channel === "crossref_issn"
                            ? "Crossref 单刊"
                            : j.channel === "openalex_issn"
                              ? "OpenAlex 单刊"
                              : "Europe PMC 期刊群";
                    return (
                      <div key={j.id} className="flex flex-col gap-1 rounded-lg border border-line-soft bg-bg-sunk/35 p-2.5 text-ui-caption">
                        <div className="flex items-start justify-between gap-2">
                          <span className="font-medium leading-snug text-ink">{j.name}</span>
                          <span className={`mt-1 size-2 shrink-0 rounded-full ${dotCls}`} title={!j.enabled ? "已暂停" : j.health} />
                        </div>
                        <div className="flex flex-wrap items-center gap-1.5 text-ink-4">
                          {j.issn && <span className="mono">{j.issn}</span>}
                          <span>· {channelText}</span>
                          {j.tier && <span>· {j.tier}</span>}
                        </div>
                        <div className="mt-auto flex items-center justify-between pt-1">
                          <span className="num text-ink-3">
                            {j.count30d > 0 ? `近30天 ${j.count30d} 篇` : j.countTotal > 0 ? `累计 ${j.countTotal} 篇` : "待同步"}
                          </span>
                          <Link
                            to={`/all?q=${encodeURIComponent(j.name)}`}
                            className="font-medium text-accent hover:underline"
                          >
                            搜本刊 →
                          </Link>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {timelineOpen && (
            <div className="rounded-xl border border-line bg-surface p-3 text-ui-caption-lg">
              {archiveYears.length === 0 ? (
                <p className="text-ink-4">暂无可按年月定位的历史收录数据。</p>
              ) : (
                <div className="space-y-2">
                  {archiveYears.map((yg) => {
                    const yOpen = Boolean(openYears[yg.year]);
                    const isActiveYear = f.year === yg.year && !f.month;
                    return (
                      <div key={yg.year} className="rounded-lg border border-line-soft bg-bg-sunk/30 p-2">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex items-center gap-2">
                            <button
                              type="button"
                              onClick={() => setOpenYears((prev) => ({ ...prev, [yg.year]: !prev[yg.year] }))}
                              className="font-semibold text-ink hover:text-accent"
                            >
                              {yOpen ? "▾" : "▸"} {yg.year} 年
                            </button>
                            <span className="num text-ui-caption text-ink-4">{yg.total} 篇</span>
                          </div>
                          <Link
                            to={feedListPath("/all", params, { year: yg.year, month: null })}
                            className={`rounded px-2 py-0.5 text-ui-caption ${isActiveYear ? "bg-ink text-bg" : "bg-surface text-ink-2 hover:text-accent"}`}
                          >
                            看全年
                          </Link>
                        </div>
                        {yOpen && (
                          <div className="mt-2 flex flex-wrap gap-1.5">
                            {yg.months.map((m) => {
                              const activeM = f.year === yg.year && f.month === m.month;
                              return (
                                <Link
                                  key={m.month}
                                  to={feedListPath("/all", params, { year: yg.year, month: m.month })}
                                  className={`num rounded-md px-2.5 py-1 text-ui-caption transition-colors ${activeM ? "bg-accent text-white" : "border border-line bg-surface text-ink-2 hover:border-accent hover:text-accent"}`}
                                >
                                  {m.month}月 <span className="opacity-70">({m.count})</span>
                                </Link>
                              );
                            })}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {journalPanelOpen && (
            <div className="space-y-3 rounded-xl border border-line bg-surface p-3.5 text-ui-caption-lg">
              <div className="flex flex-wrap gap-2">
                <input
                  type="text"
                  value={jQuery}
                  onChange={(e) => setJQuery(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      void searchJournals();
                    }
                  }}
                  placeholder="搜索期刊名或 ISSN（OpenAlex + Crossref 自动匹配，如 Aquaculture 或 0044-8486）"
                  className="min-w-[220px] flex-1 rounded-lg border border-line bg-bg px-2.5 py-1.5 text-ui-caption-lg text-ink placeholder:text-ink-4 focus:border-accent focus:outline-none"
                />
                <button
                  type="button"
                  disabled={jBusy}
                  onClick={() => void searchJournals()}
                  className="rounded-lg border border-line bg-bg-sunk px-3 py-1.5 text-ui-caption font-medium text-ink hover:border-accent disabled:opacity-50"
                >
                  检索期刊
                </button>
              </div>
              {jHits.length > 0 && (
                <div className="flex flex-wrap gap-1.5">
                  {jHits.map((hit) => (
                    <button
                      key={`${hit.name}-${hit.issn ?? ""}`}
                      type="button"
                      onClick={() => {
                        setJName(hit.name);
                        setJIssn(hit.issn ?? "");
                      }}
                      className="chip hover:border-accent hover:text-accent"
                    >
                      {hit.name}{hit.issn ? ` (${hit.issn})` : ""}
                    </button>
                  ))}
                </div>
              )}
              <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
                <input
                  type="text"
                  value={jName}
                  onChange={(e) => setJName(e.target.value)}
                  placeholder="期刊名称*"
                  className="rounded-lg border border-line bg-bg px-2.5 py-1.5 text-ui-caption-lg text-ink placeholder:text-ink-4"
                />
                <input
                  type="text"
                  value={jIssn}
                  onChange={(e) => setJIssn(e.target.value)}
                  placeholder="ISSN（如 0962-1083）"
                  className="rounded-lg border border-line bg-bg px-2.5 py-1.5 text-ui-caption-lg text-ink placeholder:text-ink-4"
                />
                <input
                  type="url"
                  value={jFeedUrl}
                  onChange={(e) => setJFeedUrl(e.target.value)}
                  placeholder="或直连 RSS URL"
                  className="rounded-lg border border-line bg-bg px-2.5 py-1.5 text-ui-caption-lg text-ink placeholder:text-ink-4"
                />
                <div className="flex gap-2">
                  <select
                    value={jTier}
                    onChange={(e) => setJTier(e.target.value as "T1" | "T1_5" | "T2")}
                    className="rounded-lg border border-line bg-bg px-2 py-1.5 text-ui-caption text-ink"
                  >
                    <option value="T1">T1</option>
                    <option value="T1_5">T1.5</option>
                    <option value="T2">T2</option>
                  </select>
                  <button
                    type="button"
                    disabled={jBusy}
                    onClick={() => void submitJournal()}
                    className="flex-1 rounded-lg bg-accent px-3 py-1.5 text-ui-caption font-medium text-white hover:opacity-90 disabled:opacity-50"
                  >
                    添加期刊
                  </button>
                </div>
              </div>
              {jNotice && (
                <div
                  role="status"
                  className={`flex items-center justify-between gap-2 rounded-lg border px-3 py-2 text-ui-caption font-medium ${
                    jNotice.kind === "ok"
                      ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-800 dark:text-emerald-200"
                      : jNotice.kind === "error"
                        ? "border-rose-500/40 bg-rose-500/10 text-rose-800 dark:text-rose-200"
                        : "border-accent/35 bg-accent/10 text-ink"
                  }`}
                >
                  <span>{jNotice.text}</span>
                  <button type="button" onClick={() => setJNotice(null)} className="shrink-0 opacity-70 hover:opacity-100" aria-label="关闭">×</button>
                </div>
              )}
              {journals.length > 0 && (
                <div className="border-t border-line-soft pt-2">
                  <div className="mb-1.5 text-ui-caption font-semibold text-ink-3">已添加的额外期刊</div>
                  <ul className="space-y-1.5">
                    {journals.map((j) => {
                      const bfRes = backfillResultById[j.id];
                      const isBfRunning = backfillingId === j.id;
                      return (
                      <li key={j.id} className="flex flex-wrap items-center gap-2 rounded-lg border border-line bg-bg-sunk/50 px-2.5 py-1.5 text-ui-caption">
                        <span className="font-medium text-ink">{j.name}</span>
                        {j.issn && <span className="mono text-ink-4">{j.issn}</span>}
                        <span className="rounded bg-bg px-1.5 py-0.5 text-ink-3">
                          {JOURNAL_MODE_LABEL[j.mode] ?? j.mode}
                        </span>
                        <span className={`rounded-full px-1.5 py-0.5 ${j.health === "ok" ? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300" : j.health === "failing" ? "bg-hot-soft text-hot" : "bg-bg text-ink-4"}`}>
                          {j.health === "ok" ? "正常" : j.health === "failing" ? "失败" : "待抓"}
                        </span>
                        {typeof j.articleCount === "number" && (
                          <span className="num rounded-full bg-surface px-1.5 py-0.5 text-ink-3 border border-line-soft">
                            库内 {j.articleCount} 篇
                          </span>
                        )}
                        {bfRes && (
                          <span className={`rounded-full px-2 py-0.5 font-medium ${bfRes.ok ? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300" : "bg-rose-500/15 text-rose-700 dark:text-rose-300"}`}>
                            {bfRes.text}
                          </span>
                        )}
                        <select
                          value={j.tier}
                          disabled={jBusy}
                          onChange={(e) => void updateJournalTier(j, e.target.value as "T1" | "T1_5" | "T2")}
                          className="ml-auto rounded border border-line bg-bg px-1.5 py-0.5 text-ui-caption text-ink"
                        >
                          <option value="T1">T1</option>
                          <option value="T1_5">T1.5</option>
                          <option value="T2">T2</option>
                        </select>
                        <button
                          type="button"
                          disabled={jBusy}
                          onClick={() => void fetchJournalNow(j)}
                          className="rounded border border-line bg-surface px-2 py-0.5 text-ink-2 hover:border-accent hover:text-accent disabled:opacity-50"
                        >
                          立即抓取
                        </button>
                        {j.issn && (
                          <button
                            type="button"
                            disabled={jBusy}
                            onClick={() => void backfillJournalNow(j)}
                            className={`rounded border px-2 py-0.5 font-medium disabled:opacity-50 ${
                              bfRes?.ok
                                ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-700 hover:bg-emerald-500/20 dark:text-emerald-300"
                                : "border-accent/35 bg-accent/10 text-accent hover:bg-accent/15"
                            }`}
                            title="按年分页全量回填该期刊近 3 年历史文献（每年上限 500 篇，0 Token），并纳入 /all 与 /trends"
                          >
                            {isBfRunning ? "补录中..." : bfRes?.ok ? (bfRes.complete ? "✓ 已全量补齐" : "✓ 已补录（重扫）") : "全量补录近3年"}
                          </button>
                        )}
                        <button
                          type="button"
                          disabled={jBusy}
                          onClick={() => void removeJournal(j.id)}
                          className="text-ink-4 hover:text-hot"
                          title="移除"
                        >
                          移除
                        </button>
                      </li>
                      );
                    })}
                  </ul>
                </div>
              )}

              <div className="border-t border-line-soft pt-3">
                <button
                  type="button"
                  onClick={() => {
                    const next = !showDomainBf;
                    setShowDomainBf(next);
                    if (next) void loadDomainBackfillDefaults();
                  }}
                  className="flex w-full items-center justify-between rounded-lg border border-accent/30 bg-accent/5 px-3 py-2 text-left text-ui-caption font-medium text-accent hover:bg-accent/10"
                >
                  <span>按领域关键词回填早期历史文献（0 Token · 覆盖全部 {domainGroupCounts?.all ?? "在库"} 本期刊）</span>
                  <span>{showDomainBf ? "▴" : "▾"}</span>
                </button>
                {showDomainBf && (
                  <div className="mt-2.5 space-y-2.5 rounded-lg border border-line-soft bg-bg-sunk/40 p-3 text-ui-caption">
                    <p className="text-ink-3">
                      针对全部内置期刊（38 本 Europe PMC + 10 本 RSS 顶刊）及你添加的自定义期刊，按你的领域关键词与年份区间回填早期高被引论文到 <code className="mono">/all</code> 检索、时间线与「我的研究」（不占 LLM 额度，不刷爆今日精选）。
                    </p>
                    <div className="flex flex-wrap items-center gap-2">
                      <label className="flex items-center gap-1 text-ink-2">
                        年份
                        <input
                          type="number"
                          min={2000}
                          max={new Date().getFullYear()}
                          value={domainStartYear}
                          onChange={(e) => setDomainStartYear(Number(e.target.value) || 2018)}
                          className="num w-20 rounded border border-line bg-surface px-1.5 py-1 text-ink"
                        />
                        <span>—</span>
                        <input
                          type="number"
                          min={domainStartYear}
                          max={new Date().getFullYear()}
                          value={domainEndYear}
                          onChange={(e) => setDomainEndYear(Number(e.target.value) || new Date().getFullYear() - 1)}
                          className="num w-20 rounded border border-line bg-surface px-1.5 py-1 text-ink"
                        />
                      </label>
                      {([
                        [2020, new Date().getFullYear() - 1, "近6年"],
                        [2018, new Date().getFullYear() - 1, "2018至今"],
                        [2015, new Date().getFullYear() - 1, "2015至今"],
                      ] as const).map(([sy, ey, lbl]) => (
                        <button
                          key={lbl}
                          type="button"
                          onClick={() => {
                            setDomainStartYear(sy);
                            setDomainEndYear(ey);
                          }}
                          className="rounded-full border border-line bg-surface px-2 py-0.5 text-[11px] text-ink-2 hover:border-accent hover:text-accent"
                        >
                          {lbl}
                        </button>
                      ))}
                      <select
                        value={domainGroup}
                        onChange={(e) => setDomainGroup(e.target.value)}
                        className="rounded border border-line bg-surface px-2 py-1 text-ink"
                      >
                        <option value="all">全部在库期刊 ({domainGroupCounts?.all ?? 48}+)</option>
                        <option value="evolution">进化生物学 ({domainGroupCounts?.evolution ?? 11})</option>
                        <option value="genomics_bioinfo">基因组与生信方法 ({domainGroupCounts?.genomics_bioinfo ?? 11})</option>
                        <option value="fish_aquaculture">鱼类与水产遗传 ({domainGroupCounts?.fish_aquaculture ?? 8})</option>
                        <option value="genetics_evodevo">遗传学、TE 与演化发育 ({domainGroupCounts?.genetics_evodevo ?? 9})</option>
                        <option value="general_flagship">综合顶刊与交叉 ({domainGroupCounts?.general_flagship ?? 9})</option>
                        <option value="custom">仅自定义期刊 ({domainGroupCounts?.custom ?? 0})</option>
                      </select>
                      <select
                        value={domainPerYear}
                        onChange={(e) => setDomainPerYear(Number(e.target.value))}
                        className="rounded border border-line bg-surface px-2 py-1 text-ink"
                      >
                        <option value={80}>每年上限 80 篇</option>
                        <option value={150}>每年上限 150 篇</option>
                        <option value={250}>每年上限 250 篇</option>
                      </select>
                      <select
                        value={domainSort}
                        onChange={(e) => setDomainSort(e.target.value as "cited" | "date")}
                        className="rounded border border-line bg-surface px-2 py-1 text-ink"
                      >
                        <option value="cited">高被引优先</option>
                        <option value="date">最新发表优先</option>
                      </select>
                    </div>
                    <textarea
                      rows={4}
                      value={domainKeywordsText}
                      onChange={(e) => setDomainKeywordsText(e.target.value)}
                      placeholder="每行或逗号分隔一个英文关键词（自动预填你的个人画像词表）"
                      className="mono w-full rounded-lg border border-line bg-surface px-2.5 py-2 text-[12px] text-ink placeholder:text-ink-4"
                    />
                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        disabled={domainBfRunning}
                        onClick={() => void startDomainBackfill()}
                        className="rounded-lg bg-accent px-3 py-1.5 font-medium text-white hover:opacity-90 disabled:opacity-50"
                      >
                        {domainBfRunning ? "后台回填中..." : "开始按关键词回填早期文献 (0 Token)"}
                      </button>
                      <button
                        type="button"
                        disabled={domainBfRunning}
                        onClick={() => void loadDomainBackfillDefaults(true)}
                        className="rounded-lg border border-line bg-surface px-2.5 py-1.5 text-ink-2 hover:border-accent hover:text-accent disabled:opacity-50"
                      >
                        加载个人画像默认词
                      </button>
                      {domainBfMsg && (
                        <span className={`rounded-full px-2.5 py-1 text-[11px] font-medium ${
                          domainBfMsg.kind === "ok"
                            ? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300"
                            : domainBfMsg.kind === "error"
                              ? "bg-rose-500/15 text-rose-700 dark:text-rose-300"
                              : "bg-sky-500/15 text-sky-700 dark:text-sky-300"
                        }`}>
                          {domainBfMsg.text}
                        </span>
                      )}
                    </div>
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
      )}

      {f.q && (
        <div className="mb-3 mt-1 flex flex-wrap items-center justify-between gap-2 lg:mt-0">
          <PillTabs
            size="xs"
            layoutId="all-search-sort"
            label={t("搜索排序", "Sort results")}
            active={f.tab}
            items={(["time", "relevance"] as const).map((tab) => ({
              key: tab,
              label: tab === "time" ? t("按时间（搜标题和摘要）", "Newest (titles and summaries)") : t("按相关度（含正文）", "Most relevant (with full text)"),
              to: searchTabHref(tab),
            }))}
          />
          <span className="text-ui-caption text-ink-4">
            {t(
              <>找到 <span className="num">{found}</span> 条 · 更新于 <span className="num">{updated}</span></>,
              <><span className="num">{found}</span> {data.total === 1 ? "result" : "results"} · updated <span className="num">{updated}</span> GMT+8</>,
            )}
          </span>
        </div>
      )}

      <div className={`transition-opacity ${busy ? "opacity-55 delay-150" : ""}`}>
        {data.items.length === 0 ? (
          <div className="mt-2 lg:card">
            <EmptyState
              title={t("没有找到相关内容", "Nothing found")}
              action={
                (f.q && f.tab === "time") || filtered ? (
                  <span className="flex flex-wrap justify-center gap-x-5 gap-y-1">
                    {f.q && f.tab === "time" && (
                      <Link to={searchTabHref("relevance")} className="inline-flex min-h-11 items-center text-ui-label font-medium text-accent hover:underline lg:min-h-0 touch:min-h-11">
                        {t("试试“按相关度”，连正文一起搜", "Try “Most relevant” to search the full text too")}
                      </Link>
                    )}
                    {/* The way out the text suggests, one press away. */}
                    {filtered && (
                      <Link to={clearFilters} rel={clearFilters.includes("?") ? "nofollow" : undefined} className="inline-flex min-h-11 items-center text-ui-label font-medium text-accent hover:underline lg:min-h-0 touch:min-h-11">
                        {t("去掉筛选", "Clear filters")}
                      </Link>
                    )}
                  </span>
                ) : undefined
              }
            >
              {f.q ? t("换个说法，或者去掉筛选再试。", "Try different keywords, or clear the filters.") : t("这个筛选下暂时没有内容。", "Nothing here with these filters yet.")}
            </EmptyState>
          </div>
        ) : (
          <DayList items={data.items} todayCount={f.q ? null : data.todayCount} tagTopics={data.tagTopics} fields={f.fields} collapsible />
        )}
      </div>
      <Pagination page={data.page} pageCount={data.pageCount} href={(p) => pageHref(params, p)} />
      {data.page >= 50 && <p className="mt-4 text-center text-ui-caption text-ink-4">{t("最多提供 50 页，更早的内容请使用搜索或主题页。", "Only the first 50 pages are shown. For older news, use Search or Topics.")}</p>}
    </div>
  );
}
