'use strict';

/**
 * A server that is asked to stop has to stop.
 *
 * ## The failure this guards against
 *
 * The server used to install no handler for `SIGINT` or `SIGTERM` at all,
 * and it had no way to be asked to stop over HTTP either. Node's default for
 * a signal with no handler is to exit at once — so Ctrl-C "worked", but the
 * exit was abrupt: the listening socket was never closed, the MySQL pool
 * kept its connections, and a request in flight was lost.
 *
 * That leaves the machine in a state that reads like a bug:
 *
 *   - the port stays in the kernel's table, so the **next** start answers
 *     `EADDRINUSE` — against a process the operator did not just launch;
 *   - the database sees connections that will never be closed.
 *
 * The second point is the one that bites. On Windows the operator's way to
 * stop a background server is to kill the shell that started it, and the
 * `node` underneath survives as an orphan: the port stays taken, and the
 * next start fails with a message that points at the wrong process.
 *
 * ## Why the test asks over HTTP
 *
 * On Windows a signal sent to another process is **not** delivered as a
 * signal: `process.kill(pid, 'SIGTERM')` terminates the target outright and
 * the target's own handlers never run. That is a property of the operating
 * system, not of this code — so the test cannot use a signal to ask the
 * server to stop and expect the server to hear it.
 *
 * The door that works everywhere is the HTTP one: the process is *asked*,
 * over a connection it is itself serving, and it lets go.
 *
 * The suite covers:
 *
 *   1. the shutdown door releases the port — the next server can bind it;
 *   2. the release is reported on the console;
 *   3. the door is closed to anybody but the platform administrator.
 *
 * The suite runs the **real** server as a **child process**, against its
 * own throw-away schema, because the thing under test is the process's
 * reaction to being asked, and that can only be observed from outside.
 */

const path = require('node:path');
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const assert = require('node:assert');
const net = require('node:net');
const { spawn } = require('node:child_process');

const { fixtureSchema } = require('./fixture-schema');
const { loadTestEnv } = require('./load-env');

// The database and the signing key come from the repository's `.env`. The
// finished-setup marker does not: it belongs to the developer's own instance,
// and a suite that inherited it would be told the wizard is closed.
loadTestEnv({ keepSecret: true });

const ROOT = path.resolve(__dirname, '..', '..');

/**
 * The server the suite starts.
 *
 * It is the real one, unless `DAM_SERVER_ENTRY` names another file. That
 * override exists so the suite can be pointed at a copy that does **not**
 * have the fix — the point of a guard is that it fails on the defect, and
 * that has to be shown rather than assumed.
 */
const SERVER_ENTRY = process.env.DAM_SERVER_ENTRY
  ? path.resolve(process.env.DAM_SERVER_ENTRY)
  : path.join(ROOT, 'src', 'server', 'server.js');

/** The database the suite runs against — the throw-away instance, never the live one. */
const DB_HOST = process.env.DB_HOST || '127.0.0.1';
const DB_PORT = parseInt(process.env.DB_PORT || '3306', 10);
const DB_USER = process.env.DB_USER || 'root';
const DB_PASSWORD = process.env.DB_PASSWORD || '';

/**
 * How long to wait before calling something a failure.
 *
 * Generous: the suite also waits for the operating system to hand a port
 * back, and that can take a moment.
 */
const TIMEOUT_MS = 25000;

/** The schema this run uses. */
const SCHEMA = fixtureSchema('shutdown');

/**
 * A port nothing is listening on.
 *
 * The port is asked for and then given back, so the suite does not race
 * another process for a fixed number.
 *
 * @returns {Promise<number>}
 */
function freePort() {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.unref();
    probe.on('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });
}

/**
 * Is something listening on the port?
 *
 * @param {number} port
 * @returns {Promise<boolean>}
 */
function isListening(port) {
  return new Promise((resolve) => {
    const socket = net.connect({ port, host: '127.0.0.1' });
    const done = (answer) => {
      socket.destroy();
      resolve(answer);
    };
    socket.setTimeout(1500);
    socket.once('connect', () => done(true));
    socket.once('timeout', () => done(false));
    socket.once('error', () => done(false));
  });
}

/**
 * Wait for a condition, or fail.
 *
 * @param {() => Promise<boolean>} condition
 * @param {string} what the condition means, for the failure message
 * @returns {Promise<void>}
 */
async function waitFor(condition, what) {
  const deadline = Date.now() + TIMEOUT_MS;
  while (Date.now() < deadline) {
    if (await condition()) return;
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  throw new Error(`timed out after ${TIMEOUT_MS} ms waiting for: ${what}`);
}

/**
 * One HTTP request.
 *
 * @param {number} port
 * @param {string} method
 * @param {string} urlPath
 * @param {object} [options]
 * @param {string} [options.token] the bearer token
 * @param {object} [options.body] the JSON body
 * @returns {Promise<{status: number, body: string}>}
 */
function request(port, method, urlPath, options = {}) {
  const payload = options.body ? JSON.stringify(options.body) : null;
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        hostname: '127.0.0.1',
        port,
        path: urlPath,
        method,
        headers: {
          ...(options.token ? { Authorization: `Bearer ${options.token}` } : {}),
          ...(payload
            ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) }
            : {}),
        },
      },
      (res) => {
        let text = '';
        res.setEncoding('utf8');
        res.on('data', (chunk) => {
          text += chunk;
        });
        res.on('end', () => resolve({ status: res.statusCode, body: text }));
      },
    );
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

/**
 * Drop the schema this run used.
 *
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
 * The platform administrator's session token.
 *
 * The door is the platform administrator's — the same gate the platform
 * settings use — so the suite has to be one. The account is written into
 * the throw-away schema directly: the superadmin command talks to the
 * configured database, and the suite must not touch that one.
 *
 * @param {number} port
 * @returns {Promise<string>}
 */
async function platformToken(port) {
  const bcrypt = require('bcryptjs');
  const mysql = require('mysql2/promise');
  const connection = await mysql.createConnection({
    host: DB_HOST,
    port: DB_PORT,
    user: DB_USER,
    password: DB_PASSWORD,
    database: SCHEMA,
  });
  try {
    const password = await bcrypt.hash('ShutdownProbe@123456', 10);
    await connection.query(
      'INSERT INTO users (id, tenant_id, username, email, password_hash, role) VALUES (?, ?, ?, ?, ?, ?)',
      [1, '*', 'shutdown-probe', 'shutdown@dam.local', password, 'superadmin'],
    );
  } finally {
    await connection.end();
  }

  const signedIn = await request(port, 'POST', '/api/v1/auth/platform-login', {
    body: { username: 'shutdown-probe', password: 'ShutdownProbe@123456' },
  });
  assert.strictEqual(
    signedIn.status,
    200,
    `the platform administrator could not sign in: ${signedIn.status} ${signedIn.body}`,
  );
  const parsed = JSON.parse(signedIn.body);
  assert.ok(parsed.access_token, `the platform login answered without a token: ${signedIn.body}`);
  return parsed.access_token;
}

/**
 * A tenant administrator's session token.
 *
 * This is the case the door must refuse, and it is a **different** refusal
 * from the anonymous one: the caller has a real session, so the gate gets
 * past "who are you?" and has to answer "no". A door that only refuses
 * strangers but waves through a tenant administrator would stop the
 * instance for one tenant because another tenant's administrator asked it
 * to.
 *
 * @param {number} port
 * @returns {Promise<string>}
 */
async function tenantAdminToken(port) {
  const bcrypt = require('bcryptjs');
  const mysql = require('mysql2/promise');
  const connection = await mysql.createConnection({
    host: DB_HOST,
    port: DB_PORT,
    user: DB_USER,
    password: DB_PASSWORD,
    database: SCHEMA,
  });
  try {
    const password = await bcrypt.hash('TenantProbe@123456', 10);
    await connection.query(
      'INSERT INTO tenants (id, name, slug, status) VALUES (?, ?, ?, ?)',
      ['t-shutdown', 'Shutdown probe tenant', 'shutdown-probe', 'active'],
    );
    await connection.query(
      'INSERT INTO users (id, tenant_id, username, email, password_hash, role) VALUES (?, ?, ?, ?, ?, ?)',
      [
        2,
        't-shutdown',
        'tenant-shutdown-probe',
        'tenant-shutdown@dam.local',
        password,
        'admin',
      ],
    );
  } finally {
    await connection.end();
  }

  const signedIn = await request(port, 'POST', '/api/v1/auth/login', {
    body: {
      username: 'tenant-shutdown-probe',
      password: 'TenantProbe@123456',
      tenant: 't-shutdown',
    },
  });
  assert.strictEqual(
    signedIn.status,
    200,
    `the tenant administrator could not sign in: ${signedIn.status} ${signedIn.body}`,
  );
  const parsed = JSON.parse(signedIn.body);
  assert.ok(parsed.access_token, `the tenant login answered without a token: ${signedIn.body}`);
  return parsed.access_token;
}

/**
 * The main scenario.
 *
 * @returns {Promise<void>}
 */
async function main() {
  console.log('\n--- the server releases what it holds when it is asked to stop ---');

  const port = await freePort();
  const storageDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dam-shutdown-'));
  let child = null;
  let output = '';

  try {
    child = spawn(process.execPath, [SERVER_ENTRY], {
      cwd: ROOT,
      env: {
        ...process.env,
        PORT: String(port),
        HOST: '127.0.0.1',
        DB_NAME: SCHEMA,
        STORAGE_DIR: storageDir,
        JWT_SECRET: 'shutdown-suite-secret',
        SEED_SAMPLE_ASSETS: '0',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    child.stdout.on('data', (chunk) => {
      output += chunk.toString();
    });
    child.stderr.on('data', (chunk) => {
      output += chunk.toString();
    });

    await waitFor(() => isListening(port), `the server to bind port ${port}`);

    // --- the door is closed to the unauthenticated -------------------------
    const anonymous = await request(port, 'POST', '/api/health/shutdown');
    assert.strictEqual(
      anonymous.status,
      401,
      `the shutdown door must refuse an unauthenticated caller, but it answered ${anonymous.status}: ${anonymous.body}`,
    );
    console.log('  the shutdown door refuses an unauthenticated caller  OK');

    // --- and to a caller without a session --------------------------------
    const bogus = await request(port, 'POST', '/api/health/shutdown', {
      token: 'not-a-real-token',
    });
    assert.strictEqual(
      bogus.status,
      401,
      `the shutdown door must refuse a bogus token, but it answered ${bogus.status}: ${bogus.body}`,
    );
    console.log('  the shutdown door refuses a caller without a session  OK');

    // --- and to a caller who is signed in but is not the platform admin ---
    // The refusal is a *403* here, not a 401: the caller proved who they
    // are, and the answer is "not you". A door that answered 401 for this
    // would be hiding the difference between "you are nobody" and "you are
    // somebody who may not do this".
    const tenantAdmin = await tenantAdminToken(port);
    const refused = await request(port, 'POST', '/api/health/shutdown', {
      token: tenantAdmin,
    });
    assert.strictEqual(
      refused.status,
      403,
      `the shutdown door must refuse a tenant administrator, but it answered ${refused.status}: ${refused.body}`,
    );
    console.log('  the shutdown door refuses a tenant administrator  OK');

    // --- the platform administrator may ask it to stop ----------------------
    const admin = await platformToken(port);
    const stopped = await request(port, 'POST', '/api/health/shutdown', {
      token: admin,
    });
    assert.strictEqual(
      stopped.status,
      200,
      `the platform administrator must be able to stop the server, but the door answered ${stopped.status}: ${stopped.body}`,
    );

    // The whole point: the port is free afterwards. A server that leaves
    // the socket behind makes the next start fail with `EADDRINUSE`.
    await waitFor(
      async () => !(await isListening(port)),
      `the port ${port} to be free after the shutdown`,
    );
    console.log('  the port was released after the shutdown  OK');

    // The process leaves.
    const exited = await new Promise((resolve) => {
      if (child.exitCode !== null || child.signalCode !== null) {
        resolve({ code: child.exitCode, signal: child.signalCode });
        return;
      }
      child.once('exit', (code, signal) => resolve({ code, signal }));
      const timer = setTimeout(() => resolve({ code: null, signal: null }), TIMEOUT_MS);
      timer.unref();
    });
    assert.ok(
      exited.code !== null || exited.signal !== null,
      'the server should have left after the shutdown',
    );

    // And the shutdown has to say what it did — an operator who asks a
    // server to stop and hears nothing back cannot tell it worked.
    assert.ok(
      output.includes('[shutdown]'),
      `the server should report the shutdown on the console, but it said:\n${output}`,
    );
    console.log('  the shutdown was reported on the console  OK');

    // --- and the port can be taken again -----------------------------------
    const again = spawn(process.execPath, [SERVER_ENTRY], {
      cwd: ROOT,
      env: {
        ...process.env,
        PORT: String(port),
        HOST: '127.0.0.1',
        DB_NAME: SCHEMA,
        STORAGE_DIR: storageDir,
        JWT_SECRET: 'shutdown-suite-secret',
        SEED_SAMPLE_ASSETS: '0',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    try {
      await waitFor(() => isListening(port), `the port ${port} to be taken again`);
      console.log('  the port can be taken again after the shutdown  OK');
    } finally {
      again.kill('SIGKILL');
    }
  } finally {
    if (child && child.exitCode === null && child.signalCode === null) {
      child.kill('SIGKILL');
    }
    await dropSchema(SCHEMA).catch(() => {});
    fs.rmSync(storageDir, { recursive: true, force: true });
  }
}

main().catch((error) => {
  console.error('[shutdown] the suite failed:', error && error.message ? error.message : error);
  process.exit(1);
});
