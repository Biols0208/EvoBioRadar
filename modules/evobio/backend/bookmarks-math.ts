// Pure, zero-DB helpers for EvoBioRadar local bookmark normalization, merge, and JSON disk snapshots.

export type BookmarkReadingStatus = "to_read" | "reading" | "annotated" | "citable";

const VALID_STATUSES = new Set<BookmarkReadingStatus>(["to_read", "reading", "annotated", "citable"]);

export function normalizeBookmarkStatus(raw: unknown): BookmarkReadingStatus {
  if (typeof raw === "string" && VALID_STATUSES.has(raw as BookmarkReadingStatus)) {
    return raw as BookmarkReadingStatus;
  }
  return "to_read";
}

export interface LocalBookmark {
  id: string;
  title: string;
  summary: string | null;
  sourceName: string;
  savedAt: string;
  publishedAt: string | null;
  score: number | null;
  aiSelected: boolean;
  tags: string[];
  note: string | null;
  readingStatus: BookmarkReadingStatus;
  archivedAt?: string | null;
}

export interface BookmarksDiskSnapshot {
  version: 1;
  updatedAt: string;
  count: number;
  items: LocalBookmark[];
}

const BOOKMARK_ID_RE = /^[A-Za-z0-9._:-]{1,120}$/;

function toIsoOrNull(raw: unknown): string | null {
  if (typeof raw !== "string" && !(raw instanceof Date)) return null;
  const ms = raw instanceof Date ? raw.getTime() : Date.parse(raw);
  if (!Number.isFinite(ms)) return null;
  const iso = new Date(ms).toISOString();
  return /^\d{4}-\d{2}-\d{2}T/.test(iso) ? iso : null;
}

export function normalizeBookmarkTags(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== "string") continue;
    const cleaned = item.trim().replace(/^#+/, "").slice(0, 32);
    if (!cleaned) continue;
    const key = cleaned.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(cleaned);
    if (out.length >= 10) break;
  }
  return out;
}

export function normalizeBookmarkNote(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim().slice(0, 1000);
  return trimmed ? trimmed : null;
}

export function normalizeBookmarkInput(raw: unknown): LocalBookmark | null {
  if (!raw || typeof raw !== "object") return null;
  const o = raw as Record<string, unknown>;
  const id = typeof o.id === "string" ? o.id.trim() : typeof o.articleId === "string" ? o.articleId.trim() : "";
  if (!BOOKMARK_ID_RE.test(id)) return null;
  const title = typeof o.title === "string" ? o.title.trim().slice(0, 400) : "";
  if (!title) return null;

  const summary =
    typeof o.summary === "string" && o.summary.trim() !== ""
      ? o.summary.trim().slice(0, 2000)
      : null;
  const sourceName = typeof o.sourceName === "string" ? o.sourceName.trim().slice(0, 160) : "";
  const savedAt = toIsoOrNull(o.savedAt) ?? new Date().toISOString();
  const publishedAt = toIsoOrNull(o.publishedAt);
  const rawScore = o.score;
  const score =
    typeof rawScore === "number" && Number.isFinite(rawScore)
      ? Math.round(rawScore)
      : null;
  const aiSelected = o.aiSelected === true;
  const tags = normalizeBookmarkTags(o.tags);
  const note = normalizeBookmarkNote(o.note);
  const readingStatus = normalizeBookmarkStatus(o.readingStatus ?? o.reading_status);
  const archivedAt = toIsoOrNull(o.archivedAt ?? o.archived_at);

  return {
    id,
    title,
    summary,
    sourceName,
    savedAt,
    publishedAt,
    score,
    aiSelected,
    tags,
    note,
    readingStatus,
    ...(archivedAt !== null ? { archivedAt } : {}),
  };
}

function preferBookmark(existing: LocalBookmark, incoming: LocalBookmark): LocalBookmark {
  const existingMs = Date.parse(existing.savedAt);
  const incomingMs = Date.parse(incoming.savedAt);
  const newer = incomingMs >= existingMs ? incoming : existing;
  const older = newer === incoming ? existing : incoming;
  const mergedArchivedAt = newer.archivedAt !== undefined ? newer.archivedAt : older.archivedAt;
  return {
    id: newer.id,
    title: newer.title || older.title,
    summary: newer.summary ?? older.summary,
    sourceName: newer.sourceName || older.sourceName,
    savedAt: newer.savedAt,
    publishedAt: newer.publishedAt ?? older.publishedAt,
    score: newer.score ?? older.score,
    aiSelected: newer.aiSelected || older.aiSelected,
    tags: normalizeBookmarkTags([...older.tags, ...newer.tags]),
    note: newer.note ?? older.note,
    readingStatus: newer.readingStatus !== "to_read" ? newer.readingStatus : older.readingStatus,
    ...(mergedArchivedAt !== undefined ? { archivedAt: mergedArchivedAt } : {}),
  };
}

export function mergeBookmarkLists(
  a: readonly LocalBookmark[],
  b: readonly LocalBookmark[],
  limit?: number,
): LocalBookmark[] {
  const map = new Map<string, LocalBookmark>();
  for (const item of [...a, ...b]) {
    const prev = map.get(item.id);
    map.set(item.id, prev ? preferBookmark(prev, item) : item);
  }
  const sorted = [...map.values()].sort((x, y) => Date.parse(y.savedAt) - Date.parse(x.savedAt));
  return typeof limit === "number" && Number.isFinite(limit)
    ? sorted.slice(0, Math.max(1, limit))
    : sorted;
}

export function buildBookmarksDiskSnapshot(
  items: readonly LocalBookmark[],
  now = new Date(),
): BookmarksDiskSnapshot {
  const sorted = mergeBookmarkLists(items, []);
  return {
    version: 1,
    updatedAt: now.toISOString(),
    count: sorted.length,
    items: sorted,
  };
}

export function parseBookmarksDiskSnapshot(rawText: string): LocalBookmark[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    return [];
  }
  let list: unknown[] = [];
  if (Array.isArray(parsed)) {
    list = parsed;
  } else if (parsed && typeof parsed === "object") {
    const obj = parsed as Record<string, unknown>;
    if (Array.isArray(obj.items)) list = obj.items;
    else if (Array.isArray(obj.starred)) list = obj.starred;
  }
  const normalized: LocalBookmark[] = [];
  for (const raw of list) {
    const item = normalizeBookmarkInput(raw);
    if (item) normalized.push(item);
  }
  return mergeBookmarkLists(normalized, []);
}
