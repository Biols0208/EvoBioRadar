# EvoBioRadar Mac mini 7×24h 部署与微信早报推送指南

Mac mini 非常适合作为 EvoBioRadar 的个人常驻服务器：**零月费、数据 100% 在本地磁盘、性能远超廉价 VPS，配合 Tailscale 可在手机/实验室/家中随时访问**。

---

## 一、Mac mini 防休眠设置（一次性）

在 Mac mini 终端执行：

```bash
# 永不休眠 + 断电来电自动重启 + 关闭硬盘休眠
sudo pmset -a sleep 0 displaysleep 10 disksleep 0 autorestart 1
```

同时在 **Docker Desktop → Settings → General** 中勾选 **Start Docker Desktop when you sign in**。

---

## 二、一键启动全自动 Stack（含 Python 定时采集器）

使用新增的 `docker-compose.macmini.yml` 覆盖配置（自动开启日志轮转、定时抓取、LLM 分析与 Python `collector` 容器）。首次启动前请先用 `node scripts/init-env.ts`（或手动编辑 `.env`）配置好必填的 `SESSION_SECRET`、`IMG_PROXY_SIGN_SECRET`、`LLM_API_KEY`，以及至少 16 位的 `INGEST_TOKEN`（`collector` 推送必填）：

```bash
cd /path/to/EvoBioRadar
docker compose -f docker-compose.yml -f docker-compose.macmini.yml up -d --build
```

查看运行状态：

```bash
docker compose -f docker-compose.yml -f docker-compose.macmini.yml ps
docker compose -f docker-compose.yml -f docker-compose.macmini.yml logs --tail=40 api worker collector
```

`collector` 容器会自动执行（调度逻辑与参数以 [`scripts/collector-loop.sh`](../scripts/collector-loop.sh) 为唯一真相源）：
- 每 **6 小时**（`COLLECTOR_FAST_INTERVAL_SEC`，默认 `21600`）：`pubmed.py --days 3 --retmax 40`，以及配置了 IMAP 邮箱凭据时自动执行 `email_hot.py --days 3`
- 每 **12 小时**（`COLLECTOR_SLOW_INTERVAL_SEC`，默认 `43200`）：`ncbi_datasets.py --days 7 --page-size 15`、`evoldir.py --limit 30`

（可选）如需开机自动拉起 Compose，把 [com.evobioradar.stack.plist](../deploy/macmini/com.evobioradar.stack.plist) 中的 `YOUR_USERNAME` 和 Docker 路径改好（Apple Silicon Mac mini 请先用 `which docker` 确认实际路径，常见为 `/opt/homebrew/bin/docker` 或 `/usr/local/bin/docker`），复制到 `~/Library/LaunchAgents/` 后执行 `launchctl load ~/Library/LaunchAgents/com.evobioradar.stack.plist`。

---

## 三、手机/外网安全访问：Tailscale（推荐，零公网暴露）

1. 在 Mac mini 和手机/笔记本上都安装 [Tailscale](https://tailscale.com/) 并登录同一账号。
2. 记下 Mac mini 的 Tailscale IP（如 `100.x.y.z`）或 MagicDNS 名称（如 `mac-mini.tailxxx.ts.net`）。
3. 在 `.env` 中把 `SITE_URL` 改为 `http://100.x.y.z:3000`（这样微信早报里的链接在手机上点开也能直接打开！），然后重建 `api` 和 `worker`：
   ```bash
   docker compose -f docker-compose.yml -f docker-compose.macmini.yml up -d --force-recreate api worker
   ```
4. 使用 Tailscale 时可保持 `EVOBIO_WRITE_PROTECT=false`；**若改用公网反代/域名暴露，务必设 `EVOBIO_WRITE_PROTECT=true`**。

---

## 四、每天早上 08:10 推送科研早报到微信（三选一）

EvoBioRadar 内置三种零封号风险的微信推送通道，**只需在 `.env` 里任填一种**，Worker 会在每天北京时间 **08:10** 自动推送「今日必读 + 我的研究高相关 + 软件/数据更新 + 新兴趋势速览」：

### 方案 1：企业微信群机器人（最稳定、免费、推荐）
1. 手机下载「企业微信」→ 个人新建一个只有自己的「公司/团队」→ 建一个内部群。
2. 群设置 → 群机器人 → 添加机器人 → 复制 Webhook 地址（`https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=...`）。
3. 在 **个人微信** 里关注「企业微信」插件即可直接在微信里收到消息。
4. 在 `.env` 填入：
   ```env
   WECHAT_WEBHOOK_URL=https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=你的KEY
   ```

### 方案 2：Server酱 Turbo / Server酱³（最简单，3 分钟配好）
1. 打开 https://sct.ftqq.com/ 微信扫码登录获取 SendKey（`SCT...` 或 `sctp...`）。
2. 在 `.env` 填入：
   ```env
   WECHAT_SERVERCHAN_SENDKEY=SCT你的SENDKEY
   ```

### 方案 3：PushPlus 推送加
1. 打开 https://www.pushplus.plus/ 微信扫码登录复制 Token。
2. 在 `.env` 填入：
   ```env
   WECHAT_PUSHPLUS_TOKEN=你的TOKEN
   ```

### 生效与立刻测试推送

```bash
# 让 api 与 worker 加载新的 .env
docker compose -f docker-compose.yml -f docker-compose.macmini.yml up -d --force-recreate api worker

# 查看识别到的通道状态
curl -s http://localhost:3000/api/site/evobio/notify/wechat/status

# 立刻测试发送一条今日早报到微信
curl -s -X POST http://localhost:3000/api/site/evobio/notify/wechat/test
```

> 若开启了 `EVOBIO_WRITE_PROTECT=true`，测试请求加上 `-H "Authorization: Bearer $INGEST_TOKEN"`。

---

## 五、日常维护与备份

- **开发机一键增量部署到 Mac mini**：在开发机运行 `bash scripts/deploy-macmini.sh`，通过 `rsync` 同步代码并重建远端容器（自动保护 Mac mini 上的 `.env` 与 `.data/`）。
- **个人科研数据本地双保险**：所有收藏、微信/网页剪藏 Markdown 原文与工作台数据都会持久化落盘到宿主机 `./.data/` 下的三个子目录，建议一并同步到 iCloud / 网盘 / NAS：
  - `./.data/bookmarks/`（收藏、标签与批注）
  - `./.data/clips/`（剪藏 Markdown 快照与附件）
  - `./.data/workspace/`（基金项目与精读工作台快照）
- **每周安全清理冗余缓存**（绝不碰 Docker volumes 和 `./.data/`）：
  ```bash
  ./scripts/cleanup.sh
  ```
