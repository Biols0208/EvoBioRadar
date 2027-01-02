// Zero-DB, zero-network verification suite for EvoBioRadar V9.27:
// Online migrations 0379-0380, calendar math, WeChat digest 2.0, serialized atomic file writes,
// MarkdownPreview infinite-loop guard, manual insights fallback, and mobile drawer ergonomics.
import assert from "node:assert/strict";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { FIRST_ONLINE_MIGRATION, migrationPlan } from "../../../scripts/migration-safety.ts";
import { atomicWriteText, createSerializedTask } from "../backend/atomic-file.ts";
import {
  buildMonthCalendarGrid,
  computeDaysLeft,
  mergeCalendarEvents,
  normalizeCalendarDate,
} from "../backend/calendar-math.ts";
import { buildWechatDigestMarkdown } from "../backend/wechat-format.ts";
import { parseSseChatCompletion } from "../../../packages/backend/src/providers/llm-sse.ts";

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(THIS_DIR, "../../..");

test("V9.27 online migrations 0379-0380 and all evobio migrations >= 0055 pass migrationPlan", async () => {
  const migDir = path.join(REPO_ROOT, "modules/evobio/migrations");
  const files = (await readdir(migDir)).filter((f) => f.endsWith(".sql")).sort();
  assert.ok(files.includes("0379_evobio_calendar_reminders.sql"));
  assert.ok(files.includes("0380_evobio_calendar_reminders_due_idx.sql"));

  for (const file of files) {
    const num = Number.parseInt(file.slice(0, 4), 10);
    if (!Number.isFinite(num) || num < FIRST_ONLINE_MIGRATION) continue;
    const sqlText = await readFile(path.join(migDir, file), "utf8");
    const plan = migrationPlan(sqlText);
    assert.ok(plan.kind, `${file} failed migrationPlan`);
  }
});

test("V9.27 calendar-math normalizes dates, syncs project deadlines, and builds 42-cell grid", () => {
  assert.deepEqual(normalizeCalendarDate("2027-03-15"), { dueDate: "2027-03-15", rawLabel: "2027-03-15" });
  assert.deepEqual(normalizeCalendarDate("2027/3/5"), { dueDate: "2027-03-05", rawLabel: "2027-03-05" });
  assert.deepEqual(normalizeCalendarDate("2028-02"), { dueDate: "2028-02-29", rawLabel: "2028-02" }); // leap year
  assert.equal(normalizeCalendarDate("2027-02-30"), null);
  assert.equal(normalizeCalendarDate(""), null);

  assert.equal(computeDaysLeft("2027-01-05", "2026-12-30"), 6);
  assert.equal(computeDaysLeft("2026-12-30", "2026-12-30"), 0);
  assert.equal(computeDaysLeft("2026-12-28", "2026-12-30"), -2);

  const merged = mergeCalendarEvents({
    today: "2026-12-30",
    projects: [
      {
        id: "p-paper",
        title: "鲑科重二倍化论文返修",
        kind: "paper",
        status: "major_revision",
        deadline: "2027-01-04",
        targetVenue: "MBE",
        currentVersion: "v2-rev",
        archivedAt: null,
      },
      {
        id: "p-archived",
        title: "已归档旧课题",
        kind: "grant",
        status: "preparing",
        deadline: "2027-01-02",
        archivedAt: "2026-12-20T00:00:00Z",
      },
      {
        id: "p-grant",
        title: "2027 国自然面上",
        kind: "grant",
        status: "drafting",
        deadline: "2027-03",
        targetVenue: "NSFC",
      },
    ],
    reminders: [
      {
        id: "rem-1",
        title: "周四组会汇报 PPT",
        dueDate: "2026-12-31",
        category: "meeting",
        priority: "high",
        projectId: null,
        note: null,
        done: false,
      },
    ],
  });

  assert.equal(merged.length, 3);
  assert.equal(merged[0]!.id, "rem-1");
  assert.equal(merged[0]!.daysLeft, 1);
  assert.equal(merged[1]!.id, "proj:p-paper");
  assert.equal(merged[1]!.category, "paper");
  assert.equal(merged[1]!.daysLeft, 5);
  assert.equal(merged[1]!.href, "/my-research?project=p-paper");
  assert.equal(merged[2]!.rawDateLabel, "2027-03");
  assert.equal(merged[2]!.dueDate, "2027-03-31");

  const grid = buildMonthCalendarGrid("2026-12");
  assert.equal(grid.length, 42);
  assert.equal(grid.filter((c) => c.inMonth).length, 31);
});

test("V9.27 WeChat digest 2.0 renders priority sections, keeps backward compat, and preserves footer under WeCom cap", () => {
  const md = buildWechatDigestMarkdown({
    date: "2026-12-30",
    siteUrl: "http://100.64.0.1:3000",
    channel: "wecom_webhook",
    deadlines: [
      { title: "MBE 返修截稿", dueDate: "2027-01-04", daysLeft: 5, kindLabel: "论文", subtitle: "v2", url: "http://100.64.0.1:3000/my-research?project=p1" },
    ],
    piAndUpgrades: [
      { kind: "version_upgrade", title: "Salmonid WGD rediploidization", titleZh: "鲑科全基因组复制后的重二倍化", detail: "收藏论文转正 · Nature Ecology & Evolution", url: "http://100.64.0.1:3000/items/a1" },
    ],
    mustRead: Array.from({ length: 5 }, (_, idx) => ({
      id: `art-${idx}`,
      title: `Long English Paper Title ${idx} `.repeat(12),
      titleZh: `第 ${idx + 1} 篇高分进化基因组学必读新文献标题 `.repeat(8),
      sourceName: "MBE",
      journal: "Molecular Biology and Evolution",
      score: 91,
      relevanceScore: 88,
      reason: "揭示了性染色体转座子扩增与重组抑制的新机制。".repeat(4),
    })),
    myResearch: [],
    hotAlerts: [
      { id: "h1", title: "New T2T fish assembly", titleZh: "最新鱼类端粒到端粒基因组组装快讯", feedName: "Google Scholar", url: "http://100.64.0.1:3000/hot" },
    ],
    updates: [
      { kind: "software", title: "minimap2", detail: "v2.29", url: "https://github.com/lh3/minimap2/releases" },
    ],
    risingTrends: [
      { name: "重二倍化", count30d: 18, growthRate: Number.NaN, status: "surging" },
    ],
    weeklySummary: { calls7d: 42, tokens7d: 128500 },
  });

  assert.ok(Buffer.byteLength(md, "utf8") <= 4096, "WeCom markdown must stay <= 4096 UTF-8 bytes");
  assert.match(md, /近期节点与提醒/);
  assert.match(md, /剩 5 天/);
  assert.match(md, /大佬 PI 新作与预印本转正/);
  assert.match(md, /科研热点与快讯/);
  assert.match(md, /G=\+0\.00/);
  assert.match(md, /\[查看完整日报\]\(http:\/\/100\.64\.0\.1:3000\/daily\)/, "Footer links must never be truncated off");

  // Stress test extreme overflow (>6000 bytes raw): footer must still survive intact under 4096 bytes.
  const hugeMd = buildWechatDigestMarkdown({
    date: "2026-12-30",
    siteUrl: "http://100.64.0.1:3000",
    channel: "wecom_webhook",
    deadlines: Array.from({ length: 4 }, (_, i) => ({
      title: `重要截止事项 ${i} `.repeat(10),
      dueDate: "2027-01-05",
      daysLeft: 6,
      kindLabel: "基金",
      subtitle: "NSFC 面上项目",
      url: "http://100.64.0.1:3000/my-research",
    })),
    mustRead: Array.from({ length: 5 }, (_, idx) => ({
      id: `huge-${idx}`,
      title: `Extreme Title ${idx} `.repeat(20),
      titleZh: `超长中文标题压力测试 ${idx} `.repeat(15),
      sourceName: "Nature",
      score: 96,
      relevanceScore: 95,
      reason: "核心证据链非常完整且具有跨物种迁移潜力。".repeat(10),
    })),
    myResearch: Array.from({ length: 4 }, (_, idx) => ({
      id: `mr-${idx}`,
      title: `相关研究 ${idx} `.repeat(15),
      relevanceScore: 90,
      strategy: "focus",
    })),
    updates: Array.from({ length: 5 }, (_, idx) => ({
      kind: "dataset",
      title: `PRJNA99999${idx}`,
      detail: "端粒到端粒参考基因组与多组织单细胞图谱数据".repeat(5),
      url: "https://www.ncbi.nlm.nih.gov/bioproject/",
    })),
    risingTrends: [{ name: "性染色体演化", count30d: 22, growthRate: 1.85, status: "surging" }],
  });
  assert.ok(Buffer.byteLength(hugeMd, "utf8") <= 4096);
  assert.match(hugeMd, /\[查看完整日报\]\(http:\/\/100\.64\.0\.1:3000\/daily\)/);
});

test("V9.27 atomic-file serializes concurrent writes without ENOENT collision and preserves latest state", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "evobio-atomic-"));
  try {
    const target = path.join(dir, "snapshot.json");
    await Promise.all(
      Array.from({ length: 20 }, (_, idx) => atomicWriteText(target, JSON.stringify({ idx }))),
    );
    const raw = JSON.parse(await readFile(target, "utf8")) as { idx: number };
    assert.equal(typeof raw.idx, "number");

    let counter = 0;
    const saveLatest = createSerializedTask(async () => {
      const snap = counter;
      await new Promise((r) => setTimeout(r, 8));
      await atomicWriteText(target, JSON.stringify({ latest: snap }));
    });

    const runs: Promise<void>[] = [];
    for (let i = 1; i <= 10; i++) {
      counter = i;
      runs.push(saveLatest());
    }
    await Promise.all(runs);
    const finalJson = JSON.parse(await readFile(target, "utf8")) as { latest: number };
    assert.equal(finalJson.latest, 10, "Trailing coalesced run must persist final counter=10");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("V9.27 MarkdownPreview code-fence infinite loop guard and manual insights metadata bootstrap", async () => {
  const mdSrc = await readFile(path.join(REPO_ROOT, "modules/evobio/web/MarkdownPreview.tsx"), "utf8");
  assert.match(mdSrc, /const loopStart = i;/);
  assert.match(mdSrc, /para\.length === 0 && i === loopStart/);

  const fenceRe = /^(`{3,})(.*)$/;
  for (const sample of ["```{r, fig.width=6}", "```python title=\"demo\"", "````", "```c++"]) {
    assert.ok(fenceRe.test(sample), `Fence regex must match ${sample}`);
  }

  const insightsSrc = await readFile(path.join(REPO_ROOT, "modules/evobio/backend/insights.ts"), "utf8");
  assert.match(insightsSrc, /autoReleaseUnknownReceiptOnce/);
  assert.match(insightsSrc, /INSERT INTO evobio_paper_metadata/);
  assert.match(insightsSrc, /timeoutMs:\s*attemptTimeout/);
  assert.match(insightsSrc, /stream:\s*(?:true|useStream)/);
  assert.match(insightsSrc, /freshConnection:\s*true/);
});

test("parseSseChatCompletion handles DeepSeek keep-alive comments, deltas, reasoning, usage, and non-SSE fallback", () => {
  const sse = [
    ": keep-alive",
    "",
    'data: {"id":"chatcmpl-123","choices":[{"delta":{"reasoning_content":"先分析"}}]}',
    'data: {"id":"chatcmpl-123","choices":[{"delta":{"reasoning_content":"问题","content":"{\\"coreQuestion\\":\\"Q1\\","}}]}',
    ": keep-alive",
    'data: {"id":"chatcmpl-123","choices":[{"delta":{"content":"\\"abstractOnly\\":true}"},"finish_reason":"stop"}],"usage":{"prompt_tokens":10,"completion_tokens":20}}',
    "data: [DONE]",
  ].join("\n");

  const parsed = parseSseChatCompletion(sse);
  assert.equal(parsed.id, "chatcmpl-123");
  const choice = (parsed.choices as Array<{ message: { content: string; reasoning_content?: string }; finish_reason?: string }>)[0]!;
  assert.equal(choice.message.content, '{"coreQuestion":"Q1","abstractOnly":true}');
  assert.equal(choice.message.reasoning_content, "先分析问题");
  assert.equal(choice.finish_reason, "stop");
  assert.deepEqual(parsed.usage, { prompt_tokens: 10, completion_tokens: 20 });

  const fallback = parseSseChatCompletion("not sse at all");
  assert.deepEqual(fallback, { unparsable: "not sse at all" });
});

test("clips.tsx imports useCallback and all 10-field insight panels default to expanded", async () => {
  const clipsSrc = await readFile(path.join(REPO_ROOT, "modules/evobio/web/clips.tsx"), "utf8");
  assert.match(clipsSrc, /import\s+\{[^}]*\buseCallback\b[^}]*\}\s+from\s+["']react["']/);

  const panelSrc = await readFile(path.join(REPO_ROOT, "modules/evobio/web/ItemIntelligencePanel.tsx"), "utf8");
  assert.match(panelSrc, /useState\(true\);[\s\S]{0,60}genBusy|\[showAllInsights,\s*setShowAllInsights\]\s*=\s*useState\(true\)/);

  const drawerSrc = await readFile(path.join(REPO_ROOT, "apps/web/app/features/feed/QuickPeekDrawer.tsx"), "utf8");
  assert.match(drawerSrc, /\[showAllFields,\s*setShowAllFields\]\s*=\s*useState\(true\)/);
  assert.doesNotMatch(drawerSrc, /setShowAllFields\(false\)/);

  const labsSrc = await readFile(path.join(REPO_ROOT, "modules/evobio/web/labs.tsx"), "utf8");
  assert.match(labsSrc, /\[intelShowAll,\s*setIntelShowAll\]\s*=\s*useState\(true\)/);

  const thinkSrc = await readFile(path.join(REPO_ROOT, "modules/evobio/backend/workspace-think.ts"), "utf8");
  assert.match(thinkSrc, /stream:\s*true/);
  assert.match(thinkSrc, /freshConnection:\s*true/);
});
