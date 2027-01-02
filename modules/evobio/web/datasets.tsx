import { useEffect, useState } from "react";
import { useLoaderData, useRevalidator } from "react-router";
import type { FeedItemSummary } from "@aihot/contracts/site";
import { apiGet, clientReusePage } from "@aihot/web/lib/api.server";
import { invalidatePageReuse, pageReuse } from "@aihot/web/lib/page-reuse";
import { tryCopyText } from "@aihot/web/lib/clipboard";
import { Link, useNavigate } from "@aihot/web/lib/link";
import { L } from "@aihot/web/lib/i18n";
import { PhoneBar } from "@aihot/web/components/shell/PhoneBar";
import { QuickPeekDrawer } from "@aihot/web/features/feed/QuickPeekDrawer";
import { ArchiveActionButton } from "@aihot/web/components/ui/ArchiveActionButton";
import { ProjectAttachButton } from "@aihot/web/components/ui/ProjectAttachButton";
import type { Screen } from "@aihot/web/components/shell/screens";
import type { DataResourceItem, DataResourcesResponse } from "../shared/types";
import { UrlPaginationBar } from "./PaginationBar";
import { readJsonSafe } from "./client-utils";

export const handle: Screen = { tab: "me", name: L("数据资源", "Datasets") };
export { pageHeaders as headers } from "@aihot/web/lib/api.server";

const PAGE_SIZE = 36;

export const { clientLoader, shouldRevalidate } = pageReuse<typeof loader>();

const REPOS = ["all", "NCBI Assembly", "NCBI BioProject", "ENA", "GEO", "Dryad", "Zenodo", "Figshare"];
const TAXA: Array<{ key: string; label: string }> = [
  { key: "all", label: "全部类群" },
  { key: "fish_aquatic", label: "鱼类与水生" },
  { key: "vertebrate", label: "脊椎动物" },
  { key: "plant", label: "植物" },
  { key: "invertebrate", label: "无脊椎动物" },
  { key: "microbe", label: "微生物" },
];

function toPreviewSummary(item: DataResourceItem): FeedItemSummary | null {
  if (!item.articleId) return null;
  const pub = item.publishedAt ?? item.firstSeenAt;
  return {
    id: item.articleId,
    title: item.articleTitle || item.titleZh || item.title,
    summary: item.summary,
    reason: item.relevanceNote,
    source: { name: item.repository },
    publishedAt: item.publishedAt,
    timelineAt: pub,
    category: null,
    tags: item.accession ? [item.accession] : [],
    score: item.scientificScore ?? null,
    selected: (item.relevanceScore ?? 0) >= 65,
    channel: "news",
    x: null,
  };
}

export async function loader({ request }: { request: Request }) {
  const url = new URL(request.url);
  const repository = url.searchParams.get("repository") || "all";
  const taxon = url.searchParams.get("taxon") || "all";
  const q = url.searchParams.get("q") || "";
  const focusOnly = url.searchParams.get("focusOnly") === "1";
  const sort = url.searchParams.get("sort") || "recent";
  const page = Math.max(1, Number(url.searchParams.get("page") || "1") || 1);
  const offset = (page - 1) * PAGE_SIZE;
  const qs = new URLSearchParams({ repository, taxon, sort, limit: String(PAGE_SIZE), offset: String(offset) });
  if (q.trim()) qs.set("q", q.trim());
  if (focusOnly) qs.set("focusOnly", "1");
  const data = await apiGet<DataResourcesResponse>(`/api/site/evobio/datasets?${qs.toString()}`, { signal: request.signal });
  return clientReusePage(60, { ...data, page, q, focusOnly, sort });
}

export function meta() {
  return [{ title: "公共数据资源 · EvoBioRadar" }];
}

function buildHref(
  repository: string,
  taxon: string,
  opts?: { page?: number; q?: string; focusOnly?: boolean; sort?: string },
) {
  const params = new URLSearchParams();
  if (repository !== "all") params.set("repository", repository);
  if (taxon !== "all") params.set("taxon", taxon);
  if (opts?.q?.trim()) params.set("q", opts.q.trim());
  if (opts?.focusOnly) params.set("focusOnly", "1");
  if (opts?.sort && opts.sort !== "recent") params.set("sort", opts.sort);
  if ((opts?.page ?? 1) > 1) params.set("page", String(opts!.page));
  const qs = params.toString();
  return qs ? `/datasets?${qs}` : "/datasets";
}

export default function DatasetsPage() {
  const data = useLoaderData<typeof loader>();
  const navigate = useNavigate();
  const revalidator = useRevalidator();
  const [syncing, setSyncing] = useState(false);
  const [syncMsg, setSyncMsg] = useState<string | null>(null);
  const [searchDraft, setSearchDraft] = useState(data.q ?? "");
  const [viewMode, setViewMode] = useState<"card" | "table">("card");
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [previewItem, setPreviewItem] = useState<FeedItemSummary | null>(null);
  useEffect(() => {
    setSearchDraft(data.q ?? "");
  }, [data.q]);
  const taxonLabels = Object.fromEntries(TAXA.map((t) => [t.key, t.label]));

  const copyAccession = async (id: string, acc: string) => {
    const ok = await tryCopyText(acc);
    if (ok) {
      setCopiedId(id);
      setTimeout(() => setCopiedId((cur) => (cur === id ? null : cur)), 1500);
    }
  };

  const syncFigshare = async () => {
    setSyncing(true);
    setSyncMsg(null);
    try {
      const res = await fetch("/api/site/evobio/datasets/sync-figshare", { method: "POST" });
      const json = await readJsonSafe<{
        ok?: boolean;
        fromLocal?: number;
        fromApi?: number;
        translated?: number;
        apiError?: string | null;
      }>(res);
      if (!res.ok || !json?.ok) {
        setSyncMsg(`同步失败（HTTP ${res.status}）`);
        return;
      }
      setSyncMsg(
        `Figshare 同步完成：本地文献回扫命中 ${json.fromLocal ?? 0} 条，公共 API 新增/更新 ${json.fromApi ?? 0} 条`
        + (json.translated ? `，自动翻译中文标题 ${json.translated} 条` : "")
        + (json.apiError ? `（公共 API 暂不可达：${json.apiError}）` : "")
        + "。",
      );
      invalidatePageReuse("/datasets");
      revalidator.revalidate();
    } catch {
      setSyncMsg("网络异常，同步 Figshare 失败。");
    } finally {
      setSyncing(false);
    }
  };

  return (
    <div className="pb-10">
      <PhoneBar back={{ to: "/more", label: L("我的", "Me") }} title="数据资源" />
      <header className="mb-4 pt-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h1 data-page-title="" className="text-ui-heading-lg font-semibold text-ink">
            公共基因组与组学数据资源
          </h1>
          <button
            type="button"
            disabled={syncing}
            onClick={() => void syncFigshare()}
            className="rounded-lg border border-line bg-surface px-3 py-1.5 text-ui-caption font-medium text-ink-2 transition-colors hover:border-accent hover:text-accent disabled:opacity-50"
          >
            {syncing ? "正在同步并翻译 Figshare..." : "同步 Figshare（自动翻译标题）"}
          </button>
        </div>
        <p className="mt-1.5 text-ui-label text-ink-3">
          汇聚染色体级基因组与论文关联公共数据集，点击 Accession 一键复制，高相关/鱼类水生资源优先高亮。
        </p>
        {syncMsg && (
          <div role="status" className="mt-2.5 rounded-lg border border-line bg-surface px-3 py-2 text-ui-caption text-ink-2">
            {syncMsg}
          </div>
        )}
      </header>

      {/* Domain Focus Summary Strip */}
      <section className="mb-4 grid grid-cols-2 gap-2.5 sm:grid-cols-4">
        <div className="rounded-xl border border-line bg-surface px-3.5 py-2.5">
          <div className="text-[11px] text-ink-4">全部数据资源</div>
          <div className="num mt-0.5 text-ui-heading-sm font-semibold text-ink">{data.counts?.total ?? data.total ?? 0}</div>
        </div>
        <button
          type="button"
          onClick={() => navigate(buildHref(data.repository, data.taxon, { q: data.q, sort: "relevance", focusOnly: !data.focusOnly }))}
          className={`rounded-xl border px-3.5 py-2.5 text-left transition-colors ${data.focusOnly ? "border-accent bg-accent/10" : "border-emerald-500/30 bg-emerald-500/[0.04] hover:border-accent"}`}
        >
          <div className="text-[11px] text-emerald-700 dark:text-emerald-300">领域焦点（鱼类/高相关）</div>
          <div className="num mt-0.5 text-ui-heading-sm font-semibold text-emerald-800 dark:text-emerald-200">{data.counts?.focus ?? 0}</div>
        </button>
        <div className="rounded-xl border border-line bg-surface px-3.5 py-2.5">
          <div className="text-[11px] text-ink-4">NCBI Assembly</div>
          <div className="num mt-0.5 text-ui-heading-sm font-semibold text-ink">{data.counts?.byRepo?.["NCBI Assembly"] ?? 0}</div>
        </div>
        <div className="rounded-xl border border-line bg-surface px-3.5 py-2.5">
          <div className="text-[11px] text-ink-4">Figshare / Zenodo / Dryad</div>
          <div className="num mt-0.5 text-ui-heading-sm font-semibold text-ink">
            {(data.counts?.byRepo?.["Figshare"] ?? 0) + (data.counts?.byRepo?.["Zenodo"] ?? 0) + (data.counts?.byRepo?.["Dryad"] ?? 0)}
          </div>
        </div>
      </section>

      <div className="mb-3 flex flex-wrap gap-2">
        {REPOS.map((repo) => {
          const cnt = repo === "all" ? data.counts?.total : data.counts?.byRepo?.[repo];
          return (
            <Link
              key={repo}
              to={buildHref(repo, data.taxon, { q: data.q, focusOnly: data.focusOnly, sort: data.sort })}
              className={`rounded-full px-3 py-1.5 text-ui-caption-lg font-medium transition-colors ${
                data.repository === repo ? "bg-ink text-bg" : "border border-line bg-surface text-ink-2 hover:text-ink"
              }`}
            >
              {repo === "all" ? "全部数据库" : repo}
              {typeof cnt === "number" && <span className="num ml-1 opacity-65">{cnt}</span>}
            </Link>
          );
        })}
      </div>

      <div className="mb-3 flex flex-wrap items-center gap-2 text-ui-caption">
        <form
          onSubmit={(e) => {
            e.preventDefault();
            navigate(buildHref(data.repository, data.taxon, { q: searchDraft, focusOnly: data.focusOnly, sort: data.sort }));
          }}
          className="flex min-w-[200px] flex-1 items-center gap-1.5"
        >
          <input
            type="search"
            value={searchDraft}
            onChange={(e) => setSearchDraft(e.target.value)}
            placeholder="搜索 Accession、物种名、标题或摘要…"
            className="w-full rounded-full border border-line bg-surface px-3 py-1 text-ink placeholder:text-ink-4"
          />
          <button type="submit" className="shrink-0 rounded-full border border-line bg-surface px-3 py-1 text-ink-2 hover:border-accent hover:text-accent">
            检索
          </button>
        </form>
        <select
          value={data.sort}
          onChange={(e) => navigate(buildHref(data.repository, data.taxon, { q: data.q, focusOnly: data.focusOnly, sort: e.target.value }))}
          aria-label="排序方式"
          className="rounded-full border border-line bg-surface px-3 py-1 text-ink-2"
        >
          <option value="recent">按最新发布</option>
          <option value="relevance">按论文相关度优先</option>
        </select>
        <button
          type="button"
          onClick={() => navigate(buildHref(data.repository, data.taxon, { q: data.q, focusOnly: !data.focusOnly, sort: data.sort }))}
          className={`rounded-full border px-3 py-1 font-medium transition-colors ${
            data.focusOnly ? "border-accent bg-accent/15 text-accent" : "border-line bg-surface text-ink-2 hover:border-accent"
          }`}
        >
          {data.focusOnly ? "✓ 仅领域焦点" : "仅领域焦点"}
        </button>
        <div className="inline-flex rounded-full border border-line bg-surface p-0.5">
          <button type="button" onClick={() => setViewMode("card")} className={`rounded-full px-2.5 py-0.5 ${viewMode === "card" ? "bg-ink text-bg" : "text-ink-3"}`}>
            卡片
          </button>
          <button type="button" onClick={() => setViewMode("table")} className={`rounded-full px-2.5 py-0.5 ${viewMode === "table" ? "bg-ink text-bg" : "text-ink-3"}`}>
            表格
          </button>
        </div>
      </div>

      <div className="mb-5 flex flex-wrap gap-1.5">
        {TAXA.map((t) => (
          <Link
            key={t.key}
            to={buildHref(data.repository, t.key, { q: data.q, focusOnly: data.focusOnly, sort: data.sort })}
            className={`chip ${data.taxon === t.key ? "border-ink text-ink" : ""}`}
          >
            {t.label}
          </Link>
        ))}
      </div>

      {data.items.length === 0 ? (
        <div className="card p-8 text-center text-ui-label text-ink-3">
          当前筛选条件下暂无数据资源记录。
        </div>
      ) : viewMode === "table" ? (
        <div className="card overflow-x-auto">
          <table className="w-full min-w-[760px] text-left text-ui-caption">
            <thead className="border-b border-line-soft bg-bg-sunk/40 text-ink-3">
              <tr>
                <th className="px-3 py-2 font-medium">库 / Accession</th>
                <th className="px-3 py-2 font-medium">物种 / 类群</th>
                <th className="px-3 py-2 font-medium">标题（双语）</th>
                <th className="px-3 py-2 font-medium">相关分</th>
                <th className="px-3 py-2 font-medium">日期</th>
                <th className="px-3 py-2 font-medium text-right">操作</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line-soft">
              {data.items.map((item) => {
                const preview = toPreviewSummary(item);
                return (
                  <tr key={item.id} className="hover:bg-bg-sunk/30">
                    <td className="px-3 py-2 align-top">
                      <span className="rounded bg-emerald-500/15 px-1.5 py-0.5 font-medium text-emerald-700 dark:text-emerald-300">{item.repository}</span>
                      {item.accession && (
                        <button
                          type="button"
                          onClick={() => void copyAccession(item.id, item.accession!)}
                          className="mono mt-1 block text-ink hover:text-accent"
                          title="点击复制 Accession"
                        >
                          {copiedId === item.id ? "✓ 已复制" : item.accession}
                        </button>
                      )}
                    </td>
                    <td className="px-3 py-2 align-top text-ink-3">
                      {item.organism && <div className="italic text-ink-2">{item.organism}</div>}
                      <div className="text-[11px]">{taxonLabels[item.taxonGroup] ?? item.taxonGroup}</div>
                    </td>
                    <td className="max-w-[340px] px-3 py-2 align-top">
                      <a href={item.url} target="_blank" rel="noopener noreferrer" className="font-medium text-ink hover:text-accent">
                        {item.titleZh || item.title}
                      </a>
                      {item.titleZh && item.titleZh !== item.title && (
                        <div className="mt-0.5 line-clamp-1 text-[11px] text-ink-4">{item.title}</div>
                      )}
                    </td>
                    <td className="num px-3 py-2 align-top">
                      {typeof item.relevanceScore === "number" ? (
                        <span className={item.relevanceScore >= 65 ? "font-semibold text-accent" : "text-ink-3"}>{item.relevanceScore}</span>
                      ) : "—"}
                    </td>
                    <td className="num whitespace-nowrap px-3 py-2 align-top text-ink-4">{item.publishedAt?.slice(0, 10) ?? "—"}</td>
                    <td className="whitespace-nowrap px-3 py-2 align-top text-right">
                      <div className="inline-flex items-center gap-2">
                        {preview && (
                          <button type="button" onClick={() => setPreviewItem(preview)} className="text-accent hover:underline">
                            预览论文
                          </button>
                        )}
                        <ProjectAttachButton
                          itemKey={`dataset:${item.id}`}
                          itemKind="dataset"
                          defaultRole="comparison"
                          title={item.accession ? `${item.repository} ${item.accession} · ${item.title}` : item.title}
                          url={item.url}
                          sourceName={item.repository}
                        />
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-3.5 md:grid-cols-2 xl:grid-cols-3">
          {data.items.map((item) => {
            const preview = toPreviewSummary(item);
            const isFocus = item.taxonGroup === "fish_aquatic" || (item.relevanceScore ?? 0) >= 60;
            return (
              <article key={item.id} className={`card flex h-full min-w-0 flex-col p-4 transition-colors hover:border-line-strong ${isFocus ? "border-l-2 border-l-emerald-500/70" : ""}`}>
                <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                  <span className="rounded-full bg-emerald-500/15 px-2 py-0.5 font-medium text-emerald-700 dark:text-emerald-300">
                    {item.repository}
                  </span>
                  {item.accession && (
                    <button
                      type="button"
                      onClick={() => void copyAccession(item.id, item.accession!)}
                      className="mono rounded border border-line bg-bg px-1.5 py-0.5 font-semibold text-ink hover:border-accent hover:text-accent"
                      title="点击一键复制 Accession"
                    >
                      {copiedId === item.id ? "✓ 已复制" : item.accession}
                    </button>
                  )}
                  {typeof item.relevanceScore === "number" && (
                    <span className={`num ml-auto rounded-full px-2 py-0.5 font-medium ${item.relevanceScore >= 65 ? "bg-accent/15 text-accent" : "bg-bg-sunk text-ink-3"}`}>
                      相关 {item.relevanceScore}
                    </span>
                  )}
                </div>

                <div className="mt-1.5 flex flex-wrap items-center gap-1.5 text-[11px] text-ink-4">
                  <span className="chip">{taxonLabels[item.taxonGroup] ?? item.taxonGroup}</span>
                  {item.organism && <span className="truncate italic text-ink-3">{item.organism}</span>}
                  {item.publishedAt && <span className="num ml-auto">{item.publishedAt.slice(0, 10)}</span>}
                </div>

                <h2 className="mt-2 line-clamp-2 text-ui-body-sm font-semibold leading-snug text-ink">
                  <a href={item.url} target="_blank" rel="noopener noreferrer" className="hover:text-accent">
                    {item.titleZh || item.title}
                  </a>
                </h2>
                {item.titleZh && item.titleZh !== item.title && (
                  <p className="mt-0.5 line-clamp-1 text-[11px] leading-snug text-ink-4">
                    {item.title}
                  </p>
                )}

                {item.summary && <p className="mt-1.5 line-clamp-2 text-ui-caption leading-relaxed text-ink-2">{item.summary}</p>}

                <div className="mt-auto flex flex-wrap items-center gap-x-2.5 gap-y-1 border-t border-line-soft pt-2.5 text-[11px]">
                  <a href={item.url} target="_blank" rel="noopener noreferrer" className="font-medium text-accent hover:underline">
                    打开数据库 ↗
                  </a>
                  {preview && (
                    <button type="button" onClick={() => setPreviewItem(preview)} className="text-ink-2 hover:text-accent">
                      预览关联论文
                    </button>
                  )}
                  {item.articleId && (
                    <Link to={`/items/${encodeURIComponent(item.articleId)}`} className="text-ink-3 hover:text-ink hover:underline">
                      论文详情
                    </Link>
                  )}
                  <span className="ml-auto flex items-center gap-1.5">
                    <ArchiveActionButton
                      entityType="dataset"
                      entityId={item.id}
                      bucket="shelved"
                      reason="ignored"
                      title={item.accession ? `${item.repository} ${item.accession} · ${item.titleZh || item.title}` : (item.titleZh || item.title)}
                      subtitle={item.organism ?? item.taxonGroup}
                      url={item.url}
                      sourceName={item.repository}
                      summary={item.summary ?? null}
                      label="忽略"
                      invalidatePaths={["/datasets"]}
                      className="rounded border border-line px-1.5 py-0.5 text-[11px] text-ink-4 hover:border-line-strong hover:text-ink disabled:opacity-50"
                      onError={(err) => setSyncMsg(err)}
                      onArchived={() => {
                        setSyncMsg(`已将数据资源「${item.accession || item.title.slice(0, 28)}」归档忽略，可在 /archive 随时放回。`);
                        revalidator.revalidate();
                      }}
                    />
                    <ProjectAttachButton
                      itemKey={`dataset:${item.id}`}
                      itemKind="dataset"
                      defaultRole="comparison"
                      title={item.accession ? `${item.repository} ${item.accession} · ${item.title}` : item.title}
                      url={item.url}
                      sourceName={item.repository}
                    />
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
        total={data.total ?? data.items.length}
        buildPageHref={(p) => buildHref(data.repository, data.taxon, { page: p, q: data.q, focusOnly: data.focusOnly, sort: data.sort })}
      />

      <QuickPeekDrawer
        item={previewItem}
        onClose={() => setPreviewItem(null)}
        hasPrev={false}
        hasNext={false}
        onPrev={() => {}}
        onNext={() => {}}
      />
    </div>
  );
}
