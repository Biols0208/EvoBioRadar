import { useEffect, useState } from "react";
import { useLoaderData, useRevalidator } from "react-router";
import { apiGet, clientReusePage } from "@aihot/web/lib/api.server";
import { invalidatePageReuse, pageReuse } from "@aihot/web/lib/page-reuse";
import { Link, useNavigate } from "@aihot/web/lib/link";
import { L } from "@aihot/web/lib/i18n";
import { PhoneBar } from "@aihot/web/components/shell/PhoneBar";
import { ArchiveActionButton } from "@aihot/web/components/ui/ArchiveActionButton";
import { ProjectAttachButton } from "@aihot/web/components/ui/ProjectAttachButton";
import type { Screen } from "@aihot/web/components/shell/screens";
import type {
  GithubStarAccountItem,
  SoftwareListMode,
  SoftwareListResponse,
  TopicsEnrichmentResponse,
} from "../shared/types";
import { UrlPaginationBar } from "./PaginationBar";

export const handle: Screen = { tab: "me", name: L("软件追踪", "Software") };
export { pageHeaders as headers } from "@aihot/web/lib/api.server";

const PAGE_SIZE = 36;

export const { clientLoader, shouldRevalidate } = pageReuse<typeof loader>();

function formatStars(n: number | null | undefined): string | null {
  if (typeof n !== "number" || !Number.isFinite(n) || n <= 0) return null;
  if (n >= 1000) return `${(n / 1000).toFixed(n >= 10000 ? 0 : 1)}k`;
  return String(n);
}

export async function loader({ request }: { request: Request }) {
  const url = new URL(request.url);
  const mode = url.searchParams.get("mode") || "watched";
  const category = url.searchParams.get("category") || "all";
  const q = url.searchParams.get("q") || "";
  const sort = url.searchParams.get("sort") || (mode === "github_top" ? "stars" : "release");
  const coreOnly = url.searchParams.get("coreOnly") === "1";
  const page = Math.max(1, Number(url.searchParams.get("page") || "1") || 1);
  const offset = (page - 1) * PAGE_SIZE;
  const qs = new URLSearchParams({
    mode,
    category,
    sort,
    limit: String(PAGE_SIZE),
    offset: String(offset),
  });
  if (q.trim()) qs.set("q", q.trim());
  if (coreOnly) qs.set("coreOnly", "1");
  const [data, enrichment] = await Promise.all([
    apiGet<SoftwareListResponse>(`/api/site/evobio/software?${qs.toString()}`, { signal: request.signal }),
    apiGet<TopicsEnrichmentResponse>("/api/site/evobio/topics/enrichment", { signal: request.signal }).catch(() => null),
  ]);
  return clientReusePage(60, { ...data, page, q, sort, coreOnly, softwareToTopic: enrichment?.softwareToTopic ?? {} });
}

export function meta() {
  return [{ title: "生信软件追踪 · EvoBioRadar" }];
}

function buildHref(
  mode: string,
  category: string,
  opts?: { page?: number; q?: string; sort?: string; coreOnly?: boolean },
) {
  const params = new URLSearchParams();
  if (mode !== "watched") params.set("mode", mode);
  if (category !== "all") params.set("category", category);
  if (opts?.q?.trim()) params.set("q", opts.q.trim());
  if (opts?.sort && opts.sort !== "release") params.set("sort", opts.sort);
  if (opts?.coreOnly) params.set("coreOnly", "1");
  if ((opts?.page ?? 1) > 1) params.set("page", String(opts!.page));
  const qs = params.toString();
  return qs ? `/software?${qs}` : "/software";
}

const MODE_TABS: Array<{ key: SoftwareListMode; label: string }> = [
  { key: "watched", label: "关注清单" },
  { key: "recent_releases", label: "近30天发版" },
  { key: "github_top", label: "GitHub 高星精选" },
  { key: "github_stars", label: "我的 Star" },
  { key: "discovered", label: "论文新发现" },
  { key: "all", label: "全部工具" },
];

export default function SoftwarePage() {
  const data = useLoaderData<typeof loader>();
  const navigate = useNavigate();
  const revalidator = useRevalidator();
  const categoryLabels = Object.fromEntries(data.categories.map((c) => [c.key, c.label]));
  const [items, setItems] = useState(data.items);
  const [ghAccounts, setGhAccounts] = useState<GithubStarAccountItem[]>(data.githubAccounts ?? []);
  const [searchDraft, setSearchDraft] = useState(data.q ?? "");
  useEffect(() => {
    setItems(data.items);
    setGhAccounts(data.githubAccounts ?? []);
    setSearchDraft(data.q ?? "");
  }, [data.items, data.githubAccounts, data.q]);
  const [showAdd, setShowAdd] = useState(false);
  const [showGhPanel, setShowGhPanel] = useState(false);
  const [ghUsername, setGhUsername] = useState("");
  const [ghLabel, setGhLabel] = useState("");
  const [ghBioOnly, setGhBioOnly] = useState(true);
  const [ghBusy, setGhBusy] = useState(false);
  const [curatedBusy, setCuratedBusy] = useState(false);
  const [trBusy, setTrBusy] = useState(false);
  const [expandedRel, setExpandedRel] = useState<Record<string, boolean>>({});
  const [rawRel, setRawRel] = useState<Record<string, boolean>>({});
  const [name, setName] = useState("");
  const [repo, setRepo] = useState("");
  const [category, setCategory] = useState(data.categories[0]?.key ?? "assembly_structure");
  const [description, setDescription] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);

  const handleAdd = async () => {
    if (!name.trim()) {
      setMsg("请输入软件名称。");
      return;
    }
    setBusy(true);
    setMsg(null);
    try {
      const res = await fetch("/api/site/evobio/software", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: name.trim(),
          repo: repo.trim() || null,
          category,
          description: description.trim() || null,
        }),
      });
      if (!res.ok) {
        setMsg(`添加失败（HTTP ${res.status}）`);
        return;
      }
      const created = (await res.json()) as { slug: string; sourceId: string | null; repo: string | null };
      setItems((prev) => [
        {
          slug: created.slug,
          name: name.trim(),
          category,
          repo: created.repo,
          homepage: created.repo ? `https://github.com/${created.repo}` : null,
          ecosystem: created.repo ? "github" : "other",
          description: description.trim() || null,
          watched: true,
          sourceId: created.sourceId,
          latestVersion: null,
          latestReleaseAt: null,
          latestReleaseUrl: null,
          latestReleaseSummary: null,
          latestArticleId: null,
          discoveredFromArticleId: null,
          mentionCount: 0,
        },
        ...prev.filter((i) => i.slug !== created.slug),
      ]);
      setName("");
      setRepo("");
      setDescription("");
      setMsg(created.sourceId ? "已添加并自动注册 GitHub Releases 采集源，worker 将定期抓取更新。" : "已加入追踪清单。");
      invalidatePageReuse("/software");
    } catch {
      setMsg("网络异常，请稍后重试。");
    } finally {
      setBusy(false);
    }
  };

  const toggleWatch = async (slug: string, watched: boolean) => {
    setBusy(true);
    try {
      const res = await fetch(`/api/site/evobio/software/${encodeURIComponent(slug)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ watched }),
      });
      if (res.ok) {
        setItems((prev) => prev.map((it) => (it.slug === slug ? { ...it, watched } : it)));
        invalidatePageReuse("/software");
        setMsg(watched ? "已加入重点关注并启用更新追踪。" : "已移出重点关注。");
      }
    } finally {
      setBusy(false);
    }
  };

  const updateCategory = async (slug: string, nextCategory: string) => {
    setBusy(true);
    try {
      const res = await fetch(`/api/site/evobio/software/${encodeURIComponent(slug)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ category: nextCategory }),
      });
      if (res.ok) {
        setItems((prev) => prev.map((it) => (it.slug === slug ? { ...it, category: nextCategory } : it)));
        invalidatePageReuse("/software");
        setMsg(`已更新分类为「${categoryLabels[nextCategory] ?? nextCategory}」。`);
      } else {
        setMsg(`分类更新失败（HTTP ${res.status}）`);
      }
    } catch {
      setMsg("网络异常，分类暂未保存。");
    } finally {
      setBusy(false);
    }
  };

  const handleAddGithubAccount = async () => {
    if (!ghUsername.trim()) {
      setMsg("请输入 GitHub 用户名或主页链接。");
      return;
    }
    setGhBusy(true);
    setMsg(null);
    try {
      const res = await fetch("/api/site/evobio/software/github-accounts", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          username: ghUsername.trim(),
          label: ghLabel.trim() || null,
          bioOnly: ghBioOnly,
          syncNow: true,
        }),
      });
      const json = (await res.json()) as {
        ok?: boolean;
        error?: string;
        accounts?: GithubStarAccountItem[];
        sync?: {
          totalStarsFetched: number;
          deduplicatedAcrossAccounts: number;
          bioMatched: number;
          skippedNonBio: number;
          inserted: number;
          updated: number;
          releasesChecked: number;
          errors?: Array<{ username: string; error: string }>;
        } | null;
      };
      if (!res.ok || !json.ok) {
        setMsg(json.error ?? `添加 GitHub 账号失败（HTTP ${res.status}）`);
        return;
      }
      if (json.accounts) setGhAccounts(json.accounts);
      setGhUsername("");
      setGhLabel("");
      const sy = json.sync;
      setMsg(
        sy
          ? `已绑定并同步完成：拉取 ${sy.totalStarsFetched} 个 Star，生信命中 ${sy.bioMatched}，过滤非生信 ${sy.skippedNonBio}，跨账号去重 ${sy.deduplicatedAcrossAccounts}，新增 ${sy.inserted}，合并更新 ${sy.updated}，检查版本 ${sy.releasesChecked} 个`
            + (sy.errors?.length ? `（部分提示：${sy.errors.map((e) => `${e.username}: ${e.error}`).join("；")}）` : "")
            + "。"
          : "已绑定 GitHub 账号。",
      );
      invalidatePageReuse("/software");
      revalidator.revalidate();
    } catch {
      setMsg("网络异常，绑定或同步 GitHub 账号失败。");
    } finally {
      setGhBusy(false);
    }
  };

  const handleSyncGithub = async (username?: string) => {
    setGhBusy(true);
    setMsg(null);
    try {
      const res = await fetch("/api/site/evobio/software/github-accounts/sync", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(username ? { username } : {}),
      });
      const json = (await res.json()) as {
        ok?: boolean;
        error?: string;
        accounts?: GithubStarAccountItem[];
        accountsSynced?: number;
        totalStarsFetched?: number;
        deduplicatedAcrossAccounts?: number;
        bioMatched?: number;
        skippedNonBio?: number;
        inserted?: number;
        updated?: number;
        releasesChecked?: number;
        errors?: Array<{ username: string; error: string }>;
      };
      if (!res.ok || !json.ok) {
        setMsg(json.error ?? `同步失败（HTTP ${res.status}）`);
        return;
      }
      if (json.accounts) setGhAccounts(json.accounts);
      setMsg(
        `GitHub Star 同步完成（${json.accountsSynced ?? 0} 个账号）：共拉取 ${json.totalStarsFetched ?? 0} 个 Star，`
        + `跨账号去重 ${json.deduplicatedAcrossAccounts ?? 0} 个，生信相关 ${json.bioMatched ?? 0} 个（过滤 ${json.skippedNonBio ?? 0}），`
        + `新增 ${json.inserted ?? 0}，合并更新 ${json.updated ?? 0}，检查版本 ${json.releasesChecked ?? 0} 个`
        + (json.errors?.length ? `（异常：${json.errors.map((e) => `${e.username}: ${e.error}`).join("；")}）` : "")
        + "。",
      );
      invalidatePageReuse("/software");
      revalidator.revalidate();
    } catch {
      setMsg("网络异常，GitHub Star 同步失败。");
    } finally {
      setGhBusy(false);
    }
  };

  const handleRemoveGithubAccount = async (username: string) => {
    setGhBusy(true);
    try {
      const res = await fetch(`/api/site/evobio/software/github-accounts/${encodeURIComponent(username)}`, {
        method: "DELETE",
      });
      const json = (await res.json()) as { ok?: boolean; accounts?: GithubStarAccountItem[] };
      if (res.ok && json.accounts) {
        setGhAccounts(json.accounts);
        invalidatePageReuse("/software");
        setMsg(`已移除 GitHub 账号 @${username}（已导入的软件记录保留在库中）。`);
      }
    } finally {
      setGhBusy(false);
    }
  };

  const handleDiscoverCurated = async () => {
    setCuratedBusy(true);
    setMsg(null);
    try {
      const res = await fetch("/api/site/evobio/software/discover-github", { method: "POST" });
      const json = (await res.json()) as {
        ok?: boolean;
        fetched?: number;
        inserted?: number;
        updated?: number;
        errors?: Array<{ label: string; error: string }>;
      };
      if (!res.ok) {
        setMsg(`拉取 GitHub 精选失败（HTTP ${res.status}）`);
        return;
      }
      setMsg(
        `GitHub 领域高星精选拉取完成（0 Token）：检索 ${json.fetched ?? 0} 个仓库，新增 ${json.inserted ?? 0} 个，更新 Star/语言 ${json.updated ?? 0} 个`
        + (json.errors?.length ? `（部分提示：${json.errors.map((e) => `${e.label}: ${e.error}`).join("；")}）` : "")
        + "。",
      );
      invalidatePageReuse("/software");
      revalidator.revalidate();
    } catch {
      setMsg("网络异常，拉取 GitHub 精选失败。");
    } finally {
      setCuratedBusy(false);
    }
  };

  const handleTranslateSoftware = async () => {
    setTrBusy(true);
    setMsg(null);
    try {
      const res = await fetch("/api/site/evobio/software/translate", { method: "POST" });
      const json = (await res.json()) as { translated?: number; skipped?: string };
      if (!res.ok) {
        setMsg(`翻译失败（HTTP ${res.status}）`);
        return;
      }
      if (json.skipped === "model_calls_disabled") {
        setMsg("当前未开启 MODEL_CALLS_ENABLED=true，无法调用模型翻译。");
        return;
      }
      setMsg(
        (json.translated ?? 0) > 0
          ? `已完成 ${json.translated} 个软件的简介与版本更新亮点中文翻译。`
          : "当前没有待翻译的英文软件简介或更新内容。",
      );
      invalidatePageReuse("/software");
      revalidator.revalidate();
    } catch {
      setMsg("网络异常，翻译请求失败。");
    } finally {
      setTrBusy(false);
    }
  };

  return (
    <div className="pb-10">
      <PhoneBar back={{ to: "/more", label: L("我的", "Me") }} title="软件追踪" />
      <header className="mb-5 pt-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h1 data-page-title="" className="text-ui-heading-lg font-semibold text-ink">
            生信软件与工具追踪
          </h1>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={curatedBusy}
              onClick={() => void handleDiscoverCurated()}
              className="rounded-lg border border-amber-400/45 bg-amber-500/10 px-3 py-1.5 text-ui-caption font-medium text-amber-800 hover:bg-amber-500/20 disabled:opacity-50 dark:text-amber-300"
            >
              {curatedBusy ? "拉取高星中..." : "★ 拉取 GitHub 领域高星精选"}
            </button>
            <button
              type="button"
              disabled={trBusy}
              onClick={() => void handleTranslateSoftware()}
              className="rounded-lg border border-line bg-surface px-3 py-1.5 text-ui-caption font-medium text-ink-2 hover:border-accent hover:text-accent disabled:opacity-50"
            >
              {trBusy ? "翻译中..." : "翻译简介与更新"}
            </button>
            <button
              type="button"
              onClick={() => setShowGhPanel((v) => !v)}
              className="rounded-lg border border-line bg-surface px-3 py-1.5 text-ui-caption font-medium text-ink-2 hover:border-accent hover:text-accent"
            >
              GitHub Star 同步 ({ghAccounts.length}) {showGhPanel ? "▴" : "▾"}
            </button>
            <button
              type="button"
              onClick={() => setShowAdd((v) => !v)}
              className="rounded-lg bg-accent px-3 py-1.5 text-ui-caption font-medium text-white hover:opacity-90"
            >
              {showAdd ? "收起面板" : "+ 添加追踪软件"}
            </button>
          </div>
        </div>
        <p className="mt-1.5 text-ui-label text-ink-3">
          持续追踪关注清单的 GitHub Releases 版本变化，一键拉取生信/进化/组装/单细胞高星精选仓库（0 Token），支持多 GitHub 账号 Star 去重同步。
        </p>
      </header>

      {data.recentReleases && data.recentReleases.length > 0 && (
        <section className="mb-4 rounded-xl border border-emerald-500/25 bg-emerald-500/[0.04] p-3.5">
          <div className="mb-2 flex flex-wrap items-center justify-between gap-2 text-ui-caption">
            <h2 className="font-semibold text-emerald-800 dark:text-emerald-200">
              近 30 天重点发版速报（{data.counts?.recent_releases ?? data.recentReleases.length} 个工具更新）
            </h2>
            <Link to={buildHref("recent_releases", "all")} className="text-emerald-700 hover:underline dark:text-emerald-300">
              查看全部近期发版 →
            </Link>
          </div>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
            {data.recentReleases.map((rel) => (
              <a
                key={rel.slug}
                href={rel.latestReleaseUrl || rel.homepage || "#"}
                target="_blank"
                rel="noopener noreferrer"
                className="flex items-center justify-between gap-2 rounded-lg border border-emerald-500/20 bg-surface px-2.5 py-1.5 text-ui-caption transition-colors hover:border-accent"
              >
                <span className="min-w-0 truncate font-semibold text-ink">{rel.name}</span>
                <span className="flex shrink-0 items-center gap-1.5">
                  {rel.latestVersion && (
                    <span className="mono rounded bg-emerald-500/15 px-1.5 py-0 text-[11px] font-medium text-emerald-700 dark:text-emerald-300">
                      {rel.latestVersion}
                    </span>
                  )}
                  <span className="num text-[11px] text-ink-4">{rel.latestReleaseAt?.slice(5, 10) ?? ""}</span>
                </span>
              </a>
            ))}
          </div>
        </section>
      )}

      {showGhPanel && (
        <section className="card mb-5 space-y-3 border-accent/35 p-4 text-ui-caption">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-ui-body-sm font-semibold text-ink">多 GitHub 账号 Starred 项目自动同步（跨账号 + 跨库去重）</h2>
              <p className="mt-0.5 text-ink-4">
                输入你的两个或多个 GitHub 用户名/主页链接；同一仓库被多个账号标星或已存在于追踪清单时自动合并为一条记录（保留 <code className="mono">★ @账号</code> 标记）。后台每月 1 日 04:20 自动增量同步（也可随时手动一键同步），如需更高 API 额度可在 <code className="mono">.env</code> 配置可选 <code className="mono">GITHUB_TOKEN</code>。
              </p>
            </div>
            {ghAccounts.length > 0 && (
              <button
                type="button"
                disabled={ghBusy}
                onClick={() => void handleSyncGithub()}
                className="shrink-0 rounded-lg bg-accent px-3 py-1.5 font-medium text-white hover:opacity-90 disabled:opacity-50"
              >
                {ghBusy ? "同步中..." : "一键同步全部账号（自动去重）"}
              </button>
            )}
          </div>
          <div className="grid gap-2 sm:grid-cols-[1.4fr_1fr_auto_auto]">
            <input
              type="text"
              value={ghUsername}
              onChange={(e) => setGhUsername(e.target.value)}
              placeholder="GitHub 用户名或链接（如 lh3 或 https://github.com/lh3）"
              className="rounded-lg border border-line bg-bg px-2.5 py-1.5 text-ink placeholder:text-ink-4"
            />
            <input
              type="text"
              value={ghLabel}
              onChange={(e) => setGhLabel(e.target.value)}
              placeholder="备注标签（如：个人号 / 工作号）"
              className="rounded-lg border border-line bg-bg px-2.5 py-1.5 text-ink placeholder:text-ink-4"
            />
            <label className="flex items-center gap-1.5 whitespace-nowrap rounded-lg border border-line bg-bg px-2.5 py-1.5 text-ink-2">
              <input
                type="checkbox"
                checked={ghBioOnly}
                onChange={(e) => setGhBioOnly(e.target.checked)}
                className="accent-accent"
              />
              仅导生信相关
            </label>
            <button
              type="button"
              disabled={ghBusy}
              onClick={() => void handleAddGithubAccount()}
              className="rounded-lg bg-ink px-3 py-1.5 font-medium text-bg hover:opacity-90 disabled:opacity-50"
            >
              {ghBusy ? "同步中..." : "添加并同步"}
            </button>
          </div>
          {ghAccounts.length > 0 && (
            <div className="grid gap-2 pt-1 md:grid-cols-2">
              {ghAccounts.map((acct) => (
                <div key={acct.username} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-line-soft bg-bg-sunk/40 px-3 py-2">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <a
                        href={`https://github.com/${acct.username}?tab=stars`}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="font-semibold text-ink hover:text-accent"
                      >
                        @{acct.username}
                      </a>
                      {acct.label && <span className="rounded bg-bg-sunk px-1.5 py-0 text-[11px] text-ink-3">{acct.label}</span>}
                      <span className="rounded-full border border-line px-1.5 py-0 text-[11px] text-ink-4">
                        {acct.bioOnly ? "仅生信过滤" : "全部标星"}
                      </span>
                    </div>
                    <div className="mt-0.5 text-[11px] text-ink-4">
                      {acct.lastSyncedAt
                        ? `上次同步 ${acct.lastSyncedAt.slice(0, 16).replace("T", " ")} · 标星 ${acct.lastTotalStars} · 命中 ${acct.lastImportedCount}`
                        : "尚未同步"}
                    </div>
                    {acct.lastError && <div className="mt-0.5 text-[11px] text-hot">{acct.lastError}</div>}
                  </div>
                  <div className="flex shrink-0 items-center gap-1.5">
                    <button
                      type="button"
                      disabled={ghBusy}
                      onClick={() => void handleSyncGithub(acct.username)}
                      className="rounded border border-line bg-surface px-2 py-0.5 text-ink-2 hover:border-accent hover:text-accent disabled:opacity-50"
                    >
                      同步
                    </button>
                    <button
                      type="button"
                      disabled={ghBusy}
                      onClick={() => void handleRemoveGithubAccount(acct.username)}
                      className="rounded border border-line bg-surface px-2 py-0.5 text-ink-4 hover:text-hot disabled:opacity-50"
                    >
                      移除
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>
      )}

      {showAdd && (
        <section className="card mb-5 space-y-2.5 p-4 text-ui-caption-lg">
          <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
            <input
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="软件名称*（如 Singer）"
              className="rounded-lg border border-line bg-bg px-2.5 py-1.5 text-ink placeholder:text-ink-4"
            />
            <input
              type="text"
              value={repo}
              onChange={(e) => setRepo(e.target.value)}
              placeholder="GitHub 仓库（owner/repo 或链接）"
              className="rounded-lg border border-line bg-bg px-2.5 py-1.5 text-ink placeholder:text-ink-4"
            />
            <select
              value={category}
              onChange={(e) => setCategory(e.target.value)}
              className="rounded-lg border border-line bg-bg px-2.5 py-1.5 text-ink"
            >
              {data.categories.map((c) => (
                <option key={c.key} value={c.key}>{c.label}</option>
              ))}
            </select>
            <button
              type="button"
              disabled={busy}
              onClick={() => void handleAdd()}
              className="rounded-lg bg-ink px-3 py-1.5 font-medium text-bg hover:opacity-90 disabled:opacity-50"
            >
              确认添加并追踪
            </button>
          </div>
          <input
            type="text"
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            placeholder="可选用途说明"
            className="w-full rounded-lg border border-line bg-bg px-2.5 py-1.5 text-ink placeholder:text-ink-4"
          />
        </section>
      )}
      {msg && <p className="mb-4 rounded-lg bg-bg-sunk px-3 py-2 text-ui-caption-lg text-ink-2">{msg}</p>}

      <div className="mb-3 flex gap-2 overflow-x-auto pb-0.5 sm:flex-wrap sm:pb-0">
        {MODE_TABS.map((m) => (
          <Link
            key={m.key}
            to={buildHref(m.key, "all", { sort: m.key === "github_top" ? "stars" : "release", coreOnly: data.coreOnly })}
            className={`shrink-0 rounded-full px-3 py-1.5 text-ui-caption-lg font-medium transition-colors ${
              data.mode === m.key ? "bg-ink text-bg" : "border border-line bg-surface text-ink-2 hover:text-ink"
            }`}
          >
            {m.label}
            {data.counts && <span className="num ml-1.5 opacity-70">{data.counts[m.key] ?? 0}</span>}
          </Link>
        ))}
      </div>

      <div className="mb-3 flex flex-wrap items-center gap-2 text-ui-caption">
        <form
          onSubmit={(e) => {
            e.preventDefault();
            navigate(buildHref(data.mode, data.category, { q: searchDraft, sort: data.sort, coreOnly: data.coreOnly }));
          }}
          className="flex min-w-[200px] flex-1 items-center gap-1.5"
        >
          <input
            type="search"
            value={searchDraft}
            onChange={(e) => setSearchDraft(e.target.value)}
            placeholder="搜索软件名、仓库或用途…"
            className="w-full rounded-full border border-line bg-surface px-3 py-1 text-ink placeholder:text-ink-4"
          />
          <button type="submit" className="shrink-0 rounded-full border border-line bg-surface px-3 py-1 text-ink-2 hover:border-accent hover:text-accent">
            检索
          </button>
        </form>
        <select
          value={data.sort}
          onChange={(e) => navigate(buildHref(data.mode, data.category, { q: data.q, sort: e.target.value, coreOnly: data.coreOnly }))}
          aria-label="排序方式"
          className="rounded-full border border-line bg-surface px-3 py-1 text-ink-2"
        >
          <option value="release">按最近发版</option>
          <option value="stars">按 GitHub Star 最高</option>
          <option value="mentions">按论文提及最多</option>
        </select>
        <button
          type="button"
          onClick={() => navigate(buildHref(data.mode, data.category, { q: data.q, sort: data.sort, coreOnly: !data.coreOnly }))}
          className={`rounded-full border px-3 py-1 font-medium transition-colors ${
            data.coreOnly
              ? "border-accent bg-accent/15 text-accent"
              : "border-line bg-surface text-ink-2 hover:border-accent"
          }`}
        >
          {data.coreOnly ? "✓ 仅核心研究方向" : "仅核心研究方向"}
        </button>
      </div>

      <div className="mb-5 flex gap-1.5 overflow-x-auto pb-0.5 sm:flex-wrap sm:pb-0">
        <Link
          to={buildHref(data.mode, "all", { q: data.q, sort: data.sort, coreOnly: data.coreOnly })}
          className={`chip shrink-0 ${data.category === "all" ? "border-ink text-ink" : ""}`}
        >
          全部分类
        </Link>
        {data.categories.map((cat) => (
          <Link
            key={cat.key}
            to={buildHref(data.mode, cat.key, { q: data.q, sort: data.sort, coreOnly: data.coreOnly })}
            className={`chip shrink-0 ${data.category === cat.key ? "border-ink text-ink" : ""}`}
          >
            {cat.label}
          </Link>
        ))}
      </div>

      {items.length === 0 ? (
        <div className="card p-8 text-center text-ui-label text-ink-3">
          {data.mode === "github_top"
            ? "暂无 GitHub 高星精选记录，请点击右上角「★ 拉取 GitHub 领域高星精选」一键抓取（0 Token）。"
            : "当前筛选条件下暂无软件记录。"}
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-3.5 md:grid-cols-2 xl:grid-cols-3">
          {items.map((sw) => {
            const starText = formatStars(sw.githubStars);
            return (
            <article key={sw.slug} className={`card flex h-full min-w-0 flex-col p-4 transition-colors hover:border-line-strong ${sw.isCoreDomain ? "border-l-2 border-l-accent/60" : ""}`}>
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <h2 className="truncate text-ui-body-plus font-semibold text-ink">
                    {sw.homepage ? (
                      <a href={sw.homepage} target="_blank" rel="noopener noreferrer" className="hover:text-accent">
                        {sw.name}
                      </a>
                    ) : (
                      sw.name
                    )}
                  </h2>
                  <div className="mt-0.5 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[11px] text-ink-4">
                    <select
                      aria-label={`修改 ${sw.name} 分类`}
                      disabled={busy}
                      value={sw.category}
                      onChange={(e) => void updateCategory(sw.slug, e.target.value)}
                      className="rounded border border-line/70 bg-bg px-1.5 py-0 text-[11px] text-ink-3 hover:border-accent hover:text-ink disabled:opacity-50"
                    >
                      {!data.categories.some((c) => c.key === sw.category) && (
                        <option value={sw.category}>{categoryLabels[sw.category] ?? sw.category}</option>
                      )}
                      {data.categories.map((c) => (
                        <option key={c.key} value={c.key}>{c.label}</option>
                      ))}
                    </select>
                    {sw.repo && <span className="mono truncate max-w-[180px]">{sw.repo}</span>}
                  </div>
                </div>
                {sw.latestVersion ? (
                  <span className="mono shrink-0 rounded-full bg-accent/15 px-2.5 py-0.5 text-[11px] font-semibold text-accent">
                    {sw.latestVersion}
                  </span>
                ) : (
                  <span className="shrink-0 rounded-full bg-bg-sunk px-2 py-0.5 text-[11px] text-ink-4">
                    {sw.watched ? "关注中" : sw.discoverySource === "github_curated" ? "高星精选" : "新发现"}
                  </span>
                )}
              </div>

              <div className="mt-2 flex flex-wrap items-center gap-1.5 text-[11px]">
                {starText && (
                  <span className="num rounded-full border border-amber-400/35 bg-amber-500/10 px-2 py-0 font-medium text-amber-800 dark:text-amber-300">
                    ★ {starText}
                  </span>
                )}
                {sw.language && (
                  <span className="rounded-full bg-bg-sunk px-2 py-0 text-ink-3">{sw.language}</span>
                )}
                {sw.isCoreDomain && (
                  <span className="rounded-full bg-accent/10 px-2 py-0 font-medium text-accent">核心方向</span>
                )}
                {sw.discoverySource === "github_curated" && (
                  <span className="rounded-full border border-indigo-400/35 bg-indigo-500/10 px-2 py-0 text-indigo-700 dark:text-indigo-300">GitHub 精选</span>
                )}
                {sw.starredBy && sw.starredBy.length > 0 && (
                  <span className="rounded-full border border-emerald-400/35 bg-emerald-500/10 px-2 py-0 text-emerald-700 dark:text-emerald-300">
                    已标星 {sw.starredBy.map((u) => `@${u}`).join(", ")}
                  </span>
                )}
              </div>

              {(sw.descriptionZh || sw.description) && (
                <p
                  className="mt-2 line-clamp-2 text-ui-caption-lg leading-relaxed text-ink-2"
                  title={sw.descriptionZh && sw.description && sw.descriptionZh !== sw.description ? sw.description : undefined}
                >
                  {sw.descriptionZh || sw.description}
                </p>
              )}

              {(sw.latestReleaseSummaryZh || sw.latestReleaseSummary) && (() => {
                const isRelOpen = Boolean(expandedRel[sw.slug]);
                const showRaw = Boolean(rawRel[sw.slug]);
                const hasZh = Boolean(sw.latestReleaseSummaryZh && sw.latestReleaseSummaryZh.trim());
                const shownText = showRaw && sw.latestReleaseSummary
                  ? sw.latestReleaseSummary
                  : (sw.latestReleaseSummaryZh || sw.latestReleaseSummary || "");
                const canExpand = shownText.length > 72;
                return (
                  <div className="mt-2 rounded-lg border border-accent/20 bg-accent/[0.04] px-2.5 py-2 text-ui-caption leading-relaxed text-ink-2">
                    <div className="mb-0.5 flex flex-wrap items-center justify-between gap-1.5 text-[11px]">
                      <span className="font-semibold text-accent">
                        {sw.latestVersion ? `${sw.latestVersion} 更新：` : "最新更新："}
                      </span>
                      <span className="flex items-center gap-2 text-ink-4">
                        {hasZh && sw.latestReleaseSummary && (
                          <button
                            type="button"
                            onClick={() => setRawRel((p) => ({ ...p, [sw.slug]: !p[sw.slug] }))}
                            className="hover:text-accent"
                          >
                            {showRaw ? "中文" : "英文"}
                          </button>
                        )}
                        {canExpand && (
                          <button
                            type="button"
                            onClick={() => setExpandedRel((p) => ({ ...p, [sw.slug]: !p[sw.slug] }))}
                            className="hover:text-accent"
                          >
                            {isRelOpen ? "收起 ▴" : "展开 ▾"}
                          </button>
                        )}
                      </span>
                    </div>
                    <p className={isRelOpen ? "whitespace-pre-line" : "line-clamp-3"}>{shownText}</p>
                  </div>
                );
              })()}

              <div className="mt-auto flex flex-wrap items-center gap-x-3 gap-y-1 pt-3 text-ui-caption text-ink-4">
                {sw.latestReleaseAt && <span>更新于 {sw.latestReleaseAt.slice(0, 10)}</span>}
                {sw.mentionCount > 0 && <span className="num">论文提及 {sw.mentionCount}</span>}
                {sw.latestArticleId && (
                  <Link to={`/items/${sw.latestArticleId}`} className="text-accent hover:underline">
                    查看更新详情
                  </Link>
                )}
                {sw.discoveredFromArticleId && !sw.latestArticleId && (
                  <Link to={`/items/${sw.discoveredFromArticleId}`} className="text-accent hover:underline">
                    来源论文
                  </Link>
                )}
                <Link to={`/all?q=${encodeURIComponent(sw.name)}`} className="text-ink-3 hover:text-accent hover:underline">
                  搜相关论文 →
                </Link>
                {data.softwareToTopic?.[sw.slug] && (
                  <Link
                    to={`/topics/${encodeURIComponent(data.softwareToTopic[sw.slug]!.slug)}`}
                    className="rounded-full bg-accent/10 px-2 py-0.5 font-medium text-accent hover:bg-accent/20"
                  >
                    专题动态 →
                  </Link>
                )}
                <span className="ml-auto flex items-center gap-1.5">
                  <ProjectAttachButton
                    itemKey={`software:${sw.slug}`}
                    itemKind="software"
                    defaultRole="method"
                    title={sw.name}
                    url={sw.homepage ?? "/software"}
                    sourceName={sw.repo ?? sw.ecosystem}
                  />
                  <ArchiveActionButton
                    entityType="software"
                    entityId={sw.slug}
                    bucket="shelved"
                    reason="ignored"
                    title={sw.name}
                    subtitle={sw.repo ?? sw.ecosystem}
                    url={sw.homepage ?? "/software"}
                    sourceName={sw.repo ?? sw.ecosystem}
                    summary={sw.descriptionZh ?? sw.description ?? null}
                    label="忽略"
                    invalidatePaths={["/software"]}
                    className="rounded-md border border-line px-1.5 py-0.5 text-[11px] text-ink-4 hover:border-line-strong hover:text-ink disabled:opacity-50"
                    onError={(err) => setMsg(err)}
                    onArchived={() => {
                      setItems((prev) => prev.filter((x) => x.slug !== sw.slug));
                      setMsg(`已将软件「${sw.name}」归档忽略，可在 /archive 随时放回。`);
                    }}
                  />
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void toggleWatch(sw.slug, !sw.watched)}
                    className="rounded-md border border-line px-2 py-0.5 text-ui-caption text-ink-2 hover:border-accent hover:text-accent disabled:opacity-50"
                  >
                    {sw.watched ? "移出关注" : "+ 加入重点关注"}
                  </button>
                </span>
              </div>
            </article>
            );
          })}
        </div>
      )}
      <UrlPaginationBar
        page={data.page}
        pageSize={PAGE_SIZE}
        total={data.total ?? items.length}
        buildPageHref={(p) => buildHref(data.mode, data.category, { page: p, q: data.q, sort: data.sort, coreOnly: data.coreOnly })}
      />
    </div>
  );
}
