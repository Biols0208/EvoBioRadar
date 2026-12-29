#!/usr/bin/env bash
# EvoBioRadar MacBook -> Mac mini 一键同步与部署向导脚本（不含任何个人 IP/账号，可安全公开）
#
# 首次保存本机目标地址（写入被忽略的 .deploy.macmini.local，不进 Git / 不进打包）：
#   bash scripts/deploy-macmini.sh --host <user@ip> --dir ~/EvoBioRadar --save
#
# 日常更新部署只需一条命令：
#   bash scripts/deploy-macmini.sh
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT_DIR"

LOCAL_CONF="$ROOT_DIR/.deploy.macmini.local"
if [[ -f "$LOCAL_CONF" ]]; then
  # shellcheck disable=SC1090
  source "$LOCAL_CONF"
fi

MACMINI_HOST="${MACMINI_HOST:-}"
MACMINI_DIR="${MACMINI_DIR:-~/EvoBioRadar}"
SAVE_CONF=0
DRY_RUN=0
SYNC_ONLY=0
NO_BUILD=0
SHOW_LOGS=0

print_guide() {
  cat <<'EOF'
============================================================
  EvoBioRadar MacBook -> Mac mini 同步与部署完整指南
============================================================

一、首次配置（只需做一次）
  把你的 Mac mini SSH 地址保存到本地忽略文件 .deploy.macmini.local：
    bash scripts/deploy-macmini.sh --host <用户名>@<局域网或Tailscale_IP> --dir ~/EvoBioRadar --save

  同时确认 Mac mini 的 ~/EvoBioRadar/.env 里已保留你的配置（尤其是若使用国内镜像代理）：
    NODE_IMAGE=<你的镜像代理>/library/node:24-trixie-slim
    PYTHON_IMAGE=<你的镜像代理>/library/python:3.12-slim
    POSTGRES_IMAGE=<你的镜像代理>/library/postgres:17-alpine
    CADDY_IMAGE=<你的镜像代理>/library/caddy:2-alpine
  （rsync 会自动排除 .env、.data 和数据库卷，不会覆盖服务器配置与数据。）

二、日常使用
  bash scripts/deploy-macmini.sh              # 同步代码 + 远程重建重启 + 健康检查
  bash scripts/deploy-macmini.sh --dry-run    # 仅预览将会同步/删除的文件，不动服务器
  bash scripts/deploy-macmini.sh --sync-only  # 只同步文件，不重启 Docker
  bash scripts/deploy-macmini.sh --no-build   # 同步并重启，但不重新 --build 镜像
  bash scripts/deploy-macmini.sh --logs       # 部署后顺带查看 api/worker/collector 最近日志

三、可选参数
  --host <user@host>   临时指定或配合 --save 保存远程 SSH 地址
  --dir <remote_dir>   临时指定或配合 --save 保存远程目录（默认 ~/EvoBioRadar）
  --save               将 --host 和 --dir 保存到 .deploy.macmini.local（已加入忽略列表）
  -h, --help           显示本指南

四、常见小提示
  1) 如果 Mac mini 出现镜像拉取超时，请检查 ~/EvoBioRadar/.env 是否配好上面 4 个 *_IMAGE 变量。
  2) 若刚在终端看到 "child setpgid ... Operation not permitted"，那是 macOS 无害提示，忽略即可。
  3) 在 Mac mini 上测试稳定后，再回到 MacBook 执行 bash scripts/publish-github.sh 同步发布 GitHub。
============================================================
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --host)
      [[ $# -ge 2 ]] || { echo "错误：--host 需要提供 user@host" >&2; exit 1; }
      MACMINI_HOST="$2"
      shift 2
      ;;
    --dir)
      [[ $# -ge 2 ]] || { echo "错误：--dir 需要提供远程目录路径" >&2; exit 1; }
      MACMINI_DIR="$2"
      shift 2
      ;;
    --save)
      SAVE_CONF=1
      shift
      ;;
    --dry-run)
      DRY_RUN=1
      shift
      ;;
    --sync-only)
      SYNC_ONLY=1
      shift
      ;;
    --no-build)
      NO_BUILD=1
      shift
      ;;
    --logs)
      SHOW_LOGS=1
      shift
      ;;
    -h|--help)
      print_guide
      exit 0
      ;;
    *)
      echo "未知参数：${1}（使用 --help 查看完整指引）" >&2
      exit 1
      ;;
  esac
done

if [[ -z "$MACMINI_HOST" ]]; then
  cat <<'EOF'
提示：尚未配置 Mac mini SSH 地址。请先运行一次：
  bash scripts/deploy-macmini.sh --host <用户名>@<Mac_mini_IP> --dir ~/EvoBioRadar --save

保存后再直接运行：
  bash scripts/deploy-macmini.sh
（详细说明请运行：bash scripts/deploy-macmini.sh --help）
EOF
  exit 0
fi

if [[ "$SAVE_CONF" -eq 1 ]]; then
  cat > "$LOCAL_CONF" <<EOF
# Local Mac mini deploy target (gitignored & never bundled)
MACMINI_HOST='${MACMINI_HOST}'
MACMINI_DIR='${MACMINI_DIR}'
EOF
  echo "已保存到本地忽略文件：${LOCAL_CONF}"
fi

RSYNC_FLAGS=(-avz --delete)
if [[ "$DRY_RUN" -eq 1 ]]; then
  RSYNC_FLAGS=(-avzn --delete)
fi

RSYNC_EXCLUDES=(
  --exclude '.git'
  --exclude 'node_modules'
  --exclude 'apps/web/node_modules'
  --exclude 'apps/web/build'
  --exclude 'apps/web/.react-router'
  --exclude '.env'
  --exclude '.env.*'
  --exclude '.data'
  --exclude '__pycache__'
  --exclude '*.pyc'
  --exclude '*.pyo'
  --exclude 'share-bundle'
  --exclude '.privacy-deny.txt'
  --exclude '.deploy.macmini.local'
  --exclude '.DS_Store'
  --exclude '/*.sql'
  --exclude '/*.sql.gz'
  --exclude '*.sql.bak'
  --exclude 'deploy/*.shortcut'
)

echo "==> [1/4] 部署计划"
echo "    本地目录：${ROOT_DIR}/"
echo "    远程目标：${MACMINI_HOST}:${MACMINI_DIR}/"
echo "    保护排除：.env / .data / .git / node_modules / share-bundle / 根目录 *.sql / *.shortcut / .deploy.macmini.local"
if [[ "$DRY_RUN" -eq 1 ]]; then
  echo "    运行模式：DRY-RUN（仅预览文件差异，不会改动服务器）"
elif [[ "$SYNC_ONLY" -eq 1 ]]; then
  echo "    运行模式：仅同步文件（跳过 Docker 重建重启）"
elif [[ "$NO_BUILD" -eq 1 ]]; then
  echo "    运行模式：同步 + 重启（跳过 --build）"
else
  echo "    运行模式：同步 + 远程重建重启 + 健康检查"
fi

echo ""
echo "==> [2/4] 使用 rsync 同步文件..."
rsync "${RSYNC_FLAGS[@]}" "${RSYNC_EXCLUDES[@]}" "${ROOT_DIR}/" "${MACMINI_HOST}:${MACMINI_DIR}/"

if [[ "$DRY_RUN" -eq 1 ]]; then
  echo ""
  echo "演练完成，未修改 Mac mini 上的任何文件。"
  exit 0
fi

if [[ "$SYNC_ONLY" -eq 1 ]]; then
  echo ""
  echo "文件同步完成（--sync-only：未重启 Docker）。"
  exit 0
fi

UP_ARGS="up -d --remove-orphans"
if [[ "$NO_BUILD" -eq 0 ]]; then
  UP_ARGS="up -d --build --remove-orphans"
fi

echo ""
echo "==> [3/4] 远程重建并启动 Docker 服务..."
ssh "$MACMINI_HOST" "cd ${MACMINI_DIR} && docker compose -f docker-compose.yml -f docker-compose.macmini.yml ${UP_ARGS}"

echo ""
echo "==> [4/4] 检查容器状态与接口健康..."
ssh "$MACMINI_HOST" "cd ${MACMINI_DIR} && docker compose -f docker-compose.yml -f docker-compose.macmini.yml ps && for i in 1 2 3 4 5; do if curl -sf http://127.0.0.1:3000/api/site/meta >/dev/null; then echo 'HEALTH CHECK: OK (http://127.0.0.1:3000)'; exit 0; fi; sleep 3; done; echo 'HEALTH CHECK: 等待超时，请用 --logs 查看启动日志' >&2; exit 1"

if [[ "$SHOW_LOGS" -eq 1 ]]; then
  echo ""
  echo "==> 最近服务日志（api / worker / collector）"
  ssh "$MACMINI_HOST" "cd ${MACMINI_DIR} && docker compose -f docker-compose.yml -f docker-compose.macmini.yml logs --tail=40 api worker collector"
fi

echo ""
echo "部署完成！若验证无误，可随时在 MacBook 执行：bash scripts/publish-github.sh"
