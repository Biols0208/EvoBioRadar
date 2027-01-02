import { useState } from "react";
import { useLoaderData } from "react-router";
import { apiGet } from "@aihot/web/lib/api.server";
import { tryCopyText } from "@aihot/web/lib/clipboard";
import { Link } from "@aihot/web/lib/link";
import { L } from "@aihot/web/lib/i18n";
import { PhoneBar } from "@aihot/web/components/shell/PhoneBar";
import type { Screen } from "@aihot/web/components/shell/screens";
import type { CalibrationReportResponse, FeedbackLabel, PreferencesStateResponse } from "../shared/types";

export const handle: Screen = { tab: "me", name: L("反馈校准", "Calibration") };
export function headers() {
  return { "Cache-Control": "no-store" };
}

const LABEL_META: Record<FeedbackLabel, { label: string; badge: string }> = {
  must_read: { label: "必读收藏", badge: "bg-rose-500/15 text-rose-700 dark:text-rose-300" },
  useful: { label: "有用", badge: "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300" },
  neutral: { label: "一般", badge: "bg-blue-500/15 text-blue-700 dark:text-blue-300" },
  noise: { label: "噪声误判", badge: "bg-slate-500/20 text-slate-700 dark:text-slate-300" },
};

export async function loader({ request }: { request: Request }) {
  const url = new URL(request.url);
  const label = url.searchParams.get("label") || "";
  const qs = label ? `?label=${encodeURIComponent(label)}&limit=40` : "?limit=40";
  const [report, prefs] = await Promise.all([
    apiGet<CalibrationReportResponse>(`/api/site/evobio/calibration${qs}`, { signal: request.signal }),
    apiGet<PreferencesStateResponse>("/api/site/evobio/preferences", { signal: request.signal }).catch(() => ({
      overrides: { topicWeightDeltas: {}, focalTaxaDelta: 0, customKeywords: [], customTaxa: [], recommendedT1: null, recommendedT1_5: null, recommendedT2: null, feedbackCount: 0, appliedAt: null, updatedAt: null },
      history: [],
    })),
  ]);
  return { report, prefs, filterLabel: label || "all" };
}

export function meta() {
  return [{ title: "反馈标注与权重校准 · EvoBioRadar" }];
}

export default function CalibrationPage() {
  const { report, prefs, filterLabel } = useLoaderData<typeof loader>();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [appliedCount, setAppliedCount] = useState<number>(
    Object.keys(report.activeOverrides.topicWeightDeltas ?? {}).length,
  );
  const [customKwText, setCustomKwText] = useState<string>((prefs.overrides.customKeywords ?? []).join(", "));
  const [customTaxaText, setCustomTaxaText] = useState<string>((prefs.overrides.customTaxa ?? []).join(", "));
  const [history, setHistory] = useState(prefs.history);

  const saveCustomPrefs = async () => {
    setBusy(true);
    setMessage(null);
    try {
      const kws = customKwText.split(/[,，\n]/).map((s) => s.trim()).filter(Boolean);
      const taxa = customTaxaText.split(/[,，\n]/).map((s) => s.trim()).filter(Boolean);
      const res = await fetch("/api/site/evobio/preferences/apply", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          customKeywords: kws,
          customTaxa: taxa,
          source: "manual",
          note: "手动编辑自定义关注词/物种词",
        }),
      });
      if (!res.ok) {
        setMessage(`保存失败（HTTP ${res.status}）`);
        return;
      }
      const done = (await res.json()) as { rescored: number };
      setMessage(`已保存自定义关注词（${kws.length} 个）与物种词（${taxa.length} 个），并重算最近 ${done.rescored} 篇。`);
    } catch {
      setMessage("网络异常，请稍后重试。");
    } finally {
      setBusy(false);
    }
  };

  const rollbackHistory = async () => {
    setBusy(true);
    setMessage(null);
    try {
      const res = await fetch("/api/site/evobio/preferences/rollback", { method: "POST" });
      if (!res.ok) {
        setMessage(`回滚失败（HTTP ${res.status}）`);
        return;
      }
      const done = (await res.json()) as { ok: boolean; rescored: number; overrides: { customKeywords?: string[]; customTaxa?: string[] } };
      if (done.ok) {
        setCustomKwText((done.overrides.customKeywords ?? []).join(", "));
        setCustomTaxaText((done.overrides.customTaxa ?? []).join(", "));
        setHistory((prev) => prev.slice(1));
        setMessage(`已回滚至上一版本偏好，并重算最近 ${done.rescored} 篇。`);
      } else {
        setMessage("暂无可回滚的历史记录。");
      }
    } finally {
      setBusy(false);
    }
  };

  const handleApply = async (mode: "apply" | "reset") => {
    setBusy(true);
    setMessage(null);
    try {
      const res = await fetch("/api/site/evobio/calibration/apply", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ mode }),
      });
      if (!res.ok) {
        setMessage(`操作失败（HTTP ${res.status}）`);
        return;
      }
      const data = (await res.json()) as {
        mode: "apply" | "reset";
        rescored: number;
        overrides: { topicWeightDeltas?: Record<string, number> };
      };
      const deltaKeys = Object.keys(data.overrides?.topicWeightDeltas ?? {}).length;
      setAppliedCount(deltaKeys);
      setMessage(
        data.mode === "apply"
          ? `已应用 ${deltaKeys} 个专题权重微调，并重算最近 ${data.rescored} 篇推荐分。`
          : `已恢复默认权重，并重算最近 ${data.rescored} 篇推荐分。`,
      );
    } catch {
      setMessage("网络异常，请稍后重试。");
    } finally {
      setBusy(false);
    }
  };

  const enrichPct = report.enrichmentCoverage.totalPapers > 0
    ? Math.round((report.enrichmentCoverage.enrichedCount / report.enrichmentCoverage.totalPapers) * 100)
    : 0;
  const oaPct = report.enrichmentCoverage.totalPapers > 0
    ? Math.round((report.enrichmentCoverage.oaFulltextCount / report.enrichmentCoverage.totalPapers) * 100)
    : 0;

  return (
    <div className="pb-12">
      <PhoneBar back={{ to: "/more", label: L("我的", "Me") }} title="反馈校准" />
      <header className="mb-5 pt-2">
        <h1 data-page-title="" className="text-ui-heading-lg font-semibold text-ink">
          反馈标注与权重校准
        </h1>
        <p className="mt-1.5 text-ui-label text-ink-3">
          结合 Crossref / OpenAlex / Europe PMC OA 补全覆盖率与真实阅读标注，评估精选门槛（SelectBench）并微调个人兴趣专题权重。
        </p>
      </header>

      <section className="mb-6 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <div className="card p-4">
          <div className="text-ui-caption text-ink-4">学术图谱补全覆盖</div>
          <div className="num mt-1 text-ui-heading-md font-semibold text-ink">
            {report.enrichmentCoverage.enrichedCount} / {report.enrichmentCoverage.totalPapers}
          </div>
          <div className="mt-0.5 text-ui-caption text-ink-3">覆盖率 {enrichPct}%</div>
        </div>
        <div className="card p-4">
          <div className="text-ui-caption text-ink-4">Europe PMC OA 全文片段</div>
          <div className="num mt-1 text-ui-heading-md font-semibold text-ink">
            {report.enrichmentCoverage.oaFulltextCount}
          </div>
          <div className="mt-0.5 text-ui-caption text-ink-3">占比 {oaPct}%（用于深化思路拆解）</div>
        </div>
        <div className="card p-4">
          <div className="text-ui-caption text-ink-4">累计阅读标注</div>
          <div className="num mt-1 text-ui-heading-md font-semibold text-ink">
            {report.totalFeedback}
          </div>
          <div className="mt-0.5 text-ui-caption text-ink-3">
            正/负有效样本 {report.decisiveCount}（必读 {report.countsByLabel.must_read} / 噪声 {report.countsByLabel.noise}）
          </div>
        </div>
        <div className="card p-4">
          <div className="text-ui-caption text-ink-4">当前门槛 F1（T1_5={report.currentThresholds.T1_5}）</div>
          <div className="num mt-1 text-ui-heading-md font-semibold text-ink">
            {report.confusion.f1.toFixed(2)}
          </div>
          <div className="mt-0.5 text-ui-caption text-ink-3">
            P={report.confusion.precision.toFixed(2)} · R={report.confusion.recall.toFixed(2)}
          </div>
        </div>
      </section>

      <div className="mb-6 grid grid-cols-1 items-start gap-5 xl:grid-cols-2">
        <section className="card space-y-3 p-4 lg:p-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-ui-body-plus font-semibold text-ink">推荐门槛与 SelectBench 导出</h2>
            <p className="mt-0.5 text-ui-caption-lg text-ink-3">{report.recommendedThresholds.reason}</p>
          </div>
          <a
            href="/api/site/evobio/calibration/gold.jsonl"
            download="evobio-gold.jsonl"
            className="rounded-lg bg-ink px-3 py-1.5 text-ui-caption font-medium text-bg hover:opacity-90"
          >
            下载 Gold JSONL
          </a>
        </div>

        <div className="flex flex-wrap gap-3 text-ui-caption-lg">
          <span className="rounded-md bg-bg-sunk px-2.5 py-1 text-ink-2">
            当前默认：T1=<strong className="num text-ink">{report.currentThresholds.T1}</strong> / T1_5=<strong className="num text-ink">{report.currentThresholds.T1_5}</strong> / T2=<strong className="num text-ink">{report.currentThresholds.T2}</strong>
          </span>
          <span className={`rounded-md px-2.5 py-1 ${report.recommendedThresholds.ready ? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300" : "bg-bg-sunk text-ink-3"}`}>
            建议门槛：T1=<strong className="num">{report.recommendedThresholds.T1}</strong> / T1_5=<strong className="num">{report.recommendedThresholds.T1_5}</strong> / T2=<strong className="num">{report.recommendedThresholds.T2}</strong>
          </span>
        </div>

        <div className="rounded-lg bg-bg-sunk px-3 py-2 text-ui-caption text-ink-2">
          <div className="flex items-center justify-between gap-2">
            <span className="font-medium text-ink-3">本地运行 SelectBench 命令：</span>
            <button
              type="button"
              onClick={() => void tryCopyText("python3 analysis/export_selectbench_gold.py --base-url http://127.0.0.1:3000 && node --env-file=.env scripts/eval-selection.ts --gold .data/evobio-gold.jsonl").then((ok) => setMessage(ok ? "已复制 SelectBench 命令。" : "复制失败，请手动复制。"))}
              className="shrink-0 rounded border border-line bg-surface px-2 py-0.5 text-[11px] font-medium text-ink-2 hover:border-accent hover:text-accent"
            >
              复制命令
            </button>
          </div>
          <code className="mono mt-1 block overflow-x-auto whitespace-nowrap text-ink">
            python3 analysis/export_selectbench_gold.py --base-url http://127.0.0.1:3000 &amp;&amp; node --env-file=.env scripts/eval-selection.ts --gold .data/evobio-gold.jsonl
          </code>
        </div>

        <div className="overflow-x-auto rounded-lg border border-line-soft">
          <table className="w-full min-w-[540px] text-left text-ui-caption-lg">
            <thead className="border-b border-line-soft bg-bg-sunk/60 text-ui-caption text-ink-3">
              <tr>
                <th className="px-3 py-2 font-medium">门槛分</th>
                <th className="px-2 py-2 text-right font-medium">TP / FP / FN / TN</th>
                <th className="px-2 py-2 text-right font-medium">Precision</th>
                <th className="px-2 py-2 text-right font-medium">Recall</th>
                <th className="px-2 py-2 text-right font-medium">F1</th>
                <th className="px-3 py-2 text-right font-medium">入选率</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line-soft">
              {report.sweep.map((pt) => {
                const isBest = report.recommendedThresholds.ready && pt.threshold === report.recommendedThresholds.bestThreshold;
                return (
                  <tr key={pt.threshold} className={isBest ? "bg-emerald-500/10" : ""}>
                    <td className="num px-3 py-1.5 font-medium text-ink">
                      {pt.threshold}
                      {isBest && <span className="ml-1.5 rounded bg-emerald-500/20 px-1.5 py-0.5 text-ui-caption text-emerald-700 dark:text-emerald-300">推荐</span>}
                    </td>
                    <td className="num px-2 py-1.5 text-right text-ink-2">
                      {pt.tp} / {pt.fp} / {pt.fn} / {pt.tn}
                    </td>
                    <td className="num px-2 py-1.5 text-right text-ink">{pt.precision.toFixed(2)}</td>
                    <td className="num px-2 py-1.5 text-right text-ink">{pt.recall.toFixed(2)}</td>
                    <td className="num px-2 py-1.5 text-right font-semibold text-ink">{pt.f1.toFixed(2)}</td>
                    <td className="num px-3 py-1.5 text-right text-ink-3">{Math.round(pt.selectedRate * 100)}%</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        </section>

        <section className="card space-y-3 p-4 lg:p-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-ui-body-plus font-semibold text-ink">个人专题权重微调</h2>
            <p className="mt-0.5 text-ui-caption-lg text-ink-3">
              当前生效偏移：{appliedCount} 项{report.activeOverrides.appliedAt ? `（最近应用：${report.activeOverrides.appliedAt.slice(0, 16).replace("T", " ")} UTC）` : ""}
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              disabled={busy}
              onClick={() => void handleApply("apply")}
              className="rounded-lg bg-accent px-3 py-1.5 text-ui-caption font-medium text-white hover:opacity-90 disabled:opacity-50"
            >
              应用权重微调
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => void handleApply("reset")}
              className="rounded-lg border border-line bg-surface px-3 py-1.5 text-ui-caption font-medium text-ink-2 hover:text-ink disabled:opacity-50"
            >
              恢复默认权重
            </button>
          </div>
        </div>
        {message && <p className="rounded-lg bg-bg-sunk px-3 py-2 text-ui-caption-lg text-ink-2">{message}</p>}

        <div className="overflow-x-auto rounded-lg border border-line-soft">
          <table className="w-full min-w-[580px] text-left text-ui-caption-lg">
            <thead className="border-b border-line-soft bg-bg-sunk/60 text-ui-caption text-ink-3">
              <tr>
                <th className="px-3 py-2 font-medium">专题</th>
                <th className="px-2 py-2 text-right font-medium">正 / 负反馈</th>
                <th className="px-2 py-2 text-right font-medium">好评率</th>
                <th className="px-2 py-2 text-right font-medium">当前权重</th>
                <th className="px-2 py-2 text-right font-medium">建议调整</th>
                <th className="px-3 py-2 text-right font-medium">建议权重</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line-soft">
              {report.topicSuggestions.map((t) => (
                <tr key={t.slug}>
                  <td className="px-3 py-1.5 font-medium text-ink">{t.label}</td>
                  <td className="num px-2 py-1.5 text-right text-ink-2">{t.positive} / {t.negative}</td>
                  <td className="num px-2 py-1.5 text-right text-ink-2">{t.total > 0 ? `${Math.round(t.positiveRate * 100)}%` : "—"}</td>
                  <td className="num px-2 py-1.5 text-right text-ink">{t.currentWeight}</td>
                  <td className={`num px-2 py-1.5 text-right font-medium ${t.suggestedDelta > 0 ? "text-emerald-700 dark:text-emerald-400" : t.suggestedDelta < 0 ? "text-rose-700 dark:text-rose-400" : "text-ink-4"}`}>
                    {t.suggestedDelta > 0 ? `+${t.suggestedDelta}` : t.suggestedDelta}
                  </td>
                  <td className="num px-3 py-1.5 text-right font-semibold text-ink">{t.suggestedWeight}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        </section>
      </div>

      <section className="card mb-6 space-y-3 p-4 lg:p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-ui-body-plus font-semibold text-ink">自定义关注词与偏好微调历史</h2>
            <p className="mt-0.5 text-ui-caption-lg text-ink-3">
              逗号分隔填写你想额外重点追踪的术语或物种词，与收藏解析微调共用同一套可回滚快照。
            </p>
          </div>
          <div className="flex gap-2">
            <button
              type="button"
              disabled={busy}
              onClick={() => void saveCustomPrefs()}
              className="rounded-lg bg-ink px-3 py-1.5 text-ui-caption font-medium text-bg hover:opacity-90 disabled:opacity-50"
            >
              保存并重算
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => void rollbackHistory()}
              className="rounded-lg border border-line px-3 py-1.5 text-ui-caption text-ink-2 hover:text-ink disabled:opacity-50"
            >
              回滚上次微调
            </button>
          </div>
        </div>
        <div className="grid gap-3 md:grid-cols-2">
          <div>
            <label className="text-ui-caption font-medium text-ink-3">自定义关注关键词</label>
            <input
              type="text"
              value={customKwText}
              onChange={(e) => setCustomKwText(e.target.value)}
              placeholder="例如：spatial atlas, dosage compensation, LORe"
              className="mt-1 w-full rounded-lg border border-line bg-bg px-2.5 py-1.5 text-ui-caption-lg text-ink placeholder:text-ink-4"
            />
          </div>
          <div>
            <label className="text-ui-caption font-medium text-ink-3">自定义重点物种 / 类群词</label>
            <input
              type="text"
              value={customTaxaText}
              onChange={(e) => setCustomTaxaText(e.target.value)}
              placeholder="例如：coho salmon, tilapia, sea bream"
              className="mt-1 w-full rounded-lg border border-line bg-bg px-2.5 py-1.5 text-ui-caption-lg text-ink placeholder:text-ink-4"
            />
          </div>
        </div>
        {history.length > 0 && (
          <div className="border-t border-line-soft pt-2.5 text-ui-caption text-ink-3">
            <div className="mb-1 font-semibold">最近偏好变更记录</div>
            <ul className="space-y-1">
              {history.slice(0, 5).map((h) => (
                <li key={h.id}>
                  [{h.source}] {h.createdAt.slice(0, 16).replace("T", " ")} UTC · {h.note ?? `收藏 ${h.starredCount} 篇`} · 偏移项 {Object.keys(h.appliedDeltas).length}
                </li>
              ))}
            </ul>
          </div>
        )}
      </section>

      <section className="grid gap-5 lg:grid-cols-2">
        <div className="card space-y-3 p-4">
          <h2 className="text-ui-body-plus font-semibold text-ink">信源信噪比（SNR）</h2>
          {report.sourceSnr.length === 0 ? (
            <p className="py-4 text-center text-ui-label text-ink-3">暂无标注数据</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-ui-caption-lg">
                <thead className="border-b border-line-soft text-ui-caption text-ink-3">
                  <tr>
                    <th className="py-1.5 font-medium">信源</th>
                    <th className="px-2 py-1.5 text-right font-medium">正 / 负 / 中</th>
                    <th className="py-1.5 text-right font-medium">信噪比</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line-soft">
                  {report.sourceSnr.map((s) => (
                    <tr key={s.sourceId}>
                      <td className="py-1.5 text-ink">{s.sourceName}</td>
                      <td className="num px-2 py-1.5 text-right text-ink-2">{s.positive} / {s.negative} / {s.neutral}</td>
                      <td className="num py-1.5 text-right font-medium text-ink">{Math.round(s.snr * 100)}%</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>

        <div className="card space-y-3 p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-ui-body-plus font-semibold text-ink">近期阅读标注</h2>
            <div className="flex flex-wrap gap-1.5 text-ui-caption">
              {["all", "must_read", "useful", "neutral", "noise"].map((k) => {
                const active = filterLabel === k;
                const label = k === "all" ? "全部" : LABEL_META[k as FeedbackLabel].label;
                return (
                  <Link
                    key={k}
                    to={k === "all" ? "/calibration" : `/calibration?label=${k}`}
                    className={`rounded-full px-2 py-0.5 ${active ? "bg-ink text-bg" : "bg-bg-sunk text-ink-3 hover:text-ink"}`}
                  >
                    {label}
                  </Link>
                );
              })}
            </div>
          </div>

          {report.recentFeedback.length === 0 ? (
            <p className="py-4 text-center text-ui-label text-ink-3">
              暂无符合筛选条件的标注。在任意论文详情页底部的「阅读反馈与校准标注」栏即可一键打标。
            </p>
          ) : (
            <ul className="divide-y divide-line-soft text-ui-caption-lg">
              {report.recentFeedback.map((fb) => {
                const meta = LABEL_META[fb.label];
                return (
                  <li key={fb.articleId} className="space-y-1 py-2.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className={`rounded-full px-2 py-0.5 text-ui-caption font-medium ${meta.badge}`}>
                        {meta.label}
                      </span>
                      <span className="num text-ui-caption text-ink-4">
                        sci={fb.scientificScore ?? "—"} · rel={fb.relevanceScore ?? "—"}
                      </span>
                      <span className="text-ui-caption text-ink-4">{fb.sourceName}</span>
                    </div>
                    <Link to={`/items/${fb.articleId}`} className="block font-medium text-ink hover:text-accent">
                      {fb.title}
                    </Link>
                    {fb.note && <p className="text-ui-caption text-ink-3">{fb.note}</p>}
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </section>
    </div>
  );
}
