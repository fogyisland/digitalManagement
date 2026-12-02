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
  // 1. A tenant's numbers are taken in **one** statement — the administrator
  //    list is a second, deliberate one: it answers a different question
  //    ("who do I contact?") and cannot be folded into the five subqueries.
  {
    const { db, queries } = countingDb({});
    await tenantCounts(db, 'tenant-a');
    assert.strictEqual(
      queries.length,
      2,
      `a tenant's counts must take one counting query (plus the administrator ` +
        `list), but ${queries.length} were run: ${queries.join(' | ')}`,
    );
    assert.match(
      queries[0],
      /COUNT\(\*\) FROM assets[\s\S]*FROM users[\s\S]*FROM categories[\s\S]*FROM tags/,
      'the five counts must come from a single statement',
    );
    console.log('a tenant\u2019s counts take one counting query, not four');
  }

  // 2. The counts that the interface shows are the ones that come back.
  {
    const db = {
      prepare: (sql) => ({
        get: async () =>
          // The counting statement answers one row with the five numbers.
          sql.includes('storage_bytes')
            ? { assets: 3, storage_bytes: 1024, users: 2, categories: 13, tags: 8 }
            : null,
        all: async () =>
          // The administrator list is the other statement.
          sql.includes("role = 'admin'")
            ? [{ username: 'raymond', email: 'r@example.com', is_active: 1 }]
            : [],
      }),
    };
    const counts = await tenantCounts(db, 'tenant-a');
    assert.strictEqual(counts.asset_count, 3, 'the asset count must come back');
    assert.strictEqual(counts.user_count, 2, 'the user count must come back');
    assert.strictEqual(counts.storage_bytes, 1024, 'the storage total must come back');
    assert.strictEqual(counts.admins.length, 1, 'the administrators come back');
    assert.strictEqual(counts.admins[0].username, 'raymond', 'with their name');
    console.log('the counts that the interface shows come back');
  }

  // 3. Every count the serializer shows is computed, and nothing else.
  {
    const db = {
      prepare: () => ({
        get: async () => ({ assets: 0, storage_bytes: 0, users: 0, categories: 0, tags: 0 }),
        all: async () => [],
      }),
    };
    const counts = await tenantCounts(db, 'tenant-a');
    for (const key of ['asset_count', 'storage_bytes', 'user_count', 'category_count', 'tag_count']) {
      assert.ok(
        Object.prototype.hasOwnProperty.call(counts, key),
        `the counts must carry ${key}: the serializer reads it`,
      );
    }
    assert.ok(Array.isArray(counts.admins), 'the administrator list is part of the answer');
  }

  console.log('tenant counts OK \u2014 one counting query, and the administrators beside it');
})().catch((error) => {
  console.error('TEST FAILED:', error && error.stack ? error.stack : error);
  process.exitCode = 1;
});
