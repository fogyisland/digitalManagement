#!/usr/bin/env bash
set -e

echo ""
echo "╔══════════════════════════════════════════════════════════════╗"
echo "║          数字资产管理系统 (DAM) 一键启动脚本                    ║"
echo "║                    单端口模式：前端 + API 都在 8000              ║"
echo "╚══════════════════════════════════════════════════════════════╝"
echo ""

ROOT_DIR="$(cd "$(dirname "$0")" && pwd)"
cd "$ROOT_DIR"

# ============================================
# Step 1: Check Node
# ============================================
echo "[1/4] 检查 Node.js 环境..."
if ! command -v node &> /dev/null; then
    echo "[ERROR] 未检测到 Node.js，请先安装 Node.js 18+"
    exit 1
fi
node --version

# ============================================
# Step 2: Dependencies
# ============================================
echo ""
echo "[2/4] 安装依赖..."
if [ ! -d "node_modules" ]; then
    echo "首次运行，正在安装依赖..."
    npm install
fi

# ============================================
# Step 3: Build the frontend
# ============================================
echo ""
echo "[3/4] 构建前端..."
npm run build

# ============================================
# Step 4: Start the server — it serves the API and the built frontend
# ============================================
echo ""
echo "[4/4] 启动服务..."

echo ""
echo "╔══════════════════════════════════════════════════════════════╗"
echo "║  ✓ 系统已就绪                                                ║"
echo "║                                                              ║"
echo "║  访问地址：http://localhost:8000                              ║"
echo "║  API 前缀：http://localhost:8000/api/v1                       ║"
echo "║  交付接口：http://localhost:8000/api/public/v1                 ║"
echo "║                                                              ║"
echo "║  没有默认账号。首次使用请打开 http://localhost:8000/init      ║"
echo "║  按控制台打印的令牌走一遍初始化，平台管理员密码由你自己定。   ║"
echo "║  系统默认没有任何租户，第一个租户在平台控制台里创建。         ║"
echo "╚══════════════════════════════════════════════════════════════╝"
echo ""

# 直接跑 node，不经过 npm。
#
# 理由：`npm start` 会让 npm 成为父进程、node 成为它的子进程。停掉外层
# 的 shell（或者会话的后台任务被回收）时，node 不会被一起带走 —— 它变成
# 一个孤儿，继续占着 8000 端口。下一次启动就会撞上 EADDRINUSE，而那个
# 占着端口的进程又不是你刚启动的，看起来像是「服务起来了但启动失败」。
#
# `exec` 把 node 换到当前 shell 的位置：进程的 PID 就是 node 自己的，
# 停掉它就是真的停掉了。
exec node src/server/server.js
