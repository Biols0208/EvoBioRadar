// Zero-DB, zero-network verification suite for EvoBioRadar V3.0 research trends engine.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { REPO_ROOT } from "@aihot/backend/config";
import { migrationDataPlacementViolations, migrationPlan } from "../../../scripts/migration-safety.ts";
import {
  buildCooccurrenceEdges,
  computeTrendMetrics,
  discoverCandidatePhrases,
  extractAuthorTeamKey,
  isPersonalBiasedTrendArticle,
  isSyntheticJan1Date,
  loadResearchTopicsConfig,
  matchResearchTopics,
  matchesTopicKeyword,
} from "../backend/trends-math.ts";

test("all 15 evobio SQL migrations (V2.0 + V3.0) pass online migration safety and data placement", () => {
  const dir = path.join(REPO_ROOT, "modules/evobio/migrations");
  const files = readdirSync(dir).filter((f) => f.endsWith(".sql")).sort();
  assert.ok(files.length >= 15);
  for (const file of files) {
    const sqlText = readFileSync(path.join(dir, file), "utf8");
    const plan = migrationPlan(sqlText);
    assert.ok(["transaction", "index"].includes(plan.kind), `${file}: unexpected kind ${plan.kind}`);
    assert.deepEqual(migrationDataPlacementViolations(sqlText), [], `${file}: data placement violation`);
  }
});

test("config/research_topics.json has unique curated topics with keywords", () => {
  const cfg = loadResearchTopicsConfig(REPO_ROOT);
  assert.ok(cfg.topics.length >= 15);
  const slugs = new Set<string>();
  for (const t of cfg.topics) {
    assert.ok(t.slug && t.name, `missing slug/name`);
    assert.ok(!slugs.has(t.slug), `duplicate slug ${t.slug}`);
    assert.ok(t.keywords.length > 0, `${t.slug}: empty keywords`);
    slugs.add(t.slug);
  }
});

test("extractAuthorTeamKey extracts last author surname and falls back to source", () => {
  assert.equal(extractAuthorTeamKey("Alice Smith, Bob Jones, Carol Zhang", "pubmed"), "team:zhang");
  assert.equal(extractAuthorTeamKey("John Doe et al.", "biorxiv"), "team:doe");
  assert.equal(extractAuthorTeamKey(null, "PubMed-Feed"), "source:pubmed-feed");
  assert.equal(extractAuthorTeamKey("   ", "nature"), "source:nature");
});

test("computeTrendMetrics handles growth formula, field normalization, single-lab spikes and statuses", () => {
  const surging = computeTrendMetrics({
    count7d: 4,
    count30d: 12,
    countPrev90: 6,
    totalField30d: 100,
    totalFieldPrev90: 300,
    independentTeams30d: 5,
    taxonSpread30d: 3,
  });
  assert.equal(surging.monthlyBaseline, 2);
  assert.ok(Math.abs(surging.growthFold - 13 / 3) < 0.01);
  assert.ok(Math.abs(surging.growthG - Math.log2(13 / 3)) < 0.01);
  assert.equal(surging.status, "surging");

  const spike = computeTrendMetrics({
    count7d: 3,
    count30d: 5,
    countPrev90: 0,
    totalField30d: 100,
    totalFieldPrev90: 300,
    independentTeams30d: 1,
    taxonSpread30d: 1,
  });
  assert.equal(spike.status, "single_lab_spike");

  const emerging = computeTrendMetrics({
    count7d: 2,
    count30d: 2,
    countPrev90: 0,
    totalField30d: 100,
    totalFieldPrev90: 300,
    independentTeams30d: 2,
    taxonSpread30d: 2,
  });
  assert.equal(emerging.status, "emerging");

  const cooling = computeTrendMetrics({
    count7d: 0,
    count30d: 1,
    countPrev90: 15,
    totalField30d: 100,
    totalFieldPrev90: 300,
    independentTeams30d: 1,
    taxonSpread30d: 1,
  });
  assert.equal(cooling.status, "cooling");

  // Field volume doubling dampens apparent growth.
  const norm = computeTrendMetrics({
    count7d: 2,
    count30d: 8,
    countPrev90: 12,
    totalField30d: 200,
    totalFieldPrev90: 300,
    independentTeams30d: 4,
    taxonSpread30d: 2,
  });
  assert.ok(norm.growthGAdj < norm.growthG);
});

test("matchResearchTopics, discoverCandidatePhrases and buildCooccurrenceEdges work end-to-end", () => {
  const cfg = loadResearchTopicsConfig(REPO_ROOT);
  const matches = matchResearchTopics(
    {
      title: "Whole-genome duplication and sex chromosome turnover in salmonids",
      text: "We track rediploidization and sdY evolution using a pangenome graph.",
      tags: ["全基因组复制", "性染色体"],
    },
    cfg.topics,
  );
  const matchedSlugs = matches.map((m) => m.slug);
  assert.ok(matchedSlugs.includes("lineage-rediploidization"));
  assert.ok(matchedSlugs.includes("sex-chromosome-turnover"));
  assert.ok(matchedSlugs.includes("pangenome-graph"));

  const now = new Date("2026-12-27T00:00:00Z");
  const docs = [
    { articleId: "a1", title: "Spatial epigenomics reveals enhancer rewiring", authorTeamKey: "team:alpha", taxonGroup: "fish_aquatic", observedAt: now },
    { articleId: "a2", title: "Spatial epigenomics across vertebrate tissues", authorTeamKey: "team:beta", taxonGroup: "vertebrate", observedAt: now },
    // Single-lab repeated phrase should be ignored.
    { articleId: "a3", title: "Myxovirus capsid folding kinetics", authorTeamKey: "team:solo", taxonGroup: "microbe", observedAt: now },
    { articleId: "a4", title: "Myxovirus capsid folding thermodynamics", authorTeamKey: "team:solo", taxonGroup: "microbe", observedAt: now },
  ];
  const disc = discoverCandidatePhrases(docs, { minStudies: 2, minTeams: 2 });
  assert.ok(disc.some((d) => d.phrase === "spatial epigenomics"));
  assert.ok(!disc.some((d) => d.phrase.includes("myxovirus")));

  const edges = buildCooccurrenceEdges(
    [
      { articleId: "a1", topicSlug: "lineage-rediploidization", taxonGroup: "fish_aquatic", observedAt: now },
      { articleId: "a1", topicSlug: "sex-chromosome-turnover", taxonGroup: "fish_aquatic", observedAt: now },
      { articleId: "a2", topicSlug: "lineage-rediploidization", taxonGroup: "plant", observedAt: new Date(now.getTime() - 40 * 86400 * 1000) },
      { articleId: "a2", topicSlug: "sex-chromosome-turnover", taxonGroup: "plant", observedAt: new Date(now.getTime() - 40 * 86400 * 1000) },
      { articleId: "a3", topicSlug: "lineage-rediploidization", taxonGroup: "plant", observedAt: new Date(now.getTime() - 200 * 86400 * 1000) },
      { articleId: "a3", topicSlug: "sex-chromosome-turnover", taxonGroup: "plant", observedAt: new Date(now.getTime() - 200 * 86400 * 1000) },
    ],
    now,
  );
  assert.equal(edges.length, 1);
  assert.equal(edges[0]!.topicA, "lineage-rediploidization");
  assert.equal(edges[0]!.topicB, "sex-chromosome-turnover");
  assert.equal(edges[0]!.weight30d, 1);
  assert.equal(edges[0]!.weight90d, 2);
  assert.equal(edges[0]!.weight365d, 3);
  assert.deepEqual(edges[0]!.sharedTaxa, ["fish_aquatic", "plant"]);
});

test("matchesTopicKeyword enforces ASCII word boundaries and filters personal-biased/synthetic Jan-1 rows", () => {
  // Negative cases: short abbreviations must never substring-match unrelated words.
  assert.equal(matchesTopicKeyword("we explore chlorella genomes", "lore"), false);
  assert.equal(matchesTopicKeyword("hypoxia response in teleost liver", "hox"), false);
  assert.equal(matchesTopicKeyword("risk assessment of mesenchymal cells", "esm"), false);

  // Positive cases: exact terms, hyphenated compounds, plurals, and CJK terms match cleanly.
  assert.equal(matchesTopicKeyword("lore and aore regions diverge after ss4r", "lore"), true);
  assert.equal(matchesTopicKeyword("hox gene clusters shape body plans", "hox"), true);
  assert.equal(matchesTopicKeyword("esm-2 embeddings predict variant effects", "esm"), true);
  assert.equal(matchesTopicKeyword("salmonid whole-genome duplications drive novelty", "whole-genome duplication"), true);
  assert.equal(matchesTopicKeyword("鲑科全基因组复制与延迟重二倍化", "重二倍化"), true);

  assert.equal(isPersonalBiasedTrendArticle({ sourceId: "epmc-pubmed-evobio-focus" }), true);
  assert.equal(isPersonalBiasedTrendArticle({ sourceId: "epmc-journals-fish-aquaculture" }), true);
  assert.equal(isPersonalBiasedTrendArticle({ sourceId: "custom-journal-123" }), true);
  assert.equal(isPersonalBiasedTrendArticle({ sourceId: "rss-nature-ecolevol", backfillKind: "domain-backfill" }), true);
  assert.equal(isPersonalBiasedTrendArticle({ sourceId: "rss-nature-ecolevol", via: "evobio-doi-import" }), true);
  assert.equal(isPersonalBiasedTrendArticle({ sourceId: "rss-biorxiv-evobio" }), false);
  assert.equal(isPersonalBiasedTrendArticle({ sourceId: "epmc-pubmed-evo-journals" }), false);

  assert.equal(isSyntheticJan1Date(new Date("2026-01-01T00:00:00Z"), "2026", null), true);
  assert.equal(isSyntheticJan1Date(new Date("2026-01-01T00:00:00Z"), "2026-01-01", "journal-backfill"), true);
  assert.equal(isSyntheticJan1Date(new Date("2026-01-01T00:00:00Z"), "2026-01-01", null), false);
  assert.equal(isSyntheticJan1Date(new Date("2026-03-15T00:00:00Z"), "2026-03-15", "journal-backfill"), false);
});
