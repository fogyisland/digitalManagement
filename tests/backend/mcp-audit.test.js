'use strict';

/**
 * The MCP door writes an audit trail.
 *
 * ## Why this suite exists
 *
 * The audit trail is the record of what people **changed**. The HTTP door
 * writes one: an upload, an edit and a delete through `PUT /api/v1/assets/:id`
 * and `DELETE /api/v1/assets/:id` all land in `audit_logs`, and a tenant
 * administrator can read them.
 *
 * The MCP door changed the same things and wrote **nothing**. It had three
 * write tools — `upload_asset`, `update_asset` and `delete_asset` — and not
 * one of them touched the trail.
 *
 * That is not a small gap. The MCP door is the one an AI client talks to,
 * and an AI client is exactly the kind of caller an audit trail exists for:
 * it deletes things without a person deciding to, it uploads without a
 * person naming the file, and it runs on a schedule nobody watches. A
 * tenant administrator who asks "who deleted this asset?" gets the answer
 * for the HTTP door and nothing at all for the MCP one.
 *
 * And the gap is invisible from the outside. The change happens, the client
 * gets its answer, the interface shows the asset is gone. There is no
 * failure to notice — there is only a missing record.
 *
 * The rule this suite pins: **a change made through the MCP door is a
 * change, and it is in the trail like every other one** — the same action
 * names the HTTP door uses, against the same tenant, by the same account.
 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const bcrypt = require('bcryptjs');
const dotenv = require('dotenv');

const { fixtureSchema } = require('./fixture-schema');
const { createDb, createPool } = require('../../src/server/lib/db');
const { decideMcpToken } = require('../../src/server/lib/mcp-tokens');

const { loadTestEnv } = require('./load-env');

// 数据库与签名密钥来自仓库 .env；INITIALIZED 必须丢掉——它描述的是
// 开发机自己那台已完成的实例，而不是夹具要启动的那一台。
loadTestEnv({ keepSecret: true });

const ROOT = path.resolve(__dirname, '..', '..');
const SERVER = path.join(ROOT, 'src', 'server', 'server.js');

dotenv.config({ path: path.join(ROOT, '.env') });

const DB_HOST = process.env.DB_HOST || '127.0.0.1';
const DB_PORT = parseInt(process.env.DB_PORT || '3306', 10);
const DB_USER = process.env.DB_USER || 'root';
const DB_PASSWORD = process.env.DB_PASSWORD || '';

/**
 * The suite's own schema — a name no other run uses, so the cleanup only
 * touches this one and a concurrent run cannot drop it out from under this
 * one.
 */
const SCHEMA = fixtureSchema('mcp_audit');

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

let tmpRoot = null;
let child = null;
let port = null;
let db = null;
let control = null;
let rpcId = 0;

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
 * Speak one MCP method.
 *
 * @param {string|null} token
 * @param {string} method
 * @param {object} [params]
 * @returns {Promise<{status: number, body: any}>}
 */
async function mcp(token, method, params = {}) {
  rpcId += 1;
  const response = await fetch(`http://127.0.0.1:${port}/mcp`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: rpcId, method, params }),
  });
  const text = await response.text();
  return { status: response.status, body: parseFrame(text) };
}

/**
 * The transport answers in a frame; the payload is the JSON after it.
 *
 * @param {string} text
 * @returns {any}
 */
function parseFrame(text) {
  if (!text) return null;
  const trimmed = text.trim();
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    try {
      return JSON.parse(trimmed);
    } catch (error) {
      return null;
    }
  }
  for (const line of trimmed.split('\n')) {
    if (line.startsWith('data:')) {
      try {
        return JSON.parse(line.slice(5).trim());
      } catch (error) {
        return null;
      }
    }
  }
  return null;
}

/**
 * Call a tool and read its JSON payload.
 *
 * @param {string|null} token
 * @param {string} name
 * @param {object} args
 * @returns {Promise<any>}
 */
async function callTool(token, name, args = {}) {
  const response = await mcp(token, 'tools/call', { name, arguments: args });
  assert.strictEqual(
    response.status,
    200,
    `the call must reach the server: ${JSON.stringify(response.body)}`,
  );
  const result = response.body && response.body.result;
  if (result && result.isError) {
    throw new Error(`the tool reported an error: ${result.content[0].text}`);
  }
  const text = result && result.content ? result.content[0].text : '{}';
  return JSON.parse(text);
}

/**
 * The trail rows for one action.
 *
 * @param {string} action
 * @returns {Promise<object[]>}
 */
async function auditRows(action) {
  const [rows] = await db.query(
    'SELECT * FROM audit_logs WHERE action = ? ORDER BY created_at ASC, id ASC',
    [action],
  );
  return rows;
}

async function main() {
  tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'dam-mcp-audit-'));
  const storageDir = path.join(tmpRoot, 'storage');
  fs.mkdirSync(storageDir, { recursive: true });

  await dropSchema(SCHEMA);

  port = await freePort();
  child = spawn(process.execPath, [SERVER], {
    env: {
      ...process.env,
      PORT: String(port),
      HOST: '127.0.0.1',
      DB_NAME: SCHEMA,
      STORAGE_DIR: storageDir,
      JWT_SECRET: 'mcp-audit-secret',
      SEED_SAMPLE_ASSETS: '0',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout.on('data', (chunk) => process.stdout.write(`[backend] ${chunk}`));
  child.stderr.on('data', (chunk) => process.stdout.write(`[backend] ${chunk}`));

  try {
    await waitForHealth(port);

    const mysql = require('mysql2/promise');
    db = await mysql.createConnection({
      host: DB_HOST,
      port: DB_PORT,
      user: DB_USER,
      password: DB_PASSWORD,
      database: SCHEMA,
    });

    // One tenant, one administrator. The account is made directly in the
    // database because the point here is the MCP door's trail, not who may
    // call which door.
    const password = await bcrypt.hash('Audit@123456', 10);
    await db.query('INSERT INTO tenants (id, name, slug, status) VALUES (?, ?, ?, ?)', [
      'tenant-audit',
      'Tenant Audit',
      'tenant-audit',
      'active',
    ]);
    const adminUserId = 1;
    await db.query(
      'INSERT INTO users (id, tenant_id, username, email, password_hash, role) VALUES (?, ?, ?, ?, ?, ?)',
      [adminUserId, 'tenant-audit', 'auditadmin', 'audit@dam.local', password, 'admin'],
    );

    // The approval is exercised through the suite's own handle: there is no
    // platform administrator account in this fixture, and the trail under
    // test is the asset trail, not the approval trail.
    control = createDb(
      createPool({
        dbHost: DB_HOST,
        dbPort: DB_PORT,
        dbUser: DB_USER,
        dbPassword: DB_PASSWORD,
        dbName: SCHEMA,
      }),
    );

    const adminToken = await login('auditadmin', 'Audit@123456');
    const minted = await call('/api/v1/mcp/tokens', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
      body: JSON.stringify({ name: 'audit-probe', scopes: ['read', 'write', 'delete'] }),
    });
    assert.strictEqual(
      minted.status,
      201,
      `the token must be issued, got ${minted.status}: ${JSON.stringify(minted.body)}`,
    );
    const approved = await decideMcpToken(
      control,
      minted.body.id,
      { id: adminUserId },
      { action: 'approve' },
    );
    assert.ok(
      approved && approved.status === 'approved',
      `the application must be approved before the token can be used: ${JSON.stringify(approved)}`,
    );
    const revealed = await call(`/api/v1/mcp/tokens/${minted.body.id}/reveal`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    assert.strictEqual(
      revealed.status,
      200,
      `the owner must be able to reveal the approved token, got ${revealed.status}: ${JSON.stringify(revealed.body)}`,
    );
    const mcpToken = revealed.body && revealed.body.token;
    assert.ok(mcpToken, 'the approved token must be revealed to its owner');

    // --- 1) an upload through the MCP door is in the trail ------------------
    //
    // The action names are the ones the HTTP door uses — the same change
    // has to read the same way in the trail whichever door made it.
    const uploaded = await callTool(mcpToken, 'upload_asset', {
      filename: 'audited.png',
      mime_type: 'image/png',
      content_base64: Buffer.from('a tiny png').toString('base64'),
      title: 'Audited Asset',
    });
    assert.ok(uploaded.asset && uploaded.asset.id, 'the upload must have produced an asset');
    const assetId = uploaded.asset.id;

    const created = await auditRows('asset.created');
    assert.strictEqual(
      created.length,
      1,
      `the MCP upload must leave exactly one asset.created entry — the trail has ${created.length}`,
    );
    assert.strictEqual(
      created[0].resource_id,
      assetId,
      `the entry must name the asset that was uploaded — it names ${created[0].resource_id}`,
    );
    assert.strictEqual(
      created[0].tenant_id,
      'tenant-audit',
      `the entry must belong to the tenant the change happened in — it belongs to ${created[0].tenant_id}`,
    );
    assert.strictEqual(
      created[0].user_id,
      adminUserId,
      `the entry must name the account that made the change — it names ${created[0].user_id}`,
    );
    console.log('an upload through the MCP door is in the trail');

    // --- 2) an edit through the MCP door is in the trail -------------------
    await callTool(mcpToken, 'update_asset', { id: assetId, title: 'Renamed Asset' });
    const updated = await auditRows('asset.updated');
    assert.strictEqual(
      updated.length,
      1,
      `the MCP edit must leave exactly one asset.updated entry — the trail has ${updated.length}`,
    );
    assert.strictEqual(
      updated[0].resource_id,
      assetId,
      `the entry must name the asset that was edited — it names ${updated[0].resource_id}`,
    );
    console.log('an edit through the MCP door is in the trail');

    // --- 3) a delete through the MCP door is in the trail ------------------
    await callTool(mcpToken, 'delete_asset', { id: assetId });
    const deleted = await auditRows('asset.deleted');
    assert.strictEqual(
      deleted.length,
      1,
      `the MCP delete must leave exactly one asset.deleted entry — the trail has ${deleted.length}`,
    );
    assert.strictEqual(
      deleted[0].resource_id,
      assetId,
      `the entry must name the asset that was deleted — it names ${deleted[0].resource_id}`,
    );
    console.log('a delete through the MCP door is in the trail');

    // --- 4) the trail reads back through the API --------------------------
    //
    // An entry nobody can read is not a trail. The tenant administrator
    // asks the question the trail exists to answer.
    const trail = await call('/api/v1/audit?limit=50', {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    assert.strictEqual(trail.status, 200, `the trail must be readable, got ${trail.status}`);
    const actions = (trail.body.items || []).map((entry) => entry.action);
    for (const action of ['asset.created', 'asset.updated', 'asset.deleted']) {
      assert.ok(
        actions.includes(action),
        `the trail the administrator reads must show ${action} — it shows ${JSON.stringify(actions)}`,
      );
    }
    console.log('the trail reads back through the API');

    console.log('MCP audit trail OK');
  } finally {
    if (child) child.kill();
    if (control) await control.pool.end();
    if (db) await db.end();
    await dropSchema(SCHEMA);
    if (tmpRoot) fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
}

main().catch((error) => {
  console.error('TEST FAILED:', error && error.stack ? error.stack : error);
  process.exit(1);
});
