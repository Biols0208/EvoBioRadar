// Zero-DB, zero-network verification suite for EvoBioRadar V5.0 (hot signals, 4-horizon trends, focal labs, topics).
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { REPO_ROOT } from "@aihot/backend/config";
import { assertSupportedConfig } from "@aihot/backend/sources/config-keys";
import { migrationDataPlacementViolations, migrationPlan } from "../../../scripts/migration-safety.ts";
import { TOPIC_TAGS } from "../../../industry/taxonomy.ts";
import { TAG_EN, TOPIC_EN } from "../../../industry/english.ts";
import { classifyCocoonSignal, computeMultiHorizonMetrics, loadResearchTopicsConfig } from "../backend/trends-math.ts";
import { parseOpenAlexYearlyGroupBy } from "../backend/trends-baseline.ts";
import {
  buildLabTrajectory,
  loadFocalLabsConfig,
  parseOpenAlexAuthorCandidate,
  parseOpenAlexLabWork,
} from "../backend/labs-math.ts";

test("all 24 evobio SQL migrations pass online migration safety and data placement", () => {
  const dir = path.join(REPO_ROOT, "modules/evobio/migrations");
  const files = readdirSync(dir).filter((f) => f.endsWith(".sql")).sort();
  assert.ok(files.length >= 24);
  for (const file of files) {
    const sqlText = readFileSync(path.join(dir, file), "utf8");
    const plan = migrationPlan(sqlText);
    assert.ok(["transaction", "index"].includes(plan.kind), `${file}: unexpected kind ${plan.kind}`);
    assert.deepEqual(migrationDataPlacementViolations(sqlText), [], `${file}: data placement violation`);
  }
});

test("sources.json entries are populated and pass config validation", () => {
  const sources = JSON.parse(readFileSync(path.join(REPO_ROOT, "industry/sources.json"), "utf8")) as {
    sources: Array<{ id: string; kind: any; participation_mode: string; config: Record<string, unknown> }>;
  };
  assert.ok(sources.sources.length >= 35);
  for (const s of sources.sources) assertSupportedConfig(s.kind, s.config);
});

test("expanded topics.json (49) and taxonomy tags have complete English parity", () => {
  const topicsFile = JSON.parse(readFileSync(path.join(REPO_ROOT, "industry/topics.json"), "utf8")) as {
    topics: Array<{ slug: string; name: string }>;
  };
  assert.equal(topicsFile.topics.length, 49);
  for (const t of topicsFile.topics) {
    assert.ok(TOPIC_EN[t.slug]?.name && TOPIC_EN[t.slug]?.definition, `missing TOPIC_EN for ${t.slug}`);
  }
  for (const tag of TOPIC_TAGS) {
    assert.ok(TAG_EN[tag], `missing TAG_EN for ${tag}`);
  }
});

test("research_topics.json (30 curated) and focal_labs.json are unique and complete", () => {
  const rt = loadResearchTopicsConfig(REPO_ROOT);
  assert.ok(rt.topics.length >= 30);
  const rtSlugs = new Set<string>();
  for (const t of rt.topics) {
    assert.ok(!rtSlugs.has(t.slug), `dup topic ${t.slug}`);
    assert.ok(t.openalexQuery && t.openalexQuery.trim().length > 3, `missing openalexQuery for ${t.slug}`);
    rtSlugs.add(t.slug);
  }
  const fl = loadFocalLabsConfig(REPO_ROOT);
  assert.ok(fl.labs.length >= 15);
  const labSlugs = new Set<string>();
  for (const l of fl.labs) {
    assert.ok(!labSlugs.has(l.slug), `dup lab ${l.slug}`);
    labSlugs.add(l.slug);
  }
});

test("computeMultiHorizonMetrics fuses local dates and OpenAlex 10y baselines across 1m/6m/1y/2y", () => {
  const now = new Date("2026-12-15T00:00:00Z");
  const yearly = parseOpenAlexYearlyGroupBy({
    group_by: [
      { key: "2023", count: 100 },
      { key: "2024", count: 120 },
      { key: "2025", count: 200 },
      { key: "2026", count: 320 },
    ],
  });
  assert.equal(yearly["2026"], 320);

  const monthly: Record<string, number> = {
    "2026-12": 40,
    "2026-11": 20,
    "2026-10": 15,
  };
  const mh = computeMultiHorizonMetrics({
    localDates: [new Date("2026-12-10T00:00:00Z"), new Date("2026-12-05T00:00:00Z")],
    baselineMonthlyCounts: monthly,
    baselineYearlyCounts: yearly,
    now,
  });
  assert.equal(mh.horizons["1m"].currentCount, 40);
  assert.equal(mh.horizons["1m"].previousCount, 20);
  assert.equal(mh.horizons["1m"].dataSource, "fused");
  assert.equal(mh.horizons["2y"].currentCount, 520);
  assert.equal(mh.horizons["2y"].previousCount, 220);
  assert.ok(mh.horizons["2y"].growthG > 0.8);

  // Dual-track rolling baseline on 2027-01-01 must avoid Jan-1 cliff and separate local vs global horizons.
  const dual = computeMultiHorizonMetrics({
    localDates: [new Date("2026-12-20T00:00:00Z"), new Date("2026-12-28T00:00:00Z")],
    baselineYearlyCounts: { "2024": 100, "2025": 150, "2026": 220, "2027": 0 },
    baselineRollingCounts: {
      d30: 24,
      prev90: 36,
      m6: 120,
      prev6m: 100,
      y1: 220,
      prev1y: 150,
      y2: 370,
      prev2y: 200,
    },
    now: new Date("2027-01-01T00:00:00Z"),
  });
  assert.ok(dual.globalHorizons);
  assert.equal(dual.globalHorizons["1m"].dataSource, "openalex_rolling");
  assert.equal(dual.globalHorizons["1m"].currentCount, 24);
  assert.equal(dual.globalHorizons["1m"].previousCount, 12);
  assert.equal(dual.globalHorizons["1y"].currentCount, 220);
  assert.equal(dual.globalHorizons["1y"].previousCount, 150);
  assert.ok(dual.globalHorizons["1y"].growthPct > 40);
  assert.equal(dual.localHorizons["1m"].dataSource, "local");
  assert.equal(dual.localHorizons["1m"].currentCount, 2);

  const macro = { d30: 1000, prev90: 3000, m6: 6000, prev6m: 6000, y1: 12000, prev1y: 12000, y2: 24000, prev2y: 24000 };
  assert.equal(
    classifyCocoonSignal({ localCount30d: 6, localGAdj: 0.9, globalRolling: { d30: 30, prev90: 36, m6: 120, prev6m: 100, y1: 220, prev1y: 150, y2: 370, prev2y: 200 }, macroFieldRolling: macro })?.signal,
    "global_confirmed",
  );
  assert.equal(
    classifyCocoonSignal({ localCount30d: 5, localGAdj: 0.8, globalRolling: { d30: 13, prev90: 36, m6: 120, prev6m: 100, y1: 220, prev1y: 150, y2: 370, prev2y: 200 }, macroFieldRolling: macro })?.signal,
    "preprint_leading",
  );
  assert.equal(
    classifyCocoonSignal({ localCount30d: 5, localGAdj: 0.8, globalRolling: { d30: 6, prev90: 36, m6: 120, prev6m: 100, y1: 220, prev1y: 150, y2: 370, prev2y: 200 }, macroFieldRolling: macro })?.signal,
    "local_bias_only",
  );
  assert.equal(
    classifyCocoonSignal({ localCount30d: 1, localGAdj: 0.0, globalRolling: { d30: 30, prev90: 36, m6: 120, prev6m: 100, y1: 220, prev1y: 150, y2: 370, prev2y: 200 }, macroFieldRolling: macro })?.signal,
    "global_blindspot",
  );
  assert.equal(
    classifyCocoonSignal({ localCount30d: 1, localGAdj: 0.0, globalRolling: { d30: 10, prev90: 30, m6: 60, prev6m: 60, y1: 120, prev1y: 120, y2: 240, prev2y: 240 }, macroFieldRolling: macro })?.signal,
    "aligned_quiet",
  );
});

test("parseOpenAlexAuthorCandidate and buildLabTrajectory construct 3-era chronological脉络", () => {
  const author = parseOpenAlexAuthorCandidate(
    {
      results: [
        {
          id: "https://openalex.org/A1",
          display_name: "Dan Macqueen",
          cited_by_count: 50000,
          works_count: 400,
          last_known_institutions: [{ display_name: "Unrelated University", ror: "https://ror.org/999" }],
        },
        {
          id: "https://openalex.org/A2",
          display_name: "Dan Macqueen",
          orcid: "https://orcid.org/0000-0002-0000-1111",
          cited_by_count: 8000,
          works_count: 140,
          summary_stats: { h_index: 48 },
          counts_by_year: [{ year: 2025, works_count: 18 }, { year: 2026, works_count: 12 }],
          last_known_institutions: [{ display_name: "University of Edinburgh", ror: "https://ror.org/01nrxwf90" }],
        },
      ],
    },
    "Edinburgh",
  );
  assert.ok(author);
  assert.equal(author.openalexAuthorId, "A2");
  assert.equal(author.hIndex, 48);

  const w1 = parseOpenAlexLabWork({
    id: "https://openalex.org/W1",
    title: "Early Salmonid WGD",
    publication_year: 2018,
    doi: "https://doi.org/10.1000/early",
    cited_by_count: 350,
    topics: [{ display_name: "Salmonid WGD" }],
  })!;
  const w2 = parseOpenAlexLabWork({
    id: "https://openalex.org/W2",
    title: "Single-cell rediploidization atlas",
    publication_year: 2025,
    doi: "https://doi.org/10.1000/recent",
    cited_by_count: 40,
    topics: [{ display_name: "Single-cell evolution" }],
  })!;
  const traj = buildLabTrajectory([w1, w2]);
  assert.equal(traj.topicEvolution.length, 3);
  assert.equal(traj.topicEvolution[0]!.worksCount, 1);
  assert.equal(traj.topicEvolution[2]!.worksCount, 1);
  assert.equal(traj.foundationalWorks[0]!.id, "W1");
  assert.equal(traj.recentWorks[0]!.id, "W2");
});
