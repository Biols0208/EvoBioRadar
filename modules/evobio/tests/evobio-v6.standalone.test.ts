// Zero-DB, zero-network verification suite for EvoBioRadar V6.0 interactive self-management & starred preference drift.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { REPO_ROOT } from "@aihot/backend/config";
import { FOCAL_LAB_DOMAINS } from "../shared/types.ts";
import { assertSupportedConfig } from "@aihot/backend/sources/config-keys";
import { migrationDataPlacementViolations, migrationPlan } from "../../../scripts/migration-safety.ts";
import { loadPersonalProfile } from "../backend/extractors.ts";
import { applyWeightOverrides } from "../backend/calibration-math.ts";
import {
  analyzeStarredPreferences,
  buildCustomJournalSourceConfig,
  buildIssnProviderConfig,
  normalizeGithubRepo,
  normalizeIssn,
} from "../backend/preferences-math.ts";
import {
  describeFetchError,
  extractCorrespondingAuthorName,
  inferLabDomainFromTopics,
  mergeBibtexIntoLabData,
  mergeMultiSourceLabWorks,
  normalizeGoogleScholarId,
  normalizeOpenAlexAuthorId,
  normalizeOrcid,
  parseExtraOpenAlexIds,
  parseOrcidPersonName,
  parseOrcidWorksPayload,
  parseScholarBibtexWorks,
} from "../backend/labs-math.ts";
import { buildInsightStages } from "../shared/insights-stages.ts";
import { parseCrossrefWork, parseEuropePmcSearch } from "../backend/enrichment-parsers.ts";
import {
  buildBookmarksDiskSnapshot,
  mergeBookmarkLists,
  normalizeBookmarkInput,
  normalizeBookmarkNote,
  normalizeBookmarkStatus,
  normalizeBookmarkTags,
  parseBookmarksDiskSnapshot,
} from "../backend/bookmarks-math.ts";
import { buildTrackedJournalCatalog, extractIssnsFromEpmcUrl } from "../backend/journal-catalog-math.ts";
import { decodeXmlBytes, DEFAULT_HOT_FEEDS, filterHotItem, parseEnvHotFeeds, parseRssOrAtomXml } from "../backend/hot-news-math.ts";
import {
  buildBibtexEntry,
  buildMarkdownNote,
  buildStarredBibtexBundle,
  buildStarredMarkdownBundle,
  makeCiteKey,
} from "../shared/citation.ts";
import {
  buildWechatChannelRequest,
  buildWechatDigestMarkdown,
  detectWechatChannel,
} from "../backend/wechat-format.ts";
import {
  buildCrossSpeciesMatches,
  buildDeterministicSynthesisMarkdown,
  computeScorePercentiles,
  estimateRmbCost,
  PURPOSE_LABELS,
  summarizeTokenBreakdown,
} from "../backend/console-math.ts";
import { SELECTION } from "../../../industry/selection.ts";

test("all evobio SQL migrations pass online migration safety and data placement", () => {
  const dir = path.join(REPO_ROOT, "modules/evobio/migrations");
  const files = readdirSync(dir).filter((f) => f.endsWith(".sql")).sort();
  assert.ok(files.length >= 36);
  for (const file of files) {
    const sqlText = readFileSync(path.join(dir, file), "utf8");
    const plan = migrationPlan(sqlText);
    assert.ok(["transaction", "index"].includes(plan.kind), `${file}: unexpected kind ${plan.kind}`);
    assert.deepEqual(migrationDataPlacementViolations(sqlText), [], `${file}: data placement violation`);
  }
});

test("normalizeGithubRepo, normalizeIssn and buildCustomJournalSourceConfig emit valid configs", () => {
  const gh = normalizeGithubRepo("https://github.com/CSU-KangHu/HiTE.git");
  assert.ok(gh);
  assert.equal(gh.fullRepo, "CSU-KangHu/HiTE");
  assert.equal(gh.sourceId, "gh-csu-kanghu-hite");
  assert.equal(normalizeGithubRepo("https://github.com/orgs/nf-core"), null);

  assert.equal(normalizeIssn("09621083"), "0962-1083");
  assert.equal(normalizeIssn("2041-210x"), "2041-210X");
  assert.equal(normalizeIssn("invalid"), null);

  const byIssn = buildCustomJournalSourceConfig({ name: "Molecular Ecology", issn: "0962-1083" });
  assert.equal(byIssn.kind, "json_list");
  assert.equal(byIssn.mode, "epmc_issn");
  assert.match(String(byIssn.config.url), /ISSN%3A%220962-1083%22/);
  assert.doesNotMatch(String(byIssn.config.url), /SRC%3AMED/);
  assertSupportedConfig(byIssn.kind, byIssn.config);

  const byRss = buildCustomJournalSourceConfig({ name: "Custom Bio Feed", feedUrl: "https://example.org/rss.xml" });
  assert.equal(byRss.kind, "rss");
  assert.equal(byRss.mode, "rss");
  assertSupportedConfig(byRss.kind, byRss.config);
});

test("analyzeStarredPreferences enforces damped gradual steps and extracts keywords/labs", () => {
  const profile = loadPersonalProfile(REPO_ROOT);
  const firstTopic = profile.topics[0]!;
  const docs = [
    { articleId: "a1", title: "Spatial epigenomics reveals enhancer turnover in teleosts", text: "", matchedTopics: [firstTopic.label], taxonGroup: "fish_aquatic", author: "A", institutionName: "INRAE LPGP" },
    { articleId: "a2", title: "Spatial epigenomics across vertebrate gonads", text: "", matchedTopics: [firstTopic.label], taxonGroup: "vertebrate", author: "B", institutionName: "INRAE LPGP" },
    { articleId: "a3", title: "Spatial epigenomics in salmonid rediploidization", text: "", matchedTopics: [firstTopic.label], taxonGroup: "fish_aquatic", author: "C", institutionName: "Roslin Institute" },
  ];
  const res = analyzeStarredPreferences(docs, profile, { topicWeightDeltas: {}, customKeywords: [], customTaxa: [] }, ["University of Edinburgh"]);
  const top = res.topTopics.find((t) => t.slug === firstTopic.slug)!;
  assert.ok(top.stepDelta >= 1 && top.stepDelta <= 4);
  assert.ok(res.suggestedKeywords.includes("spatial epigenomics"));
  assert.ok(res.suggestedLabs.some((l) => l.name === "INRAE LPGP" && l.count === 2));

  const adjusted = applyWeightOverrides(profile, {
    topicWeightDeltas: { [firstTopic.slug]: top.nextDelta },
    focalTaxaDelta: 0,
    customKeywords: ["spatial epigenomics"],
    customTaxa: ["tilapia"],
  });
  assert.ok(adjusted.topics.some((t) => t.slug === "custom-keywords" && t.keywords.includes("spatial epigenomics")));
  assert.ok(adjusted.focalTaxa.keywords.includes("tilapia"));
});

test("ORCID normalization, ORCID API name parsing and sources.json config validity", () => {
  assert.equal(normalizeOrcid("https://orcid.org/0000-0002-1825-0097"), "0000-0002-1825-0097");
  assert.equal(normalizeOrcid("0000-0002-1825-0097"), "0000-0002-1825-0097");
  assert.equal(normalizeOrcid("0000-0002-1825-009x"), "0000-0002-1825-009X");
  assert.equal(normalizeOrcid("not-an-orcid"), null);
  assert.equal(normalizeOpenAlexAuthorId("https://openalex.org/A5023888391"), "A5023888391");
  assert.equal(normalizeOpenAlexAuthorId("a123456"), "A123456");
  assert.equal(parseOrcidPersonName({ name: { "credit-name": { value: "Jane Doe" } } }), "Jane Doe");
  assert.equal(parseOrcidPersonName({ name: { "given-names": { value: "Jane" }, "family-name": { value: "Doe" } } }), "Jane Doe");

  const sources = JSON.parse(readFileSync(path.join(REPO_ROOT, "industry/sources.json"), "utf8")) as {
    sources: Array<{ id: string; kind: any; participation_mode: string; config: Record<string, unknown> }>;
  };
  assert.ok(sources.sources.length >= 35);
  for (const s of sources.sources) {
    assertSupportedConfig(s.kind, s.config);
  }
});

test("bookmarks-math normalizes, merges and round-trips disk JSON snapshots", () => {
  const a = normalizeBookmarkInput({
    id: "paper-1",
    title: "Salmonid rediploidization dynamics",
    summary: null,
    sourceName: "MBE",
    savedAt: "2026-12-27T08:00:00.000Z",
    publishedAt: "2026-12-20T00:00:00.000Z",
    score: 88.4,
    aiSelected: true,
  });
  const aNewer = normalizeBookmarkInput({
    id: "paper-1",
    title: "Salmonid rediploidization dynamics",
    summary: "Updated summary",
    sourceName: "",
    savedAt: "2026-12-27T10:00:00.000Z",
    publishedAt: null,
    score: null,
    aiSelected: false,
  });
  const b = normalizeBookmarkInput({
    id: "paper-2",
    title: "Sex chromosome turnover",
    savedAt: "2026-12-27T12:00:00.000Z",
  });
  assert.ok(a && aNewer && b);
  assert.equal(normalizeBookmarkInput({ id: "bad id with spaces", title: "Nope" }), null);
  const merged = mergeBookmarkLists([a], [aNewer, b]);
  assert.deepEqual(merged.map((m) => m.id), ["paper-2", "paper-1"]);
  assert.equal(merged[1]!.summary, "Updated summary");
  assert.equal(merged[1]!.sourceName, "MBE");
  assert.equal(merged[1]!.score, 88);
  assert.equal(merged[1]!.aiSelected, true);

  const snapshot = buildBookmarksDiskSnapshot(merged, new Date("2026-12-27T13:00:00.000Z"));
  const roundTripped = parseBookmarksDiskSnapshot(JSON.stringify(snapshot));
  assert.deepEqual(roundTripped, merged);

  // Regression (> 1,000 items): disk snapshot serialization and parsing must never truncate large libraries.
  const baseMs = Date.parse("2026-12-01T00:00:00.000Z");
  const bulk = Array.from({ length: 1005 }, (_, idx) =>
    normalizeBookmarkInput({
      id: `bulk-paper-${idx + 1}`,
      title: `Paper ${idx + 1}`,
      savedAt: new Date(baseMs + idx * 1000).toISOString(),
    })!,
  );
  const bulkSnap = buildBookmarksDiskSnapshot(bulk, new Date("2026-12-28T00:00:00.000Z"));
  assert.equal(bulkSnap.count, 1005);
  assert.equal(bulkSnap.items.length, 1005);
  const parsedBulk = parseBookmarksDiskSnapshot(JSON.stringify(bulkSnap));
  assert.equal(parsedBulk.length, 1005);
  assert.equal(parsedBulk[0]!.id, "bulk-paper-1005");
  assert.equal(parsedBulk[1004]!.id, "bulk-paper-1");
});

test("server retention, bookmark registration, ignore hygiene, and module boundaries", () => {
  const serverSrc = readFileSync(path.join(REPO_ROOT, "modules/evobio/server.ts"), "utf8");
  assert.match(serverSrc, /evobio_bookmarks:\s*"core"/);
  assert.match(serverSrc, /evobio_preference_history:\s*"bounded"/);
  assert.match(serverSrc, /retention:\s*\(now\)\s*=>\s*pruneEvobioRetention\(now\)/);

  const backendDir = path.join(REPO_ROOT, "modules/evobio/backend");
  for (const file of readdirSync(backendDir).filter((f) => f.endsWith(".ts"))) {
    const src = readFileSync(path.join(backendDir, file), "utf8");
    assert.doesNotMatch(src, /(^|[^A-Za-z0-9_])fetch\s*\(/, `${file}: bare fetch() forbidden in backend`);
    assert.doesNotMatch(src, /\bfirst_party\b/, `${file}: dropped sources.first_party column referenced`);
  }

  const webDir = path.join(REPO_ROOT, "modules/evobio/web");
  for (const file of readdirSync(webDir).filter((f) => f.endsWith(".tsx"))) {
    const src = readFileSync(path.join(webDir, file), "utf8");
    assert.doesNotMatch(src, /from\s+["'](?:node:|@aihot\/backend)/, `${file}: forbidden server import in web`);
  }

  const gitignore = readFileSync(path.join(REPO_ROOT, ".gitignore"), "utf8");
  const dockerignore = readFileSync(path.join(REPO_ROOT, ".dockerignore"), "utf8");
  assert.match(gitignore, /__pycache__\//);
  assert.match(dockerignore, /__pycache__\//);

  const sharedDir = path.join(REPO_ROOT, "modules/evobio/shared");
  for (const file of readdirSync(sharedDir).filter((f) => f.endsWith(".ts"))) {
    const src = readFileSync(path.join(sharedDir, file), "utf8");
    assert.doesNotMatch(src, /from\s+["'](?:node:|@aihot\/backend)/, `${file}: forbidden server import in shared`);
  }
});

test("citation formatter, bookmark tags/notes, and WeChat digest formatting", () => {
  assert.deepEqual(normalizeBookmarkTags(["#WGD", "wgd", " 基金素材 ", ""]), ["WGD", "基金素材"]);
  assert.equal(normalizeBookmarkNote("  test note  "), "test note");
  assert.equal(normalizeBookmarkNote("   "), null);

  const citeInput = {
    id: "salmon-wgd-01",
    title: "鲑科重二倍化后的性别决定基因演化",
    originalTitle: "Rediploidization shapes sex determination in salmonids",
    author: "Smith J; Doe A",
    journal: "Molecular Biology and Evolution",
    publishedAt: "2026-10-12",
    doi: "10.1093/molbev/msaf001",
    url: "https://doi.org/10.1093/molbev/msaf001",
    scientificScore: 91,
    relevanceScore: 96,
    tags: ["WGD", "基金素材"],
    note: "可用于比较 Ss4R LORe 区域",
    insights: { coreQuestion: "LORe 区域是否促进性别基因周转？" },
  };
  assert.equal(makeCiteKey(citeInput), "smith2026rediploidization");
  const bib = buildBibtexEntry(citeInput);
  assert.match(bib, /^@article\{smith2026rediploidization,/);
  assert.match(bib, /doi = \{10\.1093\/molbev\/msaf001\}/);
  const md = buildMarkdownNote(citeInput);
  assert.match(md, /scientific_score: 91/);
  assert.match(md, /核心科学问题/);
  assert.match(buildStarredBibtexBundle([citeInput]), /@article/);
  assert.match(buildStarredMarkdownBundle([citeInput]), /共 1 条/);

  assert.equal(detectWechatChannel({}), null);
  assert.equal(detectWechatChannel({ WECHAT_WEBHOOK_URL: "https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=abc" }), "wecom_webhook");
  assert.equal(detectWechatChannel({ WECHAT_SERVERCHAN_SENDKEY: "SCT123" }), "serverchan");
  assert.equal(detectWechatChannel({ WECHAT_PUSHPLUS_TOKEN: "tok" }), "pushplus");

  const digest = buildWechatDigestMarkdown({
    date: "2026-12-27",
    siteUrl: "http://100.64.0.1:3000",
    mustRead: [{ id: "a1", title: "测试论文".repeat(80), sourceName: "MBE", score: 90, reason: "启发很强" }],
    myResearch: [{ id: "a2", title: "鲑科性别决定", relevanceScore: 92, strategy: "focus" }],
    updates: [{ kind: "software", title: "hifiasm", detail: "v0.25.0", url: "https://github.com/chhylp123/hifiasm/releases" }],
    risingTrends: [{ name: "重二倍化", count30d: 14, growthRate: 1.52, status: "surging" }],
  });
  assert.ok(Buffer.byteLength(digest, "utf8") <= 4096);
  const reqWecom = buildWechatChannelRequest("wecom_webhook", { WECHAT_WEBHOOK_URL: "https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=abc" }, "T", digest);
  assert.equal(JSON.parse(reqWecom.body).msgtype, "markdown");
  const reqSc3 = buildWechatChannelRequest("serverchan", { WECHAT_SERVERCHAN_SENDKEY: "sctp1234tXYZ" }, "T", digest);
  assert.equal(reqSc3.url, "https://1234.push.ft07.com/send/sctp1234tXYZ.send");
  const reqScUrl = buildWechatChannelRequest("serverchan", { WECHAT_SERVERCHAN_SENDKEY: "https://sctapi.ftqq.com/SCTabc.send" }, "T", digest);
  assert.equal(reqScUrl.url, "https://sctapi.ftqq.com/SCTabc.send");
  const digestNaN = buildWechatDigestMarkdown({
    date: "2026-12-27",
    siteUrl: "http://100.64.0.1:3000",
    mustRead: [{ id: "a1", title: "NaN guard", sourceName: "MBE", score: Number.NaN }],
    myResearch: [],
    updates: [],
    risingTrends: [{ name: "test", count30d: 3, growthRate: Number.NaN, status: "surging" }],
  });
  assert.match(digestNaN, /G=\+0\.00/);
  const reqPp = buildWechatChannelRequest("pushplus", { WECHAT_PUSHPLUS_TOKEN: "tok" }, "T", digest);
  assert.equal(reqPp.url, "https://www.pushplus.plus/send");
});

test("V8 console token breakdown, deterministic synthesis, and cross-species matching", () => {
  const summary = summarizeTokenBreakdown([
    { purpose: "score_article", calls: 40, failed: 1, tokensIn: 80_000, tokensOut: 4_000, cachedTokens: 10_000 },
    { purpose: "research_insights", calls: 5, failed: 0, tokensIn: 14_000, tokensOut: 6_000, cachedTokens: 0 },
  ]);
  assert.equal(summary.totalTokens, 104_000);
  assert.equal(summary.topPurpose?.purpose, "score_article");
  assert.ok(summary.topPurpose!.sharePct > 80);

  const md = buildDeterministicSynthesisMarkdown({
    title: "测试合成",
    sourceLabel: "#WGD",
    papers: [{
      articleId: "p1",
      title: "Salmonid LORe evolution",
      journal: "MBE",
      publishedAt: "2026-11-01",
      doi: "10.1093/molbev/x",
      url: "https://doi.org/10.1093/molbev/x",
      summary: "summary",
      scientificScore: 90,
      relevanceScore: 95,
      insights: { coreQuestion: "LORe 如何影响性别基因周转？", innovation: "新模型", evidenceBoundary: "缺功能验证", methodTransfer: "迁移至植物" },
    }],
  });
  assert.match(md, /零 Token 结构化合成/);
  assert.match(md, /LORe 如何影响性别基因周转/);

  const matches = buildCrossSpeciesMatches(
    [{ id: "d1", repository: "NCBI", accession: "GCA_001", title: "Cichlid sex chromosome genome", organism: "Cichlid fish", taxonGroup: "fish_aquatic", url: "https://example.org" }],
    [{ articleId: "p1", title: "Sex chromosome turnover in teleost fish", journal: "MBE", taxonGroup: "fish_aquatic", text: "gonad transcriptome", relevanceScore: 88 }],
  );
  assert.equal(matches.length, 1);
  assert.ok(matches[0]!.sharedKeywords.includes("sex chromosome"));

  const modSrc = readFileSync(path.join(REPO_ROOT, "modules/evobio/module.ts"), "utf8");
  assert.match(modSrc, /path:\s*"console"/);
  const srvSrc = readFileSync(path.join(REPO_ROOT, "modules/evobio/server.ts"), "utf8");
  assert.match(srvSrc, /\/api\/site\/evobio\/console/);
  assert.match(srvSrc, /\/api\/site\/evobio\/synthesis\/generate/);
  assert.match(srvSrc, /\/api\/site\/evobio\/console\/sources\/bulk-pause/);
  assert.match(srvSrc, /\/api\/site\/evobio\/console\/sources\/bulk-resume/);
  assert.match(srvSrc, /\/api\/site\/evobio\/console\/actions\/recompute-trends/);
  assert.match(srvSrc, /\/api\/site\/evobio\/console\/actions\/release-unknown-receipts/);
  const insightsSrc = readFileSync(path.join(REPO_ROOT, "modules/evobio/backend/insights.ts"), "utf8");
  assert.match(insightsSrc, /autoReleaseUnknownReceiptOnce/);
  const consoleSrc = readFileSync(path.join(REPO_ROOT, "modules/evobio/backend/console.ts"), "utf8");
  assert.match(consoleSrc, /export async function releaseAllUnknownReceipts/);

  const cost = estimateRmbCost([
    { service: "deepseek", model: "deepseek-flash", tokensIn: 1_000_000, tokensOut: 200_000, cachedTokens: 500_000 },
  ]);
  assert.ok(cost.estimatedRmb > 0 && cost.estimatedRmb < 5);

  const pcts = computeScorePercentiles([
    { score: 50, count: 50 },
    { score: 70, count: 30 },
    { score: 80, count: 10 },
    { score: 85, count: 5 },
    { score: 90, count: 5 },
  ]);
  assert.equal(pcts.total, 100);
  assert.equal(pcts.p95, 90);
  assert.equal(pcts.p90, 85);
  assert.equal(pcts.p80, 80);

  const analyzeSrc = readFileSync(path.join(REPO_ROOT, "packages/backend/src/editorial/analyze.ts"), "utf8");
  assert.match(analyzeSrc, /isDedicatedScholarlySource/);
  assert.match(analyzeSrc, /SKIP_LLM_FOR_BACKFILL/);
  assert.match(analyzeSrc, /EVOBIO_SKIP_LOW_SCORE_SUMMARY/);

  assert.equal(SELECTION.thresholds.T1, 84);
  assert.equal(SELECTION.understandFloor, 82);
  assert.ok(PURPOSE_LABELS.selection_value?.label);
  assert.ok(PURPOSE_LABELS.group_gray?.label);

  const srcJson = JSON.parse(readFileSync(path.join(REPO_ROOT, "industry/sources.json"), "utf8")) as {
    sources: Array<{ id: string; kind: string; interval_minutes: number }>;
  };
  for (const s of srcJson.sources) {
    assert.ok(s.interval_minutes >= 1 && s.interval_minutes <= 1440, `${s.id}: invalid interval ${s.interval_minutes}`);
    if (s.id.startsWith("gh-")) assert.equal(s.interval_minutes, 1440, `${s.id}: github should be 1440`);
    else if (s.kind === "rss" || s.kind === "json_list") assert.ok(s.interval_minutes >= 720, `${s.id}: journal should be >= 720`);
  }
});

test("V8.2 tracked journal catalog, bookmark readingStatus, and scholarly UX wiring", () => {
  const issns = extractIssnsFromEpmcUrl("https://www.ebi.ac.uk/europepmc/webservices/rest/search?query=(ISSN%3A%220044-8486%22%20OR%20ISSN%3A1753-5131)");
  assert.deepEqual(issns, ["0044-8486", "1753-5131"]);

  const catalog = buildTrackedJournalCatalog({
    sources: [
      { id: "epmc-journals-fish-aquaculture", name: "Fish group", kind: "json_list", tier: "T1", enabled: true, health: "ok", intervalMinutes: 720, config: { url: "https://example.org?query=(ISSN%3A%220044-8486%22%20OR%20ISSN%3A%221874-7787%22)" } },
      { id: "rss-nature-methods", name: "Nature Methods", kind: "rss", tier: "T1", enabled: true, health: "ok", intervalMinutes: 720, config: {} },
      { id: "rss-biorxiv-evobio", name: "bioRxiv · Evolutionary Biology", kind: "rss", tier: "T1_5", enabled: true, health: "ok", intervalMinutes: 720, config: {} },
    ],
    customJournals: [
      { id: "cj1", sourceId: "custom-journal-1", name: "Fish & Shellfish Immunology", issn: "1050-4648", mode: "epmc_issn" },
    ],
    journalStats: { Aquaculture: { count30d: 12, countTotal: 40 } },
    sourceStats: { "rss-nature-methods": { count30d: 5, countTotal: 22 } },
  });
  assert.equal(catalog.total, 5);
  assert.equal(catalog.builtinCount, 4);
  assert.equal(catalog.customCount, 1);
  assert.equal(catalog.items.find((i) => i.issn === "0044-8486")?.count30d, 12);
  assert.equal(catalog.items.find((i) => i.issn === "1874-7787")?.name, "Marine Genomics");

  assert.equal(normalizeBookmarkStatus("citable"), "citable");
  assert.equal(normalizeBookmarkStatus("reading"), "reading");
  assert.equal(normalizeBookmarkStatus("invalid"), "to_read");

  const srvSrc = readFileSync(path.join(REPO_ROOT, "modules/evobio/server.ts"), "utf8");
  assert.match(srvSrc, /\/api\/site\/evobio\/journals\/catalog/);
  assert.match(srvSrc, /readingStatus/);
  assert.match(srvSrc, /bookmark_ids/);

  const timelineSrc = readFileSync(path.join(REPO_ROOT, "apps/web/app/features/feed/Timeline.tsx"), "utf8");
  assert.match(timelineSrc, /QuickPeekDrawer/);
  assert.match(timelineSrc, /ScholarlyFeedToolbar/);
  assert.match(timelineSrc, /CompactFeedRow/);

  const catalogSqlSrc = readFileSync(path.join(REPO_ROOT, "modules/evobio/backend/journal-catalog.ts"), "utf8");
  assert.doesNotMatch(catalogSqlSrc, /\bfirst_seen_at\b/);
  assert.match(catalogSqlSrc, /\bdiscovered_at\b/);

  const feedItemSrc = readFileSync(path.join(REPO_ROOT, "apps/web/app/features/feed/FeedItem.tsx"), "utf8");
  assert.match(feedItemSrc, /"useful"/);
  assert.match(feedItemSrc, /"neutral"/);
  assert.match(feedItemSrc, /markRead\(/);

  const consoleWebSrc = readFileSync(path.join(REPO_ROOT, "modules/evobio/web/console.tsx"), "utf8");
  assert.match(consoleWebSrc, /import\s+\{\s*Link\s*\}\s+from\s+"@aihot\/web\/lib\/link"/);

  const scopeSrc = readFileSync(path.join(REPO_ROOT, "packages/backend/src/publication/scope.ts"), "utf8");
  assert.match(scopeSrc, /export function notArchivedByReader/);
  const poolSrc = readFileSync(path.join(REPO_ROOT, "packages/backend/src/publication/pool.ts"), "utf8");
  assert.match(poolSrc, /notArchivedByReader\(\)/);
  const tlSrc = readFileSync(path.join(REPO_ROOT, "packages/backend/src/publication/timeline.ts"), "utf8");
  assert.match(tlSrc, /notArchivedByReader\(\)/);
  assert.match(srvSrc, /\/api\/site\/evobio\/archive/);
  const modSrc = readFileSync(path.join(REPO_ROOT, "modules/evobio/web.ts"), "utf8");
  assert.match(modSrc, /path:\s*"archive"/);
  const dayListSrc = readFileSync(path.join(REPO_ROOT, "apps/web/app/features/feed/DayList.tsx"), "utf8");
  assert.match(dayListSrc, /useUnreadOnly/);
  assert.match(dayListSrc, /自动隐藏已读/);
  const badgeSrc = readFileSync(path.join(REPO_ROOT, "apps/web/app/lib/scholarly-badges.ts"), "utf8");
  assert.match(badgeSrc, /clearArchivedFeedbackId/);

  const xmlItems = parseRssOrAtomXml(
    `<?xml version="1.0" encoding="utf-8"?><rss><channel><item><title><![CDATA[鲑科全基因组复制新进展]]></title><link>https://www.sciencenet.cn/htmlpaper/20261227.htm</link><description>研究揭示鱼类 WGD 后重二倍化机制</description><pubDate>Sun, 27 Dec 2026 08:00:00 +0800</pubDate></item></channel></rss>`,
  );
  assert.equal(xmlItems.length, 1);
  assert.equal(xmlItems[0]!.title, "鲑科全基因组复制新进展");
  assert.equal(filterHotItem({ title: xmlItems[0]!.title, summary: xmlItems[0]!.summary, lang: "zh", filterMode: "keyword" }).keep, true);
  assert.equal(filterHotItem({ title: "某高校举行学位授予仪式", summary: "", lang: "zh", filterMode: "keyword" }).keep, false);
  assert.equal(parseEnvHotFeeds("生物通|https://www.ebiotrade.com/rss.xml|zh|keyword").length, 1);
  assert.equal(typeof decodeXmlBytes(new TextEncoder().encode("ok"), "text/xml; charset=utf-8"), "string");

  const srcJson = JSON.parse(readFileSync(path.join(REPO_ROOT, "industry/sources.json"), "utf8")) as {
    sources: Array<{ id: string; participation_mode: string }>;
  };
  assert.equal(srcJson.sources.filter((s) => s.participation_mode === "hot_signal").length, 0);
  assert.match(srvSrc, /\/api\/site\/evobio\/hot-news/);
  assert.match(srvSrc, /\/api\/site\/evobio\/feedback\/positive/);
  const hotNewsSrc = readFileSync(path.join(REPO_ROOT, "modules/evobio/backend/hot-news.ts"), "utf8");
  assert.doesNotMatch(hotNewsSrc, /res\.ok\b/);
  assert.doesNotMatch(hotNewsSrc, /arrayBuffer\(/);
  assert.match(hotNewsSrc, /res\.status < 200 \|\| res\.status >= 300/);
  assert.match(hotNewsSrc, /res\.body\.byteOffset/);
  assert.match(hotNewsSrc, /export async function ingestExternalHotItems/);
  assert.match(hotNewsSrc, /url NOT LIKE 'email:\/\/%'/);
  assert.match(srvSrc, /\/api\/site\/evobio\/hot-news\/ingest/);

  assert.equal(DEFAULT_HOT_FEEDS.length, 12);
  const feedIds = new Set(DEFAULT_HOT_FEEDS.map((f) => f.id));
  for (const id of [
    "hengli-blog",
    "molecular-ecologist",
    "quanta-biology",
    "sciencedaily-genetics",
    "physorg-genetics",
    "sciencedaily-marine",
    "nfcore-blog",
  ]) {
    assert.ok(feedIds.has(id), `missing default hot feed: ${id}`);
  }
  const atomItems = parseRssOrAtomXml(
    `<?xml version="1.0" encoding="utf-8"?><feed><entry><title>Fast pangenome test</title><link rel="self" href="https://lh3.github.io/feed.xml"/><link rel="alternate" href="https://lh3.github.io/2026/test"/><updated>2026-12-28T00:00:00Z</updated></entry></feed>`,
  );
  assert.equal(atomItems.length, 1);
  assert.equal(atomItems[0]!.url, "https://lh3.github.io/2026/test");

  const homeSrc = readFileSync(path.join(REPO_ROOT, "apps/web/app/routes/home.tsx"), "utf8");
  assert.match(homeSrc, /\/api\/site\/evobio\/hot-news/);
  assert.match(homeSrc, /hotNews=\{hotNews\}/);
  const hotTopicsSrc = readFileSync(path.join(REPO_ROOT, "apps/web/app/features/feed/HotTopics.tsx"), "utf8");
  assert.match(hotTopicsSrc, /hotNews\?: HotNewsResponse \| null/);
  assert.match(hotTopicsSrc, /\/api\/site\/evobio\/hot-news\/feeds\//);
  const hotRouteSrc = readFileSync(path.join(REPO_ROOT, "apps/web/app/routes/hot.tsx"), "utf8");
  assert.match(hotRouteSrc, /role="switch"/);
  assert.match(hotRouteSrc, /已订阅热点源/);

  const cr = buildIssnProviderConfig("3066-3857", "crossref", "test@example.org");
  assert.equal(cr.mode, "crossref_issn");
  assertSupportedConfig("json_list", cr.config);
  const oa = buildIssnProviderConfig("3066-3857", "openalex", "test@example.org");
  assert.equal(oa.mode, "openalex_issn");
  assertSupportedConfig("json_list", oa.config);
  const sameA = buildCustomJournalSourceConfig({ name: "Genomics Communications", issn: "3066-3857", provider: "epmc" });
  const sameB = buildCustomJournalSourceConfig({ name: "Genomics Communications", issn: "3066-3857", provider: "crossref" });
  const sameC = buildCustomJournalSourceConfig({ name: "Genomics Communications", issn: "3066-3857", provider: "openalex" });
  assert.equal(sameA.sourceId, sameB.sourceId);
  assert.equal(sameB.sourceId, sameC.sourceId);

  const intSrc = readFileSync(path.join(REPO_ROOT, "modules/evobio/backend/interactive.ts"), "utf8");
  assert.match(intSrc, /collectCustomJournalWithFallback/);
  assert.match(intSrc, /fallbackUsed/);
  const trendsSrc = readFileSync(path.join(REPO_ROOT, "modules/evobio/web/trends.tsx"), "utf8");
  assert.match(trendsSrc, /升温最快/);
  assert.match(trendsSrc, /潜在新兴/);
  assert.match(trendsSrc, /单一团队虚火/);
  assert.match(trendsSrc, /effectiveRows\.slice\(0, 12\)/);
  assert.match(trendsSrc, /共现图谱/);
  assert.match(trendsSrc, /TrendSparklineSvg/);

  const mig0346 = readFileSync(path.join(REPO_ROOT, "modules/evobio/migrations/0346_evobio_hot_items_image.sql"), "utf8");
  assert.match(mig0346, /evobio_hot_items ADD COLUMN IF NOT EXISTS image_url/);
  const mig0347 = readFileSync(path.join(REPO_ROOT, "modules/evobio/migrations/0347_evobio_paper_metadata_image.sql"), "utf8");
  assert.match(mig0347, /evobio_paper_metadata ADD COLUMN IF NOT EXISTS image_url/);
  const microSrc = readFileSync(path.join(REPO_ROOT, "apps/web/app/components/ui/ScholarlyMicroCharts.tsx"), "utf8");
  assert.match(microSrc, /export function QuadrantMicroPlot/);
  assert.match(microSrc, /export function TrendSparklineSvg/);
  assert.match(microSrc, /export function SafeThumb/);
  const morningSrc = readFileSync(path.join(REPO_ROOT, "apps/web/app/features/feed/MorningBriefingView.tsx"), "utf8");
  assert.match(morningSrc, /export function MorningBriefingView/);
  const panelSrc = readFileSync(path.join(REPO_ROOT, "modules/evobio/web/ItemIntelligencePanel.tsx"), "utf8");
  assert.match(panelSrc, /export function InsightLogicChain/);
  const labsSrc = readFileSync(path.join(REPO_ROOT, "modules/evobio/web/labs.tsx"), "utf8");
  assert.match(labsSrc, /function LabEvolutionTimelineSvg/);
  const sidebarSrc = readFileSync(path.join(REPO_ROOT, "apps/web/app/components/shell/Sidebar.tsx"), "utf8");
  assert.match(sidebarSrc, /aria-expanded=\{isOpen\}/);
  assert.match(sidebarSrc, /"flex flex-col gap-1" : "hidden"/);
  const homeRouteSrc = readFileSync(path.join(REPO_ROOT, "apps/web/app/routes/home.tsx"), "utf8");
  assert.match(homeRouteSrc, /MorningBriefingView/);
  assert.match(homeRouteSrc, /研究晨报/);

  const labsCfg = JSON.parse(readFileSync(path.join(REPO_ROOT, "config/focal_labs.json"), "utf8")) as {
    labs: Array<{ slug: string; domain: string }>;
  };
  assert.equal(labsCfg.labs.length, 32);
  assert.equal(new Set(labsCfg.labs.map((l) => l.slug)).size, 32);
  assert.match(labsSrc, /大佬近期新发论文流/);
  assert.match(labsSrc, /sync-pending/);
  assert.match(srvSrc, /\/api\/site\/evobio\/labs\/sync-pending/);

  const qSrc = readFileSync(path.join(REPO_ROOT, "modules/evobio/backend/queries.ts"), "utf8");
  assert.match(qSrc, /AS feedback_note/);
  const feedSrc = readFileSync(path.join(REPO_ROOT, "apps/web/app/features/feed/FeedItem.tsx"), "utf8");
  assert.match(feedSrc, /已标·必读/);
  assert.match(feedSrc, /未标/);
  assert.match(feedSrc, /feedbackNote/);
  const starredSrc = readFileSync(path.join(REPO_ROOT, "apps/web/app/routes/starred.tsx"), "utf8");
  assert.match(starredSrc, /externalUrlForBookmark/);
  assert.match(starredSrc, /hot-item:/);
  assert.match(hotRouteSrc, /hotItemBookmarkId/);
  assert.match(hotRouteSrc, /toggleHotStar/);
  assert.match(labsSrc, /PiWorkCard/);
  assert.match(labsSrc, /makePiWorkBookmarkId/);

  const wsSrc = readFileSync(path.join(REPO_ROOT, "modules/evobio/backend/workspace.ts"), "utf8");
  assert.match(wsSrc, /export async function queryWorkspaceOverview/);
  assert.match(wsSrc, /export async function attachItemToProject/);
  assert.match(srvSrc, /\/api\/site\/evobio\/workspace\/projects/);
  assert.match(srvSrc, /\/api\/site\/evobio\/workspace\/notes/);
  const mrSrc = readFileSync(path.join(REPO_ROOT, "modules/evobio/web/my-research.tsx"), "utf8");
  assert.match(mrSrc, /论文写作与投稿/);
  assert.match(mrSrc, /基金申报与在研/);
  assert.match(mrSrc, /笔记与全站批注/);
});

test("affiliation fallbacks, domain inference, Scholar ID, ORCID works, BibTeX parser, and multi-source merge", () => {
  const cr = parseCrossrefWork({
    message: {
      type: "journal-article",
      DOI: "10.1093/molbev/msae001",
      "container-title": ["Molecular Biology and Evolution"],
      author: [
        { given: "Alice", family: "Smith" },
        {
          given: "Dan",
          family: "Macqueen",
          ORCID: "https://orcid.org/0000-0001-2345-6789",
          affiliation: [{ name: "Roslin Institute, University of Edinburgh" }],
        },
      ],
    },
  });
  assert.equal(cr.correspondingAuthorName, "Dan Macqueen");
  assert.equal(cr.correspondingOrcid, "0000-0001-2345-6789");
  assert.equal(cr.institutionName, "Roslin Institute, University of Edinburgh");

  const ep = parseEuropePmcSearch({
    resultList: {
      result: [{
        pmid: "39000001",
        journalTitle: "Nature Ecology & Evolution",
        authorList: {
          author: [
            {
              fullName: "Bob Jones",
              authorId: { type: "ORCID", value: "0000-0002-0000-111X" },
              authorAffiliationDetailsList: {
                authorAffiliation: [{ affiliation: "University of Bern, Switzerland." }],
              },
            },
          ],
        },
      }],
    },
  });
  assert.equal(ep.correspondingAuthorName, "Bob Jones");
  assert.equal(ep.correspondingOrcid, "0000-0002-0000-111X");
  assert.equal(ep.institutionName, "University of Bern, Switzerland.");

  assert.equal(inferLabDomainFromTopics(["sex determination", "sdY"], "Salmonid ZW turnover"), "sex_evolution");
  assert.equal(inferLabDomainFromTopics(["hifiasm", "pangenome graph"], "T2T diploid assembly"), "assembly_methods");
  assert.equal(inferLabDomainFromTopics(["single-cell", "ATAC-seq"], "Cross-species enhancers"), "regulatory_singlecell");
  assert.equal(inferLabDomainFromTopics(["transposable elements", "allopolyploid"], "TE bursts"), "te_polyploidy_cross");
  assert.equal(inferLabDomainFromTopics(["salmonid WGD"], "Atlantic salmon genome"), "wgd_fish");
  assert.equal(inferLabDomainFromTopics(["AlphaFold", "Foldseek"], "Deep homology"), "ai_protein_evo");
  assert.equal(inferLabDomainFromTopics(["ancestral recombination graph"], "Population speciation"), "popgen_speciation");
  assert.equal(inferLabDomainFromTopics(["phylogenetic comparative"], "Macroevolution diversification"), "phylogenetics_macro");
  assert.equal(inferLabDomainFromTopics(["evo-devo"], "Morphological innovation and Hox"), "evo_devo");
  assert.equal(inferLabDomainFromTopics(["aquaculture", "selective breeding"], "GWAS marine"), "aquaculture_breeding");

  const focalCfg = JSON.parse(readFileSync(path.join(REPO_ROOT, "config/focal_labs.json"), "utf8")) as {
    domains: Array<{ key: string; label: string }>;
  };
  assert.deepEqual(focalCfg.domains.map((d) => d.key), FOCAL_LAB_DOMAINS.map((d) => d.key));

  assert.equal(normalizeGoogleScholarId("https://scholar.google.com/citations?user=AbCdEf12345&hl=en"), "AbCdEf12345");
  assert.equal(normalizeGoogleScholarId("user=XyZ_987654"), "XyZ_987654");
  assert.equal(normalizeGoogleScholarId("AbCdEf12345"), "AbCdEf12345");
  assert.equal(normalizeGoogleScholarId("not a scholar id!"), null);

  assert.deepEqual(
    parseExtraOpenAlexIds("https://openalex.org/A11111, a22222; A11111 A33333", "A11111"),
    ["A22222", "A33333"],
  );

  const orcidWorks = parseOrcidWorksPayload({
    group: [{
      "work-summary": [{
        "put-code": 9988,
        title: { title: { value: "Rediploidization timing in salmonids" } },
        "publication-date": { year: { value: "2024" }, month: { value: "05" }, day: { value: "12" } },
        "journal-title": { value: "Genome Biology" },
        type: "journal-article",
        "external-ids": {
          "external-id": [{ "external-id-type": "doi", "external-id-value": "https://doi.org/10.1186/s13059-024-0001" }],
        },
      }],
    }],
  });
  assert.equal(orcidWorks.length, 1);
  assert.equal(orcidWorks[0]!.doi, "10.1186/s13059-024-0001");
  assert.equal(orcidWorks[0]!.publishedDate, "2024-05-12");

  const bibWorks = parseScholarBibtexWorks(`
    @article{macqueen2024,
      title={{Salmonid} WGD and {AORe}/{LORe} divergence},
      author={Macqueen, Dan and Lien, Sigbj{\\o}rn},
      journal={Nature Genetics},
      year={2024},
      doi={10.1186/s13059-024-0001}
    }
    @inproceedings{extra2023,
      title={Graph-based pangenome scaffolding},
      author={Li, Heng},
      booktitle={RECOMB 2023},
      year={2023}
    }
  `);
  assert.equal(bibWorks.length, 2);
  assert.equal(bibWorks[0]!.doi, "10.1186/s13059-024-0001");
  assert.equal(bibWorks[0]!.title, "Salmonid WGD and AORe/LORe divergence");
  assert.match(bibWorks[1]!.id, /^bib:/);

  const merged = mergeMultiSourceLabWorks([
    [{
      id: "W12345",
      title: "Salmonid WGD and AORe/LORe divergence",
      titleZh: "鲑科全基因组复制与重二倍化分化",
      year: 2024,
      doi: "10.1186/s13059-024-0001",
      url: "https://doi.org/10.1186/s13059-024-0001",
      journal: null,
      citedByCount: 18,
      topics: ["WGD"],
      publishedDate: "2024-05-12",
    }],
    orcidWorks,
    bibWorks,
  ]);
  assert.equal(merged.length, 2);
  const first = merged.find((w) => w.doi === "10.1186/s13059-024-0001")!;
  assert.equal(first.id, "W12345");
  assert.equal(first.titleZh, "鲑科全基因组复制与重二倍化分化");
  assert.equal(first.journal, "Genome Biology");
  assert.equal(first.citedByCount, 18);
  assert.equal(first.publishedDate, "2024-05-12");

  // Regression #5: lastAuthor without affiliation must stay correspondingAuthor (not replaced by first author)
  const crNoLastAff = parseCrossrefWork({
    message: {
      author: [
        { given: "Student", family: "First", ORCID: "0000-0000-0000-0001", affiliation: [{ name: "First Author Lab" }] },
        { given: "Senior", family: "Last", ORCID: "0000-0009-8888-7777" },
      ],
    },
  });
  assert.equal(crNoLastAff.correspondingAuthorName, "Senior Last");
  assert.equal(crNoLastAff.correspondingOrcid, "0000-0009-8888-7777");
  assert.equal(crNoLastAff.institutionName, "First Author Lab");

  const epNoLastAff = parseEuropePmcSearch({
    resultList: {
      result: [{
        authorList: {
          author: [
            { fullName: "Student First", authorId: { type: "ORCID", value: "0000-0000-0000-0001" }, affiliation: "Shared Institute" },
            { fullName: "Senior Last", authorId: { type: "ORCID", value: "0000-0009-8888-7777" } },
          ],
        },
      }],
    },
  });
  assert.equal(epNoLastAff.correspondingAuthorName, "Senior Last");
  assert.equal(epNoLastAff.correspondingOrcid, "0000-0009-8888-7777");
  assert.equal(epNoLastAff.institutionName, "Shared Institute");

  // Regression #3: BibTeX import preserves OpenAlex era stats and retains older newly imported entries
  const existingRecent = Array.from({ length: 10 }, (_, idx) => ({
    id: `W2025${idx}`,
    title: `Recent paper ${idx}`,
    year: 2025,
    doi: `10.1000/recent-${idx}`,
    url: null,
    journal: "Nature",
    citedByCount: 20,
    topics: ["WGD"],
    publishedDate: `2025-0${Math.min(9, idx + 1)}-01`,
  }));
  const olderBib = parseScholarBibtexWorks(`
    @article{old2020,
      title={Legacy salmonid rediploidization landmark},
      author={Macqueen, Dan},
      journal={MBE},
      year={2020}
    }
  `);
  const bibMerged = mergeBibtexIntoLabData(
    {
      worksCount: 65,
      recentWorks: existingRecent,
      foundationalWorks: [],
      topicEvolution: [
        { era: "early", label: "早期奠基", yearRange: "2017–2019", worksCount: 18, topTopics: ["Genomics"], highlightWork: null },
        { era: "mid", label: "中期拓展", yearRange: "2020–2022", worksCount: 22, topTopics: ["WGD"], highlightWork: null },
        { era: "recent", label: "近期前沿", yearRange: "2023–至今", worksCount: 25, topTopics: ["Single-cell"], highlightWork: null },
      ],
    },
    olderBib,
  );
  assert.equal(bibMerged.added, 1);
  assert.equal(bibMerged.stored, 1);
  assert.equal(bibMerged.worksCount, 66);
  assert.equal(bibMerged.topicEvolution.find((e) => e.era === "mid")?.worksCount, 23);
  assert.deepEqual(bibMerged.topicEvolution.find((e) => e.era === "mid")?.topTopics, ["WGD"]);
  assert.ok(bibMerged.recentWorks.some((w) => w.title === "Legacy salmonid rediploidization landmark"));

  // Regression #7: buildInsightStages deduplicates identical secondary text and strips redundant abstract-only boilerplate
  assert.equal(extractCorrespondingAuthorName("Alice Smith, Dan Macqueen*"), "Dan Macqueen");
  const stages = buildInsightStages({
    coreQuestion: "How do duplicated chromosomes rediploidize after WGD?",
    theoryBackground: "How do duplicated chromosomes rediploidize after WGD?",
    keyHypothesis: "",
    studyDesign: "Comparative genome assembly across 12 salmonid species.",
    coreFindings: "Delayed rediploidization persists across LORe blocks.",
    innovation: "Resolves ancestral phasing across repeat-rich regions.",
    evidenceBoundary: "基于摘要初步判断，具体对照与统计细节需核查全文。表达分化属于相关性观测。",
    limitations: "",
    methodTransfer: "Applicable to polyploid crop genomes.",
    openQuestions: "Which TE bursts trigger AORe?",
    abstractOnly: true,
  });
  assert.equal(stages.length, 5);
  assert.equal(stages[0]!.secondaryText, null);
  assert.equal(stages[1]!.primaryLabel, "研究设计");
  assert.equal(stages[1]!.secondaryText, null);
  assert.equal(stages[3]!.primaryText, "表达分化属于相关性观测。");
});

test("mobile PI detail layout, stream retry fallback, and fetch root-cause formatting", () => {
  const err = new TypeError("fetch failed", {
    cause: Object.assign(new Error("Client network socket disconnected before secure TLS connection was established"), {
      code: "ECONNRESET",
    }),
  });
  const described = describeFetchError(err);
  assert.match(described, /ECONNRESET/);
  assert.match(described, /TLS connection/);
  assert.ok(!described.startsWith("fetch failed"));

  const labsSrc = readFileSync(path.join(REPO_ROOT, "modules/evobio/web/labs.tsx"), "utf8");
  assert.match(labsSrc, /flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between/);
  assert.match(labsSrc, /flex flex-col gap-3 lg:flex-row lg:items-start lg:justify-between/);
  assert.match(labsSrc, /grid grid-cols-3 gap-2 sm:gap-3/);
  assert.match(labsSrc, /const \[intelShowAll, setIntelShowAll\] = useState\(true\)/);

  const insightsSrc = readFileSync(path.join(REPO_ROOT, "modules/evobio/backend/insights.ts"), "utf8");
  assert.match(insightsSrc, /freshConnection:\s*true/);
  assert.match(insightsSrc, /const useStream = attempt === 0;/);
  assert.match(insightsSrc, /stream:\s*useStream/);
  assert.match(insightsSrc, /isTlsResetBeforeHandshake/);

  const llmSrc = readFileSync(path.join(REPO_ROOT, "packages/backend/src/providers/llm.ts"), "utf8");
  assert.match(llmSrc, /import \{ Agent, fetch as undiciFetch \} from "undici";/);
  assert.match(llmSrc, /undiciFetch\(url, \{ \.\.\.baseInit, dispatcher: freshLlmAgent\(\) \}\)/);

  // Audit 1-9 regressions: calendar slug, project item PK, GET no-LLM, wechat archive entity_type, write-session auth
  const wsSrc = readFileSync(path.join(REPO_ROOT, "modules/evobio/backend/workspace.ts"), "utf8");
  assert.match(wsSrc, /makeWorkspaceSlug\("rem", title\)/);
  assert.match(wsSrc, /makeWorkspaceSlug\("pi", `\$\{projectId\}-\$\{input\.itemKey\}`\)/);

  const qSrc = readFileSync(path.join(REPO_ROOT, "modules/evobio/backend/queries.ts"), "utf8");
  assert.doesNotMatch(qSrc, /translatePendingSoftwareTexts|translatePendingDatasetTitles|translateLabWorksTitles/);

  const wechatSrc = readFileSync(path.join(REPO_ROOT, "modules/evobio/backend/wechat-push.ts"), "utf8");
  assert.doesNotMatch(wechatSrc, /entity_type = '(?:focal_lab|hot_item)'/);
  assert.match(wechatSrc, /entity_type = 'lab'/);
  assert.match(wechatSrc, /entity_type = 'hot'/);

  const srvSrc = readFileSync(path.join(REPO_ROOT, "modules/evobio/server.ts"), "utf8");
  assert.match(srvSrc, /\/api\/site\/evobio\/write-session/);
  assert.match(srvSrc, /isTrustedProxyIp\(req\.ip\)/);

  const hotTopicsSrc = readFileSync(path.join(REPO_ROOT, "apps/web/app/features/feed/HotTopics.tsx"), "utf8");
  assert.doesNotMatch(hotTopicsSrc, /document\.body\.style\.overflow/);

  // Audit 11-18 + datasets 404 regressions
  assert.match(qSrc, /CASE WHEN p\.visibility = 'public' THEN p\.article_id ELSE NULL END AS article_id/);
  assert.match(qSrc, /loadTrendDailyCountsMap/);

  const badgesSrc = readFileSync(path.join(REPO_ROOT, "apps/web/app/lib/scholarly-badges.ts"), "utf8");
  assert.match(badgesSrc, /if \(!id \|\| !id\.trim\(\)/);

  const drawerMobileSrc = readFileSync(path.join(REPO_ROOT, "apps/web/app/lib/drawer-mobile.ts"), "utf8");
  assert.match(drawerMobileSrc, /skipNextBack/);
  assert.match(drawerMobileSrc, /window\.location\.href === openedHref/);

  const consoleWebSrc = readFileSync(path.join(REPO_ROOT, "modules/evobio/web/console.tsx"), "utf8");
  assert.match(consoleWebSrc, /return clientReusePage\(30, data\)/);

  const hotWebSrc = readFileSync(path.join(REPO_ROOT, "apps/web/app/routes/hot.tsx"), "utf8");
  assert.match(hotWebSrc, /visibleIdsKey/);
});
