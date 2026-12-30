// Collapsible Research Calendar & Deadlines Panel displayed above Top Picks (/).
// Live-syncs paper/grant deadlines from /my-research and supports custom reminders & inline rescheduling.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link } from "../../lib/link";
import { canSyncLocalServer } from "../../lib/local-state";
import { invalidatePageReuse } from "../../lib/page-reuse";
import type {
  CalendarEventItem,
  CalendarOverviewResponse,
  CalendarReminderCategory,
  CalendarReminderPriority,
} from "../../../../../modules/evobio/shared/types";

const CALENDAR_EXPANDED_KEY = "evobio:home-calendar-expanded:v1";
const WEEKDAYS = ["一", "二", "三", "四", "五", "六", "日"] as const;

const CATEGORY_META: Record<CalendarReminderCategory, { label: string; badgeCls: string; dotCls: string }> = {
  paper: {
    label: "论文/审稿",
    badgeCls: "border-indigo-400/40 bg-indigo-500/10 text-indigo-700 dark:text-indigo-300",
    dotCls: "bg-indigo-500",
  },
  grant: {
    label: "基金节点",
    badgeCls: "border-amber-400/45 bg-amber-500/10 text-amber-800 dark:text-amber-300",
    dotCls: "bg-amber-500",
  },
  meeting: {
    label: "组会/会议",
    badgeCls: "border-sky-400/40 bg-sky-500/10 text-sky-700 dark:text-sky-300",
    dotCls: "bg-sky-500",
  },
  experiment: {
    label: "实验/测序",
    badgeCls: "border-emerald-400/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300",
    dotCls: "bg-emerald-500",
  },
  reminder: {
    label: "待办提醒",
    badgeCls: "border-accent/35 bg-accent/10 text-accent",
    dotCls: "bg-accent",
  },
};

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

function shiftMonth(monthYm: string, delta: number): string {
  const m = /^(\d{4})-(\d{2})$/.exec(monthYm);
  if (!m) return monthYm;
  const dt = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1 + delta, 1));
  return `${dt.getUTCFullYear()}-${pad2(dt.getUTCMonth() + 1)}`;
}

function buildLocalMonthGrid(monthYm: string): Array<{ date: string; day: number; inMonth: boolean }> {
  const m = /^(\d{4})-(\d{2})$/.exec(monthYm);
  const year = m ? Number(m[1]) : new Date().getFullYear();
  const month = m ? Number(m[2]) : new Date().getMonth() + 1;
  const firstDow = new Date(Date.UTC(year, month - 1, 1)).getUTCDay();
  const offset = (firstDow + 6) % 7;
  const startUtc = Date.UTC(year, month - 1, 1 - offset);
  const cells: Array<{ date: string; day: number; inMonth: boolean }> = [];
  for (let i = 0; i < 42; i++) {
    const dt = new Date(startUtc + i * 86_400_000);
    const y = dt.getUTCFullYear();
    const mo = dt.getUTCMonth() + 1;
    const d = dt.getUTCDate();
    cells.push({
      date: `${y}-${pad2(mo)}-${pad2(d)}`,
      day: d,
      inMonth: y === year && mo === month,
    });
  }
  return cells;
}

function formatCountdown(daysLeft: number): { text: string; cls: string } {
  if (daysLeft < 0) {
    return {
      text: `已逾期 ${Math.abs(daysLeft)} 天`,
      cls: "border-rose-500/45 bg-rose-500/15 font-semibold text-rose-700 dark:text-rose-300",
    };
  }
  if (daysLeft === 0) {
    return {
      text: "今天截止",
      cls: "border-rose-500/45 bg-rose-500/15 font-semibold text-rose-700 dark:text-rose-300",
    };
  }
  if (daysLeft <= 3) {
    return {
      text: `剩 ${daysLeft} 天`,
      cls: "border-rose-400/45 bg-rose-500/12 font-semibold text-rose-700 dark:text-rose-300",
    };
  }
  if (daysLeft <= 14) {
    return {
      text: `剩 ${daysLeft} 天`,
      cls: "border-amber-400/45 bg-amber-500/12 font-medium text-amber-800 dark:text-amber-300",
    };
  }
  return {
    text: `${daysLeft} 天后`,
    cls: "border-line-soft bg-bg-sunk/70 text-ink-3",
  };
}

export function ResearchCalendarStrip() {
  const [data, setData] = useState<CalendarOverviewResponse | null>(null);
  const [expanded, setExpanded] = useState(false);
  const [viewMonth, setViewMonth] = useState<string>("");
  const [selectedDate, setSelectedDate] = useState<string | null>(null);
  const [listTab, setListTab] = useState<"upcoming" | "done">("upcoming");

  const [newTitle, setNewTitle] = useState("");
  const [newDate, setNewDate] = useState("");
  const [newCat, setNewCat] = useState<CalendarReminderCategory>("reminder");
  const [newPri, setNewPri] = useState<CalendarReminderPriority>("normal");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [editingProjId, setEditingProjId] = useState<string | null>(null);
  const [editingProjDate, setEditingProjDate] = useState("");
  const titleInputRef = useRef<HTMLInputElement>(null);

  const loadCalendar = useCallback(async () => {
    if (!canSyncLocalServer()) return;
    try {
      const res = await fetch("/api/site/evobio/calendar", { headers: { Accept: "application/json" } });
      if (!res.ok) return;
      const json = (await res.json()) as CalendarOverviewResponse;
      setData(json);
      setViewMonth((cur) => cur || json.month);
      setNewDate((cur) => cur || json.today);
    } catch {
      // Fail quietly on offline/static shells.
    }
  }, []);

  useEffect(() => {
    try {
      if (localStorage.getItem(CALENDAR_EXPANDED_KEY) === "1") setExpanded(true);
    } catch {
      // Ignore storage errors.
    }
    void loadCalendar();
  }, [loadCalendar]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const onSync = () => void loadCalendar();
    const onFocus = () => void loadCalendar();
    window.addEventListener("evobio:calendar-changed", onSync);
    window.addEventListener("focus", onFocus);
    return () => {
      window.removeEventListener("evobio:calendar-changed", onSync);
      window.removeEventListener("focus", onFocus);
    };
  }, [loadCalendar]);

  const toggleExpanded = useCallback((nextVal?: boolean) => {
    setExpanded((prev) => {
      const next = nextVal !== undefined ? nextVal : !prev;
      try {
        localStorage.setItem(CALENDAR_EXPANDED_KEY, next ? "1" : "0");
      } catch {
        // Ignore storage errors.
      }
      return next;
    });
  }, []);

  const activeMonth = viewMonth || data?.month || "";
  const gridCells = useMemo(() => (activeMonth ? buildLocalMonthGrid(activeMonth) : []), [activeMonth]);

  const eventsByDate = useMemo(() => {
    const map = new Map<string, CalendarEventItem[]>();
    for (const ev of data?.events ?? []) {
      const list = map.get(ev.dueDate) ?? [];
      list.push(ev);
      map.set(ev.dueDate, list);
    }
    return map;
  }, [data?.events]);

  const activeEvents = useMemo(
    () => (data?.events ?? []).filter((e) => !e.done),
    [data?.events],
  );
  const doneEvents = useMemo(
    () => (data?.events ?? []).filter((e) => e.done),
    [data?.events],
  );

  const displayedEvents = useMemo(() => {
    if (selectedDate) {
      return (data?.events ?? []).filter((e) => e.dueDate === selectedDate);
    }
    return listTab === "done" ? doneEvents : activeEvents;
  }, [data?.events, selectedDate, listTab, doneEvents, activeEvents]);

  const addReminder = async () => {
    if (!newTitle.trim() || !newDate.trim()) {
      setMsg("请填写提醒标题和日期。");
      return;
    }
    setBusy(true);
    setMsg(null);
    try {
      const res = await fetch("/api/site/evobio/calendar/reminders", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: newTitle.trim(),
          dueDate: newDate.trim(),
          category: newCat,
          priority: newPri,
        }),
      });
      const out = (await res.json()) as { ok: boolean; error?: string };
      if (!res.ok || !out.ok) {
        setMsg(out.error ?? `添加失败（HTTP ${res.status}）`);
        return;
      }
      setNewTitle("");
      await loadCalendar();
    } catch {
      setMsg("网络异常，请重试。");
    } finally {
      setBusy(false);
    }
  };

  const toggleReminderDone = async (ev: CalendarEventItem) => {
    if (ev.source !== "custom") return;
    setBusy(true);
    try {
      await fetch(`/api/site/evobio/calendar/reminders/${encodeURIComponent(ev.id)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ done: !ev.done }),
      });
      await loadCalendar();
    } finally {
      setBusy(false);
    }
  };

  const removeReminder = async (ev: CalendarEventItem) => {
    if (ev.source !== "custom") return;
    setBusy(true);
    try {
      await fetch(`/api/site/evobio/calendar/reminders/${encodeURIComponent(ev.id)}`, {
        method: "DELETE",
      });
      await loadCalendar();
    } finally {
      setBusy(false);
    }
  };

  const saveProjectDeadline = async (projectId: string) => {
    setBusy(true);
    setMsg(null);
    try {
      const res = await fetch(`/api/site/evobio/workspace/projects/${encodeURIComponent(projectId)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ deadline: editingProjDate.trim() || null }),
      });
      if (res.ok) {
        setEditingProjId(null);
        invalidatePageReuse("/my-research");
        await loadCalendar();
      } else {
        setMsg(`修改截止日期失败（HTTP ${res.status}）`);
      }
    } finally {
      setBusy(false);
    }
  };

  if (!data) return null;

  const topPills = activeEvents.slice(0, 2);
  const monthLabel = activeMonth ? `${activeMonth.slice(0, 4)}年${Number(activeMonth.slice(5, 7))}月` : "";

  return (
    <section
      aria-label="科研日历与节点提醒"
      className="card relative mb-2.5 overflow-hidden px-3.5 py-2 lg:px-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => toggleExpanded()}
            aria-expanded={expanded}
            className="inline-flex shrink-0 items-center gap-1.5 text-ui-body-sm font-semibold text-ink hover:text-accent"
          >
            <span aria-hidden="true">📅</span>
            <span>科研日历</span>
            <span className="mono text-ui-caption font-normal text-ink-4">{data.today.slice(5)}</span>
          </button>

          {!expanded && topPills.length > 0 ? (
            <div className="flex min-w-0 flex-1 items-center gap-1.5 overflow-x-auto">
              {topPills.map((ev) => {
                const cd = formatCountdown(ev.daysLeft);
                const inner = (
                  <>
                    <span className={`rounded-full border px-1.5 py-0 text-[10px] ${cd.cls}`}>{cd.text}</span>
                    <span className="max-w-[190px] truncate text-ink-2 sm:max-w-[260px]">{ev.title}</span>
                  </>
                );
                return ev.href ? (
                  <Link
                    key={ev.id}
                    to={ev.href}
                    className="inline-flex shrink-0 items-center gap-1.5 rounded-full border border-line-soft bg-bg-sunk/55 px-2 py-0.5 text-ui-caption transition-colors hover:border-accent"
                  >
                    {inner}
                  </Link>
                ) : (
                  <button
                    key={ev.id}
                    type="button"
                    onClick={() => toggleExpanded(true)}
                    className="inline-flex shrink-0 items-center gap-1.5 rounded-full border border-line-soft bg-bg-sunk/55 px-2 py-0.5 text-ui-caption transition-colors hover:border-accent"
                  >
                    {inner}
                  </button>
                );
              })}
              {activeEvents.length > 2 && (
                <button
                  type="button"
                  onClick={() => toggleExpanded(true)}
                  className="shrink-0 text-[11px] text-ink-4 hover:text-accent"
                >
                  +{activeEvents.length - 2} 项
                </button>
              )}
            </div>
          ) : !expanded ? (
            <span className="truncate text-ui-caption text-ink-4">
              近期暂无截止节点（工作台论文/基金设置截止时间后自动同步显示）
            </span>
          ) : null}
        </div>

        <div className="flex shrink-0 items-center gap-1.5 text-ui-caption">
          <button
            type="button"
            onClick={() => {
              toggleExpanded(true);
              setTimeout(() => titleInputRef.current?.focus(), 30);
            }}
            className="rounded-full border border-line bg-bg px-2.5 py-0.5 text-[11px] font-medium text-ink-2 transition-colors hover:border-accent hover:text-accent"
          >
            + 记提醒
          </button>
          <button
            type="button"
            onClick={() => toggleExpanded()}
            aria-expanded={expanded}
            className="rounded-full border border-line bg-surface px-2.5 py-0.5 text-[11px] font-medium text-ink-2 transition-colors hover:border-accent hover:text-accent"
          >
            {expanded ? "收起 ▴" : `月历 (${activeEvents.length}) ▾`}
          </button>
        </div>
      </div>

      {expanded && (
        <div className="mt-3 grid gap-4 border-t border-line-soft pt-3 lg:grid-cols-[268px_minmax(0,1fr)]">
          {/* Left: Compact interactive month grid */}
          <div className="rounded-xl border border-line-soft bg-bg-sunk/40 p-3 text-ui-caption">
            <div className="mb-2 flex items-center justify-between">
              <button
                type="button"
                onClick={() => setViewMonth((m) => shiftMonth(m || data.month, -1))}
                className="inline-flex size-7 items-center justify-center rounded-md border border-line bg-surface text-ink-2 hover:border-accent"
                aria-label="上个月"
              >
                ‹
              </button>
              <div className="flex items-center gap-1.5 font-semibold text-ink">
                <span>{monthLabel}</span>
                {(activeMonth !== data.month || selectedDate !== null) && (
                  <button
                    type="button"
                    onClick={() => {
                      setViewMonth(data.month);
                      setSelectedDate(null);
                      setNewDate(data.today);
                    }}
                    className="rounded bg-accent/15 px-1.5 py-0.5 text-[10px] font-medium text-accent hover:bg-accent/25"
                  >
                    回到今天
                  </button>
                )}
              </div>
              <button
                type="button"
                onClick={() => setViewMonth((m) => shiftMonth(m || data.month, 1))}
                className="inline-flex size-7 items-center justify-center rounded-md border border-line bg-surface text-ink-2 hover:border-accent"
                aria-label="下个月"
              >
                ›
              </button>
            </div>

            <div className="grid grid-cols-7 gap-1 text-center text-[11px] text-ink-4">
              {WEEKDAYS.map((w) => (
                <div key={w} className="py-0.5 font-medium">{w}</div>
              ))}
              {gridCells.map((cell) => {
                const dayEvents = eventsByDate.get(cell.date) ?? [];
                const isToday = cell.date === data.today;
                const isSelected = cell.date === selectedDate;
                return (
                  <button
                    key={cell.date}
                    type="button"
                    onClick={() => {
                      const nextSel = selectedDate === cell.date ? null : cell.date;
                      setSelectedDate(nextSel);
                      setNewDate(cell.date);
                    }}
                    className={`relative flex h-8 flex-col items-center justify-center rounded-lg text-[11.5px] transition-colors ${
                      isSelected
                        ? "bg-accent font-semibold text-white"
                        : isToday
                          ? "border border-accent/60 bg-accent/10 font-semibold text-accent"
                          : cell.inMonth
                            ? "text-ink hover:bg-surface"
                            : "text-ink-4/50 hover:bg-surface/60"
                    }`}
                    title={dayEvents.length > 0 ? `${cell.date}：${dayEvents.map((e) => e.title).join("；")}` : cell.date}
                  >
                    <span className="num leading-none">{cell.day}</span>
                    {dayEvents.length > 0 && (
                      <span className="mt-0.5 flex items-center gap-0.5">
                        {dayEvents.slice(0, 3).map((ev) => (
                          <span
                            key={ev.id}
                            className={`size-1.5 rounded-full ${
                              isSelected ? "bg-white" : ev.done ? "bg-slate-400" : CATEGORY_META[ev.category].dotCls
                            }`}
                          />
                        ))}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
            <div className="mt-2 flex flex-wrap items-center justify-between gap-1 text-[10.5px] text-ink-4">
              <span className="inline-flex items-center gap-1"><i className="size-1.5 rounded-full bg-indigo-500" />论文</span>
              <span className="inline-flex items-center gap-1"><i className="size-1.5 rounded-full bg-amber-500" />基金</span>
              <span className="inline-flex items-center gap-1"><i className="size-1.5 rounded-full bg-accent" />提醒</span>
              <Link to="/my-research" className="text-accent hover:underline">工作台 →</Link>
            </div>
          </div>

          {/* Right: Quick-add reminder + synced deadlines list */}
          <div className="flex min-w-0 flex-col justify-between space-y-2.5 text-ui-caption">
            <div className="space-y-2.5">
              <div className="flex flex-wrap items-center gap-1.5 rounded-xl border border-line-soft bg-bg-sunk/35 p-2">
                <input
                  ref={titleInputRef}
                  type="text"
                  value={newTitle}
                  maxLength={160}
                  onChange={(e) => setNewTitle(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      void addReminder();
                    }
                  }}
                  placeholder="新增提醒事项（如 组会汇报、审稿意见截止、送测样本）..."
                  className="min-w-[180px] flex-1 rounded-lg border border-line bg-surface px-2.5 py-1.5 text-ink placeholder:text-ink-4 focus:border-accent focus:outline-none"
                />
                <input
                  type="date"
                  value={newDate}
                  onChange={(e) => setNewDate(e.target.value)}
                  className="rounded-lg border border-line bg-surface px-2 py-1.5 text-ink focus:border-accent focus:outline-none"
                />
                <select
                  value={newCat}
                  onChange={(e) => setNewCat(e.target.value as CalendarReminderCategory)}
                  className="rounded-lg border border-line bg-surface px-2 py-1.5 text-ink"
                >
                  <option value="reminder">待办提醒</option>
                  <option value="paper">论文/审稿</option>
                  <option value="grant">基金节点</option>
                  <option value="meeting">组会/会议</option>
                  <option value="experiment">实验/测序</option>
                </select>
                <button
                  type="button"
                  onClick={() => setNewPri((p) => (p === "high" ? "normal" : "high"))}
                  className={`rounded-lg border px-2.5 py-1.5 font-medium transition-colors ${
                    newPri === "high"
                      ? "border-rose-400/50 bg-rose-500/15 text-rose-700 dark:text-rose-300"
                      : "border-line bg-surface text-ink-3"
                  }`}
                  title="标记为重要事项"
                >
                  {newPri === "high" ? "★ 重要" : "普通"}
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void addReminder()}
                  className="rounded-lg bg-accent px-3.5 py-1.5 font-medium text-white hover:opacity-90 disabled:opacity-50"
                >
                  添加
                </button>
              </div>

              {msg && <p className="text-hot">{msg}</p>}

              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => {
                      setSelectedDate(null);
                      setListTab("upcoming");
                    }}
                    className={`rounded-full px-2.5 py-0.5 text-[11px] font-medium ${
                      !selectedDate && listTab === "upcoming"
                        ? "bg-ink text-bg"
                        : "border border-line bg-surface text-ink-3 hover:text-ink"
                    }`}
                  >
                    近期与待办 ({activeEvents.length})
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setSelectedDate(null);
                      setListTab("done");
                    }}
                    className={`rounded-full px-2.5 py-0.5 text-[11px] font-medium ${
                      !selectedDate && listTab === "done"
                        ? "bg-ink text-bg"
                        : "border border-line bg-surface text-ink-3 hover:text-ink"
                    }`}
                  >
                    已完成 ({doneEvents.length})
                  </button>
                  {selectedDate && (
                    <span className="inline-flex items-center gap-1 rounded-full border border-accent bg-accent/15 px-2.5 py-0.5 text-[11px] font-medium text-accent">
                      📅 {selectedDate}
                      <button type="button" onClick={() => setSelectedDate(null)} className="ml-0.5 hover:opacity-75">×</button>
                    </span>
                  )}
                </div>
                <span className="text-[11px] text-ink-4">论文与基金截止日期随「我的研究」自动双向同步</span>
              </div>

              {displayedEvents.length === 0 ? (
                <div className="rounded-xl border border-dashed border-line px-4 py-6 text-center text-ink-4">
                  {selectedDate
                    ? `${selectedDate} 当天暂无事项，可在上方直接添加提醒。`
                    : "暂无待办事项或近期截止节点。在「我的研究」中为论文/基金填写截止日期会自动同步至此。"}
                </div>
              ) : (
                <ul className="max-h-[240px] space-y-1.5 overflow-y-auto pr-0.5">
                  {displayedEvents.map((ev) => {
                    const catMeta = CATEGORY_META[ev.category];
                    const cd = formatCountdown(ev.daysLeft);
                    const isEditingProj = ev.source === "project" && editingProjId === ev.projectId;
                    return (
                      <li
                        key={ev.id}
                        className={`flex flex-wrap items-center gap-2 rounded-lg border px-3 py-2 transition-colors ${
                          ev.done
                            ? "border-line-soft bg-bg-sunk/30 opacity-65"
                            : "border-line-soft bg-surface hover:border-line"
                        }`}
                      >
                        {ev.source === "custom" ? (
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => void toggleReminderDone(ev)}
                            className={`inline-flex size-5 shrink-0 items-center justify-center rounded border text-[11px] transition-colors ${
                              ev.done
                                ? "border-emerald-500 bg-emerald-500 text-white"
                                : "border-line-strong bg-bg hover:border-accent"
                            }`}
                            aria-label={ev.done ? "标为未完成" : "标为已完成"}
                          >
                            {ev.done ? "✓" : ""}
                          </button>
                        ) : (
                          <span
                            className="inline-flex size-5 shrink-0 items-center justify-center rounded bg-bg-sunk text-[11px] text-ink-3"
                            title="自动同步自我的研究工作台"
                          >
                            ⇄
                          </span>
                        )}

                        <span className={`shrink-0 rounded-full border px-2 py-0 text-[10.5px] font-medium ${catMeta.badgeCls}`}>
                          {ev.source === "project" ? (ev.category === "paper" ? "论文截止" : "基金节点") : catMeta.label}
                        </span>

                        {!ev.done && (
                          <span className={`shrink-0 rounded-full border px-2 py-0 text-[10.5px] ${cd.cls}`}>
                            {cd.text}
                          </span>
                        )}

                        <div className="min-w-0 flex-1">
                          {ev.href ? (
                            <Link
                              to={ev.href}
                              className={`font-medium hover:text-accent hover:underline ${ev.done ? "line-through text-ink-4" : "text-ink"}`}
                            >
                              {ev.title}
                            </Link>
                          ) : (
                            <span className={`font-medium ${ev.done ? "line-through text-ink-4" : "text-ink"}`}>
                              {ev.title}
                            </span>
                          )}
                          {ev.subtitle && (
                            <span className="ml-1.5 text-[11px] text-ink-4">({ev.subtitle})</span>
                          )}
                        </div>

                        {isEditingProj && ev.projectId ? (
                          <div className="flex items-center gap-1">
                            <input
                              type="date"
                              value={editingProjDate}
                              onChange={(e) => setEditingProjDate(e.target.value)}
                              className="rounded border border-line bg-bg px-1.5 py-0.5 text-[11px] text-ink"
                            />
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => void saveProjectDeadline(ev.projectId!)}
                              className="rounded bg-accent px-2 py-0.5 text-[11px] font-medium text-white"
                            >
                              保存
                            </button>
                            <button
                              type="button"
                              onClick={() => setEditingProjId(null)}
                              className="px-1 text-ink-4 hover:text-ink"
                            >
                              取消
                            </button>
                          </div>
                        ) : (
                          <div className="ml-auto flex shrink-0 items-center gap-2 text-[11px] text-ink-4">
                            <span className="mono">{ev.rawDateLabel}</span>
                            {ev.source === "project" && ev.projectId ? (
                              <button
                                type="button"
                                onClick={() => {
                                  setEditingProjId(ev.projectId);
                                  setEditingProjDate(ev.dueDate);
                                }}
                                className="rounded border border-line-soft px-1.5 py-0.5 text-[10.5px] text-ink-3 hover:border-accent hover:text-accent"
                                title="修改截止日期（同步更新工作台）"
                              >
                                改期
                              </button>
                            ) : (
                              <button
                                type="button"
                                disabled={busy}
                                onClick={() => void removeReminder(ev)}
                                className="px-1 text-ink-4 hover:text-hot"
                                aria-label="删除提醒"
                              >
                                ×
                              </button>
                            )}
                          </div>
                        )}
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
