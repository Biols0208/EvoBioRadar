// Reusable cross-site archive trigger button wired to POST /api/site/evobio/archive/items.
// Drop onto any card/module so newly added entity types immediately integrate with /archive.
import { useState } from "react";
import { invalidatePageReuse } from "../../lib/page-reuse";

export type ArchiveActionBucket = "filtered" | "completed" | "shelved";

export interface ArchiveActionButtonProps {
  entityType: string;
  entityId: string;
  bucket?: ArchiveActionBucket;
  reason?: string;
  title: string;
  subtitle?: string | null;
  url?: string | null;
  sourceName?: string | null;
  summary?: string | null;
  note?: string | null;
  tags?: string[];
  label?: string;
  className?: string;
  invalidatePaths?: string[];
  onArchived?: () => void;
  onError?: (msg: string) => void;
}

export function ArchiveActionButton({
  entityType,
  entityId,
  bucket = "shelved",
  reason,
  title,
  subtitle = null,
  url = null,
  sourceName = null,
  summary = null,
  note = null,
  tags,
  label = "归档",
  className,
  invalidatePaths = [],
  onArchived,
  onError,
}: ArchiveActionButtonProps) {
  const [busy, setBusy] = useState(false);

  const handleClick = async () => {
    if (busy) return;
    setBusy(true);
    try {
      const res = await fetch("/api/site/evobio/archive/items", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          entityType,
          entityId,
          bucket,
          reason,
          title,
          subtitle,
          url,
          sourceName,
          summary,
          note,
          tags,
        }),
      });
      const json = (await res.json().catch(() => ({}))) as { ok?: boolean; error?: string };
      if (!res.ok || json.ok === false) {
        onError?.(json.error ?? `归档失败（HTTP ${res.status}）`);
        return;
      }
      invalidatePageReuse(["/archive", ...invalidatePaths]);
      onArchived?.();
    } catch {
      onError?.("网络异常，归档失败，请稍后重试。");
    } finally {
      setBusy(false);
    }
  };

  return (
    <button
      type="button"
      disabled={busy}
      onClick={() => void handleClick()}
      className={
        className
        ?? "rounded px-1.5 py-0.5 text-[11px] text-ink-3 transition-colors hover:bg-bg-sunk hover:text-ink disabled:opacity-50"
      }
    >
      {busy ? "归档中..." : label}
    </button>
  );
}
