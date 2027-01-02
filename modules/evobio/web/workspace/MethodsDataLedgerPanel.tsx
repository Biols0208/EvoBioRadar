import { useState } from "react";
import { tryCopyText } from "@aihot/web/lib/clipboard";
import { buildMethodsAndDataDraft } from "../../shared/workspace-math";
import type {
  ProjectRunbookEntry,
  ProjectRunbookKind,
  ResearchProjectSummary,
} from "../../shared/types";

export function MethodsDataLedgerPanel({
  project,
  onSave,
  onNotify,
}: {
  project: ResearchProjectSummary;
  onSave: (entries: ProjectRunbookEntry[]) => Promise<void>;
  onNotify: (msg: string) => void;
}) {
  const entries = project.runbookEntries ?? [];
  const [kind, setKind] = useState<ProjectRunbookKind>("software");
  const [name, setName] = useState("");
  const [verOrAcc, setVerOrAcc] = useState("");
  const [speciesOrStep, setSpeciesOrStep] = useState("");
  const [paramsOrMetrics, setParamsOrMetrics] = useState("");
  const [showDraft, setShowDraft] = useState(false);
  const [busy, setBusy] = useState(false);

  const persist = async (next: ProjectRunbookEntry[]) => {
    setBusy(true);
    try {
      await onSave(next);
    } finally {
      setBusy(false);
    }
  };

  const addEntry = async () => {
    const clean = name.trim();
    if (!clean) return;
    await persist([
      ...entries,
      {
        id: `rb-${Date.now().toString(36)}`,
        kind,
        name: clean.slice(0, 140),
        versionOrAccession: verOrAcc.trim() || null,
        speciesOrStep: speciesOrStep.trim() || null,
        paramsOrMetrics: paramsOrMetrics.trim() || null,
      },
    ]);
    setName("");
    setVerOrAcc("");
    setSpeciesOrStep("");
    setParamsOrMetrics("");
  };

  const software = entries.filter((e) => e.kind === "software");
  const datasets = entries.filter((e) => e.kind === "dataset");
  const draft = buildMethodsAndDataDraft(project, entries);

  return (
    <section className="space-y-4 text-ui-caption">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="text-ui-body-sm font-semibold text-ink">生信软件参数与样本数据台账（0 Token）</h3>
          <p className="text-[11px] text-ink-4">统一留存软件版本、关键命令参数与测序/参考基因组 Accession，写 Methods 时一键生成中英双语段落。</p>
        </div>
        <button
          type="button"
          onClick={() => setShowDraft((v) => !v)}
          className="rounded-md border border-accent/40 bg-accent/10 px-3 py-1 font-medium text-accent hover:bg-accent/15"
        >
          {showDraft ? "收起声明草稿" : "生成双语 Methods & Data 声明"}
        </button>
      </div>

      {showDraft && (
        <div className="grid gap-3 rounded-xl border border-line bg-bg-sunk/40 p-3 md:grid-cols-2">
          <div className="space-y-1.5">
            <div className="flex items-center justify-between font-semibold text-ink-2">
              <span>English (SCI Submission)</span>
              <button
                type="button"
                onClick={() => void tryCopyText(draft.english).then((ok) => onNotify(ok ? "已复制英文 Methods & Data Availability。" : "复制失败。"))}
                className="text-accent hover:underline"
              >
                复制英文
              </button>
            </div>
            <pre className="whitespace-pre-wrap rounded-lg border border-line-soft bg-surface p-2.5 text-[11px] leading-relaxed text-ink-2">
              {draft.english}
            </pre>
          </div>
          <div className="space-y-1.5">
            <div className="flex items-center justify-between font-semibold text-ink-2">
              <span>中文（基金 / 学位论文）</span>
              <button
                type="button"
                onClick={() => void tryCopyText(draft.chinese).then((ok) => onNotify(ok ? "已复制中文材料方法与数据声明。" : "复制失败。"))}
                className="text-accent hover:underline"
              >
                复制中文
              </button>
            </div>
            <pre className="whitespace-pre-wrap rounded-lg border border-line-soft bg-surface p-2.5 text-[11px] leading-relaxed text-ink-2">
              {draft.chinese}
            </pre>
          </div>
        </div>
      )}

      {/* Add form */}
      <div className="grid gap-2 rounded-lg border border-line-soft bg-bg-sunk/30 p-3 sm:grid-cols-2 lg:grid-cols-[auto_1fr_1fr_1fr]">
        <select
          value={kind}
          onChange={(e) => setKind(e.target.value as ProjectRunbookKind)}
          className="rounded-md border border-line bg-surface px-2 py-1 text-ink-2"
        >
          <option value="software">生信软件/参数</option>
          <option value="dataset">样本/数据集</option>
        </select>
        <input
          type="text"
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder={kind === "software" ? "软件名*（如 hifiasm）" : "样本/数据集名*（如 虹鳟雄鱼 HiFi）"}
          className="rounded-md border border-line bg-surface px-2.5 py-1 text-ink"
        />
        <input
          type="text"
          value={verOrAcc}
          onChange={(e) => setVerOrAcc(e.target.value)}
          placeholder={kind === "software" ? "版本号（如 0.19.8）" : "Accession（如 PRJNA / GCA_ / CRA）"}
          className="rounded-md border border-line bg-surface px-2.5 py-1 text-ink"
        />
        <input
          type="text"
          value={speciesOrStep}
          onChange={(e) => setSpeciesOrStep(e.target.value)}
          placeholder={kind === "software" ? "分析环节（如 单倍型组装）" : "物种与数据类型（如 O. mykiss Hi-C）"}
          className="rounded-md border border-line bg-surface px-2.5 py-1 text-ink"
        />
        <input
          type="text"
          value={paramsOrMetrics}
          onChange={(e) => setParamsOrMetrics(e.target.value)}
          placeholder={kind === "software" ? "关键参数/命令（如 --h1 --h2 -t 64）" : "质控指标（如 N50=42Mb, BUSCO=98.6%）"}
          className="mono rounded-md border border-line bg-surface px-2.5 py-1 text-ink sm:col-span-2 lg:col-span-3"
        />
        <button
          type="button"
          disabled={busy || !name.trim()}
          onClick={() => void addEntry()}
          className="rounded-md bg-ink px-3 py-1 font-medium text-bg hover:opacity-90 disabled:opacity-50"
        >
          + 记录到台账
        </button>
      </div>

      <div className="grid gap-3 md:grid-cols-2">
        <div className="min-w-0 space-y-1.5 rounded-lg border border-line-soft bg-surface p-3">
          <div className="font-semibold text-ink-2">核心软件与参数（{software.length}）</div>
          {software.length === 0 ? (
            <p className="text-ink-4">暂无记录。</p>
          ) : (
            <ul className="space-y-1.5">
              {software.map((s) => (
                <li key={s.id} className="space-y-0.5 border-b border-line-soft pb-1.5 last:border-b-0 last:pb-0">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-medium text-ink">
                      {s.name} {s.versionOrAccession && <span className="mono text-[11px] text-ink-4">v{s.versionOrAccession.replace(/^v/i, "")}</span>}
                    </span>
                    <button type="button" onClick={() => void persist(entries.filter((x) => x.id !== s.id))} className="text-ink-4 hover:text-hot">移除</button>
                  </div>
                  {s.speciesOrStep && <div className="text-[11px] text-ink-3">环节：{s.speciesOrStep}</div>}
                  {s.paramsOrMetrics && <code className="mono block overflow-x-auto break-all rounded bg-bg-sunk px-1.5 py-0.5 text-[11px] text-ink-2">{s.paramsOrMetrics}</code>}
                </li>
              ))}
            </ul>
          )}
        </div>

        <div className="min-w-0 space-y-1.5 rounded-lg border border-line-soft bg-surface p-3">
          <div className="font-semibold text-ink-2">样本与公共数据 Accession（{datasets.length}）</div>
          {datasets.length === 0 ? (
            <p className="text-ink-4">暂无记录。</p>
          ) : (
            <ul className="space-y-1.5">
              {datasets.map((d) => (
                <li key={d.id} className="space-y-0.5 border-b border-line-soft pb-1.5 last:border-b-0 last:pb-0">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-medium text-ink">
                      {d.name} {d.versionOrAccession && <span className="mono text-[11px] text-accent">{d.versionOrAccession}</span>}
                    </span>
                    <button type="button" onClick={() => void persist(entries.filter((x) => x.id !== d.id))} className="text-ink-4 hover:text-hot">移除</button>
                  </div>
                  {d.speciesOrStep && <div className="text-[11px] text-ink-3">{d.speciesOrStep}</div>}
                  {d.paramsOrMetrics && <div className="num break-words text-[11px] text-ink-2">QC：{d.paramsOrMetrics}</div>}
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
    </section>
  );
}
