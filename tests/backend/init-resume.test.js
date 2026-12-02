'use strict';

/**
 * The wizard has to survive a reload.
 *
 * ## Why this suite exists
 *
 * The setup wizard has three steps, and the operator may close the browser
 * between any two of them. When they come back, the wizard has to open on
 * the step that is still missing — not on a step that is already done.
 *
 * It used to open on the **database** form, every time, after the database
 * step had already run.
 *
 * The reason is a definition that conflated two different things. The
 * backend reported:
 *
 *   ```js
 *   database: hasDatabase && hasTenant,
 * ```
 *
 * `hasDatabase` means "the environment file names a schema" — that is what
 * the database step writes. `hasTenant` means "a tenant row exists" — and
 * a tenant row is created by the **administrator** step, one step later.
 *
 * So after the database step, `hasDatabase` is true and `hasTenant` is
 * false, and the step reports `false` — the very step that had just
 * succeeded. The wizard's mapping is "open on the first unfinished step",
 * so it opened on the database form.
 *
 * And the wizard could not get past it: the database step is not
 * idempotent in the way the operator needs — it tries to create the schema
 * the operator just created, and the administrator step refuses with "The
 * database step has not run yet" as long as the tenant is missing. The
 * operator was stuck, with a form for a database that already existed.
 *
 * The rule this suite pins: **each step reports on what that step did**.
 * The database step is done when the schema is written down, whether or not
 * a tenant exists yet.
 *
 * The frontend's own mapping — "open on the first unfinished step" — is
 * checked by the contract guard (`tests/lib/runtime-checks-init.js`). This
 * suite checks the backend's half: it has to report the steps in a way
 * that mapping can act on.
 */

const fs = require('fs');
const path = require('path');
const http = require('http');
const assert = require('assert');
const mysql = require('mysql2/promise');

const { closeWizardDb } = require('../../src/server/routes/init');
const { loadTestEnv } = require('./load-env');

// The wizard is what this suite walks, so the fixture must look like an
// installation nobody has configured yet: the developer's `.env` gives the
// database, and `loadTestEnv` drops the signing key and the finished-setup
// marker the developer's own instance carries.
loadTestEnv();

const TESTS_DIR = __dirname;
const INIT_TOKEN = 'integration-init-token';
const INIT_HEADERS = { 'X-Init-Token': INIT_TOKEN };

/**
 * The schema name for this run — dropped before and after.
 *
 * @returns {string}
 */
function schemaName() {
  return `dam_test_init_resume_${process.pid}`;
}

/**
 * An empty `envFile` the wizard can write, in its own directory.
 *
 * @returns {string}
 */
function envFilePath() {
  const dir = path.join(TESTS_DIR, 'test-init-resume-env');
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  return path.join(dir, '.env');
}

/**
 * Connect as the admin account (no schema selected).
 *
 * @returns {Promise<import('mysql2/promise').Connection>}
 */
function adminConnection() {
  return mysql.createConnection({
    host: process.env.DB_HOST || '127.0.0.1',
    port: parseInt(process.env.DB_PORT || '3306', 10),
    user: process.env.DB_USER || 'root',
    password: process.env.DB_PASSWORD || '',
    charset: 'utf8mb4_unicode_ci',
  });
}

/**
 * Drop the fixture schema.
 *
 * @param {string} dbName
 * @returns {Promise<void>}
 */
async function dropSchema(dbName) {
  try {
    const connection = await adminConnection();
    try {
      await connection.query(`DROP DATABASE IF EXISTS \`${dbName}\``);
    } finally {
      await connection.end();
    }
  } catch (error) {
    // Disposable fixture; the failure is reported by the assertion that
    // needed it, not here.
  }
}

/**
 * Perform an HTTP request and collect the response.
 *
 * @param {number} port
 * @param {string} method
 * @param {string} requestPath
 * @param {{body?: object, headers?: Record<string, string>}} [options]
 * @returns {Promise<{status: number, body: any, raw: string}>}
 */
function request(port, method, requestPath, options = {}) {
  const payload = options.body === undefined ? null : JSON.stringify(options.body);
  const headers = { ...(options.headers || {}) };
  if (payload !== null) {
    headers['Content-Type'] = 'application/json';
    headers['Content-Length'] = Buffer.byteLength(payload);
  }
  return new Promise((resolve, reject) => {
    const req = http.request(
      { hostname: '127.0.0.1', port, path: requestPath, method, headers },
      (res) => {
        const chunks = [];
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('end', () => {
          const raw = Buffer.concat(chunks).toString('utf8');
          let body = null;
          try {
            body = raw.length ? JSON.parse(raw) : null;
          } catch (error) {
            body = null;
          }
          resolve({ status: res.statusCode, body, raw });
        });
      },
    );
    req.on('error', reject);
    if (payload !== null) req.write(payload);
    req.end();
  });
}

/**
 * Start the server module on an OS-assigned port.
 *
 * @param {import('express').Express} app
 * @returns {Promise<import('http').Server>}
 */
function listen(app) {
  return new Promise((resolve, reject) => {
    const server = app.listen(0, '127.0.0.1', () => resolve(server));
    server.on('error', reject);
  });
}

/**
 * Stop a server and drop its keep-alive sockets.
 *
 * @param {import('http').Server} server
 * @returns {Promise<void>}
 */
function close(server) {
  return new Promise((resolve) => {
    server.close(() => resolve());
    if (typeof server.closeAllConnections === 'function') server.closeAllConnections();
  });
}

/**
 * Close the pool the server module opened.
 *
 * @param {import('express').Express} app
 * @returns {Promise<void>}
 */
async function closeDb(app) {
  const pool = app && app.locals && app.locals.db && app.locals.db.pool;
  if (pool) await pool.end();
}

/**
 * Boot the server module against the fixture configuration.
 *
 * @param {{envFile: string, dbName: string, storagePath: string}} fixture
 * @returns {Promise<import('express').Express>}
 */
async function bootServer(fixture) {
  process.env.DB_NAME = fixture.dbName;
  process.env.STORAGE_DIR = fixture.storagePath;
  delete process.env.JWT_SECRET;
  process.env.SEED_SAMPLE_ASSETS = '0';
  process.env.ENV_FILE = fixture.envFile;
  process.env.INIT_TOKEN = INIT_TOKEN;
  delete require.cache[require.resolve('../../src/server/server')];
  const app = require('../../src/server/server');
  await app.locals.ready;
  return app;
}

/**
 * @returns {Promise<void>}
 */
async function main() {
  const dbName = schemaName();
  const envFile = envFilePath();
  const storagePath = path.join(TESTS_DIR, 'test-storage-init-resume');
  fs.rmSync(storagePath, { recursive: true, force: true });
  await dropSchema(dbName);

  let app = await bootServer({ envFile, dbName, storagePath });
  let server = await listen(app);
  let port = server.address().port;

  try {
    // --- 1) the database step runs ----------------------------------------
    const dbPassword = process.env.DB_PASSWORD || '';
    const created = await request(port, 'POST', '/api/init/database', {
      headers: INIT_HEADERS,
      body: {
        host: process.env.DB_HOST || '127.0.0.1',
        port: parseInt(process.env.DB_PORT || '3306', 10),
        user: process.env.DB_USER || 'root',
        password: dbPassword,
        database: dbName,
      },
    });
    assert.strictEqual(
      created.status,
      200,
      `the database step must be answered, got ${created.status}: ${created.raw}`,
    );
    console.log('the database step ran');

    // --- 2) the operator reloads the browser ------------------------------
    //
    // This is the whole scenario: the browser is reloaded, the wizard asks
    // the server where it got to, and the server answers.
    const afterReload = await request(port, 'GET', '/api/init/status');
    assert.strictEqual(
      afterReload.status,
      200,
      `the status must be answered, got ${afterReload.status}`,
    );

    // The database step is done: it wrote the schema into the environment
    // file. The tenant does not exist yet — the administrator step is the
    // one that creates it — and that must not make the database step
    // report itself as unfinished.
    assert.strictEqual(
      afterReload.body.steps.database,
      true,
      'the database step must report itself as done once it has written the schema — ' +
        'the tenant is created by the administrator step, one step later',
    );
    assert.strictEqual(
      afterReload.body.steps.admin,
      false,
      'the administrator step must still be waiting',
    );
    console.log('after a reload the database step reports itself as done');

    // --- 3) the wizard opens on the administrator step --------------------
    //
    // The mapping the frontend uses is "open on the first unfinished step",
    // and the frontend's own guard checks that mapping
    // (`tests/lib/runtime-checks-init.js`). What the backend has to do is
    // report the steps in a way that mapping can act on: the database step
    // done, the administrator step not — so the first unfinished step is
    // the administrator.
    assert.strictEqual(
      afterReload.body.steps.database,
      true,
      'the database step must report itself as done',
    );
    assert.strictEqual(
      afterReload.body.steps.admin,
      false,
      'the administrator step must still be the first unfinished one',
    );
    console.log('after a reload the first unfinished step is the administrator');

    // --- 4) the administrator step is reachable ---------------------------
    //
    // The operator was stuck: the administrator step refused with "The
    // database step has not run yet" because the database step had not
    // reported itself as done, and the database step did not report itself
    // as done because it was waiting for a tenant. The steps are in a knot.
    const admin = await request(port, 'POST', '/api/init/admin', {
      headers: INIT_HEADERS,
      body: {
        username: 'resumeadmin',
        password: 'Resume@123456',
        email: 'resume@example.com',
      },
    });
    assert.strictEqual(
      admin.status,
      200,
      `the administrator step must be reachable after a reload, got ${admin.status}: ${admin.raw}`,
    );
    console.log('the administrator step is reachable after a reload');

    // --- 5) and the instance finishes -------------------------------------
    const seeded = await request(port, 'POST', '/api/init/seed', { headers: INIT_HEADERS });
    assert.strictEqual(
      seeded.status,
      200,
      `the seed step must be answered, got ${seeded.status}: ${seeded.raw}`,
    );

    const finalStatus = await request(port, 'GET', '/api/init/status');
    assert.strictEqual(
      finalStatus.body.initialized,
      true,
      'the instance must report itself as initialized once it is set up',
    );
    assert.deepStrictEqual(
      finalStatus.body.steps,
      { database: true, admin: true, seed: true },
      'every step must report itself as done',
    );
    console.log('the instance finishes the wizard');

    console.log('init resume OK');
  } finally {
    await close(server);
    await closeDb(app);
    await closeWizardDb();
    await dropSchema(dbName);
    fs.rmSync(path.join(TESTS_DIR, 'test-init-resume-env'), { recursive: true, force: true });
    fs.rmSync(storagePath, { recursive: true, force: true });
  }
}

main().catch((error) => {
  console.error('TEST FAILED:', error && error.stack ? error.stack : error);
  process.exit(1);
});
