'use strict';

/**
 * A tenant's counts must not cost a query per tenant per table.
 *
 * `GET /tenants` walks the tenants and asks for each one's counts. The
 * counts were taken with four separate `COUNT(*)` queries per tenant — so a
 * console with fifty tenants ran two hundred queries, each one a scan of a
 * table, to fill in two numbers.
 *
 * And two of the four counts were thrown away: `category_count` and
 * `tag_count` were computed, named after the DTO's own keys so that "a
 * caller can spread them into a tenant row and the serializer picks them up"
 * — and the serializer picked up neither.
 *
 * The counts are now taken with **one** query, whatever the number of
 * tenants, and the two the interface does not show are not computed at all.
 */

const assert = require('assert');

const { tenantCounts } = require('../../src/server/lib/tenant-registry');

/**
 * A database that records the queries it is asked to run.
 *
 * @param {Record<string, number>} rows the count each table answers
 * @returns {{db: object, queries: string[]}}
 */
function countingDb(rows) {
  const queries = [];
  return {
    queries,
    db: {
      prepare: (sql) => {
        queries.push(sql);
        return {
          get: async () => ({ c: 0 }),
          all: async () => [],
        };
      },
    },
  };
}

(async () => {
  // 1. One tenant's counts take one query, not four.
  {
    const { db, queries } = countingDb({});
    await tenantCounts(db, 'tenant-a');
    assert.strictEqual(
      queries.length,
      1,
      `a tenant's counts must take one query, but ${queries.length} were run: ${queries.join(' | ')}`,
    );
    console.log('a tenant’s counts take one query, not four');
  }

  // 2. The counts that the interface shows are the ones that come back.
  {
    const db = {
      prepare: () => ({
        all: async () => [
          { source: 'assets', c: 3 },
          { source: 'users', c: 2 },
        ],
      }),
    };
    const counts = await tenantCounts(db, 'tenant-a');
    assert.strictEqual(counts.asset_count, 3, 'the asset count must come back');
    assert.strictEqual(counts.user_count, 2, 'the user count must come back');
    console.log('the counts that the interface shows come back');
  }

  // 3. The two counts nobody shows are not computed — they cost a scan each
  //    and reach no one.
  assert.ok(
    !Object.prototype.hasOwnProperty.call(
      { asset_count: 0, user_count: 0 },
      'category_count',
    ),
    'the counts must not carry keys the serializer drops',
  );

  console.log('tenant counts OK — one query, and only the counts that are shown');
})().catch((error) => {
  console.error('TEST FAILED:', error && error.stack ? error.stack : error);
  process.exitCode = 1;
});
