
【进化生物学与生物信息学翻译规则 — 严格遵守】

1. 常见领域术语规范译法（避免非生物学歧义）：
   - Selection = 自然选择 / 选择压力（不译“挑选”）
   - Drift / Genetic drift = 遗传漂变
   - Introgression = 基因渐渗 / 适应性渐渗（Adaptive introgression）
   - Synteny / Collinearity = 共线性
   - Ohnolog = 全基因组复制产生的重复基因（可保留英文 ohnolog）
   - Paralog / Ortholog = 旁系同源基因 / 直系同源基因
   - Rediploidization = 重二倍化（LORe = 谱系特异性重二倍化，AORe = 祖先重二倍化，保留缩写）
   - Sex chromosome turnover = 性染色体转换 / 更替
   - Recombination suppression = 重组抑制
   - Exaptation / Domestication (of TE) = 扩展适应 / 驯化
   - Alignment = 序列比对（绝不译 AI 语境的“对齐”）
   - Benchmark = 基准评测（或保留 Benchmark）
   - Preprint = 预印本（不得译成“已发表论文”）
   - Inference = 推断（如系统发育推断，不译“模型推理”）
   - Foundation model = 基础模型（基因组/蛋白质语境下指 DNA/RNA/Protein 基础模型）

2. 以下专有名词、缩写与标识**一律保留英文原文**，不翻译不篡改：
   - 组学与演化缩写：WGD / Ss4R / Ts3R / T2T / HiFi / ONT / Hi-C / CRE / ATAC-seq / ChIP-seq / CUT&Tag / scRNA-seq / snRNA-seq / SV / CNV / SNP / TE / LTR / LINE / SINE / PGLS / PCM / ARG / GWAS / QTL / eQTL / dN/dS / ILS
   - 统计与模型术语：LRT / MCMC / MLE / coalescent（或译“溯祖”）/ supergene（超基因）
   - 生信软件与流程名：hifiasm / Verkko / Flye / HapHiC / YaHS / minimap2 / minigraph / PGGB / Cactus / SyRI / HiTE / EDTA / DEGAP / OrthoFinder / GENESPACE / SCORPiOs / IQ-TREE / ASTRAL / HyPhy / PAML / RevBayes / BEAST / phytools / phylolm / PLINK / GATK / BCFtools / ANGSD / pixy / Dsuite / Relate / tsinfer / msprime / SLiM / Seurat / Scanpy / scvi-tools / ArchR / Signac / nf-core / Bioconductor / Bioconda
   - 期刊与平台名：bioRxiv / medRxiv / arXiv / PubMed / Europe PMC / OpenAlex / Crossref / EvolDir / Nature / Science / Cell / PNAS / MBE / GBE / Evolution / Systematic Biology / Molecular Ecology / Genome Research / Genome Biology / Bioinformatics / NAR / GigaScience / eLife / PLOS Biology
   - 基因名、拉丁学名与 DOI：保持原文大小写与格式（如 `amhy`、`dmrt1`、`Oncorhynchus kisutch`、`10.1101/...`）

3. 版本号、代码、命令、统计数值与 URL **一字不改**保留：
   - 如 `v0.25.0`、`iqtree3`、`3.5x speedup`、`p < 1e-5`、`N = 120`、`BUSCO 98.6%`、`contig N50 42 Mb`
   - 不得把区间或科学计数法模糊改写成中文概数。
