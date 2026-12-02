'use strict';

/**
 * 租户自助注册：从公开申请到平台审批的完整回归。
 *
 * 申请人通过公开的 `/auth/tenant-register` 提交申请。此时只写一行
 * `tenant_registrations`，状态为 `pending`，**不创建租户、不创建用户**——
 * 密码在提交时哈希，但账号要等平台管理员批准后才存在。
 *
 * 本套件在一台全新实例上走完整个流程，验证四道关卡：
 *   1. 提交只产生待审批申请，直连数据库确认没有租户行、没有申请人用户行；
 *   2. 只有平台管理员能查看申请列表，租户管理员得到 403；
 *   3. 批准后创建租户与租户管理员（角色 admin，使用申请时提交的密码哈希），
 *      新租户出现在 `/api/v1/tenants`，申请人能在租户门用原密码登录；
 *   4. 拒绝第二份申请不创建租户，状态为 rejected 并保留拒绝原因。
 *
 * 初始化向导没有令牌：不带任何 `x-init-token` 请求头直接走
 * `/api/init/database`、`/api/init/admin`、`/api/init/seed`，再平台登录。
 *
 * 开发机没有配置 SMTP，发信返回 ok:false——本套件不校验邮件是否送达，
 * 只校验响应中存在 `notification` 字段。
 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const net = require('node:net');
const { spawn } = require('node:child_process');
const mysql = require('mysql2/promise');
const bcrypt = require('bcryptjs');

const { fixtureSchema } = require('./fixture-schema');
const { loadTestEnv } = require('./load-env');

// The database comes from the developer's `.env`; the signing key and the
// `INITIALIZED` marker do not — this suite walks the wizard on a fresh schema,
// and a process that already looked "set up" closed every step with a 404.
// The credentials were hard-coded here before, which meant the suite could
// only run against a particular local account.
loadTestEnv();

const ROOT = path.resolve(__dirname, '..', '..');
const SERVER = path.join(ROOT, 'src', 'server', 'server.js');
const SCHEMA = fixtureSchema('tenant_registration');

const DB_HOST = process.env.DB_HOST || '127.0.0.1';
const DB_PORT = parseInt(process.env.DB_PORT || '3306', 10);
const DB_USER = process.env.DB_USER || 'root';
const DB_PASSWORD = process.env.DB_PASSWORD || '';

const PLATFORM_ADMIN = { username: 'root', password: 'Root@123456' };
const FIRST = {
  name: '自助注册租户',
  slug: 'self-reg',
  admin_username: 'selfadmin',
  admin_email: 'selfadmin@example.com',
  password: 'SelfReg@123456',
};
const SECOND = {
  name: '被拒绝的租户',
  slug: 'rejected-reg',
  admin_username: 'rejectedadmin',
  admin_email: 'rejectedadmin@example.com',
  password: 'Rejected@123456',
};
const REJECT_REASON = '资料不完整，请补充后重新申请';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

let tmpRoot = null;
let child = null;
let base = '';
let serverLog = () => '';

/** @returns {Promise<number>} 一个空闲端口 */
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

/**
 * 发一个 JSON 请求。
 *
 * @param {string} method
 * @param {string} pathname
 * @param {object|undefined} body
 * @param {{token?: string, tenant?: string, headers?: object}} [options]
 * @returns {Promise<{status: number, text: string, json: any}>}
 */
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

/**
 * 直连本套件的临时 schema。
 *
 * @param {string} sql
 * @param {Array<unknown>} [params]
 * @returns {Promise<Array<object>>}
 */
async function queryDb(sql, params = []) {
  const connection = await mysql.createConnection({
    host: DB_HOST,
    port: DB_PORT,
    user: DB_USER,
    password: DB_PASSWORD,
    database: SCHEMA,
  });
  try {
    const [rows] = await connection.query(sql, params);
    return rows;
  } finally {
    await connection.end();
  }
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
    host: DB_HOST,
    port: DB_PORT,
    user: DB_USER,
    password: DB_PASSWORD,
  });
  try {
    await connection.query(`DROP DATABASE IF EXISTS \`${SCHEMA}\``);
  } finally {
    await connection.end();
  }
}

async function main() {
  tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'dam-tenant-registration-'));
  const storage = path.join(tmpRoot, 'storage');
  fs.mkdirSync(storage, { recursive: true });
  // 每次运行都从空库开始：上一次失败的残留会让向导第一步插不进平台管理员，
  // 表现为「That username is taken」——那不是被测的东西，只是没打扫。
  await dropSchema();
  const envFile = path.join(tmpRoot, '.env');
  fs.writeFileSync(
    envFile,
    [
      `DB_HOST=${DB_HOST}`,
      `DB_PORT=${DB_PORT}`,
      `DB_USER=${DB_USER}`,
      `DB_PASSWORD=${DB_PASSWORD}`,
      `DB_NAME=${SCHEMA}`,
      `STORAGE_DIR=${storage}`,
      'SEED_SAMPLE_ASSETS=0',
      'REQUEST_LOG_ENABLED=0',
    ].join('\n') + '\n',
  );

  const port = await freePort();
  base = `http://127.0.0.1:${port}`;
  const env = { ...process.env, ENV_FILE: envFile, PORT: String(port), HOST: '127.0.0.1' };
  delete env.JWT_SECRET;
  delete env.INIT_TOKEN;
  // The fixture is a fresh installation. Inheriting the developer's
  // `INITIALIZED=true` made the server answer 404 to every wizard step.
  delete env.INITIALIZED;
  // `dotenv` never overwrites a variable the process already holds, so an
  // inherited `DB_NAME=dam` would beat the fixture file and the server would
  // run against the developer's own schema — visible in its banner, and the
  // reason the wizard's administrator step found the account "taken".
  // Dropping the database variables lets the fixture file be the only answer.
  for (const key of ['DB_HOST', 'DB_PORT', 'DB_USER', 'DB_PASSWORD', 'DB_NAME']) {
    delete env[key];
  }
  child = spawn(process.execPath, [SERVER], { env, cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'] });
  let log = '';
  child.stdout.on('data', (chunk) => { log += chunk.toString(); });
  child.stderr.on('data', (chunk) => { log += chunk.toString(); });
  serverLog = () => log;

  const deadline = Date.now() + 60000;
  let ready = false;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      throw new Error(`服务器在就绪前退出，退出码 ${child.exitCode}`);
    }
    try {
      const response = await fetch(`${base}/api/health`);
      if (response.ok) {
        ready = true;
        break;
      }
    } catch {
      // 尚未监听
    }
    await sleep(200);
  }
  assert.ok(ready, '服务器未能在 60 秒内就绪');

  // 初始化向导：全程不带任何令牌请求头。
  let answer = await call('POST', '/api/init/database', {
    host: DB_HOST, port: DB_PORT, user: DB_USER, password: DB_PASSWORD, database: SCHEMA,
  });
  assert.equal(answer.status, 200, answer.text);
  answer = await call('POST', '/api/init/admin', {
    username: PLATFORM_ADMIN.username, password: PLATFORM_ADMIN.password,
  });
  assert.equal(answer.status, 200, answer.text);
  assert.equal(answer.json.user_id, 1, '第一个用户必须是 1 号用户');
  answer = await call('POST', '/api/init/seed', {});
  assert.equal(answer.status, 200, answer.text);
  console.log('初始化向导无需令牌，三步全部完成');

  answer = await call('POST', '/api/v1/auth/platform-login', {
    username: PLATFORM_ADMIN.username, password: PLATFORM_ADMIN.password,
  });
  assert.equal(answer.status, 200, answer.text);
  const root = answer.json.access_token;
  console.log('平台管理员已登录');

  // 1. 提交申请只产生 pending 行，不创建租户和用户。
  answer = await call('POST', '/api/v1/auth/tenant-register', FIRST);
  assert.equal(answer.status, 201, answer.text);
  assert.equal(answer.json.ok, true);
  assert.equal(answer.json.status, 'pending');
  assert.ok(answer.json.id, '响应必须给出申请编号');
  assert.ok('notification' in answer.json, '响应必须包含 notification 字段');
  const applicationId = answer.json.id;
  console.log('申请已提交，状态为 pending，响应包含通知字段');

  assert.equal(
    (await queryDb('SELECT COUNT(*) AS c FROM tenants'))[0].c,
    0,
    '待审批申请不能创建租户',
  );
  assert.equal(
    (await queryDb('SELECT COUNT(*) AS c FROM users'))[0].c,
    1,
    '待审批申请不能创建用户（此时只应有平台管理员）',
  );
  assert.equal(
    (await queryDb('SELECT COUNT(*) AS c FROM users WHERE username = ?', [FIRST.admin_username]))[0].c,
    0,
    '待审批申请不能创建申请人账号',
  );
  const pendingRows = await queryDb(
    'SELECT id, name, slug, admin_username, admin_email, status FROM tenant_registrations WHERE id = ?',
    [applicationId],
  );
  assert.equal(pendingRows.length, 1, '申请行必须已经落库');
  assert.equal(pendingRows[0].status, 'pending');
  assert.equal(pendingRows[0].slug, FIRST.slug);
  assert.equal(pendingRows[0].admin_username, FIRST.admin_username);
  assert.equal(pendingRows[0].admin_email, FIRST.admin_email);
  console.log('直连数据库确认：待审批申请没有创建租户或用户');

  // 2a. 平台管理员可以查看申请列表。
  answer = await call('GET', '/api/v1/platform/tenant-registrations', undefined, { token: root });
  assert.equal(answer.status, 200, answer.text);
  assert.ok(
    answer.json.items.some((item) => item.id === applicationId && item.status === 'pending'),
    '平台管理员必须能在列表中看到待审批申请',
  );
  console.log('平台管理员可以查看注册申请列表');

  // 3. 批准：创建租户 + 租户管理员，密码哈希来自申请。
  answer = await call(
    'POST',
    `/api/v1/platform/tenant-registrations/${applicationId}/approve`,
    undefined,
    { token: root },
  );
  assert.equal(answer.status, 200, answer.text);
  assert.equal(answer.json.status, 'approved');
  assert.ok(answer.json.tenant_id, '批准结果必须带上 tenant_id');
  assert.ok('notification' in answer.json, '批准响应必须包含 notification 字段');
  const tenantId = answer.json.tenant_id;
  console.log('平台管理员批准了申请');

  const tenantRows = await queryDb(
    'SELECT id, name, slug, status FROM tenants WHERE id = ?',
    [tenantId],
  );
  assert.equal(tenantRows.length, 1, '批准必须创建一行租户');
  assert.equal(tenantRows[0].slug, FIRST.slug);
  assert.equal(tenantRows[0].name, FIRST.name);
  assert.equal(tenantRows[0].status, 'active');

  const adminRows = await queryDb(
    'SELECT id, tenant_id, username, email, role, password_hash FROM users WHERE tenant_id = ? AND username = ?',
    [tenantId, FIRST.admin_username],
  );
  assert.equal(adminRows.length, 1, '批准必须创建租户管理员');
  assert.equal(adminRows[0].role, 'admin', '租户管理员的角色必须是 admin');
  assert.equal(adminRows[0].email, FIRST.admin_email);
  assert.equal(
    await bcrypt.compare(FIRST.password, adminRows[0].password_hash),
    true,
    '审批必须沿用申请时提交的密码哈希',
  );
  console.log('批准创建了租户与租户管理员，且沿用申请时提交的密码');

  answer = await call('GET', '/api/v1/tenants', undefined, { token: root });
  assert.equal(answer.status, 200, answer.text);
  assert.ok(
    answer.json.items.some((item) => item.id === tenantId && item.slug === FIRST.slug),
    '新租户必须出现在租户列表中',
  );
  console.log('新租户出现在 GET /api/v1/tenants 中');

  // 申请人用提交时填写的密码在租户门登录。
  answer = await call('POST', '/api/v1/auth/login', {
    username: FIRST.admin_username,
    password: FIRST.password,
    tenant: tenantId,
  });
  assert.equal(answer.status, 200, answer.text);
  assert.equal(answer.json.user.role, 'admin');
  assert.equal(answer.json.user.tenant_id, tenantId);
  const tenantAdmin = answer.json.access_token;
  console.log('申请人用提交的密码在租户门登录成功，角色为 admin');

  // 2b. 租户管理员不能查看申请列表（403）。
  answer = await call('GET', '/api/v1/platform/tenant-registrations', undefined, { token: tenantAdmin });
  assert.equal(answer.status, 403, answer.text);
  console.log('租户管理员查看注册申请列表被拒绝（403）');

  // 4. 第二份申请被拒绝：没有创建租户，状态与原因都保留。
  answer = await call('POST', '/api/v1/auth/tenant-register', SECOND);
  assert.equal(answer.status, 201, answer.text);
  const rejectedId = answer.json.id;
  assert.equal(answer.json.status, 'pending');
  const tenantCountBefore = (await queryDb('SELECT COUNT(*) AS c FROM tenants'))[0].c;

  answer = await call(
    'POST',
    `/api/v1/platform/tenant-registrations/${rejectedId}/reject`,
    { reason: REJECT_REASON },
    { token: root },
  );
  assert.equal(answer.status, 200, answer.text);
  assert.equal(answer.json.status, 'rejected');
  assert.equal(answer.json.reject_reason, REJECT_REASON);
  assert.ok('notification' in answer.json, '拒绝响应必须包含 notification 字段');

  assert.equal(
    (await queryDb('SELECT COUNT(*) AS c FROM tenants'))[0].c,
    tenantCountBefore,
    '拒绝申请不能创建租户',
  );
  assert.equal(
    (await queryDb('SELECT COUNT(*) AS c FROM users WHERE username = ?', [SECOND.admin_username]))[0].c,
    0,
    '拒绝申请不能创建用户',
  );
  const rejectedRows = await queryDb(
    'SELECT status, reject_reason, tenant_id FROM tenant_registrations WHERE id = ?',
    [rejectedId],
  );
  assert.equal(rejectedRows.length, 1);
  assert.equal(rejectedRows[0].status, 'rejected');
  assert.equal(rejectedRows[0].reject_reason, REJECT_REASON);
  assert.equal(rejectedRows[0].tenant_id, null, '被拒绝的申请不应关联租户');
  console.log('拒绝的申请状态为 rejected、原因被保留，且没有创建租户或用户');

  console.log('租户自助注册 OK — 四道关卡均成立');
}

main()
  .catch((error) => {
    console.error('测试失败：', error && error.stack ? error.stack : error);
    console.error(serverLog().slice(-3000));
    process.exitCode = 1;
  })
  .finally(async () => {
    await stop();
    try {
      await dropSchema();
    } catch (error) {
      console.warn(`无法删除 ${SCHEMA}：${error.message}`);
    }
    if (tmpRoot) fs.rmSync(tmpRoot, { recursive: true, force: true });
  });
