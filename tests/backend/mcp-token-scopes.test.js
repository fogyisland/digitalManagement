'use strict';

/**
 * An MCP token acts on its own scopes.
 *
 * ## Why this suite exists
 *
 * A credential that acts on its *maker's* permissions is not a credential —
 * it is a login. The MCP token family used to be exactly that:
 *
 *   - `issueMcpToken` **stored** the scopes the request asked for, clamped
 *     to what the maker's role allows;
 *   - the interface **showed** those stored scopes in the 权限 column;
 *   - but `resolveMcpPrincipal` answered with `scopesForRole(user.role)` —
 *     the role's **full** set — and that is the only place the server read
 *     a scope from.
 *
 * So the stored scopes were decoration. An administrator who issued a
 * read-only token saw a read-only token in the list, and the AI client
 * using it could delete assets. The UI was telling the truth about a
 * column and a lie about the door.
 *
 * The sibling door already gets this right: an API key is checked against
 * the scopes **on its own row** (`src/server/lib/auth.js`). Two credential
 * families, one rule — a credential acts on what it was issued with, and
 * it may never be stronger than the account that made it.
 *
 * The rule this suite pins:
 *
 *   1. a token acts on the scopes **stored on it**, not on its maker's role;
 *   2. a token may not carry a scope its maker's role does not allow;
 *   3. a token whose stored scopes are empty (an older row, a migrated
 *      database) falls back to its maker's role — never to more than that;
 *   4. and the scopes the interface shows are the scopes that are enforced.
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

// 数据库与签名密钥来自仓库 .env；INITIALIZED 必须丢掉——它描述的是
// 开发机自己那台已完成的实例，而不是夹具要启动的那一台。
loadTestEnv({ keepSecret: true });

const ROOT = path.resolve(__dirname, '..', '..');
const SERVER = path.join(ROOT, 'src', 'server', 'server.js');

const { resolveMcpPrincipal, decideMcpToken } = require('../../src/server/lib/mcp-tokens');
const { toolsForScopes } = require('../../src/server/lib/mcp-tool-catalogue');
const { connect } = require('../../src/server/lib/db');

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
const SCHEMA = fixtureSchema('mcp_token_scopes');

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

let tmpRoot = null;
let child = null;
let port = null;
let db = null;
let door = null;
let approverId = null;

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
 * Ask for an MCP token and answer with the scopes the server actually
 * granted.
 *
 * The application is pending when it is issued. It is approved straight away
 * against the suite's own handle, and the clear token is then revealed to its
 * owner through the HTTP door — the same two steps a real applicant takes.
 *
 * @param {string} token the bearer token of the maker
 * @param {string[]} scopes the scopes asked for
 * @returns {Promise<{status: number, scopes: string[]|null, body: any, token: string|null}>}
 */
async function mintToken(token, scopes) {
  const response = await call('/api/v1/mcp/tokens', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify({ name: `probe-${scopes.join('-')}`, scopes }),
  });
  const created = response.body;
  let clearToken = null;
  if (created && created.id) {
    const approved = await decideMcpToken(
      door,
      created.id,
      { id: approverId },
      { action: 'approve' },
    );
    assert.ok(
      approved && approved.status === 'approved',
      `the application must be approved before the token can be used: ${JSON.stringify(approved)}`,
    );
    const revealed = await call(`/api/v1/mcp/tokens/${created.id}/reveal`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
    });
    assert.strictEqual(
      revealed.status,
      200,
      `the owner must be able to reveal the approved token, got ${revealed.status}: ${JSON.stringify(revealed.body)}`,
    );
    clearToken = revealed.body && revealed.body.token;
    assert.ok(clearToken, 'the approved token must be revealed to its owner');
  }
  return {
    status: response.status,
    scopes: created && created.scopes ? created.scopes : null,
    body: created,
    token: clearToken,
  };
}

async function main() {
  tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'dam-mcp-scopes-'));
  const storageDir = path.join(tmpRoot, 'storage');
  fs.mkdirSync(storageDir, { recursive: true });

  // The schema is dropped before the server starts: a run that was killed
  // before its cleanup leaves the fixture behind, and the tenant would
  // collide with it.
  await dropSchema(SCHEMA);

  port = await freePort();
  child = spawn(process.execPath, [SERVER], {
    env: {
      ...process.env,
      PORT: String(port),
      HOST: '127.0.0.1',
      DB_NAME: SCHEMA,
      STORAGE_DIR: storageDir,
      JWT_SECRET: 'mcp-token-scopes-secret',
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
    // — and the point here is the *token* door, not who may call which door.
    const mysql = require('mysql2/promise');
    db = await mysql.createConnection({
      host: DB_HOST,
      port: DB_PORT,
      user: DB_USER,
      password: DB_PASSWORD,
      database: SCHEMA,
    });
    const password = await bcrypt.hash('Probe@123456', 10);
    await db.query('INSERT INTO tenants (id, name, slug, status) VALUES (?, ?, ?, ?)', [
      'tenant-mcp',
      'Tenant Mcp',
      'tenant-mcp',
      'active',
    ]);
    const userIds = {};
    for (const [index, role] of ['viewer', 'editor', 'admin'].entries()) {
      const userId = index + 1;
      userIds[role] = userId;
      await db.query(
        'INSERT INTO users (id, tenant_id, username, email, password_hash, role) VALUES (?, ?, ?, ?, ?, ?)',
        [userId, 'tenant-mcp', role, `${role}@dam.local`, password, role],
      );
    }
    approverId = userIds.admin;
    // The connection stays open: the door is resolved against the database
    // from here on, which is the point of the suite.
    //
    // The door is resolved through the server's own handle, because that is
    // the handle the request uses — the same wrapper, the same pool.
    door = await connect({
      dbHost: DB_HOST,
      dbPort: DB_PORT,
      dbUser: DB_USER,
      dbPassword: DB_PASSWORD,
      dbName: SCHEMA,
    });

    const viewerToken = await login('viewer', 'Probe@123456');
    const editorToken = await login('editor', 'Probe@123456');
    const adminToken = await login('admin', 'Probe@123456');

    // --- 1) a token may not carry a scope its maker's role does not allow --
    {
      const minted = await mintToken(editorToken, ['read', 'delete']);
      assert.strictEqual(
        minted.status,
        201,
        `an editor's token request must be answered, got ${minted.status}: ${JSON.stringify(minted.body)}`,
      );
      assert.ok(
        !minted.scopes.includes('delete'),
        `an editor must not mint a token that deletes — the granted scopes were ${JSON.stringify(minted.scopes)}`,
      );
      assert.ok(
        minted.scopes.includes('read'),
        `the clamp must leave the editor the scopes it does have — the granted scopes were ${JSON.stringify(minted.scopes)}`,
      );
      console.log('an editor cannot mint a token that deletes');
    }

    // --- 2) the token acts on ITS OWN scopes ------------------------------
    //
    // This is the defect. The stored scopes are read-only; the door was
    // answered with the maker's full set, so the token could delete.
    {
      const minted = await mintToken(adminToken, ['read']);
      assert.strictEqual(
        minted.status,
        201,
        `an admin's token request must be answered, got ${minted.status}: ${JSON.stringify(minted.body)}`,
      );
      assert.deepStrictEqual(
        minted.scopes,
        ['read'],
        `the token must be issued with exactly the scopes it asked for — it was issued with ${JSON.stringify(minted.scopes)}`,
      );

      const issued = await call('/api/v1/mcp/tokens', {
        headers: { Authorization: `Bearer ${adminToken}` },
      });
      assert.strictEqual(issued.status, 200, `the token list expected 200, got ${issued.status}`);
      const listed = issued.body.items.find((row) => row.id === minted.body.id);
      assert.ok(listed, 'the issued token must be in the list the interface shows');
      assert.deepStrictEqual(
        listed.scopes,
        ['read'],
        `the interface must show the scopes that are enforced — it showed ${JSON.stringify(listed.scopes)}`,
      );

      // Now the door itself. The token is read-only, so the tools it is
      // offered must not include the ones that write or delete.
      const principal = await resolveMcpPrincipal(door, minted.token);
      assert.ok(principal, 'the issued token must resolve to a principal');
      assert.deepStrictEqual(
        principal.scopes,
        ['read'],
        `a read-only token must resolve to read-only scopes — it resolved to ${JSON.stringify(principal.scopes)}`,
      );

      const toolNames = toolsForScopes(principal.scopes).map((tool) => tool.name);
      assert.ok(
        !toolNames.includes('delete_asset'),
        `a read-only token must not be offered the delete tool — it was offered ${JSON.stringify(toolNames)}`,
      );
      assert.ok(
        !toolNames.includes('update_asset'),
        `a read-only token must not be offered the update tool — it was offered ${JSON.stringify(toolNames)}`,
      );
      assert.ok(
        toolNames.includes('list_assets'),
        `a read-only token must still be offered the read tools — it was offered ${JSON.stringify(toolNames)}`,
      );
      console.log('a read-only token is offered only the read tools');
    }

    // --- 3) a token with no stored scopes falls back to its maker's role --
    //
    // An older row, or a database migrated from before the column was
    // filled. It may not fall back to *more* than the role allows — that
    // is the whole rule.
    {
      const minted = await mintToken(adminToken, ['read']);
      assert.strictEqual(
        minted.status,
        201,
        `an admin's token request must be answered, got ${minted.status}: ${JSON.stringify(minted.body)}`,
      );

      // Empty the stored scopes behind the server's back, the way an older
      // row or a migration would leave them.
      await db.query("UPDATE mcp_tokens SET scopes = '' WHERE id = ?", [minted.body.id]);

      const principal = await resolveMcpPrincipal(door, minted.token);
      assert.ok(principal, 'the issued token must still resolve to a principal');
      assert.deepStrictEqual(
        principal.scopes,
        // `admin` carries `manage` as well — accounts and token approvals are
        // the tenant administrator's, and a token that fell back to the role
        // gets the role's whole set, never less than the old three.
        ['read', 'write', 'delete', 'manage'],
        'a token with no stored scopes falls back to its maker role — never to more',
      );
      console.log('an empty scope list falls back to the role, never above it');
    }

    // --- 4) the writer's own scopes are what the door enforces ------------
    {
      const minted = await mintToken(editorToken, ['read', 'write']);
      assert.strictEqual(
        minted.status,
        201,
        `an editor's token request must be answered, got ${minted.status}: ${JSON.stringify(minted.body)}`,
      );
      const principal = await resolveMcpPrincipal(door, minted.token);
      assert.ok(principal, 'the issued token must resolve to a principal');
      assert.deepStrictEqual(
        principal.scopes,
        ['read', 'write'],
        `the token must act on the scopes it was issued with — it acted on ${JSON.stringify(principal.scopes)}`,
      );
      const toolNames = toolsForScopes(principal.scopes).map((tool) => tool.name);
      assert.ok(
        !toolNames.includes('delete_asset'),
        `a token without the delete scope must not be offered the delete tool — it was offered ${JSON.stringify(toolNames)}`,
      );
      console.log('a writer token is offered the write tools and not the delete tool');
    }

    console.log('MCP token scopes OK');
  } finally {
    if (child) child.kill();
    if (door) await door.pool.end();
    if (db) await db.end();
    await dropSchema(SCHEMA);
    if (tmpRoot) fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
}

main().catch((error) => {
  console.error('TEST FAILED:', error && error.stack ? error.stack : error);
  process.exit(1);
});
