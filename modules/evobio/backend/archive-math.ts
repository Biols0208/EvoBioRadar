// Pure, browser-safe helpers for EvoBioRadar V9.26 Unified Archive Center (zero node:* imports).
import type {
  ArchiveBucket,
  ArchiveNoiseInsight,
  ArchiveUnifiedEntry,
} from "../shared/types.ts";

export const ARCHIVE_BUCKET_META: Record<
  ArchiveBucket,
  { label: string; desc: string; badgeCls: string; cardAccent: string }
> = {
  filtered: {
    label: "降噪分流",
    desc: "一般 / 噪声（反哺校准）",
    badgeCls: "border-blue-400/40 bg-blue-500/10 text-blue-700 dark:text-blue-300",
    cardAccent: "border-blue-400/35 bg-blue-500/[0.03]",
  },
  completed: {
    label: "完成封存",
    desc: "已读完 / 已发表 / 已结题",
    badgeCls: "border-emerald-400/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300",
    cardAccent: "border-emerald-400/35 bg-emerald-500/[0.03]",
  },
  shelved: {
    label: "暂存搁置",
    desc: "暂缓 / 忽略 / 隐藏追踪",
    badgeCls: "border-slate-400/40 bg-slate-500/15 text-slate-700 dark:text-slate-300",
    cardAccent: "border-slate-400/35 bg-slate-500/[0.03]",
  },
};

export const ARCHIVE_TYPE_STYLE: Record<
  string,
  { label: string; stripe: string; badge: string }
> = {
  paper: {
    label: "文献",
    stripe: "border-l-sky-500/75",
    badge: "bg-sky-500/12 text-sky-700 dark:text-sky-300",
  },
  hot: {
    label: "热点",
    stripe: "border-l-amber-500/75",
    badge: "bg-amber-500/15 text-amber-800 dark:text-amber-300",
  },
  clip: {
    label: "剪藏",
    stripe: "border-l-teal-500/75",
    badge: "bg-teal-500/12 text-teal-700 dark:text-teal-300",
  },
  project: {
    label: "论文与基金",
    stripe: "border-l-violet-500/75",
    badge: "bg-violet-500/12 text-violet-700 dark:text-violet-300",
  },
  lab: {
    label: "大佬 PI",
    stripe: "border-l-rose-500/75",
    badge: "bg-rose-500/12 text-rose-700 dark:text-rose-300",
  },
  bookmark: {
    label: "收藏封存",
    stripe: "border-l-emerald-500/75",
    badge: "bg-emerald-500/12 text-emerald-700 dark:text-emerald-300",
  },
  software: {
    label: "软件",
    stripe: "border-l-indigo-500/75",
    badge: "bg-indigo-500/12 text-indigo-700 dark:text-indigo-300",
  },
  dataset: {
    label: "数据资源",
    stripe: "border-l-cyan-500/75",
    badge: "bg-cyan-500/12 text-cyan-700 dark:text-cyan-300",
  },
  note: {
    label: "研究笔记",
    stripe: "border-l-orange-500/75",
    badge: "bg-orange-500/12 text-orange-700 dark:text-orange-300",
  },
  custom: {
    label: "自定义",
    stripe: "border-l-slate-500/75",
    badge: "bg-slate-500/15 text-slate-700 dark:text-slate-300",
  },
};

export const ARCHIVE_REASON_LABEL: Record<string, string> = {
  neutral: "一般",
  noise: "噪声",
  done: "已完成",
  completed: "已封存",
  published: "已发表",
  paused: "暂缓",
  hidden: "已隐藏",
  ignored: "已忽略",
  archived: "已归档",
};

export function makeArchiveUid(entityType: string, entityId: string): string {
  const safeType = entityType.trim().toLowerCase().replace(/[^a-z0-9_-]+/g, "_") || "custom";
  const safeId = entityId.trim();
  return `${safeType}:${safeId}`;
}

export function normalizeArchiveBucket(raw: unknown, fallback: ArchiveBucket = "shelved"): ArchiveBucket {
  if (raw === "filtered" || raw === "completed" || raw === "shelved") return raw;
  return fallback;
}

export function getArchiveTypeStyle(entityType: string): { label: string; stripe: string; badge: string } {
  return ARCHIVE_TYPE_STYLE[entityType] ?? {
    label: entityType,
    stripe: "border-l-slate-400/75",
    badge: "bg-slate-500/15 text-slate-700 dark:text-slate-300",
  };
}

export function summarizeNoiseInsights(
  entries: readonly Pick<ArchiveUnifiedEntry, "entityType" | "bucket" | "reason" | "sourceName" | "archivedAt">[],
  nowMs = Date.now(),
  limit = 4,
): ArchiveNoiseInsight[] {
  const cutoffMs = nowMs - 30 * 86_400_000;
  const stats = new Map<string, { sourceName: string; count: number; noiseCount: number; neutralCount: number }>();
  for (const e of entries) {
    if (e.bucket !== "filtered") continue;
    const atMs = Date.parse(e.archivedAt);
    if (!Number.isFinite(atMs) || atMs < cutoffMs) continue;
    const src = (e.sourceName ?? "").trim();
    if (!src || src === "unknown") continue;
    const cur = stats.get(src) ?? { sourceName: src, count: 0, noiseCount: 0, neutralCount: 0 };
    cur.count++;
    if (e.reason === "noise") cur.noiseCount++;
    else cur.neutralCount++;
    stats.set(src, cur);
  }
  return [...stats.values()]
    .sort((a, b) => b.noiseCount - a.noiseCount || b.count - a.count || a.sourceName.localeCompare(b.sourceName))
    .slice(0, Math.max(1, limit));
}

export function buildArchiveExportMarkdown(
  entries: readonly ArchiveUnifiedEntry[],
  heading = "EvoBioRadar 统一归档导出清单",
): string {
  const lines: string[] = [
    `# ${heading}`,
    "",
    `- **导出时间**：${new Date().toISOString().slice(0, 10)}`,
    `- **条目总数**：${entries.length} 条`,
    "",
  ];
  const byBucket: Record<ArchiveBucket, ArchiveUnifiedEntry[]> = {
    filtered: [],
    completed: [],
    shelved: [],
  };
  for (const e of entries) {
    byBucket[normalizeArchiveBucket(e.bucket)].push(e);
  }
  for (const bucket of ["completed", "shelved", "filtered"] as const) {
    const group = byBucket[bucket];
    if (group.length === 0) continue;
    lines.push(`## ${ARCHIVE_BUCKET_META[bucket].label}（${group.length}）`, "");
    for (const it of group) {
      const typeLabel = getArchiveTypeStyle(it.entityType).label;
      const reasonLabel = ARCHIVE_REASON_LABEL[it.reason] ?? it.reason;
      const titlePart = it.url ? `[${it.title}](${it.url})` : it.title;
      const meta = [it.sourceName, it.archivedAt.slice(0, 10)].filter(Boolean).join(" · ");
      lines.push(`- **[${typeLabel} · ${reasonLabel}]** ${titlePart}${meta ? ` *(${meta})*` : ""}`);
      if (it.note?.trim()) {
        lines.push(`  - 批注：${it.note.trim().replace(/\n+/g, " ")}`);
      }
      if (it.tags.length > 0) {
        lines.push(`  - 标签：${it.tags.map((t) => `#${t}`).join(" ")}`);
      }
    }
    lines.push("");
  }
  return lines.join("\n");
}
