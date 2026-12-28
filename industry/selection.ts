// 科研精选门槛配置。评分标准写在 prompts/selection-score.md；这里只决定“多少分算入选候选”。
// 已按进化生物学/比较基因组学同行评审文献分布收紧至约前 5% 精选门槛，大幅压降 understand_article / selection_value Token 开销。
// 后续可用 SelectBench（/calibration）结合个人标注进一步微调。

export const SELECTION = {
  /**
   * 信源分级 → 入选门槛（两次独立评分的平均分，约前 5% 精选）。
   *   T1 正式期刊、学术数据库、核心软件官方仓库 · T1_5 预印本平台（bioRxiv / arXiv q-bio）· T2 学术社区与二次整理
   */
  thresholds: { T1: 84, T1_5: 86, T2: 88 } as Record<string, number>,
  /**
   * 信源类别 → 门槛下限（只抬不降，可在后台“信源”页为指定信源设置）。
   */
  classes: {
    preprint: { label: "预印本平台", threshold: 86 },
    software_release: { label: "软件版本更新", threshold: 82 },
    community: { label: "学术社区与会议", threshold: 86 },
  } as Record<string, { label: string; threshold: number }>,
  /**
   * 未入选但平均分高于此值的资料，也使用完整的科研内容理解提示词生成摘要和阅读价值。
   * 仅对接近前 5% 精选线的论文调用较贵的 understand_article，其余论文走轻量摘要。
   */
  understandFloor: 82,
  /**
   * 浏览“全部动态”时的最低平均分（搜索仍覆盖全部）。
   */
  browseFloor: 60,
} as const;
