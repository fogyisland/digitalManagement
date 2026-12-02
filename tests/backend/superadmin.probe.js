/**
 * A live reproduction of the reviewer's Critical #1: the `superadmin`
 * wildcard only works for the asset routes.
 *
 * The probe builds two tenants with their own data, then asks a superadmin
 * for each resource the platform administrator is supposed to see. The
 * routes that filter by `tenant_id = ?` with the literal `'*'` answer an
 * empty set; the ones that branch on `isAllTenants(scope)` answer the whole
 * instance.
 *
 * The probe owns its own schema and storage directory.
 */

'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const dotenv = require('dotenv');

const { fixtureSchema } = require('./fixture-schema');

const { loadTestEnv } = require('./load-env');

// 数据库与签名密钥来自仓库 .env；INITIALIZED 必须丢掉——它描述的是
// 开发机自己那台已完成的实例，而不是夹具要启动的那一台。
loadTestEnv({ keepSecret: true });

const ROOT = path.resolve(__dirname, '..', '..');
const SERVER = path.join(ROOT, 'src', 'server', 'server.js');

// The database configuration lives in the repository's `.env`. The probe
// reads the process environment, so the file has to be loaded here — the
// same the server itself does on boot.
dotenv.config({ path: path.join(ROOT, '.env') });

const DB_HOST = process.env.DB_HOST || '127.0.0.1';
const DB_PORT = parseInt(process.env.DB_PORT || '3306', 10);
const DB_USER = process.env.DB_USER || 'root';
const DB_PASSWORD = process.env.DB_PASSWORD || '';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * The probe's own schema — a name no other run uses, so the cleanup below
 * can only ever touch this one throw-away schema, and a concurrent run of
 * this probe cannot drop it out from under this one.
 */
const SCHEMA = fixtureSchema('superadmin_probe');

let tmpRoot = null;
let child = null;
let port = null;

/**
 * @param {string} schema
 * @returns {Promise<void>}
 */
async function dropSchema(schema) {
  const mysql = require('mysql2/promise');
  const connection = await mysql.createConnection({
    host: DB_HOST,
    port: DB_PORT,
    user: DB_USER,
    password: DB_PASSWORD,
  });
  try {
    await connection.query(`DROP DATABASE IF EXISTS \`${schema}\``);
  } finally {
    await connection.end();
  }
}

/**
 * The tenant a row belongs to.
 *
 * The API answers with DTOs, and not every DTO carries the tenant — so the
 * row is read where it lives.
 *
 * @param {string} table
 * @param {string} id
 * @returns {Promise<string|null>}
 */
async function tenantOfRow(table, id) {
  const mysql = require('mysql2/promise');
  const connection = await mysql.createConnection({
    host: DB_HOST,
    port: DB_PORT,
    user: DB_USER,
    password: DB_PASSWORD,
    database: SCHEMA,
  });
  try {
    const [rows] = await connection.query(
      `SELECT tenant_id FROM \`${table}\` WHERE id = ?`,
      [id],
    );
    return rows.length ? rows[0].tenant_id : null;
  } finally {
    await connection.end();
  }
}

/**
 * Run a query against the probe's schema, on its own connection.
 *
 * The probe's own connection is closed early on — the server owns it after
 * that — so the late assertions open their own.
 *
 * @param {string} sql
 * @param {any[]} [params]
 * @returns {Promise<any[]>} the rows
 */
async function queryRows(sql, params = []) {
  const mysql = require('mysql2/promise');
  const connection = await mysql.createConnection({
    host: DB_HOST,
    port: DB_PORT,
    user: DB_USER,
    password: DB_PASSWORD,
    database: SCHEMA,
  });
  try {
    const [rows] = await connection.query(sql, params);
    return rows;
  } finally {
    await connection.end();
  }
}

/**
 * How much each tenant holds, read from the rows themselves.
 *
 * The registry's counts are checked against this, so the expectation cannot
 * go stale when the fixture grows: the rows are the truth, and the API's
 * answer has to agree with them.
 *
 * @param {...string} tenantIds
 * @returns {Promise<Record<string, {asset_count: number, user_count: number}>>}
 */
async function countsOfRow(...tenantIds) {
  const mysql = require('mysql2/promise');
  const connection = await mysql.createConnection({
    host: DB_HOST,
    port: DB_PORT,
    user: DB_USER,
    password: DB_PASSWORD,
    database: SCHEMA,
  });
  const counts = {};
  try {
    for (const id of tenantIds) {
      const [assets] = await connection.query(
        'SELECT COUNT(*) AS c FROM assets WHERE tenant_id = ?',
        [id],
      );
      const [users] = await connection.query(
        'SELECT COUNT(*) AS c FROM users WHERE tenant_id = ?',
        [id],
      );
      counts[id] = {
        asset_count: Number(assets[0].c),
        user_count: Number(users[0].c),
      };
    }
  } finally {
    await connection.end();
  }
  return counts;
}

/**
 * Is there a row with this id?
 *
 * The `tenants` table has no `tenant_id` column of its own, so the lookup is
 * a plain existence check.
 *
 * @param {string} table
 * @param {string} id
 * @returns {Promise<boolean>}
 */
async function rowExists(table, id) {
  const mysql = require('mysql2/promise');
  const connection = await mysql.createConnection({
    host: DB_HOST,
    port: DB_PORT,
    user: DB_USER,
    password: DB_PASSWORD,
    database: SCHEMA,
  });
  try {
    const [rows] = await connection.query(
      `SELECT id FROM \`${table}\` WHERE id = ?`,
      [id],
    );
    return rows.length > 0;
  } finally {
    await connection.end();
  }
}

/**
 * @returns {Promise<number>}
 */
async function freePort() {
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
 * @param {number} targetPort
 * @returns {Promise<void>}
 */
async function waitForHealth(targetPort) {
  const deadline = Date.now() + 60000;
  let last = 'never answered';
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`http://127.0.0.1:${targetPort}/api/health`);
      if (response.ok) return;
      last = `HTTP ${response.status}`;
    } catch (error) {
      last = error.message;
    }
    await sleep(200);
  }
  throw new Error(`backend did not become healthy: ${last}`);
}

/**
 * @param {string} pathname
 * @param {object} [options]
 * @returns {Promise<{status: number, body: any}>}
 */
async function call(pathname, options = {}) {
  const response = await fetch(`http://127.0.0.1:${port}${pathname}`, options);
  const text = await response.text();
  let body = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch (error) {
    body = text;
  }
  return { status: response.status, body };
}

async function main() {
  tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'dam-super-'));
  const storageDir = path.join(tmpRoot, 'storage');
  fs.mkdirSync(storageDir, { recursive: true });

  port = await freePort();
  child = spawn(process.execPath, [SERVER], {
    env: {
      ...process.env,
      PORT: String(port),
      HOST: '127.0.0.1',
      DB_NAME: SCHEMA,
      STORAGE_DIR: storageDir,
      JWT_SECRET: 'superadmin-probe-secret',
      SEED_SAMPLE_ASSETS: '0',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout.on('data', (chunk) => process.stdout.write(`[backend] ${chunk}`));
  child.stderr.on('data', (chunk) => process.stdout.write(`[backend] ${chunk}`));

  try {
    await waitForHealth(port);

    // Two tenants, each with a user, a category, a tag, an API key, a
    // webhook endpoint and an asset.
    const mysql = require('mysql2/promise');
    const db = await mysql.createConnection({
      host: DB_HOST,
      port: DB_PORT,
      user: DB_USER,
      password: DB_PASSWORD,
      database: SCHEMA,
    });
    const password = await bcrypt.hash('Probe@123456', 10);
    // The three things a tenant can be named by — its id, its slug and its
    // name — are deliberately different here, so the probe can tell which one
    // the `X-Tenant` header actually resolved. The name is ASCII because a
    // header value has to be a byte string: a tenant named "甲方租户" cannot
    // travel in a header at all, which is why the UI sends the id.
    for (const [tenant, tenantName, tenantSlug, userId] of [
      ['tenant-a', 'Tenant A', 'tenant-a-slug', 1],
      ['tenant-b', 'Tenant B', 'tenant-b-slug', 2],
    ]) {
      await db.query('INSERT INTO tenants (id, name, slug, status) VALUES (?, ?, ?, ?)', [
        tenant,
        tenantName,
        tenantSlug,
        'active',
      ]);
      await db.query(
        'INSERT INTO users (id, tenant_id, username, email, password_hash, role) VALUES (?, ?, ?, ?, ?, ?)',
        [userId, tenant, `owner-${tenant}`, `${tenant}@dam.local`, password, 'admin'],
      );
      await db.query('INSERT INTO categories (id, tenant_id, name, slug) VALUES (?, ?, ?, ?)', [
        `cat-${tenant}`,
        tenant,
        `cat-${tenant}`,
        `cat-${tenant}`,
      ]);
      await db.query('INSERT INTO tags (id, tenant_id, name, slug) VALUES (?, ?, ?, ?)', [
        `tag-${tenant}`,
        tenant,
        `tag-${tenant}`,
        `tag-${tenant}`,
      ]);
      await db.query(
        'INSERT INTO api_keys (id, tenant_id, name, key_prefix, key_hash, scopes) VALUES (?, ?, ?, ?, ?, ?)',
        [`key-${tenant}`, tenant, `key-${tenant}`, `dam_${tenant}`, `hash-${tenant}`, 'read,upload'],
      );
      await db.query(
        'INSERT INTO webhook_endpoints (id, tenant_id, name, url, secret, events, is_active) VALUES (?, ?, ?, ?, ?, ?, 1)',
        [`hook-${tenant}`, tenant, `hook-${tenant}`, 'http://127.0.0.1:9/x', 'secret', 'asset.created'],
      );
      await db.query(
        `INSERT INTO assets (id, tenant_id, title, filename, original_name, mime_type, file_size,
           file_hash, asset_type, storage_path, source, status, job_id)
         VALUES (?, ?, ?, ?, ?, ?, 10, ?, 'image', ?, 'admin', 'ready', ?)`,
        [
          `a-${tenant}`,
          tenant,
          `asset-${tenant}`,
          `${tenant}.png`,
          `${tenant}.png`,
          'image/png',
          `hash-${tenant}`,
          `originals/${tenant}.png`,
          `job-${tenant}`,
        ],
      );
    }

    // The platform administrator: role `superadmin`, tenant `*`.
    await db.query(
      'INSERT INTO users (id, tenant_id, username, email, password_hash, role) VALUES (?, ?, ?, ?, ?, ?)',
      [3, '*', 'root', 'root@dam.local', password, 'superadmin'],
    );
    await db.end();

    // The platform administrator has its own door: the tenant door refuses
    // it, so the probe goes through the platform one.
    const tenantDoor = await call('/api/v1/auth/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ username: 'root', password: 'Probe@123456' }),
    });
    assert.equal(
      tenantDoor.status,
      403,
      `the tenant door must refuse a platform administrator: ${JSON.stringify(tenantDoor.body)}`,
    );

    const login = await call('/api/v1/auth/platform-login', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ username: 'root', password: 'Probe@123456' }),
    });
    assert.equal(login.status, 200, `the superadmin must be able to log in: ${JSON.stringify(login.body)}`);
    const token = login.body.access_token;
    const auth = { authorization: `Bearer ${token}` };

    // The account shape names the two flags separately, so nothing has to
    // guess which one it is looking at:
    //
    //   - `is_tenant_admin` — the account administers *its own* tenant. The
    //     tenant's last administrator is protected from deletion, and the
    //     user list disables that button for them.
    //   - `is_platform_admin` — the account administers *every* tenant. This
    //     one lives above the tenants, so it is never in a tenant's user
    //     list, and the tenant rule does not apply to it.
    //
    // The old field was called `is_superuser` and meant the first of the
    // two, which is the opposite of what the name says — a caller that read
    // it as "platform administrator" got it exactly backwards.
    const meRes = await call('/api/v1/auth/me', { headers: auth });
    assert.equal(meRes.status, 200, `the superadmin must be able to read itself: ${JSON.stringify(meRes.body)}`);
    assert.equal(meRes.body.role, 'superadmin', `the account must be a platform administrator: ${JSON.stringify(meRes.body)}`);
    assert.equal(
      meRes.body.is_platform_admin,
      true,
      `a platform administrator must be flagged as one: ${JSON.stringify(meRes.body)}`,
    );
    assert.equal(
      meRes.body.is_tenant_admin,
      false,
      `a platform administrator does not administer one tenant: ${JSON.stringify(meRes.body)}`,
    );

    /** @type {{route: string, expected: number, got: number, items: number}[]} */
    const results = [];

    /**
     * @param {string} route
     * @param {number} expected
     * @param {number} got
     * @param {number} items
     */
    function record(route, expected, got, items) {
      results.push({ route, expected, got, items });
    }

    // --- assets (the branch that honours the wildcard) ---------------------
    const assets = await call('/api/v1/assets?page_size=200', { headers: auth });
    record('GET /api/v1/assets', 2, assets.status, (assets.body.items || []).length);

    // --- the routes the reviewer suspects ---------------------------------
    // `/stats` answers `{total, images, videos, total_size, recent}`; the
    // dashboard answers `{summary: {total_assets, ...}, upload_trend,
    // recent_assets}`. The probe counts the assets each of them reports.
    const stats = await call('/api/v1/stats', { headers: auth });
    record('GET /api/v1/stats', 200, stats.status, stats.body ? stats.body.total : -1);

    const dashboard = await call('/api/v1/stats/dashboard', { headers: auth });
    record(
      'GET /api/v1/stats/dashboard',
      200,
      dashboard.status,
      dashboard.body && dashboard.body.summary ? dashboard.body.summary.total_assets : -1,
    );

    const keys = await call('/api/v1/api-keys', { headers: auth });
    record('GET /api/v1/api-keys', 200, keys.status, (keys.body.items || keys.body || []).length);

    const hooks = await call('/api/v1/webhooks', { headers: auth });
    record('GET /api/v1/webhooks', 200, hooks.status, (hooks.body.items || hooks.body || []).length);

    const tags = await call('/api/v1/tags', { headers: auth });
    record('GET /api/v1/tags', 200, tags.status, (tags.body.items || tags.body || []).length);

    const categories = await call('/api/v1/categories', { headers: auth });
    record('GET /api/v1/categories', 200, categories.status, (categories.body.items || categories.body || []).length);

    const users = await call('/api/v1/users', { headers: auth });
    record('GET /api/v1/users', 200, users.status, (users.body.items || users.body || []).length);

    const job = await call('/api/v1/jobs/by-comfyui/job-tenant-a', { headers: auth });
    record('GET /api/v1/jobs/by-comfyui/job-tenant-a', 200, job.status, job.body && job.body.id ? 1 : 0);

    console.log('\n--- the superadmin wildcard, per route ---');
    for (const entry of results) {
      // `/jobs/by-comfyui` answers with one asset, not a list, so its
      // threshold is 1; every other route must show at least the two
      // tenants' worth of rows.
      const expectedMinimum = entry.route.includes('by-comfyui') ? 1 : 2;
      console.log(
        `  ${entry.route.padEnd(42)} status ${entry.got}, items ${entry.items}` +
          `  ${entry.items >= expectedMinimum ? 'OK' : '<-- EMPTY'}`,
      );
    }

    const broken = results.filter((entry) => {
      if (entry.route.includes('/stats')) return entry.items <= 0;
      if (entry.route.includes('by-comfyui')) return entry.items < 1;
      return entry.items < 2;
    });
    console.log(
      `\n${broken.length} route(s) answer the superadmin with an empty set: ` +
        broken.map((entry) => entry.route).join(', '),
    );

    // --- the write path ----------------------------------------------------
    // A platform administrator's scope covers every tenant, so it names none.
    // A row that names the wildcard belongs to nobody: no tenant admin can
    // read it, and an account created against it cannot authenticate — there
    // is no tenant row for the wildcard to resolve to, so every request it
    // makes is refused. A write therefore has to name a concrete tenant, and
    // the superadmin names it in `X-Tenant`.
    const json = { 'content-type': 'application/json' };

    const unnamed = await call('/api/v1/categories', {
      method: 'POST',
      headers: { ...json, ...auth },
      body: JSON.stringify({ name: 'no tenant named' }),
    });
    assert.equal(
      unnamed.status,
      400,
      `a write that names no tenant must be refused: ${JSON.stringify(unnamed.body)}`,
    );
    assert.equal(
      unnamed.body && unnamed.body.code,
      'TENANT_REQUIRED',
      `the refusal must name itself: ${JSON.stringify(unnamed.body)}`,
    );

    const bogus = await call('/api/v1/categories', {
      method: 'POST',
      headers: { ...json, ...auth, 'x-tenant': 'no-such-tenant' },
      body: JSON.stringify({ name: 'a tenant that does not exist' }),
    });
    assert.equal(
      bogus.status,
      400,
      `a write into a tenant that does not exist must be refused: ${JSON.stringify(bogus.body)}`,
    );
    assert.equal(
      bogus.body && bogus.body.code,
      'NO_SUCH_TENANT',
      `the refusal must name itself: ${JSON.stringify(bogus.body)}`,
    );

    const named = await call('/api/v1/categories', {
      method: 'POST',
      headers: { ...json, ...auth, 'x-tenant': 'tenant-a' },
      body: JSON.stringify({ name: 'written by the platform administrator' }),
    });
    assert.equal(
      named.status,
      201,
      `a write into a named tenant must succeed: ${JSON.stringify(named.body)}`,
    );
    // The category DTO does not carry the tenant, so the row is checked where
    // it lives: in the database.
    assert.equal(
      await tenantOfRow('categories', named.body.id),
      'tenant-a',
      'the row must belong to the tenant it was named for',
    );

    // The header is not a way out of a tenant. A caller who already speaks
    // for one tenant writes into that tenant, whatever the header says.
    const ownerLogin = await call('/api/v1/auth/login', {
      method: 'POST',
      headers: json,
      body: JSON.stringify({ username: 'owner-tenant-a', password: 'Probe@123456' }),
    });
    assert.equal(
      ownerLogin.status,
      200,
      `a tenant owner must be able to log in: ${JSON.stringify(ownerLogin.body)}`,
    );
    const ownerWrite = await call('/api/v1/categories', {
      method: 'POST',
      headers: {
        ...json,
        authorization: `Bearer ${ownerLogin.body.access_token}`,
        'x-tenant': 'tenant-b',
      },
      body: JSON.stringify({ name: 'a tenant owner naming another tenant' }),
    });
    assert.equal(
      ownerWrite.status,
      201,
      `a tenant owner must be able to write: ${JSON.stringify(ownerWrite.body)}`,
    );
    assert.equal(
      await tenantOfRow('categories', ownerWrite.body.id),
      'tenant-a',
      "the header must not move a write out of the caller's own tenant",
    );

    // The account it created has to work: an account whose tenant does not
    // exist can log in and is then refused every single request.
    const created = await call('/api/v1/users', {
      method: 'POST',
      headers: { ...json, ...auth, 'x-tenant': 'tenant-b' },
      body: JSON.stringify({ username: 'made-by-root', password: 'Probe@123456', role: 'viewer' }),
    });
    assert.equal(
      created.status,
      201,
      `a user write into a named tenant must succeed: ${JSON.stringify(created.body)}`,
    );
    assert.equal(
      created.body.tenant_id,
      'tenant-b',
      'the user must belong to the tenant it was named for',
    );
    assert.equal(
      await tenantOfRow('users', created.body.id),
      'tenant-b',
      'the user row must belong to the tenant it was named for',
    );

    const createdLogin = await call('/api/v1/auth/login', {
      method: 'POST',
      headers: json,
      body: JSON.stringify({ username: 'made-by-root', password: 'Probe@123456' }),
    });
    assert.equal(
      createdLogin.status,
      200,
      `the created account must be able to log in: ${JSON.stringify(createdLogin.body)}`,
    );
    const createdMe = await call('/api/v1/auth/me', {
      headers: { authorization: `Bearer ${createdLogin.body.access_token}` },
    });
    assert.equal(
      createdMe.status,
      200,
      `the created account must be able to act: ${JSON.stringify(createdMe.body)}`,
    );

    // --- the header narrows the reads too --------------------------------
    // One header, one meaning: the tenant a request speaks for. A read that
    // names it must answer with that tenant's rows and nobody else's —
    // otherwise "every tenant" and "this tenant" would be two meanings for
    // the same header, and the UI could never show one tenant's data.
    const narrowed = await call('/api/v1/users?page_size=200', {
      headers: { ...auth, 'x-tenant': 'tenant-a' },
    });
    assert.equal(
      narrowed.status,
      200,
      `a narrowed read must succeed: ${JSON.stringify(narrowed.body)}`,
    );
    const narrowedTenants = [...new Set((narrowed.body.items || []).map((u) => u.tenant_id))];
    assert.deepEqual(
      narrowedTenants,
      ['tenant-a'],
      'a narrowed read must only show the tenant the header named',
    );

    // The same tenant, named by its slug and by its name: the header takes a
    // reference, not only an id, because the UI offers names.
    for (const reference of ['tenant-a-slug', 'Tenant A']) {
      const byReference = await call('/api/v1/users?page_size=200', {
        headers: { ...auth, 'x-tenant': reference },
      });
      assert.equal(
        byReference.status,
        200,
        `the tenant reference "${reference}" must resolve: ${JSON.stringify(byReference.body)}`,
      );
      const referenceTenants = [
        ...new Set((byReference.body.items || []).map((u) => u.tenant_id)),
      ];
      assert.deepEqual(
        referenceTenants,
        ['tenant-a'],
        `the reference "${reference}" must name the same tenant the id names`,
      );
    }

    // A reference that names no tenant is refused, and it says which refusal.
    const unknownReference = await call('/api/v1/users', {
      headers: { ...auth, 'x-tenant': 'no-such-tenant' },
    });
    assert.equal(
      unknownReference.status,
      400,
      `a reference to a tenant that does not exist must be refused: ${JSON.stringify(unknownReference.body)}`,
    );
    assert.equal(
      unknownReference.body && unknownReference.body.code,
      'NO_SUCH_TENANT',
      `the refusal must name itself: ${JSON.stringify(unknownReference.body)}`,
    );

    // --- the tenant registry ----------------------------------------------
    const registry = await call('/api/v1/tenants', { headers: auth });
    assert.equal(
      registry.status,
      200,
      `a platform administrator must be able to list the tenants: ${JSON.stringify(registry.body)}`,
    );
    assert.ok(
      ['tenant-a', 'tenant-b'].every((id) => registry.body.items.some((t) => t.id === id)),
      'the registry must list every tenant of the platform',
    );
    assert.ok(
      registry.body.items.some((t) => t.id === 'tenant-a' && t.name === 'Tenant A'),
      'the registry must carry the tenant id the request names and the name a human reads',
    );

    // The counts have to be *right*, not merely present. They are checked
    // against the rows themselves, not against numbers written down here:
    // a hardcoded expectation only proves the count did not change, and it
    // goes stale the moment the fixture grows.
    const expectedCounts = await countsOfRow('tenant-a', 'tenant-b');
    for (const id of ['tenant-a', 'tenant-b']) {
      const listed = registry.body.items.find((t) => t.id === id);
      assert.equal(
        listed.asset_count,
        expectedCounts[id].asset_count,
        `the registry must count the assets of ${id} correctly`,
      );
      assert.equal(
        listed.user_count,
        expectedCounts[id].user_count,
        `the registry must count the users of ${id} correctly`,
      );
    }
    // And the two tenants are counted separately: a count that ignored the
    // tenant would answer the same number for both.
    assert.notEqual(
      expectedCounts['tenant-a'].user_count,
      expectedCounts['tenant-b'].user_count,
      'the fixture must hold different numbers of users, or the counts are not being told apart',
    );

    // The registry is the platform administrator's: a tenant admin has no
    // business learning the names of the tenants they share a platform with.
    const deniedRegistry = await call('/api/v1/tenants', {
      headers: { authorization: `Bearer ${ownerLogin.body.access_token}` },
    });
    assert.equal(
      deniedRegistry.status,
      403,
      'a tenant admin must not read the tenant registry',
    );

    // --- updates and deletes ----------------------------------------------
    // This is the gap the header closes: a platform administrator's scope
    // names no tenant, so every update answered 404 — the row was there, the
    // tenant it belonged to was not.
    const unnamedUpdate = await call('/api/v1/categories/cat-tenant-a', {
      method: 'PUT',
      headers: { ...json, ...auth },
      body: JSON.stringify({ name: 'renamed without naming a tenant' }),
    });
    assert.equal(
      unnamedUpdate.status,
      400,
      'an update that names no tenant must be refused',
    );
    assert.equal(
      unnamedUpdate.body && unnamedUpdate.body.code,
      'TENANT_REQUIRED',
      `the refusal must name itself: ${JSON.stringify(unnamedUpdate.body)}`,
    );

    const renamed = await call('/api/v1/categories/cat-tenant-a', {
      method: 'PUT',
      headers: { ...json, ...auth, 'x-tenant': 'tenant-a' },
      body: JSON.stringify({ name: 'renamed by the platform administrator' }),
    });
    assert.equal(
      renamed.status,
      200,
      `an update in a named tenant must succeed: ${JSON.stringify(renamed.body)}`,
    );
    assert.equal(
      renamed.body && renamed.body.name,
      'renamed by the platform administrator',
      'the update must land',
    );

    // The same request, against the other tenant's row, must not reach it.
    const foreign = await call('/api/v1/categories/cat-tenant-b', {
      method: 'PUT',
      headers: { ...json, ...auth, 'x-tenant': 'tenant-a' },
      body: JSON.stringify({ name: 'reaching into another tenant' }),
    });
    assert.equal(
      foreign.status,
      404,
      'a narrowed update must not reach another tenant\'s row',
    );

    const removed = await call('/api/v1/categories/cat-tenant-b', {
      method: 'DELETE',
      headers: { ...json, ...auth, 'x-tenant': 'tenant-b' },
    });
    assert.equal(
      removed.status,
      204,
      `a delete in a named tenant must succeed: ${JSON.stringify(removed.body)}`,
    );

    // --- the manifest narrows as well -------------------------------------
    const manifest = await call('/api/v1/manifest', {
      headers: { ...auth, 'x-tenant': 'tenant-a' },
    });
    assert.equal(
      manifest.status,
      200,
      `a narrowed manifest must succeed: ${JSON.stringify(manifest.body)}`,
    );
    const manifestTenants = [
      ...new Set((manifest.body.assets || []).map((a) => a.tenant_id)),
    ];
    assert.deepEqual(
      manifestTenants,
      ['tenant-a'],
      'the manifest must follow the same narrowing as every other read',
    );

    // --- the tenant management ---------------------------------------------
    // The platform administrator is the one who decides how many tenants there
    // are and what they are called. The tenant admin is not: they manage the
    // contents of their own tenant, not the tenant list.
    const tenantAdminCreate = await call('/api/v1/tenants', {
      method: 'POST',
      headers: { ...json, authorization: `Bearer ${ownerLogin.body.access_token}` },
      body: JSON.stringify({ name: 'a tenant made by a tenant admin' }),
    });
    assert.equal(
      tenantAdminCreate.status,
      403,
      'a tenant admin must not create a tenant',
    );

    const createdTenant = await call('/api/v1/tenants', {
      method: 'POST',
      headers: { ...json, ...auth },
      body: JSON.stringify({ name: 'Acme Corp', slug: 'acme' }),
    });
    assert.equal(
      createdTenant.status,
      201,
      `the platform administrator must be able to create a tenant: ${JSON.stringify(createdTenant.body)}`,
    );
    assert.equal(
      createdTenant.body && createdTenant.body.slug,
      'acme',
      'the tenant must carry the slug it was given',
    );
    assert.equal(
      typeof (createdTenant.body || {}).asset_count,
      'number',
      'the tenant must carry its asset count as a number',
    );
    assert.equal(
      (createdTenant.body || {}).asset_count,
      0,
      'a new tenant holds nothing yet',
    );

    // The same slug cannot be taken twice.
    const duplicate = await call('/api/v1/tenants', {
      method: 'POST',
      headers: { ...json, ...auth },
      body: JSON.stringify({ name: 'Acme Again', slug: 'acme' }),
    });
    assert.equal(duplicate.status, 409, 'a slug that is taken must be refused');
    assert.equal(
      duplicate.body && duplicate.body.code,
      'TENANT_EXISTS',
      `the refusal must name itself: ${JSON.stringify(duplicate.body)}`,
    );

    // A tenant without a name is not a tenant.
    const nameless = await call('/api/v1/tenants', {
      method: 'POST',
      headers: { ...json, ...auth },
      body: JSON.stringify({ name: '   ' }),
    });
    assert.equal(nameless.status, 400, 'a tenant without a name must be refused');

    // A Chinese name produces a Chinese slug — which no HTTP header can carry
    // — so the id is generated instead. The tenant is still addressable.
    const chinese = await call('/api/v1/tenants', {
      method: 'POST',
      headers: { ...json, ...auth },
      body: JSON.stringify({ name: '视觉工作室' }),
    });
    assert.equal(chinese.status, 201, 'a Chinese tenant name must be accepted');
    assert.match(
      chinese.body && chinese.body.id,
      /^[A-Za-z0-9][A-Za-z0-9._-]*$/,
      'the id of a tenant must always be usable in a header',
    );

    // A tenant can be renamed and suspended.
    const suspended = await call(`/api/v1/tenants/${createdTenant.body.id}`, {
      method: 'PUT',
      headers: { ...json, ...auth },
      body: JSON.stringify({ name: 'Acme Corporation', status: 'suspended' }),
    });
    assert.equal(suspended.status, 200, 'a tenant must be updatable');
    assert.equal(suspended.body && suspended.body.name, 'Acme Corporation');
    assert.equal(suspended.body && suspended.body.status, 'suspended');

    // The tenant's own webhook endpoints hear about the change.
    //
    // `tenant.created` and `tenant.updated` are in the vocabulary on both
    // sides — the backend accepts them, the interface offers them — and
    // nothing emitted them. A subscription the user could tick, and tick
    // again, and never see fire.
    //
    // The delivery is fire-and-forget and the endpoint points at a dead
    // port, so what is observed here is the **log row** the delivery
    // reserves before it leaves. That row is what proves the event was
    // emitted at all.
    {
      await queryRows(
        'UPDATE webhook_endpoints SET events = ? WHERE id = ?',
        ['asset.created,tenant.created,tenant.updated', 'hook-tenant-a'],
      );
      const renamed = await call('/api/v1/tenants/tenant-a', {
        method: 'PUT',
        headers: { ...json, ...auth },
        body: JSON.stringify({ name: 'Tenant A Renamed' }),
      });
      assert.equal(renamed.status, 200, 'the rename must succeed');
      // The dispatch reserves its log row before the request leaves, so the
      // row is there as soon as the write returns.
      await new Promise((resolve) => setTimeout(resolve, 300));
      const deliveries = await queryRows(
        "SELECT event, tenant_id FROM webhook_logs WHERE event IN ('tenant.created','tenant.updated')",
      );
      assert.ok(
        deliveries.length > 0,
        'a tenant event must reach the tenant\'s own webhook endpoints',
      );
      assert.ok(
        deliveries.every((row) => row.tenant_id === 'tenant-a'),
        'a tenant event must go to that tenant\'s endpoints only — not to another tenant\'s',
      );
      assert.ok(
        deliveries.some((row) => row.event === 'tenant.updated'),
        'the rename must emit a tenant.updated',
      );
      // Put the name back, so the rest of the probe sees what it expects.
      await call('/api/v1/tenants/tenant-a', {
        method: 'PUT',
        headers: { ...json, ...auth },
        body: JSON.stringify({ name: 'Tenant A' }),
      });
      console.log('  a tenant event reaches the tenant\'s own endpoints   OK');
    }

    // A suspended tenant's accounts stop working at once.
    const doomed = await call('/api/v1/tenants', {
      method: 'POST',
      headers: { ...json, ...auth },
      body: JSON.stringify({ name: 'Doomed Inc', slug: 'doomed' }),
    });
    assert.equal(doomed.status, 201);
    const doomedUser = await call('/api/v1/users', {
      method: 'POST',
      headers: { ...json, ...auth, 'x-tenant': doomed.body.id },
      body: JSON.stringify({ username: 'doomed-owner', password: 'Probe@123456', role: 'viewer' }),
    });
    assert.equal(doomedUser.status, 201, 'the tenant must be able to hold an account');
    await call(`/api/v1/tenants/${doomed.body.id}`, {
      method: 'PUT',
      headers: { ...json, ...auth },
      body: JSON.stringify({ status: 'suspended' }),
    });
    const doomedLogin = await call('/api/v1/auth/login', {
      method: 'POST',
      headers: json,
      body: JSON.stringify({ username: 'doomed-owner', password: 'Probe@123456' }),
    });
    assert.equal(
      doomedLogin.status,
      403,
      'a suspended tenant must not let its accounts in',
    );

    // The destructive one: a tenant and everything inside it.
    const removedTenant = await call(`/api/v1/tenants/${doomed.body.id}`, {
      method: 'DELETE',
      headers: { ...json, ...auth },
    });
    assert.equal(
      removedTenant.status,
      200,
      `a tenant must be removable: ${JSON.stringify(removedTenant.body)}`,
    );
    assert.equal(
      await tenantOfRow('users', doomedUser.body.id),
      null,
      "the tenant's accounts must go with it",
    );
    assert.equal(
      await rowExists('tenants', doomed.body.id),
      false,
      'the tenant itself must be gone',
    );

    const missing = await call('/api/v1/tenants/no-such-tenant', {
      method: 'DELETE',
      headers: { ...json, ...auth },
    });
    assert.equal(missing.status, 404, 'a tenant that does not exist cannot be removed');

    console.log('\n--- the superadmin write path ---');
    console.log('  a write that names no tenant is refused       OK');
    console.log('  a write into a tenant that does not exist     OK');
    console.log('  a write into a named tenant lands there       OK');
    console.log('  the account it created can authenticate       OK');
    console.log('  the header does not move a tenant write       OK');
    console.log('\n--- the tenant header ---');
    console.log('  a narrowed read shows only the named tenant    OK');
    console.log('  a tenant resolves by id, by slug and by name  OK');
    console.log('  an unknown reference is refused by name       OK');
    console.log('  the registry lists every tenant               OK');
    console.log('  the registry is closed to a tenant admin      OK');
    console.log('  an update in a named tenant lands             OK');
    console.log('  a narrowed update cannot reach another tenant OK');
    console.log('  a delete in a named tenant lands              OK');
    console.log('  the manifest follows the same narrowing       OK');
    console.log('\n--- the tenant management ---');
    console.log('  a tenant admin cannot create a tenant        OK');
    console.log('  a tenant is created with a slug and a name    OK');
    console.log('  a slug that is taken is refused by name       OK');
    console.log('  a tenant without a name is refused            OK');
    console.log('  the id of a tenant is always header-safe      OK');
    console.log('  a tenant can be renamed and suspended         OK');
    console.log('  a suspended tenant locks its accounts out    OK');
    console.log('  a tenant is removed with everything in it     OK');
    console.log('  a tenant that does not exist cannot be gone   OK');
    console.log('superadmin probe OK');
  } finally {
    if (child) {
      const dying = child;
      child = null;
      dying.kill();
      await new Promise((resolve) => {
        if (dying.exitCode !== null) {
          resolve();
          return;
        }
        dying.once('exit', resolve);
        setTimeout(resolve, 3000);
      });
    }
    await dropSchema(SCHEMA);
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
}

main().catch((error) => {
  console.error('PROBE FAILED:', error && error.stack ? error.stack : error);
  process.exitCode = 1;
});
