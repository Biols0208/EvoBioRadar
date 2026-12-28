// Zero-DB, zero-network verification suite for EvoBioRadar V4.0 enrichment & calibration module.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { REPO_ROOT } from "@aihot/backend/config";
import { migrationDataPlacementViolations, migrationPlan } from "../../../scripts/migration-safety.ts";
import { parseSelectionGoldJsonl } from "../../../scripts/eval-selection-core.ts";
import { loadPersonalProfile } from "../backend/extractors.ts";
import {
  extractEuropePmcFulltextSections,
  normalizeScholarlyDoi,
  parseCrossrefWork,
  parseEuropePmcSearch,
  parseOpenAlexWork,
} from "../backend/enrichment-parsers.ts";
import {
  applyWeightOverrides,
  computeCalibrationReport,
  formatSelectBenchGoldJsonl,
  labelToGoldDecision,
} from "../backend/calibration-math.ts";

test("all 20 evobio SQL migrations (V2.0 + V3.0 + V4.0) pass online migration safety", () => {
  const dir = path.join(REPO_ROOT, "modules/evobio/migrations");
  const files = readdirSync(dir).filter((f) => f.endsWith(".sql")).sort();
  assert.ok(files.length >= 20);
  for (const file of files) {
    const sqlText = readFileSync(path.join(dir, file), "utf8");
    const plan = migrationPlan(sqlText);
    assert.ok(["transaction", "index"].includes(plan.kind), `${file}: unexpected kind ${plan.kind}`);
    assert.deepEqual(migrationDataPlacementViolations(sqlText), [], `${file}: data placement violation`);
  }
});

test("enrichment parsers normalize DOIs and extract Crossref, OpenAlex, and Europe PMC OA sections", () => {
  assert.equal(normalizeScholarlyDoi("https://doi.org/10.1101/2026.01.02.123456v3"), "10.1101/2026.01.02.123456");
  assert.equal(normalizeScholarlyDoi("DOI: 10.1093/molbev/msad123."), "10.1093/molbev/msad123");

  const cr = parseCrossrefWork({
    message: {
      DOI: "10.1101/2026.01.02.123456",
      type: "posted-content",
      "container-title": ["bioRxiv"],
      relation: {
        "is-preprint-of": [{ "id-type": "doi", id: "10.1093/molbev/msaf999" }],
      },
      "published-online": { "date-parts": [[2026, 2, 14]] },
    },
  });
  assert.equal(cr.isPreprint, true);
  assert.equal(cr.preprintDoi, "10.1101/2026.01.02.123456");
  assert.equal(cr.publishedDoi, "10.1093/molbev/msaf999");
  assert.equal(cr.onlineDate, "2026-02-14");

  const oa = parseOpenAlexWork({
    id: "https://openalex.org/W1234567890",
    cited_by_count: 14,
    referenced_works: ["W1", "W2", "W3"],
    topics: [{ display_name: "Evolutionary genomics" }, { display_name: "Sex determination" }],
    authorships: [
      { author_position: "first", author: { id: "https://openalex.org/A1" }, institutions: [] },
      {
        author_position: "last",
        is_corresponding: true,
        author: { id: "https://openalex.org/A2", orcid: "https://orcid.org/0000-0001-2345-6789" },
        institutions: [{ id: "https://openalex.org/I99", display_name: "Example Marine Lab", ror: "https://ror.org/01abcde23", country_code: "CN" }],
      },
    ],
  });
  assert.equal(oa.openalexId, "W1234567890");
  assert.equal(oa.citedByCount, 14);
  assert.equal(oa.referencedWorksCount, 3);
  assert.equal(oa.correspondingOrcid, "0000-0001-2345-6789");
  assert.equal(oa.institutionRor, "01abcde23");
  assert.equal(oa.institutionCountry, "CN");
  assert.equal(oa.authorTeamId, "ror:01abcde23");
  assert.deepEqual(oa.oaTopics, ["Evolutionary genomics", "Sex determination"]);

  const ep = parseEuropePmcSearch({
    resultList: {
      result: [{ pmcid: "pmc11223344", pmid: "39112233", isOpenAccess: "Y", inEPMC: "Y", journalTitle: "Genome Biology", citedByCount: 8 }],
    },
  });
  assert.equal(ep.pmcid, "PMC11223344");
  assert.equal(ep.hasFullTextXml, true);

  const xml = `
    <article><body>
      <sec><title>Introduction</title><p>Background intro text that is not extracted here.</p></sec>
      <sec><title>Materials and Methods</title><p>${"We performed haplotype-resolved sequencing and Hi-C scaffolding across 12 salmonid samples. ".repeat(3)}</p></sec>
      <sec><title>Results</title><p>${"We observed delayed rediploidization in LORe regions correlated with sex-biased expression. ".repeat(3)}</p></sec>
    </body></article>
  `;
  const extracted = extractEuropePmcFulltextSections(xml, 1000);
  assert.ok(extracted.excerpt);
  assert.deepEqual(extracted.sectionsFound, ["Methods", "Results"]);
  assert.ok(!extracted.excerpt.includes("Background intro"));
});

test("calibration math computes metrics, recommendations, weight overrides and SelectBench JSONL", () => {
  assert.equal(labelToGoldDecision("must_read"), "select");
  assert.equal(labelToGoldDecision("useful"), "select");
  assert.equal(labelToGoldDecision("neutral"), "either");
  assert.equal(labelToGoldDecision("noise"), "reject");

  const profile = loadPersonalProfile(REPO_ROOT);
  const firstTopic = profile.topics[0]!;
  const adjusted = applyWeightOverrides(profile, {
    topicWeightDeltas: { [firstTopic.slug]: 10 },
    focalTaxaDelta: 5,
  });
  assert.equal(adjusted.topics[0]!.weight, Math.min(45, firstTopic.weight + 10));
  assert.equal(adjusted.focalTaxa.weight, Math.min(35, profile.focalTaxa.weight + 5));

  const records = [
    ...Array.from({ length: 6 }, (_, i) => ({
      articleId: `pos-${i}`,
      label: "must_read" as const,
      goldDecision: "select" as const,
      scientificScore: 76 + i,
      relevanceScore: 80,
      matchedTopics: [firstTopic.label],
      sourceId: "mbe",
      sourceName: "MBE",
    })),
    ...Array.from({ length: 5 }, (_, i) => ({
      articleId: `neg-${i}`,
      label: "noise" as const,
      goldDecision: "reject" as const,
      scientificScore: 48 + i * 2,
      relevanceScore: 20,
      matchedTopics: [],
      sourceId: "other",
      sourceName: "Other",
    })),
    {
      articleId: "neu-1",
      label: "neutral" as const,
      goldDecision: "either" as const,
      scientificScore: 62,
      relevanceScore: 40,
      matchedTopics: [],
      sourceId: "mbe",
      sourceName: "MBE",
    },
  ];
  const report = computeCalibrationReport(records, profile);
  assert.equal(report.totalFeedback, 12);
  assert.equal(report.decisiveCount, 11);
  assert.equal(report.recommendedThresholds.ready, true);
  assert.equal(report.confusion.f1, 1);
  assert.ok(report.sourceSnr.some((s) => s.sourceId === "mbe" && s.snr === 1));
  const topicRow = report.topicSuggestions.find((t) => t.slug === firstTopic.slug)!;
  assert.ok(topicRow.suggestedDelta > 0);

  const jsonl = formatSelectBenchGoldJsonl([
    {
      caseId: "art-1",
      title: "中文标题",
      originalTitle: "Original English Title",
      sourceName: "Molecular Biology and Evolution",
      sourceKind: "rss",
      sourceTier: "T1",
      firstParty: false,
      language: null,
      publishedAt: "2026-12-20T00:00:00.000Z",
      bodyZh: "中文摘要",
      bodyOriginal: "English abstract",
      goldDecision: "select",
    },
  ]);
  const parsed = parseSelectionGoldJsonl(jsonl);
  assert.equal(parsed.length, 1);
  assert.equal(parsed[0]!.gold.decision, "select");
});
