#!/usr/bin/env bash
# 在服务器上就地升级 DAM：备份配置与数据 → 覆盖应用文件 → 重装依赖。
#
# 用法（在应用目录内，例如 /srv/dam-server）：
#   ./deploy.sh /tmp/dam-server.tgz
#
# 参数就是上传上来的 up/server 打包文件。脚本**不会**删除整个应用目录：
# .env（密钥）和 storage/（已上传文件）原样保留，并在覆盖前备份到 BACKUP_ROOT。
# 覆盖完成后请按提示重启服务（systemd 或直接运行 ./start.sh）。

set -euo pipefail

APP_DIR="$(cd "$(dirname "$0")" && pwd)"
ARCHIVE="${1:-}"
BACKUP_ROOT="${BACKUP_ROOT:-/backup}"

if [ -z "$ARCHIVE" ]; then
  echo "用法: ./deploy.sh <上传的 dam-server.tgz>" >&2
  exit 1
fi
if [ ! -f "$ARCHIVE" ]; then
  echo "[错误] 找不到归档文件: $ARCHIVE" >&2
  exit 1
fi

cd "$APP_DIR"
STAMP="$(date +%Y%m%d-%H%M%S)"
BACKUP_DIR="$BACKUP_ROOT/dam-$STAMP"
mkdir -p "$BACKUP_DIR"

echo "[1/4] 备份 .env 与 storage/ 到 $BACKUP_DIR ..."
if [ -f .env ]; then
  cp -a .env "$BACKUP_DIR/.env"
  echo "  .env 已备份"
else
  echo "  警告: 当前目录没有 .env，升级后请先配置再启动"
fi
if [ -d storage ]; then
  cp -a storage "$BACKUP_DIR/storage"
  echo "  storage/ 已备份"
fi

echo "[2/4] 替换前端产物 ..."
# 只删除 dist/，不碰 .env 与 storage/。旧 chunk 留着只会越积越多。
rm -rf dist

echo "[3/4] 解包应用文件并安装生产依赖 ..."
tar xzf "$ARCHIVE" -C "$APP_DIR"
rm -rf node_modules
npm ci --omit=dev

echo "[4/4] 完成。"
echo "  备份: $BACKUP_DIR"
echo "  请重启服务：sudo systemctl restart dam  或  ./start.sh"
