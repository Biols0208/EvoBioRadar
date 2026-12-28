// EvoBioRadar 的分类体系：12 个一级科研分类、标签词表、核心生信工具/平台名录及聚簇词典。
// 模型按这里的词表打标签，主题页（topics.json）按标签归类，筛选栏按类别分组。
// 类别的 key 会出现在网址里（/all?category=…），上线后不要再改；标签和名录可按需增减。

/**
 * 网页上的 12 个一级科研类别（筛选栏、卡片角标、RSS 分类订阅）。
 * section 是日报里的分节标题（相邻类别共用一节，按这里的顺序排）。
 * tagColor 是推送卡片里小标签的颜色。
 */
export const CATEGORIES = [
  { key: "evolution", tagColor: "indigo", label: "进化理论", feedLabel: "进化理论与前沿", section: "进化生物学前沿", guide: "自然选择、遗传漂变、适应、演化约束、新进化假说或对经典进化理论的检验与挑战。涉及具体分子机制但核心目标是回答普遍理论问题时优先归此类。" },
  { key: "molecular-evolution", tagColor: "blue", label: "分子进化", feedLabel: "分子进化", section: "进化生物学前沿", guide: "基因家族扩张与收缩、选择压力（dN/dS）、趋同演化、蛋白质演化、密码子偏好、新基因起源等分子层面的演化研究。" },
  { key: "comparative-genomics", tagColor: "turquoise", label: "比较基因组", feedLabel: "比较基因组学", section: "基因组与调控演化", guide: "跨物种共线性、全基因组复制（WGD）、重二倍化（rediploidization）、染色体演化、核型重组、转座元件演化与基因组大小变化。" },
  { key: "population-genomics", tagColor: "cyan", label: "群体基因组", feedLabel: "群体与生态基因组学", section: "进化生物学前沿", guide: "群体历史重建、适应性渐渗、物种形成、本地适应、快速适应、驯化历史与群体遗传学实证或理论研究。" },
  { key: "sex-evolution", tagColor: "purple", label: "性别演化", feedLabel: "性别与生殖演化", section: "性别与发育演化", guide: "性别决定机制、主效性别决定基因、性别系统（雌雄同体/异体）、性染色体转换与重组抑制、性逆转及生殖系统演化。" },
  { key: "evo-devo", tagColor: "violet", label: "演化发育", feedLabel: "演化发育生物学", section: "性别与发育演化", guide: "发育调控网络演化、跨物种单细胞与细胞类型演化、器官发生与形态创新的比较发育研究。" },
  { key: "regulatory-genomics", tagColor: "wathet", label: "调控与表观", feedLabel: "调控与表观基因组", section: "基因组与调控演化", guide: "顺式调控元件（CRE）、增强子周转、ATAC-seq/染色质可及性、DNA 甲基化、组蛋白修饰、三维基因组与表观遗传演化。" },
  { key: "phylogenetics", tagColor: "teal", label: "系统发育", feedLabel: "系统发育与宏演化", section: "进化生物学前沿", guide: "系统发育树构建、物种树与基因树冲突、系统发育比较统计方法（PCM/PGLS）、性状演化、多样化速率与宏演化模式。" },
  { key: "genome-technology", tagColor: "green", label: "基因组技术", feedLabel: "基因组技术", section: "新方法与生信软件", guide: "T2T/单倍型分型基因组组装、泛基因组图谱、长读长测序技术、结构变异检测、新实验测序协议及重要高质量参考基因组或组学数据资源。" },
  { key: "bioinformatics", tagColor: "lime", label: "生信方法", feedLabel: "生物信息学方法", section: "新方法与生信软件", guide: "新开发的生物信息学算法、统计模型、分析软件、流程（如 nf-core/Bioconductor 包）、工具 benchmark 以及所追踪软件的重要版本更新。" },
  { key: "ai-biology", tagColor: "orange", label: "AI计算生物", feedLabel: "AI 与计算生物学", section: "新方法与生信软件", guide: "基因组/DNA/RNA 基础模型、蛋白质语言模型、结构预测、生成式生物模型及其在进化与基因组分析中的应用和评估。" },
  { key: "emerging", tagColor: "yellow", label: "跨学科前沿", feedLabel: "跨学科与新兴方向", section: "跨学科启发与社区动态", guide: "跨物种/跨领域方法迁移、肿瘤或语言演化对生物学研究的启发、前沿综述观点、研究联盟倡议、新会议专题与培训课程等社区动态。" },
] as const satisfies ReadonlyArray<{ key: string; tagColor: string; label: string; feedLabel?: string; section: string; guide: string; commentary?: true }>;

/**
 * 报头重点计数：新方法与生信软件（含基因组技术中的新工具/流程先导报道）。
 */
export const RELEASE: { category: string; tag: string; unit: string; leadCategory?: string } | null = {
  category: "bioinformatics",
  tag: "新方法/软件",
  unit: "项新方法/软件",
  leadCategory: "genome-technology",
};

/** 周报月报的总述可以直接写、不必在报道里找到出处的领域通用词（小写）。 */
export const PLAIN_TERMS: readonly string[] = [
  "dna", "rna", "wgd", "t2t", "sv", "snp", "te", "cre", "atac", "pgls", "pcm", "arg", "doi",
  "ncbi", "gpu", "ai", "llm", "ml", "api", "cli", "gwas", "qtl", "scrna", "hic", "hifi", "ont",
];

/**
 * 内容理解一步给每篇资料判的“内容类型”（与 prompts/content-understanding.md 及 selection-score.md 权重表同步）。
 */
export const ITEM_TYPES = [
  "research_paper",
  "preprint",
  "bioinfo_software",
  "dataset_resource",
  "review_perspective",
  "community_event",
  "tutorial_benchmark",
] as const;

// ── 标签词表 ────────────────────────────────────────────────────────────────────────────

/** 每篇资料的第一个标签必须是这些“分类标签”之一；最后一项保持“其他”。 */
export const CATEGORY_TAGS = [
  "正式论文",
  "预印本",
  "新方法/软件",
  "软件更新",
  "数据资源",
  "理论/综述",
  "基准评测",
  "学术动态",
  "跨界启发",
  "其他",
] as const;

/** 可选的主题标签（覆盖 12 个个人长期关注专题及核心前沿方向）。 */
export const TOPIC_TAGS = [
  "性别决定",
  "性别系统",
  "性染色体",
  "全基因组复制",
  "转座元件",
  "基因组大小",
  "顺式调控",
  "跨物种单细胞",
  "驯化与适应",
  "结构变异",
  "基因组组装",
  "系统发育统计",
  "泛基因组",
  "表观遗传",
  "物种形成",
  "基因家族",
  "蛋白质演化",
  "基因组基础模型",
  "长读长测序",
  "水生与鱼类演化",
  "植物多倍体",
  "跨界迁移",
  "古基因组",
  "三维基因组",
  "空间转录组",
  "祖先重组图",
  "适应性渐渗",
  "微生物共演化",
  "细胞器基因组",
  "生殖隔离",
  "演化发育",
  "选择扫描",
  "比较转录组",
  "进化医学与肿瘤",
] as const;

/** 可选的实体/来源标签。 */
export const ENTITY_TAGS = [
  "bioRxiv",
  "PubMed",
  "Europe PMC",
  "arXiv",
  "GitHub",
  "Bioconda",
  "Bioconductor",
  "nf-core",
  "NCBI",
  "Nature",
  "Science",
  "Cell",
  "MBE",
  "GBE",
  "Evolution",
  "EvolDir",
] as const;

/** 模型或外部元数据常见的中英文近义词，统一映射到词表标准写法。 */
export const TAG_SYNONYMS: Readonly<Record<string, string>> = {
  // 内容形态
  论文: "正式论文", 期刊论文: "正式论文", research: "正式论文", paper: "正式论文", "peer-reviewed": "正式论文",
  preprint: "预印本", 预印: "预印本", biorxiv: "bioRxiv", medrxiv: "预印本",
  软件: "新方法/软件", 工具: "新方法/软件", 新方法: "新方法/软件", 算法: "新方法/软件", software: "新方法/软件", tool: "新方法/软件", method: "新方法/软件",
  版本更新: "软件更新", 更新: "软件更新", release: "软件更新", changelog: "软件更新",
  数据集: "数据资源", 基因组资源: "数据资源", dataset: "数据资源", "genome resource": "数据资源", database: "数据资源",
  综述: "理论/综述", 观点: "理论/综述", 评论: "理论/综述", review: "理论/综述", perspective: "理论/综述", theory: "理论/综述",
  评测: "基准评测", 基准: "基准评测", benchmark: "基准评测", benchmarking: "基准评测",
  会议: "学术动态", 研讨会: "学术动态", 培训: "学术动态", 课程: "学术动态", conference: "学术动态", workshop: "学术动态", community: "学术动态",
  跨学科: "跨界启发", 启发: "跨界启发", 跨领域: "跨界启发",
  // 个人关注专题与核心主题
  "sex determination": "性别决定", 性别决定基因: "性别决定",
  "sexual systems": "性别系统", 雌雄同体: "性别系统", hermaphroditism: "性别系统", gonochorism: "性别系统",
  "sex chromosome": "性染色体", "sex chromosomes": "性染色体", 性染色体演化: "性染色体", 性染色体转换: "性染色体",
  wgd: "全基因组复制", ohnolog: "全基因组复制", rediploidization: "全基因组复制", 重二倍化: "全基因组复制", lore: "全基因组复制", aore: "全基因组复制", 多倍化: "全基因组复制",
  te: "转座元件", 转座子: "转座元件", "transposable elements": "转座元件", "transposable element": "转座元件", 重复序列: "转座元件",
  "genome size": "基因组大小", 基因组扩张: "基因组大小",
  cre: "顺式调控", 增强子: "顺式调控", enhancer: "顺式调控", "cis-regulatory": "顺式调控",
  "single-cell": "跨物种单细胞", 单细胞: "跨物种单细胞", 细胞类型演化: "跨物种单细胞", scrna: "跨物种单细胞",
  驯化: "驯化与适应", 快速适应: "驯化与适应", domestication: "驯化与适应", "rapid adaptation": "驯化与适应",
  sv: "结构变异", 倒位: "结构变异", inversion: "结构变异", supergene: "结构变异", 超基因: "结构变异", "structural variation": "结构变异",
  t2t: "基因组组装", 组装: "基因组组装", assembly: "基因组组装", "haplotype-resolved": "基因组组装", 单倍型组装: "基因组组装",
  pgls: "系统发育统计", pcm: "系统发育统计", "phylogenetic comparative": "系统发育统计", 系统发育: "系统发育统计",
  pangenome: "泛基因组", "pangenome graph": "泛基因组", 泛基因组图: "泛基因组",
  表观: "表观遗传", 甲基化: "表观遗传", methylation: "表观遗传", atac: "表观遗传",
  speciation: "物种形成", 渐渗: "物种形成", introgression: "物种形成",
  "gene family": "基因家族", 旁系同源: "基因家族", paralog: "基因家族",
  "protein evolution": "蛋白质演化",
  "foundation model": "基因组基础模型", "genome language model": "基因组基础模型", "dna language model": "基因组基础模型",
  "long-read": "长读长测序", hifi: "长读长测序", ont: "长读长测序", nanopore: "长读长测序",
  鱼类: "水生与鱼类演化", 鲑科: "水生与鱼类演化", 鲤科: "水生与鱼类演化", teleost: "水生与鱼类演化", salmonid: "水生与鱼类演化",
  植物多倍化: "植物多倍体", polyploid: "植物多倍体", polyploidy: "植物多倍体",
  "ancient dna": "古基因组", adna: "古基因组", paleogenomics: "古基因组", 古DNA: "古基因组",
  "3d genome": "三维基因组", "hi-c": "三维基因组", tad: "三维基因组", chromatin: "三维基因组", 染色质构象: "三维基因组",
  "spatial transcriptomics": "空间转录组", "spatial omics": "空间转录组", 空间组学: "空间转录组",
  "ancestral recombination graph": "祖先重组图", arg: "祖先重组图", "tree sequence": "祖先重组图",
  "adaptive introgression": "适应性渐渗", hybridization: "适应性渐渗", 杂交渐渗: "适应性渐渗",
  "microbiome coevolution": "微生物共演化", holobiont: "微生物共演化", 宿主微生物: "微生物共演化",
  mitogenome: "细胞器基因组", mitochondrial: "细胞器基因组", chloroplast: "细胞器基因组", 线粒体基因组: "细胞器基因组",
  "reproductive isolation": "生殖隔离", incompatibility: "生殖隔离",
  "evo-devo": "演化发育", "developmental constraint": "演化发育", 发育调控: "演化发育",
  "selection scan": "选择扫描", "positive selection": "选择扫描", "selective sweep": "选择扫描", 正选择: "选择扫描",
  "comparative transcriptomics": "比较转录组", "expression evolution": "比较转录组", 表达演化: "比较转录组",
  "cancer evolution": "进化医学与肿瘤", "clonal evolution": "进化医学与肿瘤", 肿瘤演化: "进化医学与肿瘤",
  // 来源缩写
  pubmed: "PubMed", "europe pmc": "Europe PMC", arxiv: "arXiv", github: "GitHub",
  bioconda: "Bioconda", bioconductor: "Bioconductor", ncbi: "NCBI",
  nature: "Nature", science: "Science", cell: "Cell", mbe: "MBE", gbe: "GBE", evolution: "Evolution", evoldir: "EvolDir",
};

/** 网页前端展示的标签名：把斜杠写法换成自然短词。 */
export const TAG_DISPLAY: Readonly<Record<string, string | null>> = {
  "新方法/软件": "新方法与软件",
  "理论/综述": "综述与观点",
};

// ── 核心工具与科研平台 ──────────────────────────────────────────────────────────────────

/**
 * 重点追踪的科研平台、数据库、社区及生信软件。
 * ownerOnly 仅用于信源官方身份识别，不拼入结构抽取提示词。
 */
export const ENTITIES: Record<string, { name: string; displayTag: string | null; aliases: string[]; orgNames?: string[]; otherNames?: string[]; ownerOnly?: true }> = {
  biorxiv: { name: "bioRxiv", displayTag: "bioRxiv", aliases: ["bioRxiv"], orgNames: ["bioRxiv", "Cold Spring Harbor Laboratory"] },
  pubmed: { name: "PubMed / Europe PMC", displayTag: "PubMed", aliases: ["PubMed", "Europe PMC", "MEDLINE"], orgNames: ["NCBI", "NLM", "EMBL-EBI"] },
  "arxiv-qbio": { name: "arXiv q-bio", displayTag: "arXiv", aliases: ["arXiv", "q-bio"], orgNames: ["arXiv"] },
  evoldir: { name: "EvolDir", displayTag: "EvolDir", aliases: ["EvolDir", "Evolution Directory"], orgNames: ["EvolDir"] },
  ncbi: { name: "NCBI", displayTag: "NCBI", aliases: ["NCBI", "GenBank", "SRA", "RefSeq"], orgNames: ["NCBI"] },
  "nf-core": { name: "nf-core", displayTag: "nf-core", aliases: ["nf-core", "Nextflow"], orgNames: ["nf-core"] },
  bioconductor: { name: "Bioconductor", displayTag: "Bioconductor", aliases: ["Bioconductor"], orgNames: ["Bioconductor"] },
  hifiasm: { name: "hifiasm", displayTag: null, aliases: ["hifiasm"], orgNames: ["lh3/hifiasm", "hifiasm"] },
  verkko: { name: "Verkko", displayTag: null, aliases: ["Verkko", "verkko"], orgNames: ["marbl/verkko", "Verkko"] },
  minimap2: { name: "minimap2", displayTag: null, aliases: ["minimap2"], orgNames: ["lh3/minimap2", "minimap2"] },
  "iq-tree": { name: "IQ-TREE", displayTag: null, aliases: ["IQ-TREE", "iqtree3", "iqtree2"], orgNames: ["iqtree/iqtree3", "Cibiv/IQ-TREE", "IQ-TREE"] },
  orthofinder: { name: "OrthoFinder", displayTag: null, aliases: ["OrthoFinder"], orgNames: ["davidemms/OrthoFinder", "OrthoFinder"] },
  hyphy: { name: "HyPhy", displayTag: null, aliases: ["HyPhy"], orgNames: ["veg/hyphy", "HyPhy"] },
  slim: { name: "SLiM", displayTag: null, aliases: ["SLiM", "MesserLab/SLiM"], orgNames: ["MesserLab/SLiM", "SLiM"] },
  haphic: { name: "HapHiC", displayTag: null, aliases: ["HapHiC"], orgNames: ["zengxiaofei/HapHiC", "HapHiC"] },
  hite: { name: "HiTE", displayTag: null, aliases: ["HiTE"], orgNames: ["CSU-KangHu/HiTE", "HiTE"] },
  scanpy: { name: "Scanpy", displayTag: null, aliases: ["Scanpy", "scverse"], orgNames: ["scverse/scanpy", "Scanpy"] },
  syri: { name: "SyRI", displayTag: null, aliases: ["SyRI"], orgNames: ["schneebergerlab/syri", "SyRI"] },
};

/**
 * 身份词典：摘要和标题里提到的重点工具/平台，必须在原文里出现过，防止模型张冠李戴。
 */
export const IDENTITY_LEXICON: ReadonlyArray<{ id: string; name: string; patterns: RegExp[] }> = [
  { id: "hifiasm", name: "hifiasm", patterns: [/\bhifiasm\b/i] },
  { id: "verkko", name: "Verkko", patterns: [/\bverkko\b/i] },
  { id: "minimap2", name: "minimap2", patterns: [/\bminimap2\b/i] },
  { id: "iq-tree", name: "IQ-TREE", patterns: [/\biq-?tree\s*[23]?\b/i] },
  { id: "orthofinder", name: "OrthoFinder", patterns: [/\borthofinder\b/i] },
  { id: "hyphy", name: "HyPhy", patterns: [/\bhyphy\b/i] },
  { id: "slim", name: "SLiM", patterns: [/\bSLiM(?:\s*\d+)?\b/] },
  { id: "haphic", name: "HapHiC", patterns: [/\bhaphic\b/i] },
  { id: "hite", name: "HiTE", patterns: [/\bHiTE\b/] },
  { id: "scanpy", name: "Scanpy", patterns: [/\bscanpy\b/i] },
  { id: "syri", name: "SyRI", patterns: [/\bsyri\b/i] },
  { id: "nf-core", name: "nf-core", patterns: [/\bnf-core\b/i] },
  { id: "bioconductor", name: "Bioconductor", patterns: [/\bbioconductor\b/i] },
  { id: "biorxiv", name: "bioRxiv", patterns: [/\bbiorxiv\b/i] },
];

/** 这些域名上的内容，发布方直接归属到对应平台或社区。 */
export const PUBLISHER_DOMAINS: ReadonlyArray<{ entityId: string; domains: readonly string[] }> = [
  { entityId: "biorxiv", domains: ["biorxiv.org"] },
  { entityId: "pubmed", domains: ["pubmed.ncbi.nlm.nih.gov", "europepmc.org"] },
  { entityId: "arxiv-qbio", domains: ["arxiv.org"] },
  { entityId: "evoldir", domains: ["evoldir.net"] },
  { entityId: "nf-core", domains: ["nf-co.re"] },
  { entityId: "bioconductor", domains: ["bioconductor.org"] },
];

/** 原文里的补充别名。 */
export const IDENTITY_CONTEXT_ALIASES: ReadonlyArray<{ entityId: string; pattern: RegExp }> = [
  { entityId: "iq-tree", pattern: /\biqtree3\b/i },
  { entityId: "scanpy", pattern: /\bscverse\/scanpy\b/i },
];

/**
 * 科研领域事件聚簇词表（注入 packages/backend/src/events/signature.ts）。
 * 重点用于关联同一生信软件的多次版本/发布报道与学会动态；不同物种的相似研究由 group-*.md 严格区分。
 */
export const GROUPING_PACK = {
  entities: [
    { id: "hifiasm", pattern: /\bhifiasm\b/i },
    { id: "verkko", pattern: /\bverkko\b/i },
    { id: "flye", pattern: /\bflye\b/i },
    { id: "haphic", pattern: /\bhaphic\b/i },
    { id: "yahs", pattern: /\byahs\b/i },
    { id: "minimap2", pattern: /\bminimap2\b/i },
    { id: "minigraph", pattern: /\bminigraph(?:-cactus)?\b/i },
    { id: "pggb", pattern: /\bpggb\b/i },
    { id: "cactus", pattern: /\bcactus\b/i },
    { id: "syri", pattern: /\bsyri\b/i },
    { id: "hite", pattern: /\bHiTE\b/ },
    { id: "edta", pattern: /\bEDTA\b/ },
    { id: "orthofinder", pattern: /\borthofinder\b/i },
    { id: "genespace", pattern: /\bgenespace\b/i },
    { id: "scorpios", pattern: /\bscorpios\b/i },
    { id: "iq-tree", pattern: /\biq-?tree\s*[23]?\b/i },
    { id: "astral", pattern: /\bastral(?:-pro|-iv)?\b/i },
    { id: "hyphy", pattern: /\bhyphy\b/i },
    { id: "paml", pattern: /\bpaml\b/i },
    { id: "revbayes", pattern: /\brevbayes\b/i },
    { id: "beast", pattern: /\bbeast\s*2?\b/i },
    { id: "plink", pattern: /\bplink\s*2?\b/i },
    { id: "gatk", pattern: /\bgatk\b/i },
    { id: "bcftools", pattern: /\bbcftools\b/i },
    { id: "angsd", pattern: /\bangsd\b/i },
    { id: "pixy", pattern: /\bpixy\b/i },
    { id: "dsuite", pattern: /\bdsuite\b/i },
    { id: "relate", pattern: /\brelate\b/i },
    { id: "tsinfer", pattern: /\btsinfer\b/i },
    { id: "msprime", pattern: /\bmsprime\b/i },
    { id: "slim", pattern: /\bSLiM\b/ },
    { id: "seurat", pattern: /\bseurat\b/i },
    { id: "scanpy", pattern: /\bscanpy\b/i },
    { id: "scvi-tools", pattern: /\bscvi-tools\b/i },
    { id: "archr", pattern: /\barchr\b/i },
    { id: "signac", pattern: /\bsignac\b/i },
    { id: "nf-core", pattern: /\bnf-core\b/i },
    { id: "smbe", pattern: /\bsmbe\b/i },
    { id: "sse", pattern: /\bsociety for the study of evolution\b/i },
    { id: "eseb", pattern: /\beseb\b/i },
    { id: "iscb", pattern: /\biscb\b/i },
    { id: "vgp", pattern: /\bvertebrate genomes project\b|\bvgp\b/i },
    { id: "ebp", pattern: /\bearth biogenome project\b|\bebp\b/i },
  ],
  productFamilies: [
    "hifiasm",
    "verkko",
    "flye",
    "haphic",
    "yahs",
    "minimap2",
    "minigraph",
    "pggb",
    "syri",
    "hite",
    "edta",
    "orthofinder",
    "genespace",
    "scorpios",
    "iq-?tree",
    "iqtree",
    "astral",
    "hyphy",
    "paml",
    "revbayes",
    "beast",
    "plink",
    "gatk",
    "bcftools",
    "angsd",
    "pixy",
    "dsuite",
    "tsinfer",
    "msprime",
    "slim",
    "seurat",
    "scanpy",
    "scvi-tools",
    "archr",
    "signac",
    "nf-core",
  ],
  familyAliases: {
    iqtree: "iq-tree",
    iqtree2: "iq-tree",
    iqtree3: "iq-tree",
  },
  ambiguousBareFamilies: [],
  hostSurfaces: [],
  benchmarks: [],
  researchOrgs: ["smbe", "sse", "eseb", "iscb", "vgp", "ebp"],
  rollingUrlPrefixes: [],
} as const satisfies {
  readonly entities: ReadonlyArray<{ readonly id: string; readonly pattern: RegExp }>;
  readonly productFamilies: readonly string[];
  readonly familyAliases?: Readonly<Record<string, string>>;
  readonly ambiguousBareFamilies?: readonly string[];
  readonly hostSurfaces: readonly RegExp[];
  readonly benchmarks: ReadonlyArray<{ readonly id: string; readonly pattern: RegExp }>;
  readonly researchOrgs: readonly string[];
  readonly rollingUrlPrefixes: readonly string[];
};
