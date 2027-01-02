#!/usr/bin/env bash
# EvoBioRadar 脱敏导出与 GitHub 发布向导脚本（可安全随仓库公开，不含任何个人信息）
#
# 用法示例：
#   bash scripts/publish-github.sh --help              # 查看完整中文操作指引
#   bash scripts/publish-github.sh --dry-run           # 演练检查，不改动发布目录也不推送
#   bash scripts/publish-github.sh                     # 交互式：检查 → 打包 → 覆盖发布目录 → 确认提交推送
#   bash scripts/publish-github.sh -m "feat: update"   # 指定提交说明
#   bash scripts/publish-github.sh --proxy http://127.0.0.1:7890  # 临时指定代理
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT_DIR"

PUBLISH_DIR="${GITHUB_PUBLISH_DIR:-$HOME/EvoBioRadar-github}"
ARCHIVE_PATH="$ROOT_DIR/share-bundle/evobioradar-share-clean.tar.gz"
COMMIT_MSG=""
PROXY_URL=""
NO_PUSH=0
DRY_RUN=0
ASSUME_YES=0

print_guide() {
  cat <<'EOF'
============================================================
  EvoBioRadar 脱敏导出与 GitHub 发布完整指南
============================================================

一、日常工作流（建议）
  1) 日常修改与测试都在开发目录完成，并先 rsync 部署到服务器验证。
  2) 确认无误后，回到开发目录执行本脚本：
       bash scripts/publish-github.sh
     脚本会自动完成：
       [1/6] 隐私泄密扫描（export-share-bundle.sh --check）
       [2/6] 生成干净代码包（排除 .git / .env / .data / *.sql / *.shortcut）
       [3/6] 校验独立发布目录（默认 ~/EvoBioRadar-github）及 Git 状态
       [4/6] 清空发布目录旧文件（保留 .git）并解压最新脱敏代码
       [5/6] 在发布目录二次隐私扫描，配置 HTTP/1.1 防断流，展示改动摘要
       [6/6] 经你确认后执行 git add -A && git commit && git push origin main

二、常用参数
  -m, --message <说明>   指定 commit 提交说明（不传则交互输入）
  -d, --dir <路径>       指定独立 GitHub 发布目录（默认 ~/EvoBioRadar-github）
  --proxy <URL>          指定本次 Git 推送代理（如 http://127.0.0.1:7890）
  --no-push              只提交到本地发布目录，不执行 git push
  --dry-run              演练模式：只做隐私检查和步骤预览，不修改发布目录
  -y, --yes              跳过提交前确认提示
  -h, --help             显示本指南

三、常见网络与多账号排障（留档备忘）
  1) 本机有多个 GitHub 账号时（避免 403 串号）：
       cd ~/EvoBioRadar-github
       git config credential.useHttpPath true
       git remote set-url origin https://<目标用户名>@github.com/<目标用户名>/<仓库名>.git
     提示输入 Password 时粘贴 Personal Access Token（PAT），而非网页密码：
       - Fine-grained Token：Repository access 不能停留在 Public Repositories (read-only)，
         需改为 Only select repositories（选定该仓库）或 All repositories，
         然后 Repository permissions -> Contents 设为 Read and write（改 workflow 时再加 Workflows: Read and write）。
       - Classic Token：勾选 repo（及 workflow）。

  2) 清除旧的错误缓存 Token（macOS 钥匙串）：
       printf "protocol=https\nhost=github.com\npath=<用户名>/<仓库名>.git\n\n" | git credential-osxkeychain erase

  3) 遇到 "Error in the HTTP2 framing layer" 或超时断流：
       cd ~/EvoBioRadar-github
       git config http.version HTTP/1.1
       git config http.postBuffer 524288000
       git config http.proxy  http://127.0.0.1:<你的代理端口>
       git config https.proxy http://127.0.0.1:<你的代理端口>

  4) 可选：附带分享「脱敏公共文献种子库」（上传到 GitHub Releases，不要 commit 进 Git）：
     在运行 Docker 的服务器上执行：
       bash scripts/export-share-bundle.sh --db-only
     然后把生成的 share-bundle/evobioradar_public_literature_seed.sql.gz 拖到
     GitHub 仓库右侧 Releases -> Draft a new release 附件中即可。
     （自动剔除收藏、剪藏、笔记、基金、反馈、GitHub 账号、邮箱热点、账单与管理员表。）
============================================================
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    -m|--message)
      [[ $# -ge 2 ]] || { echo "错误：--message 需要提供提交说明" >&2; exit 1; }
      COMMIT_MSG="$2"
      shift 2
      ;;
    -d|--dir)
      [[ $# -ge 2 ]] || { echo "错误：--dir 需要提供目录路径" >&2; exit 1; }
      PUBLISH_DIR="$2"
      shift 2
      ;;
    --proxy)
      [[ $# -ge 2 ]] || { echo "错误：--proxy 需要提供代理地址" >&2; exit 1; }
      PROXY_URL="$2"
      shift 2
      ;;
    --no-push)
      NO_PUSH=1
      shift
      ;;
    --dry-run)
      DRY_RUN=1
      shift
      ;;
    -y|--yes)
      ASSUME_YES=1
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

if [[ "$DRY_RUN" -eq 0 ]] && command -v node >/dev/null 2>&1 && [[ -f "$ROOT_DIR/scripts/sync-changelog.ts" ]]; then
  echo "==> [0/6] 自动校验并同步更新日志（site/changelog.json）..."
  node "$ROOT_DIR/scripts/sync-changelog.ts"
  echo ""
fi

echo "==> [1/6] 执行开发目录隐私泄密扫描..."
bash "$ROOT_DIR/scripts/export-share-bundle.sh" --check

if [[ "$DRY_RUN" -eq 1 ]]; then
  echo ""
  echo "==> [DRY-RUN 演练模式] 后续将按顺序执行："
  echo "    [2/6] bash scripts/export-share-bundle.sh --bundle -> $ARCHIVE_PATH"
  echo "    [3/6] 校验独立发布目录：$PUBLISH_DIR (含 .git)"
  echo "    [4/6] 清空 $PUBLISH_DIR 下除 .git 外的旧文件，解压最新脱敏代码包"
  echo "    [5/6] 二次执行隐私扫描，配置 HTTP/1.1 + postBuffer${PROXY_URL:+ + proxy=$PROXY_URL}，展示 git status / diff"
  if [[ "$NO_PUSH" -eq 1 ]]; then
    echo "    [6/6] git add -A && git commit（--no-push：跳过推送）"
  else
    echo "    [6/6] git add -A && git commit && git push origin main"
  fi
  echo ""
  echo "演练完成，未修改任何文件。"
  exit 0
fi

echo ""
echo "==> [2/6] 生成干净脱敏代码包..."
bash "$ROOT_DIR/scripts/export-share-bundle.sh" --bundle

echo ""
echo "==> [3/6] 校验独立 GitHub 发布目录：$PUBLISH_DIR"
if [[ ! -d "$PUBLISH_DIR/.git" ]]; then
  cat <<EOF
提示：尚未在 $PUBLISH_DIR 检测到 Git 仓库。
请按以下首次初始化步骤操作完成后，再重新运行本脚本：

  mkdir -p "$PUBLISH_DIR"
  tar -xzf "$ARCHIVE_PATH" -C "$PUBLISH_DIR"
  cd "$PUBLISH_DIR"
  git init -b main
  git config credential.useHttpPath true
  git config http.version HTTP/1.1
  git config http.postBuffer 524288000
  git add .
  git commit -m "feat: initial public release of EvoBioRadar"
  git remote add origin https://<你的用户名>@github.com/<你的用户名>/<仓库名>.git
  git push -u origin main

（详细排障与 Token 权限说明请运行：bash scripts/publish-github.sh --help）
EOF
  exit 0
fi

echo ""
echo "==> [4/6] 同步最新脱敏代码到 ${PUBLISH_DIR}（保留 .git）..."
# 安全检查：防止误操作清空根目录、HOME 或当前开发目录
RESOLVED_PUBLISH="$(cd "$PUBLISH_DIR" && pwd)"
RESOLVED_ROOT="$(cd "$ROOT_DIR" && pwd)"
if [[ -z "$RESOLVED_PUBLISH" || "$RESOLVED_PUBLISH" == "/" || "$RESOLVED_PUBLISH" == "$HOME" || "$RESOLVED_PUBLISH" == "$RESOLVED_ROOT" || "$RESOLVED_ROOT" == "$RESOLVED_PUBLISH/"* ]]; then
  echo "错误：发布目录路径不安全（${RESOLVED_PUBLISH}），严禁指向根目录、HOME 或当前开发目录，已中止。" >&2
  exit 1
fi
DIRTY_BEFORE="$(git -C "$RESOLVED_PUBLISH" status --porcelain || true)"
if [[ -n "$DIRTY_BEFORE" && "$ASSUME_YES" -eq 0 ]]; then
  echo "警告：目标发布目录 ${RESOLVED_PUBLISH} 存在未提交或未跟踪的本地文件：" >&2
  printf '%s\n' "$DIRTY_BEFORE" >&2
  read -r -p "继续同步将清空该目录下除 .git 外的所有内容，是否继续？[y/N]: " WIPE_CONFIRM || true
  if [[ ! "$WIPE_CONFIRM" =~ ^[Yy]$ ]]; then
    echo "已取消同步，未修改 ${RESOLVED_PUBLISH}。"
    exit 0
  fi
fi
find "$RESOLVED_PUBLISH" -mindepth 1 -maxdepth 1 ! -name '.git' -exec rm -rf {} +
tar -xzf "$ARCHIVE_PATH" -C "$RESOLVED_PUBLISH"

echo ""
echo "==> [5/6] 在发布目录二次扫描隐私并检查改动..."
# 注意：不在 || 左侧使用子 Shell，避免 Bash 下子 Shell 内 set -e 被禁用导致扫描失败继续往下执行
(cd "$RESOLVED_PUBLISH" && bash scripts/export-share-bundle.sh --check)
git -C "$RESOLVED_PUBLISH" config http.version HTTP/1.1
git -C "$RESOLVED_PUBLISH" config http.postBuffer 524288000
if [[ -n "$PROXY_URL" ]]; then
  git -C "$RESOLVED_PUBLISH" config http.proxy "$PROXY_URL"
  git -C "$RESOLVED_PUBLISH" config https.proxy "$PROXY_URL"
  echo "已配置发布目录代理：${PROXY_URL}"
fi
echo ""
echo "--- 当前分支与远程 ---"
git -C "$RESOLVED_PUBLISH" branch --show-current
git -C "$RESOLVED_PUBLISH" remote -v
echo ""
echo "--- 变更摘要 ---"
if [[ -z "$(git -C "$RESOLVED_PUBLISH" status --porcelain)" ]]; then
  echo "无新变更，与当前发布目录完全一致，无需提交推送。"
  exit 0
fi
git -C "$RESOLVED_PUBLISH" status -s
echo ""
git -C "$RESOLVED_PUBLISH" diff --stat || true

echo ""
echo "==> [6/6] 提交并推送到 GitHub..."
DEFAULT_MSG="chore: sync EvoBioRadar update ($(date '+%Y-%m-%d'))"
if [[ -z "$COMMIT_MSG" ]]; then
  if [[ "$ASSUME_YES" -eq 1 ]]; then
    COMMIT_MSG="$DEFAULT_MSG"
  else
    read -r -p "请输入 commit 说明 [默认: ${DEFAULT_MSG}]: " INPUT_MSG || true
    COMMIT_MSG="${INPUT_MSG:-$DEFAULT_MSG}"
  fi
fi

if [[ "$ASSUME_YES" -eq 0 ]]; then
  read -r -p "确认以「${COMMIT_MSG}」提交$( [[ "$NO_PUSH" -eq 0 ]] && echo "并推送到 origin main" )？[y/N]: " CONFIRM || true
  if [[ ! "$CONFIRM" =~ ^[Yy]$ ]]; then
    echo "已取消提交（最新脱敏文件已解压到 ${RESOLVED_PUBLISH}，可手动检查后再提交）。"
    exit 0
  fi
fi

(
  cd "$RESOLVED_PUBLISH"
  git add -A
  git commit -m "$COMMIT_MSG"
  if [[ "$NO_PUSH" -eq 0 ]]; then
    CURRENT_BRANCH="$(git branch --show-current)"
    git push origin "${CURRENT_BRANCH:-main}"
    echo ""
    echo "发布完成！如需同时更新公共文献种子库到 GitHub Releases，请在服务器执行："
    echo "  bash scripts/export-share-bundle.sh --db-only"
    echo "并将生成的 share-bundle/evobioradar_public_literature_seed.sql.gz 上传为 Release 附件。"
  else
    echo ""
    echo "已在本地提交（--no-push，未推送）。稍后可手动进入 ${RESOLVED_PUBLISH} 执行 git push origin main。"
  fi
)
