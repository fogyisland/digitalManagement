'use strict';

/**
 * A server with no database must serve the setup wizard, not die.
 *
 * ## The failure this pins
 *
 * A fresh installation has no `.env`, so `isConfigured` is false and the
 * startup path deliberately stops before touching the database — there is no
 * database to create yet, and creating one against a name nobody chose would
 * be a guess.
 *
 * The banner then went looking for the accounts it would print:
 *
 * ```js
 * const accounts = await listLoginAccounts(db);   // <- the crash
 * app.listen(config.port, config.host, () => { … });
 * ```
 *
 * But `listLoginAccounts` queries `users` — a table in a database that does
 * not exist yet. MySQL answers `ER_BAD_DB_ERROR` and the process died before
 * it ever called `app.listen`.
 *
 * The operator's first contact with a fresh install was a crash. The wizard
 * the startup message pointed them at (`open http://localhost:PORT/init`) was
 * never reachable.
 *
 * ## What the probe checks
 *
 * The server boots against a database that does not exist, and:
 *
 *   - it must still be listening — the process must not die;
 *   - `/api/init/status` must answer, saying the instance is not initialized;
 *   - the crash must not appear in the child's output.
 *
 * The database name is one this probe owns and never creates, so the state
 * under test is exactly "the database is not there".
 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const net = require('node:net');
const path = require('node:path');
const { spawn } = require('node:child_process');

const { fixtureSchema } = require('./fixture-schema');
const { loadTestEnv } = require('./load-env');

// The database comes from the repository's `.env`; the signing key and the
// finished-setup marker do not — this suite boots an installation that has
// never been configured, and inheriting them closed the wizard it walks.
loadTestEnv();

const ROOT = path.resolve(__dirname, '..', '..');
const SERVER = path.join(ROOT, 'src', 'server', 'server.js');

const DB_HOST = process.env.DB_HOST || '127.0.0.1';
const DB_PORT = parseInt(process.env.DB_PORT || '3306', 10);
const DB_USER = process.env.DB_USER || 'root';
const DB_PASSWORD = process.env.DB_PASSWORD || '';

/**
 * The schema this probe points at — one it never creates.
 *
 * The name is unique per run, so a concurrent run of this probe (a
 * developer and a CI job at the same time) cannot drop the schema this one
 * is pointing at.
 */
const SCHEMA = fixtureSchema('absent_db_probe');

let child = null;
let tmpRoot = '';
let envFile = '';
let storageDir = '';

/**
 * A port nothing is listening on.
 *
 * @returns {Promise<number>}
 */
function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

/**
 * Whether the server is answering.
 *
 * @param {number} port
 * @returns {Promise<boolean>}
 */
async function isHealthy(port) {
  try {
    const response = await fetch(`http://127.0.0.1:${port}/api/health`);
    return response.status === 200;
  } catch {
    return false;
  }
}

/**
 * Wait for the server to answer.
 *
 * @param {number} port
 * @param {number} [timeoutMs]
 * @returns {Promise<void>}
 */
async function waitForHealth(port, timeoutMs = 20000) {
  const deadline = Date.now() + timeoutMs;
  let last = 'the server never answered';
  while (Date.now() < deadline) {
    if (child && child.exitCode !== null) {
      throw new Error(
        `the server died on boot (exit ${child.exitCode}) — the setup wizard must be reachable`,
      );
    }
    if (await isHealthy(port)) return;
    last = 'the server is not answering';
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  throw new Error(`the server did not become healthy: ${last}`);
}

/**
 * @param {string} pathname
 * @returns {Promise<{status: number, body: any}>}
 */
async function call(pathname) {
  const response = await fetch(`http://127.0.0.1:${port}${pathname}`);
  const text = await response.text();
  let body = null;
  try {
    body = JSON.parse(text);
  } catch {
    body = text;
  }
  return { status: response.status, body };
}

let port = 0;
let output = '';

async function main() {
  tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'dam-absent-db-'));
  storageDir = path.join(tmpRoot, 'storage');
  fs.mkdirSync(storageDir, { recursive: true });

  // A fresh installation has no `.env` at all — that is the state under
  // test. The wizard is the path that is supposed to work from here.
  envFile = path.join(tmpRoot, '.env');
  fs.writeFileSync(envFile, '', 'utf8');

  port = await freePort();
  const childEnv = { ...process.env, JWT_SECRET: undefined };
  delete childEnv.JWT_SECRET;
  child = spawn(process.execPath, [SERVER], {
    env: {
      ...childEnv,
      PORT: String(port),
      HOST: '127.0.0.1',
      ENV_FILE: envFile,
      DB_HOST,
      DB_PORT: String(DB_PORT),
      DB_USER,
      DB_PASSWORD,
      DB_NAME: SCHEMA,
      STORAGE_DIR: storageDir,
      INIT_TOKEN: 'absent-db-probe-token',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout.on('data', (chunk) => {
    output += chunk.toString();
    process.stdout.write(`[backend] ${chunk}`);
  });
  child.stderr.on('data', (chunk) => {
    output += chunk.toString();
    process.stdout.write(`[backend] ${chunk}`);
  });

  await waitForHealth(port);

  // The wizard is the whole point of an instance with no database: it must
  // answer, and it must say the instance is not set up yet.
  const status = await call('/api/init/status');
  assert.equal(status.status, 200, `/api/init/status must answer 200 — got ${status.status}`);
  assert.equal(
    status.body && status.body.initialized,
    false,
    'an instance with no database must report that it is not initialized',
  );
  console.log('  the wizard answers on an instance with no database          OK');

  // The crash was an unhandled rejection. It must not have happened, and it
  // must not have taken the process down either — the health check above
  // already proved the process is alive, so this is about the message.
  assert.ok(
    !output.includes('Unknown database'),
    `the server must not query a database that does not exist:\n${output}`,
  );
  assert.ok(
    !output.includes('ER_BAD_DB_ERROR'),
    `the server must not fail on the missing database:\n${output}`,
  );
  console.log('  the missing database does not crash the server              OK');

  // And the wizard's own page is where the operator was told to go.
  const initPage = await fetch(`http://127.0.0.1:${port}/init`);
  assert.equal(initPage.status, 200, `the /init page must answer 200 — got ${initPage.status}`);
  console.log('  the /init page answers                                     OK');

  console.log('\nabsent-db probe OK');
}

main()
  .catch((error) => {
    console.error('PROBE FAILED:', error && error.message ? error.message : error);
    process.exitCode = 1;
  })
  .finally(async () => {
    if (child) child.kill();
    if (tmpRoot) {
      try {
        fs.rmSync(tmpRoot, { recursive: true, force: true });
      } catch {
        // The temp directory is scratch; failing to remove it is not a
        // failure of the probe.
      }
    }
  });
