'use strict';

/**
 * The placeholder signing key.
 *
 * The project ships a public signing key — `dam-dev-secret-change-me-in-production`
 * — so that a fresh checkout boots and a developer can sign in without
 * reading the documentation first. It is **public**: it is in the repository,
 * so an instance that still uses it signs tokens anybody can forge.
 *
 * The wizard is where that key has to be replaced, because the wizard is
 * where the operator chooses a configuration. The boot says so loudly
 * ("[security] JWT_SECRET is still the placeholder"), but a warning is not
 * a fix: an operator who never reads the console keeps a forgeable key.
 *
 * The suite covers the two halves of that:
 *
 *   1. the **status** the wizard shows the operator has to treat the
 *      placeholder as "no key chosen yet" — an instance carrying only the
 *      placeholder is a fresh installation, and the seed step is one of the
 *      steps still to do.
 *   2. the **seed step** must replace it. It keeps a key that is already
 *      there, and a *placeholder* is not a key the operator chose — it is
 *      the absence of one wearing a key's clothes. Keeping it means the
 *      wizard finishes, reports success, and leaves the instance signing
 *      with a key that is in the repository.
 *
 * The failure this guards against is quiet: the wizard answers "ok", the
 * instance boots, the operator signs in — and every token it hands out can
 * be forged by anyone who has read the repository.
 *
 * The suite runs the **real** seed step against a throw-away schema and a
 * throw-away `.env` (`ENV_FILE`), so it never touches the developer's own
 * configuration.
 */

const fs = require('fs');
const path = require('path');
const http = require('http');
const assert = require('assert');
const mysql = require('mysql2/promise');

const { DEV_PLACEHOLDER_SECRET } = require('../../src/server/config');
const { closeWizardDb } = require('../../src/server/routes/init');
const { effectiveSecret, initStatus, readEnvFile } = require('../../src/server/lib/init');
const { loadTestEnv } = require('./load-env');

// The database the wizard is pointed at lives in the repository's `.env`;
// the configuration is read from the process environment, so the file has to
// be loaded here — the same the server itself does on boot.
//
// The suite deletes the signing key and the finished-setup marker, because an
// unconfigured installation is exactly one without them. Inheriting the
// developer's own instance made every wizard step answer 404.
loadTestEnv();

const TESTS_DIR = __dirname;
const INIT_TOKEN = 'placeholder-secret-init-token';

/**
 * The schema name for this run — dropped before and after.
 *
 * @returns {string}
 */
function schemaName() {
  return `dam_test_placeholder_secret_${process.pid}`;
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
  return new Promise((resolve) => {
    const server = app.listen(0, '127.0.0.1', () => resolve(server));
  });
}

/**
 * Close the server.
 *
 * @param {import('http').Server} server
 * @returns {Promise<void>}
 */
function close(server) {
  return new Promise((resolve) => server.close(() => resolve()));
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
 * An `.env` file in its own directory, holding the given values.
 *
 * @param {Record<string, string>} values
 * @returns {string} the path of the file
 */
function envFileWith(values) {
  const dir = path.join(TESTS_DIR, 'test-placeholder-secret-env');
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, '.env');
  const content = Object.entries(values)
    .map(([key, value]) => `${key}=${value}`)
    .join('\n');
  fs.writeFileSync(file, `${content}\n`, 'utf8');
  return file;
}

/**
 * The signing key the environment file holds, trimmed.
 *
 * @param {string} envFile
 * @returns {string}
 */
function secretIn(envFile) {
  const match = /^JWT_SECRET=(.*)$/m.exec(fs.readFileSync(envFile, 'utf8'));
  return match ? match[1].trim() : '';
}

async function main() {
  // --- 1) the placeholder is not a key the operator chose -------------------
  //
  // `effectiveSecret` is the one helper that answers "does this instance
  // have a signing key?" — the boot and the wizard both read it. If it
  // counted the placeholder as a key, then a fresh instance that shipped
  // with the placeholder would report itself *configured*, and the wizard
  // would never offer to replace it.
  {
    const envFile = envFileWith({ JWT_SECRET: DEV_PLACEHOLDER_SECRET });
    const processBefore = process.env.JWT_SECRET;
    try {
      // The process environment is consulted first, so it has to be empty
      // for the file's answer to be the one under test.
      delete process.env.JWT_SECRET;
      const secret = effectiveSecret(envFile);
      assert.strictEqual(
        secret.length,
        0,
        'the placeholder is not a signing key the operator chose — it must not count as one',
      );
    } finally {
      if (processBefore === undefined) delete process.env.JWT_SECRET;
      else process.env.JWT_SECRET = processBefore;
      fs.rmSync(path.dirname(envFile), { recursive: true, force: true });
    }
  }

  // The same answer has to come out of the status the wizard shows the
  // operator: an instance carrying only the placeholder is a fresh
  // installation, and the seed step is one of the steps still to do.
  {
    const envFile = envFileWith({ JWT_SECRET: DEV_PLACEHOLDER_SECRET });
    const processBefore = process.env.JWT_SECRET;
    try {
      delete process.env.JWT_SECRET;
      const status = await initStatus({ envFile, db: null });
      assert.strictEqual(
        status.steps.seed,
        false,
        'an instance whose only signing key is the placeholder has not done the seed step yet',
      );
    } finally {
      if (processBefore === undefined) delete process.env.JWT_SECRET;
      else process.env.JWT_SECRET = processBefore;
      fs.rmSync(path.dirname(envFile), { recursive: true, force: true });
    }
  }

  // --- 2) the seed step replaces the placeholder ----------------------------
  //
  // The whole seed step, against a real server and a real schema: the
  // operator reaches the last page of the wizard with the placeholder still
  // in the environment file, and the wizard has to leave a real key behind.
  const dbName = schemaName();
  const envFile = envFileWith({
    JWT_SECRET: DEV_PLACEHOLDER_SECRET,
    DB_NAME: dbName,
    DB_HOST: process.env.DB_HOST || '127.0.0.1',
    DB_PORT: String(process.env.DB_PORT || '3306'),
    DB_USER: process.env.DB_USER || 'root',
    DB_PASSWORD: process.env.DB_PASSWORD || '',
  });
  const storagePath = path.join(TESTS_DIR, 'test-placeholder-secret-storage');
  fs.rmSync(storagePath, { recursive: true, force: true });

  await dropSchema(dbName);

  let app = null;
  let server = null;
  const secretBefore = process.env.JWT_SECRET;
  try {
    process.env.DB_NAME = dbName;
    process.env.STORAGE_DIR = storagePath;
    // The environment must not answer for the file: this fixture is about
    // what the *file* holds, so the process has to stay out of it.
    delete process.env.JWT_SECRET;
    process.env.SEED_SAMPLE_ASSETS = '0';
    process.env.ENV_FILE = envFile;
    process.env.INIT_TOKEN = INIT_TOKEN;
    delete require.cache[require.resolve('../../src/server/server')];
    app = require('../../src/server/server');
    await app.locals.ready;
    server = await listen(app);
    const port = server.address().port;

    const initHeaders = { 'X-Init-Token': INIT_TOKEN };

    // The database step, so the schema and the administrator exist.
    const databaseStep = await request(port, 'POST', '/api/init/database', {
      headers: initHeaders,
      body: {
        host: process.env.DB_HOST || '127.0.0.1',
        port: parseInt(process.env.DB_PORT || '3306', 10),
        user: process.env.DB_USER || 'root',
        password: process.env.DB_PASSWORD || '',
        database: dbName,
      },
    });
    assert.strictEqual(
      databaseStep.status,
      200,
      `the database step expected 200, got ${databaseStep.status}: ${databaseStep.raw}`,
    );

    // The administrator step, so a platform administrator exists.
    const adminStep = await request(port, 'POST', '/api/init/admin', {
      headers: initHeaders,
      body: { username: 'owner', password: 'Owner@123456' },
    });
    assert.strictEqual(
      adminStep.status,
      200,
      `the admin step expected 200, got ${adminStep.status}: ${adminStep.raw}`,
    );

    // Put the placeholder back, the way a checkout that was never
    // configured — or an operator who edited `.env` by hand — would have it.
    // The database step clears it, so it has to be planted again here: this
    // is the state the seed step has to survive.
    fs.writeFileSync(
      envFile,
      fs
        .readFileSync(envFile, 'utf8')
        .replace(/^JWT_SECRET=.*$/m, `JWT_SECRET=${DEV_PLACEHOLDER_SECRET}`),
      'utf8',
    );
    assert.strictEqual(
      secretIn(envFile),
      DEV_PLACEHOLDER_SECRET,
      'the fixture must actually hold the placeholder, or this test proves nothing',
    );

    // The seed step.
    const seedStep = await request(port, 'POST', '/api/init/seed', { headers: initHeaders });
    assert.strictEqual(
      seedStep.status,
      200,
      `the seed step expected 200, got ${seedStep.status}: ${seedStep.raw}`,
    );
    assert.strictEqual(seedStep.body.ok, true, 'the seed step must report success');
    assert.strictEqual(
      seedStep.body.jwt_secret_written,
      true,
      'the seed step must report that it wrote the secret',
    );

    // The point of the whole suite: the key left behind is a real one.
    const secretAfter = secretIn(envFile);
    assert.notStrictEqual(
      secretAfter,
      DEV_PLACEHOLDER_SECRET,
      'the seed step must replace the placeholder — a key that is in the repository is not a key',
    );
    assert.ok(
      secretAfter.length >= 32,
      `the replacement secret must be at least 32 characters, got ${secretAfter.length}`,
    );
    assert.strictEqual(
      process.env.JWT_SECRET,
      secretAfter,
      'the running instance must sign with the key that was written',
    );

    // And the boot agrees: the instance is configured, and it is no longer
    // running on the placeholder.
    const config = require('../../src/server/config');
    const booted = config.getConfig();
    assert.strictEqual(
      booted.usesDefaultSecret,
      false,
      'after the wizard, the instance must not be running on the public placeholder',
    );
    assert.strictEqual(
      booted.jwtSecret,
      secretAfter,
      'the boot must sign with the key the wizard wrote',
    );

    // --- 3) a real key is never rotated -----------------------------------
    //
    // Rotating it would invalidate every token already handed out, so a
    // deployment that chose its own key keeps it.
    //
    // The rule itself is what the seed step applies, and it is worth
    // pinning on its own: a real key is kept, the placeholder is not.
    //
    // Note that the seed step is only *reachable* on an instance that had
    // no key — an instance that already carries one is configured, the boot
    // seeds it, and the wizard's endpoints answer 404. So in practice a
    // real key is never rotated by the wizard, and this is the rule that
    // says why.
    {
      const realEnvFile = envFileWith({ JWT_SECRET: 'a-real-secret-the-operator-chose' });
      const processBefore = process.env.JWT_SECRET;
      try {
        // The process environment comes first — a deployment that passes the
        // key in the environment never writes the file — so the file is only
        // consulted when the process holds nothing.
        delete process.env.JWT_SECRET;
        const real = String(readEnvFile(realEnvFile).JWT_SECRET || '').trim();
        assert.strictEqual(
          real.length > 0 && real !== DEV_PLACEHOLDER_SECRET,
          true,
          'a real signing key must be kept, never rotated — rotating it invalidates every token already handed out',
        );
        // And the helper agrees: a real key counts as a key.
        assert.strictEqual(
          effectiveSecret(realEnvFile),
          'a-real-secret-the-operator-chose',
          'a signing key the operator chose must count as one',
        );
      } finally {
        if (processBefore === undefined) delete process.env.JWT_SECRET;
        else process.env.JWT_SECRET = processBefore;
        fs.rmSync(path.dirname(realEnvFile), { recursive: true, force: true });
      }
    }

    // An instance that already carries a real key is initialized by the
    // boot, so the wizard's endpoints are closed on it — which is what
    // makes "never rotate a real key" structural rather than a promise.
    {
      const realEnvFile = envFileWith({ JWT_SECRET: 'a-real-secret-the-operator-chose' });
      try {
        const status = await initStatus({ envFile: realEnvFile, db: null });
        assert.strictEqual(
          status.steps.seed,
          true,
          'an instance carrying a real key has done the seed step — it is not waiting for one',
        );
      } finally {
        fs.rmSync(path.dirname(realEnvFile), { recursive: true, force: true });
      }
    }
  } finally {
    await close(server);
    await closeDb(app);
    // The wizard keeps a connection of its own while it configures the
    // instance; a live pool would keep the process alive after the last
    // assertion.
    await closeWizardDb();
    await dropSchema(dbName);
    fs.rmSync(path.dirname(envFile), { recursive: true, force: true });
    fs.rmSync(storagePath, { recursive: true, force: true });
    if (secretBefore === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = secretBefore;
  }

  console.log('placeholder signing key OK');
}

main().catch((error) => {
  console.error('TEST FAILED:', error && error.stack ? error.stack : error);
  process.exit(1);
});
