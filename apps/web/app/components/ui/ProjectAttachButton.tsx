// Reusable cross-site "+ 归入项目" popover button with global membership hydration & removal.
import { useEffect, useRef, useState } from "react";
import { Link } from "../../lib/link";
import { invalidatePageReuse } from "../../lib/page-reuse";

type ProjectChoice = { id: string; title: string; kind: string; status: string };
type ItemRole = "evidence" | "method" | "comparison" | "controversy" | "inspiration";
type MembershipEntry = {
  itemId: string;
  projectId: string;
  projectTitle: string;
  role: ItemRole;
};

const ROLE_OPTIONS: Array<{ key: ItemRole; label: string }> = [
  { key: "evidence", label: "立项依据" },
  { key: "controversy", label: "争议空白" },
  { key: "method", label: "方法参考" },
  { key: "comparison", label: "对比数据" },
  { key: "inspiration", label: "跨界灵感" },
];

const ROLE_LABEL: Record<ItemRole, string> = {
  evidence: "立项依据",
  controversy: "争议空白",
  method: "方法参考",
  comparison: "对比数据",
  inspiration: "跨界灵感",
};

let cachedProjects: ProjectChoice[] | null = null;
let cachedMemberships: Record<string, MembershipEntry[]> = {};
let hydrated = false;
let inflight: Promise<void> | null = null;
const storeListeners = new Set<() => void>();

function emitStore() {
  for (const cb of storeListeners) cb();
}

async function fetchMemberships(force = false): Promise<void> {
  if (hydrated && !force) return;
  if (inflight && !force) return inflight;
  const run = fetch("/api/site/evobio/workspace/project-memberships", {
    headers: { Accept: "application/json" },
  })
    .then(async (res) => {
      if (!res.ok) return;
      const json = (await res.json()) as {
        projects?: ProjectChoice[];
        memberships?: Record<string, MembershipEntry[]>;
      };
      cachedProjects = json.projects ?? [];
      cachedMemberships = json.memberships ?? {};
      hydrated = true;
      emitStore();
    })
    .catch(() => {})
    .finally(() => {
      if (inflight === run) inflight = null;
    });
  inflight = run;
  return run;
}

export function invalidateProjectChoicesCache(): void {
  cachedProjects = null;
  hydrated = false;
  void fetchMemberships(true);
}

export function ProjectAttachButton({
  itemKey,
  itemKind = "paper",
  title,
  url,
  sourceName,
  defaultRole = "evidence",
  compact = true,
  ultraCompact = false,
  placement = "bottom",
  align = "right",
}: {
  itemKey: string;
  itemKind?: string;
  title: string;
  url?: string | null;
  sourceName?: string | null;
  defaultRole?: ItemRole;
  compact?: boolean;
  ultraCompact?: boolean;
  placement?: "bottom" | "top";
  align?: "left" | "right";
}) {
  const [open, setOpen] = useState(false);
  const [, setTick] = useState(0);
  const [selectedId, setSelectedId] = useState("");
  const [role, setRole] = useState<ItemRole>(defaultRole);
  const [takeaway, setTakeaway] = useState("");
  const [busy, setBusy] = useState(false);
  const [removingId, setRemovingId] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const wrapRef = useRef<HTMLSpanElement>(null);

  useEffect(() => {
    const onChange = () => setTick((n) => n + 1);
    storeListeners.add(onChange);
    if (!hydrated) void fetchMemberships(false);
    return () => {
      storeListeners.delete(onChange);
    };
  }, []);

  const choices = cachedProjects ?? [];
  const memberships = cachedMemberships[itemKey] ?? [];
  const joinedProjectIds = new Set(memberships.map((m) => m.projectId));
  const availableChoices = choices.filter((c) => !joinedProjectIds.has(c.id));

  useEffect(() => {
    if (!open) return;
    if (!hydrated) void fetchMemberships(false);
    const preferred = availableChoices[0]?.id ?? choices[0]?.id ?? "";
    if (!selectedId || (joinedProjectIds.has(selectedId) && availableChoices.length > 0)) {
      setSelectedId(preferred);
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    const onDown = (e: MouseEvent | TouchEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) setOpen(false);
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener("mousedown", onDown);
    window.addEventListener("touchstart", onDown, { passive: true });
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("touchstart", onDown);
    };
  }, [open, choices.length, memberships.length]);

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
      const json = (await res.json()) as { id?: string };
      const projectTitle = choices.find((c) => c.id === selectedId)?.title ?? "项目";
      const prev = cachedMemberships[itemKey] ?? [];
      const filtered = prev.filter((m) => m.projectId !== selectedId);
      cachedMemberships[itemKey] = [
        { itemId: json.id ?? `${selectedId}:${itemKey}`, projectId: selectedId, projectTitle, role },
        ...filtered,
      ];
      emitStore();
      invalidatePageReuse(["/my-research", "/starred"]);
      setTakeaway("");
      setOpen(false);
    } catch {
      setMsg("网络异常，请重试");
    } finally {
      setBusy(false);
    }
  };

  const removeMembership = async (entry: MembershipEntry) => {
    setRemovingId(entry.itemId);
    setMsg(null);
    try {
      const res = await fetch(`/api/site/evobio/workspace/items/${encodeURIComponent(entry.itemId)}`, {
        method: "DELETE",
      });
      if (!res.ok) {
        setMsg(`移出失败（HTTP ${res.status}）`);
        return;
      }
      cachedMemberships[itemKey] = (cachedMemberships[itemKey] ?? []).filter((m) => m.itemId !== entry.itemId);
      emitStore();
      invalidatePageReuse(["/my-research", "/starred"]);
    } catch {
      setMsg("网络异常，请重试");
    } finally {
      setRemovingId(null);
    }
  };

  const attached = memberships.length > 0;
  const firstProj = memberships[0]?.projectTitle ?? "";
  const extraCount = memberships.length - 1;
  const buttonText = attached
    ? (ultraCompact
        ? `✓ ${memberships.length}`
        : `✓ ${firstProj}${extraCount > 0 ? ` +${extraCount}` : ""}`)
    : (ultraCompact ? "+ 项目" : "+ 归入项目");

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
          ultraCompact
            ? "px-1.5 py-0.5 text-[10px]"
            : compact
              ? "px-2 py-0.5 text-[11px]"
              : "rounded-lg px-2.5 py-1 text-ui-caption"
        } font-medium ${
          attached
            ? "border-emerald-500/40 bg-emerald-500/15 text-emerald-700 dark:text-emerald-300"
            : "border-line bg-bg text-ink-3 hover:border-accent hover:text-accent"
        }`}
        title={attached ? `已归入：${memberships.map((m) => m.projectTitle).join("、")}（点击管理）` : "归入我的研究项目或基金申报池"}
      >
        <span className={attached && compact ? "max-w-[100px] truncate" : ""}>{buttonText}</span>
      </button>

      {open && (
        <>
          <div
            aria-hidden="true"
            onClick={(e) => {
              e.preventDefault();
              e.stopPropagation();
              setOpen(false);
            }}
            className="fixed inset-0 z-[55] bg-black/35 sm:hidden"
          />
          <div
            onClick={(e) => {
              e.preventDefault();
              e.stopPropagation();
            }}
            className={`fixed inset-x-3 bottom-[max(16px,env(safe-area-inset-bottom))] z-[60] max-h-[78dvh] space-y-2.5 overflow-y-auto rounded-2xl border border-line bg-surface p-3.5 text-left text-ui-caption shadow-2xl sm:absolute sm:inset-x-auto ${align === "left" ? "sm:left-0 sm:right-auto" : "sm:right-0 sm:left-auto"} ${placement === "top" ? "sm:bottom-full sm:top-auto sm:mb-1.5" : "sm:bottom-auto sm:top-full sm:mt-1.5"} sm:z-50 sm:max-h-none sm:w-[290px] sm:max-w-[calc(100vw-2rem)] sm:rounded-xl sm:p-3 sm:shadow-xl`}
          >
            <div className="flex items-center justify-between">
              <span className="font-semibold text-ink">归入项目 / 基金</span>
              <button
                type="button"
                onClick={() => setOpen(false)}
                className="inline-flex size-7 items-center justify-center rounded-full text-ui-body text-ink-4 hover:bg-bg-sunk hover:text-ink"
                aria-label="关闭"
              >
                ×
              </button>
            </div>

          {memberships.length > 0 && (
            <div className="space-y-1.5 rounded-lg border border-emerald-500/25 bg-emerald-500/[0.06] p-2">
              <div className="text-[10px] font-semibold text-emerald-700 dark:text-emerald-300">已归入项目</div>
              <ul className="space-y-1">
                {memberships.map((m) => (
                  <li key={m.itemId} className="flex items-center justify-between gap-2 text-[11px]">
                    <span className="min-w-0 truncate text-ink">
                      {m.projectTitle}
                      <span className="ml-1 text-[10px] text-ink-4">· {ROLE_LABEL[m.role] ?? m.role}</span>
                    </span>
                    <button
                      type="button"
                      disabled={removingId === m.itemId}
                      onClick={() => void removeMembership(m)}
                      className="shrink-0 text-ink-4 hover:text-hot disabled:opacity-50"
                    >
                      {removingId === m.itemId ? "移出中" : "移出"}
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          )}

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
                className="w-full min-w-0 max-w-full rounded-lg border border-line bg-bg px-2 py-1.5 text-ink"
              >
                {choices.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.title}{joinedProjectIds.has(c.id) ? "（已归入·可更新角色）" : ""}
                  </option>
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
                className="w-full rounded-lg bg-accent px-3 py-2 font-medium text-white hover:opacity-90 disabled:opacity-50 sm:py-1.5"
              >
                {busy ? "保存中..." : (joinedProjectIds.has(selectedId) ? "更新角色/要点" : "确认归入")}
              </button>
            </>
          )}
          </div>
        </>
      )}
    </span>
  );
}
