'use strict';

/**
 * 路由装配。
 *
 * ## 为什么它单独成文件
 *
 * `server.js` 是整个实例的组合根：它管生命周期（配置 → 数据库 → 表结构
 * → 种子 → 中间件 → 路由 → 静态 → 错误处理）。而**把哪个路由挂在哪个
 * 前缀下**是一件纯组合的事——它不碰生命周期，也不需要在启动时序里排
 * 位置。
 *
 * 两者混在一起时，`server.js` 会越过 500 行的护栏——护栏的用意是"没有
 * 人会去通读一个太长的文件"，而不是"这个文件必须很短"。把装配抽出来，
 * `server.js` 重新落回它该管的事，护栏也就回到它该拦的地方。
 *
 * ## 为什么装配是一张表
 *
 * 这张表是**唯一的装配事实**：运行时照它挂载，契约护栏也照它读。
 *
 * 之前装配写在 `server.js` 的 `app.use(...)` 调用里，护栏靠**读源码**
 * 猜出"哪个工厂挂在哪个前缀下"。那种猜法有一个致命的失败模式：猜不出来
 * 时它不报错，只是**安静地少查**——前端调了一个后端根本没有的接口，
 * 护栏一声不吭。护栏自己的文档写着这件事已经发生过一次。
 *
 * 写成表之后，猜的那一步没有了。护栏读表，运行时读表，两者不会分歧。
 * 而"护栏读到的路由数必须等于运行时挂载的路由数"这条不变式，由
 * `tests/backend/route-table.test.js` 用真实的 Express 路由栈守着。
 *
 * 装配必须发生在 `app.use(express.json())` 之后、在静态文件兜底之前——
 * API 要能解析请求体，文档页要抢在 SPA 兜底前面。
 */

/**
 * The routers of the admin API, in the order they are mounted.
 *
 * The order matters in one place only: the audit trail sits beside the admin
 * API because it is the tenant's own record of what its people changed — the
 * platform layer has its own, one layer up.
 *
 * @type {Array<{factory: string, needsUploader?: boolean}>}
 */
const ADMIN_FACTORIES = [
  // The admin API: JWT bearer tokens.
  { factory: 'auth' },
  { factory: 'audit' },
  // The address this instance is reached at. Everybody may read it — the
  // interface shows it — but only the platform administrator may change it.
  { factory: 'settings' },
  { factory: 'users' },
  // The tenant registry. Only a platform administrator may read it — it is
  // the list they pick from when they choose which tenant to act in, and
  // they are the ones who decide how many tenants there are.
  { factory: 'tenants' },
  // The platform layer: what the platform holds, who holds an account on it,
  // and what the platform layer did. One layer above the tenants.
  { factory: 'platform' },
  // The MCP tokens: one per account per client.
  { factory: 'mcp-tokens' },
  { factory: 'tags' },
  { factory: 'categories' },
  { factory: 'assets', needsUploader: true },
  { factory: 'upload' },
  { factory: 'apikeys' },
  { factory: 'webhooks' },
  { factory: 'stats' },
  { factory: 'jobs' },
  // The ComfyUI installations that push assets into this tenant. They
  // register themselves through the ingest door; this is the read side.
  { factory: 'comfy-nodes' },
  // The personal workflow library: JSON documents written by ComfyUI nodes.
  { factory: 'workflows' },
  // Per-tenant storage backend selection (platform filesystem or S3).
  { factory: 'storage-settings' },
  // The manifest index is the library's own listing. It used to be a static
  // file under the storage root, which enumerated every tenant's assets to
  // anybody; it is served here, to an authenticated caller, scoped to their
  // tenant.
  { factory: 'manifest' },
];

/**
 * The routers that live outside `/api/v1`, each with its own prefix.
 *
 * Each of these carries its own kind of credential, which is why none of them
 * shares the admin API's session tokens:
 *
 *   - the public delivery API and the ingest API are reached with an API key
 *   - the MCP endpoint is reached with a per-account MCP token
 *   - the stored files are reached with a signed URL or a token
 *
 * @type {Array<{prefix: string, factory: string, needsUploader?: boolean}>}
 */
const STANDALONE_MOUNTS = [
  // The public delivery API — API key.
  { prefix: '/api/public/v1', factory: 'public', needsUploader: true },
  // The ingest API — external systems, API key.
  { prefix: '/api/ingest/v1', factory: 'ingest', needsUploader: true },
  // The MCP endpoint lives outside `/api/v1`: it carries its own credential
  // — a per-account MCP token — and speaks its own protocol, so it neither
  // uses nor interferes with the admin API's session tokens. An MCP client
  // is configured with a URL, and that URL is the one it expects to find.
  { prefix: '/mcp', factory: 'mcp' },
  // The shutdown door: the way an operator asks the process to release the
  // port and the pool instead of killing it. It is the only door that ends
  // the process, and it takes the platform administrator's token.
  { prefix: '/api/health/shutdown', factory: 'shutdown' },
  // The files are served through a route that checks a signature or a
  // token, not through a static mount: a static mount over the storage
  // directory would publish every tenant's originals to anybody who could
  // name the file. This is a file route, not an API route — the frontend
  // puts the URL straight into an `<img src>`, which cannot carry an
  // `Authorization` header, so the URL cannot live under `/api`.
  { prefix: '/storage', factory: 'storage' },
];

/**
 * The whole assembly, as data.
 *
 * The contract guard reads this. The runtime mounts from this. There is one
 * list, so the two cannot drift apart.
 *
 * @type {Array<{prefix: string, factories: string[]}>}
 */
const MOUNTS = [
  { prefix: '/api/v1', factories: ADMIN_FACTORIES.map((entry) => entry.factory) },
  ...STANDALONE_MOUNTS.map((entry) => ({
    prefix: entry.prefix,
    factories: [entry.factory],
  })),
];

/**
 * The routers that are built by the composition root itself.
 *
 * The setup wizard is not a plain factory: it needs the token this boot
 * chose and the callback that moves the running instance onto the database
 * the wizard just wrote. Both belong to `server.js`, so the wizard is
 * mounted there rather than from this table.
 *
 * The table still names it, because the contract guard has to know that the
 * wizard's routes exist — a wizard route the guard cannot see is a route
 * the front↔back check does not cover.
 *
 * @type {Array<{prefix: string, factory: string}>}
 */
const ROOT_MOUNTS = [
  // The setup wizard. It is mounted always — the router closes itself once
  // the instance is configured — and it carries its own token, not a
  // session, because there is no session yet when the wizard runs.
  { prefix: '/api/init', factory: 'init' },
];

/**
 * Load a route factory by its name.
 *
 * The name is the file name under `src/server/routes/`, so the table above
 * names files rather than JavaScript identifiers — an identifier would be
 * local to the module that declared it, and the table is read from outside.
 *
 * @param {string} name
 * @returns {(deps: {db: object, uploader?: object}) => import('express').Router}
 */
function loadFactory(name) {
  /* eslint-disable global-require */
  const factory = require(`../routes/${name}`);
  /* eslint-enable global-require */
  return factory;
}

/**
 * The routers of the admin API, in the order they are mounted.
 *
 * @param {{db: object, uploader: object}} deps
 * @returns {import('express').Router[]}
 */
function adminRouters({ db, uploader }) {
  return ADMIN_FACTORIES.map((entry) => {
    const factory = loadFactory(entry.factory);
    return entry.needsUploader ? factory({ db, uploader }) : factory({ db });
  });
}

/**
 * The routers that live outside `/api/v1`, each with its own prefix.
 *
 * @param {{db: object, uploader: object, getServer: () => object}} deps
 * @returns {object}
 */
function standaloneRouters({ db, uploader, getServer }) {
  const build = (name) => {
    const factory = loadFactory(name);
    return factory({ db, uploader });
  };
  return {
    public: build('public'),
    ingest: build('ingest'),
    mcp: loadFactory('mcp')({ db }),
    storage: loadFactory('storage')({ db }),
    // The shutdown door needs the listener, and the listener is created
    // after this table is built — so it is handed a function that answers
    // for it later, rather than the server itself.
    shutdown: loadFactory('shutdown')({ db, getServer }),
  };
}

module.exports = {
  ADMIN_FACTORIES,
  STANDALONE_MOUNTS,
  ROOT_MOUNTS,
  MOUNTS,
  adminRouters,
  standaloneRouters,
};
