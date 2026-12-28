// Pure, SSR-safe BibTeX and Obsidian/Markdown citation formatters for EvoBioRadar.
// Zero Node or backend imports so both browser UI and server export endpoints share the exact same output.

export interface CitationInput {
  id: string;
  title: string;
  originalTitle?: string | null;
  summary?: string | null;
  reason?: string | null;
  sourceName?: string;
  journal?: string | null;
  author?: string | null;
  publishedAt?: string | null;
  url?: string | null;
  doi?: string | null;
  isPreprint?: boolean;
  versionStatus?: string | null;
  scientificScore?: number | null;
  relevanceScore?: number | null;
  strategy?: string | null;
  matchedTopics?: string[];
  repoUrls?: string[];
  dataResources?: Array<{ repository: string; accession: string | null; url: string }>;
  insights?: Record<string, unknown> | null;
  tags?: string[];
  note?: string | null;
}

const STOP_WORDS = new Set([
  "the", "and", "for", "from", "with", "that", "this", "into", "over", "under", "across",
  "using", "via", "towards", "toward", "study", "analysis", "insights", "evidence",
  "new", "novel", "role", "roles", "effect", "effects",
]);

const INSIGHT_FIELDS: Array<[string, string]> = [
  ["coreQuestion", "核心科学问题"],
  ["theoryBackground", "理论背景"],
  ["keyHypothesis", "关键假设"],
  ["studyDesign", "研究设计"],
  ["coreFindings", "核心发现"],
  ["innovation", "创新之处"],
  ["evidenceBoundary", "证据边界"],
  ["limitations", "潜在局限"],
  ["methodTransfer", "方法迁移"],
  ["openQuestions", "后续问题"],
];

function extractYear(publishedAt?: string | null): string {
  if (!publishedAt) return "nd";
  const m = /^(\d{4})/.exec(publishedAt.trim());
  return m ? m[1]! : "nd";
}

function escapeBibValue(raw: string): string {
  return raw
    .replace(/\r?\n+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/\\/g, "\\textbackslash{}")
    .replace(/([&%$#_])/g, "\\$1");
}

function escapeYamlString(raw: string): string {
  return JSON.stringify(raw.replace(/\r?\n+/g, " ").trim());
}

function cleanAsciiToken(raw: string): string {
  return raw.toLowerCase().replace(/[^a-z0-9]/g, "");
}

export function makeCiteKey(input: CitationInput): string {
  const year = extractYear(input.publishedAt);
  let lead = "evobio";
  if (input.author && input.author.trim()) {
    const firstAuthor = input.author.split(/[;,]| and /i)[0]?.trim() ?? "";
    const words = firstAuthor.split(/\s+/).filter(Boolean);
    const candidate = cleanAsciiToken(words[0] ?? "");
    const lastWord = cleanAsciiToken(words[words.length - 1] ?? "");
    // Handle "Surname Initials" (PubMed) vs "First Surname"
    const picked = words.length >= 2 && lastWord.length <= 2 ? candidate : (lastWord || candidate);
    if (picked.length >= 2) lead = picked.slice(0, 18);
  }
  const titleSrc = (input.originalTitle || input.title || "").trim();
  const titleWords = titleSrc
    .split(/[^A-Za-z0-9]+/)
    .map((w) => w.toLowerCase())
    .filter((w) => w.length >= 4 && !STOP_WORDS.has(w));
  const keyword = titleWords[0]?.slice(0, 18) || cleanAsciiToken(input.id).slice(0, 8) || "paper";
  return `${lead}${year}${keyword}`;
}

export function buildBibtexEntry(input: CitationInput): string {
  const key = makeCiteKey(input);
  const year = extractYear(input.publishedAt);
  const isMisc = Boolean(input.isPreprint && input.versionStatus !== "preprint_and_published") || input.versionStatus === "software_release";
  const entryType = isMisc ? "misc" : "article";
  const title = input.originalTitle?.trim() || input.title.trim();
  const venue = input.journal?.trim() || input.sourceName?.trim() || "";
  const lines: string[] = [`@${entryType}{${key},`];
  lines.push(`  title = {${escapeBibValue(title)}},`);
  if (input.author?.trim()) lines.push(`  author = {${escapeBibValue(input.author)}},`);
  if (venue) {
    if (entryType === "article") lines.push(`  journal = {${escapeBibValue(venue)}},`);
    else lines.push(`  howpublished = {${escapeBibValue(venue)}},`);
  }
  if (/^\d{4}$/.test(year)) lines.push(`  year = {${year}},`);
  if (input.doi?.trim()) lines.push(`  doi = {${escapeBibValue(input.doi)}},`);
  if (input.url?.trim()) lines.push(`  url = {${escapeBibValue(input.url)}},`);
  if (input.note?.trim()) lines.push(`  note = {${escapeBibValue(input.note)}},`);
  lines.push("}");
  return lines.join("\n");
}

export function buildMarkdownNote(input: CitationInput): string {
  const tags = [...new Set([...(input.tags ?? []), ...(input.matchedTopics ?? [])].map((t) => t.trim().replace(/^#/, "")).filter(Boolean))];
  const frontmatter: string[] = [
    "---",
    `title: ${escapeYamlString(input.title)}`,
  ];
  if (input.originalTitle?.trim() && input.originalTitle.trim() !== input.title.trim()) {
    frontmatter.push(`original_title: ${escapeYamlString(input.originalTitle)}`);
  }
  if (input.sourceName?.trim()) frontmatter.push(`source: ${escapeYamlString(input.sourceName)}`);
  if (input.journal?.trim()) frontmatter.push(`journal: ${escapeYamlString(input.journal)}`);
  if (input.author?.trim()) frontmatter.push(`author: ${escapeYamlString(input.author)}`);
  if (input.publishedAt?.trim()) frontmatter.push(`published: ${escapeYamlString(input.publishedAt.slice(0, 10))}`);
  if (input.doi?.trim()) frontmatter.push(`doi: ${escapeYamlString(input.doi)}`);
  if (input.url?.trim()) frontmatter.push(`url: ${escapeYamlString(input.url)}`);
  if (typeof input.scientificScore === "number") frontmatter.push(`scientific_score: ${Math.round(input.scientificScore)}`);
  if (typeof input.relevanceScore === "number") frontmatter.push(`relevance_score: ${Math.round(input.relevanceScore)}`);
  if (input.strategy?.trim()) frontmatter.push(`strategy: ${escapeYamlString(input.strategy)}`);
  if (tags.length > 0) frontmatter.push(`tags: [${tags.map((t) => escapeYamlString(t)).join(", ")}]`);
  frontmatter.push(`evobio_id: ${escapeYamlString(input.id)}`);
  frontmatter.push("---");

  const body: string[] = [`# ${input.title.trim()}`];
  const metaParts: string[] = [];
  if (input.journal || input.sourceName) metaParts.push(input.journal || input.sourceName || "");
  if (input.publishedAt) metaParts.push(input.publishedAt.slice(0, 10));
  if (input.doi) metaParts.push(`DOI: \`${input.doi}\``);
  if (input.url) metaParts.push(`[原文链接](${input.url})`);
  if (metaParts.length > 0) body.push("", metaParts.filter(Boolean).join(" · "));

  if (input.note?.trim()) {
    body.push("", "## 我的批注", "", input.note.trim());
  }
  if (input.reason?.trim()) {
    body.push("", "## 推荐理由", "", input.reason.trim());
  }
  if (input.summary?.trim()) {
    body.push("", "## 摘要", "", input.summary.trim());
  }

  if (input.insights && typeof input.insights === "object") {
    const insightLines: string[] = [];
    for (const [key, label] of INSIGHT_FIELDS) {
      const value = input.insights[key];
      if (typeof value === "string" && value.trim()) {
        insightLines.push(`- **${label}**：${value.trim()}`);
      }
    }
    if (insightLines.length > 0) {
      body.push("", "## 创新思路拆解", "", ...insightLines);
    }
  }

  if (input.repoUrls && input.repoUrls.length > 0) {
    body.push("", "## 代码与软件", "", ...input.repoUrls.map((u) => `- ${u}`));
  }
  if (input.dataResources && input.dataResources.length > 0) {
    body.push(
      "",
      "## 配套数据资源",
      "",
      ...input.dataResources.map((d) => `- [${d.repository}] ${d.accession ? `\`${d.accession}\` ` : ""}${d.url}`),
    );
  }

  return `${frontmatter.join("\n")}\n\n${body.join("\n")}\n`;
}

export function buildStarredBibtexBundle(items: readonly CitationInput[]): string {
  return `${items.map((item) => buildBibtexEntry(item)).join("\n\n")}\n`;
}

export function buildStarredMarkdownBundle(items: readonly CitationInput[]): string {
  const header = `# EvoBioRadar 收藏文献导出\n\n共 ${items.length} 条 · 导出时间：${new Date().toISOString().slice(0, 10)}\n`;
  if (items.length === 0) return header;
  return `${header}\n---\n\n${items.map((item) => buildMarkdownNote(item)).join("\n---\n\n")}`;
}
