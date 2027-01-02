// Pure calendar date normalization, countdown calculation, event merging, and month grid builder.
import type {
  CalendarEventItem,
  CalendarReminderCategory,
  CalendarReminderPriority,
  ResearchProjectKind,
  ResearchProjectStatus,
} from "../shared/types.ts";

const DONE_PROJECT_STATUSES = new Set<string>(["published", "completed", "funded", "shelved"]);

function isPaperKind(kind: ResearchProjectKind | string): boolean {
  return kind === "paper" || kind === "manuscript" || kind === "review_paper" || kind === "thesis";
}

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

export function normalizeReminderCategory(raw: string | null | undefined): CalendarReminderCategory {
  if (raw === "paper" || raw === "grant" || raw === "meeting" || raw === "experiment" || raw === "reminder") {
    return raw;
  }
  return "reminder";
}

export function normalizeReminderPriority(raw: string | null | undefined): CalendarReminderPriority {
  return raw === "high" ? "high" : "normal";
}

/**
 * Normalizes flexible date strings ("2027-03-15", "2027/3/5", "2027.03.15", "2028-12", "2028/12")
 * into canonical YYYY-MM-DD (using month-end day for YYYY-MM inputs).
 */
export function normalizeCalendarDate(raw: string | null | undefined): { dueDate: string; rawLabel: string } | null {
  if (!raw || typeof raw !== "string") return null;
  const s = raw.trim();
  if (!s) return null;

  const fullMatch = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?:[T\s].*)?$/.exec(s);
  if (fullMatch) {
    const y = Number(fullMatch[1]);
    const m = Number(fullMatch[2]);
    const d = Number(fullMatch[3]);
    if (y < 2000 || y > 2100 || m < 1 || m > 12 || d < 1 || d > 31) return null;
    const dt = new Date(Date.UTC(y, m - 1, d));
    if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) return null;
    const dueDate = `${y}-${pad2(m)}-${pad2(d)}`;
    return { dueDate, rawLabel: dueDate };
  }

  const ymMatch = /^(\d{4})[-/.](\d{1,2})$/.exec(s);
  if (ymMatch) {
    const y = Number(ymMatch[1]);
    const m = Number(ymMatch[2]);
    if (y < 2000 || y > 2100 || m < 1 || m > 12) return null;
    const lastDay = new Date(Date.UTC(y, m, 0)).getUTCDate();
    return { dueDate: `${y}-${pad2(m)}-${pad2(lastDay)}`, rawLabel: `${y}-${pad2(m)}` };
  }

  return null;
}

/** Exact UTC calendar-day difference: positive = days remaining, 0 = today, negative = overdue. */
export function computeDaysLeft(dueDate: string, today: string): number {
  const a = normalizeCalendarDate(dueDate);
  const b = normalizeCalendarDate(today);
  if (!a || !b) return 0;
  const [y1, m1, d1] = a.dueDate.split("-").map(Number) as [number, number, number];
  const [y0, m0, d0] = b.dueDate.split("-").map(Number) as [number, number, number];
  return Math.round((Date.UTC(y1, m1 - 1, d1) - Date.UTC(y0, m0 - 1, d0)) / 86_400_000);
}

export interface CalendarProjectInput {
  id: string;
  title: string;
  kind: ResearchProjectKind;
  status: ResearchProjectStatus;
  deadline: string | null;
  targetVenue?: string | null;
  currentVersion?: string | null;
  archivedAt?: string | null;
  milestones?: ReadonlyArray<{
    id: string;
    title: string;
    dueDate?: string | null;
    done?: boolean;
    category?: string | null;
    note?: string | null;
  }>;
}

export interface CalendarReminderInput {
  id: string;
  title: string;
  dueDate: string;
  category: string;
  priority: string;
  projectId: string | null;
  note: string | null;
  done: boolean;
}

export function mergeCalendarEvents(input: {
  today: string;
  projects: readonly CalendarProjectInput[];
  reminders: readonly CalendarReminderInput[];
}): CalendarEventItem[] {
  const events: CalendarEventItem[] = [];

  for (const p of input.projects) {
    if (p.archivedAt) continue;
    const parsed = normalizeCalendarDate(p.deadline);
    if (!parsed) continue;
    const daysLeft = computeDaysLeft(parsed.dueDate, input.today);
    const done = DONE_PROJECT_STATUSES.has(p.status);
    const subtitleParts = [p.targetVenue?.trim(), p.currentVersion?.trim()].filter(Boolean);
    events.push({
      id: `proj:${p.id}`,
      source: "project",
      title: p.title,
      dueDate: parsed.dueDate,
      rawDateLabel: parsed.rawLabel,
      daysLeft,
      category: isPaperKind(p.kind) ? "paper" : "grant",
      priority: !done && daysLeft <= 7 ? "high" : "normal",
      done,
      projectId: p.id,
      projectKind: p.kind,
      projectStatus: p.status,
      subtitle: subtitleParts.length > 0 ? subtitleParts.join(" · ") : null,
      note: null,
      href: `/my-research?project=${encodeURIComponent(p.id)}`,
    });

    for (const m of p.milestones ?? []) {
      const mDate = normalizeCalendarDate(m.dueDate);
      if (!mDate) continue;
      const mDaysLeft = computeDaysLeft(mDate.dueDate, input.today);
      const mDone = Boolean(m.done);
      events.push({
        id: `ms:${p.id}:${m.id}`,
        source: "project",
        title: m.title,
        dueDate: mDate.dueDate,
        rawDateLabel: mDate.rawLabel,
        daysLeft: mDaysLeft,
        category: m.category === "experiment" ? "experiment" : isPaperKind(p.kind) ? "paper" : "grant",
        priority: !mDone && mDaysLeft <= 7 ? "high" : "normal",
        done: mDone,
        projectId: p.id,
        projectKind: p.kind,
        projectStatus: p.status,
        subtitle: p.title,
        note: m.note ?? null,
        href: `/my-research?project=${encodeURIComponent(p.id)}`,
      });
    }
  }

  for (const r of input.reminders) {
    const parsed = normalizeCalendarDate(r.dueDate);
    if (!parsed) continue;
    const daysLeft = computeDaysLeft(parsed.dueDate, input.today);
    events.push({
      id: r.id,
      source: "custom",
      title: r.title,
      dueDate: parsed.dueDate,
      rawDateLabel: parsed.rawLabel,
      daysLeft,
      category: normalizeReminderCategory(r.category),
      priority: normalizeReminderPriority(r.priority),
      done: Boolean(r.done),
      projectId: r.projectId ?? null,
      subtitle: null,
      note: r.note ?? null,
      href: r.projectId ? `/my-research?project=${encodeURIComponent(r.projectId)}` : null,
    });
  }

  events.sort((a, b) => {
    if (a.done !== b.done) return a.done ? 1 : -1;
    if (!a.done) {
      if (a.dueDate !== b.dueDate) return a.dueDate.localeCompare(b.dueDate);
      if (a.priority !== b.priority) return a.priority === "high" ? -1 : 1;
      return a.title.localeCompare(b.title);
    }
    return b.dueDate.localeCompare(a.dueDate);
  });

  return events;
}

/** Builds a Monday-first 42-cell (6×7) grid for a YYYY-MM month. */
export function buildMonthCalendarGrid(monthYm: string): Array<{ date: string; dayOfMonth: number; inMonth: boolean }> {
  const m = /^(\d{4})-(\d{2})$/.exec(monthYm.trim());
  const year = m ? Number(m[1]) : new Date().getUTCFullYear();
  const month = m ? Number(m[2]) : new Date().getUTCMonth() + 1;
  const firstDow = new Date(Date.UTC(year, month - 1, 1)).getUTCDay(); // 0=Sun..6=Sat
  const offset = (firstDow + 6) % 7; // Monday=0..Sunday=6
  const startUtc = Date.UTC(year, month - 1, 1 - offset);

  const cells: Array<{ date: string; dayOfMonth: number; inMonth: boolean }> = [];
  for (let i = 0; i < 42; i++) {
    const dt = new Date(startUtc + i * 86_400_000);
    const y = dt.getUTCFullYear();
    const mo = dt.getUTCMonth() + 1;
    const d = dt.getUTCDate();
    cells.push({
      date: `${y}-${pad2(mo)}-${pad2(d)}`,
      dayOfMonth: d,
      inMonth: y === year && mo === month,
    });
  }
  return cells;
}
