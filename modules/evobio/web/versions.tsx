import { useLoaderData } from "react-router";
import { apiGet, cachedPage } from "@aihot/web/lib/api.server";
import { pageReuse } from "@aihot/web/lib/page-reuse";
import { Link } from "@aihot/web/lib/link";
import { L } from "@aihot/web/lib/i18n";
import { PhoneBar } from "@aihot/web/components/shell/PhoneBar";
import type { Screen } from "@aihot/web/components/shell/screens";
import type { PaperVersionsResponse } from "../shared/types";
import { UrlPaginationBar } from "./PaginationBar";

export const handle: Screen = { tab: "me", name: L("文献版本", "Versions") };
export { pageHeaders as headers } from "@aihot/web/lib/api.server";

const PAGE_SIZE = 48;

export const { clientLoader, shouldRevalidate } = pageReuse<typeof loader>();

const STATUS_TABS = [
  { key: "all", label: "全部文献" },
  { key: "preprint_and_published", label: "已转正式发表" },
  { key: "preprint_only", label: "仅预印本" },
  { key: "published", label: "正式发表" },
  { key: "with_insights", label: "已拆解思路" },
];

const STATUS_LABEL: Record<string, string> = {
  preprint_and_published: "预印本 + 正式版",
  preprint_only: "预印本（未评审）",
  published: "正式发表",
};

export async function loader({ request }: { request: Request }) {
  const url = new URL(request.url);
  const status = url.searchParams.get("status") || "all";
  const page = Math.max(1, Number(url.searchParams.get("page") || "1") || 1);
  const offset = (page - 1) * PAGE_SIZE;
  const data = await apiGet<PaperVersionsResponse>(
    `/api/site/evobio/versions?status=${encodeURIComponent(status)}&limit=${PAGE_SIZE}&offset=${offset}`,
    { signal: request.signal },
  );
  return cachedPage(60, { ...data, page });
}

export function meta() {
  return [{ title: "文献版本与时间线 · EvoBioRadar" }];
}

export default function VersionsPage() {
  const data = useLoaderData<typeof loader>();
  return (
    <div className="pb-10">
      <PhoneBar back={{ to: "/more", label: L("我的", "Me") }} title="文献版本" />
      <header className="mb-5 pt-2">
        <h1 data-page-title="" className="text-ui-heading-lg font-semibold text-ink">
          文献版本识别与多时间戳追踪
        </h1>
        <p className="mt-1.5 text-ui-label text-ink-3">
          分别记录预印本日期、在线发表日期、数据库收录与首次发现时间，并自动双向关联预印本与正式发表版本。
        </p>
      </header>

      <nav className="mb-5 flex flex-wrap gap-2">
        {STATUS_TABS.map((tab) => {
          const active = data.status === tab.key;
          const count =
            tab.key === "all"
              ? (data.counts.preprint_only ?? 0) + (data.counts.published ?? 0) + (data.counts.preprint_and_published ?? 0)
              : data.counts[tab.key] ?? 0;
          return (
            <Link
              key={tab.key}
              to={tab.key === "all" ? "/versions" : `/versions?status=${tab.key}`}
              className={`rounded-full px-3 py-1.5 text-ui-caption-lg font-medium transition-colors ${
                active ? "bg-ink text-bg" : "border border-line bg-surface text-ink-2 hover:text-ink"
              }`}
            >
              {tab.label}
              <span className="num ml-1.5 opacity-70">{count}</span>
            </Link>
          );
        })}
      </nav>

      {data.items.length === 0 ? (
        <div className="card p-8 text-center text-ui-label text-ink-3">暂无文献版本记录。</div>
      ) : (
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
          {data.items.map((item) => (
            <article key={item.articleId} className="card flex h-full min-w-0 flex-col p-3.5">
              <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                <span
                  className={`rounded-full px-2 py-0.5 font-medium ${
                    item.versionStatus === "preprint_and_published"
                      ? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300"
                      : item.isPreprint
                        ? "bg-amber-500/15 text-amber-700 dark:text-amber-300"
                        : "bg-blue-500/15 text-blue-700 dark:text-blue-300"
                  }`}
                >
                  {STATUS_LABEL[item.versionStatus] ?? item.versionStatus}
                </span>
                {item.hasInsights && <span className="rounded-full bg-accent/10 px-2 py-0.5 text-accent">已拆解思路</span>}
                {item.journal && <span className="truncate text-ink-3">{item.journal}</span>}
              </div>

              <h2 className="mt-2 line-clamp-2 text-ui-body-sm font-semibold leading-snug text-ink">
                <Link to={`/items/${item.articleId}`} className="hover:text-accent">
                  {item.title}
                </Link>
              </h2>

              {item.doi && <div className="mono mt-1 truncate text-[11px] text-ink-4">DOI: {item.doi}</div>}

              <div className="mt-auto space-y-1.5 pt-2.5">
                <div className="flex flex-wrap gap-x-3 gap-y-0.5 text-[11px] text-ink-4">
                  {item.preprintDate && <span>预印本 {item.preprintDate}</span>}
                  {item.onlineDate && <span>发表 {item.onlineDate}</span>}
                  {item.indexedDate && <span>收录 {item.indexedDate}</span>}
                  <span>{item.evidenceScope === "fulltext" ? "长正文" : item.evidenceScope === "abstract" ? "摘要" : "标题"}</span>
                </div>

                {item.linkedArticleId && item.linkedTitle && (
                  <div className="rounded-lg bg-bg-sunk px-2.5 py-1.5 text-[11px] text-ink-2">
                    <span className="text-ink-4">关联：</span>
                    <Link to={`/items/${item.linkedArticleId}`} className="line-clamp-1 font-medium text-accent hover:underline">
                      {item.linkedTitle}
                    </Link>
                  </div>
                )}
              </div>
            </article>
          ))}
        </div>
      )}
      <UrlPaginationBar
        page={data.page}
        pageSize={PAGE_SIZE}
        total={data.total ?? data.items.length}
        buildPageHref={(p) => {
          const qs = new URLSearchParams();
          if (data.status !== "all") qs.set("status", data.status);
          if (p > 1) qs.set("page", String(p));
          const q = qs.toString();
          return q ? `/versions?${q}` : "/versions";
        }}
      />
    </div>
  );
}
