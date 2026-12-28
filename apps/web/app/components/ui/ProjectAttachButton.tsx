// Reusable cross-site "+ 归入项目" popover button connecting /hot, /starred, /labs, /my-research & /items/:id.
import { useEffect, useRef, useState } from "react";
import { Link } from "../../lib/link";

type ProjectChoice = { id: string; title: string; kind: string; status: string };
type ItemRole = "evidence" | "method" | "comparison" | "controversy" | "inspiration";

const ROLE_OPTIONS: Array<{ key: ItemRole; label: string }> = [
  { key: "evidence", label: "立项依据" },
  { key: "controversy", label: "争议空白" },
  { key: "method", label: "方法参考" },
  { key: "comparison", label: "对比数据" },
  { key: "inspiration", label: "跨界灵感" },
];

let cachedChoices: ProjectChoice[] | null = null;
let inflight: Promise<ProjectChoice[]> | null = null;

export function invalidateProjectChoicesCache(): void {
  cachedChoices = null;
  inflight = null;
}

async function loadChoices(): Promise<ProjectChoice[]> {
  if (cachedChoices) return cachedChoices;
  if (!inflight) {
    inflight = fetch("/api/site/evobio/workspace/projects", { headers: { Accept: "application/json" } })
      .then(async (res) => {
        if (!res.ok) return [] as ProjectChoice[];
        const json = (await res.json()) as { items?: ProjectChoice[] };
        const items = json.items ?? [];
        cachedChoices = items;
        return items;
      })
      .catch(() => [] as ProjectChoice[])
      .finally(() => {
        inflight = null;
      });
  }
  return inflight;
}

export function ProjectAttachButton({
  itemKey,
  itemKind = "paper",
  title,
  url,
  sourceName,
  defaultRole = "evidence",
  compact = true,
}: {
  itemKey: string;
  itemKind?: string;
  title: string;
  url?: string | null;
  sourceName?: string | null;
  defaultRole?: ItemRole;
  compact?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [choices, setChoices] = useState<ProjectChoice[]>(cachedChoices ?? []);
  const [selectedId, setSelectedId] = useState("");
  const [role, setRole] = useState<ItemRole>(defaultRole);
  const [takeaway, setTakeaway] = useState("");
  const [busy, setBusy] = useState(false);
  const [attached, setAttached] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const wrapRef = useRef<HTMLSpanElement>(null);

  useEffect(() => {
    if (!open) return;
    void loadChoices().then((list) => {
      setChoices(list);
      if (list.length > 0 && !selectedId) setSelectedId(list[0]!.id);
    });
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    const onDown = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) setOpen(false);
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener("mousedown", onDown);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("mousedown", onDown);
    };
  }, [open, selectedId]);

  const submit = async () => {
    if (!selectedId) return;
    setBusy(true);
    setMsg(null);
    try {
      const res = await fetch(`/api/site/evobio/workspace/projects/${encodeURIComponent(selectedId)}/items`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          itemKey,
          itemKind,
          title,
          url: url ?? null,
          sourceName: sourceName ?? null,
          role,
          takeaway: takeaway.trim() || null,
        }),
      });
      if (!res.ok) {
        setMsg(`归入失败（HTTP ${res.status}）`);
        return;
      }
      setAttached(true);
      setTakeaway("");
      setOpen(false);
    } catch {
      setMsg("网络异常，请重试");
    } finally {
      setBusy(false);
    }
  };

  return (
    <span ref={wrapRef} className="relative inline-flex">
      <button
        type="button"
        onClick={(e) => {
          e.preventDefault();
          e.stopPropagation();
          setOpen((v) => !v);
        }}
        className={`inline-flex shrink-0 items-center gap-1 rounded-full border transition-colors ${
          compact ? "px-2 py-0.5 text-[11px]" : "rounded-lg px-2.5 py-1 text-ui-caption"
        } font-medium ${
          attached
            ? "border-emerald-500/40 bg-emerald-500/15 text-emerald-700 dark:text-emerald-300"
            : "border-line bg-bg text-ink-3 hover:border-accent hover:text-accent"
        }`}
        title="归入我的研究项目或基金申报池"
      >
        {attached ? "✓ 已归入项目" : "+ 归入项目"}
      </button>

      {open && (
        <div
          onClick={(e) => e.stopPropagation()}
          className="absolute right-0 top-full z-40 mt-1.5 w-[280px] space-y-2.5 rounded-xl border border-line bg-surface p-3 text-left text-ui-caption shadow-xl"
        >
          <div className="flex items-center justify-between">
            <span className="font-semibold text-ink">归入项目 / 基金</span>
            <button type="button" onClick={() => setOpen(false)} className="text-ink-4 hover:text-ink">×</button>
          </div>
          {choices.length === 0 ? (
            <div className="space-y-2 py-1 text-ink-3">
              <p>还没有创建项目或基金池。</p>
              <Link to="/my-research?tab=projects" className="inline-block font-medium text-accent hover:underline">
                去「我的研究」新建 →
              </Link>
            </div>
          ) : (
            <>
              <select
                value={selectedId}
                onChange={(e) => setSelectedId(e.target.value)}
                className="w-full rounded-lg border border-line bg-bg px-2 py-1.5 text-ink"
              >
                {choices.map((c) => (
                  <option key={c.id} value={c.id}>{c.title}</option>
                ))}
              </select>
              <div className="flex flex-wrap gap-1">
                {ROLE_OPTIONS.map((opt) => (
                  <button
                    key={opt.key}
                    type="button"
                    onClick={() => setRole(opt.key)}
                    className={`rounded-full border px-2 py-0.5 text-[11px] transition-colors ${
                      role === opt.key
                        ? "border-accent bg-accent/15 font-medium text-accent"
                        : "border-line bg-bg text-ink-3 hover:text-ink"
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
              <input
                type="text"
                value={takeaway}
                onChange={(e) => setTakeaway(e.target.value)}
                placeholder="一句话：对本项目有什么用（选填）"
                className="w-full rounded-lg border border-line bg-bg px-2 py-1 text-ink placeholder:text-ink-4"
              />
              {msg && <p className="text-hot">{msg}</p>}
              <button
                type="button"
                disabled={busy || !selectedId}
                onClick={() => void submit()}
                className="w-full rounded-lg bg-accent px-3 py-1.5 font-medium text-white hover:opacity-90 disabled:opacity-50"
              >
                {busy ? "保存中..." : "确认归入"}
              </button>
            </>
          )}
        </div>
      )}
    </span>
  );
}
