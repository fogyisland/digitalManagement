'use strict';

/**
 * Removing a person removes their credentials.
 *
 * A disabled account whose API key still works is a door left open behind the
 * person. The revocation touches three tables and the session registry; each
 * one has to be told, and the answer has to say how many rows it stopped.
 */

const assert = require('node:assert/strict');

const authPath = require.resolve('../../src/server/lib/auth');
const sessions = [];
require.cache[authPath] = {
  id: authPath,
  filename: authPath,
  loaded: true,
  exports: {
    revokeUserSessions: async (_db, userId, tenantId) => {
      sessions.push({ userId, tenantId });
    },
  },
};
delete require.cache[require.resolve('../../src/server/lib/credential-revocation')];
const { revokePersonalCredentials } = require('../../src/server/lib/credential-revocation');

function fakeDb(perTable) {
  const updates = [];
  return {
    updates,
    prepare(sql) {
      return {
        run(...params) {
          updates.push({ sql, params });
          const table = /UPDATE (\w+)/.exec(sql)[1];
          return { affectedRows: perTable[table] ?? 0 };
        },
      };
    },
  };
}

async function main() {
  sessions.length = 0;
  const db = fakeDb({ api_keys: 2, mcp_tokens: 1, webhook_endpoints: 3 });

  const result = await revokePersonalCredentials(db, 'tenant-1', 42);

  // Every access-layer table is updated for this person and this tenant only.
  assert.deepEqual(Object.keys(result).sort(), ['api_keys', 'mcp_tokens', 'webhook_endpoints']);
  assert.equal(result.api_keys, 2);
  assert.equal(result.webhook_endpoints, 3);
  assert.equal(db.updates.length, 3);
  for (const update of db.updates) {
    assert.match(update.sql, /SET is_active = 0/);
    assert.match(update.sql, /tenant_id = \? AND user_id = \?/);
    assert.deepEqual(update.params, ['tenant-1', 42]);
  }

  // The session registry is told as well: a live JWT would outlive the person.
  assert.deepEqual(sessions, [{ userId: 42, tenantId: 'tenant-1' }]);

  // No user id means nothing to revoke — and no query is run against every
  // row in the table.
  const empty = fakeDb({});
  assert.deepEqual(await revokePersonalCredentials(empty, 'tenant-1', null), {});
  assert.equal(empty.updates.length, 0);

  console.log('credential revocation OK — every personal credential and session stops together');
}

main().catch((error) => {
  console.error('TEST FAILED:', error && error.stack ? error.stack : error);
  process.exitCode = 1;
});
