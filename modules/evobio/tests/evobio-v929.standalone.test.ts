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
import { applyAutoChangelog, filterGitChangedCandidates, summarizeChangedAreas, type ChangelogFile } from "../../../scripts/sync-changelog.ts";
import {
  buildLabTrajectory,
  extractDoiFromUrl,
  filterLabWorksByDomain,
  isOpenAlexProfileTrustedByScholar,
  mergeBibtexIntoLabData,
  parseScholarBibtexWorks,
} from "../backend/labs-math.ts";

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
  assert.ok(cl.releases.some((r) => r.title.includes("V9.29")));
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

test("V9.29 Google Scholar Public access, profile list paste, DOI extraction, and >25 retention", () => {
  assert.equal(
    extractDoiFromUrl("https://academic.oup.com/gbe/article-pdf/doi/10.1093/gbe/evag254/74495358/evag254.pdf"),
    "10.1093/gbe/evag254",
  );
  assert.equal(
    extractDoiFromUrl("https://academic.oup.com/gigascience/article/doi/10.1093/gigascience/giae112/7943461"),
    "10.1093/gigascience/giae112",
  );
  assert.equal(extractDoiFromUrl("https://www.nature.com/articles/s41467-025-67427-8"), "10.1038/s41467-025-67427-8");
  assert.equal(extractDoiFromUrl("https://www.nature.com/articles/s41467-022-30578-z.pdf"), "10.1038/s41467-022-30578-z");
  assert.equal(extractDoiFromUrl("https://www.science.org/doi/pdf/10.1126/sciadv.adn6625"), "10.1126/sciadv.adn6625");
  assert.equal(
    extractDoiFromUrl("https://onlinelibrary.wiley.com/doi/full/10.1111%2F1755-0998.13252"),
    "10.1111/1755-0998.13252",
  );
  assert.equal(
    extractDoiFromUrl("https://journals.plos.org/plosgenetics/article?id=10.1371/journal.pgen.1006464"),
    "10.1371/journal.pgen.1006464",
  );
  assert.equal(
    extractDoiFromUrl("https://www.biorxiv.org/content/10.1101/2020.03.30.016618.full"),
    "10.1101/2020.03.30.016618",
  );
  assert.equal(extractDoiFromUrl("https://drive.google.com/file/d/1gOPLiMdLvIq-bNClnsRUUFv6cxCHhP0I/view"), null);

  const publicAccessSample = `
Public access
View all
54 articles
0 articles
available
not available
Based on funding mandates
Qi Zhou (周琦)
Articles with public access mandates
Not available anywhere: 0Available somewhere: 54
Sex chromosome stability and turnover across vertebrates: a developmental gene regulatory network perspective
WJ Ma, R Fontserè, T Cornelis, P Veltsos, Q Zhou
Genome Biology and Evolution 18 (12), evag254, 2026
Available at: https://academic.oup.com/gbe/article-pdf/doi/10.1093/gbe/evag254/74495358/evag254.pdf

脊椎动物染色体在序列和空间构象的演化
刘靖， 周琦
遗传 47 (2), 183-199, 2025
Available at: https://www.chinagene.cn/CN/abstract/article/0253-9772/6352

Genomic predisposition is associated with the direction of sex chromosome evolution
…, AD Omer, X Li, Q Zhou…
Science 393 (6814), eaec3449, 2026
Available at: https://drive.google.com/file/d/1gOPLiMdLvIq-bNClnsRUUFv6cxCHhP0I/view

Chromosome-Wide Gene Silencing Initiates Y Degeneration in< i> Drosophila</i>
Q Zhou, D Bachtrog
Current Biology, 2012
Available at: https://www.cell.com/current-biology/fulltext/S0960-9822(12)00087-5

Articles and availability status on this page are from the author's Google Scholar profile
`;
  const parsedPa = parseScholarBibtexWorks(publicAccessSample);
  assert.equal(parsedPa.length, 4);
  assert.equal(parsedPa[0]!.doi, "10.1093/gbe/evag254");
  assert.equal(parsedPa[0]!.year, 2026);
  assert.equal(parsedPa[0]!.journal, "Genome Biology and Evolution");
  assert.equal(parsedPa[0]!.isOpenAccess, true);
  assert.equal(parsedPa[1]!.journal, "遗传");
  assert.equal(parsedPa[1]!.year, 2025);
  assert.equal(parsedPa[2]!.doi, null);
  assert.equal(parsedPa[2]!.url, "https://drive.google.com/file/d/1gOPLiMdLvIq-bNClnsRUUFv6cxCHhP0I/view");
  assert.equal(parsedPa[3]!.title, "Chromosome-Wide Gene Silencing Initiates Y Degeneration in Drosophila");

  const profileSample = `
TITLE
CITED BY
YEAR
Evolution of Animal Sex Chromosomes
Z Zhu, L Younas, Q Zhou
Nature Reviews Genetics 26 (1), 59-74, 2025
185\t2025
`;
  const parsedProfile = parseScholarBibtexWorks(profileSample);
  assert.equal(parsedProfile.length, 1);
  assert.equal(parsedProfile[0]!.journal, "Nature Reviews Genetics");
  assert.equal(parsedProfile[0]!.citedByCount, 185);
  assert.equal(parsedProfile[0]!.year, 2025);

  const manyIncoming = Array.from({ length: 40 }, (_, i) => ({
    id: `bib:10.1000/pa-${i}`,
    title: `Public access landmark paper number ${i}`,
    year: 2026 - Math.floor(i / 4),
    doi: `10.1000/pa-${i}`,
    url: `https://doi.org/10.1000/pa-${i}`,
    journal: "Science",
    citedByCount: 0,
    topics: [],
    publishedDate: `${2026 - Math.floor(i / 4)}-01-01`,
  }));
  const merged = mergeBibtexIntoLabData(
    { worksCount: 0, recentWorks: [], foundationalWorks: [], topicEvolution: [] },
    manyIncoming,
  );
  assert.equal(merged.added, 40);
  assert.equal(merged.recentWorks.length, 40, "must retain >25 imported Scholar works");
});

test("V9.29 Scholar-anchored domain filter, dynamic early era, and trajectory recalculation", () => {
  const scholarAnchors = [
    { id: "bib:10.1038/s41586-020-03039-0", title: "Platypus and echidna genomes reveal mammalian biology and evolution", year: 2021, doi: "10.1038/s41586-020-03039-0", url: null, journal: "Nature", citedByCount: 500, topics: ["Sex chromosomes"], publishedDate: "2021-01-01" },
    { id: "bib:10.1126/science.1246338", title: "Complex evolutionary trajectories of sex chromosomes across bird taxa", year: 2014, doi: "10.1126/science.1246338", url: null, journal: "Science", citedByCount: 400, topics: [], publishedDate: "2014-01-01" },
    { id: "bib:10.1093/gbe/evr103", title: "Nonrandom gene loss from the Drosophila miranda neo-Y chromosome", year: 2011, doi: "10.1093/gbe/evr103", url: null, journal: "Genome Biology and Evolution", citedByCount: 150, topics: [], publishedDate: "2011-01-01" },
  ];
  const candidates = [
    { id: "W-battery", title: "High-capacity lithium-ion battery cathode materials for electric vehicles", year: 2025, doi: "10.1000/bat", url: null, journal: "Journal of Power Sources", citedByCount: 99, topics: ["Electrochemistry"], publishedDate: "2025-05-01" },
    { id: "W-surgery", title: "Laparoscopic orthopedic surgery nursing care outcomes", year: 2024, doi: "10.1000/surg", url: null, journal: "Clinical Nursing", citedByCount: 12, topics: ["Nursing"], publishedDate: "2024-03-01" },
    { id: "W-evobio", title: "Dosage compensation and chromatin remodeling in Drosophila", year: 2026, doi: "10.1038/s44320-026-00254-1", url: null, journal: "Molecular Systems Biology", citedByCount: 8, topics: ["Chromatin"], publishedDate: "2026-12-01" },
    { id: "W-orcid", title: "Interdisciplinary statistical framework", year: 2025, doi: "10.1000/stat", url: null, journal: "Methods", citedByCount: 5, topics: [], publishedDate: "2025-01-01" },
  ];
  const filtered = filterLabWorksByDomain(candidates, {
    focusAreas: ["sex chromosome evolution", "comparative genomics"],
    anchorWorks: scholarAnchors,
    trustedIds: new Set(["W-orcid"]),
  });
  assert.equal(filtered.droppedCount, 2);
  assert.deepEqual(filtered.kept.map((w) => w.id), ["W-evobio", "W-orcid"]);

  const traj = buildLabTrajectory([
    ...scholarAnchors,
    { id: "bib:10.1038/test-0", title: "Sex chromosome turnover in vertebrates", year: 2026, doi: "10.1038/test-0", url: null, journal: "Science", citedByCount: 0, topics: [], publishedDate: "2026-01-01" },
    { id: "bib:10.1000/low-0", title: "Small note on species", year: 2026, doi: "10.1000/low-0", url: null, journal: "Local Notes", citedByCount: 0, topics: [], publishedDate: "2026-01-01" },
  ]);
  const early = traj.topicEvolution.find((e) => e.era === "early")!;
  assert.equal(early.yearRange, "2011–2019");
  assert.equal(early.worksCount, 2);
  assert.ok(early.topTopics.includes("Sex chromosomes"), "should infer fallback topic from title when empty");
  assert.equal(early.highlightWork?.doi, "10.1126/science.1246338");
  assert.equal(traj.foundationalWorks[0]?.doi, "10.1038/s41586-020-03039-0");
  const idxScienceZero = traj.foundationalWorks.findIndex((w) => w.doi === "10.1038/test-0");
  const idxLowZero = traj.foundationalWorks.findIndex((w) => w.doi === "10.1000/low-0");
  assert.ok(idxScienceZero < idxLowZero, "journal prestige should break citedByCount=0 ties");

  // Backward-compatible evobio-v6 scenario: bare BibTeX preserves existing topTopics while updating early range & counts
  const compat = mergeBibtexIntoLabData(
    {
      worksCount: 65,
      recentWorks: [],
      foundationalWorks: [],
      topicEvolution: [
        { era: "early", label: "早期奠基", yearRange: "2017–2019", worksCount: 18, topTopics: ["Genomics"], highlightWork: null },
        { era: "mid", label: "中期拓展", yearRange: "2020–2022", worksCount: 22, topTopics: ["WGD"], highlightWork: null },
        { era: "recent", label: "近期前沿", yearRange: "2023–至今", worksCount: 25, topTopics: ["Single-cell"], highlightWork: null },
      ],
    },
    [{ id: "bib:legacy2020", title: "Legacy salmonid rediploidization landmark", year: 2020, doi: null, url: null, journal: "MBE", citedByCount: 0, topics: [], publishedDate: "2020-01-01" }],
  );
  assert.equal(compat.topicEvolution.find((e) => e.era === "mid")?.worksCount, 23);
  assert.deepEqual(compat.topicEvolution.find((e) => e.era === "mid")?.topTopics, ["WGD"]);
  assert.ok(compat.yearlyWorks["2020"] >= 1);

  const labsSyncSrc = readFileSync(path.join(REPO_ROOT, "modules/evobio/backend/labs-sync.ts"), "utf8");
  assert.ok(!labsSyncSrc.includes("const qLoose = encodeURIComponent(`AUTH:"), "Europe PMC must not fall back to bare AUTH:name");
  assert.ok(labsSyncSrc.includes("enrichLabWorksByDoiViaOpenAlex"));
});

test("V9.30 /labs disables stale HTTP origin-cache, drops oncology homonyms, and supports replace rebuild", () => {
  const serverSrc = readFileSync(path.join(REPO_ROOT, "modules/evobio/server.ts"), "utf8");
  assert.match(serverSrc, /const handleLabs = async[\s\S]{0,600}Cache-Control",\s*"private,\s*no-store"/);
  assert.match(serverSrc, /const handleLabDetail = async[\s\S]{0,600}Cache-Control",\s*"private,\s*no-store"/);

  const oncologyHomonym = {
    id: "W-onco",
    title: "Hepatocellular carcinoma tumor resection outcomes in elderly patients",
    year: 2026,
    doi: "10.1000/onco",
    url: null,
    journal: "Clinical Oncology",
    citedByCount: 5,
    topics: ["Oncology"],
    publishedDate: "2026-12-20",
  };
  const scholarList = [
    { id: "bib:10.1093/gbe/evag254", title: "Sex chromosome stability and turnover across vertebrates", year: 2026, doi: "10.1093/gbe/evag254", url: null, journal: "Genome Biology and Evolution", citedByCount: 3, topics: [], publishedDate: "2026-01-01" },
    { id: "bib:10.1038/s41467-025-67427-8", title: "Evolution of chromosomes and nuclear architectures of amniotes", year: 2025, doi: "10.1038/s41467-025-67427-8", url: null, journal: "Nature Communications", citedByCount: 15, topics: [], publishedDate: "2025-01-01" },
    { id: "bib:10.1126/science.1246338", title: "Complex evolutionary trajectories of sex chromosomes across bird taxa", year: 2014, doi: "10.1126/science.1246338", url: null, journal: "Science", citedByCount: 400, topics: [], publishedDate: "2014-01-01" },
  ];

  // Auto-clean polluted oncology homonym when merging >= 3 Scholar works
  const cleaned = mergeBibtexIntoLabData(
    { worksCount: 1, recentWorks: [oncologyHomonym], foundationalWorks: [oncologyHomonym], topicEvolution: [] },
    scholarList,
    { focusAreas: ["sex chromosome evolution"] },
  );
  assert.ok(!cleaned.recentWorks.some((w) => w.id === "W-onco"), "must auto-purge off-topic homonym from existing recentWorks");

  // Explicit replace rebuild drops all old non-Scholar entries while preserving translated titleZh
  const existingWithZh = {
    ...scholarList[0]!,
    titleZh: "脊椎动物性染色体的稳定性与更替",
  };
  const rebuilt = mergeBibtexIntoLabData(
    {
      worksCount: 99,
      recentWorks: [oncologyHomonym, existingWithZh],
      foundationalWorks: [oncologyHomonym],
      topicEvolution: [],
    },
    scholarList,
    { replace: true },
  );
  assert.equal(rebuilt.worksCount, 3);
  assert.ok(!rebuilt.recentWorks.some((w) => w.id === "W-onco"));
  assert.equal(rebuilt.recentWorks.find((w) => w.doi === "10.1093/gbe/evag254")?.titleZh, "脊椎动物性染色体的稳定性与更替");

  // Mega-homonym OpenAlex profile (3634 works) must be rejected against Scholar skeleton
  const fiveScholar = Array.from({ length: 5 }, (_, i) => ({
    id: `bib:10.1093/gbe/s-${i}`,
    title: `Sex chromosome evolution in vertebrate clade ${i}`,
    year: 2020 + i,
    doi: `10.1093/gbe/s-${i}`,
    url: null,
    journal: "GBE",
    citedByCount: 10,
    topics: [],
    publishedDate: `${2020 + i}-01-01`,
  }));
  const wrongOa = [
    { id: "W-wrong-1", title: "Stem cell reprogramming mechanism alpha", year: 2025, doi: "10.1000/sc-1", url: null, journal: "Cell", citedByCount: 300, topics: [], publishedDate: "2025-01-01" },
    { id: "W-wrong-2", title: "Stem cell reprogramming mechanism beta", year: 2024, doi: "10.1000/sc-2", url: null, journal: "Nature", citedByCount: 250, topics: [], publishedDate: "2024-01-01" },
  ];
  const megaCheck = isOpenAlexProfileTrustedByScholar({
    scholarWorks: fiveScholar,
    openAlexWorks: wrongOa,
    openAlexTotalWorksCount: 3634,
    hasOrcid: false,
  });
  assert.equal(megaCheck.trusted, false);
  assert.equal(megaCheck.reason, "mega_homonym_count");

  const lowOverlapCheck = isOpenAlexProfileTrustedByScholar({
    scholarWorks: fiveScholar,
    openAlexWorks: wrongOa,
    openAlexTotalWorksCount: 120,
    hasOrcid: false,
  });
  assert.equal(lowOverlapCheck.trusted, false);
  assert.equal(lowOverlapCheck.reason, "low_scholar_overlap");

  const trustedCheck = isOpenAlexProfileTrustedByScholar({
    scholarWorks: fiveScholar,
    openAlexWorks: [fiveScholar[0]!, fiveScholar[1]!],
    openAlexTotalWorksCount: 95,
    hasOrcid: false,
  });
  assert.equal(trustedCheck.trusted, true);
  assert.equal(trustedCheck.overlapCount, 2);

  const pageReuseSrc = readFileSync(path.join(REPO_ROOT, "apps/web/app/lib/page-reuse.ts"), "utf8");
  assert.match(pageReuseSrc, /Array\.isArray\(pathnamePrefix\)/);

  const labsSyncSrc = readFileSync(path.join(REPO_ROOT, "modules/evobio/backend/labs-sync.ts"), "utf8");
  assert.match(labsSyncSrc, /isOpenAlexProfileTrustedByScholar/);
  assert.match(labsSyncSrc, /WHEN \$\{!oaTrust\.trusted\} THEN \$\{worksCount\}/);
  assert.match(labsSyncSrc, /BATCH_SIZE = 15/);
  assert.match(labsSyncSrc, /translatingLabSlugs/);
  assert.match(labsSyncSrc, /invalidatePiMatcherCache\(\)/);
  assert.match(labsSyncSrc, /lastError = describeFetchError\(err\)/);
});

test("Batch C ops hardening: git-aware changelog filter, backupDirs hook, zero-privilege seed export, collector state, and adaptive launchd plist", () => {
  // Without git metadata, keep all mtime candidates.
  assert.deepEqual(filterGitChangedCandidates(["a.ts", "b.ts"], null), ["a.ts", "b.ts"]);
  // Clean git tree after pull/checkout drops false mtime hits.
  assert.deepEqual(filterGitChangedCandidates(["a.ts", "b.ts"], new Set()), []);
  // Keep genuinely modified files only.
  assert.deepEqual(filterGitChangedCandidates(["a.ts", "b.ts"], new Set(["b.ts"])), ["b.ts"]);

  const backupSrc = readFileSync(path.join(REPO_ROOT, "packages/backend/src/operations/backup.ts"), "utf8");
  assert.match(backupSrc, /serverModules\(\)/);
  assert.match(backupSrc, /backupDirs/);
  const srvSrc = readFileSync(path.join(REPO_ROOT, "modules/evobio/server.ts"), "utf8");
  assert.match(srvSrc, /backupDirs:\s*\["bookmarks",\s*"clips",\s*"workspace"\]/);

  const exportSrc = readFileSync(path.join(REPO_ROOT, "scripts/export-share-bundle.sh"), "utf8");
  assert.doesNotMatch(exportSrc, /session_replication_role\s*=\s*'replica'/);
  assert.doesNotMatch(exportSrc, /0365_evobio_hot_items_content_md\.sql/);
  assert.match(exportSrc, /ON_ERROR_STOP=1/);

  const composeMac = readFileSync(path.join(REPO_ROOT, "docker-compose.macmini.yml"), "utf8");
  assert.match(composeMac, /\/api\/health/);
  assert.match(composeMac, /service_healthy/);
  assert.match(composeMac, /\.\/\.data\/collector:\/data\/collector/);

  const plistSrc = readFileSync(path.join(REPO_ROOT, "deploy/macmini/com.evobioradar.stack.plist"), "utf8");
  assert.match(plistSrc, /\/opt\/homebrew\/bin/);
});
