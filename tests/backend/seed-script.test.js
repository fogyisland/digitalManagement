'use strict';

/**
 * The standalone seed script (`npm run seed`) and the tenant.
 *
 * ## Why this suite exists
 *
 * The redesign removed the seed's fallback tenant: a fresh installation has
 * **no tenant**, and the first one is the platform administrator's to
 * create from the platform console. `seedDatabase()` therefore answers
 * `tenantId: null` when there is nothing to write into.
 *
 * The standalone script had a second, older path: it called
 * `seedSampleAssets(db, storageDir)` **without a tenant**, relying on the
 * parameter's old default of `DEFAULT_TENANT_ID`. That default is gone —
 * so the call wrote `tenant_id = undefined`.
 *
 * The failure was quiet, which is what makes it worth a suite. The insert
 * failed (`tenant_id` is `NOT NULL`), the helper's own `catch` turned that
 * into a warning, and the script printed its cheerful "sample assets
 * generated" line anyway. An operator reading the output believed the
 * library had a demo set in it. It had none.
 *
 * So the script now asks the seed which tenant it used, and when there is
 * none it says so plainly instead of writing rows that belong to nobody.
 *
 * ## What is pinned here
 *
 *   1. with **no tenant**, the script writes no asset row at all — not one
 *      with an empty tenant, and not one that fails silently;
 *   2. it says why, in words an operator can act on;
 *   3. with a tenant, the samples land **in that tenant** — the script
 *      does not invent one, and does not write into another one.
 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const mysql = require('mysql2/promise');
const dotenv = require('dotenv');

const { fixtureSchema } = require('./fixture-schema');

const { loadTestEnv } = require('./load-env');

// 数据库与签名密钥来自仓库 .env；INITIALIZED 必须丢掉——它描述的是
// 开发机自己那台已完成的实例，而不是夹具要启动的那一台。
loadTestEnv({ keepSecret: true });

const ROOT = path.resolve(__dirname, '..', '..');
const SCRIPT = path.join(ROOT, 'src', 'server', 'scripts', 'seed.js');

dotenv.config({ path: path.join(ROOT, '.env') });

const DB_HOST = process.env.DB_HOST || '127.0.0.1';
const DB_PORT = parseInt(process.env.DB_PORT || '3306', 10);
const DB_USER = process.env.DB_USER || 'root';
const DB_PASSWORD = process.env.DB_PASSWORD || '';

/** The suite's own schema — a name no other run uses. */
const SCHEMA = fixtureSchema('seed_script');

let tmpRoot = null;

/**
 * Count the checks that passed, and report each one.
 *
 * @param {string} label what was checked
 * @param {boolean} ok whether it held
 */
function report(label, ok) {
  console.log(`  ${ok ? 'OK  ' : 'FAIL'} ${label}`);
  if (!ok) {
    failures.push(label);
  }
}

/** The labels of the checks that did not hold. */
const failures = [];

/**
 * Create the schema if it is not there yet.
 *
 * The `dam` account holds its privileges on the `dam_contract_%` namespace
 * but cannot create one, so the suite does it here.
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
 * A connection to the suite's schema.
 *
 * @param {string} schema
 * @returns {Promise<object>} the mysql2 connection
 */
async function connectTo(schema) {
  return mysql.createConnection({
    host: DB_HOST,
    port: DB_PORT,
    user: DB_USER,
    password: DB_PASSWORD,
    database: schema,
  });
}

/**
 * Run the standalone seed script and collect what it printed.
 *
 * The script's output is the operator's report of what happened, so it is
 * collected rather than thrown away — several of the checks below are
 * about what it *said*.
 *
 * @param {object} options
 * @param {string} options.schema the schema to run against
 * @param {string} options.storageDir the storage root to run against
 * @returns {Promise<{code: number|null, output: string}>}
 */
function runSeedScript({ schema, storageDir }) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [SCRIPT], {
      cwd: ROOT,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: {
        ...process.env,
        DB_HOST,
        DB_PORT: String(DB_PORT),
        DB_USER,
        DB_PASSWORD,
        DB_NAME: schema,
        STORAGE_DIR: storageDir,
        // The samples are what this suite is about, so the switch has to be
        // on — otherwise there is nothing to check.
        SEED_SAMPLE_ASSETS: '1',
      },
    });
    let output = '';
    child.stdout.on('data', (chunk) => {
      output += chunk.toString();
    });
    child.stderr.on('data', (chunk) => {
      output += chunk.toString();
    });
    child.on('error', (error) => {
      output += `\n[spawn error] ${error.message}`;
      resolve({ code: null, output });
    });
    child.on('exit', (code) => {
      resolve({ code, output });
    });
  });
}

/**
 * The rows in a table.
 *
 * @param {object} connection
 * @param {string} table
 * @returns {Promise<Array<object>>}
 */
async function rowsIn(connection, table) {
  const [rows] = await connection.query(`SELECT * FROM \`${table}\``);
  return rows;
}

/**
 * The main flow.
 *
 * @returns {Promise<void>}
 */
async function main() {
  tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'dam-seed-script-'));
  const storageDir = path.join(tmpRoot, 'storage');

  await createSchema(SCHEMA);

  try {
    // --- 1) a schema with no tenant at all ------------------------------
    //
    // This is the shape of a fresh installation: the wizard has been run,
    // so the platform administrator exists, but no tenant has been created
    // yet — the platform console is where that happens.
    console.log('\n--- the standalone script, with no tenant ---');
    const withoutTenant = await runSeedScript({ schema: SCHEMA, storageDir });
    console.log(withoutTenant.output);

    report(
      'the script finishes without failing',
      withoutTenant.code === 0,
    );
    report(
      'the script says there is no tenant yet',
      /no tenant/i.test(withoutTenant.output),
    );
    report(
      'the script points at the way to make one',
      /platform console/i.test(withoutTenant.output),
    );
    report(
      'the script does not claim it generated samples',
      !/sample assets generated/i.test(withoutTenant.output),
    );

    const connection = await connectTo(SCHEMA);
    try {
      const assets = await rowsIn(connection, 'assets');
      report(
        'no asset row is written when there is no tenant',
        assets.length === 0,
      );
      const users = await rowsIn(connection, 'users');
      report(
        'the script still creates no account',
        users.length === 0,
      );
      const tenants = await rowsIn(connection, 'tenants');
      report(
        'the script does not invent a tenant',
        tenants.length === 0,
      );

      // --- 2) and now with a tenant --------------------------------------
      console.log('\n--- the standalone script, with a tenant ---');
      await connection.query(
        "INSERT INTO tenants (id, name, slug, status) VALUES ('acme', 'Acme', 'acme', 'active')",
      );

      const withTenant = await runSeedScript({ schema: SCHEMA, storageDir });
      console.log(withTenant.output);

      report(
        'the script finishes without failing',
        withTenant.code === 0,
      );
      report(
        'the script says it generated the samples',
        /sample assets generated/i.test(withTenant.output),
      );
      report(
        'the script does not claim there is no tenant',
        !/no tenant/i.test(withTenant.output),
      );

      const assetsAfter = await rowsIn(connection, 'assets');
      report(
        `the samples land in the tenant (${assetsAfter.length} row(s))`,
        assetsAfter.length > 0,
      );
      report(
        'every sample asset belongs to that tenant',
        assetsAfter.length > 0 &&
          assetsAfter.every((row) => row.tenant_id === 'acme'),
      );
      const tenantsAfter = await rowsIn(connection, 'tenants');
      report(
        'the script adds no second tenant',
        tenantsAfter.length === 1 && tenantsAfter[0].id === 'acme',
      );
    } finally {
      await connection.end();
    }
  } finally {
    await dropSchema(SCHEMA);
    if (tmpRoot) {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  }

  console.log('');
  if (failures.length > 0) {
    throw new Error(`${failures.length} check(s) failed`);
  }
  console.log('seed script OK');
}

main().catch((error) => {
  console.error('[seed-script]', error && error.stack ? error.stack : error);
  process.exitCode = 1;
});
