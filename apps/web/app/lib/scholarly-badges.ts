// SSR-safe micro-batched loader for scholarly feed card badges (/api/site/evobio/card-badges).
import { useEffect, useState } from "react";
import type { CardScholarlyBadge, FeedbackLabel } from "../../../../modules/evobio/shared/types";
import { canSyncLocalServer } from "./local-state";

const badgeCache = new Map<string, CardScholarlyBadge | null>();
const pendingIds = new Set<string>();
const listeners = new Map<string, Set<() => void>>();
const archivedIds = new Set<string>();
const archiveListeners = new Set<() => void>();
let flushTimer: ReturnType<typeof setTimeout> | null = null;

function notify(id: string) {
  const subs = listeners.get(id);
  if (!subs) return;
  for (const cb of subs) cb();
}

function emitArchive() {
  for (const cb of archiveListeners) cb();
}

async function flushBatch() {
  flushTimer = null;
  if (!canSyncLocalServer() || pendingIds.size === 0) {
    pendingIds.clear();
    return;
  }
  const all = [...pendingIds];
  pendingIds.clear();
  for (let i = 0; i < all.length; i += 80) {
    const batch = all.slice(i, i + 80);
    try {
      const res = await fetch(`/api/site/evobio/card-badges?ids=${encodeURIComponent(batch.join(","))}`, {
        headers: { Accept: "application/json" },
      });
      if (!res.ok) {
        console.warn("[evobio.badges] HTTP", res.status);
        continue;
      }
      const data = (await res.json()) as { badges?: Record<string, CardScholarlyBadge> };
      const map = data.badges ?? {};
      let archiveChanged = false;
      for (const id of batch) {
        const b = map[id] ?? null;
        if (badgeCache.size >= 500 && !badgeCache.has(id)) {
          const oldestKey = badgeCache.keys().next().value;
          if (oldestKey !== undefined) badgeCache.delete(oldestKey);
        }
        badgeCache.set(id, b);
        if (b?.feedbackLabel === "neutral" || b?.feedbackLabel === "noise") {
          if (!archivedIds.has(id)) {
            archivedIds.add(id);
            archiveChanged = true;
          }
        }
        notify(id);
      }
      if (archiveChanged) emitArchive();
    } catch {
      // Fail silently on offline/transient error so cards remain clean.
    }
  }
}

function requestBadge(id: string) {
  if (!id || !id.trim() || !canSyncLocalServer() || badgeCache.has(id) || pendingIds.has(id)) return;
  pendingIds.add(id);
  if (flushTimer === null) {
    flushTimer = setTimeout(() => {
      void flushBatch();
    }, 40);
  }
}

/** Immediately sync a quick feedback label (and optional note) across card, compact row, and QuickPeekDrawer. */
export function patchCachedFeedbackLabel(articleId: string, label: FeedbackLabel, note?: string | null): void {
  const existing = badgeCache.get(articleId);
  const next: CardScholarlyBadge = existing
    ? { ...existing, feedbackLabel: label, ...(note !== undefined ? { feedbackNote: note } : {}) }
    : {
        journal: null,
        versionStatus: "unknown",
        isPreprint: false,
        doi: null,
        relevanceScore: null,
        strategy: null,
        hasCode: false,
        hasData: false,
        citedByCount: null,
        feedbackLabel: label,
        ...(note !== undefined ? { feedbackNote: note } : {}),
      };
  badgeCache.set(articleId, next);
  if (label === "neutral" || label === "noise") archivedIds.add(articleId);
  else archivedIds.delete(articleId);
  notify(articleId);
  emitArchive();
}

/** Immediately update only an article's quick annotation note across cards, compact rows, and drawers. */
export function patchCachedFeedbackNote(articleId: string, note: string | null): void {
  const existing = badgeCache.get(articleId);
  const next: CardScholarlyBadge = existing
    ? { ...existing, feedbackNote: note }
    : {
        journal: null,
        versionStatus: "unknown",
        isPreprint: false,
        doi: null,
        relevanceScore: null,
        strategy: null,
        hasCode: false,
        hasData: false,
        citedByCount: null,
        feedbackLabel: null,
        feedbackNote: note,
      };
  badgeCache.set(articleId, next);
  notify(articleId);
}

/** Remove an article from the local archived set (e.g. after undo or restore from /archive). */
export function clearArchivedFeedbackId(articleId: string): void {
  const existing = badgeCache.get(articleId);
  if (existing) {
    badgeCache.set(articleId, { ...existing, feedbackLabel: null });
    notify(articleId);
  }
  if (archivedIds.delete(articleId)) {
    emitArchive();
  }
}

/** SSR-safe subscription to article IDs marked neutral/noise (auto-archived). */
export function useArchivedFeedbackIds(): ReadonlySet<string> {
  const [snap, setSnap] = useState<ReadonlySet<string>>(() => new Set());
  useEffect(() => {
    setSnap(new Set(archivedIds));
    const onChange = () => setSnap(new Set(archivedIds));
    archiveListeners.add(onChange);
    return () => {
      archiveListeners.delete(onChange);
    };
  }, []);
  return snap;
}

export function useScholarlyBadge(articleId: string): CardScholarlyBadge | null {
  const [badge, setBadge] = useState<CardScholarlyBadge | null>(() => badgeCache.get(articleId) ?? null);

  useEffect(() => {
    setBadge(badgeCache.get(articleId) ?? null);
    let set = listeners.get(articleId);
    if (!set) listeners.set(articleId, (set = new Set()));
    const onUpdate = () => setBadge(badgeCache.get(articleId) ?? null);
    set.add(onUpdate);
    if (!badgeCache.has(articleId)) requestBadge(articleId);
    return () => {
      set?.delete(onUpdate);
      if (set && set.size === 0) listeners.delete(articleId);
    };
  }, [articleId]);

  return badge;
}

/** Subscribe to a list of article badges with zero extra requests (shares badgeCache & batcher). */
export function useScholarlyBadges(ids: readonly string[]): Record<string, CardScholarlyBadge | null> {
  const key = ids.join(",");
  const [, setTick] = useState(0);

  useEffect(() => {
    if (!key) return;
    const list = key.split(",").filter(Boolean);
    const unsubs: Array<() => void> = [];
    const onUpdate = () => setTick((n) => n + 1);
    for (const id of list) {
      let set = listeners.get(id);
      if (!set) listeners.set(id, (set = new Set()));
      set.add(onUpdate);
      unsubs.push(() => {
        set?.delete(onUpdate);
        if (set && set.size === 0) listeners.delete(id);
      });
      if (!badgeCache.has(id)) requestBadge(id);
    }
    return () => {
      for (const fn of unsubs) fn();
    };
  }, [key]);

  const snapshot: Record<string, CardScholarlyBadge | null> = {};
  if (key) {
    for (const id of key.split(",").filter(Boolean)) {
      if (badgeCache.has(id)) snapshot[id] = badgeCache.get(id) ?? null;
    }
  }
  return snapshot;
}
