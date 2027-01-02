# EvoBioRadar Python 采集器

本目录提供 6 个零第三方依赖（仅使用 Python 3 标准库）的外部脚本，通过 EvoBioRadar 原生的 `POST /api/ingest/items` 接口（每批最多 50 条）或热点推送接口补充非 RSS/JSON 渠道的科研动态，以及按需执行历史回填与单篇 DOI 核查：

### 周期采集脚本（Mac mini 模式下由 `scripts/collector-loop.sh` 自动循环调度，无需手工配置宿主机 cron）

- `pubmed.py`：PubMed 近期文献检索推送（默认循环参数：`--days 3 --retmax 40`）
- `email_hot.py`：IMAP 只读学术邮件快讯与 Google Scholar 提醒采集（默认循环参数：`--days 3`，配置 `EMAIL_HOT_IMAP_*` 或 `GMAIL_SCHOLAR_IMAP_*` 后自动启用，0 Token）
- `ncbi_datasets.py`：NCBI Datasets 新发布基因组/数据资源采集（默认循环参数：`--days 7 --page-size 15`，也支持 `--taxons`）
- `evoldir.py`：EvolDir 进化生物学动态采集（默认循环参数：`--limit 30`）

### 按需回填与诊断工具

- `backfill_papers.py`：Europe PMC 按月分层回填核心期刊历史文献（支持 `--months`、`--limit`、`--per-month`、`--dry-run`）
- `enrich_scholarly.py`：传入单个 DOI，即时查询并打印 Crossref / OpenAlex / Europe PMC 三库元数据与 OA 状态（JSON 输出）

## 环境变量

- `INGEST_TOKEN`：与后端 `.env` 中配置的 `INGEST_TOKEN` 一致（至少 16 位）。
- `EVOBIORADAR_API_URL`：可选，默认 `http://localhost:3000`。
- `NCBI_API_KEY`：可选，提高 `pubmed.py` 调用 NCBI E-utilities 的速率限制。

> `industry/sources.json` 已预置 `external-evoldir` 与 `external-pubmed` 两个信源，且 `participation_mode` 已设为 `"editorial"`，首次执行 `seed.ts` 后即可直接推送并参与精选与日报。

## 使用方法

先试跑（不实际推送）：

```bash
python3 collectors/pubmed.py --dry-run --days 7 --retmax 20
python3 collectors/email_hot.py --dry-run --days 3
python3 collectors/evoldir.py --dry-run
python3 collectors/ncbi_datasets.py --dry-run --taxons 7898,7742 --days 30
python3 collectors/backfill_papers.py --dry-run --months 12 --per-month 10
```

正式推送与单篇核查：

```bash
INGEST_TOKEN="your-secret-token" python3 collectors/pubmed.py --days 7 --retmax 40
INGEST_TOKEN="your-secret-token" python3 collectors/email_hot.py --days 3
INGEST_TOKEN="your-secret-token" python3 collectors/evoldir.py
INGEST_TOKEN="your-secret-token" python3 collectors/ncbi_datasets.py --taxons 7898,7742 --days 30
python3 collectors/enrich_scholarly.py 10.1093/molbev/msad001
```

若未使用 `docker-compose.macmini.yml` 内置的 `collector` 容器，可通过系统 cron 每天北京时间 `06:00` 运行一次，以便在 `08:00` 生成科研日报前完成入库与评分：

```cron
0 6 * * * cd /path/to/EvoBioRadar && INGEST_TOKEN="..." python3 collectors/pubmed.py --days 3 --retmax 40
5 6 * * * cd /path/to/EvoBioRadar && INGEST_TOKEN="..." python3 collectors/evoldir.py --limit 30
10 6 * * * cd /path/to/EvoBioRadar && INGEST_TOKEN="..." python3 collectors/ncbi_datasets.py --days 7 --page-size 15
```
