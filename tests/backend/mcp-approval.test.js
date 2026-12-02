'use strict';

/**
 * MCP token approval and reverse binding.
 *
 * A credential is applied for by an account and decided on by a platform
 * administrator. This suite walks a real fresh instance and proves that a
 * pending application is not a credential, that only a platform administrator
 * can review and decide applications, that approval may narrow scopes, that
 * the clear token is revealed exactly once, and that a token resolves back to
 * the integer user id it was approved for.
 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const net = require('node:net');
const { spawn } = require('node:child_process');
const mysql = require('mysql2/promise');

const { fixtureSchema } = require('./fixture-schema');
const { loadTestEnv } = require('./load-env');

// 数据库来自仓库 `.env`；签名密钥与 `INITIALIZED` 必须丢掉——这个套件走的是
// 向导，继承开发机自己那台已完成的实例会让每一步都返回 404。
loadTestEnv();

const ROOT = path.resolve(__dirname, '..', '..');
const SERVER = path.join(ROOT, 'src', 'server', 'server.js');
const SCHEMA = fixtureSchema('mcp_approval');
const INIT_TOKEN = 'mcp-approval-init-token';
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

let tmpRoot = null;
let child = null;
let base = '';
let approvalLog = () => '';

async function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const port = server.address().port;
      server.close(() => resolve(port));
    });
  });
}

/** @param {{token?: string, tenant?: string, headers?: object}} options */
async function call(method, pathname, body, options = {}) {
  const headers = { ...(options.headers || {}) };
  if (options.token) headers.authorization = `Bearer ${options.token}`;
  if (options.tenant) headers['x-tenant'] = options.tenant;
  if (body !== undefined) headers['content-type'] = 'application/json';
  const response = await fetch(`${base}${pathname}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  return { status: response.status, text, json };
}

async function stop() {
  if (!child) return;
  const dying = child;
  child = null;
  dying.kill();
  await new Promise((resolve) => {
    if (dying.exitCode !== null || dying.signalCode !== null) return resolve();
    dying.once('exit', resolve);
    setTimeout(resolve, 3000).unref();
  });
}

async function dropSchema() {
  const connection = await mysql.createConnection({
    host: process.env.DB_HOST || '127.0.0.1',
    port: parseInt(process.env.DB_PORT || '3306', 10),
    user: process.env.DB_USER || 'root',
    password: process.env.DB_PASSWORD || '',
  });
  try {
    await connection.query(`DROP DATABASE IF EXISTS \`${SCHEMA}\``);
  } finally {
    await connection.end();
  }
}

async function main() {
  tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'dam-mcp-approval-'));
  const storage = path.join(tmpRoot, 'storage');
  fs.mkdirSync(storage, { recursive: true });
  const envFile = path.join(tmpRoot, '.env');
  fs.writeFileSync(
    envFile,
    [
      `DB_HOST=${process.env.DB_HOST || '127.0.0.1'}`,
      `DB_PORT=${process.env.DB_PORT || '3306'}`,
      `DB_USER=${process.env.DB_USER || 'root'}`,
      `DB_PASSWORD=${process.env.DB_PASSWORD || ''}`,
      `DB_NAME=${SCHEMA}`,
      `STORAGE_DIR=${storage}`,
      `INIT_TOKEN=${INIT_TOKEN}`,
      'SEED_SAMPLE_ASSETS=0',
      'REQUEST_LOG_ENABLED=0',
    ].join('\n') + '\n',
  );

  const port = await freePort();
  base = `http://127.0.0.1:${port}`;
  const env = { ...process.env, ENV_FILE: envFile, PORT: String(port), HOST: '127.0.0.1' };
  delete env.JWT_SECRET;
  // The fixture is a fresh installation: the developer's finished-setup marker
  // must not close the wizard this suite walks.
  delete env.INITIALIZED;
  // `dotenv` never overwrites an inherited variable, so an inherited
  // `DB_NAME=dam` would beat the fixture file and the wizard would reach the
  // wrong schema.
  for (const key of ['DB_HOST', 'DB_PORT', 'DB_USER', 'DB_PASSWORD', 'DB_NAME']) {
    delete env[key];
  }
  child = spawn(process.execPath, [SERVER], { env, cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'] });
  let serverLog = '';
  child.stdout.on('data', (chunk) => { serverLog += chunk.toString(); });
  child.stderr.on('data', (chunk) => { serverLog += chunk.toString(); });
  approvalLog = () => serverLog;

  const deadline = Date.now() + 60000;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`${base}/api/health`);
      if (response.ok) break;
    } catch {
      // not listening yet
    }
    await sleep(200);
  }

  const initHeaders = { 'x-init-token': INIT_TOKEN };
  let answer = await call('POST', '/api/init/database', {
    host: process.env.DB_HOST || '127.0.0.1',
    port: parseInt(process.env.DB_PORT || '3306', 10),
    user: process.env.DB_USER || 'root',
    password: process.env.DB_PASSWORD || '',
    database: SCHEMA,
  }, { headers: initHeaders });
  assert.equal(answer.status, 200, answer.text);
  answer = await call('POST', '/api/init/admin', {
    username: 'root', password: 'Root@123456',
  }, { headers: initHeaders });
  assert.equal(answer.status, 200, answer.text);
  assert.equal(answer.json.user_id, 1, 'the first user must be user #1');
  answer = await call('POST', '/api/init/seed', {}, { headers: initHeaders });
  assert.equal(answer.status, 200, answer.text);

  answer = await call('POST', '/api/v1/auth/platform-login', {
    username: 'root', password: 'Root@123456',
  });
  assert.equal(answer.status, 200, answer.text);
  const root = answer.json.access_token;

  answer = await call('POST', '/api/v1/tenants', { name: '审批测试', slug: 'approval' }, { token: root });
  assert.equal(answer.status, 201, answer.text);
  const tenantId = answer.json.id;
  for (const [username, role] of [['editor', 'editor'], ['tenantadmin', 'admin']]) {
    answer = await call('POST', '/api/v1/users', {
      username, password: `${username}@123456`, role,
    }, { token: root, tenant: tenantId });
    assert.equal(answer.status, 201, answer.text);
  }
  const editorId = 2;
  assert.equal(answer.json.id, 3, 'users.id is an integer that grows from 1');

  answer = await call('POST', '/api/v1/auth/login', {
    username: 'editor', password: 'editor@123456', tenant: tenantId,
  });
  assert.equal(answer.status, 200, answer.text);
  const editor = answer.json.access_token;
  answer = await call('POST', '/api/v1/auth/login', {
    username: 'tenantadmin', password: 'tenantadmin@123456', tenant: tenantId,
  });
  assert.equal(answer.status, 200, answer.text);
  const tenantAdmin = answer.json.access_token;

  // 1. Applying creates a pending request and hands out no clear token.
  answer = await call('POST', '/api/v1/mcp/tokens', {
    name: '申请一', scopes: ['read', 'write'],
  }, { token: editor });
  assert.equal(answer.status, 201, answer.text);
  const application = answer.json;
  assert.equal(application.status, 'pending');
  assert.equal(application.user_id, editorId);
  assert.equal(application.token, undefined, 'no clear token before approval');
  console.log('an application is pending and carries the integer user id');

  // 2. A pending token is not a credential.
  const pendingMcp = await fetch(`${base}/mcp`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
  });
  assert.equal(pendingMcp.status, 401);
  console.log('a pending token cannot reach the MCP door');

  // 3. Only a platform administrator may review applications.
  answer = await call('GET', '/api/v1/mcp/tokens/requests', undefined, { token: editor });
  assert.equal(answer.status, 403, answer.text);
  answer = await call('GET', '/api/v1/mcp/tokens/requests', undefined, { token: tenantAdmin });
  assert.equal(answer.status, 200, answer.text);
  const queued = answer.json.items.find((item) => item.id === application.id);
  assert.ok(queued, 'the application must be in the review queue');
  assert.equal(queued.user_name, 'editor');
  assert.equal(queued.user_id, editorId);
  console.log('the review queue is tenant-admin-only and knows the applicant');

  // 4. Approval may narrow scopes; the applicant's role remains the ceiling.
  answer = await call('POST', `/api/v1/mcp/tokens/${application.id}/approve`, {
    scopes: ['read'],
  }, { token: tenantAdmin });
  assert.equal(answer.status, 200, answer.text);
  assert.equal(answer.json.status, 'approved');
  assert.deepEqual(answer.json.scopes, ['read']);
  console.log('a platform administrator approves and narrows the scopes');

  // 5. The clear token is revealed once, to its owner.
  answer = await call('POST', `/api/v1/mcp/tokens/${application.id}/reveal`, undefined, { token: editor });
  assert.equal(answer.status, 200, answer.text);
  const clearToken = answer.json.token;
  assert.ok(clearToken && clearToken.startsWith('dam_mcp_'));
  answer = await call('POST', `/api/v1/mcp/tokens/${application.id}/reveal`, undefined, { token: editor });
  assert.equal(answer.status, 404, 'the secret must not be shown twice');
  console.log('the clear token is revealed exactly once');

  // 6. The approved token works, with exactly the approved scope.
  const mcp = await fetch(`${base}/mcp`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${clearToken}`,
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' }),
  });
  const toolsText = await mcp.text();
  assert.equal(mcp.status, 200, toolsText.slice(0, 300));
  assert.ok(toolsText.includes('list_assets'));
  assert.ok(!toolsText.includes('upload_asset'), 'approval narrowed away the write tool');
  console.log('the approved token gets only the approved tools');

  // 7. Reverse binding: a token names the integer user it speaks for.
  answer = await call('POST', '/api/v1/mcp/tokens/resolve', { token: clearToken }, { token: root });
  assert.equal(answer.status, 200, answer.text);
  assert.equal(answer.json.user_id, editorId);
  assert.equal(answer.json.username, 'editor');
  assert.equal(answer.json.tenant_id, tenantId);
  assert.deepEqual(answer.json.scopes, ['read']);
  console.log('a token resolves back to its user, tenant and scopes');

  // 8. Rejection keeps the row but never reveals a credential.
  answer = await call('POST', '/api/v1/mcp/tokens', { name: '申请二' }, { token: editor });
  assert.equal(answer.status, 201, answer.text);
  const rejectedId = answer.json.id;
  answer = await call('POST', `/api/v1/mcp/tokens/${rejectedId}/reject`, {
    reason: '不需要这个权限',
  }, { token: tenantAdmin });
  assert.equal(answer.status, 200, answer.text);
  assert.equal(answer.json.status, 'rejected');
  assert.equal(answer.json.reject_reason, '不需要这个权限');
  answer = await call('POST', `/api/v1/mcp/tokens/${rejectedId}/reveal`, undefined, { token: editor });
  assert.equal(answer.status, 404, 'a rejected application has no usable token');
  console.log('a rejected application cannot be revealed or used');

  console.log('mcp approval OK — every decision gate holds');
}

main()
  .catch((error) => {
    console.error('TEST FAILED:', error && error.stack ? error.stack : error);
    console.error(approvalLog().slice(-3000));
    process.exitCode = 1;
  })
  .finally(async () => {
    await stop();
    try {
      await dropSchema();
    } catch (error) {
      console.warn(`could not drop ${SCHEMA}: ${error.message}`);
    }
    if (tmpRoot) fs.rmSync(tmpRoot, { recursive: true, force: true });
  });
