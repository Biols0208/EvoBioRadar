// Zero-DB, zero-network verification suite for EvoBioRadar V2.0 research intelligence module.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { REPO_ROOT } from "@aihot/backend/config";
import { assertSupportedConfig } from "@aihot/backend/sources/config-keys";
import { migrationDataPlacementViolations, migrationPlan } from "../../../scripts/migration-safety.ts";
import {
  detectTaxonGroup,
  extractDataAccessions,
  extractSoftwareRepos,
  loadPersonalProfile,
  loadWatchlistConfig,
  parseReleaseVersion,
  scorePersonalRelevance,
  titleFingerprint,
} from "../backend/extractors.ts";

test("all evobio SQL migrations satisfy online migration safety and data placement rules", () => {
  const dir = path.join(REPO_ROOT, "modules/evobio/migrations");
  const files = readdirSync(dir).filter((f) => f.endsWith(".sql")).sort();
  assert.ok(files.length >= 9);
  for (const file of files) {
    const sqlText = readFileSync(path.join(dir, file), "utf8");
    const plan = migrationPlan(sqlText);
    assert.ok(["transaction", "index"].includes(plan.kind), `${file}: unexpected kind ${plan.kind}`);
    assert.deepEqual(migrationDataPlacementViolations(sqlText), [], `${file}: data placement violation`);
  }
});

test("titleFingerprint pairs preprint and published versions while ignoring short strings", () => {
  const a = titleFingerprint("[bioRxiv] Rediploidization after Salmonid WGD: Regulatory Divergence!");
  const b = titleFingerprint("Rediploidization after salmonid WGD - regulatory divergence");
  assert.ok(a);
  assert.equal(a, b);
  assert.equal(titleFingerprint("Short title"), null);
});

test("extractSoftwareRepos and extractDataAccessions extract valid scholarly identifiers", () => {
  const text = `
    Code available at https://github.com/CSU-KangHu/HiTE and https://github.com/orgs/nf-core.
    R package: https://bioconductor.org/packages/release/bioc/html/GENESPACE.html
    Assembly GCA_002021735.2, BioProject PRJNA123456, ENA PRJEB98765, GEO GSE234567,
    Zenodo 10.5281/zenodo.1234567, Dryad 10.5061/dryad.ab12cd34,
    Figshare 10.6084/m9.figshare.24512345.v2, https://figshare.com/articles/dataset/Salmon_WGD/24512345,
    https://figshare.com/articles/dataset/Sex_Chr/99887766 and https://figshare.com/s/abcd1234efgh5678.
  `;
  const repos = extractSoftwareRepos(text);
  assert.deepEqual(repos.map((r) => r.name), ["HiTE", "GENESPACE"]);

  const accs = extractDataAccessions(text);
  assert.ok(accs.some((a) => a.accession === "GCA_002021735.2" && a.repository === "NCBI Assembly"));
  assert.ok(accs.some((a) => a.accession === "PRJNA123456" && a.repository === "NCBI BioProject"));
  assert.ok(accs.some((a) => a.accession === "PRJEB98765" && a.repository === "ENA"));
  assert.ok(accs.some((a) => a.accession === "GSE234567" && a.repository === "GEO"));
  assert.ok(accs.some((a) => a.repository === "Zenodo"));
  assert.ok(accs.some((a) => a.repository === "Dryad"));
  const figshares = accs.filter((a) => a.repository === "Figshare");
  assert.equal(figshares.length, 3);
  assert.ok(figshares.some((a) => a.accession === "10.6084/m9.figshare.24512345.v2"));
  assert.ok(figshares.some((a) => a.accession === "figshare:99887766"));
  assert.ok(figshares.some((a) => a.accession === "figshare:s/abcd1234efgh5678"));
  assert.equal(parseReleaseVersion("hifiasm v0.25.0 released"), "v0.25.0");
  assert.equal(detectTaxonGroup("Rainbow trout (Oncorhynchus mykiss) genome"), "fish_aquatic");
});

test("scorePersonalRelevance decouples personal relevance from scientific value across strategies", () => {
  const profile = loadPersonalProfile(REPO_ROOT);

  const focus = scorePersonalRelevance(
    {
      title: "Sex chromosome turnover after whole-genome duplication in salmonid fish",
      text: "We analyzed rediploidization (LORe/AORe) and sdY sex determination in rainbow trout.",
      category: "sex-evolution",
      tags: ["全基因组复制", "性染色体", "性别决定"],
      scientificScore: 86,
    },
    profile,
  );
  assert.equal(focus.strategy, "focus");
  assert.ok(focus.relevanceScore >= 60);

  const frontier = scorePersonalRelevance(
    {
      title: "A general stochastic theory of neutral mutation rates",
      text: "Mathematical derivation of universal evolutionary bounds.",
      category: "evolution",
      tags: ["正式论文"],
      scientificScore: 92,
    },
    profile,
  );
  assert.equal(frontier.strategy, "frontier");
  assert.ok(frontier.relevanceScore < 45);

  const cross = scorePersonalRelevance(
    {
      title: "Subgenome dominance and rediploidization in allopolyploid Arabidopsis and rice",
      text: "Comparative plant polyploidy study examining ohnolog retention.",
      category: "comparative-genomics",
      tags: ["正式论文", "植物多倍体"],
      scientificScore: 84,
    },
    profile,
  );
  assert.ok(["cross_disciplinary", "focus"].includes(cross.strategy));
  assert.ok(cross.crossDomainBridge?.includes("植物多倍化"));

  const method = scorePersonalRelevance(
    {
      title: "New scalable pangenome graph construction algorithm",
      text: "Benchmarked across vertebrate genomes with 4x speedup.",
      category: "bioinformatics",
      tags: ["新方法/软件"],
      scientificScore: 88,
    },
    profile,
  );
  assert.equal(method.strategy, "method");

  const data = scorePersonalRelevance(
    {
      title: "[NCBI 参考基因组] Oncorhynchus kisutch GCA_002021735.2",
      text: "Chromosome-level assembly release for coho salmon.",
      category: "genome-technology",
      tags: ["数据资源"],
      scientificScore: 52,
      hasDataAccession: true,
    },
    profile,
  );
  assert.equal(data.strategy, "data_resource");
});

test("watchlist config, sources.json and research-insights prompt are valid", () => {
  const wl = loadWatchlistConfig(REPO_ROOT);
  assert.ok(wl.packages.length >= 35);
  const slugs = new Set<string>();
  for (const p of wl.packages) {
    assert.ok(!slugs.has(p.slug), `dup slug ${p.slug}`);
    slugs.add(p.slug);
  }
  const sources = JSON.parse(readFileSync(path.join(REPO_ROOT, "industry/sources.json"), "utf8")) as {
    sources: Array<{ id: string; kind: any; config: Record<string, unknown> }>;
  };
  assert.ok(sources.sources.some((s) => s.id === "external-ncbi-datasets"));
  for (const s of sources.sources) assertSupportedConfig(s.kind, s.config);
  const prompt = readFileSync(path.join(REPO_ROOT, "industry/prompts/research-insights.md"), "utf8");
  assert.ok(prompt.includes("abstractOnly") && prompt.includes("evidenceBoundary"));
});
