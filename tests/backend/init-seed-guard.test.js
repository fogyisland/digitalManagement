'use strict';

/**
 * The wizard's seed step, called before the database step.
 *
 * The seed writes to the database the wizard is pointed at. Before the
 * `/database` step has run, nothing points anywhere: there is no schema in
 * the process environment and none in the environment file.
 *
 * The seed step's only guards were "the instance is not initialized" and
 * "the caller has the token". So a caller who held the token could reach the
 * seed step before the database step — and the step went straight to
 * connecting. Two things could happen there, and both were wrong:
 *
 *   - The connection was built from `env.dbName`, which was `undefined`.
 *     `String(undefined)` is the **string** `"undefined"`, so the step
 *     asked MySQL to create a database literally named `undefined` — a junk
 *     schema, created silently, on the server's real account.
 *   - After the wizard began resolving its database from the process
 *     environment first, the same call handed `null` to the connect helper,
 *     which failed deep inside the pool with a message about a property of
 *     `null` — a 500 that says nothing about which step was missed.
 *
 * Either way the operator got an error that named a null pointer or a
 * mysterious schema instead of naming the step they had to run first.
 *
 * The step has to answer `400` and say which step is missing.
 *
 * The suite owns its own environment file, so it never touches the
 * developer's own configuration.
 */

const fs = require('fs');
const path = require('path');
const http = require('http');
const assert = require('assert');

const { loadTestEnv } = require('./load-env');

// 这个套件走的是向导的 seed 步骤，所以夹具必须像一台**还没配置过**的实例：
// 数据库来自仓库 `.env`，签名密钥与 `INITIALIZED` 都要丢掉——否则开发机
// 自己那台已完成的实例会替夹具作答，向导每一步都返回 404。
loadTestEnv();

const TESTS_DIR = __dirname;
const INIT_TOKEN = 'seed-guard-init-token';

/**
 * An environment file that names no schema at all.
 *
 * The wizard reads the file for `DB_NAME`; a file without that key is what
 * an installation that has not run the database step looks like.
 *
 * @returns {string}
 */
function envFilePath() {
  const dir = path.join(TESTS_DIR, 'test-seed-guard-env');
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, '.env');
  fs.writeFileSync(file, 'JWT_SECRET=\n', 'utf8');
  return file;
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
 * @returns {Promise<void>}
 */
async function main() {
  const envFile = envFilePath();
  const storagePath = path.join(TESTS_DIR, 'test-seed-guard-storage');
  fs.rmSync(storagePath, { recursive: true, force: true });

  // The point of the suite: **no** schema is named anywhere. The process
  // environment has no `DB_NAME`, and the environment file has none either.
  const savedEnv = {
    DB_NAME: process.env.DB_NAME,
    DB_HOST: process.env.DB_HOST,
    DB_PORT: process.env.DB_PORT,
    DB_USER: process.env.DB_USER,
    DB_PASSWORD: process.env.DB_PASSWORD,
    STORAGE_DIR: process.env.STORAGE_DIR,
    SEED_SAMPLE_ASSETS: process.env.SEED_SAMPLE_ASSETS,
    ENV_FILE: process.env.ENV_FILE,
    INIT_TOKEN: process.env.INIT_TOKEN,
    JWT_SECRET: process.env.JWT_SECRET,
  };
  delete process.env.DB_NAME;
  delete process.env.JWT_SECRET;
  process.env.STORAGE_DIR = storagePath;
  process.env.SEED_SAMPLE_ASSETS = '0';
  process.env.ENV_FILE = envFile;
  process.env.INIT_TOKEN = INIT_TOKEN;

  let app = null;
  let server = null;
  try {
    delete require.cache[require.resolve('../../src/server/server')];
    app = require('../../src/server/server');
    await app.locals.ready;
    server = await listen(app);
    const port = server.address().port;

    // The wizard is open — an installation with no signing key and no
    // administrator is exactly what the wizard is for.
    const status = await request(port, 'GET', '/api/init/status');
    assert.strictEqual(status.status, 200, `status expected 200, got ${status.status}`);
    assert.strictEqual(
      status.body.initialized,
      false,
      'an instance with no schema and no key must not report itself as initialized',
    );

    // --- 1) the seed step refuses to run without a database ---------------
    const seeded = await request(port, 'POST', '/api/init/seed', {
      headers: { 'X-Init-Token': INIT_TOKEN },
    });
    assert.strictEqual(
      seeded.status,
      400,
      `the seed step without a database must answer 400, got ${seeded.status}: ${seeded.raw}`,
    );
    assert.ok(
      typeof seeded.body === 'object' && seeded.body !== null,
      `the refusal must carry a body, got ${seeded.raw}`,
    );
    assert.strictEqual(
      seeded.body.detail,
      'The database step has not run yet',
      `the refusal must name the step that is missing, got ${seeded.raw}`,
    );
    assert.ok(
      !/null|undefined/i.test(seeded.raw),
      `the refusal must not leak a null pointer, got ${seeded.raw}`,
    );

    // --- 2) the administrator step refuses the same way --------------------
    // The two steps write to the same place, so they have to fail the same
    // way. A caller who runs them out of order has to be told which one to
    // run first, in the same words.
    const administered = await request(port, 'POST', '/api/init/admin', {
      headers: { 'X-Init-Token': INIT_TOKEN },
      body: { username: 'owner', password: 'Owner@123456' },
    });
    assert.strictEqual(
      administered.status,
      400,
      `the administrator step without a database must answer 400, got ${administered.status}: ${administered.raw}`,
    );
    assert.strictEqual(
      administered.body.detail,
      'The database step has not run yet',
      `the administrator step must name the step that is missing, got ${administered.raw}`,
    );

    // --- 3) the refusal did not write the environment file ----------------
    // A refused step must leave the installation exactly as it found it.
    const written = fs.readFileSync(envFile, 'utf8');
    assert.ok(
      !/^DB_NAME=/m.test(written),
      `a refused step must not name a database, the file says: ${written}`,
    );

    // --- 4) the instance is still open for another try --------------------
    const after = await request(port, 'GET', '/api/init/status');
    assert.strictEqual(
      after.body.initialized,
      false,
      'a refused step must leave the wizard open',
    );

    console.log('seed step guard OK');
  } finally {
    if (server) await close(server);
    if (app) await closeDb(app);
    const { closeWizardDb } = require('../../src/server/routes/init');
    await closeWizardDb();
    for (const [key, value] of Object.entries(savedEnv)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    fs.rmSync(path.join(TESTS_DIR, 'test-seed-guard-env'), { recursive: true, force: true });
    fs.rmSync(storagePath, { recursive: true, force: true });
  }
}

main().catch((error) => {
  console.error('TEST FAILED:', error && error.stack ? error.stack : error);
  process.exit(1);
});
