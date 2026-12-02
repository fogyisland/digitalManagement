'use strict';

/**
 * The wizard creates a platform administrator, and no tenant.
 *
 * ## Why this suite exists
 *
 * A fresh installation used to come up with **one tenant and one tenant
 * administrator**: the administrator step reused the tenant an upgraded
 * installation already had, or created a `default` one, and put a user with
 * the role `admin` into it.
 *
 * That shape has two problems.
 *
 * The first is that it makes a tenant the *entry point*. An operator who
 * only wants to administer the platform has to invent a tenant before they
 * can sign in, and the tenant that exists is then the one that owns the
 * catalogue, the sample assets and the first administrator — a tenant
 * nobody asked for, carrying data nobody named.
 *
 * The second is that the account it makes is a **tenant** administrator.
 * A tenant administrator cannot reach the platform console, so the operator
 * who wanted the platform layer has to go and make a *second* account
 * somewhere else (`src/server/scripts/superadmin.js`), and the wizard
 * cannot be the whole of the story.
 *
 * The design this suite pins:
 *
 *   - a fresh installation has **no tenant at all**;
 *   - the wizard creates **one platform administrator** — `role = 'superadmin'`,
 *     `tenant_id = '*'` — and no tenant;
 *   - the first tenant is created **from the platform console**, by that
 *     administrator, after they sign in.
 *
 * The wildcard tenant is not a tenant row: it is a scope. A superadmin
 * resolves to it (`resolveTenantFromUser` in `src/server/lib/tenant.js`), so
 * the account needs no tenant to exist — which is exactly why the wizard can
 * make one on an installation that has no tenants.
 *
 * ## What is pinned here
 *
 *   1. the administrator step creates **no tenant**;
 *   2. it creates one account with `role = 'superadmin'` and
 *      `tenant_id = '*'`;
 *   3. the account can sign in through the **platform door**, and is refused
 *      at the tenant door;
 *   4. the seed writes **no tenant** and **no catalogue** when there is no
 *      tenant to write into;
 *   5. the instance reports itself **initialized** with a platform
 *      administrator and no tenant — the wizard closes;
 *   6. the platform administrator can create the **first tenant** from the
 *      platform console, and the catalogue follows it.
 */

/* eslint-env node */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { spawn } = require('node:child_process');
const mysql = require('mysql2/promise');

const { fixtureSchema } = require('./fixture-schema');
const { loadTestEnv } = require('./load-env');

const ROOT = path.resolve(__dirname, '..', '..');
const SERVER = path.join(ROOT, 'src', 'server', 'server.js');

// 数据库来自仓库 `.env`；签名密钥与 `INITIALIZED` 必须丢掉——这个套件走的是
// 向导，继承开发机自己那台已完成的实例会让每一步都返回 404。
loadTestEnv();

const DB_HOST = process.env.DB_HOST || '127.0.0.1';
const DB_PORT = parseInt(process.env.DB_PORT || '3306', 10);
const DB_USER = process.env.DB_USER || 'root';
const DB_PASSWORD = process.env.DB_PASSWORD || '';

const SCHEMA = fixtureSchema('platform_admin');
const INIT_TOKEN = 'platform-admin-init-token';
const ADMIN_USERNAME = 'platform-owner';
const ADMIN_PASSWORD = 'Platform@123456';

/** The wildcard tenant — a scope, not a tenant row. */
const ALL_TENANTS = '*';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Log an assertion the way the other probes do.
 *
 * @param {string} what
 * @param {boolean} ok
 */
function report(what, ok) {
  console.log(`  ${what.padEnd(58)} ${ok ? 'OK' : '<-- FAILED'}`);
  assert.ok(ok, what);
}

/**
 * @returns {Promise<number>} a free TCP port
 */
function freePort() {
  const net = require('node:net');
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      server.close(() => resolve(address.port));
    });
  });
}

/**
 * A tiny JSON request helper.
 *
 * @param {number} port
 * @param {string} method
 * @param {string} route
 * @param {{body?: unknown, headers?: Record<string, string>}} [options]
 * @returns {Promise<{status: number, body: Record<string, unknown>, raw: string}>}
 */
function request(port, method, route, options = {}) {
  return new Promise((resolve, reject) => {
    const payload = options.body === undefined ? null : JSON.stringify(options.body);
    const headers = { ...(options.headers || {}) };
    if (payload) {
      headers['content-type'] = 'application/json';
      headers['content-length'] = Buffer.byteLength(payload);
    }
    const req = http.request(
      { host: '127.0.0.1', port, method, path: route, headers },
      (res) => {
        let raw = '';
        res.on('data', (chunk) => {
          raw += chunk.toString();
        });
        res.on('end', () => {
          let body = {};
          try {
            body = raw ? JSON.parse(raw) : {};
          } catch (error) {
            body = { parseError: error.message, raw };
          }
          resolve({ status: res.statusCode, body, raw });
        });
      },
    );
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

/**
 * @returns {Promise<import('mysql2/promise').Connection>}
 */
function adminConnection() {
  return mysql.createConnection({
    host: DB_HOST,
    port: DB_PORT,
    user: DB_USER,
    password: DB_PASSWORD,
  });
}

/**
 * @param {string} schema
 * @returns {Promise<void>}
 */
async function createSchema(schema) {
  const connection = await adminConnection();
  try {
    await connection.query(`CREATE DATABASE IF NOT EXISTS \`${schema}\``);
  } finally {
    await connection.end();
  }
}

/**
 * @param {string} schema
 * @returns {Promise<void>}
 */
async function dropSchema(schema) {
  const connection = await adminConnection();
  try {
    await connection.query(`DROP DATABASE IF EXISTS \`${schema}\``);
  } finally {
    await connection.end();
  }
}

/**
 * Query one schema directly.
 *
 * @param {string} schema
 * @param {string} sql
 * @returns {Promise<Array<Record<string, unknown>>>}
 */
async function querySchema(schema, sql) {
  const connection = await mysql.createConnection({
    host: DB_HOST,
    port: DB_PORT,
    user: DB_USER,
    password: DB_PASSWORD,
    database: schema,
  });
  try {
    const [rows] = await connection.query(sql);
    return rows;
  } finally {
    await connection.end();
  }
}

let tmpRoot = null;
let port = null;
let server = null;

/**
 * Start the server against the fixture schema.
 *
 * `JWT_SECRET` is deliberately **not** in the process environment, and
 * `ENV_FILE` points at a throw-away file: an unconfigured installation is
 * exactly one without a signing key, and the boot has to recognise that and
 * leave the wizard in charge. The seed step sets the variable as a side
 * effect — which is what the sign-in below relies on.
 *
 * @param {{storageDir: string, envFile: string}} options
 * @returns {Promise<import('node:child_process').ChildProcess>}
 */
async function startServer({ storageDir, envFile }) {
  const env = { ...process.env };
  delete env.JWT_SECRET;
  // An unconfigured installation is one without the finished-setup marker as
  // well; inheriting `INITIALIZED=true` from the developer's `.env` closed
  // every wizard step with a 404.
  delete env.INITIALIZED;
  const child = spawn(process.execPath, [SERVER], {
    env: {
      ...env,
      PORT: String(port),
      HOST: '127.0.0.1',
      DB_NAME: SCHEMA,
      DB_PORT: String(DB_PORT),
      DB_USER,
      DB_PASSWORD,
      STORAGE_DIR: storageDir,
      SEED_SAMPLE_ASSETS: '0',
      ENV_FILE: envFile,
      INIT_TOKEN,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let log = '';
  child.stdout.on('data', (chunk) => {
    log += chunk.toString();
  });
  child.stderr.on('data', (chunk) => {
    log += chunk.toString();
  });
  child.logText = () => log;
  return child;
}

/**
 * @param {import('node:child_process').ChildProcess} child
 * @returns {Promise<void>}
 */
async function waitForHealth(child) {
  const deadline = Date.now() + 60000;
  let last = 'never answered';
  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      throw new Error(`the server left before it was ready (code ${child.exitCode})`);
    }
    try {
      const response = await fetch(`http://127.0.0.1:${port}/api/health`);
      if (response.ok) return;
      last = `HTTP ${response.status}`;
    } catch (error) {
      last = error.message;
    }
    await sleep(200);
  }
  throw new Error(`the server did not become healthy: ${last}`);
}

async function main() {
  tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'dam-platform-admin-'));
  const storageDir = path.join(tmpRoot, 'storage');
  fs.mkdirSync(storageDir, { recursive: true });

  await dropSchema(SCHEMA);
  await createSchema(SCHEMA);
  port = await freePort();

  // The wizard's own environment file: a throw-away one, so the suite never
  // reads or writes the repository's `.env`.
  const envFile = path.join(tmpRoot, '.env');

  const initHeaders = { 'x-init-token': INIT_TOKEN };

  try {
    // The wizard lives on a running instance, so one has to be running.
    server = await startServer({ storageDir, envFile });
    await waitForHealth(server);

    // --- 1) the database step ---------------------------------------------
    const database = await request(port, 'POST', '/api/init/database', {
      headers: initHeaders,
      body: {
        host: DB_HOST,
        port: DB_PORT,
        user: DB_USER,
        password: DB_PASSWORD,
        database: SCHEMA,
      },
    });
    report('the database step succeeds', database.status === 200);

    // --- 2) the administrator step creates no tenant ----------------------
    console.log('\n--- the administrator step creates no tenant ---');
    const weak = await request(port, 'POST', '/api/init/admin', {
      headers: initHeaders,
      body: { username: ADMIN_USERNAME, password: 'short1' },
    });
    report('a weak password is refused', weak.status === 400);
    report(
      'a refused administrator step inserts no user',
      Number((await querySchema(SCHEMA, 'SELECT COUNT(*) AS c FROM users'))[0].c) === 0,
    );

    const created = await request(port, 'POST', '/api/init/admin', {
      headers: initHeaders,
      body: { username: ADMIN_USERNAME, password: ADMIN_PASSWORD, email: 'owner@example.com' },
    });
    report('the administrator step succeeds', created.status === 200);

    const tenants = await querySchema(SCHEMA, 'SELECT id, name FROM tenants');
    report(
      'the administrator step creates no tenant',
      tenants.length === 0,
    );

    const users = await querySchema(
      SCHEMA,
      'SELECT id, username, email, role, tenant_id FROM users',
    );
    report('the administrator step creates exactly one user', users.length === 1);
    report('the user is the one that was asked for', users[0].username === ADMIN_USERNAME);
    report(
      'the account is a platform administrator',
      users[0].role === 'superadmin',
    );
    report(
      'the account lives on the wildcard tenant',
      users[0].tenant_id === ALL_TENANTS,
    );

    // The response names the tenant the account belongs to — the wildcard.
    // It is a scope, not a tenant row, so there is nothing to look up.
    report(
      'the reply names the wildcard tenant',
      created.body.tenant_id === ALL_TENANTS,
    );

    // --- 3) the seed writes no tenant and no catalogue --------------------
    console.log('\n--- the seed writes no tenant and no catalogue ---');
    const seed = await request(port, 'POST', '/api/init/seed', { headers: initHeaders });
    if (seed.status !== 200) console.log(`    (${seed.raw})`);
    report(
      'the seed step succeeds',
      seed.status === 200,
    );
    report('the seed step reports that it wrote the secret', seed.body.jwt_secret_written === true);

    const tenantsAfterSeed = await querySchema(SCHEMA, 'SELECT id FROM tenants');
    report(
      'the seed step creates no tenant',
      tenantsAfterSeed.length === 0,
    );
    const categories = await querySchema(SCHEMA, 'SELECT COUNT(*) AS c FROM categories');
    const tags = await querySchema(SCHEMA, 'SELECT COUNT(*) AS c FROM tags');
    report(
      'the seed step writes no category — there is no tenant to write one into',
      Number(categories[0].c) === 0,
    );
    report(
      'the seed step writes no tag — there is no tenant to write one into',
      Number(tags[0].c) === 0,
    );
    const assets = await querySchema(SCHEMA, 'SELECT COUNT(*) AS c FROM assets');
    report(
      'the seed step writes no asset — there is no tenant to write one into',
      Number(assets[0].c) === 0,
    );

    // --- 4) the account opens the platform door --------------------------
    //
    // The sign-in comes after the seed step, because that is the step that
    // writes the signing key — and a token signed with no key is no token.
    console.log('\n--- the account opens the platform door ---');
    const platformLogin = await request(port, 'POST', '/api/v1/auth/platform-login', {
      body: { username: ADMIN_USERNAME, password: ADMIN_PASSWORD },
    });
    if (platformLogin.status !== 200) console.log(`    (${platformLogin.raw})`);
    report(
      'the platform door opens for it',
      platformLogin.status === 200,
    );
    const token = platformLogin.body.access_token;
    report('the platform door returns a token', typeof token === 'string' && token.length > 0);

    const tenantLogin = await request(port, 'POST', '/api/v1/auth/login', {
      body: { username: ADMIN_USERNAME, password: ADMIN_PASSWORD },
    });
    report(
      'the tenant door refuses it',
      tenantLogin.status === 403,
    );

    // --- 5) the instance is initialized -----------------------------------
    console.log('\n--- the instance is initialized without a tenant ---');
    const status = await request(port, 'GET', '/api/init/status');
    report('the instance reports itself as initialized', status.body.initialized === true);
    report(
      'every step reports itself as done',
      status.body.steps.database === true &&
        status.body.steps.admin === true &&
        status.body.steps.seed === true,
    );

    const closed = await request(port, 'POST', '/api/init/seed', { headers: initHeaders });
    report('the wizard closes behind itself', closed.status === 404);

    // --- 6) the platform administrator creates the first tenant -----------
    console.log('\n--- the platform administrator creates the first tenant ---');
    const tenantCreate = await request(port, 'POST', '/api/v1/tenants', {
      headers: { Authorization: `Bearer ${token}` },
      body: { name: '设计团队', slug: 'design-team' },
    });
    report(
      'the platform console can create the first tenant',
      tenantCreate.status === 200 || tenantCreate.status === 201,
    );

    const tenantsNow = await querySchema(SCHEMA, 'SELECT id, name, slug FROM tenants');
    report('there is exactly one tenant now', tenantsNow.length === 1);
    report('the tenant keeps the name it was given', tenantsNow[0].name === '设计团队');

    // --- 7) a boot seeds the catalogue into the tenant that exists --------
    //
    // The seed writes into the tenant an installation already has. Before
    // the first tenant existed there was nothing to write into, and the seed
    // wrote nothing. Now there is one, so a boot has something to write —
    // and it must write into *that* tenant, not into a second one beside it.
    console.log('\n--- a boot seeds the catalogue into the tenant that exists ---');
    server.kill();
    server = await startServer({ storageDir, envFile });
    await waitForHealth(server);

    const categoriesAfter = await querySchema(
      SCHEMA,
      'SELECT tenant_id, parent_id FROM categories',
    );
    const tagsAfter = await querySchema(SCHEMA, 'SELECT tenant_id FROM tags');
    // 默认目录是**两层**：四个媒体类型，每个下面还有用途。只数行数说不出
    // 这棵树在不在，所以根节点与总数分开数。
    const rootsAfter = categoriesAfter.filter((row) => row.parent_id === null);
    report('the boot seeds the four media-type roots', rootsAfter.length === 4);
    report(
      'the boot seeds purposes under each media type',
      categoriesAfter.length > rootsAfter.length,
    );
    report(
      'the boot seeds the eight starter tags',
      tagsAfter.length === 8,
    );
    report(
      'the catalogue belongs to the tenant that was created',
      categoriesAfter.every((row) => row.tenant_id === tenantsNow[0].id),
    );
    report(
      'the boot adds no second tenant',
      (await querySchema(SCHEMA, 'SELECT id FROM tenants')).length === 1,
    );
    report(
      'the boot adds no account',
      (await querySchema(SCHEMA, 'SELECT COUNT(*) AS c FROM users'))[0].c === 1,
    );

    console.log('\nplatform administrator OK');
  } finally {
    if (server) server.kill();
    await dropSchema(SCHEMA);
    if (tmpRoot) {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  }
}

main().catch((error) => {
  console.error('[platform-admin] failed:', error && error.stack ? error.stack : error);
  process.exitCode = 1;
});
