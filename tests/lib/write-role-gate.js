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

  // API keys. The **create** door answers two ways, so it is listed in the
  // exemption table below rather than here: an editor is handed a working key,
  // a viewer's submission becomes an application. The decision routes below
  // are the administrator's. `DELETE` is in that table too — an owner may
  // always cut their own credential, so the gate is `authRequired` plus an
  // ownership check, not a role level.
  { method: 'POST', path: '/api-keys/:id/approve', level: 'delete' },
  { method: 'POST', path: '/api-keys/:id/reject', level: 'delete' },
  { method: 'PUT', path: '/api-keys/:id', level: 'write' },

  // Webhooks.
  { method: 'POST', path: '/webhooks', level: 'write' },
  { method: 'PUT', path: '/webhooks/:id', level: 'write' },
  { method: 'DELETE', path: '/webhooks/:id', level: 'delete' },

  // MCP token decisions belong to the tenant administrator.
  { method: 'POST', path: '/mcp/tokens/:id/approve', level: 'delete' },
  { method: 'POST', path: '/mcp/tokens/:id/reject', level: 'delete' },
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
 * 会改状态的方法。
 */
const WRITE_METHODS = new Set(['POST', 'PUT', 'DELETE', 'PATCH']);

/**
 * 不在这份清单里的写路由，各自已经有的理由。
 *
 * 这一份是**豁免表**，不是清单 —— 清单说「哪些路由归我查」，豁免表说
 * 「哪些写路由不归我查，为什么」。
 *
 * 少了这张表，清单就会漏：新加一条写路由而忘了写进清单，规则一声不响，
 * 那条路由就永远没人查。现在规则反过来问「你是不是清单外的写路由」，
 * 新路由必须来这里说明自己为什么不归它管。
 *
 * 每一项说：方法、路径、为什么豁免。
 */
export const WRITE_ROUTE_EXEMPTIONS = [
  {
    method: 'POST',
    path: '/assets/:id/download',
    reason: '它只返回一个下载链接，不改任何东西 —— POST 只是取链接的方式',
  },
];

/**
 * 已经有自己的门禁、不需要角色门禁的写路由。
 *
 * 它们各自回答的是另一个问题：租户管理员、平台管理员、API Key。规则不
 * 重复检查它们 —— 但它们**必须**出现在这里，否则「清单外的写路由」这条
 * 检查会把它们报出来。
 *
 * `gate` 写的是它自己的那道门。规则不核对这道门真的在（那由各自的门禁
 * 自己管），它只回答「这条路由不归角色门禁管」。
 */
export const OTHERLY_GATED_WRITE_ROUTES = [
  // The tenant administrator's own door.
  { method: 'POST', path: '/users', gate: 'adminRequired' },
  { method: 'PUT', path: '/users/:id', gate: 'adminRequired' },
  { method: 'DELETE', path: '/users/:id', gate: 'adminRequired' },
  { method: 'POST', path: '/users/:id/reset-password', gate: 'adminRequired' },
  { method: 'POST', path: '/workflows/:id/promote', gate: 'adminRequired' },
  { method: 'PUT', path: '/storage-settings', gate: 'adminRequired' },
  { method: 'POST', path: '/storage-settings/test', gate: 'adminRequired' },

  // The platform administrator's own door.
  { method: 'POST', path: '/tenants', gate: 'superadminRequired' },
  { method: 'PUT', path: '/tenants/:id', gate: 'superadminRequired' },
  { method: 'DELETE', path: '/tenants/:id', gate: 'superadminRequired' },
  { method: 'POST', path: '/platform/accounts', gate: 'superadminRequired' },
  { method: 'PUT', path: '/platform/accounts/:id', gate: 'superadminRequired' },
  { method: 'DELETE', path: '/platform/accounts/:id', gate: 'superadminRequired' },
  { method: 'POST', path: '/platform/accounts/:id/password', gate: 'superadminRequired' },
  { method: 'PUT', path: '/platform/tenant-registrations/:id', gate: 'superadminRequired' },
  { method: 'PUT', path: '/platform/settings', gate: 'superadminRequired' },
  // Sends a test message; it carries no state change beyond the mail itself.
  { method: 'POST', path: '/platform/settings/test-email', gate: 'superadminRequired' },

  // The workflow plaza's own doors. Neither asks about a role: who may publish
  // is "are you the owner", and who may pull is "may you read it". A ComfyUI
  // node holds a key and not a session, so both doors take either credential
  // and the ownership question is answered inside the route.
  { method: 'PUT', path: '/workflows/:id/public', gate: 'authRequiredOrApiKey + 所有者归属判定' },
  { method: 'POST', path: '/workflows/:id/fork', gate: 'authRequiredOrApiKey + 可读归属判定' },

  // The credentials door — a viewer may sign in, refresh, sign out and
  // change its own password. It is the account's own business.
  { method: 'POST', path: '/auth/login', gate: '公开（凭据）' },
  { method: 'POST', path: '/auth/platform-login', gate: '公开（凭据）' },
  { method: 'POST', path: '/auth/refresh', gate: '公开（凭据）' },
  { method: 'POST', path: '/auth/logout', gate: 'authRequired' },
  { method: 'POST', path: '/auth/change-password', gate: 'authRequired' },
  // Editing one's own account is the account's own business, like the
  // password above — and there is no id in the path, so it cannot reach
  // another person's row.
  { method: 'PUT', path: '/auth/profile', gate: 'authRequired' },

  // Tenant self-registration is public; the decision belongs to the platform.
  { method: 'POST', path: '/auth/tenant-register', gate: '公开（申请）' },
  // Progress lookup is public, but keyed by the private token from submission —
  // it reads no tenant data and changes nothing.
  { method: 'POST', path: '/auth/tenant-registration/status', gate: '公开（查询凭证）' },
  {
    method: 'POST',
    path: '/platform/tenant-registrations/:id/approve',
    gate: 'superadminRequired',
  },
  {
    method: 'POST',
    path: '/platform/tenant-registrations/:id/reject',
    gate: 'superadminRequired',
  },

  // MCP tokens. Any signed-in account may apply; the tenant administrator
  // decides applications of their own tenant, and a platform administrator
  // decides every tenant's. Reverse lookup stays platform-only.
  { method: 'POST', path: '/mcp/tokens', gate: 'authRequired（申请，审批才是门禁）' },
  { method: 'POST', path: '/mcp/tokens/:id/reveal', gate: 'authRequired + 本人/本租户归属判定' },
  {
    method: 'DELETE',
    path: '/mcp/tokens/:id',
    gate: 'authRequired + 本人/本租户归属判定',
  },
  { method: 'POST', path: '/mcp/tokens/resolve', gate: 'superadminRequired' },

  // API Key 创建：两条路，一条自建一条申请。
  //
  // editor 及以上直接拿到可用的 Key；viewer 的同一次提交变成**申请**，
  // 由租户管理员批准。所以这条门禁是「登录 + 路由内按角色分流」——
  // 挂 `writeRequired` 会把申请这条路对 viewer 关死，而那正是它存在的理由。
  { method: 'POST', path: '/api-keys', gate: 'authRequired（申请，审批才是门禁）' },

  // 删除 API Key 也是「登录 + 归属判定」：**本人可以删自己的**，别人的只有
  // 租户管理员能删。挂 `deleteRequired` 会让普通成员在界面上点了删除却
  // 收到 403——按钮给了，权力没给。
  { method: 'DELETE', path: '/api-keys/:id', gate: 'authRequired + 本人/本租户归属判定' },

  // The setup wizard — open only until the instance is initialized.
  { method: 'POST', path: '/database', gate: '实例未初始化' },
  { method: 'POST', path: '/admin', gate: '实例未初始化' },
  { method: 'POST', path: '/seed', gate: '实例未初始化' },

  // The API Key doors — a key is not an account, so a role says nothing
  // about it. Its scope is the whole answer.
  { method: 'POST', path: '/assets', gate: 'apiKeyRequired' },
  { method: 'POST', path: '/assets/:id/metadata', gate: 'apiKeyRequired' },
  { method: 'POST', path: '/nodes/register', gate: 'apiKeyRequired' },
  { method: 'POST', path: '/comfyui/:job_id', gate: 'apiKeyRequired' },
  { method: 'POST', path: '/events', gate: 'apiKeyRequired' },
  { method: 'POST', path: '/delivery/upload', gate: 'apiKeyRequired' },

  // The MCP transport's own door — what it may do is the token's scopes.
  { method: 'POST', path: '/', gate: 'MCP 令牌' },
  { method: 'DELETE', path: '/', gate: 'MCP 令牌' },
];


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
 * 只追一跳：再往后（`const b = a;`）就得跟着变量的来源走，而那条链会越
 * 走越远。追一跳已经够用——真实代码里的别名都是一层的——而追不动的情形
 * 会被当成「没有门禁」，规则照报不误。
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
 * 这个文件里，门禁的名字是不是被本地的东西挡住了。
 *
 * 规则认的是「路由上挂的那个名字」——`writeRequired` 就是那扇门。但要是
 * 文件自己在别处声明了一个也叫 `writeRequired` 的东西，那么路由上挂的
 * 那个就是**这个本地的**，不是那扇门：
 *
 *     const writeRequired = (x) => x;          // 挡住门禁的名字
 *     router.post('/tags', writeRequired(db), …);   // 实际什么都没拦
 *
 * 这种情形规则必须报出来——它不是「规则读不懂代码」，而是代码真的把那扇
 * 门换掉了。规则宁可吵，也不能在这里放过。
 *
 * @param {import('typescript').SourceFile} parsed
 * @returns {Set<string>} the gate names this file shadows
 */
function collectShadowedGates(parsed) {
  const shadowed = new Set();
  const visit = (node) => {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name)) {
      if (ROLE_GATE_MIDDLEWARES.includes(node.name.text)) {
        shadowed.add(node.name.text);
      }
    }
    node.forEachChild(visit);
  };
  visit(parsed);
  return shadowed;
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
 * @returns {Array<{method: string, path: string, middleware: string | null, shadowed: string[]}>}
 */
function collectRoutes(parsed) {
  const locals = collectLocalMiddlewares(parsed);
  const shadowed = collectShadowedGates(parsed);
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
      // The gate names this file shadows — the ones a route might be using
      // in place of the real gate.
      const usedShadowed = [...shadowed].filter(
        (name) => name === middleware || locals.get(name) === name,
      );
      if (routePath) routes.push({ method, path: routePath, middleware, shadowed: usedShadowed });
    }
    node.forEachChild(visit);
  };
  visit(parsed);

  return routes;
}

/**
 * 这个文件里的问题，以及它声明了哪些清单里的路由。
 *
 * @param {{repoRoot: string, file: string, inventory: Array<{method: string, path: string, level: string}>, exemptions?: Array<{method: string, path: string}>, otherwiseGated?: Array<{method: string, path: string}>}} input
 * @returns {{problems: string[], declared: Set<string>}}
 */
function inspectFile({
  repoRoot,
  file,
  inventory,
  exemptions = WRITE_ROUTE_EXEMPTIONS,
  otherwiseGated = OTHERLY_GATED_WRITE_ROUTES,
}) {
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
    //
    // And a gate the file shadows is not the gate: the route is calling a
    // local thing that happens to have the same name.
    const shadowed = route.shadowed ?? [];
    const hasGate =
      ROLE_GATE_MIDDLEWARES.includes(route.middleware ?? '') && shadowed.length === 0;
    if (!hasGate || route.middleware !== expected) {
      problems.push(
        `${relative} — \`${entry.method} ${entry.path}\` carries \`${route.middleware ?? 'no gate'}\`, ` +
          `but a write route at the \`${entry.level}\` level must carry \`${expected}\`` +
          (shadowed.length > 0
            ? ` — and this file declares its own \`${shadowed.join('`, `')}\`, so the name on the ` +
              `route is that local thing, not the gate`
            : ''),
      );
    }
  }

  // A write route that is in no list at all.
  //
  // Without this, the inventory is a one-way door: a route that is in it is
  // checked, and a route that is NOT in it is invisible. Adding
  // `POST /tags/bulk-archive` and forgetting the inventory would leave it
  // unchecked and the suite green — the exact hole this rule exists to close.
  //
  // So the rule now asks the other way round: is this write route accounted
  // for? A route that already carries a role gate is accounted for wherever
  // it lives; one that does not must be either in the inventory or in the
  // exemption table, with a reason.
  const known = new Set([
    ...inventory.map((entry) => `${entry.method} ${entry.path}`),
    ...exemptions.map((entry) => `${entry.method} ${entry.path}`),
    ...otherwiseGated.map((entry) => `${entry.method} ${entry.path}`),
  ]);

  for (const route of routes) {
    if (!WRITE_METHODS.has(route.method)) continue;

    const key = `${route.method} ${route.path}`;
    if (known.has(key)) continue;

    // A route that carries a role gate is gated wherever it is — the
    // inventory is bookkeeping, not the gate itself. Unless the file
    // shadows that name, in which case the name on the route is a local
    // thing and the route is not gated at all.
    const shadowed = route.shadowed ?? [];
    if (
      ROLE_GATE_MIDDLEWARES.includes(route.middleware ?? '') &&
      shadowed.length === 0
    ) {
      continue;
    }

    const exemption = exemptions.find(
      (entry) => entry.method === route.method && entry.path === route.path,
    );
    problems.push(
      `${relative} — \`${key}\` is a write route that is in no list: ` +
        `it carries \`${route.middleware ?? 'no gate'}\`, so nothing asks what the role may do. ` +
        `Add it to the write-route inventory (with the level it should carry), or — if it does not ` +
        `change anything, or it has a door of its own — say why in the exemption table.` +
        (shadowed.length > 0
          ? ` This file declares its own \`${shadowed.join('`, `')}\`, so the name on the route is ` +
            `that local thing, not the gate.`
          : '') +
        (exemption ? ` (exempted as: ${exemption.reason})` : ''),
    );
  }

  return { problems, declared };
}

/**
 * 这个仓库里的问题。
 *
 * @param {{repoRoot: string, inventory?: Array<{method: string, path: string, level: string}>}} input
 * @returns {string[]}
 */
export function findWriteRoleGateProblems({
  repoRoot,
  inventory = WRITE_ROUTE_INVENTORY,
  exemptions = WRITE_ROUTE_EXEMPTIONS,
  otherwiseGated = OTHERLY_GATED_WRITE_ROUTES,
}) {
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
      exemptions,
      otherwiseGated,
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

  // And the other way round: a route the exemption table names but no
  // source declares. The exemption is a promise about a route that exists;
  // a stale one means the table has drifted from the code.
  const declaredSomewhere = new Set();
  for (const name of files) {
    const parsed = parseFile(path.join(routesDir, name));
    for (const route of collectRoutes(parsed)) {
      declaredSomewhere.add(`${route.method} ${route.path}`);
    }
  }
  for (const entry of [...exemptions, ...otherwiseGated]) {
    const key = `${entry.method} ${entry.path}`;
    if (!declaredSomewhere.has(key)) {
      problems.push(
        `the exemption table lists \`${key}\` but no route source declares it — ` +
          `the route moved or was renamed, and the table has to follow`,
      );
    }
  }

  return problems;
}
