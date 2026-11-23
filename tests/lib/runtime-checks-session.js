/**
 * Runtime contract checks — the session.
 *
 * Part of the front↔back guard's runtime half; `tests/lib/runtime-checks.js`
 * owns the runner and the ordering rules.
 *
 * These two checks run last, because both of them end the session they are
 * testing. They cover the token rotation — the presented refresh token is
 * burned, so a stolen copy is useless — and the logout, which revokes the
 * access token and the session it belongs to.
 */

import assert from 'node:assert/strict';
import { expectStatus, rawRequest } from './runtime.js';

/** The account the backend seeds on first boot. */
const ADMIN_USERNAME = 'admin';
const ADMIN_PASSWORD = 'Admin@123456';

/**
 * @typedef {import('./runtime-checks.js').RuntimeCheck} RuntimeCheck
 */

/** @type {RuntimeCheck[]} */
export const sessionChecks = [
  {
    name: 'the refresh token rotates — the presented one is burned',
    async run(ctx) {
      const login = await ctx.authApi.login(ADMIN_USERNAME, ADMIN_PASSWORD);
      const rotated = await ctx.authApi.refresh(login.refresh_token);
      assert.ok(rotated.access_token);
      assert.ok(rotated.refresh_token);
      assert.notEqual(rotated.refresh_token, login.refresh_token,
        'a rotation must issue a new refresh token');

      const burned = await rawRequest(ctx.origin, 'POST', '/api/v1/auth/refresh', {
        body: { refresh_token: login.refresh_token },
      });
      assert.equal(burned.status, 401);
      assert.equal(burned.body.detail, 'Refresh token revoked');

      ctx.client.setToken(rotated.access_token);
      ctx.client.setRefreshToken(rotated.refresh_token);
      const me = await ctx.client.apiGet('/auth/me');
      assert.equal(me.username, ADMIN_USERNAME, 'the rotated pair must work');
    },
  },

  {
    name: 'three requests that expire together renew the session once',
    async run(ctx) {
      // A page that fires three requests at once — the asset page reads the
      // asset, its neighbours and its tags in parallel — and every one of
      // them is answered with a 401 because the access token expired while
      // the page was open.
      //
      // The three then have to agree on one renewal. They used to each ask
      // for their own: the first one presented the refresh token and the
      // backend burned it, so the second one was answered with "Refresh
      // token revoked" — and the client, reading that as "the session is
      // over", threw the tokens away and sent the user to the sign-in page.
      //
      // The session had just been renewed. The user was logged out of a
      // working session, on a page that happened to ask for three things at
      // the same time.
      const login = await ctx.authApi.login(ADMIN_USERNAME, ADMIN_PASSWORD);

      // The access token is expired; the refresh token is good.
      ctx.client.setToken('expired-access-token');
      ctx.client.setRefreshToken(login.refresh_token);

      // The three requests go out together — none of them has answered yet
      // when the others are sent, so all three are refused together.
      const settled = await Promise.allSettled([
        ctx.client.apiGet('/auth/me'),
        ctx.client.apiGet('/categories'),
        ctx.client.apiGet('/tags'),
      ]);

      // Every one of them has to succeed. A session that was renewed must
      // answer the requests that asked for the renewal.
      const failures = settled.filter((outcome) => outcome.status === 'rejected');
      assert.equal(
        failures.length,
        0,
        `the renewed session must answer all three requests — ${failures.length} failed`,
      );

      // And the session is still a session: the tokens are there.
      const token = ctx.client.getToken();
      const refreshToken = ctx.client.getRefreshToken();
      assert.ok(token, 'the session must keep its access token');
      assert.ok(refreshToken, 'the session must keep its refresh token');
      assert.notEqual(
        refreshToken,
        login.refresh_token,
        'the refresh token must have been replaced by a new one',
      );

      // The renewed pair works.
      const me = await ctx.client.apiGet('/auth/me');
      assert.equal(me.username, ADMIN_USERNAME, 'the renewed session must be the same account');

      // The session is left as the next check expects it: a real pair, and
      // no refresh token waiting to be rotated a second time.
      ctx.client.setToken(token);
      ctx.client.setRefreshToken(refreshToken);
    },
  },

  {
    name: 'logout revokes the access token and the session',
    async run(ctx) {
      await ctx.authApi.logout();
      // Drop the refresh token first: the client's 401 handler would try to
      // rotate it, and the rotation would fail for a reason that has nothing
      // to do with what this check is about.
      ctx.client.setRefreshToken(null);
      await expectStatus(ctx.client.apiGet('/auth/me'), 401, 'a revoked access token');
    },
  },
];
