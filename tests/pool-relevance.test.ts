// Relevance rewrites must keep every term mandatory across direct/body fields, retain the
// title and whole-company boosts, deduplicate company/text matches, and preserve filters,
// release scope, literal LIKE characters, tie ordering and empty-page totals.
import { tag } from "./setup.ts";
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { closeDb, sql } from "@aihot/backend/db";
import { loadPool, POOL_PAGE_SIZE, searchTerms } from "@aihot/backend/publication/pool";
import { v1Items } from "@aihot/backend/publication/v1";
import { readingApi, READER_LANGUAGES } from "@aihot/contracts/english";
import type { PoolResponse } from "@aihot/contracts/site";
import { buildApp } from "../apps/api/src/app.ts";

const T = `relevance-${tag()}`;
const now = new Date("2026-01-01T12:00:00Z");
const id = (suffix: string) => `${T}-${suffix}`;
const query = (q: string) => ({ channel: "all" as const, category: null, tag: null, tab: "relevance" as const, q, now });
after(closeDb);
before(async () => {
  await sql`INSERT INTO sources (id, name, kind, tier) VALUES (${T}, ${T}, 'rss', 'T1')`;
});

async function add(suffix: string, direct: string, body: string, options: {
  title?: string; age?: number; channel?: "news" | "x"; category?: "evolution" | "comparative-genomics"; tags?: string[];
  visibility?: string; eligible?: boolean; future?: boolean; noSearchRow?: boolean; score?: number;
} = {}) {
  const at = new Date(+now - (options.age ?? 60) * 1000);
  await sql`INSERT INTO articles (id, source_id, identity_key, url, title, discovered_at, timeline_at)
    VALUES (${id(suffix)}, ${T}, ${id(suffix)}, ${`https://example.org/${id(suffix)}`}, ${options.title ?? "neutral"}, ${at}, ${at})`;
  await sql`INSERT INTO publications (article_id, title, source_id, channel, category, tags, url, discovered_at, timeline_at, sort_at,
    selected, eligible, visibility, visible_after, search_text, score)
    VALUES (${id(suffix)}, ${options.title ?? "neutral"}, ${T}, ${options.channel ?? "news"}, ${options.category ?? "evolution"}, ${options.tags ?? []},
      ${`https://example.org/${id(suffix)}`}, ${at}, ${at}, ${at}, ${options.future ?? false}, ${options.eligible ?? true},
      ${options.visibility ?? "public"}, ${options.future ? new Date(+now + 60_000) : at}, ${direct}, ${options.score ?? null})`;
  if (!options.noSearchRow) await sql`INSERT INTO pool_search (article_id, direct, body) VALUES (${id(suffix)}, ${direct}, ${body})`;
}

test("short and multi-term relevance keep cross-field AND and deterministic score ties", async () => {
  await add("title", "zx qy", "zx qy", { title: "ZX QY", age: 100 });
  await add("cross-a", "zx", "qy", { age: 50 });
  await add("cross-z", "zx", "qy", { age: 50 });
  await add("body", "", "zx qy", { age: 1 });
  await add("partial", "zx", "zx", { age: 10 });
  await add("withdrawn", "zx qy", "zx qy", { visibility: "withdrawn" });
  await add("future", "zx qy", "zx qy", { future: true });
  await add("ineligible", "zx qy", "zx qy", { eligible: false });
  const multi = await loadPool(query("zx qy"));
  assert.deepEqual(multi.items.map(item => item.id), ["title", "cross-z", "cross-a", "body"].map(id));
  assert.equal(multi.total, 4);
  const single = await loadPool(query("zx"));
  assert.deepEqual(single.items.map(item => item.id), ["title", "partial", "cross-z", "cross-a", "body"].map(id));
  const beyond = await loadPool({ ...query("zx qy"), page: 2 });
  assert.deepEqual([beyond.items, beyond.total, beyond.pageCount], [[], 4, 1]);
});

test("company relevance retains tag-only candidates, boosts and unique totals", async () => {
  await add("company-both", "biorxiv", "biorxiv", { title: "bioRxiv", tags: ["entity:biorxiv"], age: 100 });
  await add("company-tag", "", "", { tags: ["entity:biorxiv"], noSearchRow: true, age: 1 });
  await add("company-text", "biorxiv qy", "biorxiv", { title: "bioRxiv", age: 60 });
  await add("company-low", "biorxiv", "", { age: 1 });
  await add("company-withdrawn", "biorxiv", "biorxiv", { tags: ["entity:biorxiv"], visibility: "withdrawn" });
  const company = await loadPool(query("bioRxiv"));
  assert.deepEqual(company.items.map(item => item.id), ["company-both", "company-tag", "company-text", "company-low"].map(id));
  assert.equal(company.total, 4, "the text-and-tag candidate counts once");
  const multi = await loadPool(query("biorxiv qy"));
  assert.deepEqual(multi.items.map(item => item.id), [id("company-text")], "only the whole company alias expands the candidates");
});

test("relevance retains combined filters and literal LIKE characters", async () => {
  await add("filtered", "uv", "uv", { channel: "x", category: "comparative-genomics", tags: [T] });
  await add("wrong-channel", "uv", "uv", { category: "comparative-genomics", tags: [T] });
  await add("wrong-category", "uv", "uv", { channel: "x", tags: [T] });
  await add("wrong-tag", "uv", "uv", { channel: "x", category: "comparative-genomics" });
  const filtered = await loadPool({ ...query("uv"), channel: "x", category: "comparative-genomics", tag: T });
  assert.deepEqual(filtered.items.map(item => item.id), [id("filtered")]);
  await add("literal", "qx%_\\z", "");
  await add("wildcard-lookalike", "qx-anything-z", "");
  assert.deepEqual((await loadPool(query("qx%_\\z"))).items.map(item => item.id), [id("literal")]);
});

test("pool fields match any chosen direction, once per report, with the displayed score and existing filters", async (t) => {
  const app = await buildApp();
  t.after(() => app.close());
  const marker = id("fields");
  const addField = (suffix: string, tags: string[], score?: number, age = 60) =>
    add(suffix, "fieldmatch", "", { tags: [marker, ...tags], score, age, category: "comparative-genomics" });
  await addField("wgd", ["全基因组复制"], 59.5, 1);
  await addField("pangenome", ["泛基因组"], 75, 2);
  await addField("both", ["全基因组复制", "泛基因组"], 65, 86400);
  await addField("below", ["全基因组复制"], 59.4);
  await addField("search-only", ["全基因组复制"], 10);
  await addField("unscored", ["全基因组复制"]);
  await addField("te", ["转座元件"], 85);
  await add("outside", "fieldmatch", "", { tags: [marker, "泛基因组"], score: 80 });
  await add("wrong-marker", "fieldmatch", "", { tags: ["泛基因组"], score: 80, category: "comparative-genomics" });
  const base = { channel: "firstParty" as const, category: "comparative-genomics" as const, tag: marker };
  const scoped = { ...base, fields: ["wgd", "pangenome"], minScore: 60 };
  const list = await loadPool({ ...scoped, now });
  assert.deepEqual(list.items.map(i => [i.id, i.score]), [[id("wgd"), 60], [id("pangenome"), 75], [id("both"), 65]]);
  assert.deepEqual([list.todayCount, list.total], [2, 3]);

  for (const locale of READER_LANGUAGES) {
    const get = async (params: string) => {
      const res = await app.inject(`${readingApi("/pool", locale)}?${new URLSearchParams(base)}${params}`);
      assert.equal(res.statusCode, 200);
      return res.json<PoolResponse>();
    };
    const original = await get("");
    assert.deepEqual(original.filters, { ...base, q: null, tab: "time" });
    assert.equal(original.total, 6);
    assert.equal((await get("&tab=time.wgd")).total, 4, "no score threshold keeps unscored items");
    assert.equal((await get("&tab=time.wgd.0")).total, 3, "even a minimum of zero requires a score");
    assert.equal((await get("&q=fieldmatch&tab=time.wgd.0")).total, 4, "search still reaches scores below the browse floor");
    assert.equal((await get("&tab=time.60")).total, 4, "score alone includes other fields");
    assert.equal((await get("&tab=time.transposable-elements")).items[0]?.id, id("te"));
    const filtered = await get("&tab=time.wgd.pangenome.60");
    assert.deepEqual(filtered.filters, { ...scoped, q: null, tab: "time" });
    assert.equal(filtered.total, 3, "cached totals distinguish fields and scores");
    const [byTime, byRelevance, wgdOnly, stricter] = await Promise.all(
      ["time.wgd.pangenome.60", "relevance.wgd.pangenome.60", "time.wgd.60", "time.wgd.pangenome.70"]
        .map(tab => get(`&q=fieldmatch&tab=${tab}`)),
    );
    assert.deepEqual(byTime.items.map(i => i.id), ["wgd", "pangenome", "both"].map(id));
    assert.deepEqual(byRelevance.items.map(i => i.id), ["pangenome", "both", "wgd"].map(id));
    assert.deepEqual([byTime.total, byRelevance.total, wgdOnly.total, stricter.total], [3, 3, 2, 1]);
  }
});

test("field and score checks run before the page boundary in the list and both search orders", async () => {
  const marker = id("pages");
  const tags = [marker, "全基因组复制"];
  await add("irrelevant", "pagehit", "", { tags: [marker, "泛基因组"], score: 99, age: 1 });
  await add("too-low", "pagehit", "", { tags, score: 45, age: 2, title: "pagehit" });
  for (let i = 0; i <= POOL_PAGE_SIZE; i++) await add(`match-${i}`, "pagehit", "", { tags, score: 65, age: 10 + i });
  const filters = { channel: "all" as const, category: null, tag: marker, fields: ["wgd"], minScore: 60, page: 2, now };
  for (const search of [{}, { q: "pagehit", tab: "time" }, { q: "pagehit", tab: "relevance" }] as const) {
    const result = await loadPool({ ...filters, ...search });
    assert.deepEqual(result.items.map(i => i.id), [id(`match-${POOL_PAGE_SIZE}`)]);
    assert.deepEqual([result.total, result.pageCount], [POOL_PAGE_SIZE + 1, 2]);
  }
});

test("search terms split where Han meets a Latin word, not before digits", () => {
  assert.deepEqual(searchTerms("多模态RAG"), ["多模态", "rag"]);
  assert.deepEqual(searchTerms("claude code更新 gpt-5 deepseek v4"), ["claude", "code", "更新", "gpt-5", "deepseek", "v4"]);
  assert.deepEqual(searchTerms("v4版本"), ["v4", "版本"]);
  assert.deepEqual(searchTerms("10月"), ["10月"]);
});

test("public search needs a plain Latin term to start a word in the body", async () => {
  await add("kv-word", "", "a kv pipeline");
  await add("kv-han", "", "多模态kv系统");
  await add("kv-inside", "", "an mkv file");
  await add("kv-direct", "mkv", "");
  const result = await v1Items({ mode: "all", window: "24h", by: "timeline", category: null, q: "kv", limit: 40, cursor: null }, now);
  assert.deepEqual(result.items.map(item => item.id).sort(), ["kv-direct", "kv-han", "kv-word"].map(id).sort());
});

test("equal relevance ranks a seated selected item, then the higher score, then the newest", async () => {
  await add("tie-new", "wq", "", { age: 1 });
  await add("tie-score", "wq", "", { age: 30 });
  await add("tie-selected", "wq", "", { age: 50 });
  await add("tie-unseated", "wq", "", { age: 40 });
  await sql`UPDATE publications SET score = 80 WHERE article_id = ${id("tie-score")}`;
  await sql`UPDATE publications SET selected = true, score = 10 WHERE article_id = ${id("tie-selected")}`;
  await sql`UPDATE publications SET selected = true, seat = false, score = 5 WHERE article_id = ${id("tie-unseated")}`;
  const result = await loadPool(query("wq"));
  assert.deepEqual(result.items.map(item => item.id), ["tie-selected", "tie-score", "tie-unseated", "tie-new"].map(id));
  assert.equal(result.total, 4);
});
