# EvoBioRadar Python 采集器（V1.0）

本目录提供两个零第三方依赖（仅使用 Python 3 标准库）的外部推送脚本，通过 EvoBioRadar 原生的 `POST /api/ingest/items` 接口（每批最多 50 条）补充非 RSS/JSON 渠道的科研动态。

## 环境变量

- `INGEST_TOKEN`：与后端 `.env` 中配置的 `INGEST_TOKEN` 一致（至少 16 位）。
- `EVOBIORADAR_API_URL`：可选，默认 `http://localhost:3000`。
- `NCBI_API_KEY`：可选，提高 `pubmed.py` 调用 NCBI E-utilities 的速率限制。

> `industry/sources.json` 已预置 `external-evoldir` 与 `external-pubmed` 两个信源，且 `participation_mode` 已设为 `"editorial"`，首次执行 `seed.ts` 后即可直接推送并参与精选与日报。

## 使用方法

先试跑（不实际推送）：

```bash
python3 collectors/pubmed.py --dry-run --days 7 --retmax 20
python3 collectors/evoldir.py --dry-run
python3 collectors/ncbi_datasets.py --dry-run --taxons 7898,7742 --days 30
```

正式推送：

```bash
INGEST_TOKEN="your-secret-token" python3 collectors/pubmed.py --days 7 --retmax 40
INGEST_TOKEN="your-secret-token" python3 collectors/evoldir.py
INGEST_TOKEN="your-secret-token" python3 collectors/ncbi_datasets.py --taxons 7898,7742 --days 30
```

建议通过系统 cron 每天北京时间 `06:00` 运行一次，以便在 `08:00` 生成科研日报前完成入库与评分：

```cron
0 6 * * * cd /path/to/AIHOT && INGEST_TOKEN="..." python3 collectors/pubmed.py --days 7 --retmax 40
5 6 * * * cd /path/to/AIHOT && INGEST_TOKEN="..." python3 collectors/evoldir.py
10 6 * * * cd /path/to/AIHOT && INGEST_TOKEN="..." python3 collectors/ncbi_datasets.py --taxons 7898,7742 --days 30
```
