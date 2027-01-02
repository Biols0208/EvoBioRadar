// Local PostgreSQL + atomic JSON mirror persistence for EvoBioRadar V9.0 research workspace.
import { readFile } from "node:fs/promises";
import path from "node:path";
import { config } from "@aihot/backend/config";
import { sql } from "@aihot/backend/db";
import { beijingDate } from "@aihot/contracts/time";
import type {
  CalendarOverviewResponse,
  CalendarReminderCategory,
  CalendarReminderPriority,
  ProjectEnrichedMatrixRow,
  ProjectItemRole,
  ProjectLiveRadarResponse,
  ProjectMembershipEntry,
  ProjectMembershipsResponse,
  ProjectMilestoneItem,
  ProjectRadarConfig,
  ProjectReviewCommentItem,
  ProjectRunbookEntry,
  ProjectSavedThinkEntry,
  ProjectStageEntry,
  ResearchNoteItem,
  ResearchNoteType,
  ResearchProjectItem,
  ResearchProjectKind,
  ResearchProjectStatus,
  ResearchProjectSummary,
  SyncedAnnotationItem,
  TrendRollingCounts,
  TrendStatus,
  WorkspaceOverviewResponse,
} from "../shared/types.ts";
import { atomicWriteText, createSerializedTask } from "./atomic-file.ts";
import {
  mergeCalendarEvents,
  normalizeCalendarDate,
  normalizeReminderCategory,
  normalizeReminderPriority,
  type CalendarReminderInput,
} from "./calendar-math.ts";
import { dedupeSyncedAnnotations } from "./topics-math.ts";
import { updateBookmarkMeta } from "./bookmarks.ts";
import { saveArticleQuickNote } from "./calibration.ts";
import { updateHotItemNoteOnly } from "./hot-news.ts";
import { updateClip } from "./clips.ts";
import {
  buildProjectBibtexBundle,
  buildProjectBriefMarkdown,
  extractProjectRadarTokens,
  makeWorkspaceSlug,
  normalizeItemRole,
  normalizeMilestones,
  normalizeNoteType,
  normalizeProjectKind,
  normalizeProjectStatus,
  normalizeRadarConfig,
  normalizeReviewItems,
  normalizeRunbookEntries,
  normalizeStageHistory,
  normalizeWorkspaceTags,
} from "./workspace-math.ts";

function isMissingProjectColError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const code = (err as { code?: unknown }).code;
  const msg = err instanceof Error ? err.message : String(err);
  return code === "42703" || /column .*(target_venue|current_version|stage_history|archived_at|milestones|review_items|runbook_entries|radar_config).* does not exist/i.test(msg);
}

function isMissingRemindersTableError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const code = (err as { code?: unknown }).code;
  const msg = err instanceof Error ? err.message : String(err);
  return code === "42P01" || /evobio_calendar_reminders.*does not exist/i.test(msg);
}

const DISPLAY_BACKUP_PATH = ".data/workspace/evobio-workspace.json";

function backupFilePath(): string {
  return path.join(config.dataDir, "workspace", "evobio-workspace.json");
}

async function listAllRemindersRaw(): Promise<CalendarReminderInput[]> {
  try {
    const rows = await sql<{
      id: string;
      title: string;
      due_date: string;
      category: string;
      priority: string;
      project_id: string | null;
      note: string | null;
      done: boolean;
    }[]>`
      SELECT id, title, due_date, category, priority, project_id, note, done
      FROM evobio_calendar_reminders
      ORDER BY done ASC, due_date ASC, created_at DESC`;
    return rows.map((r) => ({
      id: r.id,
      title: r.title,
      dueDate: r.due_date,
      category: r.category,
      priority: r.priority,
      projectId: r.project_id,
      note: r.note,
      done: Boolean(r.done),
    }));
  } catch (err) {
    if (isMissingRemindersTableError(err)) return [];
    throw err;
  }
}

const atomicWriteWorkspaceBackup = createSerializedTask(async (): Promise<void> => {
  try {
    const [overview, reminders] = await Promise.all([
      queryWorkspaceOverview({ includeArchived: true, unbounded: true }),
      listAllRemindersRaw(),
    ]);
    const target = backupFilePath();
    await atomicWriteText(
      target,
      `${JSON.stringify({ version: 2, updatedAt: new Date().toISOString(), projects: overview.projects, items: overview.items, notes: overview.notes, reminders }, null, 2)}\n`,
    );
  } catch (err) {
    console.warn("[evobio.workspace] Backup write skipped:", err);
  }
});

export async function hydrateWorkspaceFromDiskIfEmpty(): Promise<{ projects: number; items: number; notes: number }> {
  const [[projCount], [noteCount]] = await Promise.all([
    sql<{ n: number }[]>`SELECT count(*)::int AS n FROM evobio_research_projects`,
    sql<{ n: number }[]>`SELECT count(*)::int AS n FROM evobio_research_notes`,
  ]);
  if ((projCount?.n ?? 0) > 0 || (noteCount?.n ?? 0) > 0) {
    return { projects: 0, items: 0, notes: 0 };
  }
  let parsed: {
    projects?: Array<Record<string, unknown>>;
    items?: Array<Record<string, unknown>>;
    notes?: Array<Record<string, unknown>>;
    reminders?: Array<Record<string, unknown>>;
  };
  try {
    const raw = await readFile(backupFilePath(), "utf8");
    parsed = JSON.parse(raw) as typeof parsed;
  } catch {
    return { projects: 0, items: 0, notes: 0 };
  }
  let projects = 0;
  let items = 0;
  let notes = 0;
  await sql.begin(async (tx) => {
    if (Array.isArray(parsed.projects)) {
      for (const p of parsed.projects) {
        if (typeof p.id !== "string" || typeof p.title !== "string") continue;
        const stageHistoryJson = JSON.stringify(normalizeStageHistory(p.stageHistory));
        try {
          await tx.savepoint(async (sp) => {
            const res = await sp`
              INSERT INTO evobio_research_projects (
                id, title, kind, status, scientific_goal, hypothesis, key_methods, deadline, notes,
                target_venue, current_version, stage_history, milestones, review_items, runbook_entries, radar_config, archived_at
              )
              VALUES (
                ${p.id},
                ${p.title.slice(0, 140)},
                ${normalizeProjectKind(typeof p.kind === "string" ? p.kind : undefined)},
                ${normalizeProjectStatus(typeof p.status === "string" ? p.status : undefined)},
                ${typeof p.scientificGoal === "string" ? p.scientificGoal : null},
                ${typeof p.hypothesis === "string" ? p.hypothesis : null},
                ${typeof p.keyMethods === "string" ? p.keyMethods : null},
                ${typeof p.deadline === "string" ? p.deadline : null},
                ${typeof p.notes === "string" ? p.notes : null},
                ${typeof p.targetVenue === "string" ? p.targetVenue : null},
                ${typeof p.currentVersion === "string" ? p.currentVersion : null},
                ${stageHistoryJson}::jsonb,
                ${JSON.stringify(normalizeMilestones(p.milestones))}::jsonb,
                ${JSON.stringify(normalizeReviewItems(p.reviewItems))}::jsonb,
                ${JSON.stringify(normalizeRunbookEntries(p.runbookEntries))}::jsonb,
                ${JSON.stringify(normalizeRadarConfig(p.radarConfig))}::jsonb,
                ${typeof p.archivedAt === "string" ? p.archivedAt : null}::timestamptz
              )
              ON CONFLICT (id) DO NOTHING
              RETURNING id`;
            if (res.length > 0) projects++;
          });
        } catch (err) {
          if (!isMissingProjectColError(err)) throw err;
          const res = await tx`
            INSERT INTO evobio_research_projects (id, title, kind, status, scientific_goal, hypothesis, key_methods, deadline, notes)
            VALUES (
              ${p.id},
              ${p.title.slice(0, 140)},
              ${normalizeProjectKind(typeof p.kind === "string" ? p.kind : undefined)},
              ${normalizeProjectStatus(typeof p.status === "string" ? p.status : undefined)},
              ${typeof p.scientificGoal === "string" ? p.scientificGoal : null},
              ${typeof p.hypothesis === "string" ? p.hypothesis : null},
              ${typeof p.keyMethods === "string" ? p.keyMethods : null},
              ${typeof p.deadline === "string" ? p.deadline : null},
              ${typeof p.notes === "string" ? p.notes : null}
            )
            ON CONFLICT (id) DO NOTHING
            RETURNING id`;
          if (res.length > 0) projects++;
        }
      }
    }
    if (Array.isArray(parsed.items)) {
      for (const it of parsed.items) {
        if (typeof it.id !== "string" || typeof it.projectId !== "string" || typeof it.itemKey !== "string" || typeof it.title !== "string") continue;
        const res = await tx`
          INSERT INTO evobio_project_items (id, project_id, item_key, item_kind, title, url, source_name, role, takeaway)
          VALUES (
            ${it.id},
            ${it.projectId},
            ${it.itemKey},
            ${typeof it.itemKind === "string" ? it.itemKind : "article"},
            ${it.title.slice(0, 240)},
            ${typeof it.url === "string" ? it.url : null},
            ${typeof it.sourceName === "string" ? it.sourceName : null},
            ${normalizeItemRole(typeof it.role === "string" ? it.role : undefined)},
            ${typeof it.takeaway === "string" ? it.takeaway : null}
          )
          ON CONFLICT DO NOTHING
          RETURNING id`;
        if (res.length > 0) items++;
      }
    }
    if (Array.isArray(parsed.notes)) {
      for (const n of parsed.notes) {
        if (typeof n.id !== "string" || typeof n.title !== "string" || typeof n.content !== "string") continue;
        const res = await tx`
          INSERT INTO evobio_research_notes (id, project_id, article_id, article_title, note_type, title, content, tags, pinned)
          VALUES (
            ${n.id},
            ${typeof n.projectId === "string" ? n.projectId : null},
            ${typeof n.articleId === "string" ? n.articleId : null},
            ${typeof n.articleTitle === "string" ? n.articleTitle : null},
            ${normalizeNoteType(typeof n.noteType === "string" ? n.noteType : undefined)},
            ${n.title.slice(0, 160)},
            ${n.content.slice(0, 8000)},
            ${normalizeWorkspaceTags(n.tags)},
            ${Boolean(n.pinned)}
          )
          ON CONFLICT (id) DO NOTHING
          RETURNING id`;
        if (res.length > 0) notes++;
      }
    }
    if (Array.isArray(parsed.reminders)) {
      for (const r of parsed.reminders) {
        if (typeof r.id !== "string" || typeof r.title !== "string" || typeof r.dueDate !== "string") continue;
        const normDate = normalizeCalendarDate(r.dueDate);
        if (!normDate) continue;
        try {
          await tx.savepoint(async (sp) => {
            await sp`
              INSERT INTO evobio_calendar_reminders (id, title, due_date, category, priority, project_id, note, done)
              VALUES (
                ${r.id},
                ${r.title.slice(0, 180)},
                ${normDate.dueDate},
                ${normalizeReminderCategory(typeof r.category === "string" ? r.category : null)},
                ${normalizeReminderPriority(typeof r.priority === "string" ? r.priority : null)},
                ${typeof r.projectId === "string" ? r.projectId : null},
                ${typeof r.note === "string" ? r.note.slice(0, 500) : null},
                ${Boolean(r.done)}
              )
              ON CONFLICT (id) DO NOTHING`;
          });
        } catch (err) {
          if (!isMissingRemindersTableError(err)) throw err;
        }
      }
    }
  });
  return { projects, items, notes };
}

export async function listWorkspaceProjectChoices(): Promise<
  Array<{ id: string; title: string; kind: ResearchProjectKind; status: ResearchProjectStatus }>
> {
  let rows: Array<{ id: string; title: string; kind: string; status: string }>;
  try {
    rows = await sql<{ id: string; title: string; kind: string; status: string }[]>`
      SELECT id, title, kind, status
      FROM evobio_research_projects
      WHERE archived_at IS NULL
      ORDER BY
        CASE status WHEN 'active' THEN 1 WHEN 'drafting' THEN 2 WHEN 'paused' THEN 3 ELSE 4 END,
        updated_at DESC
      LIMIT 100`;
  } catch (err) {
    if (!isMissingProjectColError(err)) throw err;
    rows = await sql<{ id: string; title: string; kind: string; status: string }[]>`
      SELECT id, title, kind, status
      FROM evobio_research_projects
      ORDER BY
        CASE status WHEN 'active' THEN 1 WHEN 'drafting' THEN 2 WHEN 'paused' THEN 3 ELSE 4 END,
        updated_at DESC
      LIMIT 100`;
  }
  return rows.map((r) => ({
    id: r.id,
    title: r.title,
    kind: normalizeProjectKind(r.kind),
    status: normalizeProjectStatus(r.status),
  }));
}

export async function queryWorkspaceOverview(opts?: {
  projectId?: string;
  includeArchived?: boolean;
  unbounded?: boolean;
}): Promise<WorkspaceOverviewResponse> {
  const includeArchived = Boolean(opts?.includeArchived);
  const projFilter = opts?.projectId?.trim() || null;
  const unbounded = Boolean(opts?.unbounded) || projFilter !== null;
  const fetchProjectRows = async () => {
    try {
      return await sql<{
        id: string;
        title: string;
        kind: string;
        status: string;
        scientific_goal: string | null;
        hypothesis: string | null;
        key_methods: string | null;
        deadline: string | null;
        notes: string | null;
        target_venue: string | null;
        current_version: string | null;
        stage_history: unknown;
        milestones: unknown;
        review_items: unknown;
        runbook_entries: unknown;
        radar_config: unknown;
        archived_at: Date | null;
        created_at: Date;
        updated_at: Date;
      }[]>`
        SELECT id, title, kind, status, scientific_goal, hypothesis, key_methods, deadline, notes,
               target_venue, current_version, stage_history,
               milestones, review_items, runbook_entries, radar_config,
               archived_at, created_at, updated_at
        FROM evobio_research_projects
        ${includeArchived ? sql`` : sql`WHERE archived_at IS NULL`}
        ORDER BY
          CASE status
            WHEN 'major_revision' THEN 1
            WHEN 'minor_revision' THEN 2
            WHEN 'active' THEN 3
            WHEN 'drafting' THEN 4
            WHEN 'revising' THEN 5
            WHEN 'outlining' THEN 6
            WHEN 'preparing' THEN 7
            WHEN 'under_review' THEN 8
            WHEN 'review' THEN 9
            WHEN 'submitted' THEN 10
            WHEN 'funded' THEN 11
            WHEN 'midpoint' THEN 12
            WHEN 'closing' THEN 13
            WHEN 'paused' THEN 14
            WHEN 'rejected' THEN 15
            ELSE 16
          END,
          updated_at DESC`;
    } catch (err) {
      if (!isMissingProjectColError(err)) throw err;
      const legacy = await sql<{
        id: string;
        title: string;
        kind: string;
        status: string;
        scientific_goal: string | null;
        hypothesis: string | null;
        key_methods: string | null;
        deadline: string | null;
        notes: string | null;
        created_at: Date;
        updated_at: Date;
      }[]>`
        SELECT id, title, kind, status, scientific_goal, hypothesis, key_methods, deadline, notes, created_at, updated_at
        FROM evobio_research_projects
        ORDER BY updated_at DESC`;
      return legacy.map((r) => ({
        ...r,
        target_venue: null,
        current_version: null,
        stage_history: [],
        milestones: [],
        review_items: [],
        runbook_entries: [],
        radar_config: {},
        archived_at: null,
      }));
    }
  };
  const [projRows, itemRoleAgg, noteAgg, itemRows, noteRows, bmNotes, fbNotes, hotNotes, clipNotes] = await Promise.all([
    fetchProjectRows(),
    sql<{ project_id: string; role: string; n: number }[]>`
      SELECT project_id, role, count(*)::int AS n
      FROM evobio_project_items
      GROUP BY project_id, role`,
    sql<{ project_id: string; n: number }[]>`
      SELECT project_id, count(*)::int AS n
      FROM evobio_research_notes
      WHERE project_id IS NOT NULL
      GROUP BY project_id`,
    sql<{
      id: string;
      project_id: string;
      item_key: string;
      item_kind: string;
      title: string;
      url: string | null;
      source_name: string | null;
      role: string;
      takeaway: string | null;
      added_at: Date;
    }[]>`
      SELECT id, project_id, item_key, item_kind, title, url, source_name, role, takeaway, added_at
      FROM evobio_project_items
      ${projFilter ? sql`WHERE project_id = ${projFilter}` : sql``}
      ORDER BY added_at DESC
      ${unbounded ? sql`` : sql`LIMIT 600`}`,
    sql<{
      id: string;
      project_id: string | null;
      article_id: string | null;
      article_title: string | null;
      note_type: string;
      title: string;
      content: string;
      tags: string[] | null;
      pinned: boolean;
      created_at: Date;
      updated_at: Date;
    }[]>`
      SELECT id, project_id, article_id, article_title, note_type, title, content, tags, pinned, created_at, updated_at
      FROM evobio_research_notes
      ${projFilter ? sql`WHERE project_id = ${projFilter}` : sql``}
      ORDER BY pinned DESC, updated_at DESC
      ${unbounded ? sql`` : sql`LIMIT 300`}`,
    sql<{ article_id: string; title: string; source_name: string; note: string; tags: string[] | null; updated_at: Date }[]>`
      SELECT article_id, title, source_name, note, tags, updated_at
      FROM evobio_bookmarks
      WHERE note IS NOT NULL AND btrim(note) <> ''
      ORDER BY updated_at DESC
      LIMIT 80`,
    sql<{ article_id: string; title: string; label: string; note: string; updated_at: Date }[]>`
      SELECT f.article_id, p.title, f.label, f.note, f.updated_at
      FROM evobio_reading_feedback f
      JOIN publications p ON p.article_id = f.article_id
      WHERE f.note IS NOT NULL AND btrim(f.note) <> ''
      ORDER BY f.updated_at DESC
      LIMIT 80`,
    sql<{ id: string; feed_name: string; title: string; title_zh: string | null; url: string; feedback_label: string | null; feedback_note: string; published_at: Date }[]>`
      SELECT id, feed_name, title, title_zh, url, feedback_label, feedback_note, published_at
      FROM evobio_hot_items
      WHERE feedback_note IS NOT NULL AND btrim(feedback_note) <> ''
      ORDER BY published_at DESC
      LIMIT 80`.catch(() => []),
    sql<{ id: string; source_name: string; title: string; url: string | null; note: string; tags: string[] | null; updated_at: Date }[]>`
      SELECT id, source_name, title, url, note, tags, updated_at
      FROM evobio_clips
      WHERE note IS NOT NULL AND btrim(note) <> ''
      ORDER BY updated_at DESC
      LIMIT 80`.catch(() => []),
  ]);

  const roleCountMap = new Map<string, Record<ProjectItemRole, number>>();
  const itemCountMap = new Map<string, number>();
  const noteCountMap = new Map<string, number>();

  for (const row of itemRoleAgg) {
    const role = normalizeItemRole(row.role);
    itemCountMap.set(row.project_id, (itemCountMap.get(row.project_id) ?? 0) + row.n);
    const rc = roleCountMap.get(row.project_id) ?? { evidence: 0, method: 0, comparison: 0, controversy: 0, inspiration: 0 };
    rc[role] += row.n;
    roleCountMap.set(row.project_id, rc);
  }
  for (const row of noteAgg) {
    noteCountMap.set(row.project_id, row.n);
  }

  const projects: ResearchProjectSummary[] = projRows.map((r) => ({
    id: r.id,
    title: r.title,
    kind: normalizeProjectKind(r.kind),
    status: normalizeProjectStatus(r.status),
    scientificGoal: r.scientific_goal,
    hypothesis: r.hypothesis,
    keyMethods: r.key_methods,
    deadline: r.deadline,
    notes: r.notes,
    targetVenue: r.target_venue ?? null,
    currentVersion: r.current_version ?? null,
    stageHistory: normalizeStageHistory(r.stage_history),
    milestones: normalizeMilestones(r.milestones),
    reviewItems: normalizeReviewItems(r.review_items),
    runbookEntries: normalizeRunbookEntries(r.runbook_entries),
    radarConfig: normalizeRadarConfig(r.radar_config),
    archivedAt: r.archived_at ? r.archived_at.toISOString() : null,
    itemCount: itemCountMap.get(r.id) ?? 0,
    noteCount: noteCountMap.get(r.id) ?? 0,
    roleCounts: roleCountMap.get(r.id) ?? { evidence: 0, method: 0, comparison: 0, controversy: 0, inspiration: 0 },
    createdAt: r.created_at.toISOString(),
    updatedAt: r.updated_at.toISOString(),
  }));

  const items: ResearchProjectItem[] = itemRows
    .filter((it) => !projFilter || it.project_id === projFilter)
    .map((it) => ({
      id: it.id,
      projectId: it.project_id,
      itemKey: it.item_key,
      itemKind: it.item_kind,
      title: it.title,
      url: it.url,
      sourceName: it.source_name,
      role: normalizeItemRole(it.role),
      takeaway: it.takeaway,
      addedAt: it.added_at.toISOString(),
    }));

  const notes: ResearchNoteItem[] = noteRows
    .filter((n) => !projFilter || n.project_id === projFilter)
    .map((n) => ({
      id: n.id,
      projectId: n.project_id,
      articleId: n.article_id,
      articleTitle: n.article_title,
      noteType: normalizeNoteType(n.note_type),
      title: n.title,
      content: n.content,
      tags: Array.isArray(n.tags) ? n.tags : [],
      pinned: n.pinned,
      createdAt: n.created_at.toISOString(),
      updatedAt: n.updated_at.toISOString(),
    }));

  const rawSynced: SyncedAnnotationItem[] = [
    ...bmNotes.map((b) => ({
      key: `bm:${b.article_id}`,
      source: "bookmark" as const,
      articleId: b.article_id,
      title: b.title,
      sourceName: b.source_name,
      label: null,
      note: b.note,
      tags: Array.isArray(b.tags) ? b.tags : [],
      url: b.article_id.startsWith("hot-item:") || b.article_id.startsWith("pi-work:") ? null : `/items/${b.article_id}`,
      updatedAt: b.updated_at.toISOString(),
    })),
    ...fbNotes.map((f) => ({
      key: `fb:${f.article_id}`,
      source: "feedback" as const,
      articleId: f.article_id,
      title: f.title,
      sourceName: "阅读反馈",
      label: f.label,
      note: f.note,
      tags: [],
      url: `/items/${f.article_id}`,
      updatedAt: f.updated_at.toISOString(),
    })),
    ...hotNotes.map((h) => ({
      key: `hot:${h.id}`,
      source: "hot" as const,
      articleId: `hot-item:${h.id}`,
      title: h.title_zh || h.title,
      sourceName: h.feed_name || "热点",
      label: h.feedback_label,
      note: h.feedback_note,
      tags: [],
      url: h.url || "/hot",
      updatedAt: h.published_at.toISOString(),
    })),
    ...clipNotes.map((c) => ({
      key: `clip:${c.id}`,
      source: "clip" as const,
      articleId: `clip:${c.id}`,
      title: c.title,
      sourceName: c.source_name || "剪藏",
      label: null,
      note: c.note,
      tags: Array.isArray(c.tags) ? c.tags : [],
      url: c.url || "/clips",
      updatedAt: c.updated_at.toISOString(),
    })),
  ];
  const syncedAnnotations = dedupeSyncedAnnotations(rawSynced);

  return {
    projects,
    items,
    notes,
    syncedAnnotations,
    diskBackupPath: DISPLAY_BACKUP_PATH,
  };
}

export async function createWorkspaceProject(input: {
  title: string;
  kind?: ResearchProjectKind;
  status?: ResearchProjectStatus;
  scientificGoal?: string | null;
  hypothesis?: string | null;
  keyMethods?: string | null;
  deadline?: string | null;
  notes?: string | null;
  targetVenue?: string | null;
  currentVersion?: string | null;
}): Promise<{ id: string }> {
  const id = makeWorkspaceSlug("proj", input.title);
  const kind = normalizeProjectKind(input.kind);
  const status = normalizeProjectStatus(input.status);
  const targetVenue = input.targetVenue?.trim().slice(0, 120) || null;
  const currentVersion = input.currentVersion?.trim().slice(0, 60) || null;
  const initialHistory: ProjectStageEntry[] = [{
    at: new Date().toISOString(),
    stage: status,
    version: currentVersion ?? "v0.1",
    venue: targetVenue,
    note: kind === "paper" ? "创建论文稿件工作台" : "创建项目/基金工作台",
  }];
  try {
    await sql`
      INSERT INTO evobio_research_projects (id, title, kind, status, scientific_goal, hypothesis, key_methods, deadline, notes, target_venue, current_version, stage_history, created_at, updated_at)
      VALUES (
        ${id},
        ${input.title.trim().slice(0, 140)},
        ${kind},
        ${status},
        ${input.scientificGoal?.trim().slice(0, 2000) || null},
        ${input.hypothesis?.trim().slice(0, 2000) || null},
        ${input.keyMethods?.trim().slice(0, 2000) || null},
        ${input.deadline?.trim().slice(0, 80) || null},
        ${input.notes?.trim().slice(0, 4000) || null},
        ${targetVenue},
        ${currentVersion},
        ${JSON.stringify(initialHistory)}::jsonb,
        now(),
        now()
      )`;
  } catch (err) {
    if (!isMissingProjectColError(err)) throw err;
    await sql`
      INSERT INTO evobio_research_projects (id, title, kind, status, scientific_goal, hypothesis, key_methods, deadline, notes, created_at, updated_at)
      VALUES (
        ${id},
        ${input.title.trim().slice(0, 140)},
        ${kind},
        ${status},
        ${input.scientificGoal?.trim().slice(0, 2000) || null},
        ${input.hypothesis?.trim().slice(0, 2000) || null},
        ${input.keyMethods?.trim().slice(0, 2000) || null},
        ${input.deadline?.trim().slice(0, 80) || null},
        ${input.notes?.trim().slice(0, 4000) || null},
        now(),
        now()
      )`;
  }
  await atomicWriteWorkspaceBackup();
  return { id };
}

export async function updateWorkspaceProject(
  id: string,
  patch: {
    title?: string;
    kind?: ResearchProjectKind;
    status?: ResearchProjectStatus;
    scientificGoal?: string | null;
    hypothesis?: string | null;
    keyMethods?: string | null;
    deadline?: string | null;
    notes?: string | null;
    targetVenue?: string | null;
    currentVersion?: string | null;
    milestones?: ProjectMilestoneItem[];
    reviewItems?: ProjectReviewCommentItem[];
    runbookEntries?: ProjectRunbookEntry[];
    radarConfig?: ProjectRadarConfig;
  },
): Promise<boolean> {
  const [cur] = await sql<{ id: string }[]>`SELECT id FROM evobio_research_projects WHERE id = ${id}`;
  if (!cur) return false;
  const msJson = patch.milestones !== undefined ? JSON.stringify(normalizeMilestones(patch.milestones)) : null;
  const revJson = patch.reviewItems !== undefined ? JSON.stringify(normalizeReviewItems(patch.reviewItems)) : null;
  const rbJson = patch.runbookEntries !== undefined ? JSON.stringify(normalizeRunbookEntries(patch.runbookEntries)) : null;
  const radarJson = patch.radarConfig !== undefined ? JSON.stringify(normalizeRadarConfig(patch.radarConfig)) : null;
  try {
    await sql`
      UPDATE evobio_research_projects SET
        title = COALESCE(${patch.title ? patch.title.trim().slice(0, 140) : null}, title),
        kind = COALESCE(${patch.kind ? normalizeProjectKind(patch.kind) : null}, kind),
        status = COALESCE(${patch.status ? normalizeProjectStatus(patch.status) : null}, status),
        scientific_goal = CASE WHEN ${patch.scientificGoal !== undefined} THEN ${patch.scientificGoal?.trim().slice(0, 2000) || null} ELSE scientific_goal END,
        hypothesis = CASE WHEN ${patch.hypothesis !== undefined} THEN ${patch.hypothesis?.trim().slice(0, 2000) || null} ELSE hypothesis END,
        key_methods = CASE WHEN ${patch.keyMethods !== undefined} THEN ${patch.keyMethods?.trim().slice(0, 2000) || null} ELSE key_methods END,
        deadline = CASE WHEN ${patch.deadline !== undefined} THEN ${patch.deadline?.trim().slice(0, 80) || null} ELSE deadline END,
        notes = CASE WHEN ${patch.notes !== undefined} THEN ${patch.notes?.trim().slice(0, 4000) || null} ELSE notes END,
        target_venue = CASE WHEN ${patch.targetVenue !== undefined} THEN ${patch.targetVenue?.trim().slice(0, 120) || null} ELSE target_venue END,
        current_version = CASE WHEN ${patch.currentVersion !== undefined} THEN ${patch.currentVersion?.trim().slice(0, 60) || null} ELSE current_version END,
        milestones = CASE WHEN ${msJson !== null} THEN ${msJson ?? "[]"}::jsonb ELSE milestones END,
        review_items = CASE WHEN ${revJson !== null} THEN ${revJson ?? "[]"}::jsonb ELSE review_items END,
        runbook_entries = CASE WHEN ${rbJson !== null} THEN ${rbJson ?? "[]"}::jsonb ELSE runbook_entries END,
        radar_config = CASE WHEN ${radarJson !== null} THEN ${radarJson ?? "{}"}::jsonb ELSE radar_config END,
        updated_at = now()
      WHERE id = ${id}`;
  } catch (err) {
    if (!isMissingProjectColError(err)) throw err;
    await sql`
      UPDATE evobio_research_projects SET
        title = COALESCE(${patch.title ? patch.title.trim().slice(0, 140) : null}, title),
        kind = COALESCE(${patch.kind ? normalizeProjectKind(patch.kind) : null}, kind),
        status = COALESCE(${patch.status ? normalizeProjectStatus(patch.status) : null}, status),
        scientific_goal = CASE WHEN ${patch.scientificGoal !== undefined} THEN ${patch.scientificGoal?.trim().slice(0, 2000) || null} ELSE scientific_goal END,
        hypothesis = CASE WHEN ${patch.hypothesis !== undefined} THEN ${patch.hypothesis?.trim().slice(0, 2000) || null} ELSE hypothesis END,
        key_methods = CASE WHEN ${patch.keyMethods !== undefined} THEN ${patch.keyMethods?.trim().slice(0, 2000) || null} ELSE key_methods END,
        deadline = CASE WHEN ${patch.deadline !== undefined} THEN ${patch.deadline?.trim().slice(0, 80) || null} ELSE deadline END,
        notes = CASE WHEN ${patch.notes !== undefined} THEN ${patch.notes?.trim().slice(0, 4000) || null} ELSE notes END,
        updated_at = now()
      WHERE id = ${id}`;
  }
  await atomicWriteWorkspaceBackup();
  return true;
}

export async function appendProjectStageLog(
  id: string,
  input: {
    stage: ResearchProjectStatus;
    version?: string | null;
    venue?: string | null;
    note: string;
  },
): Promise<{ ok: boolean; stageHistory?: ProjectStageEntry[]; error?: string }> {
  const cleanNote = input.note.trim().slice(0, 2000);
  if (!cleanNote) return { ok: false, error: "请填写阶段/版本变更或审稿意见内容。" };
  const stage = normalizeProjectStatus(input.stage);
  const version = input.version?.trim().slice(0, 60) || null;
  const venue = input.venue?.trim().slice(0, 120) || null;
  const entryJson = JSON.stringify([{ at: new Date().toISOString(), stage, version, venue, note: cleanNote }]);
  try {
    const [updated] = await sql<{ stage_history: unknown }[]>`
      UPDATE evobio_research_projects SET
        status = ${stage},
        current_version = COALESCE(${version}, current_version),
        target_venue = COALESCE(${venue}, target_venue),
        stage_history = (
          SELECT coalesce(jsonb_agg(elem ORDER BY ord ASC), '[]'::jsonb)
          FROM (
            SELECT elem, ord
            FROM jsonb_array_elements(coalesce(evobio_research_projects.stage_history, '[]'::jsonb) || ${entryJson}::jsonb) WITH ORDINALITY AS t(elem, ord)
            ORDER BY ord DESC
            LIMIT 100
          ) recent
        ),
        updated_at = now()
      WHERE id = ${id}
      RETURNING stage_history`;
    if (!updated) return { ok: false, error: "project_not_found" };
    await atomicWriteWorkspaceBackup();
    return { ok: true, stageHistory: normalizeStageHistory(updated.stage_history) };
  } catch (err) {
    if (isMissingProjectColError(err)) {
      return { ok: false, error: "数据库尚未执行 0366 迁移，请部署重启以启用版本/审稿日志。" };
    }
    throw err;
  }
}

export async function setProjectArchived(id: string, archived: boolean, note?: string | null): Promise<boolean> {
  try {
    const cleanNote = note === undefined ? undefined : (note && note.trim() ? note.trim().slice(0, 4000) : null);
    const res = await sql`
      UPDATE evobio_research_projects
      SET archived_at = ${archived ? sql`now()` : sql`NULL`},
          notes = CASE WHEN ${cleanNote !== undefined} THEN ${cleanNote ?? null} ELSE notes END,
          updated_at = now()
      WHERE id = ${id}
      RETURNING id`;
    if (res.length === 0) return false;
    await atomicWriteWorkspaceBackup();
    return true;
  } catch (err) {
    if (isMissingProjectColError(err)) return false;
    throw err;
  }
}

export async function deleteWorkspaceProject(id: string): Promise<boolean> {
  const res = await sql`DELETE FROM evobio_research_projects WHERE id = ${id} RETURNING id`;
  if (res.length > 0) {
    await atomicWriteWorkspaceBackup();
    return true;
  }
  return false;
}

export async function attachItemToProject(
  projectId: string,
  input: {
    itemKey: string;
    itemKind?: string;
    title: string;
    url?: string | null;
    sourceName?: string | null;
    role?: ProjectItemRole;
    takeaway?: string | null;
  },
): Promise<{ ok: boolean; id?: string; error?: string }> {
  const [proj] = await sql<{ id: string }[]>`SELECT id FROM evobio_research_projects WHERE id = ${projectId}`;
  if (!proj) return { ok: false, error: "project_not_found" };
  const id = makeWorkspaceSlug("pi", `${projectId}-${input.itemKey}`);
  const itemKey = input.itemKey.trim().slice(0, 180);
  await sql`
    INSERT INTO evobio_project_items (id, project_id, item_key, item_kind, title, url, source_name, role, takeaway, added_at)
    VALUES (
      ${id},
      ${projectId},
      ${itemKey},
      ${(input.itemKind || "paper").slice(0, 32)},
      ${input.title.trim().slice(0, 240)},
      ${input.url?.trim().slice(0, 600) || null},
      ${input.sourceName?.trim().slice(0, 120) || null},
      ${normalizeItemRole(input.role)},
      ${input.takeaway?.trim().slice(0, 1000) || null},
      now()
    )
    ON CONFLICT (project_id, item_key) DO UPDATE SET
      role = EXCLUDED.role,
      takeaway = COALESCE(NULLIF(EXCLUDED.takeaway, ''), evobio_project_items.takeaway),
      title = EXCLUDED.title,
      url = COALESCE(EXCLUDED.url, evobio_project_items.url)`;
  await sql`UPDATE evobio_research_projects SET updated_at = now() WHERE id = ${projectId}`;
  await atomicWriteWorkspaceBackup();
  return { ok: true, id };
}

export async function updateProjectItem(
  itemId: string,
  patch: { role?: ProjectItemRole; takeaway?: string | null },
): Promise<boolean> {
  const res = await sql<{ id: string }[]>`
    UPDATE evobio_project_items SET
      role = COALESCE(${patch.role ? normalizeItemRole(patch.role) : null}, role),
      takeaway = CASE WHEN ${patch.takeaway !== undefined} THEN ${patch.takeaway?.trim().slice(0, 1000) || null} ELSE takeaway END
    WHERE id = ${itemId}
    RETURNING id`;
  if (res.length > 0) {
    await atomicWriteWorkspaceBackup();
    return true;
  }
  return false;
}

export async function deleteProjectItem(itemId: string): Promise<boolean> {
  const res = await sql`DELETE FROM evobio_project_items WHERE id = ${itemId} RETURNING id`;
  if (res.length > 0) {
    await atomicWriteWorkspaceBackup();
    return true;
  }
  return false;
}

export async function createWorkspaceNote(input: {
  projectId?: string | null;
  articleId?: string | null;
  articleTitle?: string | null;
  noteType?: ResearchNoteType;
  title: string;
  content: string;
  tags?: string[];
  pinned?: boolean;
}): Promise<{ id: string }> {
  const id = makeWorkspaceSlug("note", input.title);
  await sql`
    INSERT INTO evobio_research_notes (
      id, project_id, article_id, article_title, note_type, title, content, tags, pinned, created_at, updated_at
    )
    VALUES (
      ${id},
      ${input.projectId?.trim() || null},
      ${input.articleId?.trim().slice(0, 140) || null},
      ${input.articleTitle?.trim().slice(0, 240) || null},
      ${normalizeNoteType(input.noteType)},
      ${input.title.trim().slice(0, 160)},
      ${input.content.trim().slice(0, 8000)},
      ${normalizeWorkspaceTags(input.tags)},
      ${Boolean(input.pinned)},
      now(),
      now()
    )`;
  await atomicWriteWorkspaceBackup();
  return { id };
}

export async function updateWorkspaceNote(
  id: string,
  patch: {
    projectId?: string | null;
    noteType?: ResearchNoteType;
    title?: string;
    content?: string;
    tags?: string[];
    pinned?: boolean;
  },
): Promise<boolean> {
  const res = await sql<{ id: string }[]>`
    UPDATE evobio_research_notes SET
      project_id = CASE WHEN ${patch.projectId !== undefined} THEN ${patch.projectId?.trim() || null} ELSE project_id END,
      note_type = COALESCE(${patch.noteType ? normalizeNoteType(patch.noteType) : null}, note_type),
      title = COALESCE(${patch.title ? patch.title.trim().slice(0, 160) : null}, title),
      content = COALESCE(${patch.content ? patch.content.trim().slice(0, 8000) : null}, content),
      tags = CASE WHEN ${patch.tags !== undefined} THEN ${normalizeWorkspaceTags(patch.tags)} ELSE tags END,
      pinned = COALESCE(${patch.pinned ?? null}, pinned),
      updated_at = now()
    WHERE id = ${id}
    RETURNING id`;
  if (res.length > 0) {
    await atomicWriteWorkspaceBackup();
    return true;
  }
  return false;
}

export async function deleteWorkspaceNote(id: string): Promise<boolean> {
  const res = await sql`DELETE FROM evobio_research_notes WHERE id = ${id} RETURNING id`;
  if (res.length > 0) {
    await atomicWriteWorkspaceBackup();
    return true;
  }
  return false;
}

export async function queryProjectMemberships(): Promise<ProjectMembershipsResponse> {
  const [projects, rows] = await Promise.all([
    listWorkspaceProjectChoices(),
    (async () => {
      try {
        return await sql<{ item_id: string; project_id: string; project_title: string; item_key: string; role: string }[]>`
          SELECT
            pi.id AS item_id,
            pi.project_id,
            rp.title AS project_title,
            pi.item_key,
            pi.role
          FROM evobio_project_items pi
          JOIN evobio_research_projects rp ON rp.id = pi.project_id
          WHERE rp.archived_at IS NULL
          ORDER BY pi.added_at DESC
          LIMIT 2000`;
      } catch (err) {
        if (!isMissingProjectColError(err)) return [];
        return await sql<{ item_id: string; project_id: string; project_title: string; item_key: string; role: string }[]>`
          SELECT
            pi.id AS item_id,
            pi.project_id,
            rp.title AS project_title,
            pi.item_key,
            pi.role
          FROM evobio_project_items pi
          JOIN evobio_research_projects rp ON rp.id = pi.project_id
          ORDER BY pi.added_at DESC
          LIMIT 2000`.catch(() => []);
      }
    })(),
  ]);
  const memberships: Record<string, ProjectMembershipEntry[]> = {};
  for (const r of rows) {
    const list = memberships[r.item_key] ?? [];
    list.push({
      itemId: r.item_id,
      projectId: r.project_id,
      projectTitle: r.project_title,
      role: normalizeItemRole(r.role),
    });
    memberships[r.item_key] = list;
  }
  return { projects, memberships };
}

export async function updateSyncedAnnotation(input: {
  source: "bookmark" | "feedback" | "hot" | "clip";
  key: string;
  note: string | null;
}): Promise<{ ok: boolean; note: string | null }> {
  const cleanNote = input.note && input.note.trim() ? input.note.trim().slice(0, 1000) : null;
  if (input.source === "clip") {
    const clipId = input.key.startsWith("clip:") ? input.key.slice("clip:".length) : input.key;
    const updated = await updateClip(clipId, { note: cleanNote });
    return { ok: Boolean(updated), note: updated?.note ?? null };
  }
  if (input.source === "hot") {
    const hotId = input.key.startsWith("hot-item:")
      ? input.key.slice("hot-item:".length)
      : input.key.startsWith("hot:")
        ? input.key.slice("hot:".length)
        : input.key;
    const res = await updateHotItemNoteOnly(hotId, cleanNote);
    return { ok: res.ok, note: res.feedbackNote };
  }
  if (input.source === "bookmark") {
    const articleId = input.key.replace(/^(?:bm:|fb:)/, "");
    await updateBookmarkMeta(articleId, { note: cleanNote });
    if (articleId.startsWith("hot-item:")) {
      await updateHotItemNoteOnly(articleId.slice("hot-item:".length), cleanNote).catch(() => {});
    }
    return { ok: true, note: cleanNote };
  }
  const articleId = input.key.replace(/^(?:bm:|fb:)/, "");
  const res = await saveArticleQuickNote(articleId, cleanNote);
  return { ok: res.ok, note: res.note };
}

export async function exportProjectBrief(projectId: string): Promise<{ filename: string; markdown: string } | null> {
  const overview = await queryWorkspaceOverview({ projectId, includeArchived: true });
  const project = overview.projects.find((p) => p.id === projectId);
  if (!project) return null;
  const markdown = buildProjectBriefMarkdown(project, overview.items, overview.notes);
  const safeName = project.title.replace(/[^\w\u4e00-\u9fff-]+/g, "_").slice(0, 40) || project.id;
  return { filename: `${safeName}.md`, markdown };
}

export async function queryCalendarOverview(opts?: {
  month?: string | null;
  now?: Date;
}): Promise<CalendarOverviewResponse> {
  const now = opts?.now ?? new Date();
  const today = beijingDate(now.toISOString());
  const month = opts?.month && /^\d{4}-\d{2}$/.test(opts.month.trim())
    ? opts.month.trim()
    : today.slice(0, 7);

  const [overview, reminders] = await Promise.all([
    queryWorkspaceOverview({ includeArchived: false }),
    listAllRemindersRaw(),
  ]);

  const events = mergeCalendarEvents({
    today,
    projects: overview.projects.map((p) => ({
      id: p.id,
      title: p.title,
      kind: p.kind,
      status: p.status,
      deadline: p.deadline,
      targetVenue: p.targetVenue ?? null,
      currentVersion: p.currentVersion ?? null,
      archivedAt: p.archivedAt ?? null,
      milestones: p.milestones ?? [],
    })),
    reminders,
  });

  const active = events.filter((e) => !e.done);
  const urgentCount = active.filter((e) => e.daysLeft <= 7).length;
  const upcomingCount = active.length;

  return {
    today,
    month,
    events,
    urgentCount,
    upcomingCount,
  };
}

export async function createCalendarReminder(input: {
  title: string;
  dueDate: string;
  category?: string | null;
  priority?: string | null;
  projectId?: string | null;
  note?: string | null;
}): Promise<{ ok: boolean; id?: string; error?: string }> {
  const title = input.title.trim().slice(0, 180);
  if (!title) return { ok: false, error: "请填写提醒事项标题。" };
  const parsedDate = normalizeCalendarDate(input.dueDate);
  if (!parsedDate) return { ok: false, error: "日期格式无效（支持 YYYY-MM-DD 或 YYYY-MM）。" };
  const category: CalendarReminderCategory = normalizeReminderCategory(input.category);
  const priority: CalendarReminderPriority = normalizeReminderPriority(input.priority);
  const projectId = input.projectId?.trim() || null;
  const note = input.note?.trim().slice(0, 500) || null;
  const id = makeWorkspaceSlug("rem", title);

  try {
    await sql`
      INSERT INTO evobio_calendar_reminders (id, title, due_date, category, priority, project_id, note, done, created_at, updated_at)
      VALUES (${id}, ${title}, ${parsedDate.dueDate}, ${category}, ${priority}, ${projectId}, ${note}, false, now(), now())`;
    void atomicWriteWorkspaceBackup();
    return { ok: true, id };
  } catch (err) {
    if (isMissingRemindersTableError(err)) {
      return { ok: false, error: "数据库尚未执行 0379 日历表迁移，请重新部署启动后使用。" };
    }
    throw err;
  }
}

export async function updateCalendarReminder(
  id: string,
  patch: {
    title?: string;
    dueDate?: string;
    category?: string;
    priority?: string;
    projectId?: string | null;
    note?: string | null;
    done?: boolean;
  },
): Promise<{ ok: boolean; error?: string }> {
  try {
    const [existing] = await sql<{
      id: string;
      title: string;
      due_date: string;
      category: string;
      priority: string;
      project_id: string | null;
      note: string | null;
      done: boolean;
    }[]>`SELECT id, title, due_date, category, priority, project_id, note, done FROM evobio_calendar_reminders WHERE id = ${id} LIMIT 1`;
    if (!existing) return { ok: false, error: "reminder_not_found" };

    const nextTitle = patch.title !== undefined ? patch.title.trim().slice(0, 180) || existing.title : existing.title;
    let nextDue = existing.due_date;
    if (patch.dueDate !== undefined) {
      const parsed = normalizeCalendarDate(patch.dueDate);
      if (!parsed) return { ok: false, error: "日期格式无效。" };
      nextDue = parsed.dueDate;
    }
    const nextCat = patch.category !== undefined ? normalizeReminderCategory(patch.category) : existing.category;
    const nextPri = patch.priority !== undefined ? normalizeReminderPriority(patch.priority) : existing.priority;
    const nextProj = patch.projectId !== undefined ? (patch.projectId?.trim() || null) : existing.project_id;
    const nextNote = patch.note !== undefined ? (patch.note?.trim().slice(0, 500) || null) : existing.note;
    const nextDone = patch.done !== undefined ? Boolean(patch.done) : existing.done;

    await sql`
      UPDATE evobio_calendar_reminders SET
        title = ${nextTitle},
        due_date = ${nextDue},
        category = ${nextCat},
        priority = ${nextPri},
        project_id = ${nextProj},
        note = ${nextNote},
        done = ${nextDone},
        updated_at = now()
      WHERE id = ${id}`;
    void atomicWriteWorkspaceBackup();
    return { ok: true };
  } catch (err) {
    if (isMissingRemindersTableError(err)) {
      return { ok: false, error: "数据库尚未执行 0379 日历表迁移。" };
    }
    throw err;
  }
}

export async function deleteCalendarReminder(id: string): Promise<{ ok: boolean }> {
  try {
    await sql`DELETE FROM evobio_calendar_reminders WHERE id = ${id}`;
    void atomicWriteWorkspaceBackup();
    return { ok: true };
  } catch (err) {
    if (isMissingRemindersTableError(err)) return { ok: false };
    throw err;
  }
}

// ── V9.32 Cross-Module Linkage: Live Project Radar, Matrix/BibTeX, Preprint Upgrade & Think History ──

function countTokenHits(text: string, tokens: readonly string[]): string[] {
  const hay = text.toLowerCase();
  const hits: string[] = [];
  for (const t of tokens) {
    const low = t.toLowerCase();
    if (low && hay.includes(low)) hits.push(t);
  }
  return hits;
}

export async function appendProjectThinkHistory(projectId: string, entry: ProjectSavedThinkEntry): Promise<void> {
  const overview = await queryWorkspaceOverview({ projectId, includeArchived: true });
  const proj = overview.projects.find((p) => p.id === projectId);
  if (!proj) return;
  const curCfg = normalizeRadarConfig(proj.radarConfig);
  const nextHistory = [entry, ...(curCfg.thinkHistory ?? [])].slice(0, 8);
  await updateWorkspaceProject(projectId, {
    radarConfig: { ...curCfg, thinkHistory: nextHistory },
  });
}

export async function queryProjectEnrichedMatrix(projectId: string): Promise<{
  project: ResearchProjectSummary;
  rows: ProjectEnrichedMatrixRow[];
} | null> {
  const overview = await queryWorkspaceOverview({ projectId, includeArchived: true });
  const project = overview.projects.find((p) => p.id === projectId);
  if (!project) return null;

  const articleIds = overview.items
    .filter((it) => !it.itemKey.startsWith("clip:") && !it.itemKey.startsWith("hot-item:") && !it.itemKey.startsWith("pi-work:") && !it.itemKey.startsWith("sw:") && !it.itemKey.startsWith("ds:"))
    .map((it) => it.itemKey);

  const metaRows = articleIds.length > 0
    ? await sql<{
        article_id: string;
        pub_title: string | null;
        original_title: string | null;
        author: string | null;
        journal: string | null;
        timeline_at: Date | null;
        doi: string | null;
        summary: string | null;
        is_preprint: boolean | null;
        version_status: string | null;
        published_doi: string | null;
        linked_article_id: string | null;
        insights: Record<string, unknown> | null;
      }[]>`
        SELECT
          a.id AS article_id,
          p.title AS pub_title,
          p.original_title,
          a.author,
          m.journal,
          coalesce(p.timeline_at, a.published_at) AS timeline_at,
          m.doi,
          p.summary,
          m.is_preprint,
          m.version_status,
          m.published_doi,
          m.linked_article_id,
          m.insights
        FROM articles a
        LEFT JOIN publications p ON p.article_id = a.id
        LEFT JOIN evobio_paper_metadata m ON m.article_id = a.id
        WHERE a.id = ANY(${articleIds})`.catch(() => [])
    : [];

  const metaMap = new Map(metaRows.map((r) => [r.article_id, r]));
  const rows: ProjectEnrichedMatrixRow[] = overview.items.map((it) => {
    const m = metaMap.get(it.itemKey);
    const ins = m?.insights ?? {};
    return {
      itemId: it.id,
      itemKey: it.itemKey,
      itemKind: it.itemKind,
      role: it.role,
      title: it.title,
      originalTitle: m?.original_title ?? null,
      author: m?.author ?? null,
      journal: m?.journal ?? null,
      year: m?.timeline_at ? m.timeline_at.toISOString().slice(0, 4) : null,
      doi: m?.doi ?? null,
      url: it.url,
      sourceName: it.sourceName,
      takeaway: it.takeaway,
      isPreprint: Boolean(m?.is_preprint),
      versionStatus: m?.version_status ?? null,
      publishedDoi: m?.published_doi ?? null,
      linkedArticleId: m?.linked_article_id ?? null,
      studyDesign: typeof ins.studyDesign === "string" ? ins.studyDesign : null,
      coreFindings: typeof ins.coreFindings === "string" ? ins.coreFindings : null,
      limitations: typeof ins.limitations === "string" ? ins.limitations : null,
      evidenceBoundary: typeof ins.evidenceBoundary === "string" ? ins.evidenceBoundary : null,
      summary: m?.summary ?? null,
    };
  });
  return { project, rows };
}

export async function exportProjectBibtex(projectId: string): Promise<{ filename: string; bibtex: string; count: number } | null> {
  const data = await queryProjectEnrichedMatrix(projectId);
  if (!data) return null;
  const bundle = buildProjectBibtexBundle(data.rows);
  const safe = data.project.title.replace(/[^\w\u4e00-\u9fff-]+/g, "_").slice(0, 40) || data.project.id;
  return { filename: `${safe}.bib`, bibtex: bundle.bibtex, count: bundle.count };
}

export async function upgradeProjectPreprintItem(itemId: string): Promise<{ ok: boolean; error?: string }> {
  const [it] = await sql<{ id: string; project_id: string; item_key: string; title: string; url: string | null; source_name: string | null }[]>`
    SELECT id, project_id, item_key, title, url, source_name
    FROM evobio_project_items
    WHERE id = ${itemId}
    LIMIT 1`;
  if (!it) return { ok: false, error: "item_not_found" };

  const [meta] = await sql<{
    published_doi: string | null;
    linked_article_id: string | null;
    journal: string | null;
    version_status: string | null;
  }[]>`
    SELECT published_doi, linked_article_id, journal, version_status
    FROM evobio_paper_metadata
    WHERE article_id = ${it.item_key}
    LIMIT 1`;
  if (!meta || meta.version_status !== "preprint_and_published") {
    return { ok: false, error: "no_published_upgrade_found" };
  }

  let nextTitle = it.title;
  let nextJournal = meta.journal || it.source_name;
  let nextUrl = meta.published_doi ? `https://doi.org/${meta.published_doi}` : it.url;
  if (meta.linked_article_id) {
    const [linked] = await sql<{ title: string | null; journal: string | null }[]>`
      SELECT p.title, m.journal
      FROM publications p
      LEFT JOIN evobio_paper_metadata m ON m.article_id = p.article_id
      WHERE p.article_id = ${meta.linked_article_id}
      LIMIT 1`;
    if (linked?.title) nextTitle = linked.title;
    if (linked?.journal) nextJournal = linked.journal;
    nextUrl = `/items/${meta.linked_article_id}`;
  }

  await sql`
    UPDATE evobio_project_items SET
      title = ${nextTitle.slice(0, 240)},
      url = ${nextUrl},
      source_name = ${nextJournal?.slice(0, 120) || null}
    WHERE id = ${itemId}`;
  await atomicWriteWorkspaceBackup();
  return { ok: true };
}

export async function queryProjectLiveRadar(projectId: string): Promise<ProjectLiveRadarResponse | null> {
  const overview = await queryWorkspaceOverview({ projectId, includeArchived: true });
  const project = overview.projects.find((p) => p.id === projectId);
  if (!project) return null;

  const keywords = extractProjectRadarTokens(project, overview.items);
  const attachedKeys = new Set(overview.items.map((i) => i.itemKey));
  const currentYear = new Date().getUTCFullYear();

  const [paperRows, labRows, swRows, dsRows, trendRows] = await Promise.all([
    sql<{
      article_id: string;
      title: string;
      original_title: string | null;
      summary: string | null;
      journal: string | null;
      timeline_at: Date | null;
      score: number | null;
      relevance_score: number | null;
      is_preprint: boolean | null;
    }[]>`
      SELECT
        p.article_id,
        p.title,
        p.original_title,
        p.summary,
        m.journal,
        p.timeline_at,
        p.score,
        r.relevance_score,
        m.is_preprint
      FROM publications p
      LEFT JOIN evobio_paper_metadata m ON m.article_id = p.article_id
      LEFT JOIN evobio_research_relevance r ON r.article_id = p.article_id
      WHERE p.visibility = 'public'
        AND p.timeline_at >= now() - interval '30 days'
        AND NOT EXISTS (
          SELECT 1 FROM evobio_reading_feedback rf
          WHERE rf.article_id = p.article_id AND rf.label IN ('neutral', 'noise')
        )
      ORDER BY p.timeline_at DESC
      LIMIT 250`.catch(() => []),
    sql<{ slug: string; pi_name: string; recent_works: unknown }[]>`
      SELECT slug, pi_name, recent_works
      FROM evobio_focal_labs
      WHERE sync_status <> 'hidden'
      ORDER BY synced_at DESC NULLS LAST
      LIMIT 40`.catch(() => []),
    sql<{
      slug: string;
      name: string;
      description: string | null;
      description_zh: string | null;
      latest_version: string | null;
      latest_release_at: Date | null;
      repo: string | null;
      homepage: string | null;
    }[]>`
      SELECT slug, name, description, description_zh, latest_version, latest_release_at, repo, homepage
      FROM evobio_software_packages
      ORDER BY latest_release_at DESC NULLS LAST
      LIMIT 120`.catch(() => []),
    sql<{
      id: string;
      accession: string | null;
      repository: string;
      title: string;
      organism: string | null;
      summary: string | null;
      url: string;
      published_at: Date | null;
    }[]>`
      SELECT id, accession, repository, title, organism, summary, url, coalesce(published_at, first_seen_at) AS published_at
      FROM evobio_data_resources
      ORDER BY coalesce(published_at, first_seen_at) DESC
      LIMIT 120`.catch(() => []),
    sql<{
      slug: string;
      name: string;
      name_en: string | null;
      status: TrendStatus;
      count_30d: number;
      growth_fold: number;
      period_metrics: { rolling?: TrendRollingCounts | null } | null;
    }[]>`
      SELECT t.slug, t.name, t.name_en, t.status, t.count_30d, t.growth_fold, b.period_metrics
      FROM evobio_research_topics t
      LEFT JOIN evobio_topic_baselines b ON b.topic_slug = t.slug
      ORDER BY t.count_30d DESC
      LIMIT 60`.catch(() => []),
  ]);

  const papers = keywords.length > 0
    ? paperRows
        .filter((r) => !attachedKeys.has(r.article_id))
        .map((r) => {
          const hits = countTokenHits(`${r.title} ${r.original_title ?? ""} ${r.summary ?? ""}`, keywords);
          return { r, hits };
        })
        .filter((x) => x.hits.length > 0)
        .sort((a, b) => b.hits.length - a.hits.length || Number(b.r.score ?? 0) - Number(a.r.score ?? 0))
        .slice(0, 8)
        .map(({ r, hits }) => ({
          articleId: r.article_id,
          title: r.title,
          journal: r.journal,
          publishedAt: r.timeline_at ? r.timeline_at.toISOString() : null,
          score: r.score === null ? null : Number(r.score),
          relevanceScore: r.relevance_score === null ? null : Number(r.relevance_score),
          matchedKeywords: hits.slice(0, 4),
          isPreprint: Boolean(r.is_preprint),
        }))
    : [];

  const piWorks: ProjectLiveRadarResponse["piWorks"] = [];
  if (keywords.length > 0) {
    for (const l of labRows) {
      const works = Array.isArray(l.recent_works) ? (l.recent_works as Array<Record<string, unknown>>) : [];
      for (const w of works) {
        const year = Number(w.year ?? 0) || null;
        if (year !== null && year < currentYear - 1) continue;
        const title = typeof w.title === "string" ? w.title : "";
        if (!title) continue;
        const doi = typeof w.doi === "string" ? w.doi : null;
        const key = `pi-work:${(doi || title.slice(0, 40)).toLowerCase()}`;
        if (attachedKeys.has(key)) continue;
        const hits = countTokenHits(`${title} ${String(w.titleZh ?? "")}`, keywords);
        if (hits.length === 0) continue;
        piWorks.push({
          slug: l.slug,
          piName: l.pi_name,
          title,
          titleZh: typeof w.titleZh === "string" ? w.titleZh : null,
          journal: typeof w.journal === "string" ? w.journal : null,
          doi,
          year,
          url: typeof w.url === "string" ? w.url : (doi ? `https://doi.org/${doi}` : null),
        });
        if (piWorks.length >= 6) break;
      }
      if (piWorks.length >= 6) break;
    }
  }

  const software = keywords.length > 0
    ? swRows
        .map((s) => ({ s, hits: countTokenHits(`${s.name} ${s.description ?? ""} ${s.description_zh ?? ""}`, keywords) }))
        .filter((x) => x.hits.length > 0)
        .slice(0, 6)
        .map(({ s }) => ({
          slug: s.slug,
          name: s.name,
          latestVersion: s.latest_version,
          latestReleaseAt: s.latest_release_at ? s.latest_release_at.toISOString() : null,
          descriptionZh: s.description_zh,
          repo: s.repo,
          homepage: s.homepage,
        }))
    : [];

  const datasets = keywords.length > 0
    ? dsRows
        .map((d) => ({ d, hits: countTokenHits(`${d.title} ${d.organism ?? ""} ${d.summary ?? ""}`, keywords) }))
        .filter((x) => x.hits.length > 0)
        .slice(0, 6)
        .map(({ d }) => ({
          id: d.id,
          accession: d.accession,
          repository: d.repository,
          title: d.title,
          organism: d.organism,
          url: d.url,
          publishedAt: d.published_at ? d.published_at.toISOString() : null,
        }))
    : [];

  const linkedTrendSet = new Set(project.radarConfig?.linkedTrendSlugs ?? []);
  const trends = trendRows
    .map((t) => {
      const explicit = linkedTrendSet.has(t.slug);
      const hits = countTokenHits(`${t.name} ${t.name_en ?? ""}`, keywords);
      return { t, score: (explicit ? 10 : 0) + hits.length };
    })
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score || b.t.count_30d - a.t.count_30d)
    .slice(0, 4)
    .map(({ t }) => {
      const rolling = t.period_metrics?.rolling ?? null;
      const globalY1Count = rolling ? rolling.y1 : null;
      const globalY1Pct = rolling && rolling.prev1y > 0
        ? Math.round(((rolling.y1 - rolling.prev1y) / rolling.prev1y) * 100)
        : null;
      return {
        slug: t.slug,
        name: t.name,
        status: t.status,
        count30d: t.count_30d,
        growthFold: Number(t.growth_fold),
        globalY1Count,
        globalY1Pct,
      };
    });

  return { projectId, keywords, papers, piWorks, software, datasets, trends };
}

/** Find fresh 36h papers matching active workspace projects for WeChat morning digest myResearch section. */
export async function queryActiveProjectMatchesForWechat(limit = 4): Promise<
  Array<{ id: string; title: string; relevanceScore: number; strategy: string }>
> {
  const overview = await queryWorkspaceOverview({ includeArchived: false });
  const activeStatuses = new Set(["active", "drafting", "revising", "major_revision", "minor_revision", "preparing", "outlining"]);
  const activeProjs = overview.projects.filter((p) => activeStatuses.has(p.status)).slice(0, 8);
  if (activeProjs.length === 0) return [];

  const projTokens = activeProjs.map((p) => ({
    proj: p,
    tokens: extractProjectRadarTokens(p, overview.items.filter((i) => i.projectId === p.id)),
  })).filter((x) => x.tokens.length > 0);
  if (projTokens.length === 0) return [];

  const rows = await sql<{
    article_id: string;
    title: string;
    original_title: string | null;
    summary: string | null;
    relevance_score: number | null;
  }[]>`
    SELECT p.article_id, p.title, p.original_title, p.summary, r.relevance_score
    FROM publications p
    LEFT JOIN evobio_research_relevance r ON r.article_id = p.article_id
    WHERE p.visibility = 'public'
      AND p.timeline_at >= now() - interval '36 hours'
      AND NOT EXISTS (
        SELECT 1 FROM evobio_reading_feedback rf
        WHERE rf.article_id = p.article_id AND rf.label IN ('neutral', 'noise')
      )
    ORDER BY coalesce(r.relevance_score, 0) DESC, p.timeline_at DESC
    LIMIT 120`.catch(() => []);

  const out: Array<{ id: string; title: string; relevanceScore: number; strategy: string }> = [];
  const seen = new Set<string>();
  for (const r of rows) {
    if (seen.has(r.article_id)) continue;
    const text = `${r.title} ${r.original_title ?? ""} ${r.summary ?? ""}`;
    let best: { proj: ResearchProjectSummary; hits: number } | null = null;
    for (const pt of projTokens) {
      const h = countTokenHits(text, pt.tokens).length;
      if (h >= 2 || (h >= 1 && (r.relevance_score ?? 0) >= 65)) {
        if (!best || h > best.hits) best = { proj: pt.proj, hits: h };
      }
    }
    if (!best) continue;
    seen.add(r.article_id);
    out.push({
      id: r.article_id,
      title: r.title,
      relevanceScore: Math.round(Number(r.relevance_score ?? Math.min(95, 55 + best.hits * 12))),
      strategy: `课题：${best.proj.title.slice(0, 12)}`,
    });
    if (out.length >= limit) break;
  }
  return out;
}

/** Lightweight multi-entity site search for the workspace material picker (papers + software + datasets). */
export async function searchWorkspaceMaterials(q: string): Promise<{
  papers: Array<{ articleId: string; title: string; journal: string | null; publishedAt: string | null }>;
  software: Array<{ slug: string; name: string; latestVersion: string | null; descriptionZh: string | null; repo: string | null; homepage: string | null }>;
  datasets: Array<{ id: string; accession: string | null; repository: string; title: string; organism: string | null; url: string }>;
}> {
  const clean = q.trim();
  if (!clean) return { papers: [], software: [], datasets: [] };
  const like = `%${clean}%`;
  const [papers, software, datasets] = await Promise.all([
    sql<{ article_id: string; title: string; journal: string | null; timeline_at: Date | null }[]>`
      SELECT p.article_id, p.title, m.journal, p.timeline_at
      FROM publications p
      LEFT JOIN evobio_paper_metadata m ON m.article_id = p.article_id
      WHERE p.visibility = 'public'
        AND (p.title ILIKE ${like} OR coalesce(p.original_title, '') ILIKE ${like} OR coalesce(m.doi, '') ILIKE ${like})
      ORDER BY p.timeline_at DESC NULLS LAST
      LIMIT 15`.catch(() => []),
    sql<{ slug: string; name: string; latest_version: string | null; description_zh: string | null; repo: string | null; homepage: string | null }[]>`
      SELECT slug, name, latest_version, description_zh, repo, homepage
      FROM evobio_software_packages
      WHERE name ILIKE ${like} OR coalesce(description, '') ILIKE ${like} OR coalesce(description_zh, '') ILIKE ${like}
      ORDER BY mention_count DESC
      LIMIT 10`.catch(() => []),
    sql<{ id: string; accession: string | null; repository: string; title: string; organism: string | null; url: string }[]>`
      SELECT id, accession, repository, title, organism, url
      FROM evobio_data_resources
      WHERE title ILIKE ${like} OR coalesce(accession, '') ILIKE ${like} OR coalesce(organism, '') ILIKE ${like}
      ORDER BY coalesce(published_at, first_seen_at) DESC
      LIMIT 10`.catch(() => []),
  ]);
  return {
    papers: papers.map((p) => ({
      articleId: p.article_id,
      title: p.title,
      journal: p.journal,
      publishedAt: p.timeline_at ? p.timeline_at.toISOString().slice(0, 10) : null,
    })),
    software: software.map((s) => ({
      slug: s.slug,
      name: s.name,
      latestVersion: s.latest_version,
      descriptionZh: s.description_zh,
      repo: s.repo,
      homepage: s.homepage,
    })),
    datasets,
  };
}
