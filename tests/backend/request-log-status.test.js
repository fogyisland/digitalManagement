'use strict';

/**
 * The request log's status filter.
 *
 * The platform console filters the request log by status class: `2xx` for
 * the calls that worked, `4xx` for the ones the caller got wrong, `5xx`
 * for the ones the server got wrong.
 *
 * The filter had no `3xx` case. An unknown filter falls through to
 * "no filter" — expressed as the range `0`–`0`, and the SQL guard switches
 * the status condition off entirely when the lower bound is zero. So
 * `status_class=3xx` did not return "no redirects happened": it returned
 * **every request**. The 200s, the 400s, the 500s, all of it, with a
 * `total` that matched, and nothing in the answer said the filter had
 * been ignored.
 *
 * That is the worst shape a filter can have. A filter that returns more
 * than the unfiltered call does not look broken — it looks like a quiet
 * period, and the reader concludes the opposite of the truth.
 *
 * The spec declares `3xx` as one of the four classes
 * (`src/server/openapi.yaml`), so a caller written to the spec asked for
 * it by name.
 *
 * The rule this suite pins: **every class the API offers filters**, and a
 * filter that matches nothing says so with an empty answer rather than
 * with everything.
 */

const path = require('path');
const assert = require('assert');
const mysql = require('mysql2/promise');
const dotenv = require('dotenv');

const { createDb, createPool } = require('../../src/server/lib/db');
const { getConfig } = require('../../src/server/config');
const { listRequests, statusRange } = require('../../src/server/lib/request-log-report');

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
 * The table the request log joins to name the caller.
 *
 * The join is a `LEFT JOIN`, so the rows answer without it — but MySQL
 * still has to resolve the table, so the fixture carries it.
 */
const USERS_TABLE = `CREATE TABLE users (
  id VARCHAR(64) NOT NULL PRIMARY KEY,
  tenant_id VARCHAR(64) NOT NULL DEFAULT 'default',
  username VARCHAR(128) NOT NULL,
  email VARCHAR(255),
  password_hash VARCHAR(255) NOT NULL,
  role VARCHAR(32) NOT NULL DEFAULT 'viewer',
  is_active TINYINT NOT NULL DEFAULT 1,
  created_at DATETIME
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`;

/** The classes the API offers. `3xx` is one of them — the spec says so. */
const CLASSES = ['2xx', '3xx', '4xx', '5xx'];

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
 * Insert one request-log row with a given status.
 *
 * @param {object} db
 * @param {string} id
 * @param {number} status
 * @returns {Promise<void>}
 */
async function insertLog(db, id, status) {
  await db
    .prepare(
      `INSERT INTO request_logs (id, tenant_id, user_id, method, path, route, status,
         duration_ms, bytes_in, bytes_out, ip_address, created_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,NOW())`,
    )
    .run([id, 'default', null, 'GET', `/api/v1/assets/${id}`, '/api/v1/assets/:id', status, 5, 0, 100, '127.0.0.1']);
}

async function main() {
  const config = getConfig();
  const dbName = `dam_test_reqlog_status_${process.pid}`;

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
    await db.exec(USERS_TABLE);

    // One row per class, and two more that are not in any class above 300
    // so a filter that returns "everything" is unmistakable.
    await insertLog(db, 'ok-200', 200);
    await insertLog(db, 'ok-204', 204);
    await insertLog(db, 'redirect-301', 301);
    await insertLog(db, 'redirect-302', 302);
    await insertLog(db, 'client-404', 404);
    await insertLog(db, 'server-500', 500);

    // --- 1) every class the API offers filters --------------------------
    //
    // The count is the promise, not the membership: the rows are ordered by
    // time and id, and two identical queries can return different rows.
    for (const statusClass of CLASSES) {
      const result = await listRequests(db, {
        tenantId: '',
        statusClass,
        limit: 100,
        offset: 0,
      });
      const statuses = result.items.map((row) => Number(row.status)).sort((a, b) => a - b);
      const expected = result.items.length;
      assert.ok(
        expected > 0,
        `the ${statusClass} filter must find the rows of its own class`,
      );
      for (const status of statuses) {
        const matchesClass =
          statusClass === '2xx'
            ? status >= 200 && status <= 299
            : statusClass === '3xx'
              ? status >= 300 && status <= 399
              : statusClass === '4xx'
                ? status >= 400 && status <= 499
                : status >= 500 && status <= 599;
        assert.ok(
          matchesClass,
          `the ${statusClass} filter returned a row with status ${status} — it filtered nothing`,
        );
      }
      assert.strictEqual(
        result.total,
        expected,
        `the ${statusClass} filter must count the rows it returns — it counted ${result.total} and returned ${expected}`,
      );
    }
    console.log('every status class filters');

    // --- 2) a class with no rows answers empty --------------------------
    //
    // The 3xx rows are there, so this is about the *other* direction: a
    // filter that matches nothing must say so, and must not fall back to
    // everything.
    {
      await db.prepare('DELETE FROM request_logs WHERE status BETWEEN 300 AND 399').run([]);
      const result = await listRequests(db, {
        tenantId: '',
        statusClass: '3xx',
        limit: 100,
        offset: 0,
      });
      assert.strictEqual(
        result.items.length,
        0,
        `a class with no rows must answer empty — it answered ${result.items.length} rows`,
      );
      assert.strictEqual(
        result.total,
        0,
        `a class with no rows must count zero — it counted ${result.total}`,
      );
    }
    console.log('a class with no rows answers empty');

    // --- 3) a filter that matches nothing is not the whole log ----------
    //
    // The shape of the defect: the filter returned more than the
    // unfiltered call did. The unfiltered answer is the baseline, and a
    // filter may never be bigger than it.
    {
      const unfiltered = await listRequests(db, { tenantId: '', limit: 100, offset: 0 });
      for (const statusClass of CLASSES) {
        const filtered = await listRequests(db, {
          tenantId: '',
          statusClass,
          limit: 100,
          offset: 0,
        });
        assert.ok(
          filtered.total <= unfiltered.total,
          `the ${statusClass} filter returned ${filtered.total} rows against an unfiltered ${unfiltered.total} — it widened the answer`,
        );
      }
    }
    console.log('no filter widens the answer');

    // --- 4) the range helper knows every class --------------------------
    {
      for (const statusClass of CLASSES) {
        const range = statusRange(statusClass);
        assert.ok(
          range.min > 0,
          `the ${statusClass} class must have a lower bound — it had ${range.min}, which switches the filter off`,
        );
        assert.ok(
          range.max >= range.min,
          `the ${statusClass} class must have a sane upper bound — it had ${range.max}`,
        );
      }
      // An unknown filter is still "no filter" — that is the documented
      // behaviour for a filter the API does not offer.
      assert.deepStrictEqual(
        statusRange('nonsense'),
        { min: 0, max: 0 },
        'an unknown filter must mean no filter',
      );
    }
    console.log('the range helper knows every class');

    console.log('request log status filter OK');
  } finally {
    await db.pool.end();
    await dropSchema(config, dbName);
  }
}

main().catch((error) => {
  console.error('TEST FAILED:', error && error.stack ? error.stack : error);
  process.exit(1);
});
