// Pure zero-DB helpers for EvoBioRadar V8.0 Console:
// token usage breakdown, deterministic grant/gap synthesis, and dataset x paper cross-species matching.

export interface PurposeMeta {
  label: string;
  tip: string;
}

export const PURPOSE_LABELS: Record<string, PurposeMeta> = {
  score_article: { label: "双次独立评分（最大头）", tip: "每篇通过预筛的论文都会调用 2 次；建议 SCORE_MODEL 用低价/快模型或关闭思考模式" },
  research_insights: { label: "10字段创新思路拆解", tip: "已加门控：仅对收藏或高分/高相关论文自动生成，可用 EVOBIO_INSIGHTS_DAILY_CAP 限额" },
  translate_hot_titles: { label: "Google 学术热点标题批量翻译", tip: "走最便宜的 prefilter flash 模型，单次批量翻译 25 条英文学术热点标题" },
  translate_lab_titles: { label: "大佬 PI 论文标题批量翻译", tip: "走最便宜的 prefilter flash 模型，为每位 PI 的近期与奠基代表作批量生成双语中文标题" },
  translate_bookmark_titles: { label: "收藏/导入文献标题批量翻译", tip: "走最便宜的 prefilter flash 模型，自动翻译通过 DOI/Zotero/热点加入收藏的英文论文标题" },
  translate_dataset_titles: { label: "Figshare/数据资源标题批量翻译", tip: "走最便宜的 prefilter flash 模型，为 Figshare 与英文公共数据资源批量生成双语中文标题" },
  translate_software_info: { label: "生信软件简介与更新日志翻译", tip: "走最便宜的 prefilter flash 模型，批量翻译 GitHub 软件英文简介与最新版本更新亮点" },
  classify_clips: { label: "剪藏多标签智能分类", tip: "走最便宜的 prefilter flash 模型，根据标题与正文语义为剪藏打 1–3 个领域标签（含文献解读）" },
  prefilter_article: { label: "初筛过滤（量大）", tip: "建议 PREFILTER_MODEL 用最便宜的 flash 模型（如 deepseek-flash 关思考）" },
  understand_article: { label: "精选中文摘要与推荐理由", tip: "控制单日精选上限可线性降低此项开销" },
  structure_article: { label: "分类与标签提取", tip: "可用轻量 flash 模型" },
  structure_summarize_article: { label: "普通论文结构化摘要", tip: "非精选论文摘要，可用轻量 flash 模型" },
  summarize_article: { label: "普通论文简短介绍", tip: "回填历史论文时易集中触发，建议配低价模型" },
  translate_body: { label: "精选正文全文翻译", tip: "仅对允许全文翻译的来源生效，输入输出都很长" },
  translate_quoted: { label: "引用帖翻译", tip: "来自 X 热点贴引用内容" },
  translate_copy_en: { label: "英文版文案翻译", tip: "纯中文站点可忽略" },
  mend_wording: { label: "摘要文案润色", tip: "精选稿件二次修订" },
  mend_figures: { label: "数字一致性校对", tip: "精选稿件数字校对" },
  group_event: { label: "相似事件归组判断", tip: "配好 Embedding 向量可大幅减少 LLM 误召回归组次数" },
  story_digest: { label: "事件进展综述", tip: "多来源事件综述" },
  report_daily: { label: "每日科研日报生成", tip: "每天 1 次" },
  report_period: { label: "周报/月报总结", tip: "按周/月各 1 次" },
  report_weekly: { label: "周报生成", tip: "每周 1 次" },
  report_monthly: { label: "月报生成", tip: "每月 1 次" },
  selection_value: { label: "精选价值与推荐理由评估", tip: "仅对进入精选门槛的论文触发；提高 selection.ts 至前 5% 门槛可直降 85%+ 调用量" },
  group_gray: { label: "灰区相似事件复核", tip: "对相似度处于边界的候选论文做二次归组判定" },
  score_tiebreak: { label: "双评分分歧仲裁", tip: "两次独立评分差距较大时的第三次仲裁评分" },
  grant_synthesis: { label: "基金选题/空白深度合成", tip: "仅在你手动点击「AI 深度合成」时触发" },
  project_think_critique: { label: "我的研究·函评与审稿诊断（思考）", tip: "仅在你于「我的研究」手动点击深度推演时触发，可用 RESEARCH_THINK_MODEL 单独指定思考模型" },
  project_think_grant: { label: "我的研究·立项依据与假说推演（思考）", tip: "仅在你于「我的研究」手动点击深度推演时触发，可用 RESEARCH_THINK_MODEL 单独指定思考模型" },
  project_think_methods: { label: "我的研究·技术路线与风险预案（思考）", tip: "仅在你于「我的研究」手动点击深度推演时触发，可用 RESEARCH_THINK_MODEL 单独指定思考模型" },
  project_think_qa: { label: "我的研究·项目自由科研追问（思考）", tip: "仅在你于「我的研究」手动点击深度推演时触发，可用 RESEARCH_THINK_MODEL 单独指定思考模型" },
};

export interface TokenUsageRawRow {
  purpose: string;
  calls: number;
  failed: number;
  tokensIn: number;
  tokensOut: number;
  cachedTokens: number;
}

export interface TokenPurposeBreakdown extends TokenUsageRawRow {
  label: string;
  tip: string;
  totalTokens: number;
  sharePct: number;
}

export function summarizeTokenBreakdown(rows: readonly TokenUsageRawRow[]): {
  totalCalls: number;
  totalFailed: number;
  tokensIn: number;
  tokensOut: number;
  totalTokens: number;
  cachedTokens: number;
  topPurpose: TokenPurposeBreakdown | null;
  byPurpose: TokenPurposeBreakdown[];
} {
  let totalCalls = 0;
  let totalFailed = 0;
  let tokensIn = 0;
  let tokensOut = 0;
  let cachedTokens = 0;

  const grouped = new Map<string, TokenUsageRawRow>();
  for (const r of rows) {
    const prev = grouped.get(r.purpose) ?? { purpose: r.purpose, calls: 0, failed: 0, tokensIn: 0, tokensOut: 0, cachedTokens: 0 };
    prev.calls += Number(r.calls) || 0;
    prev.failed += Number(r.failed) || 0;
    prev.tokensIn += Number(r.tokensIn) || 0;
    prev.tokensOut += Number(r.tokensOut) || 0;
    prev.cachedTokens += Number(r.cachedTokens) || 0;
    grouped.set(r.purpose, prev);

    totalCalls += Number(r.calls) || 0;
    totalFailed += Number(r.failed) || 0;
    tokensIn += Number(r.tokensIn) || 0;
    tokensOut += Number(r.tokensOut) || 0;
    cachedTokens += Number(r.cachedTokens) || 0;
  }

  const totalTokens = tokensIn + tokensOut;
  const byPurpose: TokenPurposeBreakdown[] = [...grouped.values()]
    .map((g) => {
      const sum = g.tokensIn + g.tokensOut;
      const meta = PURPOSE_LABELS[g.purpose] ?? { label: g.purpose, tip: "可在环境变量中为对应步骤指定低价模型" };
      return {
        ...g,
        label: meta.label,
        tip: meta.tip,
        totalTokens: sum,
        sharePct: totalTokens > 0 ? Math.round((sum / totalTokens) * 1000) / 10 : 0,
      };
    })
    .sort((a, b) => b.totalTokens - a.totalTokens || b.calls - a.calls);

  return {
    totalCalls,
    totalFailed,
    tokensIn,
    tokensOut,
    totalTokens,
    cachedTokens,
    topPurpose: byPurpose[0] ?? null,
    byPurpose,
  };
}

export function estimateRmbCost(
  byModel: ReadonlyArray<{ service: string; model: string; tokensIn: number; tokensOut: number; cachedTokens: number }>,
): { estimatedRmb: number; pricingNote: string } {
  let total = 0;
  for (const m of byModel) {
    const key = `${m.service} ${m.model}`.toLowerCase();
    // Conservative reference rates (RMB per 1M tokens)
    let inRate = 1.5;
    let cachedRate = 0.2;
    let outRate = 3.0;
    if (key.includes("deepseek")) {
      inRate = 2.0;
      cachedRate = 0.2;
      outRate = 3.0;
    } else if (key.includes("qwen")) {
      inRate = 0.3;
      cachedRate = 0.06;
      outRate = 1.2;
    } else if (key.includes("glm")) {
      inRate = 0.5;
      cachedRate = 0.1;
      outRate = 1.5;
    }
    const cached = Math.min(Math.max(0, m.cachedTokens), Math.max(0, m.tokensIn));
    const uncachedIn = Math.max(0, m.tokensIn - cached);
    const out = Math.max(0, m.tokensOut);
    total += (uncachedIn * inRate + cached * cachedRate + out * outRate) / 1_000_000;
  }
  return {
    estimatedRmb: Math.round(total * 100) / 100,
    pricingNote: "按常见国内 Flash 参考单价估算（实际以服务商账单为准）",
  };
}

export function computeScorePercentiles(
  buckets: ReadonlyArray<{ score: number; count: number }>,
): {
  total: number;
  p95: number | null;
  p90: number | null;
  p80: number | null;
  buckets: Array<{ score: number; count: number }>;
} {
  const clean = buckets
    .map((b) => ({ score: Math.max(0, Math.min(100, Math.round(Number(b.score)))), count: Math.max(0, Math.floor(Number(b.count))) }))
    .filter((b) => b.count > 0)
    .sort((a, b) => a.score - b.score);
  const total = clean.reduce((acc, b) => acc + b.count, 0);
  if (total === 0) return { total: 0, p95: null, p90: null, p80: null, buckets: [] };

  const cutoffForTopPct = (topPct: number): number => {
    const targetCount = Math.max(1, Math.ceil((total * topPct) / 100));
    let seen = 0;
    for (let i = clean.length - 1; i >= 0; i--) {
      seen += clean[i]!.count;
      if (seen >= targetCount) return clean[i]!.score;
    }
    return clean[0]!.score;
  };

  return {
    total,
    p95: cutoffForTopPct(5),
    p90: cutoffForTopPct(10),
    p80: cutoffForTopPct(20),
    buckets: clean,
  };
}

export interface SynthesisPaperDoc {
  articleId: string;
  title: string;
  journal: string | null;
  publishedAt: string | null;
  doi: string | null;
  url: string | null;
  summary: string | null;
  scientificScore: number | null;
  relevanceScore: number | null;
  insights: Record<string, unknown> | null;
}

function getInsightField(p: SynthesisPaperDoc, key: string): string {
  const val = p.insights?.[key];
  return typeof val === "string" ? val.trim() : "";
}

export function buildDeterministicSynthesisMarkdown(input: {
  title: string;
  sourceLabel: string;
  papers: readonly SynthesisPaperDoc[];
  now?: Date;
}): string {
  const date = (input.now ?? new Date()).toISOString().slice(0, 10);
  const lines: string[] = [
    `# ${input.title}`,
    "",
    `> 来源范围：${input.sourceLabel} · 纳入论文：**${input.papers.length} 篇** · 生成日期：${date} · 模式：零 Token 结构化合成`,
    "",
  ];
  if (input.papers.length === 0) {
    lines.push("当前筛选范围内暂无论文，请换一个标签或主题重试。");
    return `${lines.join("\n")}\n`;
  }

  const questions = input.papers.map((p) => ({ p, q: getInsightField(p, "coreQuestion") })).filter((x) => x.q);
  const innovations = input.papers.map((p) => ({ p, q: getInsightField(p, "innovation") })).filter((x) => x.q);
  const gaps = input.papers
    .map((p) => ({ p, q: [getInsightField(p, "evidenceBoundary"), getInsightField(p, "openQuestions")].filter(Boolean).join(" / ") }))
    .filter((x) => x.q);
  const transfers = input.papers.map((p) => ({ p, q: getInsightField(p, "methodTransfer") })).filter((x) => x.q);

  lines.push("## 一、核心科学问题图谱", "");
  if (questions.length > 0) {
    for (const { p, q } of questions) {
      lines.push(`- **${q}**（${p.title.slice(0, 42)}${p.publishedAt ? `, ${p.publishedAt.slice(0, 4)}` : ""}）`);
    }
  } else {
    lines.push("- 所选论文尚未生成 10 字段拆解，可先查看下方参考文献清单或切换「AI 深度合成」。");
  }

  lines.push("", "## 二、关键创新与方法突破", "");
  if (innovations.length > 0) {
    for (const { p, q } of innovations) lines.push(`- ${q}（*${p.journal || "论文"}*）`);
  } else {
    lines.push("- 暂无已提取的创新点字段。");
  }

  lines.push("", "## 三、证据边界与研究空白（基金切入点候选）", "");
  if (gaps.length > 0) {
    for (const { p, q } of gaps) lines.push(`- ${q}（来源：${p.title.slice(0, 36)}）`);
  } else {
    lines.push("- 建议优先关注不同类群（如鱼类 vs 植物/哺乳动物）之间缺少直接功能验证或因果证据的环节。");
  }

  lines.push("", "## 四、可迁移研究思路", "");
  if (transfers.length > 0) {
    for (const { p, q } of transfers) lines.push(`- ${q}（借鉴自：${p.title.slice(0, 36)}）`);
  } else {
    lines.push("- 可结合本库新发布的参考基因组与单细胞/表观组数据设计跨物种比较。");
  }

  lines.push("", "## 五、参考文献清单", "");
  for (const [idx, p] of input.papers.entries()) {
    const scoreMeta = [
      p.scientificScore !== null ? `科学价值 ${p.scientificScore}` : null,
      p.relevanceScore !== null ? `个人相关 ${p.relevanceScore}` : null,
    ].filter(Boolean).join(" / ");
    const link = p.doi ? `DOI: ${p.doi}` : (p.url || "");
    lines.push(`${idx + 1}. **${p.title}**${p.journal ? ` · *${p.journal}*` : ""}${p.publishedAt ? ` (${p.publishedAt.slice(0, 10)})` : ""}${scoreMeta ? ` · ${scoreMeta}` : ""}${link ? ` · ${link}` : ""}`);
  }
  return `${lines.join("\n")}\n`;
}

export interface DatasetCandidate {
  id: string;
  repository: string;
  accession: string | null;
  title: string;
  organism: string | null;
  taxonGroup: string;
  url: string;
}

export interface PaperCandidate {
  articleId: string;
  title: string;
  journal: string | null;
  taxonGroup: string;
  text: string;
  relevanceScore: number;
}

export interface CrossSpeciesMatch {
  datasetId: string;
  datasetTitle: string;
  repository: string;
  accession: string | null;
  organism: string | null;
  taxonGroup: string;
  datasetUrl: string;
  matchedPaperId: string;
  matchedPaperTitle: string;
  matchedJournal: string | null;
  sharedKeywords: string[];
  opportunityNote: string;
}

const BRIDGE_TERMS = [
  "salmonid", "salmon", "trout", "teleost", "fish", "cichlid", "carp",
  "sex determination", "sex chromosome", "gonad", "hermaphrodit",
  "wgd", "whole-genome duplication", "rediploidization", "polyploid",
  "transposable element", "pangenome", "cis-regulatory", "single-cell",
  "structural variation", "inversion", "domestication", "t2t", "haplotype",
];

export function buildCrossSpeciesMatches(
  datasets: readonly DatasetCandidate[],
  papers: readonly PaperCandidate[],
  limit = 10,
): CrossSpeciesMatch[] {
  const results: CrossSpeciesMatch[] = [];
  for (const ds of datasets) {
    const dsText = `${ds.title} ${ds.organism ?? ""}`.toLowerCase();
    const dsTerms = new Set(BRIDGE_TERMS.filter((t) => dsText.includes(t)));
    let best: { paper: PaperCandidate; shared: string[]; score: number } | null = null;

    for (const p of papers) {
      if (p.articleId === ds.id) continue;
      const pText = `${p.title} ${p.text}`.toLowerCase();
      const shared = [...dsTerms].filter((t) => pText.includes(t));
      const sameTaxon = ds.taxonGroup !== "other" && ds.taxonGroup === p.taxonGroup;
      const score = shared.length * 10 + (sameTaxon ? 8 : 0) + p.relevanceScore / 25;
      if (score < 11) continue;
      if (!best || score > best.score) best = { paper: p, shared, score };
    }

    if (best) {
      const reason = best.shared.length > 0
        ? `共同涉及 ${best.shared.slice(0, 3).join(" / ")}，可将新发布数据直接纳入该研究的跨物种比较验证`
        : `同属 ${ds.taxonGroup} 类群，可评估是否适合作为外群或平行比较样本`;
      results.push({
        datasetId: ds.id,
        datasetTitle: ds.title,
        repository: ds.repository,
        accession: ds.accession,
        organism: ds.organism,
        taxonGroup: ds.taxonGroup,
        datasetUrl: ds.url,
        matchedPaperId: best.paper.articleId,
        matchedPaperTitle: best.paper.title,
        matchedJournal: best.paper.journal,
        sharedKeywords: best.shared.slice(0, 4),
        opportunityNote: reason,
      });
    }
    if (results.length >= limit) break;
  }
  return results;
}
