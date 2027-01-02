// Zero-DB, zero-network standalone verification suite for EvoBioRadar V9.32 research workspace upgrades.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { migrationDataPlacementViolations, migrationPlan } from "../../../scripts/migration-safety.ts";
import { mergeCalendarEvents } from "../backend/calendar-math.ts";
import {
  canReleaseUnknownReceipt,
  evaluatePrivateAccess,
  makeWriteSessionValue,
  MANUAL_RECEIPT_RELEASE_COOLDOWN_MS,
  resolveAdminWriteToken,
  WRITE_SESSION_COOKIE,
} from "../backend/auth-guard.ts";
import {
  buildLiteratureMatrixCsv,
  buildLiteratureMatrixMarkdown,
  buildMethodsAndDataDraft,
  buildProjectBibtexBundle,
  buildReviewerResponseMarkdown,
  extractProjectRadarTokens,
  MILESTONE_TEMPLATES,
  normalizeMilestones,
  normalizeRadarConfig,
  normalizeReviewItems,
  normalizeRunbookEntries,
  splitRawReviewerComments,
} from "../backend/workspace-math.ts";

const REPO_ROOT = process.cwd();

test("V9.32 migrations 0386-0389 pass online migration safety and data placement", () => {
  const files = [
    "0386_evobio_projects_milestones.sql",
    "0387_evobio_projects_review_items.sql",
    "0388_evobio_projects_runbook.sql",
    "0389_evobio_projects_radar_config.sql",
  ];
  for (const file of files) {
    const sqlText = readFileSync(path.join(REPO_ROOT, "modules/evobio/migrations", file), "utf8");
    const plan = migrationPlan(sqlText);
    assert.equal(plan.kind, "transaction", `${file}: expected transaction migration`);
    assert.deepEqual(migrationDataPlacementViolations(sqlText), [], `${file}: data placement violation`);
  }
});

test("extractProjectRadarTokens prioritizes custom keywords and extracts bilingual domain terms", () => {
  const tokens = extractProjectRadarTokens(
    {
      title: "Salmonid sex chromosome turnover and sdY evolution",
      scientificGoal: "探究全基因组复制后的重二倍化与性别决定演化",
      hypothesis: "LORe regions buffer sex-determining gene turnover",
      keyMethods: "hifiasm, pangenome graph",
      radarConfig: { keywords: ["sdY", "Rainbow trout"], taxa: ["Oncorhynchus"] },
    },
    [{ title: "Comparative salmonid genome assemblies" }],
  );
  assert.equal(tokens[0], "sdY");
  assert.ok(tokens.includes("Rainbow trout"));
  assert.ok(tokens.includes("Oncorhynchus"));
  assert.ok(tokens.some((t) => /salmonid|hifiasm|pangenome/i.test(t)));
});

test("splitRawReviewerComments and buildReviewerResponseMarkdown handle EN and ZH reviews", () => {
  const raw = [
    "Reviewer #1",
    "Major Comments",
    "1. Please clarify how LORe and AORe boundaries were defined.",
    "2. Add BUSCO completeness scores for all assemblies.",
    "评审专家二",
    "1、请补充对照实验并说明统计检验的多重校正方法。",
  ].join("\n");
  const parsed = splitRawReviewerComments(raw);
  assert.equal(parsed.length, 3);
  assert.equal(parsed[0]!.reviewer, "Reviewer #1");
  assert.equal(parsed[0]!.severity, "major");
  assert.match(parsed[0]!.comment, /LORe and AORe/);
  assert.equal(parsed[2]!.reviewer, "评审专家二");

  parsed[0]!.response = "We clarified the boundary definition in Methods.";
  parsed[0]!.manuscriptChange = "Page 5, Line 112";
  parsed[0]!.linkedItemKeys = ["art-1"];
  const md = buildReviewerResponseMarkdown(
    { title: "Salmonid Sex Chr", targetVenue: "MBE", currentVersion: "R1" },
    parsed,
    [{ itemKey: "art-1", title: "LORe reference paper", url: "/items/art-1" }],
  );
  assert.match(md, /Point-by-Point Response to Reviewers/);
  assert.match(md, /Reviewer #1/);
  assert.match(md, /Page 5, Line 112/);
  assert.match(md, /LORe reference paper/);
});

test("buildLiteratureMatrixCsv, Markdown and BibTeX bundle handle escaping and citekey collisions", () => {
  const rows = [
    {
      itemId: "i1",
      itemKey: "a1",
      itemKind: "paper",
      role: "evidence" as const,
      title: 'Paper "A", with comma',
      originalTitle: "Salmonid genome evolution",
      author: "Dan Macqueen",
      journal: "MBE",
      year: "2026",
      doi: "10.1093/mbe/001",
      url: "https://doi.org/10.1093/mbe/001",
      sourceName: "MBE",
      takeaway: "Key baseline",
      isPreprint: false,
      versionStatus: "published",
      studyDesign: "Comparative genomics",
      coreFindings: "LORe persists",
      limitations: "Small taxon sampling",
      evidenceBoundary: null,
      summary: null,
    },
    {
      itemId: "i2",
      itemKey: "a2",
      itemKind: "paper",
      role: "method" as const,
      title: "Second paper same key",
      originalTitle: "Salmonid genome assembly",
      author: "Dan Macqueen",
      journal: "Nature Genetics",
      year: "2026",
      doi: null,
      publishedDoi: "10.1038/ng/002",
      url: "https://doi.org/10.1038/ng/002",
      sourceName: "bioRxiv",
      takeaway: "Upgraded preprint",
      isPreprint: true,
      versionStatus: "preprint_and_published",
    },
  ];
  const csv = buildLiteratureMatrixCsv(rows);
  assert.ok(csv.startsWith("\uFEFF"));
  assert.ok(csv.includes('"Paper ""A"", with comma"'));

  const md = buildLiteratureMatrixMarkdown("Test Proj", rows);
  assert.match(md, /文献证据横向对比矩阵/);

  const bib = buildProjectBibtexBundle(rows);
  assert.equal(bib.count, 2);
  const keys = [...bib.bibtex.matchAll(/^@\w+\{([^,]+),/gm)].map((m) => m[1]);
  assert.equal(new Set(keys).size, 2, `expected deduplicated citekeys, got ${keys.join(", ")}`);
  assert.match(bib.bibtex, /10\.1038\/ng\/002/);
  assert.match(bib.bibtex, /@article\{/);
});

test("buildMethodsAndDataDraft outputs bilingual EN + ZH sections and milestones merge into calendar", () => {
  const entries = normalizeRunbookEntries([
    { id: "r1", kind: "software", name: "hifiasm", versionOrAccession: "0.19.8", speciesOrStep: "haplotype assembly", paramsOrMetrics: "--h1 --h2 -t 64" },
    { id: "r2", kind: "dataset", name: "Rainbow trout HiFi", versionOrAccession: "PRJNA123456", speciesOrStep: "Oncorhynchus mykiss", paramsOrMetrics: "N50=42Mb, BUSCO=98.6%" },
  ]);
  const draft = buildMethodsAndDataDraft({ title: "Trout T2T" }, entries);
  assert.match(draft.english, /hifiasm v0\.19\.8/);
  assert.match(draft.english, /PRJNA123456/);
  assert.match(draft.chinese, /材料与方法/);
  assert.match(draft.chinese, /数据与代码可用性声明/);

  assert.ok(MILESTONE_TEMPLATES.nsfc.items.length >= 5);
  assert.ok(normalizeMilestones([{ id: "m1", title: "Task 1", done: false, dueDate: "2027-01-10" }]).length === 1);
  assert.ok(normalizeReviewItems([{ id: "rv1", reviewer: "R1", comment: "Fix Fig 2", status: "todo" }]).length === 1);
  assert.equal(normalizeRadarConfig({ keywords: ["sdY", "sdY"], thinkHistory: [] }).keywords?.length, 1);

  const events = mergeCalendarEvents({
    today: "2026-12-31",
    projects: [{
      id: "p1",
      title: "2027 NSFC",
      kind: "grant",
      status: "drafting",
      deadline: "2027-03-15",
      milestones: [
        { id: "m1", title: "完成假说图", done: false, dueDate: "2027-01-05", category: "figure" },
        { id: "m2", title: "已完成初稿", done: true, dueDate: "2026-12-20", category: "writing" },
      ],
    }],
    reminders: [],
  });
  assert.equal(events.length, 3);
  const msEvent = events.find((e) => e.id === "ms:p1:m1");
  assert.ok(msEvent);
  assert.equal(msEvent.daysLeft, 5);
  assert.equal(msEvent.done, false);
  assert.equal(msEvent.subtitle, "2027 NSFC");
});

test("Batch B auth-guard isolates EVOBIO_ADMIN_TOKEN, guards private reads, and enforces receipt release cooldown", () => {
  const ingest = "ingest-secret-token-1234567890";
  const admin = "admin-secret-token-abcdefghij";

  assert.equal(resolveAdminWriteToken({ adminToken: admin, ingestToken: ingest }), admin);
  assert.equal(resolveAdminWriteToken({ adminToken: "", ingestToken: ingest }), ingest);
  assert.equal(resolveAdminWriteToken({ adminToken: null, ingestToken: null }), "");

  // Default Mac mini mode remains open without token.
  assert.deepEqual(
    evaluatePrivateAccess({ writeProtectEnabled: false, adminToken: "", ingestToken: "", headers: {} }),
    { ok: true },
  );

  // Enabled without >=16-char token fails closed with 403.
  assert.deepEqual(
    evaluatePrivateAccess({ writeProtectEnabled: true, adminToken: "short", ingestToken: "", headers: {} }),
    { ok: false, status: 403, code: "write_token_unconfigured" },
  );

  // Dedicated EVOBIO_ADMIN_TOKEN rejects INGEST_TOKEN on private routes.
  assert.deepEqual(
    evaluatePrivateAccess({
      writeProtectEnabled: true,
      adminToken: admin,
      ingestToken: ingest,
      headers: { authorization: `Bearer ${ingest}` },
    }),
    { ok: false, status: 401, code: "unauthorized" },
  );
  assert.deepEqual(
    evaluatePrivateAccess({
      writeProtectEnabled: true,
      adminToken: admin,
      ingestToken: ingest,
      headers: { authorization: `Bearer ${admin}` },
    }),
    { ok: true },
  );
  assert.deepEqual(
    evaluatePrivateAccess({
      writeProtectEnabled: true,
      adminToken: admin,
      ingestToken: ingest,
      headers: { cookie: `${WRITE_SESSION_COOKIE}=${makeWriteSessionValue(admin)}` },
    }),
    { ok: true },
  );

  // Same-request retry (attempt > 0) must NEVER release an unknown receipt.
  const now = 1_800_000_000_000;
  assert.equal(
    canReleaseUnknownReceipt({ attempt: 1, updatedAtMs: now - MANUAL_RECEIPT_RELEASE_COOLDOWN_MS - 60_000, nowMs: now }),
    false,
  );
  // Fresh request before cooldown (600ms or 5m) must NOT release.
  assert.equal(canReleaseUnknownReceipt({ attempt: 0, updatedAtMs: now - 600, nowMs: now }), false);
  assert.equal(canReleaseUnknownReceipt({ attempt: 0, updatedAtMs: now - 5 * 60_000, nowMs: now }), false);
  // Fresh request after 30m cooldown may release.
  assert.equal(
    canReleaseUnknownReceipt({ attempt: 0, updatedAtMs: now - MANUAL_RECEIPT_RELEASE_COOLDOWN_MS, nowMs: now }),
    true,
  );

  // Source wiring assertions for async pg-boss queue & private GET protection.
  const srvSrc = readFileSync(path.join(REPO_ROOT, "modules/evobio/server.ts"), "utf8");
  assert.match(srvSrc, /queues:\s*\[evobioDemandLlmQueue\]/);
  assert.match(srvSrc, /app\.get\("\/api\/site\/evobio\/jobs\/:jobId"/);
  assert.match(srvSrc, /enqueueEvobioDemandJob/);
  assert.match(srvSrc, /checkPrivateReadAllowed/);

  const consoleSrc = readFileSync(path.join(REPO_ROOT, "modules/evobio/backend/console.ts"), "utf8");
  const synBlock = consoleSrc.slice(consoleSrc.indexOf("export async function synthesizeResearchGaps"));
  assert.doesNotMatch(synBlock, /releaseUnknownReceipt/);

  const thinkSrc = readFileSync(path.join(REPO_ROOT, "modules/evobio/backend/workspace-think.ts"), "utf8");
  assert.doesNotMatch(thinkSrc, /releaseUnknownReceipt/);

  const demandSrc = readFileSync(path.join(REPO_ROOT, "modules/evobio/backend/demand-jobs.ts"), "utf8");
  assert.match(demandSrc, /defineQueue<EvobioDemandJobPayload>/);
  assert.match(demandSrc, /evobio\.demand-llm/);
  assert.doesNotMatch(demandSrc, /"cron\./);
});

test("V9.37: score-band honors EVOBIO_SCORE_SINGLE_VOTE and EVOBIO_SCORE_CRITICAL_BAND without nulling in-band scores", async () => {
  const {
    SCORE_CRITICAL_BAND,
    effectiveCriticalBand,
    effectiveScoreCalls,
    scoreNeedsSecondVote,
    scoresAtThreshold,
    scoresSelect,
    shownScore,
  } = await import("../../../packages/backend/src/editorial/score-band.ts");

  const mk = (values: number[], threshold: number) => ({
    model: "m",
    threshold,
    values,
    receiptIds: values.map((_, i) => i + 1),
    reused: false,
  });

  // Default unset env preserves upstream ±12 contract.
  assert.equal(SCORE_CRITICAL_BAND, 12);
  assert.equal(effectiveCriticalBand({}), 12);
  assert.equal(effectiveScoreCalls({}), 2);
  assert.equal(scoreNeedsSecondVote(84 - 12, 84, {}), true);
  assert.equal(shownScore(mk([84], 84), {}), null);
  assert.equal(scoresSelect(mk([84], 84), undefined, {}), false);

  // Single-vote mode resolves all single scores without nulling in-band articles.
  const singleEnv: NodeJS.ProcessEnv = { EVOBIO_SCORE_SINGLE_VOTE: "true" };
  assert.equal(effectiveScoreCalls(singleEnv), 1);
  assert.equal(scoreNeedsSecondVote(84, 84, singleEnv), false);
  assert.equal(shownScore(mk([78], 84), singleEnv), 78);
  assert.equal(scoresSelect(mk([78], 84), undefined, singleEnv), false);
  assert.equal(shownScore(mk([84], 84), singleEnv), 84);
  assert.equal(scoresSelect(mk([84], 84), undefined, singleEnv), true);
  assert.equal(shownScore(mk([88], 86), singleEnv), 88);
  assert.equal(scoresSelect(mk([88], 86), undefined, singleEnv), true);
  assert.deepEqual(scoresAtThreshold(mk([84, 70], 84), 84, singleEnv)?.values, [84]);

  // Narrowed-band 2-vote mode (±6) keeps in-band fail-closed and early-stops outside ±6.
  const band6Env: NodeJS.ProcessEnv = { EVOBIO_SCORE_CRITICAL_BAND: "6" };
  assert.equal(effectiveCriticalBand(band6Env), 6);
  assert.equal(scoreNeedsSecondVote(77, 84, band6Env), false);
  assert.equal(shownScore(mk([77], 84), band6Env), 77);
  assert.equal(scoreNeedsSecondVote(78, 84, band6Env), true);
  assert.equal(shownScore(mk([78], 84), band6Env), null);
  assert.equal(shownScore(mk([91], 84), band6Env), 91);
  assert.equal(scoresSelect(mk([91], 84), undefined, band6Env), true);

  // Worker sync wiring for historical null-score auto-healing and missing personal relevance backfill.
  const syncSrc = readFileSync(path.join(REPO_ROOT, "modules/evobio/backend/sync.ts"), "utf8");
  assert.match(syncSrc, /export async function repairNullSingleVoteScores/);
  assert.match(syncSrc, /WITH true_latest_an AS/);
  assert.match(syncSrc, /grouping_status = 'pending'/);
  assert.match(syncSrc, /queueProcessing\(row\.article_id,\s*\{\s*db:\s*tx\s*\}\)/);
  assert.match(syncSrc, /export async function repairMissingPersonalRelevance/);
});

test("V9.38: software classifier separates non-bio tools into general_tools and bookmarks-enrich supports forceRetry without ghost counts", async () => {
  const { classifySoftwareCategory, isBioinfoGithubRepo } = await import("../backend/github-stars-math.ts");
  const mkRepo = (fullName: string, description: string | null = null, topics: string[] = []) => ({
    fullName,
    name: fullName.split("/")[1] ?? fullName,
    description,
    htmlUrl: `https://github.com/${fullName}`,
    homepage: null,
    topics,
    language: null,
    stargazersCount: 0,
    pushedAt: null,
    archived: false,
    fork: false,
  });

  // Non-bio utilities must NOT be tagged as assembly_structure or population_variation.
  for (const repo of [
    mkRepo("LewisOrton/tailremote", "The fastest remote desktop. 0.5 MB native host"),
    mkRepo("MetaCubeX/ClashX.Meta", null),
    mkRepo("jingyaogong/minimind", "Train your own 64M LLM from scratch"),
    mkRepo("Thysrael/Horizon", "Your personal AI news radar"),
    mkRepo("wkentaro/gdown", "Google Drive public file downloader"),
    mkRepo("smol-machines/smolvm", "An embeddable, portable, branchable virtual machine"),
  ]) {
    assert.equal(isBioinfoGithubRepo(repo), false, repo.fullName);
    assert.equal(classifySoftwareCategory(repo), "general_tools", repo.fullName);
  }

  // Real bioinformatics software stays accurately categorized.
  assert.equal(classifySoftwareCategory(mkRepo("lh3/minimap2", "A versatile pairwise aligner for genomic and spliced nucleotide sequences")), "assembly_structure");
  assert.equal(classifySoftwareCategory(mkRepo("ncbi/egapx", "Eukaryotic Genome Annotation Pipeline-External")), "assembly_structure");
  assert.equal(classifySoftwareCategory(mkRepo("knausb/vcfR", "Tools to work with variant call format files")), "population_variation");
  assert.equal(classifySoftwareCategory(mkRepo("DessimozLab/edgehog", "Infering ancestral synteny with hierarchical orthologous groups")), "comparative_evolution");
  assert.equal(classifySoftwareCategory(mkRepo("scverse/scanpy", "Single-cell analysis in Python")), "multiomics_singlecell");

  // Source wiring assertions for editable category, forceRetry translation, and console button.
  const srvSrc = readFileSync(path.join(REPO_ROOT, "modules/evobio/server.ts"), "utf8");
  assert.match(srvSrc, /const PatchSoftwareSchema = z\.object\(\{[\s\S]*category:/);
  assert.match(srvSrc, /updateSoftwarePackage\(slug, parsed\.data\)/);
  assert.match(srvSrc, /forceRetry/);

  const enrichSrc = readFileSync(path.join(REPO_ROOT, "modules/evobio/backend/bookmarks-enrich.ts"), "utf8");
  assert.match(enrichSrc, /\/\[\\u4e00-\\u9fff\]\/\.test\(zh\)/);
  assert.match(enrichSrc, /attemptTag:\s*retryTag/);
  assert.match(enrichSrc, /translateError/);
  assert.match(enrichSrc, /evobio_archive_entries ae[\s\S]*remHotT|remHotT[\s\S]*evobio_archive_entries ae/);

  const swUiSrc = readFileSync(path.join(REPO_ROOT, "modules/evobio/web/software.tsx"), "utf8");
  assert.match(swUiSrc, /updateCategory\(sw\.slug, e\.target\.value\)/);

  const consoleUiSrc = readFileSync(path.join(REPO_ROOT, "modules/evobio/web/console.tsx"), "utf8");
  assert.match(consoleUiSrc, /释放卡住并立即翻译收藏/);
});

test("V9.39: audit stabilization regressions — shared role meta, private access guard, and 4-year trend history coverage", async () => {
  const { getRoleMetaForKind, PROJECT_ROLE_ORDER } = await import("../shared/workspace-math.ts");
  for (const kind of ["grant", "ongoing_grant", "paper", "direction", "idea"] as const) {
    const meta = getRoleMetaForKind(kind);
    for (const role of PROJECT_ROLE_ORDER) {
      assert.ok(meta[role]?.label && meta[role]?.cls, `${kind} role ${role} must define label & cls`);
    }
  }
  assert.equal(getRoleMetaForKind("paper").evidence.label, "引言背景");
  assert.equal(getRoleMetaForKind("grant").evidence.label, "立项依据");

  const { evaluatePrivateAccess, makeWriteSessionValue, WRITE_SESSION_COOKIE } = await import("../backend/auth-guard.ts");
  const secret = "evobio-admin-secret-token-2027";
  assert.deepEqual(
    evaluatePrivateAccess({ writeProtectEnabled: false, adminToken: "", ingestToken: "", headers: {} }),
    { ok: true },
  );
  assert.deepEqual(
    evaluatePrivateAccess({ writeProtectEnabled: true, adminToken: "short", ingestToken: "", headers: {} }),
    { ok: false, status: 403, code: "write_token_unconfigured" },
  );
  assert.deepEqual(
    evaluatePrivateAccess({ writeProtectEnabled: true, adminToken: secret, ingestToken: "", headers: {} }),
    { ok: false, status: 401, code: "unauthorized" },
  );
  assert.deepEqual(
    evaluatePrivateAccess({
      writeProtectEnabled: true,
      adminToken: secret,
      ingestToken: "",
      headers: { authorization: `Bearer ${secret}` },
    }),
    { ok: true },
  );
  assert.deepEqual(
    evaluatePrivateAccess({
      writeProtectEnabled: true,
      adminToken: secret,
      ingestToken: "",
      headers: { cookie: `${WRITE_SESSION_COOKIE}=${makeWriteSessionValue(secret)}` },
    }),
    { ok: true },
  );

  const { computeMultiHorizonMetrics } = await import("../backend/trends-math.ts");
  const DAY = 86_400_000;
  const now = new Date("2027-01-01T12:00:00Z");
  const makeDailySeries = (days: number) =>
    Array.from({ length: days }, (_, idx) => ({
      day: new Date(now.getTime() - (idx + 1) * DAY).toISOString().slice(0, 10),
      count: 1,
    }));

  // Full 4-year steady 1/day series -> 0% 2Y growth, sufficient history.
  const full4y = computeMultiHorizonMetrics({
    localDailyCounts: makeDailySeries(1460),
    corpusEarliestMs: now.getTime() - 1460 * DAY,
    now,
  });
  assert.equal(full4y.localHorizons["2y"].currentCount, 730);
  assert.equal(full4y.localHorizons["2y"].previousCount, 730);
  assert.equal(full4y.localHorizons["2y"].growthPct, 0);
  assert.equal(full4y.localHorizons["2y"].insufficientHistory, undefined);

  // Only 3-year steady 1/day corpus -> rate-normalized to 0% instead of false +100%, flagged insufficientHistory.
  const partial3y = computeMultiHorizonMetrics({
    localDailyCounts: makeDailySeries(1095),
    corpusEarliestMs: now.getTime() - 1095 * DAY,
    now,
  });
  assert.equal(partial3y.localHorizons["2y"].currentCount, 730);
  assert.equal(partial3y.localHorizons["2y"].previousCount, 365);
  assert.equal(partial3y.localHorizons["2y"].growthPct, 0);
  assert.equal(partial3y.localHorizons["2y"].insufficientHistory, true);
  assert.equal(partial3y.localHorizons["2y"].historyCoverageRatio, 0.5);
});
