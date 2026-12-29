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

/**
 * Auto-discover RSS/Atom feed URLs from a blog homepage HTML (e.g. https://davetang.org/muse/)
 * plus standard WordPress / Hugo / Jekyll fallback paths.
 */
export function discoverRssFeedUrlsFromHtml(html: string, pageUrl: string): string[] {
  const found: string[] = [];
  const seen = new Set<string>();
  const add = (candidate: string) => {
    try {
      const resolved = new URL(candidate.trim(), pageUrl).href;
      if (!/^https?:\/\//i.test(resolved) || seen.has(resolved)) return;
      // Skip WordPress comments feeds in favor of primary post feeds
      if (/\/comments\/feed\/?$/i.test(resolved)) return;
      seen.add(resolved);
      found.push(resolved);
    } catch {
      // Ignore malformed hrefs.
    }
  };

  const linkRe = /<link\b[^>]*>/gi;
  let m: RegExpExecArray | null;
  while ((m = linkRe.exec(html))) {
    const tag = m[0];
    if (!/\brel\s*=\s*["'][^"']*alternate[^"']*["']/i.test(tag)) continue;
    if (!/\btype\s*=\s*["']application\/(?:rss|atom)\+xml["']/i.test(tag)) continue;
    const hrefM = /\bhref\s*=\s*["']([^"']+)["']/i.exec(tag);
    if (hrefM?.[1]) add(hrefM[1]);
  }

  try {
    const base = new URL(pageUrl);
    const trimmedPath = base.pathname.replace(/\/+$/, "");
    add(`${base.origin}${trimmedPath}/feed/`);
    add(`${base.origin}${trimmedPath}/rss.xml`);
    add(`${base.origin}${trimmedPath}/atom.xml`);
    add(`${base.origin}${trimmedPath}/feed.xml`);
  } catch {
    // Ignore invalid pageUrl.
  }

  return found;
}
