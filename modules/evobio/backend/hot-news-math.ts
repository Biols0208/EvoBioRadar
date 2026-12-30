// Pure, zero-DB RSS/Atom parser, GBK/UTF-8 decoder, and simple keyword filter for EvoBioRadar /hot.
// Zero LLM tokens: only deterministic domain keyword matching and noise exclusion.
import { extractImageUrlFromRssBlock } from "./media-extract.ts";

export type HotFeedLang = "zh" | "en";
export type HotFeedFilterMode = "keyword" | "light" | "all";

export interface HotFeedSpec {
  id: string;
  name: string;
  url: string;
  lang: HotFeedLang;
  filterMode: HotFeedFilterMode;
  isCustom?: boolean;
}

export interface ParsedHotItem {
  title: string;
  url: string;
  summary: string | null;
  publishedAt: string;
  imageUrl: string | null;
}

export const DEFAULT_HOT_FEEDS: readonly HotFeedSpec[] = [
  {
    id: "sciencenet-life-paper",
    name: "科学网论文 · 生命科学",
    url: "https://www.sciencenet.cn/xml/paper.aspx?di=2",
    lang: "zh",
    filterMode: "light",
  },
  {
    id: "sciencenet-news",
    name: "科学网 · 科技头条",
    url: "https://www.sciencenet.cn/xml/news-0.aspx?news=0",
    lang: "zh",
    filterMode: "keyword",
  },
  {
    id: "nature-news",
    name: "Nature · News & Briefing",
    url: "https://www.nature.com/nature.rss",
    lang: "en",
    filterMode: "keyword",
  },
  {
    id: "physorg-evolution",
    name: "Phys.org · Evolution",
    url: "https://phys.org/rss-feed/biology-news/evolution/",
    lang: "en",
    filterMode: "light",
  },
  {
    id: "sciencedaily-evolution",
    name: "ScienceDaily · Evolution",
    url: "https://www.sciencedaily.com/rss/fossils_ruins/evolution.xml",
    lang: "en",
    filterMode: "light",
  },
  {
    id: "sciencedaily-genetics",
    name: "ScienceDaily · Genetics",
    url: "https://www.sciencedaily.com/rss/plants_animals/genetics.xml",
    lang: "en",
    filterMode: "light",
  },
  {
    id: "sciencedaily-marine",
    name: "ScienceDaily · Marine Biology",
    url: "https://www.sciencedaily.com/rss/plants_animals/marine_biology.xml",
    lang: "en",
    filterMode: "keyword",
  },
  {
    id: "physorg-genetics",
    name: "Phys.org · Genetics",
    url: "https://phys.org/rss-feed/biology-news/genetics/",
    lang: "en",
    filterMode: "light",
  },
  {
    id: "quanta-biology",
    name: "Quanta Magazine · Biology",
    url: "https://www.quantamagazine.org/biology/feed/",
    lang: "en",
    filterMode: "light",
  },
  {
    id: "hengli-blog",
    name: "Heng Li's Blog",
    url: "https://lh3.github.io/feed.xml",
    lang: "en",
    filterMode: "all",
  },
  {
    id: "molecular-ecologist",
    name: "The Molecular Ecologist",
    url: "https://www.molecularecologist.com/feed/",
    lang: "en",
    filterMode: "light",
  },
  {
    id: "nfcore-blog",
    name: "nf-core Blog",
    url: "https://nf-co.re/blog/rss.xml",
    lang: "en",
    filterMode: "all",
  },
  {
    id: "davetang-blog",
    name: "Dave Tang's Blog",
    url: "https://davetang.org/muse/feed/",
    lang: "en",
    filterMode: "all",
  },
];

const KEYWORD_GROUPS: ReadonlyArray<{ tag: string; words: readonly string[] }> = [
  {
    tag: "进化演化",
    words: ["进化", "演化", "物种", "化石", "自然选择", "适应", "系统发育", "起源", "灭绝", "evolution", "evolutionary", "phylogen", "speciation", "adaptation", "fossil", "darwin", "lineage"],
  },
  {
    tag: "基因组与遗传",
    words: ["基因组", "染色体", "遗传", "测序", "基因", "多倍体", "转座", "性染色体", "性别决定", "表观", "突变", "genome", "genomic", "chromosome", "genetics", "polyploid", "transposon", "sex chromosome", "sex determination", "sequencing", "epigenetic", "dna", "rna"],
  },
  {
    tag: "水产与鱼类",
    words: ["鱼类", "鱼", "鲑", "鳟", "鲤", "水产", "海洋生物", "硬骨鱼", "鲨", "养殖", "fish", "salmon", "salmonid", "trout", "carp", "teleost", "cichlid", "aquaculture", "marine", "zebrafish"],
  },
  {
    tag: "生信与AI生物",
    words: ["生物信息", "单细胞", "蛋白质", "结构预测", "基础模型", "算法", "生信", "bioinformatics", "single-cell", "protein", "alphafold", "pangenome", "crispr", "deep learning", "foundation model"],
  },
  {
    tag: "生命科学综合",
    words: ["细胞", "生命科学", "生物", "植物", "动物", "微生物", "生态", "免疫", "神经", "发育", "自然", "科学", "国自然", "biology", "ecology", "cell", "organism", "biodiversity", "wildlife", "plant", "animal", "microbe"],
  },
];

const NOISE_WORDS: readonly string[] = [
  "诚聘", "招聘", "招生", "学位授予仪式", "捐赠仪式", "会议通知", "征稿启事", "广告", "订阅", "博士后招聘", "岗位",
];

function slugifyFeedId(input: string): string {
  const cleaned = input.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 48);
  return cleaned || "feed";
}

function stableHashShort(str: string): string {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(36);
}

export function parseEnvHotFeeds(raw: string | undefined): HotFeedSpec[] {
  if (!raw || !raw.trim()) return [];
  const entries = raw.split(/[\n,]+/).map((s) => s.trim()).filter(Boolean);
  const out: HotFeedSpec[] = [];
  const seen = new Set<string>();
  for (const entry of entries) {
    const parts = entry.split("|").map((s) => s.trim());
    let name = "";
    let url = "";
    let lang: HotFeedLang = "zh";
    let filterMode: HotFeedFilterMode = "keyword";
    if (parts.length === 1) {
      url = parts[0]!;
    } else {
      name = parts[0]!;
      url = parts[1] ?? "";
      if (parts[2] === "en" || parts[2] === "zh") lang = parts[2];
      if (parts[3] === "all" || parts[3] === "light" || parts[3] === "keyword") filterMode = parts[3];
    }
    if (!/^https?:\/\/\S+$/i.test(url)) continue;
    if (seen.has(url)) continue;
    seen.add(url);
    if (!name) {
      try {
        name = new URL(url).hostname.replace(/^www\./, "");
      } catch {
        name = "自定义热点源";
      }
    }
    out.push({
      id: `env-${slugifyFeedId(name)}-${stableHashShort(url)}`,
      name: name.slice(0, 80),
      url,
      lang,
      filterMode,
      isCustom: true,
    });
  }
  return out;
}

export function decodeHtmlBytes(bytes: Uint8Array, contentType?: string | null): string {
  const head = new TextDecoder("latin1").decode(bytes.subarray(0, Math.min(2048, bytes.length)));
  const charsetMatch = /charset\s*=\s*["']?([A-Za-z0-9_-]+)/i.exec(contentType ?? "");
  const metaCharsetMatch = /<meta[^>]*charset\s*=\s*["']?([A-Za-z0-9_-]+)/i.exec(head);
  const xmlEncMatch = /encoding\s*=\s*["']([A-Za-z0-9_-]+)["']/i.exec(head);
  const declared = (charsetMatch?.[1] ?? metaCharsetMatch?.[1] ?? xmlEncMatch?.[1] ?? "utf-8").toLowerCase();
  if (declared.includes("gb")) {
    try {
      return new TextDecoder("gb18030").decode(bytes);
    } catch {
      return new TextDecoder("utf-8").decode(bytes);
    }
  }
  return new TextDecoder("utf-8").decode(bytes);
}

export function unwrapHotArticleUrl(rawUrl: string): string {
  try {
    const u = new URL(rawUrl);
    if (/scholar\.google\./i.test(u.hostname) && u.pathname.includes("/scholar_url")) {
      const target = u.searchParams.get("url");
      if (target && /^https?:\/\//i.test(target)) return target;
    }
  } catch {
    // Keep original URL on parse failure.
  }
  return rawUrl;
}

export function decodeXmlBytes(bytes: Uint8Array, contentType?: string | null): string {
  const head = new TextDecoder("latin1").decode(bytes.subarray(0, Math.min(256, bytes.length)));
  const charsetMatch = /charset\s*=\s*["']?([A-Za-z0-9_-]+)/i.exec(contentType ?? "");
  const xmlEncMatch = /encoding\s*=\s*["']([A-Za-z0-9_-]+)["']/i.exec(head);
  const declared = (charsetMatch?.[1] ?? xmlEncMatch?.[1] ?? "utf-8").toLowerCase();
  if (declared.includes("gb")) {
    try {
      return new TextDecoder("gb18030").decode(bytes);
    } catch {
      return new TextDecoder("utf-8").decode(bytes);
    }
  }
  return new TextDecoder("utf-8").decode(bytes);
}

function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#39;/g, "'")
    .replace(/&nbsp;/g, " ")
    .replace(/&#x([0-9a-f]+);/gi, (_m, hex: string) => {
      const code = Number.parseInt(hex, 16);
      return Number.isFinite(code) ? String.fromCodePoint(code) : "";
    })
    .replace(/&#(\d+);/g, (_m, dec: string) => {
      const code = Number.parseInt(dec, 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : "";
    })
    .replace(/&amp;/g, "&");
}

function unwrapCdata(raw: string): string {
  return raw.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1");
}

function stripTagsAndClean(raw: string, maxLen = 280): string {
  const text = decodeHtmlEntities(unwrapCdata(raw))
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (text.length <= maxLen) return text;
  return `${text.slice(0, maxLen - 1).trim()}…`;
}

function firstTagText(block: string, tagName: string): string {
  const re = new RegExp(`<${tagName}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${tagName}>`, "i");
  const m = re.exec(block);
  return m ? m[1]!.trim() : "";
}

function parseDateIso(raw: string): string {
  const cleaned = unwrapCdata(raw).trim();
  if (!cleaned) return new Date().toISOString();
  const ms = Date.parse(cleaned);
  if (Number.isFinite(ms)) return new Date(ms).toISOString();
  const normalized = cleaned.replace(/\//g, "-").replace(" ", "T");
  const ms2 = Date.parse(normalized);
  if (Number.isFinite(ms2)) return new Date(ms2).toISOString();
  return new Date().toISOString();
}

export function parseRssOrAtomXml(xml: string, limit = 30): ParsedHotItem[] {
  if (!xml || typeof xml !== "string") return [];
  const items: ParsedHotItem[] = [];
  const seenUrls = new Set<string>();

  const rssBlocks = [...xml.matchAll(/<item(?:\s[^>]*)?>([\s\S]*?)<\/item>/gi)].map((m) => m[1]!);
  const atomBlocks = rssBlocks.length === 0 ? [...xml.matchAll(/<entry(?:\s[^>]*)?>([\s\S]*?)<\/entry>/gi)].map((m) => m[1]!) : [];
  const blocks = rssBlocks.length > 0 ? rssBlocks : atomBlocks;

  for (const block of blocks) {
    const rawTitle = firstTagText(block, "title");
    const title = stripTagsAndClean(rawTitle, 200);
    if (!title) continue;

    let link = stripTagsAndClean(firstTagText(block, "link"), 600);
    if (!link) {
      const atomAltHref =
        /<link[^>]+rel=["']alternate["'][^>]+href=["']([^"']+)["'][^>]*\/?>/i.exec(block)
        || /<link[^>]+href=["']([^"']+)["'][^>]+rel=["']alternate["'][^>]*\/?>/i.exec(block);
      const atomHref = atomAltHref ?? /<link[^>]+href=["']([^"']+)["'][^>]*\/?>/i.exec(block);
      if (atomHref) link = decodeHtmlEntities(atomHref[1]!.trim());
    }
    if (!link || !/^https?:\/\//i.test(link)) {
      const guid = stripTagsAndClean(firstTagText(block, "guid"), 600);
      if (/^https?:\/\//i.test(guid)) link = guid;
    }
    if (!link || !/^https?:\/\//i.test(link)) continue;
    if (seenUrls.has(link)) continue;
    seenUrls.add(link);

    const rawDesc =
      firstTagText(block, "description")
      || firstTagText(block, "content:encoded")
      || firstTagText(block, "summary")
      || firstTagText(block, "content");
    const summary = rawDesc ? stripTagsAndClean(rawDesc, 260) : null;

    const rawDate =
      firstTagText(block, "pubDate")
      || firstTagText(block, "dc:date")
      || firstTagText(block, "published")
      || firstTagText(block, "updated");
    const publishedAt = parseDateIso(rawDate);
    const imageUrl = extractImageUrlFromRssBlock(block);

    items.push({ title, url: link, summary: summary && summary.length > 0 ? summary : null, publishedAt, imageUrl });
    if (items.length >= limit) break;
  }

  return items;
}

export function filterHotItem(input: {
  title: string;
  summary?: string | null;
  lang: HotFeedLang;
  filterMode: HotFeedFilterMode;
}): { keep: boolean; matchedTags: string[] } {
  const hay = `${input.title} ${input.summary ?? ""}`.toLowerCase();
  const matchedTags: string[] = [];
  for (const grp of KEYWORD_GROUPS) {
    if (grp.words.some((w) => hay.includes(w.toLowerCase()))) {
      matchedTags.push(grp.tag);
    }
  }
  const excluded = NOISE_WORDS.some((w) => hay.includes(w.toLowerCase()));

  if (input.filterMode === "all") {
    return { keep: true, matchedTags: matchedTags.length > 0 ? matchedTags.slice(0, 3) : ["综合"] };
  }
  if (input.filterMode === "light") {
    if (excluded) return { keep: false, matchedTags: [] };
    return { keep: true, matchedTags: matchedTags.length > 0 ? matchedTags.slice(0, 3) : ["生命科学"] };
  }
  return {
    keep: !excluded && matchedTags.length > 0,
    matchedTags: matchedTags.slice(0, 3),
  };
}

export function makeHotItemId(url: string): string {
  return `hot-${stableHashShort(url)}-${url.length.toString(36)}`;
}

export type HotFeedFormat = "rss" | "json_feed" | "sitemap" | "html" | "none";

export interface ParsedHotFeedResult {
  format: HotFeedFormat;
  items: ParsedHotItem[];
}

function normalizeUrlCandidate(raw: string, baseUrl: string): string | null {
  try {
    const resolved = new URL(decodeHtmlEntities(raw.trim()), baseUrl);
    if (!/^https?:$/i.test(resolved.protocol)) return null;
    resolved.hash = "";
    return resolved.href;
  } catch {
    return null;
  }
}

function extractIsoDateFromText(text: string): string | null {
  const isoMatch = /\b(20\d{2})[-/.](0?[1-9]|1[0-2])[-/.](0?[1-9]|[12]\d|3[01])\b/.exec(text);
  if (isoMatch) {
    const y = isoMatch[1]!;
    const m = isoMatch[2]!.padStart(2, "0");
    const d = isoMatch[3]!.padStart(2, "0");
    return parseDateIso(`${y}-${m}-${d}T00:00:00Z`);
  }
  const enMatch = /\b(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\s+(\d{1,2}),?\s+(20\d{2})\b/i.exec(text);
  if (enMatch) return parseDateIso(enMatch[0]);
  return null;
}

function titleFromUrlSlug(url: string): string {
  try {
    const parts = new URL(url).pathname.split("/").filter(Boolean);
    const last = (parts[parts.length - 1] ?? "").replace(/\.(html?|md|php)$/i, "");
    const decoded = decodeURIComponent(last).replace(/[-_]+/g, " ").trim();
    return decoded.length >= 3 ? decoded.slice(0, 180) : url;
  } catch {
    return url;
  }
}

function isLikelyStaticPostUrl(url: string, baseUrl: string): boolean {
  let u: URL;
  let base: URL;
  try {
    u = new URL(url);
    base = new URL(baseUrl);
  } catch {
    return false;
  }
  if (u.hostname !== base.hostname) return false;
  const p = u.pathname.toLowerCase();
  if (p === "/" || p === base.pathname.toLowerCase()) return false;
  if (/\.(css|js|json|xml|png|jpe?g|gif|webp|svg|ico|pdf|zip|gz|tar|woff2?|ttf|mp4|mp3)$/i.test(p)) return false;
  if (/^\/(tag|tags|category|categories|author|authors|page|pages|about|contact|search|archive|archives|history|feed|rss|atom|sitemap|login|register|signup|privacy|terms|links|friends|donate|sponsors?|docs?|wp-admin|wp-content)\/?($|\/)/i.test(p)) {
    // Allow deep article URLs like /posts/my-post/ or /archives/2026/foo, skip index/taxonomy pages
    if (!/\/(posts|blog|articles|archives)\/[^/]+/i.test(p) || /\/(page|tag|category)\//i.test(p)) {
      return false;
    }
  }
  const segs = p.split("/").filter(Boolean);
  if (segs.length === 0) return false;
  // Require either a dated path, a nested post path, or a substantive slug
  const hasDate = /\/20\d{2}\//.test(p);
  const last = segs[segs.length - 1] ?? "";
  return hasDate || segs.length >= 2 || last.length >= 10 || /[-_]/.test(last);
}

/**
 * Parse JSON Feed 1.0/1.1 objects (e.g. /feed.json).
 */
export function parseJsonFeed(text: string, limit = 30): ParsedHotItem[] {
  const trimmed = text.trim();
  if (!trimmed.startsWith("{")) return [];
  let data: Record<string, unknown>;
  try {
    data = JSON.parse(trimmed) as Record<string, unknown>;
  } catch {
    return [];
  }
  if (!Array.isArray(data.items)) return [];
  const items: ParsedHotItem[] = [];
  const seen = new Set<string>();
  for (const raw of data.items) {
    if (!raw || typeof raw !== "object") continue;
    const obj = raw as Record<string, unknown>;
    const rawUrl = typeof obj.url === "string" ? obj.url : typeof obj.external_url === "string" ? obj.external_url : typeof obj.id === "string" ? obj.id : "";
    if (!/^https?:\/\//i.test(rawUrl) || seen.has(rawUrl)) continue;
    const title = typeof obj.title === "string" ? stripTagsAndClean(obj.title, 200) : "";
    if (!title) continue;
    seen.add(rawUrl);
    const rawSummary =
      typeof obj.summary === "string"
        ? obj.summary
        : typeof obj.content_text === "string"
          ? obj.content_text
          : typeof obj.content_html === "string"
            ? obj.content_html
            : "";
    const summary = rawSummary ? stripTagsAndClean(rawSummary, 260) : null;
    const rawDate =
      typeof obj.date_published === "string"
        ? obj.date_published
        : typeof obj.date_modified === "string"
          ? obj.date_modified
          : "";
    const imageUrl = typeof obj.image === "string" && /^https?:\/\//i.test(obj.image) ? obj.image : null;
    items.push({
      title,
      url: rawUrl,
      summary: summary && summary.length > 0 ? summary : null,
      publishedAt: parseDateIso(rawDate),
      imageUrl,
    });
    if (items.length >= limit) break;
  }
  return items;
}

/**
 * Parse XML sitemap (<urlset>) entries as a fallback for static blogs without RSS.
 */
export function parseSitemapXml(xml: string, baseUrl: string, limit = 30): ParsedHotItem[] {
  if (!xml || !/<urlset\b/i.test(xml)) return [];
  const blocks = [...xml.matchAll(/<url(?:\s[^>]*)?>([\s\S]*?)<\/url>/gi)].map((m) => m[1]!);
  const candidates: ParsedHotItem[] = [];
  const seen = new Set<string>();
  for (const block of blocks) {
    const loc = stripTagsAndClean(firstTagText(block, "loc"), 600);
    if (!loc || !/^https?:\/\//i.test(loc) || seen.has(loc)) continue;
    if (!isLikelyStaticPostUrl(loc, baseUrl)) continue;
    seen.add(loc);
    const lastmod = firstTagText(block, "lastmod");
    candidates.push({
      title: titleFromUrlSlug(loc),
      url: loc,
      summary: null,
      publishedAt: parseDateIso(lastmod),
      imageUrl: null,
    });
  }
  candidates.sort((a, b) => Date.parse(b.publishedAt) - Date.parse(a.publishedAt));
  return candidates.slice(0, limit);
}

/**
 * Extract post list from static HTML blog homepages / archive pages (e.g. https://bioinformls.com/).
 */
export function parseHtmlBlogPosts(html: string, pageUrl: string, limit = 30): ParsedHotItem[] {
  if (!html || typeof html !== "string") return [];
  const cleaned = html
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<(script|style|noscript|svg|template)\b[\s\S]*?<\/\1>/gi, " ")
    .replace(/<(nav|header|footer|aside|form)\b[\s\S]*?<\/\1>/gi, " ");

  const items: ParsedHotItem[] = [];
  const seen = new Set<string>();
  const skipTitles = new Set(["首页", "关于", "归档", "标签", "分类", "搜索", "更多", "阅读全文", "查看全文", "上一页", "下一页", "home", "about", "archive", "archives", "tags", "categories", "read more", "next", "prev", "previous", "more", "contact", "history", "rss", "feed"]);

  const pushFromBlock = (block: string, fallbackScope: string) => {
    const anchorRe = /<a\b[^>]*href\s*=\s*["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi;
    let chosen: { url: string; title: string } | null = null;
    let m: RegExpExecArray | null;
    while ((m = anchorRe.exec(block))) {
      const href = normalizeUrlCandidate(m[1]!, pageUrl);
      if (!href || seen.has(href) || !isLikelyStaticPostUrl(href, pageUrl)) continue;
      const text = stripTagsAndClean(m[2]!, 200);
      if (text.length < 4 || skipTitles.has(text.toLowerCase())) continue;
      // Prefer heading links or the longest descriptive anchor
      const inHeading = /<h[1-4]\b/i.test(m[0]) || text.length >= (chosen?.title.length ?? 0);
      if (!chosen || inHeading) chosen = { url: href, title: text };
    }
    if (!chosen) return;
    seen.add(chosen.url);
    const timeMatch = /<time\b[^>]*datetime\s*=\s*["']([^"']+)["'][^>]*>/i.exec(block);
    const blockPlain = stripTagsAndClean(block, 600);
    const publishedAt =
      (timeMatch?.[1] ? parseDateIso(timeMatch[1]) : null)
      ?? extractIsoDateFromText(blockPlain)
      ?? extractIsoDateFromText(chosen.url)
      ?? extractIsoDateFromText(fallbackScope)
      ?? new Date().toISOString();
    const pMatch = /<p\b[^>]*>([\s\S]*?)<\/p>/i.exec(block);
    const pText = pMatch ? stripTagsAndClean(pMatch[1]!, 240) : null;
    const summary = pText && pText !== chosen.title && pText.length >= 12 ? pText : null;
    items.push({ title: chosen.title, url: chosen.url, summary, publishedAt, imageUrl: null });
  };

  // Pass 1: semantic <article> cards
  const articles = [...cleaned.matchAll(/<article\b[^>]*>([\s\S]*?)<\/article>/gi)].map((m) => m[1]!);
  for (const art of articles) {
    pushFromBlock(art, "");
    if (items.length >= limit) return items;
  }

  // Pass 2: <main> or full cleaned body list / archive items (handles minimalist static blogs & /history/)
  if (items.length === 0) {
    const mainMatch = /<main\b[^>]*>([\s\S]*?)<\/main>/i.exec(cleaned);
    const scope = mainMatch?.[1] ?? cleaned;
    const rowRe = /<(li|tr|div)\b[^>]*>([\s\S]*?)<\/\1>/gi;
    const anchorRe = /<a\b[^>]*href\s*=\s*["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi;
    let rm: RegExpExecArray | null;
    while ((rm = rowRe.exec(scope)) && items.length < limit) {
      const inner = rm[2]!;
      // Only treat compact containers (avoid huge wrapper <div>s swallowing the whole page)
      if (inner.length > 1200 || !/<a\b/i.test(inner)) continue;
      if (/<(div|li|article)\b/i.test(inner) && rm[1]!.toLowerCase() === "div") continue;
      pushFromBlock(inner, "");
    }
    if (items.length === 0) {
      let am: RegExpExecArray | null;
      while ((am = anchorRe.exec(scope)) && items.length < limit) {
        const href = normalizeUrlCandidate(am[1]!, pageUrl);
        if (!href || seen.has(href) || !isLikelyStaticPostUrl(href, pageUrl)) continue;
        const title = stripTagsAndClean(am[2]!, 200);
        if (title.length < 6 || skipTitles.has(title.toLowerCase())) continue;
        seen.add(href);
        const contextSlice = scope.slice(Math.max(0, am.index - 80), Math.min(scope.length, am.index + am[0].length + 120));
        const publishedAt =
          extractIsoDateFromText(stripTagsAndClean(contextSlice, 300))
          ?? extractIsoDateFromText(href)
          ?? new Date().toISOString();
        items.push({ title, url: href, summary: null, publishedAt, imageUrl: null });
      }
    }
  }

  return items;
}

/**
 * Unified parser supporting RSS/Atom, JSON Feed, XML Sitemap, and static HTML blog pages.
 */
export function parseAnyHotFeed(
  bodyText: string,
  sourceUrl: string,
  contentType?: string | null,
  limit = 35,
): ParsedHotFeedResult {
  const ct = (contentType ?? "").toLowerCase();
  const rssItems = parseRssOrAtomXml(bodyText, limit);
  if (rssItems.length > 0) return { format: "rss", items: rssItems };

  if (ct.includes("json") || bodyText.trimStart().startsWith("{")) {
    const jsonItems = parseJsonFeed(bodyText, limit);
    if (jsonItems.length > 0) return { format: "json_feed", items: jsonItems };
  }

  if (/<urlset\b/i.test(bodyText)) {
    const sitemapItems = parseSitemapXml(bodyText, sourceUrl, limit);
    if (sitemapItems.length > 0) return { format: "sitemap", items: sitemapItems };
  }

  if (ct.includes("html") || /<html\b|<article\b|<main\b|<a\b/i.test(bodyText)) {
    const htmlItems = parseHtmlBlogPosts(bodyText, sourceUrl, limit);
    if (htmlItems.length > 0) return { format: "html", items: htmlItems };
  }

  return { format: "none", items: [] };
}

/**
 * Auto-discover RSS/Atom/JSON/Sitemap feed URLs from a blog homepage HTML (e.g. https://davetang.org/muse/
 * or https://bioinformls.com/) plus standard WordPress / Hugo / Jekyll / Hexo fallback paths.
 */
export function discoverRssFeedUrlsFromHtml(html: string, pageUrl: string): string[] {
  const found: string[] = [];
  const seen = new Set<string>();
  const add = (candidate: string) => {
    const resolved = normalizeUrlCandidate(candidate, pageUrl);
    if (!resolved || seen.has(resolved)) return;
    if (/\/comments\/feed\/?$/i.test(resolved)) return;
    seen.add(resolved);
    found.push(resolved);
  };

  const linkRe = /<link\b[^>]*>/gi;
  let m: RegExpExecArray | null;
  while ((m = linkRe.exec(html))) {
    const tag = m[0];
    if (!/\brel\s*=\s*["'][^"']*alternate[^"']*["']/i.test(tag)) continue;
    if (!/\btype\s*=\s*["'](?:application\/(?:rss|atom|feed)\+xml|application\/(?:feed\+)?json|text\/xml)["']/i.test(tag)) continue;
    const hrefM = /\bhref\s*=\s*["']([^"']+)["']/i.exec(tag);
    if (hrefM?.[1]) add(hrefM[1]);
  }

  // Also scan <a> links mentioning feed/rss/atom/index.xml
  const aRe = /<a\b[^>]*href\s*=\s*["']([^"']*(?:rss|atom|feed|index\.xml|sitemap\.xml)[^"']*)["'][^>]*>/gi;
  let am: RegExpExecArray | null;
  while ((am = aRe.exec(html)) && found.length < 10) {
    if (am[1]) add(am[1]);
  }

  try {
    const base = new URL(pageUrl);
    const trimmedPath = base.pathname.replace(/\/+$/, "");
    const prefixes = trimmedPath ? [`${base.origin}${trimmedPath}`, base.origin] : [base.origin];
    const suffixes = ["/feed/", "/rss/", "/rss.xml", "/atom.xml", "/feed.xml", "/index.xml", "/feed.json", "/sitemap.xml"];
    for (const p of prefixes) {
      for (const s of suffixes) add(`${p}${s}`);
    }
  } catch {
    // Ignore invalid pageUrl.
  }

  return found.slice(0, 12);
}
