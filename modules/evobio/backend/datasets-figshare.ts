// Zero-Token Figshare dataset resource rescan (local articles) + public API search sync
// + optional cheapest-model batch title translation (translate_dataset_titles).
import { createHash } from "node:crypto";
import { z } from "zod";
import { modelCallsEnabled } from "@aihot/backend/config";
import { sql } from "@aihot/backend/db";
import { modelRoute } from "@aihot/backend/editorial/models";
import { guardedFetch } from "@aihot/backend/lib/http-fetch";
import { chatJson } from "@aihot/backend/providers/llm";
import { completeReceipt } from "@aihot/backend/providers/receipts";
import { detectTaxonGroup, extractDataAccessions } from "./extractors.ts";

const DatasetTitleBatchSchema = z.object({
  items: z.array(z.object({
    id: z.string(),
    titleZh: z.string().max(300),
  })),
});

export async function translatePendingDatasetTitles(limit = 25): Promise<{ translated: number; skipped?: string }> {
  if (!modelCallsEnabled()) {
    return { translated: 0, skipped: "model_calls_disabled" };
  }
  const rows = await sql<{ id: string; title: string }[]>`
    SELECT id, title
    FROM evobio_data_resources
    WHERE (title_zh IS NULL OR btrim(title_zh) = '')
      AND title !~ '[\u4e00-\u9fff]'
    ORDER BY (repository = 'Figshare') DESC, coalesce(published_at, first_seen_at) DESC
    LIMIT ${Math.max(1, Math.min(limit, 30))}`;
  if (rows.length === 0) return { translated: 0 };

  const route = await modelRoute("prefilter");
  const digest = createHash("sha256").update(rows.map((r) => `${r.id}:${r.title}`).join("\n")).digest("hex").slice(0, 12);
  const res = await chatJson({
    ...route,
    purpose: "translate_dataset_titles",
    subject: `evobio:dataset-zh:${digest}`,
    promptVersion: "v1",
    system: "你是进化生物学与生物信息学科研翻译助手。请将输入 JSON 中的公共基因组/组学数据集英文标题准确、简洁地翻译为专业中文标题，保留物种学名（可不译或中英对照）、基因名、软件名及缩写（如 WGD、TE、T2T、Hi-C、RNA-seq、GWAS）。严格返回 JSON：{\"items\":[{\"id\":\"...\",\"titleZh\":\"...\"}]}。",
    user: JSON.stringify({ items: rows.map((r) => ({ id: r.id, title: r.title })) }),
    schema: DatasetTitleBatchSchema,
    temperature: 0.1,
    maxTokens: 1600,
    timeoutMs: 60_000,
  });

  const validIds = new Set(rows.map((r) => r.id));
  const pairs = res.data.items.filter((it) => validIds.has(it.id) && it.titleZh.trim());
  await sql.begin(async (tx) => {
    for (const pair of pairs) {
      await tx`UPDATE evobio_data_resources SET title_zh = ${pair.titleZh.trim().slice(0, 300)} WHERE id = ${pair.id}`;
    }
    await completeReceipt(tx, res.receiptId);
  });
  return { translated: pairs.length };
}

function makeResourceId(scope: string, repository: string, accession: string | null): string {
  const seed = `${scope}|${repository}|${accession ?? ""}`;
  return `dr_${createHash("sha256").update(seed).digest("hex").slice(0, 20)}`;
}

interface FigshareSearchItem {
  id?: number;
  title?: string;
  doi?: string;
  url_public_html?: string;
  published_date?: string;
  description?: string;
  defined_type_name?: string;
}

const FIGSHARE_QUERY = "whole genome duplication OR sex chromosome OR genome assembly OR salmonid OR teleost OR comparative genomics";

export async function rescanAndSyncFigshareResources(): Promise<{
  ok: boolean;
  rescannedArticles: number;
  fromLocal: number;
  fromApi: number;
  translated: number;
  apiError: string | null;
}> {
  // Part A: Rescan existing local articles mentioning figshare (0-Token, pure regex extraction)
  const localRows = await sql<{
    id: string;
    title: string;
    url: string;
    body_text: string | null;
    excerpt: string | null;
    published_at: Date | null;
  }[]>`
    SELECT id, title, url, body_text, excerpt, published_at
    FROM articles
    WHERE coalesce(body_text, '') ILIKE '%figshare%'
       OR coalesce(excerpt, '') ILIKE '%figshare%'
       OR url ILIKE '%figshare%'
    ORDER BY discovered_at DESC
    LIMIT 200`;

  let fromLocal = 0;
  for (const row of localRows) {
    const combined = `${row.url}\n${row.title}\n${row.excerpt ?? ""}\n${row.body_text ?? ""}`;
    const accs = extractDataAccessions(combined).filter((a) => a.repository === "Figshare");
    if (accs.length === 0) continue;
    const taxon = detectTaxonGroup(`${row.title}\n${row.excerpt ?? ""}`);
    for (const acc of accs) {
      const id = makeResourceId(row.id, acc.repository, acc.accession);
      await sql`
        INSERT INTO evobio_data_resources (
          id, article_id, accession, repository, resource_type, title,
          taxon_group, url, summary, published_at, updated_at
        )
        VALUES (
          ${id}, ${row.id}, ${acc.accession}, ${acc.repository}, ${acc.resourceType},
          ${row.title.slice(0, 300)}, ${taxon}, ${acc.url},
          ${(row.excerpt ?? "").slice(0, 320) || null}, ${row.published_at}, now()
        )
        ON CONFLICT (id) DO UPDATE SET
          title = EXCLUDED.title,
          url = EXCLUDED.url,
          taxon_group = EXCLUDED.taxon_group,
          updated_at = now()`;
      fromLocal++;
    }
  }

  // Part B: Pull latest relevant datasets from Figshare public v2 search API (free, no key needed)
  let fromApi = 0;
  let apiError: string | null = null;
  try {
    const res = await guardedFetch("https://api.figshare.com/v2/articles/search", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json",
        "user-agent": "EvoBioRadar/1.0 (+local-research-radar)",
      },
      body: JSON.stringify({
        search_for: FIGSHARE_QUERY,
        page_size: 20,
        order: "published_date",
        order_direction: "desc",
      }),
      route: "direct-first",
      timeoutMs: 15_000,
      maxBytes: 2 * 1024 * 1024,
      truncate: true,
    });
    if (res.status >= 200 && res.status < 300) {
      const items = JSON.parse(res.text()) as FigshareSearchItem[];
      if (Array.isArray(items)) {
        for (const item of items) {
          const title = typeof item.title === "string" ? item.title.replace(/<[^>]+>/g, " ").trim() : "";
          const url = typeof item.url_public_html === "string" && item.url_public_html.startsWith("http")
            ? item.url_public_html.trim()
            : item.id
              ? `https://figshare.com/articles/dataset/${item.id}`
              : "";
          if (!title || !url) continue;
          const cleanDoi = typeof item.doi === "string" && item.doi.trim() ? item.doi.trim().toLowerCase() : null;
          const accession = cleanDoi || (item.id ? `figshare:${item.id}` : null);
          const desc = typeof item.description === "string"
            ? item.description.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim().slice(0, 360)
            : null;
          const taxon = detectTaxonGroup(`${title}\n${desc ?? ""}`);
          const pubDate = item.published_date ? new Date(item.published_date) : null;
          const validPub = pubDate && Number.isFinite(pubDate.getTime()) ? pubDate : null;
          const id = makeResourceId("figshare-api", "Figshare", accession || url);
          await sql`
            INSERT INTO evobio_data_resources (
              id, article_id, accession, repository, resource_type, title,
              taxon_group, url, summary, relevance_note, published_at, updated_at
            )
            VALUES (
              ${id}, ${null}, ${accession}, 'Figshare', 'code_and_data',
              ${title.slice(0, 300)}, ${taxon}, ${url}, ${desc || null},
              ${item.defined_type_name ? `Figshare · ${item.defined_type_name}` : "Figshare 公共数据同步"},
              ${validPub}, now()
            )
            ON CONFLICT (id) DO UPDATE SET
              title = EXCLUDED.title,
              url = EXCLUDED.url,
              summary = COALESCE(EXCLUDED.summary, evobio_data_resources.summary),
              taxon_group = EXCLUDED.taxon_group,
              published_at = COALESCE(EXCLUDED.published_at, evobio_data_resources.published_at),
              updated_at = now()`;
          fromApi++;
        }
      }
    } else {
      apiError = `Figshare API HTTP ${res.status}`;
    }
  } catch (err) {
    apiError = err instanceof Error ? err.message.slice(0, 140) : String(err);
  }

  const tr = await translatePendingDatasetTitles(25).catch(() => ({ translated: 0 }));

  return {
    ok: true,
    rescannedArticles: localRows.length,
    fromLocal,
    fromApi,
    translated: tr.translated,
    apiError,
  };
}
