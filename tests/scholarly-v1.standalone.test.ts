// Zero-DB, zero-network verification suite for EvoBioRadar V1.0 scholarly upgrades:
// DOI normalization & dedup, deterministic preprint detection, 14-day stale window,
// per-journal daily caps, sources.json config validity, and prompt template rendering.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { REPO_ROOT } from "@aihot/backend/config";
import { decideTimeline, identityKeyFor, STALE_ON_DISCOVERY_MS } from "@aihot/backend/content/materials";
import { extractDoiFromRaw, extractDoiFromUrl, extractVenueFromRaw, isPreprintMaterial, normalizeDoi } from "@aihot/backend/lib/scholarly";
import { arrangeDaily, type EditionEntry } from "@aihot/backend/reports/edition";
import { assertSupportedConfig } from "@aihot/backend/sources/config-keys";
import { CATEGORIES, CATEGORY_TAGS, ENTITIES, ENTITY_TAGS, TOPIC_TAGS } from "@aihot/industry/taxonomy";
import { promptText } from "@aihot/backend/editorial/prompts";
import { CATEGORY_GUIDE } from "@aihot/backend/editorial/vocabulary";
import { normalizeStructure } from "@aihot/backend/editorial/analyze";

test("normalizeDoi strips prefixes, punctuation and bioRxiv/medRxiv versions", () => {
  assert.equal(normalizeDoi("https://doi.org/10.1093/molbev/msae123"), "10.1093/molbev/msae123");
  assert.equal(normalizeDoi("DOI: 10.1038/s41559-026-01234-5."), "10.1038/s41559-026-01234-5");
  assert.equal(normalizeDoi("10.1101/2026.10.01.615000v2"), "10.1101/2026.10.01.615000");
  assert.equal(normalizeDoi("10.1101/2026.10.01.615000v1"), "10.1101/2026.10.01.615000");
  assert.equal(normalizeDoi("not-a-doi"), null);
});

test("extractDoiFromUrl handles major scholarly publishers and preprints", () => {
  assert.equal(extractDoiFromUrl("https://doi.org/10.1093/gbe/evae100"), "10.1093/gbe/evae100");
  assert.equal(extractDoiFromUrl("https://www.biorxiv.org/content/10.1101/2026.11.05.620001v3.full"), "10.1101/2026.11.05.620001");
  assert.equal(extractDoiFromUrl("https://www.nature.com/articles/s41559-026-09999-x"), "10.1038/s41559-026-09999-x");
  assert.equal(extractDoiFromUrl("https://journals.plos.org/plosbiology/article?id=10.1371/journal.pbio.3002000"), "10.1371/journal.pbio.3002000");
  assert.equal(extractDoiFromUrl("https://github.com/lh3/hifiasm/releases/tag/0.25.0"), null);
});

test("isPreprintMaterial flags preprints deterministically and ignores peer-reviewed papers", () => {
  assert.equal(isPreprintMaterial({ url: "https://www.biorxiv.org/content/10.1101/2026.12.01.123456v1" }), true);
  assert.equal(isPreprintMaterial({ url: "https://arxiv.org/abs/2612.01234" }), true);
  assert.equal(isPreprintMaterial({ url: "https://europepmc.org/article/PPR/PPR123", raw: { pubType: "PPR" } }), true);
  assert.equal(isPreprintMaterial({ url: "https://example.org/item", sourceTags: ["预印本"] }), true);
  assert.equal(isPreprintMaterial({ url: "https://doi.org/10.1093/molbev/msae123", raw: { journal: "Molecular Biology and Evolution" } }), false);
});

test("identityKeyFor deduplicates the same paper across PubMed, Europe PMC, Nature and bioRxiv versions", () => {
  const fromNature = identityKeyFor({
    sourceId: "rss-nature-ecolevol",
    url: "https://www.nature.com/articles/s41559-026-09999-x",
    title: "Salmonid WGD rediploidization",
    via: "fetch",
  });
  const fromEpmc = identityKeyFor({
    sourceId: "epmc-pubmed-evo-journals",
    url: "https://pubmed.ncbi.nlm.nih.gov/40000001/",
    title: "Salmonid WGD rediploidization",
    raw: { doi: "10.1038/s41559-026-09999-x" },
    via: "fetch",
  });
  assert.equal(fromNature, "doi:10.1038/s41559-026-09999-x");
  assert.equal(fromEpmc, fromNature);

  const v1 = identityKeyFor({
    sourceId: "rss-biorxiv-evobio",
    url: "https://www.biorxiv.org/content/10.1101/2026.12.01.625000v1",
    title: "Sex chromosome turnover",
    via: "fetch",
  });
  const v2 = identityKeyFor({
    sourceId: "rss-biorxiv-evobio",
    url: "https://www.biorxiv.org/content/10.1101/2026.12.01.625000v2",
    title: "Sex chromosome turnover (revised)",
    via: "fetch",
  });
  assert.equal(v1, v2);
  assert.equal(extractVenueFromRaw({ journalInfo: { journal: { title: "Systematic Biology" } } }), "Systematic Biology");
});

test("decideTimeline accepts 7-day-old indexed papers as live news and archives 20-day-old papers", () => {
  assert.ok(STALE_ON_DISCOVERY_MS >= 14 * 86_400_000);
  const discoveredAt = new Date("2026-12-27T08:00:00Z");
  const sevenDaysAgo = new Date(discoveredAt.getTime() - 7 * 86_400_000);
  const twentyDaysAgo = new Date(discoveredAt.getTime() - 20 * 86_400_000);
  assert.equal(decideTimeline(sevenDaysAgo, discoveredAt).backfill, false);
  const old = decideTimeline(twentyDaysAgo, discoveredAt);
  assert.equal(old.backfill, true);
  assert.equal(old.backfillReason, "stale-on-discovery");
});

function mockEntry(id: string, sourceId: string, venue: string | null, importance: number, isAggregator = true): EditionEntry {
  return {
    entry: {
      itemId: id,
      factId: null,
      storyPublicId: null,
      title: `Study ${id}`,
      summary: "Summary",
      sourceName: sourceId,
      sourceUrl: `https://example.org/${id}`,
      sourceId,
      firstParty: true,
      official: true,
      role: "官方",
      score: importance,
      publishedAt: "2026-12-26T00:00:00.000Z",
      sources: 1,
    },
    category: "evolution",
    tags: ["正式论文"],
    storyId: null,
    mentions: new Set(),
    sourceIds: new Set([sourceId]),
    authority: 0,
    importance,
    previous: null,
    venue,
    isAggregator,
  };
}

test("arrangeDaily caps aggregator feeds per journal instead of collapsing PubMed into 2 entries", () => {
  const entries = [
    mockEntry("mbe-1", "epmc-pubmed-evo-journals", "Molecular Biology and Evolution", 95),
    mockEntry("mbe-2", "epmc-pubmed-evo-journals", "Molecular Biology and Evolution", 94),
    mockEntry("mbe-3", "epmc-pubmed-evo-journals", "Molecular Biology and Evolution", 93),
    mockEntry("mbe-4", "epmc-pubmed-evo-journals", "Molecular Biology and Evolution", 92),
    mockEntry("gbe-1", "epmc-pubmed-evo-journals", "Genome Biology and Evolution", 91),
    mockEntry("sys-1", "epmc-pubmed-evo-journals", "Systematic Biology", 90),
    mockEntry("evo-1", "epmc-pubmed-evo-journals", "Evolution", 89),
  ];
  const { main } = arrangeDaily(entries);
  const ids = main.map((e) => e.entry.itemId);
  assert.ok(ids.includes("mbe-1"));
  assert.ok(ids.includes("mbe-2"));
  assert.ok(ids.includes("mbe-3"));
  assert.equal(ids.includes("mbe-4"), false, "4th paper from same journal should be capped");
  assert.ok(ids.includes("gbe-1"));
  assert.ok(ids.includes("sys-1"));
  assert.ok(ids.includes("evo-1"));
});

test("normalizeStructure enforces preprint tag for bioRxiv items", () => {
  const res = normalizeStructure(
    { scope: "single", category: "sex-evolution", tags: ["正式论文", "性染色体"], subjects: [], fact: null },
    {
      id: "preprint-1",
      revision: 1,
      title: "Sex chromosome turnover in fish",
      url: "https://www.biorxiv.org/content/10.1101/2026.12.01.123456v1",
      author: "Author",
      publishedAt: new Date("2026-12-26T00:00:00Z"),
      bodyText: "Abstract about sex chromosome turnover.",
      excerpt: null,
      xPost: null,
      media: [],
      isPreprint: true,
      source: { name: "bioRxiv", kind: "rss", tier: "T1_5", firstParty: false, tags: ["预印本"] },
    },
  );
  assert.equal(res.tags[0], "预印本");
  assert.ok(!res.tags.includes("正式论文"));
  assert.ok(res.tags.includes("性染色体"));
});

test("industry/sources.json validates cleanly and has no legacy AI sources", () => {
  const data = JSON.parse(readFileSync(path.join(REPO_ROOT, "industry/sources.json"), "utf8")) as {
    sources: Array<{ id: string; kind: any; config: Record<string, unknown> }>;
  };
  assert.ok(data.sources.length >= 25);
  for (const s of data.sources) {
    assertSupportedConfig(s.kind, s.config);
    assert.doesNotMatch(s.id, /openai|anthropic|verge|techcrunch|deepmind|mistral/i, s.id);
  }
});

test("all EvoBioRadar prompts render without missing variables or broken includes", () => {
  const vars = {
    categoryCount: String(CATEGORIES.length),
    categoryGuide: CATEGORY_GUIDE,
    categoryTags: CATEGORY_TAGS.join("、"),
    topicTags: TOPIC_TAGS.join("、"),
    entityTags: ENTITY_TAGS.join("、"),
    entities: Object.entries(ENTITIES).map(([id, e]) => `${id}（${e.aliases.slice(0, 2).join("/")}）`).join("，"),
  };
  for (const name of ["prefilter", "selection-score", "understand", "group-pair", "group-gray", "group-signal", "selection-value", "story-digest"]) {
    assert.ok(promptText(name).includes("EvoBioRadar") || promptText(name).length > 50, name);
  }
  assert.ok(promptText("structure", vars).includes("sex-evolution"));
  assert.ok(promptText("structure-summarize", vars).includes("bioinformatics"));
  assert.ok(promptText("summarize-article", { publishedDate: "2026-12-26", today: "2026-12-27", sourceName: "MBE", identity: "", title: "Test", body: "Body" }).length > 100);
  assert.ok(promptText("report-period", { kindName: "周报", span: "一周", sentences: "三句话", chars: "160", sections: "", sectionsExample: "{}" }).includes("EvoBioRadar"));
});
