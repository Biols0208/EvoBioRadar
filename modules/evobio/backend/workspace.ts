// Local PostgreSQL + atomic JSON mirror persistence for EvoBioRadar V9.0 research workspace.
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { config } from "@aihot/backend/config";
import { sql } from "@aihot/backend/db";
import type {
  ProjectItemRole,
  ResearchNoteItem,
  ResearchNoteType,
  ResearchProjectItem,
  ResearchProjectKind,
  ResearchProjectStatus,
  ResearchProjectSummary,
  SyncedAnnotationItem,
  WorkspaceOverviewResponse,
} from "../shared/types.ts";
import {
  buildProjectBriefMarkdown,
  makeWorkspaceSlug,
  normalizeItemRole,
  normalizeNoteType,
  normalizeProjectKind,
  normalizeProjectStatus,
  normalizeWorkspaceTags,
} from "./workspace-math.ts";

const DISPLAY_BACKUP_PATH = ".data/workspace/evobio-workspace.json";

function backupFilePath(): string {
  return path.join(config.dataDir, "workspace", "evobio-workspace.json");
}

async function atomicWriteWorkspaceBackup(): Promise<void> {
  try {
    const overview = await queryWorkspaceOverview();
    const target = backupFilePath();
    await mkdir(path.dirname(target), { recursive: true });
    const tmp = `${target}.${process.pid}.${Date.now()}.tmp`;
    await writeFile(
      tmp,
      `${JSON.stringify({ version: 1, updatedAt: new Date().toISOString(), projects: overview.projects, items: overview.items, notes: overview.notes }, null, 2)}\n`,
      "utf8",
    );
    await rename(tmp, target);
  } catch (err) {
    console.warn("[evobio.workspace] Backup write skipped:", err);
  }
}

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
  if (Array.isArray(parsed.projects)) {
    for (const p of parsed.projects) {
      if (typeof p.id !== "string" || typeof p.title !== "string") continue;
      const res = await sql`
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
  if (Array.isArray(parsed.items)) {
    for (const it of parsed.items) {
      if (typeof it.id !== "string" || typeof it.projectId !== "string" || typeof it.itemKey !== "string" || typeof it.title !== "string") continue;
      const res = await sql`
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
      const res = await sql`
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
  return { projects, items, notes };
}

export async function listWorkspaceProjectChoices(): Promise<
  Array<{ id: string; title: string; kind: ResearchProjectKind; status: ResearchProjectStatus }>
> {
  const rows = await sql<{ id: string; title: string; kind: string; status: string }[]>`
    SELECT id, title, kind, status
    FROM evobio_research_projects
    ORDER BY
      CASE status WHEN 'active' THEN 1 WHEN 'drafting' THEN 2 WHEN 'paused' THEN 3 ELSE 4 END,
      updated_at DESC
    LIMIT 100`;
  return rows.map((r) => ({
    id: r.id,
    title: r.title,
    kind: normalizeProjectKind(r.kind),
    status: normalizeProjectStatus(r.status),
  }));
}

export async function queryWorkspaceOverview(opts?: { projectId?: string }): Promise<WorkspaceOverviewResponse> {
  const [projRows, itemRows, noteRows, bmNotes, fbNotes] = await Promise.all([
    sql<{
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
      ORDER BY
        CASE status WHEN 'active' THEN 1 WHEN 'drafting' THEN 2 WHEN 'paused' THEN 3 ELSE 4 END,
        updated_at DESC`,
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
      ORDER BY added_at DESC
      LIMIT 600`,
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
      ORDER BY pinned DESC, updated_at DESC
      LIMIT 300`,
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
  ]);

  const roleCountMap = new Map<string, Record<ProjectItemRole, number>>();
  const itemCountMap = new Map<string, number>();
  const noteCountMap = new Map<string, number>();

  for (const it of itemRows) {
    const role = normalizeItemRole(it.role);
    itemCountMap.set(it.project_id, (itemCountMap.get(it.project_id) ?? 0) + 1);
    const rc = roleCountMap.get(it.project_id) ?? { evidence: 0, method: 0, comparison: 0, controversy: 0, inspiration: 0 };
    rc[role]++;
    roleCountMap.set(it.project_id, rc);
  }
  for (const n of noteRows) {
    if (!n.project_id) continue;
    noteCountMap.set(n.project_id, (noteCountMap.get(n.project_id) ?? 0) + 1);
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
    itemCount: itemCountMap.get(r.id) ?? 0,
    noteCount: noteCountMap.get(r.id) ?? 0,
    roleCounts: roleCountMap.get(r.id) ?? { evidence: 0, method: 0, comparison: 0, controversy: 0, inspiration: 0 },
    createdAt: r.created_at.toISOString(),
    updatedAt: r.updated_at.toISOString(),
  }));

  const projFilter = opts?.projectId?.trim() || null;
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

  const syncedAnnotations: SyncedAnnotationItem[] = [
    ...bmNotes.map((b) => ({
      key: `bm:${b.article_id}`,
      source: "bookmark" as const,
      articleId: b.article_id,
      title: b.title,
      sourceName: b.source_name,
      label: null,
      note: b.note,
      tags: Array.isArray(b.tags) ? b.tags : [],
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
      updatedAt: f.updated_at.toISOString(),
    })),
  ].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));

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
}): Promise<{ id: string }> {
  const id = makeWorkspaceSlug("proj", input.title);
  await sql`
    INSERT INTO evobio_research_projects (id, title, kind, status, scientific_goal, hypothesis, key_methods, deadline, notes, created_at, updated_at)
    VALUES (
      ${id},
      ${input.title.trim().slice(0, 140)},
      ${normalizeProjectKind(input.kind)},
      ${normalizeProjectStatus(input.status)},
      ${input.scientificGoal?.trim().slice(0, 2000) || null},
      ${input.hypothesis?.trim().slice(0, 2000) || null},
      ${input.keyMethods?.trim().slice(0, 2000) || null},
      ${input.deadline?.trim().slice(0, 80) || null},
      ${input.notes?.trim().slice(0, 4000) || null},
      now(),
      now()
    )`;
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
  },
): Promise<boolean> {
  const [cur] = await sql<{ id: string }[]>`SELECT id FROM evobio_research_projects WHERE id = ${id}`;
  if (!cur) return false;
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
  await atomicWriteWorkspaceBackup();
  return true;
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
  const id = makeWorkspaceSlug("pi", input.itemKey);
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

export async function exportProjectBrief(projectId: string): Promise<{ filename: string; markdown: string } | null> {
  const overview = await queryWorkspaceOverview({ projectId });
  const project = overview.projects.find((p) => p.id === projectId);
  if (!project) return null;
  const markdown = buildProjectBriefMarkdown(project, overview.items, overview.notes);
  const safeName = project.title.replace(/[^\w\u4e00-\u9fff-]+/g, "_").slice(0, 40) || project.id;
  return { filename: `${safeName}.md`, markdown };
}
