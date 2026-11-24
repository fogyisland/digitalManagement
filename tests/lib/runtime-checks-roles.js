/**
 * Runtime contract checks — who may write.
 *
 * Part of the front↔back guard's runtime half; `tests/lib/runtime-checks.js`
 * owns the runner and the ordering rules.
 *
 * ## What these checks are about
 *
 * The instance has three roles below the platform layer, and they mean
 * something:
 *
 *   - `viewer`  — reads
 *   - `editor`  — reads and writes
 *   - `admin`   — reads, writes and deletes
 *
 * That model was already spoken in three places: the interface's
 * `canWrite()`, the MCP tool set (a viewer's token does not even register
 * the delete tool) and the API key scopes (`delete` needs the admin level).
 * The HTTP write routes were the one place it was never applied — every one
 * of them took `authRequired(db)`, which asks "is this a signed-in account"
 * and nothing else.
 *
 * So a `viewer` holding a perfectly ordinary session token could upload an
 * asset, change one, delete one, mint an API key and create a webhook. The
 * interface hides those buttons; the server did not refuse them.
 *
 * These checks ask the server directly, with each role's own token, and
 * expect the answer the model promises.
 */

import assert from 'node:assert/strict';
import { queryTestDb, rawRequest } from './runtime.js';

/**
 * @typedef {import('./runtime-checks.js').RuntimeCheck} RuntimeCheck
 */

/** The password every account this file creates signs in with. */
const ACCOUNT_PASSWORD = 'Contract@789';

/**
 * The write routes a `viewer` may not reach.
 *
 * Every one of them changes something. They are listed here so that a route
 * that is added later has somebody to add it to — a list that nobody keeps
 * up to date protects nothing, and that is what the static guard
 * (`tests/lib/write-role-gate.js`) is for.
 */
const WRITE_ROUTES = [
  { method: 'POST', path: '/api/v1/tags', body: { name: 'role-probe-tag' } },
  { method: 'POST', path: '/api/v1/categories', body: { name: 'role-probe-category' } },
  { method: 'POST', path: '/api/v1/api-keys', body: { name: 'role-probe-key' } },
  { method: 'POST', path: '/api/v1/webhooks', body: { name: 'role-probe-hook', url: 'https://example.test/hook' } },
  { method: 'POST', path: '/api/v1/upload/init', body: { filename: 'role-probe.bin', file_size: 4 } },
  // Signing a credential is a write. A viewer that may mint an API key
  // could sign itself one, and the key's scopes would be the account's own
  // — so the key would be as strong as the viewer is, which is not what
  // "viewer" means.
  { method: 'POST', path: '/api/v1/mcp/tokens', body: { name: 'role-probe-mcp' } },
];

/**
 * The routes that throw things away — the ones that belong to the tenant
 * administrator.
 */
const DELETE_ROUTES = [
  { method: 'DELETE', path: '/api/v1/assets/role-probe-missing' },
  { method: 'DELETE', path: '/api/v1/tags/role-probe-missing' },
  { method: 'DELETE', path: '/api/v1/categories/role-probe-missing' },
  { method: 'DELETE', path: '/api/v1/api-keys/role-probe-missing' },
  { method: 'DELETE', path: '/api/v1/mcp/tokens/role-probe-missing' },
];

/**
 * The accounts this file creates.
 *
 * They are recorded as they are made so that the run can take them away
 * again: an account left behind would make the **next** run fail on a
 * duplicate username, which turns a passing suite into a failing one for
 * no reason at all.
 */
const CREATED_ACCOUNTS = [];

/**
 * Remove every account this file created.
 *
 * The rows go straight out of the schema rather than through the API: the
 * administrator's own delete route is one of the doors these checks are
 * probing, and leaning on it would make the cleanup depend on the thing
 * being tested.
 *
 * @param {object} ctx
 * @returns {Promise<void>}
 */
async function removeCreatedAccounts(ctx) {
  if (CREATED_ACCOUNTS.length === 0) return;
  const usernames = CREATED_ACCOUNTS.slice();
  CREATED_ACCOUNTS.length = 0;
  await queryTestDb(
    ctx.dbName,
    'DELETE FROM users WHERE username IN (?)',
    [usernames],
  );
}

/**
 * Create an account with a role, and sign in as it.
 *
 * The account is created through the tenant administrator's own API — the
 * instance refuses a role it does not offer, and `viewer` is the role a new
 * account gets when nobody says otherwise.
 *
 * @param {object} ctx
 * @param {string} username
 * @param {string} role
 * @returns {Promise<string>} the access token
 */
async function signInAs(ctx, username, role) {
  await ctx.usersApi.create({
    username,
    password: ACCOUNT_PASSWORD,
    email: `${username}@contract.test`,
    display_name: username,
    role,
  });
  CREATED_ACCOUNTS.push(username);
  const login = await rawRequest(ctx.origin, 'POST', '/api/v1/auth/login', {
    body: { username, password: ACCOUNT_PASSWORD },
  });
  assert.equal(login.status, 200, `the ${role} account must be able to sign in`);
  return login.body.access_token;
}

/**
 * Ask a route what it answers to a given token.
 *
 * @param {object} ctx
 * @param {string} token
 * @param {{method: string, path: string, body?: object}} route
 * @returns {Promise<number>} the status code
 */
async function statusOf(ctx, token, route) {
  const answer = await rawRequest(ctx.origin, route.method, route.path, {
    headers: { Authorization: `Bearer ${token}` },
    body: route.body,
  });
  return answer.status;
}

/** @type {RuntimeCheck[]} */
export const roleChecks = [
  {
    name: 'a viewer reads, and writes nothing',
    async run(ctx) {
      try {
        const token = await signInAs(ctx, 'contract-role-viewer', 'viewer');

        // The reads still work — the role narrows what may be changed, not
        // what may be seen.
        const read = await rawRequest(ctx.origin, 'GET', '/api/v1/tags', {
          headers: { Authorization: `Bearer ${token}` },
        });
        assert.equal(read.status, 200, 'a viewer must still be able to read');

        for (const route of WRITE_ROUTES) {
          const status = await statusOf(ctx, token, route);
          assert.equal(
            status,
            403,
            `a viewer must not be able to ${route.method} ${route.path} — it answered ${status}`,
          );
        }

        for (const route of DELETE_ROUTES) {
          const status = await statusOf(ctx, token, route);
          assert.equal(
            status,
            403,
            `a viewer must not be able to ${route.method} ${route.path} — it answered ${status}`,
          );
        }
      } finally {
        await removeCreatedAccounts(ctx);
      }
    },
  },

  {
    name: 'an editor writes, and deletes nothing',
    async run(ctx) {
      try {
        const token = await signInAs(ctx, 'contract-role-editor', 'editor');

        // Writing is what an editor is for.
        const created = await rawRequest(ctx.origin, 'POST', '/api/v1/tags', {
          headers: { Authorization: `Bearer ${token}` },
          body: { name: 'contract-role-editor-tag' },
        });
        assert.equal(created.status, 201, `an editor must be able to create a tag — it answered ${created.status}`);

        // But the trash is the administrator's, on both doors: the MCP tool
        // set gives an editor no delete tool at all, so the HTTP door must
        // not be wider than the other one.
        for (const route of DELETE_ROUTES) {
          const status = await statusOf(ctx, token, route);
          assert.equal(
            status,
            403,
            `an editor must not be able to ${route.method} ${route.path} — it answered ${status}`,
          );
        }

        const restore = await rawRequest(ctx.origin, 'POST', '/api/v1/assets/role-probe-missing/restore', {
          headers: { Authorization: `Bearer ${token}` },
        });
        assert.equal(restore.status, 403, 'an editor must not be able to restore from the trash');
      } finally {
        await removeCreatedAccounts(ctx);
      }
    },
  },

  {
    name: 'an administrator writes and deletes',
    async run(ctx) {
      try {
        const token = await signInAs(ctx, 'contract-role-admin', 'admin');

        const created = await rawRequest(ctx.origin, 'POST', '/api/v1/tags', {
          headers: { Authorization: `Bearer ${token}` },
          body: { name: 'contract-role-admin-tag' },
        });
        assert.equal(created.status, 201, `an administrator must be able to create a tag — it answered ${created.status}`);
        const tagId = created.body && created.body.id;
        assert.ok(tagId, 'the created tag must carry its id');

        const removed = await rawRequest(ctx.origin, 'DELETE', `/api/v1/tags/${tagId}`, {
          headers: { Authorization: `Bearer ${token}` },
        });
        assert.equal(removed.status, 204, `an administrator must be able to delete a tag — it answered ${removed.status}`);
      } finally {
        await removeCreatedAccounts(ctx);
      }
    },
  },

  {
    name: 'the accounts these checks made are gone again',
    async run(ctx) {
      // A leftover account is not a cosmetic problem: the next run creates
      // the same usernames, and a duplicate is a failure with no cause in
      // the code under test. So the cleanup is asserted, not assumed.
      const leftovers = await queryTestDb(
        ctx.dbName,
        "SELECT username FROM users WHERE username LIKE 'contract-role-%'",
      );
      assert.deepEqual(
        leftovers,
        [],
        `these accounts survived the run and would break the next one: ${leftovers
          .map((row) => row.username)
          .join(', ')}`,
      );
    },
  },
];
