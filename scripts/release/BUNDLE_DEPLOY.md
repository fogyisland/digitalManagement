# 发布包说明

这个包分成两个独立目录，分别部署到两类机器：

```
up/
├── server/          数字资产管理系统服务端（Node.js + MySQL + 前端）
└── comfyui-node/    ComfyUI 自定义节点（Python，装到 ComfyUI 的 custom_nodes 下）
├── DEPLOY.md        本文件
├── MANIFEST.txt     发布清单
└── SHA256SUMS       全包校验和
```

## 1. 服务端：`server/`

详细的安装、配置、systemd、Nginx 与备份步骤见 `server/DEPLOY.md`。简要流程：

```bash
cd server
npm ci --omit=dev
cp .env.example .env        # 填好 DB_* 与 JWT_SECRET
mysql -u root -p < scripts/create-database.sql
./start.sh
```

服务端默认只占用 8000 端口，同时提供管理界面、API 与静态文件。

`dist/` 已随包提供，通常不需要构建。如果需要**在服务器上改前端并重建**，把上面的 `npm ci --omit=dev` 换成 `npm ci`（完整安装开发依赖），然后执行 `npm run build`；源码与构建配置都在 `server/` 里。

## 2. ComfyUI 节点：`comfyui-node/`

把整个 `comfyui-node/` 目录复制到 ComfyUI 的 `custom_nodes/` 下，重启 ComfyUI：

```bash
cp -r comfyui-node /path/to/ComfyUI/custom_nodes/dam_node
```

节点只用 Python 标准库，不需要安装额外依赖。配置与工作流示例见 `comfyui-node/README.md`。节点通过 API Key 把图片与工作流推到服务端；Key 在服务端「集成」页申请。

## 校验

在 `up/` 根目录执行：

```bash
sha256sum -c SHA256SUMS      # Linux / macOS
certutil -hashfile <file> SHA256   # Windows，逐个文件
```

发布包里故意不带 `node_modules/` 和 `.env/`：前者含原生二进制，必须在目标机编译；后者是密钥，不能随包分发。
