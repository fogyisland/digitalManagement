'use strict';

/**
 * The seed creates no account.
 *
 * ## Why this suite exists
 *
 * The seed created an administrator with a password that is **published in
 * this repository**: `admin / Admin@123456`. It was created whenever the
 * tenant had no users at all — which is every installation that boots
 * without going through the setup wizard.
 *
 * The consequence is that a fresh instance came up with a door that anybody
 * in the world could open, using a password that is in the source code. The
 * operator might never change it, might not even know it exists, and the
 * instance would sit on the internet with a known administrator.
 *
 * The setup wizard already creates the administrator, with the password the
 * operator chooses. So the seed does not have to: **the account is the
 * wizard's job, and the wizard does it.**
 *
 * The catalogue is a different thing. The starter categories and the starter
 * tags are not credentials — they are a starting point for a person to
 * arrange things in, and they cannot be used to log in. So the seed keeps
 * them.
 *
 * ## What is pinned here
 *
 *   1. the seed writes **no row** into `users`, on a tenant that has none;
 *   2. the seed still writes the **catalogue** (categories and tags);
 *   3. a boot with **no administrator** says where to make one — the
 *      wizard's address and its token — because an instance that has a
 *      database and a signing key but no way in is a locked door, and the
 *      only way out has to be named;
 *   4. a boot **with** an administrator does not say that.
 *
 * The third one is the important one. Removing the seeded account without
 * adding a way back would strand every instance that was set up outside the
 * wizard — and the ones that already exist, which is most of them.
 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const mysql = require('mysql2/promise');
const dotenv = require('dotenv');

const { fixtureSchema } = require('./fixture-schema');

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
const SCHEMA = fixtureSchema('seed_admin');

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

let tmpRoot = null;
let port = null;
let rpcId = 0;

/**
 * Create the schema if it is not there yet.
 *
 * The `dam` account holds its privileges on the `dam_contract_%` namespace,
 * so it can use a schema of that name — but it cannot create one. The
 * server's own boot does it (`ensureDatabase`), and the suite does the same
 * thing here before it drives the seed directly.
 *
 * @param {string} schema
 * @returns {Promise<void>}
 */
async function createSchema(schema) {
  const connection = await mysql.createConnection({
    host: DB_HOST,
    port: DB_PORT,
    user: DB_USER,
    password: DB_PASSWORD,
  });
  try {
    await connection.query(`CREATE DATABASE IF NOT EXISTS \`${schema}\``);
  } finally {
    await connection.end();
  }
}

/**
 * @param {string} schema
 * @returns {Promise<void>}
 */
async function dropSchema(schema) {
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
 * Start the server and collect what it printed.
 *
 * The banner is the module's report to the operator, and the assertions
 * below are about what it says — so it is collected, not thrown away.
 *
 * @param {object} options
 * @param {string} options.schema the schema to run against
 * @param {string} options.storageDir where the files go
 * @param {string} options.jwtSecret the signing key
 * @param {string} options.envFile a throw-away environment file
 * @returns {Promise<{child: import('node:child_process').ChildProcess, log: () => string}>}
 */
async function startServer({ schema, storageDir, jwtSecret, envFile }) {
  // The server reads `ENV_FILE` on boot and `dotenv` never overwrites a value
  // the process already holds — so the fixture file must be the only source,
  // and the database variables must not be inherited from the developer's
  // `.env` beside it.
  const env = { ...process.env };
  delete env.INITIALIZED;
  for (const key of ['DB_HOST', 'DB_PORT', 'DB_USER', 'DB_PASSWORD', 'DB_NAME']) {
    delete env[key];
  }
  const child = spawn(process.execPath, [SERVER], {
    env: {
      ...env,
      ...(envFile ? { ENV_FILE: envFile } : {}),
      PORT: String(port),
      HOST: '127.0.0.1',
      DB_NAME: schema,
      STORAGE_DIR: storageDir,
      JWT_SECRET: jwtSecret,
      SEED_SAMPLE_ASSETS: '0',
      // The token is pinned so the assertion can look for it in the banner.
      INIT_TOKEN: 'seed-admin-init-token',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let log = '';
  child.stdout.on('data', (chunk) => {
    log += chunk.toString();
  });
  child.stderr.on('data', (chunk) => {
    log += chunk.toString();
  });
  return { child, log: () => log };
}

/**
 * Wait for the server to answer.
 *
 * @param {number} targetPort
 * @param {import('node:child_process').ChildProcess} child
 * @returns {Promise<void>}
 */
async function waitForHealth(targetPort, child) {
  const deadline = Date.now() + 60000;
  let last = 'never answered';
  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      throw new Error(`the server left before it was ready (code ${child.exitCode})`);
    }
    try {
      const response = await fetch(`http://127.0.0.1:${targetPort}/api/health`);
      if (response.ok) return;
      last = `HTTP ${response.status}`;
    } catch (error) {
      last = error.message;
    }
    await sleep(200);
  }
  throw new Error(`the server did not become healthy: ${last}`);
}

/**
 * Log an assertion the way the other probes do.
 *
 * @param {string} what
 * @param {boolean} ok
 */
function report(what, ok) {
  console.log(`  ${what.padEnd(56)} ${ok ? 'OK' : '<-- FAILED'}`);
  assert.ok(ok, what);
}

async function main() {
  tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'dam-seed-admin-'));
  const storageDir = path.join(tmpRoot, 'storage');
  fs.mkdirSync(storageDir, { recursive: true });

  await dropSchema(SCHEMA);
  await createSchema(SCHEMA);
  port = await freePort();

  // 一次性的环境文件：子进程启动时读的是它，仓库 `.env` 里的
  // `INITIALIZED=true` 不会再把向导关掉。
  const envFile = path.join(tmpRoot, 'fixture.env');
  fs.writeFileSync(
    envFile,
    [
      `DB_HOST=${process.env.DB_HOST || '127.0.0.1'}`,
      `DB_PORT=${process.env.DB_PORT || '3306'}`,
      `DB_USER=${process.env.DB_USER || 'root'}`,
      `DB_PASSWORD=${process.env.DB_PASSWORD || ''}`,
      `DB_NAME=${SCHEMA}`,
      `STORAGE_DIR=${storageDir}`,
      'SEED_SAMPLE_ASSETS=0',
      'REQUEST_LOG_ENABLED=0',
      '',
    ].join('\n'),
    'utf8',
  );

  try {
    // --- 1) the seed writes no account -------------------------------------
    //
    // The seed runs against a tenant that has no users at all — the exact
    // situation the old code answered by creating `admin / Admin@123456`.
    // The answer now is that it creates nothing.
    console.log('\n--- the seed writes no account ---');
    const { seedDatabase } = require('../../src/server/lib/seed');
    const { createDb, createPool } = require('../../src/server/lib/db');

    const pool = createPool({
      dbHost: DB_HOST,
      dbPort: DB_PORT,
      dbUser: DB_USER,
      dbPassword: DB_PASSWORD,
      dbName: SCHEMA,
    });
    const db = createDb(pool);
    try {
      const { initSchema } = require('../../src/server/lib/schema');
      await initSchema(db);
      await db
        .prepare('INSERT INTO tenants (id, name, slug, status) VALUES (?, ?, ?, ?)')
        .run([SCHEMA, '种子租户', SCHEMA, 'active']);

      await seedDatabase(db, storageDir, { tenantId: SCHEMA, skipSamples: true });

      const users = await db.prepare('SELECT COUNT(*) AS c FROM users').get();
      report(
        'the seed creates no account',
        Number(users.c) === 0,
      );

      // The catalogue is not a credential, so it stays: a person needs
      // somewhere to put things.
      const categories = await db
        .prepare('SELECT parent_id FROM categories WHERE tenant_id = ?')
        .all([SCHEMA]);
      const tags = await db.prepare('SELECT COUNT(*) AS c FROM tags WHERE tenant_id = ?').get([
        SCHEMA,
      ]);
      // 默认目录是**两层**：四个媒体类型，每个下面还有用途。只数总数会说
      // 「4」——那是平面目录的数字，树根本没建起来也会通过。
      const rootCount = categories.filter((row) => row.parent_id === null).length;
      report('the seed still creates the four media-type roots', rootCount === 4);
      report(
        'the seed still creates the purposes under them',
        categories.length > rootCount,
      );
      report(
        'the seed still creates the starter tags',
        Number(tags.c) === 8,
      );

      // The module must not carry the published password any more. A
      // constant that is still exported is a constant somebody will use.
      const seedModule = require('../../src/server/lib/seed');
      report(
        'the published default password is gone from the module',
        !('DEFAULT_ADMIN_PASSWORD' in seedModule),
      );
      const seedSource = fs.readFileSync(
        path.join(ROOT, 'src', 'server', 'lib', 'seed.js'),
        'utf8',
      );
      report(
        'the published default password is gone from the source',
        !seedSource.includes('Admin@123456'),
      );
    } finally {
      await pool.end();
    }

    // --- 2) a boot with no administrator says where to make one -------------
    //
    // The instance now has a database, a tenant and a signing key, and no
    // way in. The banner has to name the way out — the wizard's address and
    // its token — because an operator who cannot log in cannot guess that
    // the answer is a page at `/init`.
    console.log('\n--- a boot with no administrator points at the wizard ---');
    const empty = await startServer({
      schema: SCHEMA,
      storageDir,
      jwtSecret: 'seed-admin-secret',
      envFile,
    });
    try {
      await waitForHealth(port, empty.child);
      const log = empty.log();
      report(
        'the banner says there is no administrator',
        /no administrator/i.test(log),
      );
      report(
        'the banner names the wizard address',
        log.includes(`/init`) && log.includes(String(port)),
      );
      report(
        'the banner does not print a wizard token',
        !log.includes('seed-admin-init-token'),
      );
      report(
        'the banner does not advertise a password',
        !log.includes('Admin@123456'),
      );

      // And the way out really is open: the wizard's administrator step
      // creates the account, on this very instance.
      //
      // The account is a **platform administrator** — a superadmin on the
      // wildcard tenant. It needs no tenant to exist, so it works on an
      // instance whose only tenant is the one the seed made.
      const created = await fetch(`http://127.0.0.1:${port}/api/init/admin`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          username: 'made-by-wizard',
          password: 'Wizard@123456',
        }),
      });
      report(
        'the wizard can make the administrator on this instance',
        created.status === 200,
      );
      const createdBody = await created.json();
      report(
        'the wizard made a platform administrator on the wildcard tenant',
        createdBody.tenant_id === '*',
      );
    } finally {
      empty.child.kill();
    }

    // --- 3) a boot with an administrator does not nag ----------------------
    console.log('\n--- a boot with an administrator says nothing extra ---');
    const withAdmin = await startServer({
      schema: SCHEMA,
      storageDir,
      jwtSecret: 'seed-admin-secret',
      envFile,
    });
    try {
      await waitForHealth(port, withAdmin.child);
      const log = withAdmin.log();
      report(
        'the banner lists the account that exists',
        log.includes('made-by-wizard'),
      );
      report(
        'the banner does not point at the wizard',
        !/no administrator/i.test(log),
      );
      report(
        'the banner does not advertise a password',
        !log.includes('Admin@123456'),
      );
    } finally {
      withAdmin.child.kill();
    }

    console.log('\nseed admin OK');
  } finally {
    await dropSchema(SCHEMA);
    if (tmpRoot) {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  }
}

main().catch((error) => {
  console.error('[seed-admin] failed:', error && error.stack ? error.stack : error);
  process.exitCode = 1;
});
