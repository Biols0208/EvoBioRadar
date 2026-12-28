// Pure, zero-DB parsers for EvoBioRadar V9.9 /clips:
// WeChat OA articles (URL canonicalization, batch chat-log extraction, HTML -> Markdown),
// AI chat links/transcripts, and Markdown documents with YAML frontmatter.
import { createHash } from "node:crypto";
import type { ClipCategory, ClipKind } from "../shared/types.ts";

export const CLIP_CATEGORY_KEYS: readonly ClipCategory[] = [
  "paper_reading",
  "evobio_genomics",
  "bioinfo_methods",
  "ai_coding",
  "grant_writing",
  "cross_science",
  "general",
];

export const CLIP_CATEGORY_META: Record<ClipCategory, { label: string; shortLabel: string }> = {
  paper_reading: { label: "文献解读", shortLabel: "文献解读" },
  evobio_genomics: { label: "进化与基因组", shortLabel: "进化基因组" },
  bioinfo_methods: { label: "生信与生统方法", shortLabel: "生信方法" },
  ai_coding: { label: "AI 与编程工具", shortLabel: "AI/编程" },
  grant_writing: { label: "科研写作与基金", shortLabel: "写作/基金" },
  cross_science: { label: "跨学科与科普", shortLabel: "跨学科" },
  general: { label: "通用与生活杂记", shortLabel: "通用杂记" },
};

export function normalizeClipCategory(raw?: string | null): ClipCategory | null {
  if (!raw) return null;
  const s = raw.trim();
  return (CLIP_CATEGORY_KEYS as readonly string[]).includes(s) ? (s as ClipCategory) : null;
}

export function normalizeClipCategories(raw: unknown): ClipCategory[] {
  const arr = Array.isArray(raw)
    ? raw
    : typeof raw === "string"
      ? raw.split(/[,，;\s]+/)
      : [];
  const out: ClipCategory[] = [];
  for (const it of arr) {
    if (typeof it !== "string") continue;
    const norm = normalizeClipCategory(it);
    if (norm && !out.includes(norm)) out.push(norm);
    if (out.length >= 3) break;
  }
  const nonGeneral = out.filter((c) => c !== "general");
  if (nonGeneral.length > 0) return nonGeneral;
  return out.length > 0 ? ["general"] : [];
}

const CLIP_CAT_RULES: Record<Exclude<ClipCategory, "general">, RegExp[]> = {
  paper_reading: [
    /文献解读|论文解读|精读|顶刊|最新研究|研究团队|团队揭示|研究揭示|研究发现|在线发表|发表于|论文发表|文章发表|亮点解读|导读|综述|点评|通讯作者|第一作者|一作|共同一作|研究成果|科研成果|重大突破|研究进展|最新进展|系统解析|绘[制了].*图谱|研究论文|论文速递|前沿追踪|新机制|新发现|封面文章|背靠背|期刊论文|预印本|文献笔记|读文献/gi,
    /(?:^|[^a-z])(?:nature|science|cell|pnas|mbe|gbe|elife|biorxiv|medrxiv|arxiv|genome\s+biology|genome\s+research|molecular\s+biology|current\s+biology|plos|bmc|communications|advances|doi|abstract|fig\.?|figure|et\s+al\.?|paper|manuscript|preprint|findings)(?:$|[^a-z])/gi,
  ],
  evobio_genomics: [
    /进化|演化|基因组|基因家族|全基因组|基因复制|片段复制|多倍体|倍性|性染色体|性别决定|性别系统|性别分化|性逆转|转座子|转座元件|重复序列|共线性|比较基因组|群体遗传|群体基因组|适应性|渐渗|杂交|物种形成|驯化|人工选择|自然选择|系统发育|演化树|发育调控|单细胞|空间转录组|表观遗传|甲基化|三维基因组|染色质|增强子|启动子|顺式调控|鱼类|鲑科|鲤科|半滑舌鳎|水产|养殖|鸟类|哺乳动物|脊椎动物|无脊椎|古基因组|化石|遗传漂变|基因流|结构变异|倒位|超基因|染色体|端粒|着丝粒|线粒体|叶绿体/gi,
    /(?:^|[^a-z])(?:evolution|evolutionary|genom(?:e|es|ic|ics)|wgd|polyploid|ohnolog|rediploidiz|lore|aore|sex\s+chromosom|sex\s+determin|transpos(?:on|able)|synteny|comparative|population|introgression|speciation|domestication|phylogen|evo-?devo|scrna|scatac|atac-?seq|rna-?seq|methylation|chromatin|enhancer|cis-?regulat|salmonid|teleost|fish|aquaculture|supergene|inversion|pangenome|t2t)(?:$|[^a-z])/gi,
  ],
  bioinfo_methods: [
    /生信|生物信息|生统|生物统计|统计分析|统计模型|统计检验|序列比对|多序列比对|基因组比对|基因组组装|从头组装|单倍型组装|染色体组装|染色体挂载|补洞|基因注释|基因组注释|功能注释|基因预测|结构预测|生信流程|分析流程|分析管线|测序|三代测序|二代测序|长读长|短读长|高通量|重测序|转录组|代谢组|蛋白组|宏基因组|数据可视化|可视化绘图|科研绘图|生信绘图|热图|散点图|曼哈顿图?|火山图|韦恩图|箱线图|比对算法|组装算法|计算算法|生信软件|分析软件|开源软件|生信工具|分析工具|生信脚本|分析脚本|R包|Python包|生信包|开源代码|分析代码|生信教程|分析教程|绘图教程|生信实战|分析实战|代码实战|手把手教你|生信笔记|生信干货|参数调优|软件参数|报错排查|环境配置|软件安装|生信分析|数据分析|差异表达|差异分析|富集分析|共表达|网络分析|降维|聚类|伪时序|细胞通讯|生存分析|孟德尔|关联分析|变异检测|单倍型|基因分型|分箱|数据挖掘|基准测试|软件对比|方法对比|工具对比|性能对比/gi,
    /(?:^|[^a-z])(?:bioinformatic|biostat|hifiasm|verkko|flye|haphic|yahs|minimap2?|minigraph|pggb|cactus|syri|hite|edta|bcftools|samtools|gatk|plink|iq-?tree|hyphy|orthofinder|genespace|paml|astral|beast|revbayes|dsuite|slim|msprime|tsinfer|angsd|pixy|seurat|scanpy|scvi|archr|signac|monocle|bioconductor|bioconda|nf-?core|nextflow|snakemake|conda|mamba|docker|singularity|apptainer|vcf|bcf|bam|cram|gff|gtf|fasta|fastq|paf|gfa|bedtools|hi-?c|t2t|pangenome|assembly|scaffold|pipeline|ggplot2?|deseq2|edger|clusterprofiler|r\s*语言|r\s*包|perl|awk|sed)(?:$|[^a-z])/gi,
  ],
  ai_coding: [
    /大模型|人工智能|机器学习|深度学习|神经网络|智能体|工作流|自动化|提示词|AI对话|对话记录|编程|前端开发|后端开发|代码开发|数据库|部署|服务器|集群|超算|linux|终端|命令行|开发插件|AI插件|效率工具|AI工具|编程工具|知识库|本地部署|开源模型|算力|显卡|gpu|调优|软件架构|API接口|快捷键|快捷指令|机器人|爬虫|自动同步|自动化脚本|Shell脚本|Python脚本/gi,
    /(?:^|[^a-z])(?:ai|llm|gpt|chatgpt|openai|claude|gemini|deepseek|qwen|llama|agent|mcp|rag|prompt|transformer|embedding|python|rust|typescript|javascript|node\.?js|react|vue|bash|shell|zsh|git|github|docker|compose|postgres|sqlite|api|cli|vscode|cursor|obsidian|notion|tailscale|clash|proxy|ssh|rsync|colab|jupyter|pytorch|tensorflow|huggingface)(?:$|[^a-z])/gi,
  ],
  grant_writing: [
    /国自然|国家自然科学基金|自然基金|青基|青年基金|面上项目|重点项目|杰青|优青|省自然|基金申请|基金申报|项目申报|基金评审|标书|申报书|立项依据|科学问题|研究假说|研究内容|研究目标|技术路线|创新点|研究基础|结题|中期考核|答辩|函评|会评|审稿|投稿|投稿经验|返修|修回|回复信|审稿意见|拒稿|论文接收|论文写作|学术写作|写作模板|写作技巧|论文润色|降重|论文摘要|论文引言|参考文献|文献综述|科研绘[图制]|科研组图|科研配色|科研排版|论文排版|组会汇报|学术汇报|开题|博士|博后|导师|研究生|科研干货|学术规范|课题组|实验室|文献管理|文献阅读/gi,
    /(?:^|[^a-z])(?:nsfc|grant|proposal|funding|manuscript|academic\s+writing|peer\s+review|rebuttal|response\s+letter|cover\s+letter|submission|bibtex|ris|zotero|endnote|overleaf|latex|prism|illustrator|biorender)(?:$|[^a-z])/gi,
  ],
  cross_science: [
    /生命科学|医学|临床|癌症|肿瘤|免疫|神经|脑科学|生态|气候|生态环境|农业|作物|水稻|小麦|玉米|微生物|肠道菌群|病毒|细菌|蛋白质|结构生物|合成生物|药物|靶点|疫苗|基因编辑|crispr|科普|科学史|诺奖|院士|学术奖项|科研新闻|学术动态|科学评论|学术讲座|学术会议|科研招聘/gi,
    /(?:^|[^a-z])(?:neuroscience|immunolog|cancer|tumor|microbiome|ecology|climate|crop|protein|alphafold|crispr|synthetic|medical|clinical|quanta|physics|chemistry|psychology|podcast|seminar)(?:$|[^a-z])/gi,
  ],
};

function countMatches(text: string, regexes: readonly RegExp[]): number {
  let total = 0;
  for (const re of regexes) {
    re.lastIndex = 0;
    const m = text.match(re);
    if (m) total += Math.min(m.length, 12);
  }
  return total;
}

/** Pure zero-Token multi-label classifier returning 1–3 relevant categories (falls back to ["general"] only if nothing matches). */
export function classifyClipCategories(input: {
  title?: string | null;
  sourceName?: string | null;
  summary?: string | null;
  contentMd?: string | null;
  tags?: readonly string[] | null;
  url?: string | null;
}): ClipCategory[] {
  const highWeight = [
    input.title ?? "",
    (input.tags ?? []).join(" "),
    input.sourceName ?? "",
  ].join(" ");
  const bodyWeight = [
    input.summary ?? "",
    (input.contentMd ?? "").slice(0, 3000),
    input.url ?? "",
  ].join(" ");

  const order: Array<Exclude<ClipCategory, "general">> = [
    "paper_reading",
    "evobio_genomics",
    "bioinfo_methods",
    "grant_writing",
    "ai_coding",
    "cross_science",
  ];

  const scored: Array<{ cat: ClipCategory; score: number }> = [];
  for (const cat of order) {
    const score = countMatches(highWeight, CLIP_CAT_RULES[cat]) * 3 + countMatches(bodyWeight, CLIP_CAT_RULES[cat]);
    if (score >= 2) scored.push({ cat, score });
  }
  if (scored.length === 0) return ["general"];
  scored.sort((a, b) => b.score - a.score);
  const topScore = scored[0]!.score;
  const picked = scored.filter((s, idx) => idx === 0 || s.score >= Math.max(3, Math.floor(topScore * 0.25))).slice(0, 3);
  return picked.map((s) => s.cat);
}

/** Compatibility single-label helper returning the primary category. */
export function classifyClipCategory(input: {
  title?: string | null;
  sourceName?: string | null;
  summary?: string | null;
  contentMd?: string | null;
  tags?: readonly string[] | null;
  url?: string | null;
}): ClipCategory {
  return classifyClipCategories(input)[0]!;
}

const WECHAT_DROP_PARAMS = new Set([
  "chksm",
  "scene",
  "mpshare",
  "srcid",
  "sharer_shareinfo",
  "sharer_shareinfo_first",
  "poc_token",
  "exportkey",
  "pass_ticket",
  "wx_header",
  "from",
  "isappinstalled",
  "clicktime",
  "enterid",
  "sessionid",
  "ascene",
  "devicetype",
  "lang",
  "version",
  "nettype",
  "abtest_cookie",
  "subscene",
  "forceh5",
  "wx_fmt",
]);

const AI_CHAT_HOST_RE = /\b(?:chatgpt\.com|chat\.openai\.com|claude\.ai|gemini\.google\.com|poe\.com|perplexity\.ai|kimi\.moonshot\.cn|chat\.deepseek\.com|doubao\.com|tongyi\.aliyun\.com)\b/i;

function decodeEntities(raw: string): string {
  return raw
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, "\"")
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&nbsp;/gi, " ")
    .replace(/&#(\d+);/g, (_, dec) => {
      const code = Number(dec);
      return Number.isFinite(code) && code > 0 && code < 0x110000 ? String.fromCodePoint(code) : "";
    })
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => {
      const code = parseInt(hex, 16);
      return Number.isFinite(code) && code > 0 && code < 0x110000 ? String.fromCodePoint(code) : "";
    });
}

function unescapeJsString(raw: string): string {
  return decodeEntities(raw)
    .replace(/\\x26amp;/gi, "&")
    .replace(/\\x26/gi, "&")
    .replace(/\\x3c/gi, "<")
    .replace(/\\x3e/gi, ">")
    .replace(/\\x22/gi, "\"")
    .replace(/\\x27/gi, "'")
    .replace(/\\\//g, "/")
    .replace(/\\n/g, "\n")
    .trim();
}

export function normalizeClipKind(raw?: string | null, url?: string | null): ClipKind {
  if (raw === "wechat" || raw === "ai_chat" || raw === "markdown" || raw === "web") return raw;
  const u = (url ?? "").trim();
  if (/mp\.weixin\.qq\.com/i.test(u)) return "wechat";
  if (AI_CHAT_HOST_RE.test(u)) return "ai_chat";
  return u ? "web" : "markdown";
}

export function normalizeClipTags(raw: unknown): string[] {
  const arr = Array.isArray(raw)
    ? raw
    : typeof raw === "string"
      ? raw.split(/[,，;\n]/)
      : [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of arr) {
    if (typeof item !== "string") continue;
    const clean = item.trim().replace(/^#+/, "").slice(0, 32);
    const key = clean.toLowerCase();
    if (!clean || seen.has(key)) continue;
    seen.add(key);
    out.push(clean);
    if (out.length >= 12) break;
  }
  return out;
}

export function makeClipId(kind: ClipKind, seed: string): string {
  const hash = createHash("sha256").update(`${kind}:${seed}`).digest("hex").slice(0, 14);
  return `clip-${kind}-${hash}`;
}

export function canonicalizeWechatUrl(rawUrl: string): string | null {
  const cleaned = rawUrl
    .trim()
    .replace(/\\\//g, "/")
    .replace(/&amp;/gi, "&")
    .replace(/[),.;'"<>\]】）]+$/g, "");
  let parsed: URL;
  try {
    parsed = new URL(cleaned);
  } catch {
    return null;
  }
  if (!/^mp\.weixin\.qq\.com$/i.test(parsed.hostname)) return null;
  if (!parsed.pathname.startsWith("/s")) return null;
  parsed.protocol = "https:";
  parsed.hash = "";

  if (/^\/s\/[A-Za-z0-9_-]{8,}/.test(parsed.pathname)) {
    // Short canonical link like https://mp.weixin.qq.com/s/AbCdEf...
    return `https://mp.weixin.qq.com${parsed.pathname}`;
  }

  // Long link: keep essential identity params only (__biz, mid, idx, sn) sorted stably
  const keep = new URLSearchParams();
  const order = ["__biz", "mid", "idx", "sn"];
  for (const k of order) {
    const v = parsed.searchParams.get(k);
    if (v) keep.set(k, v);
  }
  if (!keep.get("__biz") || !keep.get("mid")) {
    for (const [k, v] of parsed.searchParams.entries()) {
      if (!WECHAT_DROP_PARAMS.has(k.toLowerCase()) && !keep.has(k)) {
        keep.set(k, v);
      }
    }
  }
  const qs = keep.toString();
  return `https://mp.weixin.qq.com${parsed.pathname}${qs ? `?${qs}` : ""}`;
}

export function extractWechatLinksFromText(
  rawText: string,
  maxLinks = 200,
): Array<{ url: string; hintTitle: string | null }> {
  const text = rawText.replace(/\\\//g, "/").replace(/&amp;/gi, "&");
  const seen = new Set<string>();
  const out: Array<{ url: string; hintTitle: string | null }> = [];

  const pushCandidate = (rawUrl: string, hint: string | null) => {
    if (out.length >= maxLinks) return;
    const canon = canonicalizeWechatUrl(rawUrl);
    if (!canon || seen.has(canon)) return;
    seen.add(canon);
    const cleanHint = hint
      ? decodeEntities(hint.replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim().slice(0, 140)
      : null;
    out.push({
      url: canon,
      hintTitle: cleanHint && cleanHint.length >= 2 && !/^https?:\/\//i.test(cleanHint) ? cleanHint : null,
    });
  };

  // 1) HTML anchors (e.g., exported chat logs in .html)
  const anchorRe = /<a[^>]+href=["'](https?:\/\/mp\.weixin\.qq\.com\/s[^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi;
  let am: RegExpExecArray | null;
  while ((am = anchorRe.exec(text))) {
    pushCandidate(am[1]!, am[2] ?? null);
  }

  // 2) Line-by-line scan to preserve nearby title hints in copy-pasted chat logs
  const lines = text.split(/\r?\n/);
  const urlRe = /https?:\/\/mp\.weixin\.qq\.com\/s[^\s"'<>\]）),;，；]+/gi;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    let m: RegExpExecArray | null;
    urlRe.lastIndex = 0;
    while ((m = urlRe.exec(line))) {
      const rawUrl = m[0];
      const before = line.slice(0, m.index).replace(/[-–—:：\s]+$/, "").trim();
      const bookMatch = /《([^》]{2,100})》/.exec(line);
      let hint: string | null = bookMatch?.[1] ?? null;
      if (!hint && before && !/^https?:\/\//i.test(before) && !/^\d{4}[-/]\d{1,2}[-/]\d{1,2}/.test(before)) {
        hint = before.replace(/^\[[^\]]+\]\s*/, "").replace(/^[A-Za-z0-9_\u4e00-\u9fff]{1,20}[:：]\s*/, "").trim();
      }
      if (!hint && i > 0) {
        const prev = lines[i - 1]!.trim();
        if (prev && !/https?:\/\//i.test(prev) && !/^\d{4}[-/]\d{1,2}[-/]\d{1,2}/.test(prev) && prev.length <= 100) {
          hint = prev.replace(/^\[链接\]\s*/, "").replace(/^《|》$/g, "").trim();
        }
      }
      pushCandidate(rawUrl, hint);
    }
  }

  return out;
}

export function extractFirstUrlFromText(rawText: string): { url: string | null; hintTitle: string | null } {
  const normalized = rawText.replace(/\\\//g, "/").replace(/&amp;/gi, "&").trim();
  const m = /(https?:\/\/[^\s"'<>\]）),;，；]+)/i.exec(normalized);
  if (!m) return { url: null, hintTitle: null };
  const url = canonicalizeWechatUrl(m[1]!) ?? m[1]!.replace(/[),.;'"<>\]】）]+$/g, "");
  const withoutUrl = normalized.replace(m[1]!, "").replace(/\s+/g, " ").trim();
  const book = /《([^》]{2,120})》/.exec(withoutUrl);
  const hintTitle = book?.[1] ?? (withoutUrl.length >= 2 && withoutUrl.length <= 160 ? withoutUrl.replace(/^[-–—:：|·\s]+|[-–—:：|·\s]+$/g, "") : null);
  return { url, hintTitle: hintTitle || null };
}

function htmlFragmentToMarkdown(html: string): string {
  let s = html
    .replace(/<script[\s\S]*?<\/script>/gi, "")
    .replace(/<style[\s\S]*?<\/style>/gi, "")
    .replace(/<!--[\s\S]*?-->/g, "");

  // Preserve code blocks first
  s = s.replace(/<pre[^>]*>([\s\S]*?)<\/pre>/gi, (_, inner) => {
    const code = decodeEntities(String(inner).replace(/<br\s*\/?>/gi, "\n").replace(/<[^>]+>/g, ""));
    return `\n\n\`\`\`\n${code.trim()}\n\`\`\`\n\n`;
  });
  s = s.replace(/<code[^>]*>([\s\S]*?)<\/code>/gi, (_, inner) => {
    return `\`${decodeEntities(String(inner).replace(/<[^>]+>/g, "")).trim()}\``;
  });
  // Images (WeChat uses data-src)
  s = s.replace(/<img[^>]+>/gi, (tag) => {
    const srcM = /(?:data-src|src)=["'](https?:\/\/[^"']+)["']/i.exec(tag);
    if (!srcM) return "";
    const altM = /alt=["']([^"']*)["']/i.exec(tag);
    const alt = altM ? decodeEntities(altM[1]!).trim() : "image";
    return `\n\n![${alt}](${decodeEntities(srcM[1]!)})\n\n`;
  });
  // Links
  s = s.replace(/<a[^>]+href=["'](https?:\/\/[^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi, (_, href, label) => {
    const text = decodeEntities(String(label).replace(/<[^>]+>/g, "")).trim();
    return text ? `[${text}](${decodeEntities(String(href))})` : decodeEntities(String(href));
  });
  // Headings, lists, blockquotes, paragraphs
  s = s.replace(/<h([1-4])[^>]*>([\s\S]*?)<\/h\1>/gi, (_, lvl, inner) => {
    const prefix = "#".repeat(Math.min(4, Math.max(1, Number(lvl))));
    return `\n\n${prefix} ${decodeEntities(String(inner).replace(/<[^>]+>/g, "")).trim()}\n\n`;
  });
  s = s.replace(/<blockquote[^>]*>([\s\S]*?)<\/blockquote>/gi, (_, inner) => {
    const txt = decodeEntities(String(inner).replace(/<br\s*\/?>/gi, "\n").replace(/<[^>]+>/g, "")).trim();
    return `\n\n> ${txt.replace(/\n+/g, "\n> ")}\n\n`;
  });
  s = s.replace(/<li[^>]*>([\s\S]*?)<\/li>/gi, (_, inner) => {
    const txt = decodeEntities(String(inner).replace(/<[^>]+>/g, "")).trim();
    return txt ? `\n- ${txt}` : "";
  });
  s = s.replace(/<br\s*\/?>/gi, "\n");
  s = s.replace(/<\/(?:p|div|section|tr|ul|ol)>/gi, "\n\n");
  s = s.replace(/<(?:strong|b)[^>]*>([\s\S]*?)<\/(?:strong|b)>/gi, (_, inner) => `**${String(inner).replace(/<[^>]+>/g, "").trim()}**`);
  s = s.replace(/<[^>]+>/g, "");
  s = decodeEntities(s);
  return s
    .replace(/\r/g, "")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim()
    .slice(0, 60_000);
}

function extractMetaContent(html: string, key: string): string | null {
  const esc = key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const re1 = new RegExp(`<meta[^>]+(?:property|name)=["']${esc}["'][^>]+content=["']([^"']*)["']`, "i");
  const re2 = new RegExp(`<meta[^>]+content=["']([^"']*)["'][^>]+(?:property|name)=["']${esc}["']`, "i");
  const m = re1.exec(html) ?? re2.exec(html);
  return m?.[1] ? decodeEntities(m[1]).trim() : null;
}

function extractJsVar(html: string, varName: string): string | null {
  const re = new RegExp(`var\\s+${varName}\\s*=\\s*(?:htmlDecode\\()?["']([^"']+)["']`, "i");
  const m = re.exec(html);
  return m?.[1] ? unescapeJsString(m[1]) : null;
}

function extractWechatBodyHtml(html: string): string | null {
  const marker = /<div[^>]+id=["']js_content["'][^>]*>/i.exec(html);
  if (!marker) return null;
  const start = marker.index + marker[0].length;
  const tail = html.slice(start, start + 260_000);
  // Stop at common WeChat footer markers or matching closing container
  const endMarkers = [
    /<script\b[^>]*>/i,
    /<div[^>]+id=["'](?:js_pc_qr_code|js_tags|content_bottom_area|js_toobar|js_panel_like_title)["']/i,
  ];
  let end = tail.length;
  for (const re of endMarkers) {
    const em = re.exec(tail);
    if (em && em.index < end) end = em.index;
  }
  const chunk = tail.slice(0, end).trim();
  return chunk.length > 0 ? chunk : null;
}

export interface ParsedWechatArticle {
  title: string | null;
  sourceName: string | null;
  author: string | null;
  publishedAt: string | null;
  summary: string | null;
  coverUrl: string | null;
  contentMd: string | null;
}

export function parseWechatArticleHtml(html: string, fallbackUrl = ""): ParsedWechatArticle {
  const titleTag = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1] ?? null;
  const activityName = /id=["']activity-name["'][^>]*>([\s\S]*?)<\/h1>/i.exec(html)?.[1] ?? null;
  const jsName = /id=["']js_name["'][^>]*>([\s\S]*?)<\/a>/i.exec(html)?.[1] ?? null;

  const title = (
    extractJsVar(html, "msg_title")
    || extractMetaContent(html, "og:title")
    || (activityName ? decodeEntities(activityName.replace(/<[^>]+>/g, "")).trim() : null)
    || (titleTag ? decodeEntities(titleTag).trim() : null)
  )?.replace(/\s+/g, " ").trim().slice(0, 220) || null;

  const sourceName = (
    extractJsVar(html, "nickname")
    || (jsName ? decodeEntities(jsName.replace(/<[^>]+>/g, "")).trim() : null)
    || extractMetaContent(html, "og:article:author")
    || (fallbackUrl.includes("mp.weixin.qq.com") ? "微信公众号" : null)
  )?.slice(0, 80) || null;

  const author = (
    extractJsVar(html, "author")
    || extractMetaContent(html, "author")
  )?.slice(0, 80) || null;

  let publishedAt: string | null = null;
  const ct = /var\s+ct\s*=\s*["']?(\d{10})["']?/.exec(html)?.[1]
    ?? /create_time\s*[:=]\s*["']?(\d{10})["']?/.exec(html)?.[1];
  if (ct) {
    const ms = Number(ct) * 1000;
    if (Number.isFinite(ms)) publishedAt = new Date(ms).toISOString().slice(0, 10);
  } else {
    const pt = /id=["']publish_time["'][^>]*>([^<]+)</i.exec(html)?.[1];
    if (pt && /\d{4}-\d{2}-\d{2}/.test(pt)) publishedAt = pt.match(/\d{4}-\d{2}-\d{2}/)![0]!;
  }

  const summary = (
    extractJsVar(html, "msg_desc")
    || extractMetaContent(html, "og:description")
    || extractMetaContent(html, "description")
  )?.replace(/\s+/g, " ").trim().slice(0, 400) || null;

  const coverUrl = (
    extractJsVar(html, "msg_cdn_url")
    || extractMetaContent(html, "og:image")
  ) || null;

  const bodyHtml = extractWechatBodyHtml(html);
  const contentMd = bodyHtml ? htmlFragmentToMarkdown(bodyHtml) : null;

  return {
    title,
    sourceName,
    author,
    publishedAt,
    summary: summary || (contentMd ? contentMd.replace(/!\[[^\]]*\]\([^)]+\)/g, "").replace(/[#>*`]/g, "").replace(/\s+/g, " ").trim().slice(0, 220) : null),
    coverUrl,
    contentMd: contentMd && contentMd.length >= 20 ? contentMd : null,
  };
}

export interface ParsedMarkdownClip {
  title: string;
  tags: string[];
  publishedAt: string | null;
  url: string | null;
  sourceName: string;
  author: string | null;
  summary: string | null;
  contentMd: string;
}

export function parseMarkdownDocument(rawText: string, filename?: string | null): ParsedMarkdownClip {
  let body = rawText.replace(/^\uFEFF/, "").replace(/\r\n/g, "\n");
  let fmTitle: string | null = null;
  let fmTags: string[] = [];
  let fmDate: string | null = null;
  let fmUrl: string | null = null;
  let fmSource: string | null = null;
  let fmAuthor: string | null = null;

  const fmMatch = /^---\n([\s\S]*?)\n---\n?/.exec(body);
  if (fmMatch) {
    const fmBlock = fmMatch[1]!;
    body = body.slice(fmMatch[0].length);
    for (const line of fmBlock.split("\n")) {
      const kv = /^([A-Za-z0-9_-]+)\s*:\s*(.*)$/.exec(line.trim());
      if (!kv) continue;
      const key = kv[1]!.toLowerCase();
      const val = kv[2]!.trim().replace(/^["']|["']$/g, "");
      if (!val) continue;
      if (key === "title") fmTitle = val;
      else if (key === "date" || key === "published" || key === "published_at") fmDate = val.slice(0, 10);
      else if (key === "url" || key === "source_url") fmUrl = val;
      else if (key === "source" || key === "source_name") fmSource = val;
      else if (key === "author") fmAuthor = val;
      else if (key === "tags") {
        const cleaned = val.replace(/^\[|\]$/g, "");
        fmTags = normalizeClipTags(cleaned.split(/[,，]/).map((s) => s.trim().replace(/^["']|["']$/g, "")));
      }
    }
  }

  const trimmedBody = body.trim();
  const h1 = /^#\s+(.+)$/m.exec(trimmedBody)?.[1]?.trim() ?? null;
  const baseName = filename ? filename.replace(/\.(?:md|markdown|txt)$/i, "").trim() : null;
  const title = (fmTitle || h1 || baseName || "未命名笔记").slice(0, 220);

  const plainSummary = trimmedBody
    .replace(/^#+\s+.+$/gm, "")
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/!\[[^\]]*\]\([^)]+\)/g, "")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/[>*_`~-]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 220);

  return {
    title,
    tags: fmTags,
    publishedAt: fmDate,
    url: fmUrl && /^https?:\/\//i.test(fmUrl) ? fmUrl : null,
    sourceName: fmSource || (filename ? "本地 Markdown" : "粘贴笔记"),
    author: fmAuthor,
    summary: plainSummary || null,
    contentMd: trimmedBody,
  };
}
