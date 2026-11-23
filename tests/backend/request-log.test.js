'use strict';

/**
 * Request-log pruning test.
 *
 * The request log is the one table that grows without anybody asking it to,
 * so it has to lose its oldest rows on its own. The sweep that does it
 * reports **how many** rows it dropped — and that count is what the operator
 * sees in the console.
 *
 * The count was wrong: the function read `result.affectedRows`, but the
 * database facade's `run()` answers `{ changes, lastInsertRowid }` — there is
 * no `affectedRows` on it. So the sweep always reported **zero** rows
 * dropped, no matter how many it had actually deleted. The delete itself
 * worked; the report of it did not, so the log line never appeared and
 * nothing ever said the sweep was doing anything.
 *
 * The test gives the prune a throw-away schema with rows both inside and
 * outside the retention window, and checks two things: the rows outside it
 * are gone, and the count says how many went.
 */

const path = require('path');
const assert = require('assert');
const mysql = require('mysql2/promise');
const dotenv = require('dotenv');

const { createDb, createPool } = require('../../src/server/lib/db');
const { getConfig } = require('../../src/server/config');
const { toMysqlDateTime } = require('../../src/server/lib/util');

// The configuration lives in the repository's `.env`; `getConfig` reads the
// process environment, so the file has to be loaded here — the same the
// server itself does on boot.
dotenv.config({ path: path.resolve(__dirname, '..', '..', '.env') });

const REQUEST_LOGS_TABLE = `CREATE TABLE request_logs (
  id VARCHAR(64) NOT NULL PRIMARY KEY,
  tenant_id VARCHAR(64) NOT NULL DEFAULT 'default',
  user_id VARCHAR(64),
  method VARCHAR(8) NOT NULL,
  path VARCHAR(255) NOT NULL,
  route VARCHAR(191) NOT NULL DEFAULT '',
  status INT NOT NULL,
  duration_ms INT NOT NULL DEFAULT 0,
  bytes_in BIGINT NOT NULL DEFAULT 0,
  bytes_out BIGINT NOT NULL DEFAULT 0,
  ip_address VARCHAR(64),
  created_at DATETIME
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`;

/**
 * Drop the throw-away schema.
 *
 * @param {object} config
 * @param {string} dbName
 * @returns {Promise<void>}
 */
async function dropSchema(config, dbName) {
  const connection = await mysql.createConnection({
    host: config.dbHost,
    port: config.dbPort,
    user: config.dbUser,
    password: config.dbPassword,
    charset: 'utf8mb4_unicode_ci',
  });
  try {
    await connection.query(`DROP DATABASE IF EXISTS \`${dbName}\``);
  } finally {
    await connection.end();
  }
}

/**
 * Insert one request-log row.
 *
 * @param {object} db
 * @param {string} id
 * @param {string} createdAt a MySQL datetime
 * @returns {Promise<void>}
 */
async function insertLog(db, id, createdAt) {
  await db
    .prepare(
      `INSERT INTO request_logs (id, tenant_id, user_id, method, path, route, status,
         duration_ms, bytes_in, bytes_out, ip_address, created_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
    )
    .run([
      id,
      'default',
      null,
      'GET',
      `/api/v1/assets/${id}`,
      '/api/v1/assets/:id',
      200,
      5,
      0,
      100,
      '127.0.0.1',
      createdAt,
    ]);
}

async function main() {
  const config = getConfig();
  const dbName = `dam_test_reqlog_${process.pid}`;

  await dropSchema(config, dbName);
  const connection = await mysql.createConnection({
    host: config.dbHost,
    port: config.dbPort,
    user: config.dbUser,
    password: config.dbPassword,
    charset: 'utf8mb4_unicode_ci',
  });
  try {
    await connection.query(
      `CREATE DATABASE \`${dbName}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`,
    );
  } finally {
    await connection.end();
  }

  const db = createDb(createPool({ ...config, dbName }));

  try {
    await db.exec(REQUEST_LOGS_TABLE);

    const { pruneRequestLogs } = require('../../src/server/lib/request-log');
    assert.strictEqual(typeof pruneRequestLogs, 'function');
    console.log('request-log lib OK');

    const now = new Date();
    const old = new Date(now.getTime() - 40 * 24 * 60 * 60 * 1000);
    const recent = new Date(now.getTime() - 1 * 60 * 60 * 1000);

    // Three rows outside the 30-day window, two inside it.
    for (const id of ['old-1', 'old-2', 'old-3']) {
      await insertLog(db, id, toMysqlDateTime(old.toISOString()));
    }
    for (const id of ['new-1', 'new-2']) {
      await insertLog(db, id, toMysqlDateTime(recent.toISOString()));
    }

    const dropped = await pruneRequestLogs(db, 30);
    assert.strictEqual(
      dropped,
      3,
      `the sweep must report how many rows it dropped, got ${dropped}`,
    );

    const remaining = await db.prepare('SELECT id FROM request_logs').all();
    const ids = remaining.map((row) => row.id).sort();
    assert.deepStrictEqual(
      ids,
      ['new-1', 'new-2'],
      `only the rows inside the retention window may survive, got ${ids.join(', ')}`,
    );
    console.log('request-log prune reports its count OK');

    // A second sweep has nothing left to do, and must say so.
    const again = await pruneRequestLogs(db, 30);
    assert.strictEqual(again, 0, 'a sweep with nothing to drop must report zero');
    console.log('request-log prune reports an empty sweep OK');
  } finally {
    await db.pool.end();
    await dropSchema(config, dbName);
  }
}

main().catch((error) => {
  console.error('TEST FAILED:', error && error.stack ? error.stack : error);
  process.exit(1);
});
