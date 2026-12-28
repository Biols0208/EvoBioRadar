# EvoBioRadar V3.0 趋势分析导出工具

零依赖 Python 脚本（仅使用标准库），从 EvoBioRadar V3.0 API 读取趋势指标与共现网络，导出结构化 Markdown 趋势月报。

## 使用方法

```bash
# 输出到终端
python3 analysis/trend_report.py --base-url http://127.0.0.1:3000

# 保存为月报文件
python3 analysis/trend_report.py --base-url http://127.0.0.1:3000 --out trend-report-2026-12.md
```

## 依赖的 API 端点

- `GET /api/v1/trends?limit=60`：预设主题与动态发现短语的多窗口增长率（7d/30d/90d/365d）、`G_adj`、Burst 指数、独立作者团队数与状态分类。
- `GET /api/v1/trends/network?limitNodes=18&limitEdges=36`：主题共现网络节点/边与生信方法跨类群扩散清单。

## V4.0 SelectBench 校准样本导出

将你在 `/calibration` 或论文详情页标注的「必读收藏 / 有用 / 一般 / 噪声误判」导出为 AIHOT 原生 SelectBench 可直接读取的 Gold JSONL：

```bash
python3 analysis/export_selectbench_gold.py --base-url http://127.0.0.1:3000 --out .data/evobio-gold.jsonl
node --env-file=.env scripts/eval-selection.ts --gold .data/evobio-gold.jsonl
```

如需单独验证某篇 DOI 的 Crossref / OpenAlex / Europe PMC 补全结果：

```bash
python3 collectors/enrich_scholarly.py 10.1093/molbev/msad123
```
