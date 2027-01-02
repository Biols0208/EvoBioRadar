// Auto-sync site/changelog.json when business code files are newer than site/changelog.json.
// Zero external dependencies; uses filesystem mtime so it works even without frequent git commits.
//
// Usage:
//   node scripts/sync-changelog.ts                 # auto-update only if code is newer than changelog
//   node scripts/sync-changelog.ts --force         # always append/refresh today's auto entry
//   node scripts/sync-changelog.ts --note "说明"   # include a custom note line
//   node scripts/sync-changelog.ts --check         # exit 1 if changelog is behind code (no write)
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export interface ChangelogReleaseEntry {
  id?: string;
  date: string;
  time: string;
  kind: "更新" | "优化" | "公告" | "下线";
  title: string;
  body: string[];
  urgent?: boolean;
}

export interface ChangelogFile {
  latestVersion: string;
  releases: ChangelogReleaseEntry[];
}

const SCAN_ROOTS = ["modules", "site", "industry", "collectors", "apps", "packages", "scripts"] as const;
const IGNORE_DIRS = new Set(["node_modules", "build", ".react-router", ".git", ".data", "share-bundle", "__pycache__"]);
const IGNORE_FILES = new Set(["site/changelog.json", ".DS_Store"]);

function isTrackedFile(relPosix: string): boolean {
  if (IGNORE_FILES.has(relPosix)) return false;
  if (relPosix.endsWith(".test.ts") || relPosix.endsWith(".test.tsx") || relPosix.endsWith(".map")) return false;
  if (relPosix.includes("/tests/")) return false;
  return /\.(?:ts|tsx|js|mjs|cjs|py|sh|sql|json|svg|md|css)$/i.test(relPosix);
}

/** Keeps only candidates confirmed changed by Git when available; returns all candidates outside Git repos. */
export function filterGitChangedCandidates(
  mtimeCandidates: string[],
  gitAllowedSet: ReadonlySet<string> | null,
): string[] {
  if (gitAllowedSet === null) return mtimeCandidates;
  return mtimeCandidates.filter((rel) => gitAllowedSet.has(rel));
}

function collectGitGenuineChanges(repoRoot: string): ReadonlySet<string> | null {
  if (!existsSync(path.join(repoRoot, ".git"))) return null;
  try {
    const out = new Set<string>();
    const statusRaw = execFileSync("git", ["status", "--porcelain", "-uall"], {
      cwd: repoRoot,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
    for (const line of statusRaw.split(/\r?\n/)) {
      if (line.length < 4) continue;
      let filePart = line.slice(3).trim();
      const arrowIdx = filePart.indexOf(" -> ");
      if (arrowIdx >= 0) filePart = filePart.slice(arrowIdx + 4).trim();
      if (filePart.startsWith('"') && filePart.endsWith('"')) filePart = filePart.slice(1, -1);
      if (filePart) out.add(filePart.replaceAll("\\", "/"));
    }
    if (!out.has("site/changelog.json")) {
      const clCommit = execFileSync("git", ["log", "-1", "--format=%H", "--", "site/changelog.json"], {
        cwd: repoRoot,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
      }).trim();
      if (clCommit) {
        const committedRaw = execFileSync("git", ["diff", "--name-only", `${clCommit}..HEAD`], {
          cwd: repoRoot,
          encoding: "utf8",
          stdio: ["ignore", "pipe", "ignore"],
        });
        for (const f of committedRaw.split(/\r?\n/)) {
          const trimmed = f.trim();
          if (trimmed) out.add(trimmed.replaceAll("\\", "/"));
        }
      }
    }
    return out;
  } catch {
    return null;
  }
}

export function findModifiedFilesSince(repoRoot: string, sinceMs: number): string[] {
  const changed: Array<{ rel: string; mtimeMs: number }> = [];
  const walk = (absDir: string, relPrefix: string) => {
    let entries;
    try {
      entries = readdirSync(absDir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const ent of entries) {
      if (ent.name === ".DS_Store") continue;
      const rel = relPrefix ? `${relPrefix}/${ent.name}` : ent.name;
      const abs = path.join(absDir, ent.name);
      if (ent.isDirectory()) {
        if (IGNORE_DIRS.has(ent.name)) continue;
        walk(abs, rel);
      } else if (ent.isFile() && isTrackedFile(rel)) {
        try {
          const st = statSync(abs);
          if (st.mtimeMs > sinceMs) changed.push({ rel, mtimeMs: st.mtimeMs });
        } catch {
          // ignore transient files
        }
      }
    }
  };
  for (const root of SCAN_ROOTS) {
    walk(path.join(repoRoot, root), root);
  }
  changed.sort((a, b) => b.mtimeMs - a.mtimeMs || a.rel.localeCompare(b.rel));
  return filterGitChangedCandidates(
    changed.map((c) => c.rel),
    collectGitGenuineChanges(repoRoot),
  );
}

const AREA_RULES: ReadonlyArray<{ test: (p: string) => boolean; label: string }> = [
  { test: (p) => p.startsWith("modules/evobio/migrations/"), label: "数据库在线迁移" },
  { test: (p) => p.includes("github-stars") || p.includes("software"), label: "生信软件与 GitHub 追踪" },
  { test: (p) => p.includes("console") || p.startsWith("collectors/") || p.includes("ingest/"), label: "外部采集与运维控制台" },
  { test: (p) => p.includes("nameplates") || p.includes("report/"), label: "日报/周报/月报版面" },
  { test: (p) => p.includes("labs"), label: "关注实验室与 PI 追踪" },
  { test: (p) => p.includes("clips"), label: "剪藏收集箱" },
  { test: (p) => p.includes("my-research") || p.includes("workspace") || p.includes("calendar"), label: "我的研究工作台与科研日历" },
  { test: (p) => p.includes("archive"), label: "统一归档中心" },
  { test: (p) => p.includes("topics") || p.includes("trends"), label: "专题与科研趋势" },
  { test: (p) => p.startsWith("industry/"), label: "学科分类、信源与评分提示词" },
  { test: (p) => p.startsWith("site/"), label: "站点文案、品牌与模型配置" },
  { test: (p) => p.startsWith("scripts/"), label: "部署、同步与运维脚本" },
  { test: (p) => p.startsWith("apps/") || p.startsWith("packages/"), label: "前后端引擎核心" },
];

export function summarizeChangedAreas(relPaths: string[]): string[] {
  const buckets = new Map<string, string[]>();
  for (const rel of relPaths) {
    const rule = AREA_RULES.find((r) => r.test(rel));
    const label = rule ? rule.label : "其他模块";
    const list = buckets.get(label) ?? [];
    list.push(rel);
    buckets.set(label, list);
  }
  const lines: string[] = [];
  for (const [label, files] of buckets.entries()) {
    const sample = files.slice(0, 4).map((f) => `\`${path.basename(f)}\``).join("、");
    const extra = files.length > 4 ? ` 等 ${files.length} 个文件` : "";
    lines.push(`${label}：同步更新 ${sample}${extra}。`);
  }
  return lines;
}

function beijingParts(now: Date): { date: string; time: string } {
  const fmt = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Shanghai",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
  const parts = Object.fromEntries(fmt.formatToParts(now).map((p) => [p.type, p.value]));
  const hour = parts.hour === "24" ? "00" : (parts.hour ?? "00");
  return {
    date: `${parts.year}-${parts.month}-${parts.day}`,
    time: `${hour}:${parts.minute}`,
  };
}

export function applyAutoChangelog(
  changelog: ChangelogFile,
  opts: { now: Date; changedFiles: string[]; note?: string },
): ChangelogFile {
  const { date, time } = beijingParts(opts.now);
  const version = `${date}T${time}`;
  const autoId = `auto-${date}`;
  const summaryLines = summarizeChangedAreas(opts.changedFiles);
  const bodyLines = [
    ...(opts.note?.trim() ? [opts.note.trim()] : []),
    ...(summaryLines.length > 0 ? summaryLines : ["同步最新代码与配置改动。"]),
  ];

  const releases = [...changelog.releases];
  const head = releases[0];
  if (head && head.id === autoId) {
    const mergedBody = [...new Set([...bodyLines, ...head.body])].slice(0, 10);
    releases[0] = {
      ...head,
      date,
      time,
      body: mergedBody,
    };
  } else {
    releases.unshift({
      id: autoId,
      date,
      time,
      kind: "优化",
      title: `EvoBioRadar 例行改动自动同步（${date}）`,
      body: bodyLines,
    });
  }
  return { latestVersion: version, releases };
}

function main() {
  const args = process.argv.slice(2);
  let force = false;
  let checkOnly = false;
  let note = "";
  let graceSec = 60;
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === "--force") force = true;
    else if (a === "--check") checkOnly = true;
    else if (a === "--note" && args[i + 1]) {
      note = args[++i]!;
    } else if (a === "--grace-sec" && args[i + 1]) {
      graceSec = Math.max(0, Number(args[++i]) || 0);
    }
  }

  const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const changelogPath = path.join(repoRoot, "site/changelog.json");
  const changelogStat = statSync(changelogPath);
  const changedFiles = findModifiedFilesSince(repoRoot, changelogStat.mtimeMs + graceSec * 1000);

  if (!force && changedFiles.length === 0) {
    console.log("[sync-changelog] site/changelog.json 已覆盖最新代码改动，无需自动补充。");
    return;
  }

  if (checkOnly) {
    console.error(`[sync-changelog] 检测到 ${changedFiles.length} 个文件晚于 site/changelog.json 修改：${changedFiles.slice(0, 5).join(", ")}`);
    process.exit(1);
  }

  const current = JSON.parse(readFileSync(changelogPath, "utf8")) as ChangelogFile;
  const next = applyAutoChangelog(current, { now: new Date(), changedFiles, note: note || undefined });
  writeFileSync(changelogPath, `${JSON.stringify(next, null, 2)}\n`, "utf8");
  console.log(`[sync-changelog] 已自动更新 site/changelog.json（latestVersion=${next.latestVersion}，涵盖 ${changedFiles.length} 个变更文件）。`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
