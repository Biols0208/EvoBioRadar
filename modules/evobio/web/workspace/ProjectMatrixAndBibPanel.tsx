import { useEffect, useState } from "react";
import { Link } from "@aihot/web/lib/link";
import { tryCopyText } from "@aihot/web/lib/clipboard";
import {
  buildLiteratureMatrixCsv,
  buildLiteratureMatrixMarkdown,
  PROJECT_ROLE_ORDER,
} from "../../shared/workspace-math";
import type {
  ProjectEnrichedMatrixRow,
  ProjectItemRole,
  ResearchProjectSummary,
} from "../../shared/types";
import { downloadTextFile } from "../client-utils";

export function ProjectMatrixAndBibPanel({
  project,
  roleMeta,
  onReload,
  onNotify,
  onAttachDirect,
}: {
  project: ResearchProjectSummary;
  roleMeta: Record<ProjectItemRole, { label: string; cls: string }>;
  onReload: () => Promise<void>;
  onNotify: (msg: string) => void;
  onAttachDirect: (payload: {
    itemKey: string;
    itemKind: string;
    title: string;
    url: string;
    sourceName: string;
    role: ProjectItemRole;
  }) => Promise<void>;
}) {
  const [rows, setRows] = useState<ProjectEnrichedMatrixRow[]>([]);
  const [loading, setLoading] = useState(false);
  const [upgradingId, setUpgradingId] = useState<string | null>(null);
  const [searchQ, setSearchQ] = useState("");
  const [searchBusy, setSearchBusy] = useState(false);
  const [searchRes, setSearchRes] = useState<{
    papers: Array<{ articleId: string; title: string; journal: string | null; publishedAt: string | null }>;
    software: Array<{ slug: string; name: string; latestVersion: string | null; descriptionZh: string | null; repo: string | null; homepage: string | null }>;
    datasets: Array<{ id: string; accession: string | null; repository: string; title: string; organism: string | null; url: string }>;
  } | null>(null);
  const [doiInput, setDoiInput] = useState("");
  const [doiRole, setDoiRole] = useState<ProjectItemRole>("evidence");
  const [doiBusy, setDoiBusy] = useState(false);

  const loadMatrix = async () => {
    setLoading(true);
    try {
      const res = await fetch(`/api/site/evobio/workspace/projects/${encodeURIComponent(project.id)}/matrix`, {
        headers: { Accept: "application/json" },
      });
      if (res.ok) {
        const json = (await res.json()) as { rows: ProjectEnrichedMatrixRow[] };
        setRows(json.rows ?? []);
      }
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadMatrix();
  }, [project.id, project.itemCount]);

  const handleExportBib = async () => {
    const res = await fetch(`/api/site/evobio/workspace/projects/${encodeURIComponent(project.id)}/bibtex`, {
      headers: { Accept: "application/json" },
    });
    if (!res.ok) {
      onNotify("导出 .bib 失败。");
      return;
    }
    const out = (await res.json()) as { ok: boolean; filename: string; bibtex: string; count: number };
    downloadTextFile(out.filename, out.bibtex);
    onNotify(`已导出 ${out.count} 条参考文献至 ${out.filename}（可拖入 Overleaf / Zotero）。`);
  };

  const handleUpgradePreprint = async (itemId: string) => {
    setUpgradingId(itemId);
    try {
      const res = await fetch(`/api/site/evobio/workspace/items/${encodeURIComponent(itemId)}/upgrade-preprint`, {
        method: "POST",
      });
      if (res.ok) {
        onNotify("已将该项目引用更新为正式发表版本与 DOI。");
        await onReload();
        await loadMatrix();
      } else {
        onNotify("未找到对应的正式发表记录。");
      }
    } finally {
      setUpgradingId(null);
    }
  };

  const handleSiteSearch = async () => {
    const q = searchQ.trim();
    if (!q) return;
    setSearchBusy(true);
    try {
      const res = await fetch(`/api/site/evobio/workspace/search-materials?q=${encodeURIComponent(q)}`, {
        headers: { Accept: "application/json" },
      });
      if (res.ok) setSearchRes(await res.json());
    } finally {
      setSearchBusy(false);
    }
  };

  const handleImportDoi = async () => {
    const doi = doiInput.trim();
    if (!doi) return;
    setDoiBusy(true);
    try {
      const res = await fetch(`/api/site/evobio/workspace/projects/${encodeURIComponent(project.id)}/import-doi`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ doi, role: doiRole }),
      });
      const out = (await res.json()) as { ok: boolean; title?: string; error?: string };
      if (!res.ok || !out.ok) {
        onNotify(out.error ?? `DOI 导入失败（HTTP ${res.status}）`);
        return;
      }
      setDoiInput("");
      onNotify(`已抓取并归入《${(out.title ?? doi).slice(0, 48)}》。`);
      await onReload();
      await loadMatrix();
    } finally {
      setDoiBusy(false);
    }
  };

  const upgradedCount = rows.filter((r) => r.versionStatus === "preprint_and_published").length;

  return (
    <section className="space-y-4 text-ui-caption">
      {/* Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <h3 className="text-ui-body-sm font-semibold text-ink">横向文献证据对比矩阵（{rows.length}）</h3>
          {upgradedCount > 0 && (
            <span className="rounded-full bg-emerald-500/15 px-2 py-0.5 text-[11px] font-medium text-emerald-700 dark:text-emerald-300">
              {upgradedCount} 篇预印本已转正
            </span>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={() => void handleExportBib()}
            className="rounded-md border border-accent/40 bg-accent/10 px-2.5 py-1 font-medium text-accent hover:bg-accent/15"
          >
            导出 .bib
          </button>
          <button
            type="button"
            onClick={() => {
              downloadTextFile(`${project.title.slice(0, 32)}_matrix.csv`, buildLiteratureMatrixCsv(rows));
              onNotify("已导出 Excel 可读的 CSV 对比矩阵（UTF-8 BOM）。");
            }}
            className="rounded-md border border-line bg-surface px-2.5 py-1 text-ink-2 hover:border-accent hover:text-accent"
          >
            导出 .csv
          </button>
          <button
            type="button"
            onClick={() => void tryCopyText(buildLiteratureMatrixMarkdown(project.title, rows)).then((ok) => onNotify(ok ? "已复制 Markdown 对比矩阵。" : "复制失败。"))}
            className="rounded-md border border-line bg-surface px-2.5 py-1 text-ink-2 hover:border-accent hover:text-accent"
          >
            复制矩阵 .md
          </button>
        </div>
      </div>

      {/* Direct Add: DOI import + Full-site Search */}
      <div className="grid gap-2.5 rounded-xl border border-line-soft bg-bg-sunk/30 p-3 md:grid-cols-2">
        <div className="flex flex-wrap items-center gap-1.5">
          <input
            type="text"
            value={doiInput}
            onChange={(e) => setDoiInput(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Enter") void handleImportDoi(); }}
            placeholder="输入 DOI 直接抓取入项（如 10.1038/...）"
            className="min-w-[160px] flex-1 rounded-md border border-line bg-surface px-2.5 py-1 text-ink"
          />
          <select
            value={doiRole}
            onChange={(e) => setDoiRole(e.target.value as ProjectItemRole)}
            className="rounded-md border border-line bg-surface px-2 py-1 text-ink-2"
          >
            {PROJECT_ROLE_ORDER.map((r) => (
              <option key={r} value={r}>{roleMeta[r].label}</option>
            ))}
          </select>
          <button
            type="button"
            disabled={doiBusy}
            onClick={() => void handleImportDoi()}
            className="rounded-md bg-ink px-2.5 py-1 font-medium text-bg hover:opacity-90 disabled:opacity-50"
          >
            {doiBusy ? "抓取中..." : "DOI 直添"}
          </button>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <input
            type="search"
            value={searchQ}
            onChange={(e) => setSearchQ(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Enter") void handleSiteSearch(); }}
            placeholder="站内直搜文献 / 生信软件 / 数据集..."
            className="min-w-[160px] flex-1 rounded-md border border-line bg-surface px-2.5 py-1 text-ink"
          />
          <button
            type="button"
            disabled={searchBusy}
            onClick={() => void handleSiteSearch()}
            className="rounded-md border border-line bg-surface px-2.5 py-1 font-medium text-ink-2 hover:border-accent hover:text-accent disabled:opacity-50"
          >
            {searchBusy ? "搜索中..." : "搜索"}
          </button>
        </div>

        {searchRes && (
          <div className="space-y-2 border-t border-line-soft pt-2 md:col-span-2">
            <div className="flex items-center justify-between text-[11px] text-ink-4">
              <span>检索结果：文献 {searchRes.papers.length} · 软件 {searchRes.software.length} · 数据集 {searchRes.datasets.length}</span>
              <button type="button" onClick={() => setSearchRes(null)} className="hover:text-ink">收起 ×</button>
            </div>
            <ul className="max-h-[200px] space-y-1 overflow-y-auto">
              {searchRes.papers.map((p) => (
                <li key={p.articleId} className="flex items-center justify-between gap-2 rounded bg-surface px-2 py-1">
                  <span className="truncate text-ink">[文献] {p.title} <span className="text-ink-4">{p.journal || ""}</span></span>
                  <button
                    type="button"
                    onClick={() => void onAttachDirect({ itemKey: p.articleId, itemKind: "paper", title: p.title, url: `/items/${p.articleId}`, sourceName: p.journal || "站内检索", role: doiRole }).then(() => loadMatrix())}
                    className="shrink-0 rounded border border-line px-2 py-0.5 text-[11px] hover:border-accent hover:text-accent"
                  >
                    + {roleMeta[doiRole].label}
                  </button>
                </li>
              ))}
              {searchRes.software.map((s) => (
                <li key={s.slug} className="flex items-center justify-between gap-2 rounded bg-surface px-2 py-1">
                  <span className="truncate text-ink">[软件] {s.name} {s.latestVersion || ""}</span>
                  <button
                    type="button"
                    onClick={() => void onAttachDirect({ itemKey: `sw:${s.slug}`, itemKind: "software", title: `${s.name}${s.latestVersion ? ` ${s.latestVersion}` : ""}`, url: s.repo ? `https://github.com/${s.repo}` : (s.homepage || "/software"), sourceName: "生信软件库", role: "method" }).then(() => loadMatrix())}
                    className="shrink-0 rounded border border-line px-2 py-0.5 text-[11px] hover:border-accent hover:text-accent"
                  >
                    + 方法
                  </button>
                </li>
              ))}
              {searchRes.datasets.map((d) => (
                <li key={d.id} className="flex items-center justify-between gap-2 rounded bg-surface px-2 py-1">
                  <span className="truncate text-ink">[数据] {d.accession || d.repository}: {d.title}</span>
                  <button
                    type="button"
                    onClick={() => void onAttachDirect({ itemKey: `ds:${d.id}`, itemKind: "dataset", title: `${d.accession || d.repository}: ${d.title.slice(0, 80)}`, url: d.url, sourceName: d.repository, role: "comparison" }).then(() => loadMatrix())}
                    className="shrink-0 rounded border border-line px-2 py-0.5 text-[11px] hover:border-accent hover:text-accent"
                  >
                    + 数据
                  </button>
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>

      {/* Structured Comparison Matrix Table */}
      {loading && rows.length === 0 ? (
        <p className="py-4 text-center text-ink-4">正在组装文献对比矩阵…</p>
      ) : rows.length === 0 ? (
        <p className="rounded-lg border border-dashed border-line p-5 text-center text-ink-4">暂无素材，可通过上方 DOI 直添或站内搜索直接归入。</p>
      ) : (
        <>
          <ul className="space-y-2.5 md:hidden">
            {rows.map((r) => {
              const limits = [r.limitations, r.evidenceBoundary].filter(Boolean).join(" / ");
              return (
                <li key={r.itemId} className="space-y-1.5 rounded-lg border border-line-soft bg-surface p-3 text-[12px]">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className={`inline-block rounded-full border px-1.5 py-0 text-[10px] ${roleMeta[r.role].cls}`}>
                      {roleMeta[r.role].label}
                    </span>
                    <span className="num text-[10px] text-ink-4">
                      {r.journal || r.sourceName || r.itemKind}{r.year ? ` · ${r.year}` : ""}
                    </span>
                  </div>
                  {r.url?.startsWith("/") ? (
                    <Link to={r.url} className="line-clamp-2 font-medium text-ink hover:text-accent">{r.title}</Link>
                  ) : r.url ? (
                    <a href={r.url} target="_blank" rel="noopener noreferrer" className="line-clamp-2 font-medium text-ink hover:text-accent">{r.title}</a>
                  ) : (
                    <span className="line-clamp-2 font-medium text-ink">{r.title}</span>
                  )}
                  {r.doi && <div className="mono break-all text-[10px] text-ink-4">{r.doi}</div>}
                  {r.versionStatus === "preprint_and_published" && (
                    <button
                      type="button"
                      disabled={upgradingId === r.itemId}
                      onClick={() => void handleUpgradePreprint(r.itemId)}
                      className="rounded bg-emerald-500/15 px-1.5 py-0.5 text-[10px] font-medium text-emerald-700 hover:bg-emerald-500/25 dark:text-emerald-300"
                    >
                      {upgradingId === r.itemId ? "更新中..." : "已转正 · 更新正式引用"}
                    </button>
                  )}
                  <dl className="space-y-1 border-t border-line-soft pt-1.5 text-[11px] leading-relaxed">
                    {r.studyDesign && <div><dt className="inline font-semibold text-ink-3">设计：</dt><dd className="inline text-ink-2">{r.studyDesign}</dd></div>}
                    {(r.coreFindings || r.summary) && <div><dt className="inline font-semibold text-ink-3">发现：</dt><dd className="inline text-ink-2">{r.coreFindings || r.summary?.slice(0, 140)}</dd></div>}
                    {limits && <div><dt className="inline font-semibold text-ink-3">局限：</dt><dd className="inline text-ink-3">{limits}</dd></div>}
                    {r.takeaway && <div><dt className="inline font-semibold text-accent">用处：</dt><dd className="inline text-ink-2">{r.takeaway}</dd></div>}
                  </dl>
                </li>
              );
            })}
          </ul>
          <div className="hidden overflow-x-auto rounded-lg border border-line-soft bg-surface md:block">
            <table className="w-full min-w-[780px] border-collapse text-left text-[12px]">
              <thead>
                <tr className="border-b border-line bg-bg-sunk/50 text-ink-3">
                  <th className="w-[82px] px-2.5 py-2 font-semibold">角色</th>
                  <th className="w-[240px] px-2.5 py-2 font-semibold">文献 / 期刊 / 年份</th>
                  <th className="px-2.5 py-2 font-semibold">研究设计 / 方法</th>
                  <th className="px-2.5 py-2 font-semibold">主要发现</th>
                  <th className="px-2.5 py-2 font-semibold">局限 / 证据边界</th>
                  <th className="w-[150px] px-2.5 py-2 font-semibold">对本课题用处</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.itemId} className="border-b border-line-soft align-top last:border-b-0">
                    <td className="px-2.5 py-2">
                      <span className={`inline-block rounded-full border px-1.5 py-0 text-[10px] ${roleMeta[r.role].cls}`}>
                        {roleMeta[r.role].label}
                      </span>
                    </td>
                    <td className="space-y-1 px-2.5 py-2">
                      {r.url?.startsWith("/") ? (
                        <Link to={r.url} className="line-clamp-2 font-medium text-ink hover:text-accent">{r.title}</Link>
                      ) : r.url ? (
                        <a href={r.url} target="_blank" rel="noopener noreferrer" className="line-clamp-2 font-medium text-ink hover:text-accent">{r.title}</a>
                      ) : (
                        <span className="line-clamp-2 font-medium text-ink">{r.title}</span>
                      )}
                      <div className="num text-[10px] text-ink-4">
                        {r.journal || r.sourceName || r.itemKind} {r.year ? `· ${r.year}` : ""} {r.doi ? `· ${r.doi}` : ""}
                      </div>
                      {r.versionStatus === "preprint_and_published" && (
                        <button
                          type="button"
                          disabled={upgradingId === r.itemId}
                          onClick={() => void handleUpgradePreprint(r.itemId)}
                          className="rounded bg-emerald-500/15 px-1.5 py-0.5 text-[10px] font-medium text-emerald-700 hover:bg-emerald-500/25 dark:text-emerald-300"
                        >
                          {upgradingId === r.itemId ? "更新中..." : "已转正 · 更新正式引用"}
                        </button>
                      )}
                    </td>
                    <td className="px-2.5 py-2 leading-relaxed text-ink-2">{r.studyDesign || "—"}</td>
                    <td className="px-2.5 py-2 leading-relaxed text-ink-2">{r.coreFindings || r.summary?.slice(0, 140) || "—"}</td>
                    <td className="px-2.5 py-2 leading-relaxed text-ink-3">{[r.limitations, r.evidenceBoundary].filter(Boolean).join(" / ") || "—"}</td>
                    <td className="px-2.5 py-2 leading-relaxed text-ink-2">{r.takeaway || "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </section>
  );
}
