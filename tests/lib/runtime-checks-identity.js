/**
 * Runtime contract checks — identity and catalogue.
 *
 * Part of the front↔back guard's runtime half; `tests/lib/runtime-checks.js`
 * owns the runner and the ordering rules.
 *
 * These checks cover the session entry points and the catalogue endpoints:
 * login, the bearer token, the canonical list envelope, and the create /
 * update / delete cycle of users, tags and categories.
 *
 * Negative cases go through `rawRequest` rather than the axios instance: a
 * rejected axios call triggers the client's 401 handler, which clears the
 * stored tokens and would break every check after it.
 */

import assert from 'node:assert/strict';
import { rawRequest } from './runtime.js';

/** The account the backend seeds on first boot. */
export const ADMIN_USERNAME = 'admin';
export const ADMIN_PASSWORD = 'Admin@123456';

/**
 * @typedef {import('./runtime-checks.js').RuntimeCheck} RuntimeCheck
 */

/** @type {RuntimeCheck[]} */
export const identityChecks = [
  {
    name: 'the setup wizard reports an initialized instance and refuses a bad connection',
    async run(ctx) {
      // This backend was booted with a complete configuration (the contract
      // run points it at a throw-away schema and writes a secret), so the
      // wizard must have closed its steps — but its status stays reachable,
      // which is what the frontend uses to decide where to send the browser.
      const status = await rawRequest(ctx.origin, 'GET', '/api/init/status');
      assert.equal(status.status, 200, '/api/init/status must answer 200');
      assert.equal(status.body.initialized, true,
        'a backend booted with a configuration must report itself initialized');
      assert.deepEqual(status.body.steps, { database: true, admin: true, seed: true },
        'every wizard step must report itself as done');

      // A finished instance closes the wizard: the steps answer 404 even with
      // the right token, so a stranger cannot re-run the setup.
      const closed = await rawRequest(ctx.origin, 'POST', '/api/init/seed', {
        headers: { 'X-Init-Token': 'anything' },
      });
      assert.equal(closed.status, 404, 'a finished instance must close the wizard');

      // And the token gate is real: a database step without the token is
      // refused before it can write anything. The backend still has its
      // wizard closed, so the 404 comes first — an uninitialized instance is
      // the one that tests the 403, and that is `tests/backend/init.test.js`.
      const unauthenticated = await rawRequest(ctx.origin, 'POST', '/api/init/database', {
        body: { host: '127.0.0.1', port: 1, user: 'nobody', password: 'x', database: 'nope' },
      });
      assert.ok(
        unauthenticated.status === 404 || unauthenticated.status === 403,
        `a wizard step must be closed or guard its token, got ${unauthenticated.status}`,
      );
    },
  },
  {
    name: 'login issues a token pair and echoes the profile',
    async run(ctx) {
      const login = await ctx.authApi.login(ADMIN_USERNAME, ADMIN_PASSWORD);
      assert.ok(typeof login.access_token === 'string' && login.access_token.length > 0,
        'login must return an access token');
      assert.ok(typeof login.refresh_token === 'string' && login.refresh_token.length > 0,
        'login must return a refresh token');
      assert.equal(login.token_type, 'bearer');
      assert.equal(login.user.username, ADMIN_USERNAME);
      assert.equal(login.user.role, 'admin');
      ctx.client.setToken(login.access_token);
      ctx.client.setRefreshToken(login.refresh_token);
      ctx.state.login = login;
    },
  },

  {
    name: 'GET /auth/me sees the bearer token',
    async run(ctx) {
      const me = await ctx.client.apiGet('/auth/me');
      assert.equal(me.username, ADMIN_USERNAME);
      assert.equal(me.role, 'admin');
      assert.equal(me.status, 'active');
      // The seeded administrator administers its own tenant, and is not the
      // platform administrator.
      assert.equal(me.is_tenant_admin, true);
      assert.equal(me.is_platform_admin, false);
    },
  },

  {
    name: 'a wrong password is rejected with 401',
    async run(ctx) {
      const result = await rawRequest(ctx.origin, 'POST', '/api/v1/auth/login', {
        body: { username: ADMIN_USERNAME, password: 'definitely-not-the-password' },
      });
      assert.equal(result.status, 401);
      assert.equal(result.body.detail, 'Invalid credentials');
    },
  },

  {
    name: 'the login door locks after repeated failures and says why',
    async run(ctx) {
      // A name that belongs to nobody. The counter is per account, so a
      // name nobody holds cannot disturb the seeded administrator — which
      // is exactly what makes it safe for a check to hammer.
      const username = 'contract-throttle-target';
      const body = { username, password: 'definitely-not-the-password' };

      // The first failures are ordinary rejections.
      const first = await rawRequest(ctx.origin, 'POST', '/api/v1/auth/login', { body });
      assert.equal(first.status, 401, 'a wrong password is a 401');

      // Keep trying until the door locks. The number of attempts it takes
      // is the limit; the check does not hard-code it, because the limit is
      // a configuration, not a contract.
      let locked = null;
      for (let attempt = 0; attempt < 8 && !locked; attempt += 1) {
        const result = await rawRequest(ctx.origin, 'POST', '/api/v1/auth/login', { body });
        if (result.status === 429) locked = result;
      }

      assert.ok(locked, 'the login door never locked — a public door with no speed limit');
      assert.match(
        String(locked.body.detail || ''),
        /too many failed sign-in attempts/i,
        'the lockout has to say why, and how long it lasts',
      );

      // And the locked door stays locked for the **right password** too.
      //
      // The account this check hammers belongs to nobody, so there is no
      // right password for it — checking with the wrong one would prove
      // nothing. The point of the lock is that it stops the *successful*
      // sign-in too: a throttle that only refuses wrong passwords is not a
      // throttle, it is a counter.
      //
      // So a real account is locked instead.
      const realUsername = 'contract-throttle-locked';
      const realPassword = 'Contract@123456';
      const realAccount = await ctx.usersApi.create({
        username: realUsername,
        password: realPassword,
        email: 'contract-throttle-locked@example.test',
        display_name: 'Contract Throttle Locked',
        role: 'editor',
      });

      try {
        const wrong = { username: realUsername, password: 'wrong' };
        let lockedReal = null;
        for (let attempt = 0; attempt < 8 && !lockedReal; attempt += 1) {
          const result = await rawRequest(ctx.origin, 'POST', '/api/v1/auth/login', { body: wrong });
          if (result.status === 429) lockedReal = result;
        }
        assert.ok(lockedReal, 'the real account did not lock either');

        const withTheRightPassword = await rawRequest(ctx.origin, 'POST', '/api/v1/auth/login', {
          body: { username: realUsername, password: realPassword },
        });
        assert.equal(
          withTheRightPassword.status,
          429,
          'the locked door must stay locked for the right password — a throttle that only ' +
            'refuses wrong passwords is a counter, not a lock',
        );
      } finally {
        await ctx.usersApi.remove(realAccount.id);
      }

      // The seeded administrator is untouched: the counter is per account,
      // so hammering one name does not lock another one out.
      const admin = await rawRequest(ctx.origin, 'POST', '/api/v1/auth/login', {
        body: { username: ADMIN_USERNAME, password: ADMIN_PASSWORD },
      });
      assert.equal(admin.status, 200, 'one account being locked must not lock another one');
    },
  },

  {
    name: 'a successful sign-in clears the failure count',
    async run(ctx) {
      // A real account, so the sign-in can actually succeed.
      const username = 'contract-throttle-clear';
      const password = 'Contract@123456';
      const created = await ctx.usersApi.create({
        username,
        password,
        email: 'contract-throttle@example.test',
        display_name: 'Contract Throttle',
        role: 'editor',
      });

      try {
        // Fail **once**. The counter's limit is a configuration (the
        // contract run sets it low so this check stays cheap), and one
        // failure is the only number that is under *any* limit — so the
        // sign-in below is still allowed through.
        const failed = await rawRequest(ctx.origin, 'POST', '/api/v1/auth/login', {
          body: { username, password: 'wrong' },
        });
        assert.equal(failed.status, 401, 'a wrong password is a 401');

        // The right password clears the counter.
        const signIn = await rawRequest(ctx.origin, 'POST', '/api/v1/auth/login', {
          body: { username, password },
        });
        assert.equal(signIn.status, 200, 'the right password signs in');

        // The counter starts again from zero: the failure that came
        // **before** the success must not count against the next one.
        // Without the clear, the second failure would reach the limit and
        // the one after it would be locked out — so a person who finally
        // got their password right would be shut out by their own earlier
        // mistake.
        const again = await rawRequest(ctx.origin, 'POST', '/api/v1/auth/login', {
          body: { username, password: 'wrong' },
        });
        assert.equal(
          again.status,
          401,
          'after a successful sign-in the counter starts again — otherwise the person who ' +
            'finally got the password right would be locked out by their own earlier failures',
        );
      } finally {
        await ctx.usersApi.remove(created.id);
      }
    },
  },

  {
    name: 'a name tried without a tenant counts against the tenant it lives in',
    async run(ctx) {
      // A real account, so there is a tenant it lives in.
      const username = 'contract-throttle-unscoped';
      const password = 'Contract@123456';
      const created = await ctx.usersApi.create({
        username,
        password,
        email: 'contract-throttle-unscoped@example.test',
        display_name: 'Contract Throttle Unscoped',
        role: 'editor',
      });

      try {
        // The request names **no** tenant. The door has to resolve where
        // the name actually lives and count the failure against that
        // tenant — otherwise the counter sits in a bucket the legitimate
        // sign-in (which goes through the tenant picker) never touches,
        // and the speed limit has a second door next to it.
        const failures = [];
        for (let attempt = 0; attempt < 8; attempt += 1) {
          const result = await rawRequest(ctx.origin, 'POST', '/api/v1/auth/login', {
            body: { username, password: 'wrong' },
          });
          failures.push(result.status);
          if (result.status === 429) break;
        }

        assert.ok(
          failures.includes(429),
          `a name tried without a tenant never locked the door — counts were ${failures.join(',')}`,
        );

        // And the tenant-scoped request — the one the legitimate user makes
        // through the tenant picker — must meet the same locked door. If it
        // does not, the unscoped flood is counting somewhere else.
        const tenant = created.tenant_id;
        if (tenant) {
          const scoped = await rawRequest(ctx.origin, 'POST', '/api/v1/auth/login', {
            body: { username, password: 'wrong', tenant },
          });
          assert.equal(
            scoped.status,
            429,
            'the tenant-scoped door must be the same door — a flood that drops the tenant ' +
              'field must not be counted apart from the account it belongs to',
          );
        }
      } finally {
        await ctx.usersApi.remove(created.id);
      }
    },
  },

  {
    name: 'every list endpoint answers the canonical envelope',
    async run(ctx) {
      const assets = await ctx.client.apiGet('/assets');
      assert.ok(Array.isArray(assets.items), '/assets must return an items array');
      assert.equal(typeof assets.total, 'number');
      assert.equal(typeof assets.page, 'number');
      assert.equal(typeof assets.page_size, 'number');
      assert.equal(typeof assets.total_pages, 'number');

      assert.ok(Array.isArray(await ctx.client.apiGet('/categories')));
      assert.ok(Array.isArray(await ctx.client.apiGet('/tags')));
      assert.ok(Array.isArray(await ctx.client.apiGet('/api-keys')));
      assert.ok(Array.isArray(await ctx.client.apiGet('/webhooks')));

      const users = await ctx.client.apiGet('/users');
      assert.ok(Array.isArray(users.items), '/users must return an items array');
      assert.equal(users.items.some((user) => user.username === ADMIN_USERNAME), true);

      const stats = await ctx.client.apiGet('/stats');
      assert.equal(typeof stats.total, 'number');
      assert.equal(typeof stats.total_size, 'number');
      assert.ok(Array.isArray(stats.recent));

      const dashboard = await ctx.client.apiGet('/stats/dashboard');
      assert.equal(typeof dashboard.summary.total_assets, 'number');
      assert.ok(Array.isArray(dashboard.upload_trend));
      assert.ok(Array.isArray(dashboard.recent_assets));
    },
  },

  {
    name: 'the user endpoints create, update, reset the password and delete',
    async run(ctx) {
      const username = 'contract-user';
      const created = await ctx.usersApi.create({
        username,
        password: 'Contract@123',
        email: 'contract@example.test',
        display_name: 'Contract User',
        role: 'editor',
      });
      assert.equal(created.username, username);
      assert.equal(created.role, 'editor');
      assert.equal(created.status, 'active');
      assert.equal(created.is_tenant_admin, false);
      assert.equal(created.is_platform_admin, false);

      const page = await ctx.usersApi.list({ keyword: username });
      assert.equal(page.items.length, 1, 'the keyword filter must find exactly one user');
      assert.equal(page.items[0].id, created.id);

      const updated = await ctx.usersApi.update(created.id, { display_name: 'Renamed Contract User' });
      assert.equal(updated.display_name, 'Renamed Contract User');
      assert.equal(updated.role, 'editor', 'an update must not change the role implicitly');

      await ctx.usersApi.resetPassword(created.id, 'Contract@456');
      const relogin = await rawRequest(ctx.origin, 'POST', '/api/v1/auth/login', {
        body: { username, password: 'Contract@456' },
      });
      assert.equal(relogin.status, 200, 'the reset password must be the one that logs in');
      assert.equal(relogin.body.user.id, created.id);

      await ctx.usersApi.remove(created.id);
      const after = await ctx.usersApi.list({ keyword: username });
      assert.equal(after.items.length, 0, 'the deleted user must be gone');
    },
  },

  {
    name: 'the tag endpoints create, update and delete',
    async run(ctx) {
      const created = await ctx.tagsApi.create({
        name: 'contract-crud-tag',
        color: '#ff8800',
        description: 'created by the contract guard',
      });
      assert.equal(created.name, 'contract-crud-tag');
      assert.equal(created.slug, 'contract-crud-tag');
      assert.equal(created.color, '#ff8800');
      // The route accepted a description and dropped it on the floor: the
      // table had no column for it and the insert never named it. A tag
      // that says what it is for ("the client's own artwork") had nowhere
      // to say it.
      assert.equal(
        created.description,
        'created by the contract guard',
        'a tag must keep the description it was created with',
      );

      const updated = await ctx.tagsApi.update(created.id, {
        name: 'contract-crud-tag-2',
        color: '#00ff88',
        description: 'changed by the contract guard',
      });
      assert.equal(updated.name, 'contract-crud-tag-2');
      assert.equal(updated.slug, 'contract-crud-tag-2');
      assert.equal(updated.color, '#00ff88');
      assert.equal(
        updated.description,
        'changed by the contract guard',
        'a tag must keep the description it was changed to',
      );

      // And it must still be there on the next read — not only in the
      // answer that carried it there.
      const listed = (await ctx.tagsApi.all()).find((tag) => tag.id === created.id);
      assert.ok(listed, 'the tag must be in the list');
      assert.equal(
        listed.description,
        'changed by the contract guard',
        'the list must agree with the update',
      );

      await ctx.tagsApi.remove(created.id);
      const tags = await ctx.tagsApi.all();
      assert.equal(tags.some((tag) => tag.id === created.id), false,
        'the deleted tag must be gone');
    },
  },

  {
    name: 'the category endpoints create, update and delete',
    async run(ctx) {
      const created = await ctx.categoriesApi.create({
        name: 'Contract Category',
        description: 'created by the contract guard',
      });
      assert.equal(created.name, 'Contract Category');
      assert.equal(created.slug, 'contract-category');
      assert.equal(created.description, 'created by the contract guard');

      const updated = await ctx.categoriesApi.update(created.id, {
        description: 'updated by the contract guard',
      });
      assert.equal(updated.description, 'updated by the contract guard');
      assert.equal(updated.name, 'Contract Category', 'an update must keep the name');

      await ctx.categoriesApi.remove(created.id);
      const categories = await ctx.categoriesApi.list();
      assert.equal(categories.some((category) => category.id === created.id), false,
        'the deleted category must be gone');
    },
  },
];
