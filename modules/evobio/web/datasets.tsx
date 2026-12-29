import { useState } from "react";
import { useLoaderData, useRevalidator } from "react-router";
import { apiGet, cachedPage } from "@aihot/web/lib/api.server";
import { invalidatePageReuse, pageReuse } from "@aihot/web/lib/page-reuse";
import { Link } from "@aihot/web/lib/link";
import { L } from "@aihot/web/lib/i18n";
import { PhoneBar } from "@aihot/web/components/shell/PhoneBar";
import { ProjectAttachButton } from "@aihot/web/components/ui/ProjectAttachButton";
import type { Screen } from "@aihot/web/components/shell/screens";
import type { DataResourcesResponse } from "../shared/types";
import { UrlPaginationBar } from "./PaginationBar";

export const handle: Screen = { tab: "me", name: L("数据资源", "Datasets") };
export { pageHeaders as headers } from "@aihot/web/lib/api.server";

const PAGE_SIZE = 48;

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

export async function loader({ request }: { request: Request }) {
  const url = new URL(request.url);
  const repository = url.searchParams.get("repository") || "all";
  const taxon = url.searchParams.get("taxon") || "all";
  const page = Math.max(1, Number(url.searchParams.get("page") || "1") || 1);
  const offset = (page - 1) * PAGE_SIZE;
  const data = await apiGet<DataResourcesResponse>(
    `/api/site/evobio/datasets?repository=${encodeURIComponent(repository)}&taxon=${encodeURIComponent(taxon)}&limit=${PAGE_SIZE}&offset=${offset}`,
    { signal: request.signal },
  );
  return cachedPage(60, { ...data, page });
}

export function meta() {
  return [{ title: "公共数据资源 · EvoBioRadar" }];
}

function buildHref(repository: string, taxon: string, page = 1) {
  const params = new URLSearchParams();
  if (repository !== "all") params.set("repository", repository);
  if (taxon !== "all") params.set("taxon", taxon);
  if (page > 1) params.set("page", String(page));
  const qs = params.toString();
  return qs ? `/datasets?${qs}` : "/datasets";
}

export default function DatasetsPage() {
  const data = useLoaderData<typeof loader>();
  const revalidator = useRevalidator();
  const [syncing, setSyncing] = useState(false);
  const [syncMsg, setSyncMsg] = useState<string | null>(null);
  const taxonLabels = Object.fromEntries(TAXA.map((t) => [t.key, t.label]));

  const syncFigshare = async () => {
    setSyncing(true);
    setSyncMsg(null);
    try {
      const res = await fetch("/api/site/evobio/datasets/sync-figshare", { method: "POST" });
      const json = (await res.json()) as {
        ok?: boolean;
        fromLocal?: number;
        fromApi?: number;
        translated?: number;
        apiError?: string | null;
      };
      if (!res.ok || !json.ok) {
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
      <header className="mb-5 pt-2">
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
            {syncing ? "正在同步并翻译 Figshare..." : "同步 Figshare 数据集（自动翻译标题）"}
          </button>
        </div>
        <p className="mt-1.5 text-ui-label text-ink-3">
          汇聚 NCBI Datasets 新发布染色体级基因组，以及从论文/预印本中自动提取或同步的 BioProject、ENA、GEO、Dryad、Zenodo 与 Figshare 数据集。
        </p>
        {syncMsg && (
          <div role="status" className="mt-2.5 rounded-lg border border-line bg-surface px-3 py-2 text-ui-caption text-ink-2">
            {syncMsg}
          </div>
        )}
      </header>

      <div className="mb-3 flex flex-wrap gap-2">
        {REPOS.map((repo) => (
          <Link
            key={repo}
            to={buildHref(repo, data.taxon)}
            className={`rounded-full px-3 py-1.5 text-ui-caption-lg font-medium transition-colors ${
              data.repository === repo ? "bg-ink text-bg" : "border border-line bg-surface text-ink-2 hover:text-ink"
            }`}
          >
            {repo === "all" ? "全部数据库" : repo}
          </Link>
        ))}
      </div>

      <div className="mb-5 flex flex-wrap gap-1.5">
        {TAXA.map((t) => (
          <Link
            key={t.key}
            to={buildHref(data.repository, t.key)}
            className={`chip ${data.taxon === t.key ? "border-ink text-ink" : ""}`}
          >
            {t.label}
          </Link>
        ))}
      </div>

      {data.items.length === 0 ? (
        <div className="card p-8 text-center text-ui-label text-ink-3">
          暂无数据资源记录。可运行 `python3 collectors/ncbi_datasets.py` 推送新发布基因组，或等待文献同步自动提取。
        </div>
      ) : (
        <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-6">
          {data.items.map((item) => (
            <article key={item.id} className="card flex h-full min-w-0 flex-col overflow-hidden p-3">
              <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                <span className="rounded-full bg-emerald-500/15 px-1.5 py-0.5 font-medium text-emerald-700 dark:text-emerald-300">
                  {item.repository}
                </span>
                {item.accession && <span className="mono truncate font-semibold text-ink">{item.accession}</span>}
              </div>
              <div className="mt-1 flex flex-wrap items-center gap-1 text-[11px] text-ink-4">
                <span className="chip">{taxonLabels[item.taxonGroup] ?? item.taxonGroup}</span>
                {item.publishedAt && <span className="num">{item.publishedAt.slice(0, 10)}</span>}
              </div>
              {item.organism && <div className="mt-1 truncate text-[11px] italic text-ink-3">{item.organism}</div>}

              <h2 className="mt-1.5 line-clamp-2 text-ui-body-sm font-semibold leading-snug text-ink">
                <a href={item.url} target="_blank" rel="noopener noreferrer" className="hover:text-accent">
                  {item.titleZh || item.title}
                </a>
              </h2>
              {item.titleZh && item.titleZh !== item.title && (
                <p className="mt-0.5 line-clamp-2 text-[11px] leading-snug text-ink-4">
                  {item.title}
                </p>
              )}

              {item.summary && <p className="mt-1 line-clamp-2 text-ui-caption leading-relaxed text-ink-2">{item.summary}</p>}

              <div className="mt-auto flex flex-wrap items-center gap-x-2 gap-y-1 pt-2.5 text-[11px]">
                <a href={item.url} target="_blank" rel="noopener noreferrer" className="text-accent hover:underline">
                  打开 →
                </a>
                {item.articleId && (
                  <Link to={`/items/${item.articleId}`} className="text-ink-3 hover:text-ink hover:underline">
                    关联论文
                  </Link>
                )}
                <span className="ml-auto">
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
          ))}
        </div>
      )}
      <UrlPaginationBar
        page={data.page}
        pageSize={PAGE_SIZE}
        total={data.total ?? data.items.length}
        buildPageHref={(p) => buildHref(data.repository, data.taxon, p)}
      />
    </div>
  );
}
