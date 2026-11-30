#!/usr/bin/env bash
# 在服务器上就地升级 DAM：先备份，再在暂存目录解包并装好依赖，最后整体切换。
#
# 用法（在应用目录内，例如 /srv/dam/server）：
#   sudo systemctl stop dam
#   ./deploy.sh /tmp/dam-server.tgz
#   sudo systemctl start dam
#
# 设计要点：
#   1. 归档先在暂存目录解包并安装依赖；任何一步失败都不会动正在运行的应用。
#   2. 切换阶段如果失败，ERR 陷阱会把上一版的应用文件原样放回去。
#   3. .env（密钥）和 storage/（已上传文件）永远不参与切换，只在 BACKUP_ROOT 备份。
#   4. 归档里的 storage/ 与 .env 被显式排除，避免发布包的空目录覆盖真实数据。

set -euo pipefail

APP_DIR="$(cd "$(dirname "$0")" && pwd)"
ARCHIVE="${1:-}"
BACKUP_ROOT="${BACKUP_ROOT:-/backup}"

fail() {
  echo "[错误] $*" >&2
  exit 1
}

[ -n "$ARCHIVE" ] || fail "用法: ./deploy.sh <上传的 dam-server.tgz>"
[ -f "$ARCHIVE" ] || fail "找不到归档文件: $ARCHIVE"
command -v npm >/dev/null 2>&1 || fail "未找到 npm，请先安装 Node.js"

cd "$APP_DIR"
STAMP="$(date +%Y%m%d-%H%M%S)"
BACKUP_DIR="$BACKUP_ROOT/dam-$STAMP"
ROLLBACK_DIR="$APP_DIR/.deploy-rollback-$STAMP"
STAGE="$(mktemp -d "${TMPDIR:-/tmp}/dam-deploy.XXXXXX")"

SWAP_PATHS=(
  dist src public scripts docs
  index.html nginx.conf.example package.json package-lock.json
  start.sh tsconfig.json tsconfig.node.json vite.config.ts
  .env.example DEPLOY.md node_modules
)

cleanup() {
  rm -rf "$STAGE"
}

restore_previous() {
  trap - ERR
  echo "[回滚] 切换失败，正在恢复上一版 ..." >&2
  for path in "${SWAP_PATHS[@]}"; do
    rm -rf "$APP_DIR/$path"
    if [ -e "$ROLLBACK_DIR/$path" ]; then
      mv "$ROLLBACK_DIR/$path" "$APP_DIR/$path"
    fi
  done
  rm -rf "$ROLLBACK_DIR"
  echo "[回滚] 已恢复；请检查失败原因后再试。" >&2
}

trap 'cleanup' EXIT

echo "[1/5] 备份 .env 与 storage/ 到 $BACKUP_DIR ..."
mkdir -p "$BACKUP_DIR"
if [ -f .env ]; then
  cp -a .env "$BACKUP_DIR/.env"
  echo "  .env 已备份"
else
  echo "  警告: 当前目录没有 .env，升级后请先配置再启动"
fi
if [ -d storage ]; then
  cp -a storage "$BACKUP_DIR/storage"
  echo "  storage/ 已备份"
else
  echo "  警告: 当前目录没有 storage/，请确认数据目录位置"
fi

echo "[2/5] 在暂存目录解包（排除 .env 与 storage/）..."
tar xzf "$ARCHIVE" -C "$STAGE" --exclude='./.env' --exclude='./storage'
[ -f "$STAGE/src/server/server.js" ] || fail "归档不完整：缺少 src/server/server.js"
[ -f "$STAGE/dist/index.html" ] || fail "归档不完整：缺少 dist/index.html"

echo "[3/5] 在暂存目录安装生产依赖..."
(cd "$STAGE" && npm ci --omit=dev)

echo "[4/5] 切换应用文件（失败会自动回滚）..."
mkdir -p "$ROLLBACK_DIR"
trap 'restore_previous; cleanup' ERR
for path in "${SWAP_PATHS[@]}"; do
  if [ -e "$APP_DIR/$path" ]; then
    mv "$APP_DIR/$path" "$ROLLBACK_DIR/$path"
  fi
done
for path in "${SWAP_PATHS[@]}"; do
  if [ -e "$STAGE/$path" ]; then
    mv "$STAGE/$path" "$APP_DIR/$path"
  fi
done
trap - ERR
rm -rf "$ROLLBACK_DIR"

echo "[5/5] 完成。"
echo "  备份: $BACKUP_DIR"
echo "  请启动服务：sudo systemctl start dam  或  ./start.sh"
