<div align="center">

# EvoBioRadar

**进化生物学前沿、生信方法与个人科研情报追踪平台**

<p>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-176b75?style=flat-square" alt="MIT License"></a>
  <img src="https://img.shields.io/badge/Node.js-24-176b75?style=flat-square&logo=nodedotjs&logoColor=white" alt="Node.js 24">
  <img src="https://img.shields.io/badge/PostgreSQL-17-176b75?style=flat-square&logo=postgresql&logoColor=white" alt="PostgreSQL 17">
  <img src="https://img.shields.io/badge/Docker-Compose-176b75?style=flat-square&logo=docker&logoColor=white" alt="Docker Compose">
  <a href="https://github.com/KKKKhazix/AIHOT"><img src="https://img.shields.io/badge/based%20on-AIHOT-202a30?style=flat-square" alt="Based on AIHOT"></a>
</p>

<p>
  <b>简体中文</b> · <a href="README.en.md">English</a>
</p>

<p>
  <a href="#项目渊源与致谢">致谢 AIHOT</a> ·
  <a href="#核心功能">核心功能</a> ·
  <a href="#快速启动">快速启动</a> ·
  <a href="#改造成你自己的学科">改造成你的学科</a> ·
  <a href="#目录结构与文档">文档</a>
</p>

<p>
  <img src="docs/assets/evobioradar-overview.png" alt="EvoBioRadar 核心工作流与功能全景" width="100%">
</p>

</div>

---

## 这是什么

**EvoBioRadar** 是一个面向科研人员自建的进化生物学与生物信息学前沿情报平台。它不仅仅是一个文献订阅器，而是围绕下面五个核心科研问题设计的个人知识雷达：

1. **最近发表了哪些真正值得精读的研究？**
2. **领域内正在出现哪些升温的新研究方向？**
3. **哪些研究提出了具有启发性的新假说、新证据边界或新实验设计？**
4. **哪些新发布的生信软件、算法和公开数据集值得尝试？**
5. **哪些其他类群/跨学科的研究思路可以迁移到自己的课题中？**

<a id="项目渊源与致谢"></a>

> **项目渊源与致谢**  
> EvoBioRadar 基于 **数字生命卡兹克** 开源的 **[AIHOT](https://github.com/KKKKhazix/AIHOT)** 项目深度二次开发而成。衷心感谢 AIHOT 提供了极其出色的工程底座——包括多信源采集、LLM 预筛与双次独立评分流水线、事件聚簇、日报/周报/月报汇编、预算熔断、MCP/Agent 接口以及优雅的 Web 阅读界面。  
> 本仓库严格保留原项目的 [`LICENSE`](LICENSE)（MIT）与 [`NOTICE`](NOTICE) 声明，未沿用 AIHOT 的名称与 Logo，并将核心业务重构为适合学术文献追踪与个人科研工作流的版本。

---

<a id="核心功能"></a>

## 核心功能（基于 AIHOT 的科研定制扩展）

| 模块 | 能力说明 |
| :--- | :--- |
| **双维度评价与个人画像** | 将「科学价值评分」与「个人研究相关性（`config/personal_interests.json`）」彻底分离，同时提供跨类群/跨学科启发桥接推荐 |
| **48+ 内置期刊与多深度回填** | 覆盖 Europe PMC 分组核心期刊（38 本 ISSN）、直连 RSS 顶刊（10 本）、bioRxiv / arXiv 预印本；支持 `/all` 动态添加新期刊并**按年游标分页全量补录近 3 年**（上限 500 篇/年，0 Token），以及**按领域关键词回填更早历史文献**（如 2015–2025） |
| **预印本转正与三库图谱补全** | 区分预印本、正式发表与收录时间；后台自动通过 Europe PMC / Crossref / OpenAlex 补全 DOI、引文数、机构与 OA 状态 |
| **研究趋势与 10 年基线** | 融合本地多窗口统计（1 个月 / 半年 / 1 年 / 2 年）与 OpenAlex 10 年历史基线，支持主题共现网络与独立团队数去噪 |
| **重点 PI / 实验室脉络** | 支持按姓名、ORCID 或 OpenAlex ID 追踪代表性学者，展示历年产出、研究方向演变、高被引奠基作与近期双语论文流，支持一键入库与按需拆解 |
| **生信软件与数据资源追踪** | 追踪重点开源软件 Release 更新（自动翻译简介与更新亮点）+ **多 GitHub 账号 Starred 项目每月去重同步**；聚合 NCBI Datasets 与 Figshare 新发布基因组/数据资源（自动双语标题） |
| **零 Token 热点与邮件快讯** | 内置精选科研 RSS/博客源，支持 **IMAP 只读采集**（生物通、期刊 eTOC、Google Scholar 学术快讯转发），按领域关键词轻度过滤直出，不消耗 LLM 额度 |
| **收藏、项目基金与精读笔记** | 全部采用本地 PostgreSQL + `.data/` JSON/Markdown 双重落盘（不怕清缓存）；支持 DOI/Zotero 批量导入、在研/申报基金项目关联、精读自由笔记、一键导出 BibTeX / Markdown |
| **微信防删文剪藏收集箱** | 独立保存微信公众号文章（DOM 清洗转精排 Markdown 快照）、AI 对话记录与本地 `.md`；支持 **7 类多标签智能分类**（含「文献解读」）及侧滑专注阅读抽屉；内置 iOS 快捷指令生成脚本 [`scripts/build-ios-shortcut.py`](scripts/build-ios-shortcut.py) |
| **4 层省 Token 门控与控制台** | `/console` 实时监控各步骤 Token 消耗、预估费用、失败原因与信源健康；默认开启高性价比模式（核心期刊免预筛、低分免摘要、回填 0 Token、10 字段创新思路拆解默认详情页手动按需触发） |
| **微信每日科研早报** | 支持企业微信群机器人 Webhook / Server酱 / PushPlus，每天北京时间 `08:10` 自动推送科研晨报 |

---

## 快速启动

环境要求：[Docker](https://docs.docker.com/get-started/get-docker/) + Docker Compose，以及一个兼容 OpenAI 接口的大模型 API Key（如 DeepSeek、通义千问、智谱等）。

### 1. 配置环境变量
```bash
git clone https://github.com/Biols0208/EvoBioRadar.git
cd EvoBioRadar
node scripts/init-env.ts --llm-key your-api-key
```
`init-env.ts` 会从 `.env.example` 生成 `.env`，并自动填充随机 `SESSION_SECRET`、`IMG_PROXY_SIGN_SECRET` 与 `POSTGRES_PASSWORD`（宿主机未安装 Node.js 时可改用 `cp .env.example .env`，并用 `openssl rand -hex 32` 生成上述两项签名密钥）。

编辑 `.env`，确认以下关键项（生产模式缺少 `SESSION_SECRET` 或 `IMG_PROXY_SIGN_SECRET` 会拒绝启动）：
```env
SITE_URL=http://localhost:3000
SESSION_SECRET=replace-with-openssl-rand-hex-32
IMG_PROXY_SIGN_SECRET=replace-with-openssl-rand-hex-32
POSTGRES_PASSWORD=change-me-strong-password

COLLECT_ENABLED=true
MODEL_CALLS_ENABLED=true
LLM_BASE_URL=https://api.deepseek.com/v1
LLM_API_KEY=your-api-key
LLM_MODEL=deepseek-flash
LLM_EXTRA_JSON={"thinking":{"type":"disabled"}}

# 外部采集脚本推送密钥（至少 16 位；启用 collector 容器或 Python 采集脚本时必填）
INGEST_TOKEN=replace-with-at-least-16-random-chars

# 可选：中国大陆可填写自己的 Docker 镜像代理地址
# NODE_IMAGE=your-mirror.example.com/library/node:24-trixie-slim
# PYTHON_IMAGE=your-mirror.example.com/library/python:3.12-slim
# POSTGRES_IMAGE=your-mirror.example.com/library/postgres:17-alpine
# CADDY_IMAGE=your-mirror.example.com/library/caddy:2-alpine
# 注：Dockerfile 默认使用清华 APT 源与 npmmirror；海外服务器构建可传：
#   docker compose build --build-arg APT_MIRROR="" --build-arg NPM_REGISTRY="https://registry.npmjs.org"
```

### 2. 启动服务
```bash
# 标准模式（db + setup + api + worker）
docker compose up -d --build

# 24/7 服务器 / Mac mini 模式（额外启用日志轮转与 Python 定时采集器容器）
docker compose -f docker-compose.yml -f docker-compose.macmini.yml up -d --build --remove-orphans
```
启动后访问 `http://localhost:3000`。管理与 Token 监控位于 `/console`，期刊管理与早期文献回填位于 `/all`。

### 3. 导入脱敏公共文献种子库（可选）
若从 Releases 获取了 `evobioradar_public_literature_seed.sql.gz`（仅含公开论文元数据、主题趋势、软件/数据资源与 PI 公开轨迹，不含任何个人数据或密钥）：
```bash
gunzip -c evobioradar_public_literature_seed.sql.gz | docker compose exec -T db psql -v ON_ERROR_STOP=1 -U aihot -d aihot
```

---

## 改造成你自己的学科

EvoBioRadar 将**学科知识与工程代码解耦**。只需调整以下 6 处配置即可迁移至植物学、肿瘤学、生态学、材料计算或社科领域：

- `site/site.ts` — 站点名称、栏目名与出刊时间
- `industry/sources.json` — 期刊 ISSN、预印本与软件 Release 信源
- `industry/taxonomy.ts` & `industry/topics.json` — 分类体系与专题词典
- `industry/selection.ts` & `industry/prompts/` — 精选门槛与大模型提示词
- `config/personal_interests.json` — 个人研究画像（研究对象、主题权重、跨学科桥接）
- `config/research_topics.json` / `focal_labs.json` / `software_watchlist.json` — 趋势、PI 与软件初始列表

> 📖 **完整配置指南与 AI 助手改造 Prompt**：详见 [`docs/SETUP-AND-CUSTOMIZE-GUIDE.md`](docs/SETUP-AND-CUSTOMIZE-GUIDE.md)，可直接把第 6 节的 Prompt 复制给 Codex、Claude Code、Cursor 或 Antigravity 一键完成学科迁移与自检。

---

## 目录结构与文档

```text
.
├── apps/               # Web 前端（React Router v8）、API 服务（Fastify，生产内嵌 SSR）、Worker 后台任务
├── packages/           # 共享契约与核心后端引擎（沿用并扩展自 AIHOT）
├── modules/evobio/     # EvoBioRadar 核心科研扩展（后端 API、定时任务、页面、迁移 0310+）
├── collectors/         # 零第三方依赖 Python 采集器（PubMed、NCBI Datasets、EvolDir、IMAP 邮件）
├── config/             # 个人研究画像、趋势主题、重点 PI 与关注软件清单
├── industry/           # 学术信源、分类词典、精选阈值与提示词
├── site/               # 站点元数据与更新日志
├── scripts/            # 迁移校验、安全清理、iOS 快捷指令构建、脱敏导出与 GitHub 发布向导
└── docs/               # 架构、部署与学科改造手册
```

常用文档：
- [`docs/SETUP-AND-CUSTOMIZE-GUIDE.md`](docs/SETUP-AND-CUSTOMIZE-GUIDE.md) — 搭建、学科改造、AI Prompt 模板与脱敏分享手册
- [`docs/macmini-deploy.md`](docs/macmini-deploy.md) — Mac mini 24/7 部署与 Tailscale 远程访问指南
- [`docs/architecture.md`](docs/architecture.md) · [`docs/selection.md`](docs/selection.md) · [`docs/sources.md`](docs/sources.md) — 底层引擎文档（来自上游 AIHOT）

常用维护脚本：
- `bash scripts/deploy-macmini.sh` — 开发机向 Mac mini 增量同步与容器重建（自动保护远端 `.env` 与 `.data/`）
- `bash scripts/export-share-bundle.sh --check` — 隐私泄密扫描
- `bash scripts/export-share-bundle.sh --db-only` — 仅导出脱敏公共文献种子库
- `bash scripts/publish-github.sh` — 脱敏导出并发布到独立 GitHub 目录的交互向导
- `bash scripts/cleanup.sh` — 安全清理缓存与 `.DS_Store`（不触碰数据库卷）

---

## 致谢与开源协议

- 特别致敬 **[KKKKhazix/AIHOT](https://github.com/KKKKhazix/AIHOT)**（数字生命卡兹克）：没有这套开放、清晰的引擎与提示词架构，就没有 EvoBioRadar。
- 本项目基于 **MIT License** 开源，详见 [`LICENSE`](LICENSE) 与 [`NOTICE`](NOTICE)。原项目中声明不纳入 MIT 授权的 `"AIHOT"` 名称与 Logo 均已移除替换；各期刊、预印本、数据库与 RSS 源所提供的论文元数据与摘要归原出版方所有。
