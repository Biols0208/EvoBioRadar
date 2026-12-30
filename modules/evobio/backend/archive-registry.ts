// Extensible Unified Archive Registry & Built-In Adapters for EvoBioRadar V9.26.
// Add new archivable entity types anytime via registerArchiveAdapter(...) — /archive UI picks them up automatically.
import { sql } from "@aihot/backend/db";
import type {
  ArchiveBucket,
  ArchiveRegisteredType,
  ArchiveUnifiedEntry,
  FeedbackLabel,
  UnifiedArchiveResponse,
} from "../shared/types.ts";
import {
  buildArchiveExportMarkdown,
  makeArchiveUid,
  normalizeArchiveBucket,
  summarizeNoiseInsights,
} from "./archive-math.ts";
import { deleteBookmark, setBookmarkArchived, updateBookmarkMeta, upsertBookmark } from "./bookmarks.ts";
import { deleteReadingFeedback, saveArticleQuickNote, upsertReadingFeedback } from "./calibration.ts";
import { deleteClip, setClipArchived, updateClip } from "./clips.ts";
import { saveHotItemFeedback, updateHotItemNoteOnly } from "./hot-news.ts";
import { deleteFocalLab, restoreFocalLab } from "./interactive.ts";
import { setProjectArchived, updateWorkspaceProject } from "./workspace.ts";

export interface ArchiveWriteInput {
  entityType: string;
  entityId: string;
  bucket?: ArchiveBucket;
  reason?: string;
  title: string;
  subtitle?: string | null;
  url?: string | null;
  sourceName?: string | null;
  summary?: string | null;
  note?: string | null;
  tags?: string[];
  payload?: Record<string, unknown>;
}

export interface ArchiveAdapter {
  type: string;
  label: string;
  defaultBucket: ArchiveBucket;
  core: boolean;
  list: () => Promise<ArchiveUnifiedEntry[]>;
  archive?: (input: ArchiveWriteInput) => Promise<{ ok: boolean; uid?: string; error?: string }>;
  restore: (entityId: string) => Promise<{ ok: boolean; error?: string }>;
  updateNote?: (entityId: string, note: string | null) => Promise<{ ok: boolean; note: string | null }>;
  reclassify?: (
    entityId: string,
    next: { bucket?: ArchiveBucket; reason?: string; note?: string | null },
  ) => Promise<{ ok: boolean; error?: string }>;
  purge?: (entityId: string) => Promise<{ ok: boolean; error?: string }>;
}

function isMissingSchemaError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const code = (err as { code?: unknown }).code;
  const msg = err instanceof Error ? err.message : String(err);
  return code === "42703" || code === "42P01" || /does not exist/i.test(msg);
}

const adapters = new Map<string, ArchiveAdapter>();

export function registerArchiveAdapter(adapter: ArchiveAdapter): void {
  adapters.set(adapter.type, adapter);
}

export function listArchiveAdapters(): ArchiveAdapter[] {
  return [...adapters.values()];
}

// ── 1. Paper (evobio_reading_feedback: neutral / noise) ────────────────────────────────────
registerArchiveAdapter({
  type: "paper",
  label: "文献",
  defaultBucket: "filtered",
  core: true,
  async list() {
    const rows = await sql<{
      article_id: string;
      title: string;
      summary: string | null;
      url: string | null;
      journal: string | null;
      source_name: string;
      published_at: Date | null;
      label: "neutral" | "noise";
      note: string | null;
      scientific_score: number | null;
      relevance_score: number | null;
      updated_at: Date;
    }[]>`
      SELECT
        fb.article_id,
        coalesce(p.title, a.title) AS title,
        p.summary,
        coalesce(p.url, a.url) AS url,
        m.journal,
        coalesce(s.name, fb.source_id, 'unknown') AS source_name,
        coalesce(p.timeline_at, a.published_at, a.discovered_at) AS published_at,
        fb.label,
        fb.note,
        fb.scientific_score,
        fb.relevance_score,
        fb.updated_at
      FROM evobio_reading_feedback fb
      JOIN articles a ON a.id = fb.article_id
      LEFT JOIN publications p ON p.article_id = fb.article_id
      LEFT JOIN sources s ON s.id = coalesce(p.source_id, a.source_id, fb.source_id)
      LEFT JOIN evobio_paper_metadata m ON m.article_id = fb.article_id
      WHERE fb.label IN ('neutral', 'noise')
      ORDER BY fb.updated_at DESC
      LIMIT 1000`;
    return rows.map((r) => ({
      uid: makeArchiveUid("paper", r.article_id),
      entityType: "paper",
      entityId: r.article_id,
      bucket: "filtered",
      reason: r.label,
      title: r.title,
      subtitle: r.journal ?? null,
      url: `/items/${r.article_id}`,
      sourceName: r.journal || r.source_name,
      publishedAt: r.published_at ? r.published_at.toISOString() : null,
      summary: r.summary,
      note: r.note,
      tags: [],
      scientificScore: r.scientific_score ?? null,
      relevanceScore: r.relevance_score ?? null,
      archivedAt: r.updated_at.toISOString(),
      meta: { externalUrl: r.url, label: r.label },
      actions: ["restore", "promote_must_read", "promote_useful", "toggle_noise", "edit_note", "attach_project", "preview"],
    }));
  },
  async archive(input) {
    const label: FeedbackLabel = input.reason === "noise" ? "noise" : "neutral";
    const saved = await upsertReadingFeedback({
      articleId: input.entityId,
      label,
      note: input.note ?? null,
    });
    return saved ? { ok: true, uid: makeArchiveUid("paper", input.entityId) } : { ok: false, error: "article_not_found" };
  },
  async restore(entityId) {
    await deleteReadingFeedback(entityId);
    return { ok: true };
  },
  async updateNote(entityId, note) {
    return saveArticleQuickNote(entityId, note);
  },
  async reclassify(entityId, next) {
    const label = next.reason as FeedbackLabel | undefined;
    if (!label || !["must_read", "useful", "neutral", "noise"].includes(label)) {
      return { ok: false, error: "invalid_label" };
    }
    const saved = await upsertReadingFeedback({
      articleId: entityId,
      label,
      note: next.note === undefined ? undefined : next.note,
    });
    if (!saved) return { ok: false, error: "article_not_found" };
    if (label === "must_read") {
      try {
        const [art] = await sql<{
          title: string;
          summary: string | null;
          source_name: string;
          published_at: Date | null;
          score: number | null;
        }[]>`
          SELECT
            coalesce(p.title, a.title) AS title,
            p.summary,
            coalesce(m.journal, s.name, '文献') AS source_name,
            coalesce(p.timeline_at, a.published_at, a.discovered_at) AS published_at,
            rr.scientific_score AS score
          FROM articles a
          LEFT JOIN publications p ON p.article_id = a.id
          LEFT JOIN sources s ON s.id = coalesce(p.source_id, a.source_id)
          LEFT JOIN evobio_paper_metadata m ON m.article_id = a.id
          LEFT JOIN evobio_research_relevance rr ON rr.article_id = a.id
          WHERE a.id = ${entityId}
          LIMIT 1`;
        if (art) {
          await upsertBookmark({
            id: entityId,
            title: art.title,
            summary: art.summary,
            sourceName: art.source_name,
            savedAt: new Date().toISOString(),
            publishedAt: art.published_at ? art.published_at.toISOString() : null,
            score: art.score ?? null,
            aiSelected: false,
            tags: [],
            note: saved.note ?? null,
            readingStatus: "to_read",
          });
        }
      } catch {
        // Bookmark promotion is best-effort.
      }
    }
    return { ok: true };
  },
});

// ── 2. Hot News (evobio_hot_items: neutral / noise) ────────────────────────────────────────
registerArchiveAdapter({
  type: "hot",
  label: "热点",
  defaultBucket: "filtered",
  core: true,
  async list() {
    const rows = await sql<{
      id: string;
      feed_name: string;
      title: string;
      title_zh: string | null;
      url: string;
      summary: string | null;
      matched_tags: string[] | null;
      feedback_label: "neutral" | "noise";
      feedback_note: string | null;
      published_at: Date;
      fetched_at: Date;
    }[]>`
      SELECT id, feed_name, title, title_zh, url, summary, matched_tags, feedback_label, feedback_note, published_at, fetched_at
      FROM evobio_hot_items
      WHERE feedback_label IN ('neutral', 'noise')
      ORDER BY fetched_at DESC, published_at DESC
      LIMIT 300`.catch(() => []);
    return rows.map((r) => ({
      uid: makeArchiveUid("hot", r.id),
      entityType: "hot",
      entityId: r.id,
      bucket: "filtered",
      reason: r.feedback_label,
      title: r.title_zh || r.title,
      subtitle: r.title_zh && r.title_zh !== r.title ? r.title : null,
      url: r.url,
      sourceName: r.feed_name,
      publishedAt: r.published_at.toISOString(),
      summary: r.summary,
      note: r.feedback_note,
      tags: Array.isArray(r.matched_tags) ? r.matched_tags : [],
      archivedAt: (r.published_at ?? r.fetched_at).toISOString(),
      meta: { label: r.feedback_label },
      actions: ["restore", "promote_useful", "toggle_noise", "edit_note", "attach_project"],
    }));
  },
  async archive(input) {
    const label: FeedbackLabel = input.reason === "noise" ? "noise" : "neutral";
    const res = await saveHotItemFeedback(input.entityId, { label, note: input.note ?? undefined });
    return { ok: res.ok, uid: makeArchiveUid("hot", input.entityId) };
  },
  async restore(entityId) {
    const res = await saveHotItemFeedback(entityId, { label: null });
    return { ok: res.ok };
  },
  async updateNote(entityId, note) {
    const res = await updateHotItemNoteOnly(entityId, note);
    return { ok: res.ok, note: res.feedbackNote };
  },
  async reclassify(entityId, next) {
    const label = next.reason as FeedbackLabel | undefined;
    if (!label || !["must_read", "useful", "neutral", "noise"].includes(label)) {
      return { ok: false, error: "invalid_label" };
    }
    const res = await saveHotItemFeedback(entityId, { label, note: next.note === undefined ? undefined : next.note });
    return { ok: res.ok };
  },
});

// ── 3. Clips (evobio_clips: archived_at IS NOT NULL) ───────────────────────────────────────
registerArchiveAdapter({
  type: "clip",
  label: "剪藏",
  defaultBucket: "completed",
  core: true,
  async list() {
    try {
      const rows = await sql<{
        id: string;
        kind: string;
        title: string;
        url: string | null;
        source_name: string;
        summary: string | null;
        note: string | null;
        tags: string[] | null;
        has_content: boolean;
        published_at: string | null;
        archived_at: Date;
      }[]>`
        SELECT id, kind, title, url, source_name, summary, note, tags, (length(coalesce(content_md, '')) > 0) AS has_content, published_at, archived_at
        FROM evobio_clips
        WHERE archived_at IS NOT NULL
        ORDER BY archived_at DESC
        LIMIT 300`;
      return rows.map((r) => ({
        uid: makeArchiveUid("clip", r.id),
        entityType: "clip",
        entityId: r.id,
        bucket: "completed",
        reason: "completed",
        title: r.title,
        subtitle: r.kind,
        url: r.url ?? "/clips",
        sourceName: r.source_name || r.kind,
        publishedAt: r.published_at ?? null,
        summary: r.summary,
        note: r.note,
        tags: Array.isArray(r.tags) ? r.tags : [],
        archivedAt: r.archived_at.toISOString(),
        meta: { kind: r.kind, hasContent: r.has_content },
        actions: ["restore", "edit_note", "attach_project", ...(r.has_content ? ["view_clip" as const] : []), "purge"],
      }));
    } catch (err) {
      if (isMissingSchemaError(err)) return [];
      throw err;
    }
  },
  async archive(input) {
    const ok = await setClipArchived(input.entityId, true, input.note ?? undefined);
    return { ok, uid: makeArchiveUid("clip", input.entityId), error: ok ? undefined : "clip_not_found_or_migration_pending" };
  },
  async restore(entityId) {
    const ok = await setClipArchived(entityId, false);
    return { ok, error: ok ? undefined : "clip_not_found" };
  },
  async updateNote(entityId, note) {
    const updated = await updateClip(entityId, { note });
    return { ok: Boolean(updated), note: updated?.note ?? null };
  },
  async purge(entityId) {
    const ok = await deleteClip(entityId);
    return { ok };
  },
});

// ── 4. Research Projects / Papers / Grants (evobio_research_projects: archived_at IS NOT NULL)
registerArchiveAdapter({
  type: "project",
  label: "论文与基金",
  defaultBucket: "completed",
  core: true,
  async list() {
    try {
      const rows = await sql<{
        id: string;
        title: string;
        kind: string;
        status: string;
        scientific_goal: string | null;
        notes: string | null;
        target_venue: string | null;
        current_version: string | null;
        archived_at: Date;
      }[]>`
        SELECT id, title, kind, status, scientific_goal, notes, target_venue, current_version, archived_at
        FROM evobio_research_projects
        WHERE archived_at IS NOT NULL
        ORDER BY archived_at DESC
        LIMIT 200`;
      return rows.map((r) => {
        const isCompleted = r.status === "completed" || r.status === "published" || r.status === "accepted" || r.status === "funded";
        return {
          uid: makeArchiveUid("project", r.id),
          entityType: "project",
          entityId: r.id,
          bucket: isCompleted ? "completed" : "shelved",
          reason: isCompleted ? (r.status === "published" ? "published" : "completed") : "paused",
          title: r.title,
          subtitle: [r.target_venue, r.current_version].filter(Boolean).join(" · ") || null,
          url: r.kind === "paper" ? "/my-research?tab=papers" : "/my-research?tab=grants",
          sourceName: r.kind === "paper" ? "论文稿件" : r.kind === "ongoing_grant" ? "在研基金" : "基金申报",
          summary: r.scientific_goal,
          note: r.notes,
          tags: [r.status],
          archivedAt: r.archived_at.toISOString(),
          meta: { kind: r.kind, status: r.status, targetVenue: r.target_venue, currentVersion: r.current_version },
          actions: ["restore", "edit_note", "export_md"],
        };
      });
    } catch (err) {
      if (isMissingSchemaError(err)) return [];
      throw err;
    }
  },
  async archive(input) {
    const ok = await setProjectArchived(input.entityId, true, input.note ?? undefined);
    return { ok, uid: makeArchiveUid("project", input.entityId), error: ok ? undefined : "project_not_found_or_migration_pending" };
  },
  async restore(entityId) {
    const ok = await setProjectArchived(entityId, false);
    return { ok };
  },
  async updateNote(entityId, note) {
    const ok = await updateWorkspaceProject(entityId, { notes: note });
    return { ok, note };
  },
});

// ── 5. Focal PIs / Labs (evobio_focal_labs: sync_status = 'hidden') ────────────────────────
registerArchiveAdapter({
  type: "lab",
  label: "大佬 PI",
  defaultBucket: "shelved",
  core: true,
  async list() {
    const rows = await sql<{
      slug: string;
      pi_name: string;
      lab_name: string;
      institution: string;
      domain: string;
      relevance_to_me: string | null;
      focus_areas: string[] | null;
      updated_at: Date;
    }[]>`
      SELECT slug, pi_name, lab_name, institution, domain, relevance_to_me, focus_areas, updated_at
      FROM evobio_focal_labs
      WHERE sync_status = 'hidden'
      ORDER BY updated_at DESC
      LIMIT 150`.catch(() => []);
    return rows.map((r) => ({
      uid: makeArchiveUid("lab", r.slug),
      entityType: "lab",
      entityId: r.slug,
      bucket: "shelved",
      reason: "hidden",
      title: `${r.pi_name}（${r.lab_name}）`,
      subtitle: r.institution,
      url: "/labs",
      sourceName: r.domain,
      summary: r.relevance_to_me,
      note: null,
      tags: Array.isArray(r.focus_areas) ? r.focus_areas.slice(0, 5) : [],
      archivedAt: r.updated_at.toISOString(),
      actions: ["restore"],
    }));
  },
  async archive(input) {
    const ok = await deleteFocalLab(input.entityId);
    return { ok, uid: makeArchiveUid("lab", input.entityId) };
  },
  async restore(entityId) {
    const res = await restoreFocalLab(entityId);
    return { ok: res.ok };
  },
});

// ── 6. Bookmarks (evobio_bookmarks: archived_at IS NOT NULL) ───────────────────────────────
registerArchiveAdapter({
  type: "bookmark",
  label: "收藏封存",
  defaultBucket: "completed",
  core: true,
  async list() {
    try {
      const rows = await sql<{
        article_id: string;
        title: string;
        summary: string | null;
        source_name: string;
        published_at: string | null;
        score: number | null;
        tags: string[] | null;
        note: string | null;
        archived_at: Date;
      }[]>`
        SELECT article_id, title, summary, source_name, published_at, score, tags, note, archived_at
        FROM evobio_bookmarks
        WHERE archived_at IS NOT NULL
        ORDER BY archived_at DESC
        LIMIT 300`;
      return rows.map((r) => ({
        uid: makeArchiveUid("bookmark", r.article_id),
        entityType: "bookmark",
        entityId: r.article_id,
        bucket: "completed",
        reason: "done",
        title: r.title,
        url: r.article_id.startsWith("hot-item:") || r.article_id.startsWith("pi-work:") ? null : `/items/${r.article_id}`,
        sourceName: r.source_name,
        publishedAt: r.published_at ?? null,
        summary: r.summary,
        note: r.note,
        tags: Array.isArray(r.tags) ? r.tags : [],
        scientificScore: r.score ?? null,
        archivedAt: r.archived_at.toISOString(),
        actions: [
          "restore",
          "edit_note",
          "attach_project",
          ...(!r.article_id.startsWith("hot-item:") && !r.article_id.startsWith("pi-work:") ? ["preview" as const] : []),
          "purge",
        ],
      }));
    } catch (err) {
      if (isMissingSchemaError(err)) return [];
      throw err;
    }
  },
  async archive(input) {
    const ok = await setBookmarkArchived(input.entityId, true, input.note ?? undefined);
    return { ok, uid: makeArchiveUid("bookmark", input.entityId), error: ok ? undefined : "bookmark_not_found_or_migration_pending" };
  },
  async restore(entityId) {
    const ok = await setBookmarkArchived(entityId, false);
    return { ok };
  },
  async updateNote(entityId, note) {
    const res = await updateBookmarkMeta(entityId, { note });
    return { ok: res.ok, note: res.item?.note ?? note };
  },
  async purge(entityId) {
    const res = await deleteBookmark(entityId);
    return { ok: res.ok };
  },
});

// ── 7. Generic Archive Table Helper (software, dataset, note, custom & future types) ───────
async function listGenericByType(entityType: string): Promise<ArchiveUnifiedEntry[]> {
  try {
    const rows = await sql<{
      uid: string;
      entity_type: string;
      entity_id: string;
      bucket: string;
      reason: string;
      title: string;
      subtitle: string | null;
      url: string | null;
      source_name: string | null;
      summary: string | null;
      note: string | null;
      tags: string[] | null;
      payload: Record<string, unknown> | null;
      archived_at: Date;
    }[]>`
      SELECT uid, entity_type, entity_id, bucket, reason, title, subtitle, url, source_name, summary, note, tags, payload, archived_at
      FROM evobio_archive_entries
      WHERE entity_type = ${entityType} AND restored_at IS NULL
      ORDER BY archived_at DESC
      LIMIT 300`;
    return rows.map((r) => ({
      uid: r.uid,
      entityType: r.entity_type,
      entityId: r.entity_id,
      bucket: normalizeArchiveBucket(r.bucket, "shelved"),
      reason: r.reason || "archived",
      title: r.title,
      subtitle: r.subtitle ?? null,
      url: r.url ?? null,
      sourceName: r.source_name ?? null,
      summary: r.summary ?? null,
      note: r.note ?? null,
      tags: Array.isArray(r.tags) ? r.tags : [],
      archivedAt: r.archived_at.toISOString(),
      meta: r.payload ?? {},
      actions: ["restore", "edit_note", "attach_project", "purge"],
    }));
  } catch (err) {
    if (isMissingSchemaError(err)) return [];
    throw err;
  }
}

async function archiveGeneric(input: ArchiveWriteInput, fallbackBucket: ArchiveBucket): Promise<{ ok: boolean; uid?: string; error?: string }> {
  const uid = makeArchiveUid(input.entityType, input.entityId);
  const bucket = normalizeArchiveBucket(input.bucket, fallbackBucket);
  const reason = (input.reason ?? (bucket === "completed" ? "completed" : bucket === "filtered" ? "neutral" : "ignored")).slice(0, 48);
  const title = input.title.trim().slice(0, 260) || uid;
  const tags = Array.isArray(input.tags) ? input.tags.filter((t): t is string => typeof t === "string" && t.trim().length > 0).slice(0, 12) : [];
  try {
    await sql`
      INSERT INTO evobio_archive_entries (
        uid, entity_type, entity_id, bucket, reason, title, subtitle, url, source_name, summary, note, tags, payload, archived_at, restored_at
      )
      VALUES (
        ${uid},
        ${input.entityType.trim().toLowerCase().slice(0, 48)},
        ${input.entityId.trim().slice(0, 200)},
        ${bucket},
        ${reason},
        ${title},
        ${input.subtitle?.trim().slice(0, 200) || null},
        ${input.url?.trim().slice(0, 600) || null},
        ${input.sourceName?.trim().slice(0, 120) || null},
        ${input.summary?.trim().slice(0, 1000) || null},
        ${input.note?.trim().slice(0, 1000) || null},
        ${tags},
        ${JSON.stringify(input.payload ?? {})}::jsonb,
        now(),
        NULL
      )
      ON CONFLICT (uid) DO UPDATE SET
        bucket = EXCLUDED.bucket,
        reason = EXCLUDED.reason,
        title = EXCLUDED.title,
        subtitle = COALESCE(EXCLUDED.subtitle, evobio_archive_entries.subtitle),
        url = COALESCE(EXCLUDED.url, evobio_archive_entries.url),
        source_name = COALESCE(EXCLUDED.source_name, evobio_archive_entries.source_name),
        summary = COALESCE(EXCLUDED.summary, evobio_archive_entries.summary),
        note = COALESCE(EXCLUDED.note, evobio_archive_entries.note),
        tags = EXCLUDED.tags,
        payload = EXCLUDED.payload,
        archived_at = now(),
        restored_at = NULL`;
    return { ok: true, uid };
  } catch (err) {
    if (isMissingSchemaError(err)) {
      return { ok: false, error: "数据库尚未执行 0374 归档表迁移，请部署重启后重试。" };
    }
    throw err;
  }
}

async function restoreGeneric(entityType: string, entityId: string): Promise<{ ok: boolean; error?: string }> {
  const uid = makeArchiveUid(entityType, entityId);
  try {
    const res = await sql`
      UPDATE evobio_archive_entries SET restored_at = now() WHERE uid = ${uid} RETURNING uid`;
    return { ok: res.length > 0 };
  } catch (err) {
    if (isMissingSchemaError(err)) return { ok: false, error: "migration_pending" };
    throw err;
  }
}

async function updateGenericNote(entityType: string, entityId: string, note: string | null): Promise<{ ok: boolean; note: string | null }> {
  const uid = makeArchiveUid(entityType, entityId);
  const cleanNote = note && note.trim() ? note.trim().slice(0, 1000) : null;
  try {
    const res = await sql`
      UPDATE evobio_archive_entries SET note = ${cleanNote} WHERE uid = ${uid} RETURNING uid`;
    return { ok: res.length > 0, note: cleanNote };
  } catch (err) {
    if (isMissingSchemaError(err)) return { ok: false, note: cleanNote };
    throw err;
  }
}

async function reclassifyGeneric(
  entityType: string,
  entityId: string,
  next: { bucket?: ArchiveBucket; reason?: string; note?: string | null },
): Promise<{ ok: boolean; error?: string }> {
  const uid = makeArchiveUid(entityType, entityId);
  try {
    const res = await sql`
      UPDATE evobio_archive_entries SET
        bucket = COALESCE(${next.bucket ?? null}, bucket),
        reason = COALESCE(${next.reason ?? null}, reason),
        note = CASE WHEN ${next.note !== undefined} THEN ${next.note?.trim().slice(0, 1000) || null} ELSE note END
      WHERE uid = ${uid}
      RETURNING uid`;
    return { ok: res.length > 0 };
  } catch (err) {
    if (isMissingSchemaError(err)) return { ok: false, error: "migration_pending" };
    throw err;
  }
}

async function purgeGeneric(entityType: string, entityId: string): Promise<{ ok: boolean; error?: string }> {
  const uid = makeArchiveUid(entityType, entityId);
  try {
    const res = await sql`DELETE FROM evobio_archive_entries WHERE uid = ${uid} RETURNING uid`;
    return { ok: res.length > 0 };
  } catch (err) {
    if (isMissingSchemaError(err)) return { ok: false, error: "migration_pending" };
    throw err;
  }
}

function makeGenericAdapter(type: string, label: string, defaultBucket: ArchiveBucket, core: boolean): ArchiveAdapter {
  return {
    type,
    label,
    defaultBucket,
    core,
    list: () => listGenericByType(type),
    archive: (input) => archiveGeneric(input, defaultBucket),
    restore: (entityId) => restoreGeneric(type, entityId),
    updateNote: (entityId, note) => updateGenericNote(type, entityId, note),
    reclassify: (entityId, next) => reclassifyGeneric(type, entityId, next),
    purge: (entityId) => purgeGeneric(type, entityId),
  };
}

registerArchiveAdapter(makeGenericAdapter("software", "软件", "shelved", false));
registerArchiveAdapter(makeGenericAdapter("dataset", "数据资源", "shelved", false));
registerArchiveAdapter(makeGenericAdapter("note", "研究笔记", "completed", false));
registerArchiveAdapter(makeGenericAdapter("custom", "自定义", "shelved", false));

function resolveAdapter(entityType: string): ArchiveAdapter {
  const key = entityType.trim().toLowerCase() || "custom";
  return adapters.get(key) ?? makeGenericAdapter(key, key, "shelved", false);
}

export async function queryUnifiedArchive(opts: {
  type?: string;
  bucket?: string;
  reason?: string;
  label?: string; // legacy support: neutral | noise
  q?: string;
  sort?: string;
  limit?: number;
  offset?: number;
} = {}): Promise<UnifiedArchiveResponse> {
  const registered = listArchiveAdapters();
  const lists = await Promise.all(registered.map((a) => a.list().catch(() => [] as ArchiveUnifiedEntry[])));

  // Also include any dynamically stored future entity types in evobio_archive_entries
  const registeredKeys = new Set(registered.map((a) => a.type));
  const registeredArr = [...registeredKeys];
  const extraRows = await sql<{
    uid: string;
    entity_type: string;
    entity_id: string;
    bucket: string;
    reason: string;
    title: string;
    subtitle: string | null;
    url: string | null;
    source_name: string | null;
    summary: string | null;
    note: string | null;
    tags: string[] | null;
    payload: Record<string, unknown> | null;
    archived_at: Date;
  }[]>`
    SELECT uid, entity_type, entity_id, bucket, reason, title, subtitle, url, source_name, summary, note, tags, payload, archived_at
    FROM evobio_archive_entries
    WHERE restored_at IS NULL
      AND NOT (entity_type = ANY(${registeredArr}::text[]))
    ORDER BY archived_at DESC
    LIMIT 300`.catch(() => []);
  const extraEntries: ArchiveUnifiedEntry[] = extraRows
    .map((r) => ({
      uid: r.uid,
      entityType: r.entity_type,
      entityId: r.entity_id,
      bucket: normalizeArchiveBucket(r.bucket, "shelved"),
      reason: r.reason || "archived",
      title: r.title,
      subtitle: r.subtitle ?? null,
      url: r.url ?? null,
      sourceName: r.source_name ?? null,
      summary: r.summary ?? null,
      note: r.note ?? null,
      tags: Array.isArray(r.tags) ? r.tags : [],
      archivedAt: r.archived_at.toISOString(),
      meta: r.payload ?? {},
      actions: ["restore", "edit_note", "attach_project", "purge"],
    }));

  const allEntries = [...lists.flat(), ...extraEntries];
  const byBucket: Record<ArchiveBucket, number> = { filtered: 0, completed: 0, shelved: 0 };
  const byType: Record<string, number> = {};
  for (const e of allEntries) {
    byBucket[e.bucket] = (byBucket[e.bucket] ?? 0) + 1;
    byType[e.entityType] = (byType[e.entityType] ?? 0) + 1;
  }

  const registeredTypes: ArchiveRegisteredType[] = registered.map((a) => ({
    type: a.type,
    label: a.label,
    defaultBucket: a.defaultBucket,
    count: byType[a.type] ?? 0,
    core: a.core,
  }));
  for (const t of Object.keys(byType)) {
    if (!registeredKeys.has(t)) {
      registeredTypes.push({ type: t, label: t, defaultBucket: "shelved", count: byType[t] ?? 0, core: false });
    }
  }

  // Legacy ?label=neutral|noise maps to paper + reason
  const legacyLabel = opts.label === "neutral" || opts.label === "noise" ? opts.label : null;
  const typeFilter = opts.type && opts.type !== "all" ? opts.type : legacyLabel ? "paper" : "all";
  const bucketFilter: "all" | ArchiveBucket =
    opts.bucket === "filtered" || opts.bucket === "completed" || opts.bucket === "shelved"
      ? opts.bucket
      : "all";
  const reasonFilter = opts.reason && opts.reason !== "all" ? opts.reason : legacyLabel ?? "all";
  const keyword = opts.q?.trim().toLowerCase() ?? "";
  const sort = opts.sort === "score" ? "score" : "recent";
  const safeLimit = Math.max(1, Math.min(opts.limit ?? 48, 200));
  const safeOffset = Math.max(0, Math.min(Math.floor(opts.offset ?? 0), 20_000));

  const filtered = allEntries.filter((e) => {
    if (typeFilter !== "all" && e.entityType !== typeFilter) return false;
    if (bucketFilter !== "all" && e.bucket !== bucketFilter) return false;
    if (reasonFilter !== "all" && e.reason !== reasonFilter) return false;
    if (keyword) {
      const hay = `${e.title} ${e.subtitle ?? ""} ${e.sourceName ?? ""} ${e.summary ?? ""} ${e.note ?? ""} ${e.tags.join(" ")}`.toLowerCase();
      if (!hay.includes(keyword)) return false;
    }
    return true;
  });

  filtered.sort((a, b) => {
    if (sort === "score") {
      const sa = (a.scientificScore ?? 0) + (a.relevanceScore ?? 0);
      const sb = (b.scientificScore ?? 0) + (b.relevanceScore ?? 0);
      if (sa !== sb) return sb - sa;
    }
    return Date.parse(b.archivedAt) - Date.parse(a.archivedAt);
  });

  const pageItems = filtered.slice(safeOffset, safeOffset + safeLimit);
  return {
    type: typeFilter,
    bucket: bucketFilter,
    reason: reasonFilter,
    counts: { total: allEntries.length, byBucket, byType },
    registeredTypes,
    noiseInsights: summarizeNoiseInsights(allEntries),
    items: pageItems,
    total: filtered.length,
    limit: safeLimit,
    offset: safeOffset,
    hasMore: safeOffset + pageItems.length < filtered.length,
  };
}

export async function archiveAnyItem(input: ArchiveWriteInput): Promise<{ ok: boolean; uid?: string; error?: string }> {
  const adapter = resolveAdapter(input.entityType);
  if (!adapter.archive) return archiveGeneric(input, adapter.defaultBucket);
  return adapter.archive(input);
}

export async function restoreArchiveItems(
  items: ReadonlyArray<{ entityType: string; entityId: string }>,
): Promise<{ ok: boolean; restored: number; failed: Array<{ uid: string; error?: string }> }> {
  let restored = 0;
  const failed: Array<{ uid: string; error?: string }> = [];
  for (const it of items.slice(0, 100)) {
    const adapter = resolveAdapter(it.entityType);
    const res = await adapter.restore(it.entityId);
    if (res.ok) restored++;
    else failed.push({ uid: makeArchiveUid(it.entityType, it.entityId), error: res.error });
  }
  return { ok: failed.length === 0 || restored > 0, restored, failed };
}

export async function updateArchiveEntryNote(
  entityType: string,
  entityId: string,
  note: string | null,
): Promise<{ ok: boolean; note: string | null }> {
  const adapter = resolveAdapter(entityType);
  if (!adapter.updateNote) return { ok: false, note: null };
  return adapter.updateNote(entityId, note);
}

export async function reclassifyArchiveEntry(
  entityType: string,
  entityId: string,
  next: { bucket?: ArchiveBucket; reason?: string; note?: string | null },
): Promise<{ ok: boolean; error?: string }> {
  const adapter = resolveAdapter(entityType);
  if (!adapter.reclassify) return { ok: false, error: "reclassify_unsupported" };
  return adapter.reclassify(entityId, next);
}

export async function purgeArchiveEntry(
  entityType: string,
  entityId: string,
): Promise<{ ok: boolean; error?: string }> {
  const adapter = resolveAdapter(entityType);
  if (!adapter.purge) return { ok: false, error: "purge_unsupported" };
  return adapter.purge(entityId);
}

export async function exportUnifiedArchiveMarkdown(opts: {
  type?: string;
  bucket?: string;
  reason?: string;
  q?: string;
} = {}): Promise<{ filename: string; markdown: string; count: number }> {
  const res = await queryUnifiedArchive({ ...opts, limit: 200, offset: 0 });
  const markdown = buildArchiveExportMarkdown(res.items);
  const tag = res.type !== "all" ? res.type : res.bucket !== "all" ? res.bucket : "all";
  return { filename: `evobio-archive-${tag}.md`, markdown, count: res.items.length };
}
