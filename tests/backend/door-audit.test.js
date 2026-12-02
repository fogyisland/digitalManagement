'use strict';

/**
 * The doors that push files write a trail.
 *
 * ## Why this suite exists
 *
 * The audit trail is the record of what changed. Three doors were making
 * changes and writing nothing:
 *
 *   - the **delivery door** (`POST /api/public/v1/delivery/upload`) — the
 *     door an upstream generator uses;
 *   - the **chunked-upload door** (`POST /api/v1/upload/complete`) — the
 *     door a caller uses for a file too large to send in one piece;
 *   - and the **MCP door**, which had its own suite
 *     (`tests/backend/mcp-audit.test.js`).
 *
 * The gaps were invisible from the outside. The file arrived, the client
 * got its answer, the interface showed the asset. There was no failure to
 * notice — there was only a missing record.
 *
 * That matters most for the delivery door. It is the door an external
 * system uses, it authenticates with an API key rather than a person, and
 * it is the door that runs unattended. A tenant administrator asking "who
 * put this asset here?" got "nothing happened" — which is a lie.
 *
 * The rule this suite pins: **a file that arrives through any door is a
 * change, and it is in the trail like every other one** — against the
 * tenant it landed in, by the credential that pushed it.
 *
 * The ingest door already had this shape (`src/server/routes/ingest.js`),
 * and it carries a detail worth keeping: the caller is an API key, not a
 * person, so the key's id goes into `user_id` and its name into the
 * details. A reader can then tell which integration made the change.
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
const SCHEMA = fixtureSchema('door_audit');

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

let tmpRoot = null;
let child = null;
let port = null;
let db = null;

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
 * A multipart body with one file in it.
 *
 * @param {string} fileName
 * @param {Buffer} content
 * @param {string} contentType
 * @param {Record<string, string>} fields
 * @returns {FormData}
 */
function fileForm(fileName, content, contentType, fields = {}) {
  const form = new FormData();
  for (const [name, value] of Object.entries(fields)) form.append(name, value);
  form.append('files', new Blob([content], { type: contentType }), fileName);
  return form;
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
  tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'dam-door-audit-'));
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
      JWT_SECRET: 'door-audit-secret',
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

    // One tenant, one administrator.
    const password = await bcrypt.hash('Door@123456', 10);
    await db.query('INSERT INTO tenants (id, name, slug, status) VALUES (?, ?, ?, ?)', [
      'tenant-door',
      'Tenant Door',
      'tenant-door',
      'active',
    ]);
    await db.query(
      'INSERT INTO users (id, tenant_id, username, email, password_hash, role) VALUES (?, ?, ?, ?, ?, ?)',
      [1, 'tenant-door', 'dooradmin', 'door@dam.local', password, 'admin'],
    );

    // An API key for the delivery door. The key is made directly in the
    // database because the point here is the trail the door writes, not the
    // key's own creation — that has its own suite.
    const { createHash } = require('node:crypto');
    const keyValue = 'dam_doortest_key_0123456789abcdef';
    await db.query(
      `INSERT INTO api_keys (id, tenant_id, name, key_prefix, key_hash, scopes, is_active, created_at)
       VALUES (?, ?, ?, ?, ?, ?, 1, NOW())`,
      [
        'k-door',
        'tenant-door',
        'delivery-door',
        'dam_door',
        createHash('sha256').update(keyValue).digest('hex'),
        'read,upload',
      ],
    );

    const login = await call('/api/v1/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'dooradmin', password: 'Door@123456' }),
    });
    assert.strictEqual(login.status, 200, `the login must succeed, got ${login.status}`);
    const adminToken = login.body.access_token;

    // --- 1) a delivery upload is in the trail ------------------------------
    {
      const form = fileForm('delivered.png', Buffer.from('a delivered file'), 'image/png', {
        title: 'Delivered Asset',
      });
      const response = await call('/api/public/v1/delivery/upload', {
        method: 'POST',
        headers: { 'x-api-key': keyValue },
        body: form,
      });
      assert.strictEqual(
        response.status,
        201,
        `the delivery must be accepted, got ${response.status}: ${JSON.stringify(response.body)}`,
      );

      const created = await auditRows('asset.created');
      assert.strictEqual(
        created.length,
        1,
        `the delivery must leave exactly one asset.created entry — the trail has ${created.length}`,
      );
      assert.strictEqual(
        created[0].tenant_id,
        'tenant-door',
        `the entry must belong to the tenant the file landed in — it belongs to ${created[0].tenant_id}`,
      );
      const details = typeof created[0].details === 'string'
        ? JSON.parse(created[0].details)
        : created[0].details;
      // The credential is an API key, not an account: `user_id` names an
      // integer user row, so the key is identified in the details instead.
      assert.strictEqual(
        created[0].user_id,
        null,
        `an API key must not be recorded as a user account — the entry names ${created[0].user_id}`,
      );
      assert.strictEqual(
        details.api_key_id,
        'k-door',
        `the entry must name the credential that pushed the file — it names ${details.api_key_id}`,
      );
      assert.strictEqual(
        details.source,
        'public',
        `the entry must say which door made the change — it says ${details.source}`,
      );
      assert.strictEqual(
        details.api_key,
        'delivery-door',
        `the entry must name the key so a reader can tell which integration did it — it says ${details.api_key}`,
      );
    }
    console.log('a delivery upload is in the trail');

    // --- 2) a chunked upload is in the trail ------------------------------
    {
      const content = Buffer.from('a chunked file, sent in pieces');
      const opened = await call('/api/v1/upload/init', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
        body: JSON.stringify({
          filename: 'chunked.png',
          file_size: content.length,
          mime_type: 'image/png',
          chunk_size: 8,
        }),
      });
      assert.strictEqual(
        opened.status,
        201,
        `the upload session must open, got ${opened.status}: ${JSON.stringify(opened.body)}`,
      );
      const sessionId = opened.body.session_id;

      const chunkSize = opened.body.chunk_size;
      for (let index = 0; index < opened.body.total_chunks; index += 1) {
        const slice = content.subarray(index * chunkSize, (index + 1) * chunkSize);
        const form = new FormData();
        form.append('chunk', new Blob([slice]), 'chunk');
        const put = await call(`/api/v1/upload/chunk/${sessionId}?chunk_index=${index}`, {
          method: 'PUT',
          headers: { Authorization: `Bearer ${adminToken}` },
          body: form,
        });
        assert.strictEqual(
          put.status,
          200,
          `the chunk must be accepted, got ${put.status}: ${JSON.stringify(put.body)}`,
        );
      }

      const completed = await call('/api/v1/upload/complete', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
        body: JSON.stringify({ session_id: sessionId, title: 'Chunked Asset' }),
      });
      assert.strictEqual(
        completed.status,
        201,
        `the upload must complete, got ${completed.status}: ${JSON.stringify(completed.body)}`,
      );

      const created = await auditRows('asset.created');
      assert.strictEqual(
        created.length,
        2,
        `the chunked upload must leave a second asset.created entry — the trail has ${created.length}`,
      );
      // Both rows can share a timestamp and ids are random, so pick the one
      // by its source rather than by its position in the list.
      const chunked = created.find((row) => {
        const value = typeof row.details === 'string' ? JSON.parse(row.details) : row.details;
        return value && value.source === 'chunked-upload';
      });
      assert.ok(chunked, 'the chunked upload must leave its own trail entry');
      assert.strictEqual(
        chunked.tenant_id,
        'tenant-door',
        `the entry must belong to the tenant the file landed in — it belongs to ${chunked.tenant_id}`,
      );
      assert.strictEqual(
        chunked.user_id,
        1,
        `the entry must name the account that pushed the file — it names ${chunked.user_id}`,
      );
      const details = typeof chunked.details === 'string'
        ? JSON.parse(chunked.details)
        : chunked.details;
      assert.strictEqual(
        details.source,
        'chunked-upload',
        `the entry must say which door made the change — it says ${details.source}`,
      );
    }
    console.log('a chunked upload is in the trail');

    // --- 3) the trail reads back through the API --------------------------
    {
      const trail = await call('/api/v1/audit?limit=50', {
        headers: { Authorization: `Bearer ${adminToken}` },
      });
      assert.strictEqual(trail.status, 200, `the trail must be readable, got ${trail.status}`);
      const sources = (trail.body.items || [])
        .filter((entry) => entry.action === 'asset.created')
        .map((entry) => {
          const details = typeof entry.details === 'string'
            ? JSON.parse(entry.details)
            : entry.details || {};
          return details.source;
        })
        .sort();
      assert.deepStrictEqual(
        sources,
        ['chunked-upload', 'public'],
        `the trail the administrator reads must name both doors — it names ${JSON.stringify(sources)}`,
      );
    }
    console.log('the trail reads back through the API');

    console.log('door audit trails OK');
  } finally {
    if (child) child.kill();
    if (db) await db.end();
    await dropSchema(SCHEMA);
    if (tmpRoot) fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
}

main().catch((error) => {
  console.error('TEST FAILED:', error && error.stack ? error.stack : error);
  process.exit(1);
});
