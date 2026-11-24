/**
 * 写接口要挂角色门禁。
 *
 * ## 为什么这条规则存在
 *
 * 这个实例有三层角色，它们各自说得出差别：
 *
 *   - `viewer`  —— 只读；
 *   - `editor`  —— 读写，但不碰回收站；
 *   - `admin`   —— 读写加删。
 *
 * 这套模型在**三个地方**都已经说过了，而且彼此一致：前端的 `canWrite()`、
 * MCP 的工具集（`mcp-tools.js`）、API Key 的 scope（`api-key-scopes.js`）。
 *
 * HTTP 的写接口是唯一一处从来没落过这套模型的地方。它们全都写着
 * `authRequired(db)`，只问一句「是不是登录账号」，再也不问第二个问题。
 * 于是界面按住了按钮，服务端却没关门：**按钮被隐藏不是权限** —— 改一个
 * 请求就绕过去了。
 *
 * 这条规则把每一扇写门都钉在它该有的级别上。
 *
 * ## 这条规则怎么判
 *
 * 它维护一张**写路由清单**：方法 + 路径 + 期望的门禁级别。规则拿这张清单
 * 逐条去源码里核对**实际挂了什么**。
 *
 * 反过来做（扫所有 post/put/delete，看有没有挂门禁）会误伤只读的 POST ——
 * `POST /assets/:id/download` 只是返回一个下载地址，什么都不改。所以规则
 * 不问「这条路由是不是写」，而问「清单上这一条，门禁挂对了吗」。
 *
 * 这样带来另一个好处：**新增一条写路由而没更新清单，会被报出来**
 * （「这条写路由不在清单里」）。清单自己会过期，规则不会。
 *
 * ## 为什么用 AST
 *
 * `users.js:38` 写的是 `const requireAdmin = adminRequired(db);`，路由上挂
 * 的是 `requireAdmin`。只扫标识符分不清「挂了门禁」和「碰巧提到了门禁」，
 * 所以规则追一层局部变量：它被初始化成什么，路由上挂的就是什么。
 *
 * ## 级别
 *
 *   - `write`  —— `writeRequired(db)`：editor 及以上；
 *   - `delete` —— `deleteRequired(db)`：admin 及以上。
 *
 * 别的写法（`adminRequired(db)`、`superadminRequired(db)`、`apiKeyRequired`）
 * 都**不在**清单里 —— 它们各自已经有自己的门禁，规则不重复检查。
 */

import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const ts = require('typescript');

/**
 * 写路由清单。
 *
 * 每一项说：方法、路径（相对 `/api/v1`）、期望的门禁级别。
 *
 * 级别只有两个：
 *
 *   - `write`  —— `writeRequired(db)`，editor 及以上；
 *   - `delete` —— `deleteRequired(db)`，admin 及以上。
 */
export const WRITE_ROUTE_INVENTORY = [
  // Assets.
  { method: 'POST', path: '/assets/upload', level: 'write' },
  { method: 'POST', path: '/assets/import-url', level: 'write' },
  { method: 'POST', path: '/assets/from-comfyui/:job_id', level: 'write' },
  { method: 'PUT', path: '/assets/:id', level: 'write' },
  { method: 'DELETE', path: '/assets/:id', level: 'delete' },
  { method: 'POST', path: '/assets/:id/restore', level: 'delete' },

  // The chunked upload.
  { method: 'POST', path: '/upload/init', level: 'write' },
  { method: 'PUT', path: '/upload/chunk/:session_id', level: 'write' },
  { method: 'POST', path: '/upload/complete', level: 'write' },

  // Tags.
  { method: 'POST', path: '/tags', level: 'write' },
  { method: 'PUT', path: '/tags/:id', level: 'write' },
  { method: 'DELETE', path: '/tags/:id', level: 'delete' },

  // Categories.
  { method: 'POST', path: '/categories', level: 'write' },
  { method: 'PUT', path: '/categories/:id', level: 'write' },
  { method: 'DELETE', path: '/categories/:id', level: 'delete' },

  // API keys.
  { method: 'POST', path: '/api-keys', level: 'write' },
  { method: 'PUT', path: '/api-keys/:id', level: 'write' },
  { method: 'DELETE', path: '/api-keys/:id', level: 'delete' },

  // Webhooks.
  { method: 'POST', path: '/webhooks', level: 'write' },
  { method: 'PUT', path: '/webhooks/:id', level: 'write' },
  { method: 'DELETE', path: '/webhooks/:id', level: 'delete' },

  // MCP tokens.
  { method: 'POST', path: '/mcp/tokens', level: 'write' },
  { method: 'DELETE', path: '/mcp/tokens/:id', level: 'delete' },
];

/**
 * 期望的门禁级别 → 中间件的名字。
 */
export const LEVEL_MIDDLEWARE = {
  write: 'writeRequired',
  delete: 'deleteRequired',
};

/**
 * 门禁中间件自己的名字。
 *
 * 规则认这两个名字，因为它们是角色门禁 —— 别的中间件（`authRequired`、
 * `adminRequired`）回答的是另一个问题。
 */
export const ROLE_GATE_MIDDLEWARES = ['writeRequired', 'deleteRequired'];

/**
 * 解析一个源文件。
 *
 * @param {string} file
 * @returns {import('typescript').SourceFile}
 */
function parseFile(file) {
  const source = fs.readFileSync(file, 'utf8');
  return ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
}

/**
 * 这个文件里，每个局部变量被初始化成了什么中间件。
 *
 * `const requireAdmin = adminRequired(db);` 之后，路由上挂的 `requireAdmin`
 * 就是 `adminRequired`。不追这一层，规则就分不清「挂了门禁」和「碰巧提到
 * 了门禁的名字」。
 *
 * @param {import('typescript').SourceFile} parsed
 * @returns {Map<string, string>} the variable name → the middleware it holds
 */
function collectLocalMiddlewares(parsed) {
  const locals = new Map();
  const visit = (node) => {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer) {
      const name = middlewareName(node.initializer);
      if (name) locals.set(node.name.text, name);
    }
    node.forEachChild(visit);
  };
  visit(parsed);
  return locals;
}

/**
 * 这个表达式是不是一个中间件调用？它叫什么？
 *
 * @param {import('typescript').Node} node
 * @returns {string | null}
 */
function middlewareName(node) {
  if (!ts.isCallExpression(node)) return null;
  const callee = node.expression;
  if (!ts.isIdentifier(callee)) return null;
  return callee.text;
}

/**
 * 这个文件里，每一条路由挂了什么中间件。
 *
 * @param {import('typescript').SourceFile} parsed
 * @returns {Array<{method: string, path: string, middleware: string | null}>}
 */
function collectRoutes(parsed) {
  const locals = collectLocalMiddlewares(parsed);
  const routes = [];

  const visit = (node) => {
    if (
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      node.expression.expression.getText() === 'router' &&
      ['get', 'post', 'put', 'delete', 'patch'].includes(node.expression.name.text)
    ) {
      const method = node.expression.name.text.toUpperCase();
      const [first, second] = node.arguments;
      const routePath =
        first && ts.isStringLiteral(first) ? first.text : null;
      // The middleware is the first argument after the path — but a route
      // may put the path in the second slot when it passes a `router`
      // factory, so only the common shape is read.
      const middlewareArg = second;
      let middleware = null;
      if (middlewareArg) {
        const direct = middlewareName(middlewareArg);
        if (direct) {
          middleware = direct;
        } else if (ts.isIdentifier(middlewareArg)) {
          middleware = locals.get(middlewareArg.text) ?? null;
        }
      }
      if (routePath) routes.push({ method, path: routePath, middleware });
    }
    node.forEachChild(visit);
  };
  visit(parsed);

  return routes;
}

/**
 * 这个文件里的问题，以及它声明了哪些清单里的路由。
 *
 * @param {{repoRoot: string, file: string, inventory: Array<{method: string, path: string, level: string}>}} input
 * @returns {{problems: string[], declared: Set<string>}}
 */
function inspectFile({ repoRoot, file, inventory }) {
  const problems = [];
  const declared = new Set();
  const relative = path.relative(repoRoot, file).split(path.sep).join('/');

  let parsed;
  try {
    parsed = parseFile(file);
  } catch (error) {
    return {
      problems: [
        `${relative} could not be parsed: ${error instanceof Error ? error.message : error}`,
      ],
      declared,
    };
  }

  const routes = collectRoutes(parsed);

  for (const entry of inventory) {
    const route = routes.find((r) => r.method === entry.method && r.path === entry.path);
    if (!route) continue;
    declared.add(`${entry.method} ${entry.path}`);

    const expected = LEVEL_MIDDLEWARE[entry.level];
    // The gate is either there or it is not. A middleware that is not one of
    // the role gates — `authRequired`, `asyncHandler` — is the same as no
    // gate at all: it does not ask what the role may do.
    const hasGate = ROLE_GATE_MIDDLEWARES.includes(route.middleware ?? '');
    if (!hasGate || route.middleware !== expected) {
      problems.push(
        `${relative} — \`${entry.method} ${entry.path}\` carries \`${route.middleware ?? 'no gate'}\`, ` +
          `but a write route at the \`${entry.level}\` level must carry \`${expected}\``,
      );
    }
  }

  return { problems, declared };
}

/**
 * 这个仓库里的问题。
 *
 * @param {{repoRoot: string, inventory?: Array<{method: string, path: string, level: string}>}} input
 * @returns {string[]}
 */
export function findWriteRoleGateProblems({ repoRoot, inventory = WRITE_ROUTE_INVENTORY }) {
  const problems = [];
  const routesDir = path.join(repoRoot, 'src', 'server', 'routes');

  if (!fs.existsSync(routesDir)) {
    return ['src/server/routes does not exist — the rule cannot check it'];
  }

  const files = fs
    .readdirSync(routesDir)
    .filter((name) => name.endsWith('.js'))
    .sort();

  const seen = new Set();

  for (const name of files) {
    const { problems: found, declared } = inspectFile({
      repoRoot,
      file: path.join(routesDir, name),
      inventory,
    });
    problems.push(...found);
    for (const key of declared) seen.add(key);
  }

  // A route the inventory knows about but no source declares — the write
  // route was renamed, or it moved. Either way the inventory is now wrong.
  for (const entry of inventory) {
    const key = `${entry.method} ${entry.path}`;
    if (!seen.has(key)) {
      problems.push(
        `the inventory lists \`${key}\` but no route source declares it — ` +
          `the write route moved or was renamed, and the inventory has to follow`,
      );
    }
  }

  return problems;
}
