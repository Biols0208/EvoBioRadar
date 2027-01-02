# 部署

## 用 Docker（推荐）

需要一台装了 Docker（带 Compose）的机器。云服务器建议至少 2 核、4 GB 内存，构建镜像时要用到。

```bash
git clone https://github.com/Biols0208/EvoBioRadar.git
cd EvoBioRadar
node scripts/init-env.ts --llm-key <你的模型 API Key>
```

`init-env.ts` 会生成 `.env`，填好随机密钥。机器上没有 Node 的话，把 `.env.example` 复制成 `.env`，自己填 `SESSION_SECRET`、`IMG_PROXY_SIGN_SECRET`、`POSTGRES_PASSWORD`（各用 `openssl rand -hex 32` 生成）和 `LLM_API_KEY`。若启用外部 Python 采集器或 Mac mini 定时采集模式，还需填写至少 16 位的 `INGEST_TOKEN`（详见 [Mac mini 7×24h 部署指南](macmini-deploy.md)）。

启动前检查 `.env` 的 `SITE_URL`：本机试用保留 `http://localhost:3000`；部署到服务器时改成读者实际访问的地址。例如通过服务器 IP 访问时（把示例 IP 换成自己的）：

```dotenv
SITE_URL=http://192.0.2.10:3000
```

RSS、分享链接、站点地图和 Agent Markdown 中的绝对链接都使用这个值，不会随浏览器访问的地址自动改变。使用域名和 HTTPS 时按下方「配域名和 HTTPS」设置。

配置完成后启动：

```bash
docker compose up -d --build
```

启动后打开 `http://服务器地址:3000`。第一次启动会导入示范信源，一两分钟后开始出现内容；第一次导入的一百多条资料大约半小时处理完（每条都要预筛、评分、结构化、写标题摘要，再归组）。

`docker compose` 会起四个容器：`db`（PostgreSQL 17）、`setup`（每次启动先跑数据库迁移和种子数据，然后退出）、`api`（单进程同时提供网页 SSR、API、RSS 与 MCP，监听 3000 端口）、`worker`（抓取、模型处理、定时任务）。

### 在中国大陆的服务器上

- `Dockerfile` 默认已配置清华 APT 源（`APT_MIRROR=mirrors.tuna.tsinghua.edu.cn`）与 `npmmirror`（`NPM_REGISTRY=https://registry.npmmirror.com`）；海外服务器构建可显式切回官方源：`docker compose build --build-arg APT_MIRROR="" --build-arg NPM_REGISTRY="https://registry.npmjs.org"`，然后 `docker compose up -d`。
- 拉取 Docker 镜像慢，先在 `.env` 配置镜像代理（`NODE_IMAGE`、`PYTHON_IMAGE`、`POSTGRES_IMAGE`、`CADDY_IMAGE`）或给 Docker 配置镜像加速。
- 海外信源抓不到时，在 `.env` 里设置 `EGRESS_PROXY_URL`：抓信源和图片时走这个代理，调用模型接口不走。
- 对外提供网站服务需要先完成 ICP 备案，备案号填在 `site/site.ts` 的 `icp`。

### 配域名和 HTTPS

先把域名解析到服务器，然后在 `.env` 里设置：

```bash
SITE_URL=https://example.com
SITE_DOMAIN=example.com
PORT=127.0.0.1:3000        # 3000 端口只给本机的 Caddy 用，不直接对外
```

再用带 HTTPS 的方式启动，Caddy 会自动申请和续期证书：

```bash
docker compose --profile https up -d --build
```

已经有 Nginx 的话，不用 Caddy，把站点反向代理到 `http://127.0.0.1:3000`，带上 `proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;`、`proxy_set_header X-Forwarded-Proto $scheme;` 和 `proxy_set_header X-Real-IP $remote_addr;`。`SITE_URL` 一定要写成读者实际访问的地址：生成的链接、RSS、分享图和 MCP 都用它。

MCP 默认接受 `SITE_URL` 的主机以及 `localhost`、`127.0.0.1`、`[::1]`。额外主机用 `MCP_ALLOWED_HOSTS` 配置，以逗号分隔，例如 `extra.example:8443,[2001:db8::1]`。主机名不区分大小写，IPv6 必须加方括号；可带 0–65535 的十进制端口，匹配时忽略端口。包含路径、用户信息或非法端口的配置不会生效。`127.1` 等别名需要明确列入；此配置只影响 Host 校验，不扩大浏览器 Origin 许可。

前面有 Nginx、CDN 这类缓存时，要遵循应用返回的缓存期限（`Cache-Control`）：公开网页、导航数据、API、RSS、条目 Markdown、报告分享图、站点地图，以及接入说明 `/api/v1/agent` 和 `/openapi-v1.json`（五分钟到期后也要重新验证），都不要另加更长的缓存期，不要在到期后离线返回旧内容，也不要在转发旧响应时重新起算它的寿命；不要让代理和 CDN 叠加缓存动态内容。框架不代管自建站的 CDN，也不替它清缓存。

### 通知目的地

飞书报告推送需要同时在 `.env` 设置 `FEISHU_CONTENT_PUSH_ENABLED=true` 和报告群机器人的 `FEISHU_REPORT_WEBHOOK_URL`，并在数据库启用报告目的地。总开关只接受小写 `true`，配置地址和总开关不会自动启用目的地。修改 `.env` 后要让 worker 重新加载配置；Docker 部署在项目目录执行 `docker compose up -d --force-recreate worker`，非 Docker 部署重启 worker。启用后只推新发布的当期报告。

worker 启动时调用 `ensureContentTargets()` 建立默认目的地；报告群的键是 `feishu-reports`，新建时关闭，已有设置不会被覆盖。以下命令在项目目录执行，通过 worker 的数据库配置操作，不发送 webhook。先查询：

```bash
docker compose exec -T worker node --input-type=module -e '
import { listTargets } from "./packages/backend/src/admin/settings.ts";
import { closeDb } from "./packages/backend/src/db.ts";
try { console.log(await listTargets()); } finally { await closeDb(); }
'
```

如果列表中没有目标，先启动 worker 完成初始化，再查询。启用报告群：

```bash
docker compose exec -T worker node --input-type=module -e '
import { setTargetEnabled } from "./packages/backend/src/admin/settings.ts";
import { closeDb } from "./packages/backend/src/db.ts";
try { console.log(await setTargetEnabled("feishu-reports", true, "启用报告推送", "operator")); } finally { await closeDb(); }
'
```

把原因和操作者改成实际值；`reason` 必须有非空内容。关闭时把 `true` 改为 `false` 并填写关闭原因。目标不存在时返回 `null`。重复开启会保留原来的 `enabled_at`；关闭后重新开启会刷新该时间。每次对已有目标的操作都会写审计，动作分别是 `notify.enable` 和 `notify.disable`。

再次运行查询，确认目标的 `enabled` 和 `enabled_at`；再查询审计记录，确认操作人、原因、前后状态及动作：

```bash
docker compose exec -T worker node --input-type=module -e '
import { auditHistory } from "./packages/backend/src/audit.ts";
import { closeDb } from "./packages/backend/src/db.ts";
try { console.log(await auditHistory("notify-target:feishu-reports")); } finally { await closeDb(); }
'
```

非 Docker 部署在项目目录把以上命令的 `docker compose exec -T worker node` 换成 `node --env-file=.env`，并确保 `.env` 中的 `DATABASE_URL` 指向该站数据库。其他目的地用同样方法操作：飞书内容主群 `feishu-content-main`、镜像群 `feishu-content-mirror`，钉钉内容群 `dingtalk-content-main`；查询审计时也替换 `notify-target:` 后面的键。钉钉还需设置 `DINGTALK_CONTENT_PUSH_ENABLED=true` 和 `DINGTALK_PUSH_WEBHOOK_URL`，机器人启用加签时设置 `DINGTALK_PUSH_SECRET`。

### 更新

先按下方 [备份](#备份) 一节备份。构建完成后停止旧服务，再运行迁移和新版服务：

```bash
git pull
docker compose build
docker compose stop api worker
docker compose run --rm setup && docker compose up -d
```

迁移成功后再启动服务；迁移失败时先查看错误，不要继续启动。使用 HTTPS 配置的站点继续保留 `--profile https`；使用 Mac mini 覆盖配置的站点继续保留 `-f docker-compose.yml -f docker-compose.macmini.yml`（或直接使用 `bash scripts/deploy-macmini.sh`）。旧的 API 和 worker 要在迁移前停下：迁移可能删表删列，旧代码还在跑会出错；正常关闭 worker 会等进行中的付费调用收尾（最长三分多钟）。非 Docker 部署也按“备份、构建、停止 API/worker、迁移（`scripts/migrate.ts`）、种子数据（`scripts/seed.ts`）、启动”的顺序更新。

新迁移遇到长期占锁会报出文件名和等待超时，先处理占锁事务，再重跑 setup，不要跳过迁移或改写迁移账本。并发索引创建中断可能留下无效索引：核实报错中的对象后，用 `DROP INDEX CONCURRENTLY <索引名>` 清理该失败索引再重跑；有效但定义不同的同名索引须先核对差异。这些保护不改变上述 Docker 更新顺序，跨旧版本升级仍可能执行历史上的破坏性迁移。

各版本的详细变更记录见 `site/changelog.json` 及站内 `/changelog` 页面。

### 备份

在 `.env` 里配置 `DB_BACKUP_STORE_*`（任何 S3 兼容的对象存储），每天 04:10 自动备份到那里。`DB_BACKUP_STORE_SECRET_ID`、`DB_BACKUP_STORE_SECRET_KEY`、`DB_BACKUP_STORE_BUCKET`、`DB_BACKUP_STORE_REGION` 四项都要填；不填 `DB_BACKUP_STORE_DOMAIN` 时按腾讯云 COS 拼地址（`<桶名>.cos.<地域>.myqcloud.com`），用其他 S3 兼容存储时，把这个存储桶的访问域名（含桶名，例如 AWS S3 的 `<桶名>.s3.<地域>.amazonaws.com`）填进 `DB_BACKUP_STORE_DOMAIN`。

一次完整备份包含同一时间戳的数据库 `.dump` 和文件包 `.tar.gz`，文件名取自数据库名：Docker 里数据库叫 `aihot`，所以是 `aihot-<时间>.dump` 和 `aihot-files-<时间>.tar.gz`。文件包保留 `uploads/` 以及仍存本地的 `feedback-screenshots/`，不包含图片缓存或本地备份目录；这些目录里没有文件时只有 `.dump`。已经转发到飞书的图片只保留数据库中的外部引用，文件包不保存飞书上的图片。

**说明**：配置了 `DB_BACKUP_STORE_*` 对象存储后，上述每日文件包 `.tar.gz` 除 `uploads/` 与 `feedback-screenshots/` 外，也已自动纳入 EvoBioRadar 的个人科研数据目录 `bookmarks/`、`clips/`（含剪藏 Markdown 原文）与 `workspace/`；若未配置对象存储，仍建议将宿主机 `./.data/{bookmarks,clips,workspace}/` 纳入本地或云盘同步（见 [Mac mini 部署指南](macmini-deploy.md#五日常维护与备份)）。此外，Linux 宿主机首次启动前建议预先创建并赋权目录，避免容器内非特权 `USER node`（UID 1000）无写入权限：

```bash
mkdir -p .data/bookmarks .data/workspace .data/clips && chown -R 1000:1000 .data
```

每个文件只上传一次，放在一个前缀下：每月 1 日放 `monthly/`，周日放 `weekly/`，其他日子放 `daily/`。可以在对象存储里按前缀设不同的过期时间。

恢复时同时取回这一对文件（只有 `.dump` 的就只恢复数据库）：使用与数据库版本兼容的 `pg_restore` 将 `.dump` 恢复到空数据库，再把文件包解压到数据目录根目录（Docker 中为 `/data`，非 Docker 使用 `AIHOT_DATA_DIR`，默认 `.data`），保留包内的子目录结构，并确保运行进程可读取这些文件。只恢复数据库不能找回仍由 `local:` 引用的反馈截图；旧备份中没有包含的文件也无法凭数据库引用恢复。

下面的手动导出只包含数据库，不包含上述附件目录：

```bash
docker compose exec -T db pg_dump -U aihot aihot | gzip > myhot-$(date +%F).sql.gz
```

数据都在三个 Docker 卷里：`db`（数据库）、`data`（上传的图片、图片缓存、本地备份）、`caddy`（证书）。`docker compose down` 不会删除它们；`docker compose down -v` 会。

### 看日志

```bash
docker compose logs -f --tail 100 api worker
```

`/console` 页面可实时查看各步骤 Token 消耗、付费预算上限、未知回执放行与信源抓取健康状态；期刊与信源管理位于 `/all`。

## 花多少钱

- **模型**：每条新资料先预筛一次；过了预筛的再评两次分、做一次结构化、写一次标题摘要，然后归组（有相近的报道时才调用），另外还有事件综述、周报月报的总述和精选的全文翻译。空正文、纯链接的 X 帖子不调用写作或翻译模型。日报按规则编排，不调用模型。`/console` 页面可查看每一步的调用次数、输入输出 token 数和预估费用。
- **付费采集**（X、公众号、Jina）：按请求计费，默认不启用，填了 key 才会用。
- 所有付费服务都有每分钟、每小时、每天的调用上限（可在 `/console` 的预算上限面板调整），超过就暂停，不会一夜之间刷爆账单。填 0 表示立即停用这个服务。

想省钱，按这个顺序来：

1. 先看 `/console` 页面，每一步的调用次数和输入输出 token 都在那里，找出大头再动手。
2. 确认关了思考模式：思考过程按输出 token 计费，`.env.example` 里的 `LLM_EXTRA_JSON` 写了怎么关。
3. 量大的步骤换便宜的模型：`.env` 里可以每一步单独选（`PREFILTER_MODEL`、`SCORE_MODEL`、`STRUCTURE_MODEL`……）。换评分模型之前，用 `scripts/eval-selection.ts` 在同一批样本上比一比，别省了钱却选不准。
4. 少放进无关的资料：花费基本跟每天进来的条数成正比。综合新闻站尽量只订和你方向相关的栏目，在 `/all` 或 `/console` 中调低更新频率、暂停量大却很少入选的信源。

## 不用 Docker

需要 Node.js 24.11 以上和 PostgreSQL 16 或 17，系统用 Linux 或 macOS；Windows 上请在 WSL2 里运行，或者用上面的 Docker 方式。

```bash
npm ci
node scripts/init-env.ts --llm-key <你的模型 API Key>
createdb evobioradar
```

在 `.env` 里加上：

```bash
DATABASE_URL=postgres://你的用户名@127.0.0.1:5432/evobioradar
```

然后：

```bash
node --env-file=.env scripts/migrate.ts
node --env-file=.env scripts/seed.ts
npm run build -w @aihot/web

NODE_ENV=production API_PORT=3000 node --env-file=.env apps/api/src/main.ts   # 网页与接口，3000 端口
NODE_ENV=production node --env-file=.env apps/worker/src/main.ts              # 后台任务
```

两个进程都要带 `NODE_ENV=production`。api 和 worker 不带它就按开发环境运行：启动时不检查生产密钥，开发模式下若未预先构建网页会仅提供 API。

图片缓存文件默认由 API 返回。自行部署时，只有 API 前方的同机 Nginx 已配置缓存文件的内部转发和代理请求头，才在 API 进程的环境中设置 `MEDIA_ACCEL_REDIRECT=1`。

两个进程要一直运行，生产环境用 systemd 或 pm2 守护（守护配置里同样设 `NODE_ENV=production`）。停止 worker 时给它 515 秒（systemd 的 `TimeoutStopSec=515`、pm2 的 `kill_timeout: 515000` 和 `treekill: false`），覆盖队列的 470 秒排空和数据库清理；systemd 还需设 `KillMode=mixed`，只先通知主进程停止接任务，让正在备份的 `pg_dump`、`tar` 自然完成。被提前杀掉的调用结果不明，要等至少半小时自动放行后才会重试。

开发时用带热更新的方式：`npm run dev:api`、`npm run dev:worker`、`npm run dev:web`。
