# EvoBioRadar 搭建、学科改造与共享手册（人工 + AI 编程助手通用）

本手册面向两类读者：
1. **想直接部署使用 EvoBioRadar 的科研人员**（5 分钟启动、导入公共文献种子库、按领域回填早期文献）。
2. **想基于本框架改造成自己学科雷达的人 / AI 编程助手**（Codex、Claude Code、Antigravity、Cursor 等），可直接复制第 6 节的 Prompt 一键驱动改造。

---

## 一、平台定位与目录地图

EvoBioRadar 是基于 `KKKKhazix/AIHOT` 深度定制的**科研前沿情报与知识管理平台**，保留了工程底座（Node.js 24、React Router v8、Fastify、PostgreSQL 17、Docker Compose），并扩展了科研专属能力（学术双评分、个人相关性独立画像、版本追踪、软件 Release 追踪、数据资源聚合、趋势突变检测、PI/实验室脉络、剪藏收集箱、在研基金与精读笔记）。

| 目录 / 文件 | 作用 | 改学科时是否必改 |
| :--- | :--- | :---: |
| `site/site.ts` | 站点名称、简介、栏目名、发布时间 | **必改** |
| `industry/sources.json` | 初始信源（Europe PMC、bioRxiv、arXiv、RSS 期刊、GitHub Release 等） | **必改** |
| `industry/taxonomy.ts` & `industry/topics.json` | 一级栏目分类、标签、专题词典 | **必改** |
| `industry/selection.ts` & `industry/prompts/` | 精选分数门槛、预筛/评分/摘要大模型提示词 | **必改** |
| `config/personal_interests.json` | **个人研究画像**（物种、主题权重、跨学科启发桥接） | **必改** |
| `config/research_topics.json` | 科研趋势追踪主题与 OpenAlex 10 年基线查询词 | **必改** |
| `config/focal_labs.json` | 重点关注的 PI / 实验室初始名单 | 推荐改 |
| `config/software_watchlist.json` | 重点追踪的生信/学科软件 GitHub 仓库 | 推荐改 |
| `modules/evobio/` | 科研核心扩展模块（后端 API、定时任务、前端界面、数据库迁移 `0310+`） | 按需改 |
| `collectors/` | 零第三方依赖的 Python 外部采集器（PubMed、NCBI Datasets、EvolDir、IMAP 邮件热点） | 按需改 |
| `scripts/` | 运维、迁移校验、安全清理、iOS 快捷指令生成、脱敏打包脚本 | 了解即可 |

---

## 二、5 分钟一键启动

### 1. 准备环境变量
```bash
node scripts/init-env.ts --llm-key your-api-key
```
`init-env.ts` 会生成 `.env` 并自动填充随机 `SESSION_SECRET`、`IMG_PROXY_SIGN_SECRET` 与 `POSTGRES_PASSWORD`。若宿主机未安装 Node.js，可改用 `cp .env.example .env`，并用 `openssl rand -hex 32` 手动生成上述两项签名密钥。

编辑 `.env`，确认以下关键项（生产模式缺少 `SESSION_SECRET` 或 `IMG_PROXY_SIGN_SECRET` 会拒绝启动）：

```env
# 站点访问地址（本地用 localhost；局域网/Tailscale 可填对应 IP 或域名）
SITE_URL=http://localhost:3000

# 生产模式必填签名密钥（使用 init-env.ts 会自动生成）
SESSION_SECRET=replace-with-openssl-rand-hex-32
IMG_PROXY_SIGN_SECRET=replace-with-openssl-rand-hex-32

# 数据库密码（建议改为随机字符串）
POSTGRES_PASSWORD=change-me-strong-password

# 采集与大模型开关（仅小写 true 生效）
COLLECT_ENABLED=true
MODEL_CALLS_ENABLED=true
LLM_BASE_URL=https://api.deepseek.com/v1
LLM_API_KEY=your-api-key
LLM_MODEL=deepseek-flash
LLM_EXTRA_JSON={"thinking":{"type":"disabled"}}

# 外部采集脚本推送密钥（至少 16 位；若不需要外部采集器可留空）
INGEST_TOKEN=replace-with-at-least-16-random-chars

# 可选：中国大陆若无法直连 Docker Hub，填写自己的镜像代理地址
# NODE_IMAGE=your-mirror.example.com/library/node:24-trixie-slim
# PYTHON_IMAGE=your-mirror.example.com/library/python:3.12-slim
# POSTGRES_IMAGE=your-mirror.example.com/library/postgres:17-alpine
# CADDY_IMAGE=your-mirror.example.com/library/caddy:2-alpine
# 注：Dockerfile 默认使用清华 APT 源与 npmmirror；海外服务器构建可传：
#   docker compose build --build-arg APT_MIRROR="" --build-arg NPM_REGISTRY="https://registry.npmjs.org"
```

### 2. 启动全栈服务
- **标准启动**（含 `db`、`setup`、`api`、`worker`）：
  ```bash
  docker compose up -d --build
  ```
- **24/7 服务器/Mac mini 模式**（额外启用日志轮转与 Python 定时 `collector` 容器）：
  ```bash
  docker compose -f docker-compose.yml -f docker-compose.macmini.yml up -d --build --remove-orphans
  ```
- 启动后访问 `http://localhost:3000`。可在 `/console` 查看 Token 消耗与信源健康状态。

---

## 三、导入他人共享的「公共文献种子库」（可选）

如果分享者额外提供了脱敏后的 `evobioradar_public_literature_seed.sql.gz`（仅包含公开论文元数据、主题统计、软件/数据资源与 PI 公开信息，**不含任何个人收藏、笔记、剪藏、基金项目或密钥**），可按以下两步导入：

```bash
# 1. 先启动服务并等待 setup 跑完所有数据库迁移
docker compose up -d --build
docker compose ps   # 确认 db healthy、api Up

# 2. 导入公共文献种子库（幂等执行，冲突自动跳过）
gunzip -c evobioradar_public_literature_seed.sql.gz | docker compose exec -T db psql -v ON_ERROR_STOP=1 -U aihot -d aihot
```

---

## 四、改造成你自己的学科领域（必改 6 处）

平台设计成**配置与代码解耦**，把 EvoBioRadar 改造成植物学、肿瘤学、生态学、材料计算、社会科学等任何领域，只需依次修改：

1. **站点品牌**：`site/site.ts`（名称、副标题、导航与日报标题）。
2. **学术信源**：`industry/sources.json`
   - Europe PMC 分组源：把 `ISSN:xxxx-xxxx` 替换为你学科的核心期刊 ISSN。
   - 预印本源：bioRxiv / medRxiv / arXiv 对应学科分类 RSS。
   - 软件更新源：`gh-*` 的 GitHub Releases 接口。
   - 也可直接在网页 `/all → 管理期刊` 中搜索并动态添加新期刊（支持自动补录近 3 年历史文献）。
3. **分类与专题词典**：`industry/taxonomy.ts` 与 `industry/topics.json`（一级栏目slug、中文名、标签别名）。
4. **筛选门槛与提示词**：`industry/selection.ts`（精选阈值 `featuredFloor`、`browseFloor`）和 `industry/prompts/`（把提示词中的学科背景替换为你的领域）。
5. **个人研究画像（核心差异化）**：`config/personal_interests.json`
   - `focalTaxa`：你的核心研究对象/物种/体系。
   - `topics`：你的长期研究主题与权重（直接影响「我的研究」相关度得分）。
   - `crossDisciplinaryBridges`：你想接收哪些“他山之石”跨领域启发。
6. **趋势、大佬与工具列表**：
   - `config/research_topics.json`（`openalexQuery` 用于自动拉取 OpenAlex 10 年历史基线）。
   - `config/focal_labs.json`（目标 PI 的姓名、机构提示与 ORCID）。
   - `config/software_watchlist.json`（目标开源工具 GitHub 仓库）。

修改完 `industry/` 或 `config/` 后重新运行：
```bash
docker compose up -d --build
```
注意：`scripts/seed.ts` 采用 `ON CONFLICT (id) DO NOTHING`，**仅自动插入新增 `id` 的信源**；若修改了已入库信源的 `url`/`config`/`tier`，需改用新 `id`、在 `/all` 或数据库中更新，或清库重建。`config/*.json`（软件、PI、趋势主题、个人画像）会在 `api` / `worker` 启动时自动同步并重算趋势与相关度。

---

## 五、常用高阶功能配置

- **省 Token 最佳实践**（`.env` 默认即为省钱模式）：
  - `EVOBIO_INSIGHTS_ENABLED=false`：全库定时后台不自动做 10 字段深度拆解（仅主动收藏 ★ 与手动 DOI 导入的学术文献会自动拆解，其余文献在详情页按需手动生成）。
  - `EVOBIO_SKIP_PREFILTER_JOURNALS=true`：核心期刊直通跳过预筛。
  - `EVOBIO_SKIP_LOW_SCORE_SUMMARY=true`：低分文献跳过 LLM 中文摘要。
  - `SKIP_LLM_FOR_BACKFILL=true`：所有历史回填论文 0 Token 入库。
- **按领域关键词回填早期历史文献（0 Token）**：
  - 打开 `/all → 管理期刊 → 按领域关键词回填早期历史文献`。
  - 支持选择全部在库期刊或某一个学科分组，自定义年份区间（如 `2015–2025`）与领域关键词，高被引优先分页拉取入库。
- **IMAP 邮箱 / Google Scholar 学术提醒接入**：
  - 配置 `.env` 中的 `EMAIL_HOT_IMAP_HOST/USER/PASS`（QQ/163/Gmail），把 Google Scholar 快讯或生物通/期刊邮件自动汇聚到 `/hot`（0 Token）。
- **iPhone 快捷指令剪藏（防微信公众号删文）**：
  - 运行 `python3 scripts/build-ios-shortcut.py --url "http://<你的服务器IP或域名>:3000/api/site/evobio/clips/quick" --token "<可选EVOBIO_CLIP_TOKEN>"` 生成并签名 AirDrop 快捷指令。
- **微信每日科研早报推送**：
  - 三选一配置 `WECHAT_WEBHOOK_URL`（企业微信群机器人）、`WECHAT_SERVERCHAN_SENDKEY`（Server酱）或 `WECHAT_PUSHPLUS_TOKEN`，每天北京时间 `08:10` 自动推送。
- **多 GitHub 账号 Star 同步**：
  - 在 `/software` 页面添加 GitHub 用户名（可选填 `GITHUB_TOKEN` 提高配额），每月自动去重同步你标星的学科工具仓库。

---

## 六、直接发给 Codex / Claude Code / Cursor / Antigravity 的改造 Prompt 模板

把下面整段复制到你的 AI 编程工具里，并替换 `【...】` 内容即可：

```text
请帮我将当前仓库（EvoBioRadar / AIHOT）改造成我自己的研究领域情报平台：
- 我的学科领域：【例如：植物逆境基因组学与表观遗传 / 肿瘤免疫微环境 / 流域生态水文】
- 我的核心研究对象：【例如：水稻、玉米、拟南芥】
- 我最关注的 6-10 个子方向：【例如：泛基因组、三维基因组、单细胞空间转录组、驯化与本地适应…】
- 我希望重点追踪的 15-25 本期刊（可帮我补全 ISSN）：【例如：Nature Plants, Molecular Plant, Plant Cell…】
- 我希望关注的 5-10 个开源软件 GitHub 仓库：【例如：…】
- 我希望关注的 5-10 位代表性 PI 与机构：【例如：…】

改造要求（请严格遵守仓库约束）：
1. 只修改学科配置与提示词（site/site.ts、industry/sources.json、industry/taxonomy.ts、industry/topics.json、industry/selection.ts、industry/prompts/、config/personal_interests.json、config/research_topics.json、config/focal_labs.json、config/software_watchlist.json），尽量不要破坏核心框架结构。
2. 所有后端 .ts 文件必须兼容 Node.js 24 原生 type-stripping（禁用 parameter properties、enum 等非 strip 语法），不要引入不必要的 npm 依赖。
3. 如新增数据库迁移，必须通过 `node scripts/check-migrations.ts` 检查。
4. 禁止在任何受跟踪文件中写入我的个人邮箱、内网/Tailscale IP、API Key 或私有镜像域名。
5. 完成后请运行以下自检并汇报结果：
   - `node scripts/check-migrations.ts`
   - `bash scripts/export-share-bundle.sh --check`
   - `python3 -m py_compile collectors/*.py`
   - 用 Node `stripTypeScriptTypes` 检查你修改过的 `.ts` 文件无语法错误
   - 校验所有修改过的 `.json` 文件可正常解析
```

---

## 七、安全脱敏打包与推 GitHub 指南

### 1. 隐私泄密自检（推 GitHub 或打包前必跑）
```bash
bash scripts/export-share-bundle.sh --check
```
会自动扫描是否存在私有镜像域、Tailscale/局域网 IP、个人邮箱、ORCID 示例、OpenAI/GitHub/Server酱 Token。

### 2. 导出脱敏后的「公共文献种子库」（在运行 Docker 的服务器上执行）
```bash
bash scripts/export-share-bundle.sh --db-only
```
生成 `share-bundle/evobioradar_public_literature_seed.sql.gz`：
- **包含**：公开信源、论文元数据/摘要/DOI、主题趋势统计、10 年基线、公开软件与数据资源、PI 公开轨迹。
- **彻底剔除**：个人收藏（`evobio_bookmarks`）、剪藏收集箱（`evobio_clips`）、研究笔记与基金项目、阅读反馈与权重校准、GitHub 绑定账号、邮箱热点、模型账单（`receipts`）与管理员账号。
- **额外清洗**：清空 `starred_by`、移除 `sources.config` 中可能的 `headers`/`token`/`apiKey`。

### 3. 一键生成干净代码分享包（自动排除 `.env` / `.data` / `.git` / `*.sql` / `*.shortcut`）
```bash
# 仅代码 + 配置 + 手册：
bash scripts/export-share-bundle.sh --bundle

# 代码包 + 同目录附带公共文献种子库：
bash scripts/export-share-bundle.sh --bundle --with-db share-bundle/evobioradar_public_literature_seed.sql.gz
```
产物位于 `share-bundle/` 目录（已被 `.gitignore` 忽略）。

### 4. 推送到 GitHub
仓库源码+资源仅约 **20 MB**（最大单文件为 `3.4 MB` 字体），远低于 GitHub 100 MB 单文件限制，可直接推送（注意确认 `.env` 和 `evobioradar_backup.sql` 未被暂存）：
```bash
bash scripts/export-share-bundle.sh --check
git status
git add .
git commit -m "chore: sanitize configs and add share guide"
git push -u origin main
```
> 若之前提交记录里曾包含 `.env` 或旧 SQL，建议只推全新仓库（或用 `git orphan` 分支干净发布），避免历史记录残留隐私信息。
