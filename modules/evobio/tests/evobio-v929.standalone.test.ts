// Zero-DB, zero-network verification suite for EvoBioRadar V9.29:
// Regenerated report nameplates, external source health/heartbeat fixes, changelog auto-sync & hot reload,
// and GitHub curated search query syntax / rate-limit handling.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  CURATED_GITHUB_SEARCH_QUERIES,
  formatGithubRateLimitError,
  parseGithubRateLimitWaitSec,
} from "../backend/github-stars-math.ts";
import { applyAutoChangelog, summarizeChangedAreas, type ChangelogFile } from "../../../scripts/sync-changelog.ts";

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(THIS_DIR, "../../..");

test("V9.29 report nameplates are regenerated and no longer use the legacy AI-daily viewBox", () => {
  const index = JSON.parse(readFileSync(path.join(REPO_ROOT, "site/brand/nameplates/index.json"), "utf8")) as Record<string, string>;
  assert.notEqual(index.daily, "0 -122.0 718.3 244.0", "daily nameplate must no longer be the legacy AI日报 SVG");
  for (const kind of ["daily", "weekly", "monthly", "archive"] as const) {
    assert.match(index[kind] ?? "", /^0 -122\.0 \d+\.\d 244\.0$/, `${kind} viewBox format`);
    const svg = readFileSync(path.join(REPO_ROOT, `site/brand/nameplates/${kind}.svg`), "utf8");
    assert.match(svg, /<path id="accent" d="[^"]+"/);
    assert.match(svg, /<path id="ink" d="[^"]+"/);
  }
});

test("V9.29 curated GitHub search queries avoid 422 syntax and parse rate-limit headers", () => {
  assert.ok(CURATED_GITHUB_SEARCH_QUERIES.length >= 5);
  for (const spec of CURATED_GITHUB_SEARCH_QUERIES) {
    assert.doesNotMatch(spec.query, /topic:[^\s]+\s+OR\s+topic:/i, `${spec.label} must not OR topic: qualifiers`);
    assert.doesNotMatch(spec.query, /[()]/, `${spec.label} must not use parentheses unsupported by repo search`);
    assert.match(spec.query, /archived:false/);
  }

  const hRetry = new Headers({ "retry-after": "12" });
  assert.equal(parseGithubRateLimitWaitSec(hRetry, 1_000_000), 12);

  const hReset = new Headers({ "x-ratelimit-reset": String(Math.floor(1_000_000 / 1000) + 45) });
  assert.equal(parseGithubRateLimitWaitSec(hReset, 1_000_000), 45);
  assert.equal(parseGithubRateLimitWaitSec(new Headers(), 1_000_000), null);

  assert.match(formatGithubRateLimitError(403, false, 30), /匿名限流.*30 秒.*GITHUB_TOKEN/);
  assert.match(formatGithubRateLimitError(403, true, 15), /已配置 GITHUB_TOKEN.*15 秒/);
});

test("V9.29 sync-changelog summarizes changed areas, updates latestVersion, and merges same-day auto entries", () => {
  const lines = summarizeChangedAreas([
    "modules/evobio/backend/github-stars.ts",
    "site/brand/nameplates/daily.svg",
    "collectors/common.py",
  ]);
  assert.ok(lines.some((l) => l.includes("生信软件")));
  assert.ok(lines.some((l) => l.includes("日报/周报/月报")));
  assert.ok(lines.some((l) => l.includes("外部采集")));

  const base: ChangelogFile = {
    latestVersion: "2026-12-29T12:20",
    releases: [{ date: "2026-12-29", time: "12:20", kind: "更新", title: "Old", body: ["old"] }],
  };
  const first = applyAutoChangelog(base, {
    now: new Date("2026-12-30T13:15:00Z"), // 21:15 Asia/Shanghai
    changedFiles: ["modules/evobio/backend/console.ts"],
  });
  assert.equal(first.latestVersion, "2026-12-30T21:15");
  assert.equal(first.releases.length, 2);
  assert.equal(first.releases[0]!.id, "auto-2026-12-30");
  assert.ok(["更新", "优化", "公告", "下线"].includes(first.releases[0]!.kind));

  const merged = applyAutoChangelog(first, {
    now: new Date("2026-12-30T13:30:00Z"), // 21:30 Asia/Shanghai
    changedFiles: ["modules/evobio/backend/github-stars.ts"],
  });
  assert.equal(merged.releases.length, 2, "same-day auto entry should merge instead of duplicating");
  assert.equal(merged.latestVersion, "2026-12-30T21:30");
  assert.ok(merged.releases[0]!.body.length >= 2);
});

test("V9.29 site/changelog.json is valid and ingest/meta fixes are in place", () => {
  const cl = JSON.parse(readFileSync(path.join(REPO_ROOT, "site/changelog.json"), "utf8")) as ChangelogFile;
  assert.match(cl.latestVersion, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/);
  assert.ok(cl.releases[0]!.title.includes("V9.29"));
  const validKinds = new Set(["更新", "优化", "公告", "下线"]);
  for (const rel of cl.releases.slice(0, 7)) {
    assert.ok(validKinds.has(rel.kind), `invalid changelog kind "${rel.kind}" on "${rel.title}"`);
  }

  const ingestSrc = readFileSync(path.join(REPO_ROOT, "packages/backend/src/ingest/items.ts"), "utf8");
  assert.match(ingestSrc, /health\s*=\s*'ok'/);
  assert.match(ingestSrc, /Array\.isArray\(body\.items\)/);

  const metaSrc = readFileSync(path.join(REPO_ROOT, "packages/backend/src/site/meta.ts"), "utf8");
  assert.match(metaSrc, /statSync\(CHANGELOG_PATH\)\.mtimeMs/);
});

test("V9.29 NCBI Datasets v2 params and EvolDir URLs with McMaster fallback are fixed in TS and Python", () => {
  const consoleSrc = readFileSync(path.join(REPO_ROOT, "modules/evobio/backend/console.ts"), "utf8");
  const ncbiPy = readFileSync(path.join(REPO_ROOT, "collectors/ncbi_datasets.py"), "utf8");
  const evoldirPy = readFileSync(path.join(REPO_ROOT, "collectors/evoldir.py"), "utf8");

  for (const [name, src] of [["console.ts", consoleSrc], ["ncbi_datasets.py", ncbiPy]] as const) {
    assert.ok(src.includes("complete_genome"), `${name} must use complete_genome assembly_level enum`);
    assert.ok(!src.includes("chromosome,complete"), `${name} must not comma-join assembly_level values`);
    assert.ok(src.includes("T00:00:00Z"), `${name} must format first_release_date as RFC 3339`);
  }
  for (const [name, src] of [["console.ts", consoleSrc], ["evoldir.py", evoldirPy]] as const) {
    assert.ok(src.includes("https://evoldir.net/django/conferences/"), `${name} conferences primary URL`);
    assert.ok(src.includes("https://evoldir.net/django/workshops/"), `${name} workshops primary URL`);
    assert.ok(src.includes("https://evol.mcmaster.ca/brian/conf.html"), `${name} conferences fallback mirror`);
    assert.ok(src.includes("https://evol.mcmaster.ca/brian/courses.html"), `${name} workshops fallback mirror`);
    assert.ok(!src.includes("/django/templates/evoldir/"), `${name} must not keep dead template URLs`);
  }
});
