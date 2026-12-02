'use strict';

/**
 * 路由表护栏的护栏。
 *
 * ## 为什么这条套件存在
 *
 * `tests/lib/backend-routes.js` 是前端↔后端契约护栏的静态一半。它靠
 * **读源码**来重建路由表：在 `server.js` 里找 `require('./routes/xxx')`
 * 找工厂，在 `app.use(prefix, factory)` 里找前缀。
 *
 * 这件事天生会坏。护栏自己的文档写着：「a scanner that only looks for
 * `app.get(...)` finds **nothing** and the front↔back contract guard
 * silently degrades into a no-op.」——它自己经历过一次退化。
 *
 * 退化是**静默**的：扫描器看不到路由，就报不出「前端调了后端没有的路由」；
 * 前端多调一个不存在的接口，护栏一声不吭。这条套件就是那道声音。
 *
 * ## 这条套件怎么查
 *
 * 它拿**两个来源**的路由表来比：
 *
 *   1. **源码扫描**（`parseBackendRoutes`）——护栏自己看到的；
 *   2. **运行时**（Express 自己的路由栈）——服务器**实际**挂载的。
 *
 * 两者必须一样。任何"源码里看不到、但确实挂上了"的路由，都会让护栏
 * 少查一部分——那就是要报出来的。
 *
 * 运行时那一半不需要真的发请求：`app._router.stack` 上挂着的就是
 * Express 实际会匹配的每一条路由。它由一个独立的子进程
 * （`route-table-probe.js`）打印出来——服务器在自己的进程里启动，
 * 数据库池、schema 创建和模块缓存都不进这条套件的生命周期。
 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');

const { testSchema } = require('./fixture-schema');
const { loadTestEnv } = require('./load-env');

// The database and the signing key come from the repository's `.env`; the
// finished-setup marker does not, because it describes the developer's own
// instance rather than the fixture this suite boots.
loadTestEnv({ keepSecret: true });

const ROOT = path.resolve(__dirname, '..', '..');
const PROBE = path.join(__dirname, 'route-table-probe.js');
const ROUTES_DIR = path.join(ROOT, 'src', 'server', 'routes');

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * The suite's own schema — a name no other run uses, so the cleanup only
 * touches this one and a concurrent run cannot drop it out from under this
 * one.
 */
const SCHEMA = testSchema('route_table');

/**
 * Run the probe and read the route table it writes.
 *
 * @param {Record<string, string>} env
 * @param {string} outFile where the probe writes the JSON
 * @returns {Promise<Array<{method: string, path: string}>>}
 */
function probeRoutes(env, outFile) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [PROBE], {
      env: { ...env, ROUTE_TABLE_OUT: outFile },
      cwd: ROOT,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stderr = '';
    child.stderr.on('data', (chunk) => {
      stderr += chunk;
    });
    child.on('error', reject);
    child.on('exit', (code) => {
      if (code !== 0) {
        reject(new Error(`the route probe failed (exit ${code}):\n${stderr}`));
        return;
      }
      try {
        resolve(JSON.parse(fs.readFileSync(outFile, 'utf8')));
      } catch (error) {
        reject(
          new Error(
            `the route probe wrote something that is not JSON:\n${stderr}`,
          ),
        );
      }
    });
  });
}

/**
 * A comparable key for a route.
 *
 * @param {{method: string, path: string}} route
 * @returns {string}
 */
function key(route) {
  return `${route.method} ${route.path}`;
}

async function main() {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'dam-route-table-'));
  const storageDir = path.join(tmpRoot, 'storage');
  fs.mkdirSync(storageDir, { recursive: true });

  // The environment file is redirected, not just the process variables.
  // `server.js` loads it before it reads anything, and the wizard's
  // "is this instance configured?" question is answered by the file — so
  // without this the server would boot against the developer's own `.env`,
  // which points at the live database.
  const envFile = path.join(tmpRoot, 'test.env');
  fs.writeFileSync(
    envFile,
    [
      'DB_HOST=127.0.0.1',
      `DB_PORT=${process.env.DB_PORT || '3306'}`,
      `DB_USER=${process.env.DB_USER || 'root'}`,
      `DB_PASSWORD=${process.env.DB_PASSWORD || ''}`,
      `DB_NAME=${SCHEMA}`,
      'JWT_SECRET=route-table-secret',
      '',
    ].join('\n'),
  );

  const env = {
    ...process.env,
    ENV_FILE: envFile,
    DB_NAME: SCHEMA,
    STORAGE_DIR: storageDir,
    PORT: '0',
    HOST: '127.0.0.1',
    JWT_SECRET: 'route-table-secret',
    SEED_SAMPLE_ASSETS: '0',
  };

  try {
    const outFile = path.join(tmpRoot, 'routes.json');
    const allActual = await probeRoutes(env, outFile);
    // The comparison is about the **API**: the routes under `/api`, which the
    // front↔back contract guard checks against the frontend's call sites.
    //
    // The instance also serves pages the API is not — the documentation
    // (`/docs`, `/redoc`), the frontend's own shell, and the stored files
    // under `/storage`. Those are read by the guard's other half (the
    // server's UI routes and the frontend's own links), not by the route
    // table, so they are not part of this comparison.
    const actual = allActual.filter((route) => route.path.startsWith('/api'));
    const actualKeys = new Set(actual.map(key));

    assert.ok(
      actual.length > 20,
      `the server should carry a real route table, but it carries ${actual.length} route(s) — ` +
        'the runtime half of this check would prove nothing',
    );

    // The scanner reads the source; the runtime reads the mounted routers.
    // The scanner is an ES module and this one is not, so it is loaded
    // through a URL — on Windows a plain absolute path is not a URL the
    // loader accepts.
    const { pathToFileURL } = require('node:url');
    const { parseBackendRoutes } = await import(
      pathToFileURL(path.join(ROOT, 'tests', 'lib', 'backend-routes.js')).href
    );
    const scanned = parseBackendRoutes({
      serverFile: path.join(ROOT, 'src', 'server', 'server.js'),
      routesDir: ROUTES_DIR,
      repoRoot: ROOT,
    });

    // The scanner's table holds both the mounted routers (which carry a
    // namespace) and the routes registered straight on `app` (the health
    // probes, which do not). Both are API routes, so both are compared.
    const scannedKeys = new Set(
      scanned.routes
        .filter((route) => route.fullPath.startsWith('/api'))
        .map((route) => `${route.method} ${route.fullPath}`),
    );

    // Every mounted route must be visible to the scanner.
    const missing = [...actualKeys].filter((k) => !scannedKeys.has(k)).sort();
    assert.deepEqual(
      missing,
      [],
      'the route scanner cannot see routes that are really mounted:\n' +
        missing.map((v) => `  - ${v}`).join('\n') +
        '\nA route the scanner cannot see is a route the front↔back contract ' +
        'guard does not check — the guard degrades into a no-op without ' +
        'saying so.',
    );

    // And the other way round: the scanner may not invent routes.
    const invented = [...scannedKeys].filter((k) => !actualKeys.has(k)).sort();
    assert.deepEqual(
      invented,
      [],
      'the route scanner sees routes that are not really mounted:\n' +
        invented.map((v) => `  - ${v}`).join('\n'),
    );

    console.log(
      `the scanner and the server agree on all ${actual.length} route(s)`,
    );
  } finally {
    await dropSchema(SCHEMA);
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
}

/**
 * @param {string} schema
 * @returns {Promise<void>}
 */
async function dropSchema(schema) {
  const mysql = require('mysql2/promise');
  const connection = await mysql.createConnection({
    host: '127.0.0.1',
    port: parseInt(process.env.DB_PORT || '3306', 10),
    user: process.env.DB_USER || 'root',
    password: process.env.DB_PASSWORD || '',
  });
  try {
    await connection.query(`DROP DATABASE IF EXISTS \`${schema}\``);
  } finally {
    await connection.end();
  }
}

main().catch((error) => {
  console.error('TEST FAILED:', error && error.stack ? error.stack : error);
  process.exitCode = 1;
});
