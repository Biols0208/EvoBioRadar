// Local PostgreSQL + atomic local JSON disk persistence for EvoBioRadar reader bookmarks.
import { readFile } from "node:fs/promises";
import path from "node:path";
import { config } from "@aihot/backend/config";
import { sql } from "@aihot/backend/db";
import { atomicWriteText } from "./atomic-file.ts";
import {
  buildBookmarksDiskSnapshot,
  mergeBookmarkLists,
  normalizeBookmarkNote,
  normalizeBookmarkStatus,
  normalizeBookmarkTags,
  parseBookmarksDiskSnapshot,
  type LocalBookmark,
} from "./bookmarks-math.ts";
import { classifyBookmarkContentKind, type ContentKind } from "./content-kind.ts";
import {
  buildStarredBibtexBundle,
  buildStarredMarkdownBundle,
  type CitationInput,
} from "../shared/citation.ts";

interface BookmarkRow {
  article_id: string;
  title: string;
  summary: string | null;
  source_name: string;
  published_at: string | null;
  score: number | null;
  ai_selected: boolean;
  saved_at: Date | string;
  tags: string[] | null;
  note: string | null;
  reading_status: string | null;
  archived_at?: Date | string | null;
}

const DEFAULT_DISPLAY_JSON_FILE = ".data/bookmarks/evobio-bookmarks.json";

function primarySnapshotPath(): string {
  return path.join(config.dataDir, "evobio-bookmarks.json");
}

function mirrorSnapshotPath(): string {
  return process.env.EVOBIO_BOOKMARKS_MIRROR_FILE?.trim() || path.join(config.dataDir, "bookmarks", "evobio-bookmarks.json");
}

function rowToBookmark(row: BookmarkRow): LocalBookmark {
  const savedAt = row.saved_at instanceof Date ? row.saved_at.toISOString() : new Date(String(row.saved_at)).toISOString();
  const archivedAt = row.archived_at
    ? (row.archived_at instanceof Date ? row.archived_at.toISOString() : new Date(String(row.archived_at)).toISOString())
    : null;
  return {
    id: row.article_id,
    title: row.title,
    summary: row.summary,
    sourceName: row.source_name,
    savedAt,
    publishedAt: row.published_at,
    score: row.score,
    aiSelected: row.ai_selected,
    tags: Array.isArray(row.tags) ? row.tags : [],
    note: row.note ?? null,
    readingStatus: normalizeBookmarkStatus(row.reading_status),
    ...(archivedAt !== null ? { archivedAt } : {}),
  };
}

let bookmarkSnapshotQueue: Promise<void> = Promise.resolve();

async function atomicWriteJson(filePath: string, content: string): Promise<void> {
  await atomicWriteText(filePath, content);
}

async function writeBookmarksSnapshotToDisk(items: readonly LocalBookmark[]): Promise<{
  primaryPath: string;
  mirrorPath: string;
  updatedAt: string;
}> {
  const snapshot = buildBookmarksDiskSnapshot(items);
  const json = `${JSON.stringify(snapshot, null, 2)}\n`;
  const primaryPath = primarySnapshotPath();
  const mirrorPath = mirrorSnapshotPath();
  const job = bookmarkSnapshotQueue.then(async () => {
    try {
      await atomicWriteJson(primaryPath, json);
    } catch (err) {
      console.warn("[evobio.bookmarks] Failed to write primary JSON snapshot:", err);
    }
    if (mirrorPath !== primaryPath) {
      try {
        await atomicWriteJson(mirrorPath, json);
      } catch (err) {
        console.warn("[evobio.bookmarks] Failed to write mirror JSON snapshot:", err);
      }
    }
  });
  bookmarkSnapshotQueue = job.catch(() => {});
  await job;
  return { primaryPath, mirrorPath, updatedAt: snapshot.updatedAt };
}

function isMissingBookmarkArchivedColError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const code = (err as { code?: unknown }).code;
  const msg = err instanceof Error ? err.message : String(err);
  return code === "42703" || /column .*archived_at.* does not exist/i.test(msg);
}

async function readAllBookmarksFromDb(opts?: { includeArchived?: boolean; limit?: number }): Promise<LocalBookmark[]> {
  const includeArchived = Boolean(opts?.includeArchived);
  const limitSql = typeof opts?.limit === "number" && Number.isFinite(opts.limit)
    ? sql`LIMIT ${Math.max(1, Math.floor(opts.limit))}`
    : sql``;
  let rows: BookmarkRow[];
  try {
    rows = await sql<BookmarkRow[]>`
      SELECT article_id, title, summary, source_name, published_at, score, ai_selected, saved_at, tags, note, reading_status, archived_at
      FROM evobio_bookmarks
      ${includeArchived ? sql`` : sql`WHERE archived_at IS NULL`}
      ORDER BY saved_at DESC
      ${limitSql}`;
  } catch (err) {
    if (!isMissingBookmarkArchivedColError(err)) throw err;
    rows = await sql<BookmarkRow[]>`
      SELECT article_id, title, summary, source_name, published_at, score, ai_selected, saved_at, tags, note, reading_status
      FROM evobio_bookmarks
      ORDER BY saved_at DESC
      ${limitSql}`;
  }
  return rows.map(rowToBookmark);
}

export async function setBookmarkArchived(articleId: string, archived: boolean, note?: string | null): Promise<boolean> {
  try {
    const cleanNote = note === undefined ? undefined : normalizeBookmarkNote(note);
    const res = await sql`
      UPDATE evobio_bookmarks
      SET archived_at = ${archived ? sql`now()` : sql`NULL`},
          note = CASE WHEN ${cleanNote !== undefined} THEN ${cleanNote ?? null} ELSE note END,
          updated_at = now()
      WHERE article_id = ${articleId}
      RETURNING article_id`;
    if (res.length === 0) return false;
    const all = await readAllBookmarksFromDb({ includeArchived: true });
    await writeBookmarksSnapshotToDisk(all);
    return true;
  } catch (err) {
    if (isMissingBookmarkArchivedColError(err)) return false;
    throw err;
  }
}

async function readDiskCandidates(): Promise<LocalBookmark[]> {
  const candidates = [mirrorSnapshotPath(), primarySnapshotPath()];
  let merged: LocalBookmark[] = [];
  for (const filePath of candidates) {
    try {
      const text = await readFile(filePath, "utf8");
      const parsed = parseBookmarksDiskSnapshot(text);
      if (parsed.length > 0) merged = mergeBookmarkLists(merged, parsed);
    } catch {
      // Ignore missing or unreadable snapshot files.
    }
  }
  return merged;
}

export async function hydrateBookmarksFromDiskIfEmpty(): Promise<{ hydrated: number }> {
  const [countRow] = await sql<{ n: number }[]>`SELECT count(*)::int AS n FROM evobio_bookmarks`;
  if ((countRow?.n ?? 0) > 0) return { hydrated: 0 };

  const diskItems = await readDiskCandidates();
  if (diskItems.length === 0) return { hydrated: 0 };

  let hydrated = 0;
  try {
    await sql.begin(async (tx) => {
      for (const item of diskItems) {
        const res = await tx`
          INSERT INTO evobio_bookmarks (
            article_id, title, summary, source_name, published_at, score, ai_selected, saved_at, tags, note, reading_status, archived_at, updated_at
          ) VALUES (
            ${item.id}, ${item.title}, ${item.summary}, ${item.sourceName}, ${item.publishedAt},
            ${item.score}, ${item.aiSelected}, ${item.savedAt}::timestamptz, ${item.tags}, ${item.note}, ${item.readingStatus}, ${item.archivedAt ?? null}::timestamptz, now()
          )
          ON CONFLICT (article_id) DO NOTHING`;
        hydrated += res.count;
      }
    });
  } catch (err) {
    if (!isMissingBookmarkArchivedColError(err)) throw err;
    hydrated = 0;
    await sql.begin(async (tx) => {
      for (const item of diskItems) {
        const res = await tx`
          INSERT INTO evobio_bookmarks (
            article_id, title, summary, source_name, published_at, score, ai_selected, saved_at, tags, note, reading_status, updated_at
          ) VALUES (
            ${item.id}, ${item.title}, ${item.summary}, ${item.sourceName}, ${item.publishedAt},
            ${item.score}, ${item.aiSelected}, ${item.savedAt}::timestamptz, ${item.tags}, ${item.note}, ${item.readingStatus}, now()
          )
          ON CONFLICT (article_id) DO NOTHING`;
        hydrated += res.count;
      }
    });
  }
  if (hydrated > 0) {
    const all = await readAllBookmarksFromDb({ includeArchived: true });
    await writeBookmarksSnapshotToDisk(all);
  }
  return { hydrated };
}

export interface EnrichedBookmarkItem extends LocalBookmark {
  originalTitle?: string | null;
  hasInsights?: boolean;
  doi?: string | null;
  journal?: string | null;
  feedbackLabel?: string | null;
  feedbackNote?: string | null;
  contentKind?: ContentKind;
  projectNames?: string[];
}

export async function listBookmarks(): Promise<{
  items: EnrichedBookmarkItem[];
  archivedIds: string[];
  count: number;
  jsonFile: string;
  dataDirFile: string;
}> {
  const archivedIds = (
    await sql<{ article_id: string }[]>`
      SELECT article_id FROM evobio_bookmarks WHERE archived_at IS NOT NULL`.catch(() => [])
  ).map((r) => r.article_id);
  let items = await readAllBookmarksFromDb();
  if (items.length === 0 && archivedIds.length === 0) {
    const { hydrated } = await hydrateBookmarksFromDiskIfEmpty();
    if (hydrated > 0) items = await readAllBookmarksFromDb();
  }
  const ids = items.map((x) => x.id);
  const enrichMap = new Map<string, {
    originalTitle: string | null;
    hasInsights: boolean;
    doi: string | null;
    journal: string | null;
    feedbackLabel: string | null;
    feedbackNote: string | null;
    sourceId: string | null;
    sourceTags: string[] | null;
    url: string | null;
    versionStatus: string | null;
    isPreprint: boolean | null;
  }>();
  const hotMetaMap = new Map<string, {
    feedId: string;
    feedName: string;
    url: string;
    title: string;
    titleZh: string | null;
    feedbackLabel: string | null;
    feedbackNote: string | null;
  }>();
  const projectNamesMap = new Map<string, string[]>();
  const noteCountMap = new Map<string, number>();

  if (ids.length > 0) {
    const hotIds = ids.filter((id) => id.startsWith("hot-item:")).map((id) => id.slice("hot-item:".length));
    const [metaRows, projRows, hotRows, noteCountRows] = await Promise.all([
      sql<{
        article_id: string;
        raw_title: string | null;
        raw_url: string | null;
        source_id: string | null;
        source_tags: string[] | null;
        pub_title: string | null;
        pub_original_title: string | null;
        has_insights: boolean;
        doi: string | null;
        journal: string | null;
        version_status: string | null;
        is_preprint: boolean | null;
        feedback_label: string | null;
        feedback_note: string | null;
      }[]>`
        SELECT
          u.article_id,
          a.title AS raw_title,
          a.url AS raw_url,
          a.source_id,
          s.tags AS source_tags,
          p.title AS pub_title,
          p.original_title AS pub_original_title,
          (m.insights IS NOT NULL) AS has_insights,
          m.doi,
          m.journal,
          m.version_status,
          m.is_preprint,
          f.label AS feedback_label,
          f.note AS feedback_note
        FROM unnest(${ids}::text[]) AS u(article_id)
        LEFT JOIN articles a ON a.id = u.article_id
        LEFT JOIN sources s ON s.id = a.source_id
        LEFT JOIN publications p ON p.article_id = u.article_id
        LEFT JOIN evobio_paper_metadata m ON m.article_id = u.article_id
        LEFT JOIN evobio_reading_feedback f ON f.article_id = u.article_id`,
      sql<{ item_key: string; project_title: string }[]>`
        SELECT pi.item_key, rp.title AS project_title
        FROM evobio_project_items pi
        JOIN evobio_research_projects rp ON rp.id = pi.project_id
        WHERE pi.item_key = ANY(${ids}::text[])
        ORDER BY pi.added_at DESC`,
      hotIds.length > 0
        ? sql<{
            id: string;
            feed_id: string;
            feed_name: string;
            url: string;
            title: string;
            title_zh: string | null;
            feedback_label: string | null;
            feedback_note: string | null;
          }[]>`
            SELECT id, feed_id, feed_name, url, title, title_zh, feedback_label, feedback_note
            FROM evobio_hot_items
            WHERE id = ANY(${hotIds}::text[])`
        : Promise.resolve([]),
      sql<{ article_id: string; n: number }[]>`
        SELECT article_id, count(*)::int AS n
        FROM evobio_research_notes
        WHERE article_id = ANY(${ids}::text[])
        GROUP BY article_id`.catch(() => []),
    ]);

    for (const r of metaRows) {
      const orig = r.pub_original_title?.trim()
        || (r.raw_title && r.pub_title && r.raw_title.trim().toLowerCase() !== r.pub_title.trim().toLowerCase() ? r.raw_title.trim() : null);
      enrichMap.set(r.article_id, {
        originalTitle: orig,
        hasInsights: Boolean(r.has_insights),
        doi: r.doi,
        journal: r.journal,
        feedbackLabel: r.feedback_label,
        feedbackNote: r.feedback_note,
        sourceId: r.source_id,
        sourceTags: r.source_tags,
        url: r.raw_url,
        versionStatus: r.version_status,
        isPreprint: r.is_preprint,
      });
    }
    for (const p of projRows) {
      const list = projectNamesMap.get(p.item_key) ?? [];
      if (!list.includes(p.project_title)) list.push(p.project_title);
      projectNamesMap.set(p.item_key, list);
    }
    for (const h of hotRows) {
      hotMetaMap.set(h.id, {
        feedId: h.feed_id,
        feedName: h.feed_name,
        url: h.url,
        title: h.title,
        titleZh: h.title_zh,
        feedbackLabel: h.feedback_label,
        feedbackNote: h.feedback_note,
      });
    }
    for (const nr of noteCountRows) {
      noteCountMap.set(nr.article_id, nr.n);
    }
  }
  return {
    items: items.map((it) => {
      const extra = enrichMap.get(it.id);
      const hot = it.id.startsWith("hot-item:") ? hotMetaMap.get(it.id.slice("hot-item:".length)) : undefined;
      const contentKind = classifyBookmarkContentKind({
        id: it.id,
        sourceName: hot?.feedName ?? it.sourceName,
        sourceId: extra?.sourceId ?? null,
        sourceTags: extra?.sourceTags ?? null,
        feedId: hot?.feedId ?? null,
        url: hot?.url ?? extra?.url ?? null,
        doi: extra?.doi ?? null,
        journal: extra?.journal ?? null,
        versionStatus: extra?.versionStatus ?? null,
        isPreprint: extra?.isPreprint ?? null,
        title: hot?.title ?? it.title,
        summary: it.summary,
      });
      const hotOrig = hot?.titleZh && hot.title && hot.titleZh.trim().toLowerCase() !== hot.title.trim().toLowerCase()
        ? hot.title.trim()
        : null;
      return {
        ...it,
        originalTitle: extra?.originalTitle ?? hotOrig ?? null,
        hasInsights: extra?.hasInsights ?? false,
        doi: extra?.doi ?? null,
        journal: extra?.journal ?? null,
        feedbackLabel: extra?.feedbackLabel ?? hot?.feedbackLabel ?? null,
        feedbackNote: extra?.feedbackNote ?? hot?.feedbackNote ?? null,
        contentKind,
        projectNames: projectNamesMap.get(it.id) ?? [],
        noteCount: noteCountMap.get(it.id) ?? 0,
      };
    }),
    archivedIds,
    count: items.length,
    jsonFile: DEFAULT_DISPLAY_JSON_FILE,
    dataDirFile: primarySnapshotPath(),
  };
}

export async function upsertBookmark(item: LocalBookmark): Promise<{
  ok: true;
  count: number;
  updatedAt: string;
}> {
  await sql`
    INSERT INTO evobio_bookmarks (
      article_id, title, summary, source_name, published_at, score, ai_selected, saved_at, tags, note, reading_status, updated_at
    ) VALUES (
      ${item.id}, ${item.title}, ${item.summary}, ${item.sourceName}, ${item.publishedAt},
      ${item.score}, ${item.aiSelected}, ${item.savedAt}::timestamptz, ${item.tags}, ${item.note}, ${item.readingStatus}, now()
    )
    ON CONFLICT (article_id) DO UPDATE SET
      title = EXCLUDED.title,
      summary = COALESCE(EXCLUDED.summary, evobio_bookmarks.summary),
      source_name = CASE WHEN EXCLUDED.source_name <> '' THEN EXCLUDED.source_name ELSE evobio_bookmarks.source_name END,
      published_at = COALESCE(EXCLUDED.published_at, evobio_bookmarks.published_at),
      score = COALESCE(EXCLUDED.score, evobio_bookmarks.score),
      ai_selected = EXCLUDED.ai_selected,
      saved_at = GREATEST(evobio_bookmarks.saved_at, EXCLUDED.saved_at),
      tags = CASE WHEN cardinality(EXCLUDED.tags) > 0 THEN EXCLUDED.tags ELSE evobio_bookmarks.tags END,
      note = COALESCE(EXCLUDED.note, evobio_bookmarks.note),
      reading_status = CASE WHEN EXCLUDED.reading_status <> 'to_read' THEN EXCLUDED.reading_status ELSE evobio_bookmarks.reading_status END,
      updated_at = now()`;
  const [allActive, allWithArchived] = await Promise.all([
    readAllBookmarksFromDb(),
    readAllBookmarksFromDb({ includeArchived: true }),
  ]);
  const { updatedAt } = await writeBookmarksSnapshotToDisk(allWithArchived);
  return { ok: true, count: allActive.length, updatedAt };
}

export async function syncBookmarks(incoming: readonly LocalBookmark[]): Promise<{
  ok: true;
  upserted: number;
  count: number;
  items: LocalBookmark[];
  updatedAt: string;
}> {
  const capped = mergeBookmarkLists(incoming, [], 500);
  if (capped.length > 0) {
    await sql.begin(async (tx) => {
      for (const item of capped) {
        await tx`
          INSERT INTO evobio_bookmarks (
            article_id, title, summary, source_name, published_at, score, ai_selected, saved_at, tags, note, reading_status, updated_at
          ) VALUES (
            ${item.id}, ${item.title}, ${item.summary}, ${item.sourceName}, ${item.publishedAt},
            ${item.score}, ${item.aiSelected}, ${item.savedAt}::timestamptz, ${item.tags}, ${item.note}, ${item.readingStatus}, now()
          )
          ON CONFLICT (article_id) DO UPDATE SET
            title = EXCLUDED.title,
            summary = COALESCE(EXCLUDED.summary, evobio_bookmarks.summary),
            source_name = CASE WHEN EXCLUDED.source_name <> '' THEN EXCLUDED.source_name ELSE evobio_bookmarks.source_name END,
            published_at = COALESCE(EXCLUDED.published_at, evobio_bookmarks.published_at),
            score = COALESCE(EXCLUDED.score, evobio_bookmarks.score),
            ai_selected = EXCLUDED.ai_selected,
            saved_at = GREATEST(evobio_bookmarks.saved_at, EXCLUDED.saved_at),
            tags = CASE WHEN cardinality(EXCLUDED.tags) > 0 THEN EXCLUDED.tags ELSE evobio_bookmarks.tags END,
            note = COALESCE(EXCLUDED.note, evobio_bookmarks.note),
            reading_status = CASE WHEN EXCLUDED.reading_status <> 'to_read' THEN EXCLUDED.reading_status ELSE evobio_bookmarks.reading_status END,
            updated_at = now()`;
      }
    });
  }
  const [allActive, allWithArchived] = await Promise.all([
    readAllBookmarksFromDb(),
    readAllBookmarksFromDb({ includeArchived: true }),
  ]);
  const { updatedAt } = await writeBookmarksSnapshotToDisk(allWithArchived);
  return { ok: true, upserted: capped.length, count: allActive.length, items: allActive, updatedAt };
}

export async function deleteBookmark(articleId: string): Promise<{
  ok: true;
  removed: boolean;
  count: number;
  updatedAt: string;
}> {
  const res = await sql`DELETE FROM evobio_bookmarks WHERE article_id = ${articleId}`;
  const [allActive, allWithArchived] = await Promise.all([
    readAllBookmarksFromDb(),
    readAllBookmarksFromDb({ includeArchived: true }),
  ]);
  const { updatedAt } = await writeBookmarksSnapshotToDisk(allWithArchived);
  return { ok: true, removed: res.count > 0, count: allActive.length, updatedAt };
}

/** Update note on an already-bookmarked item without creating a new bookmark row. */
export async function syncExistingBookmarkNote(articleId: string, rawNote: string | null): Promise<boolean> {
  const note = normalizeBookmarkNote(rawNote);
  const res = await sql<{ article_id: string }[]>`
    UPDATE evobio_bookmarks SET
      note = ${note},
      reading_status = CASE
        WHEN ${note !== null} AND reading_status = 'to_read' THEN 'annotated'
        ELSE reading_status
      END,
      updated_at = now()
    WHERE article_id = ${articleId}
    RETURNING article_id`;
  if (res.length === 0) return false;
  const all = await readAllBookmarksFromDb({ includeArchived: true });
  await writeBookmarksSnapshotToDisk(all);
  return true;
}

export async function updateBookmarkMeta(
  articleId: string,
  patch: { tags?: unknown; note?: unknown; readingStatus?: unknown },
): Promise<{
  ok: true;
  item: LocalBookmark | null;
  count: number;
  updatedAt: string;
}> {
  const hasTags = patch.tags !== undefined;
  const hasNote = patch.note !== undefined;
  const hasStatus = patch.readingStatus !== undefined;
  const tags = hasTags ? normalizeBookmarkTags(patch.tags) : [];
  const note = hasNote ? normalizeBookmarkNote(patch.note) : null;
  const readingStatus = hasStatus ? normalizeBookmarkStatus(patch.readingStatus) : null;

  if (hasTags || hasNote || hasStatus) {
    await sql`
      UPDATE evobio_bookmarks SET
        tags = ${hasTags ? sql`${tags}` : sql`tags`},
        note = ${hasNote ? sql`${note}` : sql`note`},
        reading_status = ${hasStatus && readingStatus ? sql`${readingStatus}` : sql`reading_status`},
        updated_at = now()
      WHERE article_id = ${articleId}`;
    if (hasNote) {
      await sql`
        UPDATE evobio_reading_feedback SET note = ${note}, updated_at = now()
        WHERE article_id = ${articleId}`;
      if (articleId.startsWith("hot-item:")) {
        const hotId = articleId.slice("hot-item:".length);
        await sql`UPDATE evobio_hot_items SET feedback_note = ${note} WHERE id = ${hotId}`;
      }
    }
  }
  const [allActive, allWithArchived] = await Promise.all([
    readAllBookmarksFromDb(),
    readAllBookmarksFromDb({ includeArchived: true }),
  ]);
  const { updatedAt } = await writeBookmarksSnapshotToDisk(allWithArchived);
  return {
    ok: true,
    item: allWithArchived.find((x) => x.id === articleId) ?? null,
    count: allActive.length,
    updatedAt,
  };
}

export async function exportBookmarksBundle(): Promise<{
  version: 1;
  exportedAt: string;
  starred: LocalBookmark[];
  read: string[];
  theme: "auto";
  font: "system";
}> {
  const { items } = await listBookmarks();
  return {
    version: 1,
    exportedAt: new Date().toISOString(),
    starred: items,
    read: [],
    theme: "auto",
    font: "system",
  };
}

interface ExportMetaRow {
  article_id: string;
  url: string | null;
  author: string | null;
  original_title: string | null;
  doi: string | null;
  journal: string | null;
  is_preprint: boolean | null;
  version_status: string | null;
  repo_urls: string[] | null;
  insights: Record<string, unknown> | null;
  scientific_score: number | null;
  relevance_score: number | null;
  strategy: string | null;
  matched_topics: string[] | null;
}

export async function exportBookmarksText(
  format: "bibtex" | "markdown",
  opts?: string | { tag?: string; status?: string; ids?: string[] },
): Promise<string> {
  const { items } = await listBookmarks();
  const filter = typeof opts === "string" ? { tag: opts } : (opts ?? {});
  const trimmedTag = filter.tag?.trim().toLowerCase();
  const trimmedStatus = filter.status?.trim().toLowerCase();
  const idSet = filter.ids && filter.ids.length > 0 ? new Set(filter.ids.map((x) => x.trim()).filter(Boolean)) : null;

  const filtered = items.filter((item) => {
    if (idSet && !idSet.has(item.id)) return false;
    if (trimmedStatus && trimmedStatus !== "all" && item.readingStatus !== trimmedStatus) return false;
    if (trimmedTag && trimmedTag !== "all" && !item.tags.some((t) => t.toLowerCase() === trimmedTag)) return false;
    return true;
  });
  if (filtered.length === 0) {
    return format === "bibtex" ? "% EvoBioRadar: no matching bookmarks.\n" : buildStarredMarkdownBundle([]);
  }
  const ids = filtered.map((x) => x.id);
  const rows = await sql<ExportMetaRow[]>`
    SELECT
      b.article_id,
      a.url,
      a.author,
      p.original_title,
      m.doi,
      m.journal,
      m.is_preprint,
      m.version_status,
      m.repo_urls,
      m.insights,
      r.scientific_score,
      r.relevance_score,
      r.strategy,
      r.matched_topics
    FROM evobio_bookmarks b
    LEFT JOIN articles a ON a.id = b.article_id
    LEFT JOIN publications p ON p.article_id = b.article_id
    LEFT JOIN evobio_paper_metadata m ON m.article_id = b.article_id
    LEFT JOIN evobio_research_relevance r ON r.article_id = b.article_id
    WHERE b.article_id = ANY(${ids})`;
  const metaMap = new Map(rows.map((r) => [r.article_id, r]));
  const inputs: CitationInput[] = filtered.map((item) => {
    const m = metaMap.get(item.id);
    return {
      id: item.id,
      title: item.title,
      originalTitle: m?.original_title ?? null,
      summary: item.summary,
      sourceName: item.sourceName,
      journal: m?.journal ?? null,
      author: m?.author ?? null,
      publishedAt: item.publishedAt,
      url: m?.url ?? (m?.doi ? `https://doi.org/${m.doi}` : null),
      doi: m?.doi ?? null,
      isPreprint: Boolean(m?.is_preprint),
      versionStatus: m?.version_status ?? null,
      scientificScore: m?.scientific_score ?? item.score,
      relevanceScore: m?.relevance_score ?? null,
      strategy: m?.strategy ?? null,
      matchedTopics: m?.matched_topics ?? [],
      repoUrls: m?.repo_urls ?? [],
      insights: m?.insights ?? null,
      tags: item.tags,
      note: item.note,
    };
  });
  return format === "bibtex" ? buildStarredBibtexBundle(inputs) : buildStarredMarkdownBundle(inputs);
}
