import { useEffect, useState } from "react";
import { Link } from "@aihot/web/lib/link";
import type {
  ProjectItemRole,
  ProjectLiveRadarResponse,
  ResearchProjectSummary,
} from "../../shared/types";

export function ProjectLiveRadarPanel({
  project,
  roleLabel,
  defaultRole = "evidence",
  onAttach,
  onSaveKeywords,
  onNotify,
}: {
  project: ResearchProjectSummary;
  roleLabel: Record<ProjectItemRole, { label: string }>;
  defaultRole?: ProjectItemRole;
  onAttach: (payload: {
    itemKey: string;
    itemKind: string;
    title: string;
    url: string;
    sourceName: string;
    role: ProjectItemRole;
  }) => Promise<void>;
  onSaveKeywords: (keywords: string[]) => Promise<void>;
  onNotify: (msg: string) => void;
}) {
  const [data, setData] = useState<ProjectLiveRadarResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [kwInput, setKwInput] = useState((project.radarConfig?.keywords ?? []).join(", "));
  const [editingKw, setEditingKw] = useState(false);
  const [busyKey, setBusyKey] = useState<string | null>(null);

  useEffect(() => {
    setKwInput((project.radarConfig?.keywords ?? []).join(", "));
  }, [project.id, project.radarConfig?.keywords]);

  const loadRadar = async () => {
    setLoading(true);
    try {
      const res = await fetch(`/api/site/evobio/workspace/projects/${encodeURIComponent(project.id)}/radar`, {
        headers: { Accept: "application/json" },
      });
      if (res.ok) setData((await res.json()) as ProjectLiveRadarResponse);
    } catch {
      onNotify("加载课题活体雷达失败。");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadRadar();
  }, [project.id]);

  const handleSaveKw = async () => {
    const kws = kwInput.split(/[,，\n]+/).map((s) => s.trim()).filter(Boolean).slice(0, 16);
    await onSaveKeywords(kws);
    setEditingKw(false);
    await loadRadar();
  };

  const quickAttach = async (key: string, payload: Parameters<typeof onAttach>[0]) => {
    setBusyKey(key);
    try {
      await onAttach(payload);
      await loadRadar();
    } finally {
      setBusyKey(null);
    }
  };

  return (
    <section className="space-y-3 rounded-xl border border-sky-500/25 bg-sky-500/[0.025] p-4 text-ui-caption">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="text-ui-body-sm font-semibold text-ink">课题专属活体雷达（近 30 天 · 0 Token）</h3>
          <p className="text-[11px] text-ink-4">自动匹配未归入本项目的新论文、大佬 PI 新作、可用软件发版、新数据集与全球趋势增速。</p>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setEditingKw((v) => !v)}
            className="rounded-md border border-line bg-surface px-2.5 py-1 text-ink-2 hover:border-accent hover:text-accent"
          >
            {editingKw ? "取消" : "自定义追踪词"}
          </button>
          <button
            type="button"
            disabled={loading}
            onClick={() => void loadRadar()}
            className="rounded-md border border-line bg-surface px-2.5 py-1 text-ink-2 hover:border-accent hover:text-accent disabled:opacity-50"
          >
            {loading ? "扫描中..." : "刷新"}
          </button>
        </div>
      </div>

      {editingKw ? (
        <div className="flex flex-wrap items-center gap-2 rounded-lg border border-line bg-surface p-2.5">
          <input
            type="text"
            value={kwInput}
            onChange={(e) => setKwInput(e.target.value)}
            placeholder="输入中英文追踪词（逗号分隔，如 sdY, sex chromosome, salmonid, 鲑科）"
            className="min-w-[220px] flex-1 rounded border border-line bg-bg px-2.5 py-1 text-ink"
          />
          <button
            type="button"
            onClick={() => void handleSaveKw()}
            className="rounded bg-accent px-3 py-1 font-medium text-white hover:opacity-90"
          >
            保存并重扫
          </button>
        </div>
      ) : data && data.keywords.length > 0 ? (
        <div className="flex flex-wrap items-center gap-1 text-[11px]">
          <span className="text-ink-4">当前追踪词：</span>
          {data.keywords.map((kw) => (
            <span key={kw} className="rounded-full bg-surface px-2 py-0.5 text-ink-2 ring-1 ring-line-soft">
              {kw}
            </span>
          ))}
        </div>
      ) : null}

      {data && data.trends.length > 0 && (
        <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
          {data.trends.map((tr) => (
            <Link
              key={tr.slug}
              to={`/trends?topic=${encodeURIComponent(tr.slug)}`}
              className="rounded-lg border border-line-soft bg-surface px-2.5 py-2 hover:border-accent"
            >
              <div className="truncate font-semibold text-ink">{tr.name}</div>
              <div className="num mt-0.5 text-[11px] text-ink-4">
                30d <strong className="text-ink-2">{tr.count30d}</strong> 篇 · {tr.growthFold.toFixed(2)}x
                {tr.globalY1Count !== null && (
                  <span className="ml-1">
                    · 全球1Y {tr.globalY1Count}
                    {tr.globalY1Pct !== null ? ` (${tr.globalY1Pct >= 0 ? "+" : ""}${tr.globalY1Pct}%)` : ""}
                  </span>
                )}
              </div>
            </Link>
          ))}
        </div>
      )}

      {!data && loading ? (
        <p className="py-4 text-center text-ink-4">正在扫描全站近期科研情报…</p>
      ) : !data || (data.papers.length === 0 && data.piWorks.length === 0 && data.software.length === 0 && data.datasets.length === 0) ? (
        <p className="rounded-lg border border-dashed border-line p-4 text-center text-ink-4">
          近 30 天暂无未归入本项目的新命中项。可点击「自定义追踪词」补充更精准的中英文术语或物种名。
        </p>
      ) : (
        <div className="grid gap-3 lg:grid-cols-2">
          <div className="space-y-2 rounded-lg border border-line-soft bg-surface p-3">
            <div className="font-semibold text-ink-2">同题抢发预警 / 新文献与 PI 新作（{data.papers.length + data.piWorks.length}）</div>
            <ul className="space-y-1.5">
              {data.papers.map((p) => (
                <li key={p.articleId} className="flex items-start justify-between gap-2 border-b border-line-soft pb-1.5 last:border-b-0 last:pb-0">
                  <div className="min-w-0 flex-1">
                    <Link to={`/items/${encodeURIComponent(p.articleId)}`} className="line-clamp-1 font-medium text-ink hover:text-accent">
                      {p.isPreprint && <span className="mr-1 rounded bg-amber-500/15 px-1 text-[10px] text-amber-700 dark:text-amber-300">预印本</span>}
                      {p.title}
                    </Link>
                    <div className="num text-[10px] text-ink-4">
                      {p.journal || "文献"} {p.score !== null ? `· ${Math.round(p.score)}分` : ""} · 命中：{p.matchedKeywords.join("、")}
                    </div>
                  </div>
                  <button
                    type="button"
                    disabled={busyKey === p.articleId}
                    onClick={() => void quickAttach(p.articleId, {
                      itemKey: p.articleId,
                      itemKind: "paper",
                      title: p.title,
                      url: `/items/${p.articleId}`,
                      sourceName: p.journal || "文献雷达",
                      role: defaultRole,
                    })}
                    className="shrink-0 rounded border border-line px-2 py-0.5 text-[11px] text-ink-2 hover:border-accent hover:text-accent disabled:opacity-45"
                  >
                    + {roleLabel[defaultRole].label}
                  </button>
                </li>
              ))}
              {data.piWorks.map((w, idx) => {
                const key = `pi-work:${(w.doi || w.title.slice(0, 40)).toLowerCase()}`;
                return (
                  <li key={`${w.slug}-${idx}`} className="flex items-start justify-between gap-2 border-b border-line-soft pb-1.5 last:border-b-0 last:pb-0">
                    <div className="min-w-0 flex-1">
                      <Link to={`/labs?lab=${encodeURIComponent(w.slug)}`} className="line-clamp-1 font-medium text-ink hover:text-accent">
                        <span className="mr-1 rounded bg-indigo-500/15 px-1 text-[10px] text-indigo-700 dark:text-indigo-300">{w.piName}</span>
                        {w.titleZh || w.title}
                      </Link>
                      <div className="text-[10px] text-ink-4">{w.journal || "PI 新作"} {w.year ? `· ${w.year}` : ""}</div>
                    </div>
                    <button
                      type="button"
                      disabled={busyKey === key}
                      onClick={() => void quickAttach(key, {
                        itemKey: key,
                        itemKind: "pi_work",
                        title: w.titleZh || w.title,
                        url: w.url || `/labs?lab=${encodeURIComponent(w.slug)}`,
                        sourceName: `${w.piName}${w.journal ? ` · ${w.journal}` : ""}`,
                        role: defaultRole,
                      })}
                      className="shrink-0 rounded border border-line px-2 py-0.5 text-[11px] text-ink-2 hover:border-accent hover:text-accent disabled:opacity-45"
                    >
                      + 归入
                    </button>
                  </li>
                );
              })}
            </ul>
          </div>

          <div className="space-y-2 rounded-lg border border-line-soft bg-surface p-3">
            <div className="font-semibold text-ink-2">可用新软件与同方向数据集（{data.software.length + data.datasets.length}）</div>
            <ul className="space-y-1.5">
              {data.software.map((s) => {
                const key = `sw:${s.slug}`;
                const url = s.repo ? `https://github.com/${s.repo}` : (s.homepage || "/software");
                return (
                  <li key={key} className="flex items-start justify-between gap-2 border-b border-line-soft pb-1.5 last:border-b-0 last:pb-0">
                    <div className="min-w-0 flex-1">
                      <a href={url} target="_blank" rel="noopener noreferrer" className="font-medium text-ink hover:text-accent">
                        <span className="mr-1 rounded bg-emerald-500/15 px-1 text-[10px] text-emerald-700 dark:text-emerald-300">软件</span>
                        {s.name} {s.latestVersion ? <span className="num text-[10px] text-ink-4">{s.latestVersion}</span> : null}
                      </a>
                      {s.descriptionZh && <div className="line-clamp-1 text-[10px] text-ink-4">{s.descriptionZh}</div>}
                    </div>
                    <button
                      type="button"
                      disabled={busyKey === key}
                      onClick={() => void quickAttach(key, {
                        itemKey: key,
                        itemKind: "software",
                        title: `${s.name}${s.latestVersion ? ` ${s.latestVersion}` : ""}`,
                        url,
                        sourceName: "生信软件库",
                        role: "method",
                      })}
                      className="shrink-0 rounded border border-line px-2 py-0.5 text-[11px] text-ink-2 hover:border-accent hover:text-accent disabled:opacity-45"
                    >
                      + 方法
                    </button>
                  </li>
                );
              })}
              {data.datasets.map((d) => {
                const key = `ds:${d.id}`;
                return (
                  <li key={key} className="flex items-start justify-between gap-2 border-b border-line-soft pb-1.5 last:border-b-0 last:pb-0">
                    <div className="min-w-0 flex-1">
                      <a href={d.url} target="_blank" rel="noopener noreferrer" className="line-clamp-1 font-medium text-ink hover:text-accent">
                        <span className="mr-1 rounded bg-violet-500/15 px-1 text-[10px] text-violet-700 dark:text-violet-300">{d.repository}</span>
                        {d.accession ? `${d.accession} · ` : ""}{d.title}
                      </a>
                      {d.organism && <div className="text-[10px] text-ink-4">物种：{d.organism}</div>}
                    </div>
                    <button
                      type="button"
                      disabled={busyKey === key}
                      onClick={() => void quickAttach(key, {
                        itemKey: key,
                        itemKind: "dataset",
                        title: `${d.accession || d.repository}: ${d.title.slice(0, 80)}`,
                        url: d.url,
                        sourceName: d.repository,
                        role: "comparison",
                      })}
                      className="shrink-0 rounded border border-line px-2 py-0.5 text-[11px] text-ink-2 hover:border-accent hover:text-accent disabled:opacity-45"
                    >
                      + 数据
                    </button>
                  </li>
                );
              })}
            </ul>
          </div>
        </div>
      )}
    </section>
  );
}
