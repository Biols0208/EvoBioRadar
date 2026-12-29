import { useEffect, useState } from "react";
import { useLoaderData, useRevalidator } from "react-router";
import { apiGet, cachedPage } from "@aihot/web/lib/api.server";
import { invalidatePageReuse, pageReuse } from "@aihot/web/lib/page-reuse";
import { Link } from "@aihot/web/lib/link";
import { L } from "@aihot/web/lib/i18n";
import { PhoneBar } from "@aihot/web/components/shell/PhoneBar";
import { ProjectAttachButton } from "@aihot/web/components/ui/ProjectAttachButton";
import type { Screen } from "@aihot/web/components/shell/screens";
import type { GithubStarAccountItem, SoftwareListResponse } from "../shared/types";
import { UrlPaginationBar } from "./PaginationBar";

export const handle: Screen = { tab: "me", name: L("软件追踪", "Software") };
export { pageHeaders as headers } from "@aihot/web/lib/api.server";

const PAGE_SIZE = 48;

export const { clientLoader, shouldRevalidate } = pageReuse<typeof loader>();

export async function loader({ request }: { request: Request }) {
  const url = new URL(request.url);
  const mode = url.searchParams.get("mode") || "watched";
  const category = url.searchParams.get("category") || "all";
  const page = Math.max(1, Number(url.searchParams.get("page") || "1") || 1);
  const offset = (page - 1) * PAGE_SIZE;
  const data = await apiGet<SoftwareListResponse>(
    `/api/site/evobio/software?mode=${encodeURIComponent(mode)}&category=${encodeURIComponent(category)}&limit=${PAGE_SIZE}&offset=${offset}`,
    { signal: request.signal },
  );
  return cachedPage(60, { ...data, page });
}

export function meta() {
  return [{ title: "生信软件追踪 · EvoBioRadar" }];
}

function buildHref(mode: string, category: string, page = 1) {
  const params = new URLSearchParams();
  if (mode !== "watched") params.set("mode", mode);
  if (category !== "all") params.set("category", category);
  if (page > 1) params.set("page", String(page));
  const qs = params.toString();
  return qs ? `/software?${qs}` : "/software";
}

export default function SoftwarePage() {
  const data = useLoaderData<typeof loader>();
  const revalidator = useRevalidator();
  const categoryLabels = Object.fromEntries(data.categories.map((c) => [c.key, c.label]));
  const [items, setItems] = useState(data.items);
  const [ghAccounts, setGhAccounts] = useState<GithubStarAccountItem[]>(data.githubAccounts ?? []);
  useEffect(() => {
    setItems(data.items);
    setGhAccounts(data.githubAccounts ?? []);
  }, [data.items, data.githubAccounts]);
  const [showAdd, setShowAdd] = useState(false);
  const [showGhPanel, setShowGhPanel] = useState(false);
  const [ghUsername, setGhUsername] = useState("");
  const [ghLabel, setGhLabel] = useState("");
  const [ghBioOnly, setGhBioOnly] = useState(true);
  const [ghBusy, setGhBusy] = useState(false);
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
          持续追踪关注清单的 GitHub Releases 版本变化，支持绑定多个 GitHub 账号自动导入标星项目（跨账号/跨库自动去重），并从论文中发现新工具。
        </p>
      </header>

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

      <div className="mb-3 flex flex-wrap gap-2">
        {[
          { key: "watched", label: "关注清单" },
          { key: "github_stars", label: "GitHub Star" },
          { key: "discovered", label: "论文新发现" },
          { key: "all", label: "全部工具" },
        ].map((m) => (
          <Link
            key={m.key}
            to={buildHref(m.key, "all")}
            className={`rounded-full px-3 py-1.5 text-ui-caption-lg font-medium transition-colors ${
              data.mode === m.key ? "bg-ink text-bg" : "border border-line bg-surface text-ink-2 hover:text-ink"
            }`}
          >
            {m.label}
          </Link>
        ))}
      </div>

      <div className="mb-5 flex flex-wrap gap-1.5">
        <Link
          to={buildHref(data.mode, "all")}
          className={`chip ${data.category === "all" ? "border-ink text-ink" : ""}`}
        >
          全部分类
        </Link>
        {data.categories.map((cat) => (
          <Link
            key={cat.key}
            to={buildHref(data.mode, cat.key)}
            className={`chip ${data.category === cat.key ? "border-ink text-ink" : ""}`}
          >
            {cat.label}
          </Link>
        ))}
      </div>

      {items.length === 0 ? (
        <div className="card p-8 text-center text-ui-label text-ink-3">
          暂无软件记录。
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
          {items.map((sw) => (
            <article key={sw.slug} className="card flex h-full min-w-0 flex-col p-3.5">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <h2 className="truncate text-ui-body font-semibold text-ink">
                    {sw.homepage ? (
                      <a href={sw.homepage} target="_blank" rel="noopener noreferrer" className="hover:text-accent">
                        {sw.name}
                      </a>
                    ) : (
                      sw.name
                    )}
                  </h2>
                  <div className="mt-0.5 truncate text-ui-caption text-ink-4">
                    {categoryLabels[sw.category] ?? sw.category} · {sw.ecosystem}
                    {sw.repo ? ` · ${sw.repo}` : ""}
                  </div>
                </div>
                {sw.latestVersion ? (
                  <span className="mono shrink-0 rounded-full bg-accent/15 px-2.5 py-0.5 text-ui-caption font-semibold text-accent">
                    {sw.latestVersion}
                  </span>
                ) : (
                  <span className="shrink-0 rounded-full bg-bg-sunk px-2 py-0.5 text-ui-caption text-ink-4">
                    {sw.watched ? "关注中" : "新发现"}
                  </span>
                )}
              </div>

              {sw.starredBy && sw.starredBy.length > 0 && (
                <div className="mt-1.5 flex flex-wrap gap-1">
                  <span className="rounded-full border border-amber-400/35 bg-amber-500/10 px-2 py-0 text-[11px] font-medium text-amber-700 dark:text-amber-300">
                    ★ {sw.starredBy.map((u) => `@${u}`).join(", ")}
                  </span>
                </div>
              )}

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
                <span className="ml-auto flex items-center gap-1.5">
                  <ProjectAttachButton
                    itemKey={`software:${sw.slug}`}
                    itemKind="software"
                    defaultRole="method"
                    title={sw.name}
                    url={sw.homepage ?? "/software"}
                    sourceName={sw.repo ?? sw.ecosystem}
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
          ))}
        </div>
      )}
      <UrlPaginationBar
        page={data.page}
        pageSize={PAGE_SIZE}
        total={data.total ?? items.length}
        buildPageHref={(p) => buildHref(data.mode, data.category, p)}
      />
    </div>
  );
}
