'use strict';

/**
 * 安全响应头。
 *
 * ## 为什么这条套件存在
 *
 * 响应头是浏览器替应用做的最后一道判断。这个实例把**用户上传的文件**
 * 存下来再发回去——一份 SVG 可以带着 `<script>`，一份 HTML 可以带着
 * 任何东西——而浏览器拿到响应头的那一刻，并不知道哪个是应用、哪个是用户
 * 的内容。
 *
 * 没有响应头时，浏览器会：把任何东西都当成 HTML 渲染（没有
 * `X-Content-Type-Options`）、允许任何页面把它嵌进 `<iframe>`（没有
 * `X-Frame-Options`）、并且在应用自己的源上执行注入进来的脚本（没有
 * `Content-Security-Policy`）。
 *
 * 三个头把这条链断掉：
 *
 *   - `X-Content-Type-Options: nosniff` —— 浏览器不猜类型。发出去的是
 *     `application/octet-stream`，它就当二进制处理，不当成 HTML。
 *   - `Content-Security-Policy` —— 脚本只能来自应用自己。用户上传的
 *     SVG 里那个 `<script>` 没有来源，被这条规则挡掉。
 *   - `X-Frame-Options: DENY` —— 这不是一个能被嵌进别人页面的应用。
 *
 * 还有 `X-Powered-By: Express` —— 它告诉每一个访客这个服务背后是什么。
 * 那不是秘密，但它是免费的 reconnaissance，而去掉它不花钱。
 *
 * ## 这条套件怎么查
 *
 * 它启动真实的服务器，用真实的请求看真实的响应头。
 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');

const { fixtureSchema } = require('./fixture-schema');
const { loadTestEnv } = require('./load-env');

// The database and the signing key come from the repository's `.env`; the
// finished-setup marker does not, because it describes the developer's own
// instance rather than the fixture this suite boots.
loadTestEnv({ keepSecret: true });

const ROOT = path.resolve(__dirname, '..', '..');
const SERVER = path.join(ROOT, 'src', 'server', 'server.js');

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * The suite's own schema — a name no other run uses, so the cleanup only
 * touches this one and a concurrent run cannot drop it out from under this
 * one.
 */
const SCHEMA = fixtureSchema('security_headers');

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
    host: '127.0.0.1',
    port: parseInt(process.env.DB_PORT || '3306', 10),
    user: process.env.DB_USER || 'root',
    password: process.env.DB_PASSWORD || '',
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
 * The headers of a response, as a plain object.
 *
 * @param {string} pathname
 * @returns {Promise<Record<string, string>>}
 */
async function headersOf(pathname) {
  const response = await fetch(`http://127.0.0.1:${port}${pathname}`);
  const headers = {};
  response.headers.forEach((value, key) => {
    headers[key] = value;
  });
  return headers;
}

async function main() {
  tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'dam-security-headers-'));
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
      JWT_SECRET: 'security-headers-secret',
      SEED_SAMPLE_ASSETS: '0',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout.on('data', (chunk) => process.stdout.write(`[backend] ${chunk}`));
  child.stderr.on('data', (chunk) => process.stdout.write(`[backend] ${chunk}`));

  try {
    await waitForHealth(port);

    // --- 1) the API answers with the headers that protect it ------------
    {
      const headers = await headersOf('/api/health');
      assert.equal(
        headers['x-content-type-options'],
        'nosniff',
        'the browser must not be left guessing the type of a response',
      );
      assert.equal(
        headers['x-frame-options'],
        'DENY',
        'this application is not something to embed in another page',
      );
      assert.ok(
        headers['content-security-policy'],
        'the API must carry a content security policy — it is what stops an uploaded SVG from running as script on this origin',
      );
      assert.ok(
        headers['referrer-policy'],
        'the response must say what may be learned from its URL',
      );
      assert.equal(
        headers['x-powered-by'],
        undefined,
        'the response must not advertise what is behind it',
      );
      console.log('the API answers with the headers that protect it');
    }

    // --- 2) the frontend answers with them too ---------------------------
    //
    // The interface is the page that renders the uploaded files, so it is
    // the page that matters most.
    {
      const headers = await headersOf('/');
      assert.equal(
        headers['x-content-type-options'],
        'nosniff',
        'the interface must not be left guessing the type of a response',
      );
      assert.equal(
        headers['x-frame-options'],
        'DENY',
        'the interface must not be embeddable',
      );
      assert.ok(
        headers['content-security-policy'],
        'the interface must carry a content security policy',
      );
      console.log('the interface answers with them too');
    }

    // --- 3) the stored files answer with them ---------------------------
    //
    // This is the one that matters most: a stored file is user content, and
    // it is served from this origin.
    {
      const headers = await headersOf('/storage/originals/nothing.png');
      assert.equal(
        headers['x-content-type-options'],
        'nosniff',
        'a stored file must not be left guessing the type of a response — it is what keeps a stored HTML file from becoming a page',
      );
      assert.ok(
        headers['content-security-policy'],
        'a stored file must carry a content security policy',
      );
      console.log('the stored files answer with them too');
    }

    // --- 4) the policy says what it means --------------------------------
    //
    // A policy that names `script-src 'none'` is a different promise from
    // one that names `script-src 'self'`. The suite checks the shape: the
    // script source has to be restricted, and the policy must not be the
    // permissive one that lets everything.
    {
      const headers = await headersOf('/api/health');
      const policy = headers['content-security-policy'];
      assert.match(
        policy,
        /script-src/,
        'the policy must say something about where scripts may come from',
      );
      assert.doesNotMatch(
        policy,
        /script-src[^;]*unsafe-eval/,
        'the policy must not allow eval — an uploaded file must never be able to run code',
      );
      assert.doesNotMatch(
        policy,
        /script-src[^;]*'unsafe-inline'/,
        'the policy must not allow inline scripts',
      );
      assert.match(
        policy,
        /object-src/,
        'the policy must say something about plugins and embedded documents',
      );
      assert.match(
        policy,
        /base-uri/,
        'the policy must say that the base URL may not be rewritten',
      );
      console.log('the policy says what it means');
    }

    // --- 5) the documentation pages still work --------------------------
    //
    // Swagger UI and ReDoc are third-party pages that need their own rules.
    // If the strict policy broke them, the policy would be useless — a
    // policy that breaks the application is a policy that gets removed.
    {
      const response = await fetch(`http://127.0.0.1:${port}/redoc`);
      assert.equal(response.status, 200, 'the documentation must still be reachable');
      const headers = {};
      response.headers.forEach((value, key) => {
        headers[key] = value;
      });
      assert.ok(
        headers['content-security-policy'],
        'the documentation must carry a policy too',
      );
      console.log('the documentation pages still work');
    }

    console.log('\nsecurity headers OK — the browser is told what it may believe');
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
