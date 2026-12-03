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
  { method: 'POST', path: '/api/v1/webhooks', body: { name: 'role-probe-hook', url: 'https://example.test/hook' } },
  { method: 'POST', path: '/api/v1/upload/init', body: { filename: 'role-probe.bin', file_size: 4 } },
  // Applying for a credential is deliberately not here: every signed-in
  // account may ask for one. The gate is the administrator's approval, not
  // the application. That is true of **both** credential families —
  // `/mcp/tokens` and `/api-keys` — and both are asserted separately below:
  // the application succeeds, it is pending, and it carries no clear secret.
];

/**
 * The routes that throw things away — the ones that belong to the tenant
 * administrator.
 */
const DELETE_ROUTES = [
  { method: 'DELETE', path: '/api/v1/assets/role-probe-missing' },
  { method: 'DELETE', path: '/api/v1/tags/role-probe-missing' },
  { method: 'DELETE', path: '/api/v1/categories/role-probe-missing' },
  // `DELETE /api-keys/:id` is deliberately not here. The door opens at login
  // (`authRequired`), because **a member may delete their own key** — the
  // gate is ownership, not role. A probe id nobody owns therefore answers 404
  // before the ownership check ever runs, which is why this entry used to fail
  // with `404 !== 403`. The real rule is asserted below: a member cannot
  // delete a key that belongs to somebody else.
  //
  // Revoking an MCP token is not on this list either: a token belongs to the
  // account that issued it, and its owner may cut it off.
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

        // Applying for a credential is not a write: the platform
        // administrator's approval is the gate. A viewer may apply, but the
        // answer is a pending application with no clear token.
        const applied = await rawRequest(ctx.origin, 'POST', '/api/v1/mcp/tokens', {
          headers: { Authorization: `Bearer ${token}` },
          body: { name: 'contract-role-viewer-mcp' },
        });
        assert.equal(applied.status, 201, `a viewer must be able to apply for a token — ${applied.status}`);
        assert.equal(applied.body.status, 'pending', 'a new application must be pending');
        assert.ok(!('token' in applied.body), 'an application must not carry a clear token');

        // The API-key family says the same thing in the same words: a viewer
        // may apply, the answer is a pending application, and no clear key
        // comes back. `202` rather than the MCP family's `201` — this route
        // distinguishes "filed an application" from "minted a key".
        //
        // This assertion used to be missing: `POST /api/v1/api-keys` sat in
        // `WRITE_ROUTES` above and was expected to answer 403, which is what
        // the route did before applications existed. The MCP family was
        // updated when the behaviour changed and this one was not, so the
        // whole suite went red on a guardrail nobody had broken.
        const keyApplied = await rawRequest(ctx.origin, 'POST', '/api/v1/api-keys', {
          headers: { Authorization: `Bearer ${token}` },
          body: { name: 'contract-role-viewer-key' },
        });
        assert.equal(keyApplied.status, 202, `a viewer must be able to apply for a key — ${keyApplied.status}`);
        assert.equal(keyApplied.body.status, 'pending', 'a new application must be pending');
        assert.ok(!('key' in keyApplied.body), 'an application must not carry a clear key');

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

        // A key is its owner's credential, so `DELETE /api-keys/:id` opens at
        // login and **ownership** is the gate. The rule worth guarding is
        // therefore "a member cannot delete somebody else's key" — not "a
        // viewer cannot delete anything", which is what the probe id on
        // `DELETE_ROUTES` used to assert and what the route never promised.
        const owner = await signInAs(ctx, 'contract-role-key-owner', 'editor');
        const minted = await rawRequest(ctx.origin, 'POST', '/api/v1/api-keys', {
          headers: { Authorization: `Bearer ${owner}` },
          body: { name: 'contract-role-owner-key' },
        });
        assert.equal(minted.status, 201, `an editor must be able to mint a key — it answered ${minted.status}`);
        const stolen = await rawRequest(ctx.origin, 'DELETE', `/api/v1/api-keys/${minted.body.id}`, {
          headers: { Authorization: `Bearer ${token}` },
        });
        assert.equal(
          stolen.status,
          403,
          `a viewer must not be able to delete another account's key — it answered ${stolen.status}`,
        );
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

        // An editor owns the application it submits, so it must be able to
        // revoke it without an administrator — no approval or reveal needed.
        // The route opens at login; the ownership check lives in
        // `revokeMcpToken`. The application carries an id but no clear token.
        const issued = await rawRequest(ctx.origin, 'POST', '/api/v1/mcp/tokens', {
          headers: { Authorization: `Bearer ${token}` },
          body: { name: 'contract-role-editor-token' },
        });
        assert.equal(issued.status, 201, `an editor must be able to apply for its own token — ${issued.status}`);
        assert.ok(issued.body.id, 'the application must carry an id');
        assert.ok(!('token' in issued.body), 'the application must not carry a clear token');
        const revoked = await rawRequest(ctx.origin, 'DELETE', `/api/v1/mcp/tokens/${issued.body.id}`, {
          headers: { Authorization: `Bearer ${token}` },
        });
        assert.equal(revoked.status, 204, `an editor must be able to revoke its own token — ${revoked.status}`);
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
