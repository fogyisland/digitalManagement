'use strict';

/**
 * A key must not be stronger than the account that made it.
 *
 * ## Why this suite exists
 *
 * There are two ways into this instance with a credential, and they used to
 * disagree:
 *
 *   - an **MCP token** — `issueMcpToken` clamps the requested scopes to the
 *     ones the account's role allows (`scopesForRole`). A `viewer` asking for
 *     `delete` gets a token that can only read;
 *   - an **API key** — `POST /api/v1/api-keys` took the requested scopes
 *     verbatim. A `viewer` asking for `delete` got a key that can delete.
 *
 * The scopes are not decoration. They are what the door reads:
 * `apiKeyRequired(db, 'upload')` on the ingest routes, `apiKeyRequired(db,
 * 'read')` on the delivery routes, `apiKeyRequired(db, 'write')` on the
 * update route. A key carrying `delete` can pass a gate a `viewer` may not.
 *
 * So the two doors did not disagree about what a role means — one of them
 * simply never asked. The key is a credential of its own: it acts on its own
 * scopes, not on its maker's permissions, which is exactly why it must not
 * be minted stronger than the maker.
 *
 * The rule this suite pins:
 *
 *   - a key may not carry a scope its maker's role does not allow;
 *   - a maker that asks for nothing gets the defaults, clamped;
 *   - the clamp is a clamp, not a refusal — a request that survives it
 *     comes back with the scopes it is actually allowed to have.
 *
 * ## What changed when the write routes grew role gates
 *
 * `POST /api/v1/api-keys` now carries the editor-level gate, so a `viewer`
 * cannot reach the door at all — it gets a 403 before the clamp is even
 * consulted. The clamp did not become unnecessary: an **editor** may reach
 * the door and may still ask for `delete`, which its role does not allow. So
 * the cases that used to use the viewer as their maker now use the editor,
 * and the viewer gets its own case: refused at the door.
 *
 * Two doors, one answer: a viewer cannot mint a key *and* cannot widen one,
 * because it cannot reach either door.
 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const bcrypt = require('bcryptjs');
const dotenv = require('dotenv');

const { fixtureSchema } = require('./fixture-schema');

const { loadTestEnv } = require('./load-env');

// 数据库来自仓库 `.env`；`INITIALIZED` 必须丢掉——它描述的是开发机自己那台
// 已完成的实例，而不是夹具要启动的那一台。
loadTestEnv({ keepSecret: true });

const ROOT = path.resolve(__dirname, '..', '..');
const SERVER = path.join(ROOT, 'src', 'server', 'server.js');

dotenv.config({ path: path.join(ROOT, '.env') });

const DB_HOST = process.env.DB_HOST || '127.0.0.1';
const DB_PORT = parseInt(process.env.DB_PORT || '3306', 10);
const DB_USER = process.env.DB_USER || 'root';
const DB_PASSWORD = process.env.DB_PASSWORD || '';

/**
 * The suite's own schema — a name no other run uses, so the cleanup below
 * can only ever touch this one throw-away schema, and a concurrent run of
 * this suite cannot drop it out from under this one.
 */
const SCHEMA = fixtureSchema('api_key_scopes');

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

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

/**
 * Log in and keep the bearer token.
 *
 * @param {string} username
 * @param {string} password
 * @returns {Promise<string>}
 */
async function login(username, password) {
  const response = await call('/api/v1/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username, password }),
  });
  assert.strictEqual(
    response.status,
    200,
    `login for ${username} expected 200, got ${response.status}: ${JSON.stringify(response.body)}`,
  );
  return response.body.access_token;
}

/**
 * Ask for a key and answer with the scopes the server actually granted.
 *
 * @param {string} token
 * @param {string[]} scopes
 * @returns {Promise<{status: number, scopes: string[]|null, body: any}>}
 */
async function mintKey(token, scopes) {
  const response = await call('/api/v1/api-keys', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({ name: `probe-${scopes.join('-')}`, scopes }),
  });
  return {
    status: response.status,
    scopes: response.body && response.body.scopes ? response.body.scopes : null,
    body: response.body,
  };
}

/**
 * The scopes of a key that was actually written to the database.
 *
 * The answer the API gives could be shaped by the request; the row is what
 * the door will read. This suite checks the row, not the answer.
 *
 * @param {string} id
 * @returns {Promise<string[]>}
 */
async function storedScopes(id) {
  const mysql = require('mysql2/promise');
  const connection = await mysql.createConnection({
    host: DB_HOST,
    port: DB_PORT,
    user: DB_USER,
    password: DB_PASSWORD,
    database: SCHEMA,
  });
  try {
    const [rows] = await connection.query('SELECT scopes FROM api_keys WHERE id = ?', [id]);
    assert.strictEqual(rows.length, 1, 'the key must be in the database');
    return String(rows[0].scopes || '')
      .split(',')
      .map((scope) => scope.trim())
      .filter(Boolean);
  } finally {
    await connection.end();
  }
}

async function main() {
  tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'dam-apikey-scopes-'));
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
      JWT_SECRET: 'api-key-scopes-secret',
      SEED_SAMPLE_ASSETS: '0',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout.on('data', (chunk) => process.stdout.write(`[backend] ${chunk}`));
  child.stderr.on('data', (chunk) => process.stdout.write(`[backend] ${chunk}`));

  try {
    await waitForHealth(port);

    // One tenant, one account per role. The accounts are made directly in
    // the database because the creation door is the tenant administrator's
    // — and the point here is the *key* door, not who may call which door.
    const mysql = require('mysql2/promise');
    const db = await mysql.createConnection({
      host: DB_HOST,
      port: DB_PORT,
      user: DB_USER,
      password: DB_PASSWORD,
      database: SCHEMA,
    });
    const password = await bcrypt.hash('Probe@123456', 10);
    await db.query('INSERT INTO tenants (id, name, slug, status) VALUES (?, ?, ?, ?)', [
      'tenant-scopes',
      'Tenant Scopes',
      'tenant-scopes',
      'active',
    ]);
    // `users.id` is an auto-incrementing integer, so the rows are inserted
    // without one: a string id (`u-viewer`) is refused by MySQL, and the point
    // of this fixture is the key door, not the identifiers.
    for (const role of ['viewer', 'editor', 'admin']) {
      await db.query(
        'INSERT INTO users (tenant_id, username, email, password_hash, role) VALUES (?, ?, ?, ?, ?)',
        ['tenant-scopes', role, `${role}@dam.local`, password, role],
      );
    }
    await db.end();

    const viewerToken = await login('viewer', 'Probe@123456');
    const editorToken = await login('editor', 'Probe@123456');
    const adminToken = await login('admin', 'Probe@123456');

    // --- 1) a viewer cannot mint straight away --------------------------
    //
    // The door is open to every signed-in account, because a viewer may
    // **apply**. What a viewer may not do is walk out with a working key, so
    // the answer is an application (`202`, `pending`) and never a credential.
    {
      const minted = await mintKey(viewerToken, ['read', 'delete']);
      assert.strictEqual(
        minted.status,
        202,
        `a viewer's submission must become an application, got ${minted.status}: ${JSON.stringify(minted.body)}`,
      );
      assert.strictEqual(
        minted.body.status,
        'pending',
        'the application must be pending — a viewer never receives a usable key on the spot',
      );
      assert.strictEqual(
        minted.body.key,
        undefined,
        'a pending application must not carry a secret',
      );
      console.log('a viewer can only apply, and gets no key back');
    }

    // --- 2) an editor may mint, but not one that deletes -----------------
    //
    // The editor is the maker here: it *can* reach the door, so the clamp
    // is the thing that has to hold the line.
    {
      const minted = await mintKey(editorToken, ['read', 'delete']);
      assert.strictEqual(
        minted.status,
        201,
        `an editor's key request must still be answered, got ${minted.status}: ${JSON.stringify(minted.body)}`,
      );
      const stored = await storedScopes(minted.body.id);
      assert.ok(
        !stored.includes('delete'),
        `an editor must not mint a key that deletes — the stored scopes were ${JSON.stringify(stored)}`,
      );
      assert.ok(
        stored.includes('read'),
        `the scopes the editor is allowed must survive the clamp — the stored scopes were ${JSON.stringify(stored)}`,
      );
      console.log('an editor cannot mint a key that deletes');
    }

    // --- 3) an editor asking only for `delete` gets the allowed ones -----
    //
    // The clamp is not a refusal: the request is answered, with the scopes
    // the maker may actually have. An editor may read and write, so it
    // gets those.
    {
      const minted = await mintKey(editorToken, ['delete']);
      assert.strictEqual(
        minted.status,
        201,
        `an editor's key request must still be answered, got ${minted.status}: ${JSON.stringify(minted.body)}`,
      );
      const stored = await storedScopes(minted.body.id);
      assert.ok(
        !stored.includes('delete'),
        `an editor must not mint a key that deletes — the stored scopes were ${JSON.stringify(stored)}`,
      );
      assert.ok(
        stored.includes('read'),
        `the clamp must leave the editor the scopes it does have — the stored scopes were ${JSON.stringify(stored)}`,
      );
      console.log('an editor asking only for delete falls back to what it may have');
    }

    // --- 4) an editor may write but not delete ----------------------------
    {
      const minted = await mintKey(editorToken, ['read', 'upload', 'write', 'delete']);
      assert.strictEqual(
        minted.status,
        201,
        `an editor's key request must still be answered, got ${minted.status}: ${JSON.stringify(minted.body)}`,
      );
      const stored = await storedScopes(minted.body.id);
      assert.ok(
        !stored.includes('delete'),
        `an editor must not mint a key that deletes — the stored scopes were ${JSON.stringify(stored)}`,
      );
      for (const scope of ['read', 'upload', 'write']) {
        assert.ok(
          stored.includes(scope),
          `an editor must keep the ${scope} scope — the stored scopes were ${JSON.stringify(stored)}`,
        );
      }
      console.log('an editor may write but not delete');
    }

    // --- 5) an administrator may delete ------------------------------------
    {
      const minted = await mintKey(adminToken, ['read', 'upload', 'write', 'delete']);
      assert.strictEqual(
        minted.status,
        201,
        `an administrator's key request must still be answered, got ${minted.status}: ${JSON.stringify(minted.body)}`,
      );
      const stored = await storedScopes(minted.body.id);
      for (const scope of ['read', 'upload', 'write', 'delete']) {
        assert.ok(
          stored.includes(scope),
          `an administrator must keep the ${scope} scope — the stored scopes were ${JSON.stringify(stored)}`,
        );
      }
      console.log('an administrator may delete');
    }

    // --- 6) changing a key may not widen it either ------------------------
    //
    // The clamp on create is half the rule. `PUT /api-keys/:id` writes the
    // scopes the caller asks for, verbatim — so an editor could mint a
    // harmless key and then widen it.
    {
      const minted = await mintKey(editorToken, ['read']);
      assert.strictEqual(minted.status, 201, 'the editor must be able to mint a read-only key');
      const response = await call(`/api/v1/api-keys/${minted.body.id}`, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${editorToken}`,
        },
        body: JSON.stringify({ scopes: ['read', 'delete'] }),
      });
      assert.strictEqual(
        response.status,
        200,
        `the update must still be answered, got ${response.status}: ${JSON.stringify(response.body)}`,
      );
      const stored = await storedScopes(minted.body.id);
      assert.ok(
        !stored.includes('delete'),
        `an editor must not widen a key to delete — the stored scopes were ${JSON.stringify(stored)}`,
      );
      console.log('a key may not be widened past its maker');
    }

    // --- 7) the wildcard is the administrator's alone ----------------------
    {
      const minted = await mintKey(editorToken, ['*']);
      assert.strictEqual(minted.status, 201, 'the editor must still be answered');
      const stored = await storedScopes(minted.body.id);
      assert.ok(
        !stored.includes('*'),
        `an editor must not mint the wildcard key — the stored scopes were ${JSON.stringify(stored)}`,
      );
      console.log('the wildcard scope does not belong to an editor');
    }

    // --- 8) a key with no scopes asked for gets the allowed defaults ------
    {
      const minted = await mintKey(editorToken, []);
      assert.strictEqual(minted.status, 201, 'the editor must still be answered');
      const stored = await storedScopes(minted.body.id);
      assert.ok(
        !stored.includes('delete'),
        `the default scopes must be clamped too — the stored scopes were ${JSON.stringify(stored)}`,
      );
      assert.ok(
        stored.length > 0,
        'a key with no scopes asked for must still carry the ones its maker may have',
      );
      console.log('the default scopes are clamped as well');
    }

    // --- the clamp itself, asked directly -------------------------------
    //
    // The HTTP cases above can no longer reach the viewer's clamp: the
    // write routes carry the role gate, so a viewer is refused at the door
    // before its scopes are ever consulted. That is the right behaviour —
    // but it leaves the clamp's own answer for a viewer untested, and an
    // untested clamp is one somebody may quietly break.
    //
    // So the clamp is asked here, directly, with the role that can no
    // longer reach it.
    const { clampScopes } = require('../../src/server/lib/api-key-scopes');

    const viewerScopes = clampScopes(['read', 'upload', 'write', 'delete', '*'], 'viewer');
    assert.deepStrictEqual(
      viewerScopes,
      ['read'],
      `a viewer's clamp must leave it reading and nothing else — it came back with ${JSON.stringify(viewerScopes)}`,
    );
    console.log("the viewer clamp is read only");

    // Asking for nothing at all still answers with what the role may have,
    // rather than with an empty list.
    const viewerDefault = clampScopes([], 'viewer');
    assert.deepStrictEqual(
      viewerDefault,
      ['read'],
      `a viewer asking for nothing must get read — it came back with ${JSON.stringify(viewerDefault)}`,
    );

    // And an unknown role is treated as the least privileged one, so a
    // mistake in a role name cannot widen a key.
    const unknownRole = clampScopes(['read', 'delete'], 'not-a-role');
    assert.deepStrictEqual(
      unknownRole,
      ['read'],
      `an unknown role must be treated as a viewer — it came back with ${JSON.stringify(unknownRole)}`,
    );
    console.log('the clamp treats an unknown role as the least privileged one');

    console.log('api key scopes OK — a key is never stronger than the account that made it');
  } finally {
    if (child) {
      child.kill('SIGTERM');
      await sleep(300);
      if (!child.killed) child.kill('SIGKILL');
    }
    await dropSchema(SCHEMA);
    if (tmpRoot) fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
}

main().catch((error) => {
  console.error('TEST FAILED:', error && error.stack ? error.stack : error);
  process.exitCode = 1;
});
