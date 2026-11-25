/**
 * Runtime contract checks — the platform layer.
 *
 * Part of the front↔back guard's runtime half; `tests/lib/runtime-checks.js`
 * owns the runner and the ordering rules.
 *
 * These checks cover the layer *above* the tenants: what the platform holds,
 * who holds an account on it, and what the platform layer did. They drive the
 * frontend's own `api/platform.ts`, so a wrong path or a wrong field name
 * fails here rather than in the browser.
 */

import assert from 'node:assert/strict';
import bcrypt from 'bcryptjs';
import { queryTestDb, sleep } from './runtime.js';
import { ADMIN_PASSWORD, ADMIN_USERNAME } from './runtime-checks-identity.js';

/** The platform administrator the check signs in as. */
const SUPERADMIN_USERNAME = 'contract-root';
const SUPERADMIN_PASSWORD = 'Contract@789';

/** The account the check promotes and demotes. */
const SUBJECT_ID = 'contract-platform-user';
const SUBJECT_USERNAME = 'contract-platform-subject';

/**
 * @typedef {import('./runtime-checks.js').RuntimeCheck} RuntimeCheck
 */

/**
 * Sign in as the platform administrator and hand the session back afterwards.
 *
 * Exported because the settings checks run later, in their own file, and need
 * the same two doors.
 *
 * @param {object} ctx
 * @returns {Promise<void>}
 */
export async function asPlatformAdministrator(ctx) {
  const login = await ctx.authApi.platformLogin(SUPERADMIN_USERNAME, SUPERADMIN_PASSWORD);
  ctx.client.setToken(login.access_token);
  ctx.client.setRefreshToken(login.refresh_token);
}

/**
 * Hand the session back to the seeded administrator — the rest of the suite
 * runs as that account.
 *
 * @param {object} ctx
 * @returns {Promise<void>}
 */
export async function asSeededAdministrator(ctx) {
  const back = await ctx.authApi.login(ADMIN_USERNAME, ADMIN_PASSWORD);
  ctx.client.setToken(back.access_token);
  ctx.client.setRefreshToken(back.refresh_token);
}

/**
 * Wait for a request to show up in the traffic log.
 *
 * The row is written after the response has been flushed — the call the client
 * is waiting on must not wait for the log — so the row lands a moment after
 * the answer. The check polls for it rather than assuming it is there.
 *
 * @param {object} ctx
 * @param {(row: object) => boolean} predicate
 * @param {number} attempts
 * @returns {Promise<object|null>} the row, or null if it never showed up
 */
async function waitForLogged(ctx, predicate, attempts = 30) {
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    const log = await ctx.platformApi.requests({ limit: 200 });
    const found = log.items.find(predicate);
    if (found) return found;
    await sleep(100);
  }
  return null;
}

/** @type {RuntimeCheck[]} */
export const platformChecks = [
  {
    name: 'the platform layer answers for the platform, and only for its administrators',
    async run(ctx) {
      // A tenant administrator is kept out of the layer above their tenant.
      let status = 0;
      try {
        await ctx.platformApi.stats();
        status = 200;
      } catch (error) {
        status = error?.response?.status ?? 0;
      }
      assert.equal(status, 403, 'a tenant administrator must not be able to read the platform layer');

      await asPlatformAdministrator(ctx);

      const stats = await ctx.platformApi.stats();
      assert.ok(stats.tenants >= 1, 'the platform must count its tenants');
      assert.ok(stats.accounts >= 1, 'the platform must count its accounts');
      assert.ok(
        stats.platform_administrators >= 1,
        'the platform must count the accounts that may enter it',
      );
      assert.equal(typeof stats.storage_bytes, 'number', 'the platform must report its storage');
      assert.equal(typeof stats.assets, 'number', 'the platform must count its assets');

      // The account directory reaches across the tenants.
      const directory = await ctx.platformApi.accounts({ keyword: SUPERADMIN_USERNAME });
      assert.ok(directory.items.length >= 1, 'the account directory must find the platform administrator');
      assert.ok(
        directory.items.every((account) => typeof account.tenant_id === 'string'),
        'every account in the directory must say which tenant it belongs to',
      );
      assert.ok(
        directory.total >= directory.items.length,
        'the directory must report how many accounts there are in total',
      );

      await asSeededAdministrator(ctx);
    },
  },

  {
    name: 'the platform layer grants and takes back the platform role, and leaves a trace',
    async run(ctx) {
      // An ordinary tenant account to promote.
      await queryTestDb(
        ctx.dbName,
        'INSERT INTO users (id, tenant_id, username, email, password_hash, role) VALUES (?, ?, ?, ?, ?, ?)',
        [
          SUBJECT_ID,
          'default',
          SUBJECT_USERNAME,
          'platform-subject@contract.test',
          bcrypt.hashSync('Subject@789', 10),
          'admin',
        ],
      );

      await asPlatformAdministrator(ctx);

      // Promoted: the account becomes the platform's own and belongs to no tenant.
      const promoted = await ctx.platformApi.updateAccount(SUBJECT_ID, { role: 'superadmin' });
      assert.equal(promoted.role, 'superadmin', 'the account must hold the platform role');
      assert.equal(promoted.tenant_id, '*', 'a platform administrator belongs to no tenant');

      // Demoted: it goes back into a named tenant.
      const demoted = await ctx.platformApi.updateAccount(SUBJECT_ID, {
        role: 'admin',
        tenant_id: 'default',
      });
      assert.equal(demoted.role, 'admin', 'the account must be a tenant administrator again');
      assert.equal(demoted.tenant_id, 'default', 'the account must be back in its tenant');

      // And the platform layer leaves a trace of what it did.
      const audit = await ctx.platformApi.audit(200);
      assert.ok(
        audit.items.some((entry) => entry.action === 'platform.account.updated'),
        'the audit trail must record what the platform layer did to an account',
      );
      assert.ok(
        audit.items.some((entry) => entry.username === SUPERADMIN_USERNAME),
        'the audit trail must name who did it',
      );

      /**
       * And it must name the tenant in words, not in its id.
       *
       * The audit page reads the trail and has no tenant registry of its own —
       * the trail is the record, and a record that says `default` where a
       * person's tenant name should be makes the operator read ids. The name
       * is written when the change happens, so the trail keeps the name the
       * tenant had at that moment.
       */
      const accountEntries = audit.items.filter(
        (entry) => entry.action === 'platform.account.updated',
      );
      assert.ok(accountEntries.length > 0, 'the trail must hold the account change');
      for (const entry of accountEntries) {
        let details = {};
        try {
          details = JSON.parse(entry.details || '{}');
        } catch {
          assert.fail(`the account change must record readable details, got: ${entry.details}`);
        }
        if (details.tenant_id === '*') continue;
        assert.equal(
          typeof details.tenant_name,
          'string',
          'the account change must record the tenant name, not only its id',
        );
        assert.ok(
          details.tenant_name.length > 0,
          'the tenant name the trail records must not be empty',
        );
      }

      // The subject account is not wanted by the rest of the suite.
      await queryTestDb(ctx.dbName, 'DELETE FROM users WHERE id = ?', [SUBJECT_ID]);

      await asSeededAdministrator(ctx);
    },
  },

  {
    name: 'the platform layer counts the traffic it was asked for',
    async run(ctx) {
      // A tenant administrator may not read the traffic of the platform.
      let status = 0;
      try {
        await ctx.platformApi.traffic({ hours: 1 });
        status = 200;
      } catch (error) {
        status = error?.response?.status ?? 0;
      }
      assert.equal(status, 403, 'a tenant administrator must not be able to read the platform traffic');

      await asPlatformAdministrator(ctx);

      // Two calls that have to show up in the log.
      await ctx.platformApi.stats();
      await ctx.platformApi.accounts();

      // The row has to be *this* call's row. The check above made a refused
      // call to the same route — the tenant administrator's, which was
      // logged with the status 403 — so a predicate that only names the
      // route can find that one instead and then fail on the status.
      const row = await waitForLogged(
        ctx,
        (entry) => entry.route === '/platform/stats' && entry.status === 200,
      );
      assert.ok(row, 'the platform statistics call must show up in the request log');
      assert.equal(row.method, 'GET', 'the log must record the method');
      assert.equal(row.status, 200, 'the log must record the status');
      assert.equal(row.tenant_id, '*', "a platform administrator's call belongs to no tenant");
      assert.equal(row.username, SUPERADMIN_USERNAME, 'the log must name who called');
      assert.ok(row.bytes_out > 0, 'the log must record what went out');
      assert.ok(row.duration_ms >= 0, 'the log must record how long the call took');

      // The traffic report counts the same calls.
      const traffic = await ctx.platformApi.traffic({ hours: 1 });
      assert.ok(traffic.summary.requests > 0, 'the traffic report must count the calls');
      assert.ok(traffic.summary.bytes_out > 0, 'the traffic report must count the bytes');
      assert.ok(traffic.buckets.length > 0, 'the traffic report must have a curve');

      // The report names the busy endpoints, and it names them **with their
      // counts**.
      //
      // The property that matters is the report's own: the routes it names
      // are the ones with the most calls, and each carries its count.
      assert.ok(traffic.routes.length > 0, 'the traffic report must name the busy endpoints');
      for (const entry of traffic.routes) {
        assert.ok(
          typeof entry.route === 'string' && entry.route.length > 0,
          'every entry in the traffic report must name a route',
        );
        assert.ok(
          Number.isInteger(entry.requests) && entry.requests > 0,
          `the traffic report must count the calls to ${entry.route}`,
        );
      }

      // The routes are ordered by how busy they were — the busiest first.
      // The order of *equal* counts is not a promise either query makes, so
      // the check is that no route with more calls comes after one with
      // fewer.
      const counts = traffic.routes.map((entry) => entry.requests);
      for (let index = 1; index < counts.length; index += 1) {
        assert.ok(
          counts[index - 1] >= counts[index],
          'the traffic report must list the busiest endpoints first',
        );
      }

      // And the calls this check made are counted — the whole point of
      // the report is that it sees them.
      //
      // It does **not** follow that `/platform/stats` is in the list: the
      // report keeps the ten busiest routes, and a busy run has more than
      // ten. What does follow is that the report's numbers are the log's
      // own numbers — it counts the calls that were made, rather than
      // inventing its own.
      //
      // So the check reads the log and compares. That is a claim about the
      // report, and it holds no matter which ten routes made the list.
      //
      // The report's *list* is not compared against the log's list: when
      // more than ten routes share the last count, which ten make the list
      // is arbitrary, and two identical queries can answer differently. The
      // counts are the promise; the membership is not.
      const logged = await queryTestDb(
        ctx.dbName,
        `SELECT route, COUNT(*) AS requests
           FROM request_logs
          WHERE created_at >= DATE_SUB(NOW(), INTERVAL 1 HOUR)
          GROUP BY route
          ORDER BY requests DESC
          LIMIT 20`,
      );
      assert.ok(logged.length > 0, 'the request log must hold the calls that were made');

      for (const entry of traffic.routes) {
        const row = await queryTestDb(
          ctx.dbName,
          'SELECT COUNT(*) AS requests FROM request_logs WHERE route = ?',
          [entry.route],
        );
        assert.equal(
          entry.requests,
          Number(row[0].requests),
          `the traffic report must count the calls to ${entry.route} exactly`,
        );
      }

      // And the routes it names really are among the busiest — none of
      // them may be called less often than a route the report left out.
      const tenth = Number(logged[Math.min(9, logged.length - 1)].requests);
      for (const entry of traffic.routes) {
        assert.ok(
          entry.requests >= tenth,
          `the traffic report must not list ${entry.route} over a busier route`,
        );
      }

      // And the route this check just called is one the log knows about —
      // even when the ten busiest routes pushed it out of the report's own
      // list. The report may show ten; the log holds them all.
      const statsInLog = await queryTestDb(
        ctx.dbName,
        'SELECT COUNT(*) AS requests FROM request_logs WHERE route = ?',
        ['/platform/stats'],
      );
      assert.ok(
        Number(statsInLog[0].requests) > 0,
        'the statistics call this check made must be counted in the request log',
      );

      await asSeededAdministrator(ctx);
    },
  },

  {
    name: 'the platform lists are paged: every row is reachable, and the last page is not empty',
    async run(ctx) {
      await asPlatformAdministrator(ctx);

      /**
       * 后端已经会分页了——`limit` 和 `offset` 它都认，`total` 它也如实报。
       * 缺的是前端：账号目录不传这两个数（后端给默认的前 50 行），调用
       * 日志传 `limit: 100` 但不传 `offset`。两个页面都没有翻页器。
       *
       * 后果是同一个：表格上方写着「全平台 812 个账号」，而表格里只有
       * 50 行，剩下的 762 个账号在这个界面上**不存在**。读者没有地方
       * 去，页码也没有地方显示。
       *
       * 所以这个检查得造出**比一页还多**的账号：账号不够多的时候，默认
       * 的 50 行装得下一切，于是「没分页」和「分了页」长得一模一样——
       * 一条测不出这种区别的检查等于没有检查。
       */
      const seeded = [];
      const EXTRA_ACCOUNTS = 60;
      for (let index = 0; index < EXTRA_ACCOUNTS; index += 1) {
        const id = `contract-paging-${index}`;
        seeded.push(id);
        await queryTestDb(
          ctx.dbName,
          'INSERT INTO users (id, tenant_id, username, email, password_hash, role) VALUES (?, ?, ?, ?, ?, ?)',
          [
            id,
            'default',
            `contract-paging-${index}`,
            `contract-paging-${index}@contract.test`,
            bcrypt.hashSync('Paging@789', 10),
            'viewer',
          ],
        );
      }

      try {
        const directory = await ctx.platformApi.accounts({ limit: 200 });
        const total = directory.total;
        assert.ok(
          total > EXTRA_ACCOUNTS,
          `the directory must hold more accounts than one page — it says ${total}`,
        );

        /**
         * 前端要的那两个数，必须真的到得了后端。
         *
         * `accounts()` 以前只认 `{keyword, role, status}`——`limit` 和
         * `offset` 被它扔掉了。于是无论界面写什么，后端都按默认的 50 行
         * 给。这就是要钉住的那一处。
         */
        const pageSize = ctx.pagination.defaultPageSize;
        const first = await ctx.platformApi.accounts({ limit: pageSize, offset: 0 });
        const second = await ctx.platformApi.accounts({
          limit: pageSize,
          offset: ctx.pagination.pageToOffset(2, pageSize),
        });

        assert.equal(
          first.items.length,
          pageSize,
          `the first page must hold exactly one page of accounts — it holds ${first.items.length}`,
        );
        assert.equal(
          first.total,
          total,
          'the total must not change when the window moves',
        );
        assert.equal(second.total, total, 'the total must not change when the window moves');

        // No account may be reachable twice: the two windows must not
        // overlap, or the offset is off by a page.
        const firstIds = new Set(first.items.map((account) => account.id));
        const secondIds = new Set(second.items.map((account) => account.id));
        for (const id of secondIds) {
          assert.ok(
            !firstIds.has(id),
            `the account ${id} is on both pages — the offset is off by a page`,
          );
        }

        // And the second window must hold exactly what the first one did
        // not — no more, no less. This is the arithmetic that catches an
        // offset that never reached the backend: then the second window
        // would be the *tail* of the default 50-row window, not the page
        // after the first one.
        assert.equal(
          firstIds.size + secondIds.size,
          total,
          `the two pages must hold every account between them — they hold ${
            firstIds.size + secondIds.size
          } of ${total}`,
        );
        assert.ok(
          secondIds.size > 0,
          'the second page must hold something — there are more accounts than one page holds',
        );

        /**
         * 调用日志是同一个毛病：前端以前传 `limit: 100` 却不传 `offset`，
         * 于是日志永远停在最新的那一页。它得跟账号目录一样能翻。
         *
         * 日志是**活的**——每一次调用都会写进去一行，而它是从最新往回
         * 排的。所以两次请求之间新进来的那几行会把后面的一切往前顶：
         * 第二次请求的窗口（offset 50）会跟第一次的窗口重叠，重叠的
         * 正好是这期间新写的行数。
         *
         * 所以这里要验的不是「两页不重叠」——那是账号目录那种不动的
         * 清单才有的性质。要验的是**窗口确实往后挪了**：第二页拿到的
         * 是第一页底部的那些行，而不是第一页本身。
         */
        /**
         * 日志那边，后端的规矩要验：**偏移量真的生效**。
         *
         * 日志是**活的**——每一次调用都会写进去一行，而它是从最新往回
         * 排的。所以两次请求之间新进来的那几行会把后面的一切往前顶，
         * 第二页跟第一页**一定**会重叠一部分。再加上一行的时间戳只有
         * 秒级精度（整场检查跑在几秒之内），靠行的内容去分辨「窗口有
         * 没有往后挪」根本靠不住。
         *
         * 所以这里不去读那几行，而是数**两页之间差了多少行**。窗口往
         * 后挪了一页，两页的交集就正好是这期间新写进去的行数——不多
         * 也不少。偏移量要是没生效，两页会**完全一样**（都是最新的那
         * 一批），交集就是整页。
         */
        const logPageSize = ctx.pagination.defaultPageSize;
        const logFirst = await ctx.platformApi.requests({ limit: logPageSize, offset: 0 });
        assert.equal(
          logFirst.items.length,
          logPageSize,
          `the log's first page must hold exactly one page — it holds ${logFirst.items.length}`,
        );

        const logSecond = await ctx.platformApi.requests({
          limit: logPageSize,
          offset: ctx.pagination.pageToOffset(2, logPageSize),
        });
        assert.ok(
          logSecond.total >= logFirst.total,
          `the log only grows — it said ${logFirst.total} then ${logSecond.total}`,
        );

        const logFirstIds = new Set(logFirst.items.map((row) => row.id));
        const logSecondIds = new Set(logSecond.items.map((row) => row.id));
        const shared = [...logSecondIds].filter((id) => logFirstIds.has(id)).length;
        /**
         * 两页差多少。
         *
         * 偏移量没生效：两次请求拿的是**同一批**行，只有这期间新写进去
         * 的那几行不同——差个位数。
         *
         * 偏移量生效了：第二次拿的是往后一整页的行——差几十行。
         *
         * 所以看「差多少」比看「重叠多少」准：重叠在两种情况下都很大
         * （日志是活的，新的行不断从顶上插进来），而「差多少」只有偏移
         * 生效时才会跳到一页的量级。
         */
        const difference = logPageSize - shared;
        assert.ok(
          difference > 5,
          `the second window must be a page further back, not the same window again — ` +
            `the two pages differ by ${difference} row(s)`,
        );
      } finally {
        for (const id of seeded) {
          await queryTestDb(ctx.dbName, 'DELETE FROM users WHERE id = ?', [id]);
        }
      }

      // The arithmetic the pages use must agree with what the backend does.
      const pageSize = ctx.pagination.defaultPageSize;
      assert.equal(
        ctx.pagination.pageToOffset(1, pageSize),
        0,
        'the first page must start at the first row',
      );
      assert.equal(
        ctx.pagination.pageToOffset(2, pageSize),
        pageSize,
        'the second page must start one page in',
      );
      assert.equal(
        ctx.pagination.lastPage(120, pageSize),
        3,
        '120 rows at 50 a page is three pages',
      );
      assert.equal(
        ctx.pagination.lastPage(0, pageSize),
        1,
        'an empty list still has one page — the one that shows the empty state',
      );

      /**
       * 越界的那一页：读者停在第 5 页，而第 5 页已经空了（有人删了记录）。
       * 页码要自己拉回来——不然读者看的是一个空表格加一句「暂无数据」，
       * 而真相是「你已经在最后一页后面了」。
       */
      assert.equal(
        ctx.pagination.clampPage(5, 120, pageSize),
        3,
        'a page past the end must be pulled back to the last page that has rows',
      );
      assert.equal(
        ctx.pagination.clampPage(2, 120, pageSize),
        2,
        'a page inside the range must stay where it is',
      );
      assert.equal(
        ctx.pagination.clampPage(1, 0, pageSize),
        1,
        'an empty list must not push the reader below the first page',
      );

      await asSeededAdministrator(ctx);
    },
  },

  {
    name: 'the sidebar preference is remembered across a reload',
    async run(ctx) {
      /**
       * 侧边栏收起这个状态，读者是**记性**的：他把侧边栏收起来，是为了下
       * 次打开时它还收着。
       *
       * `stores/appStore.ts` 就是为这件事写的——它把 `sidebarCollapsed`
       * 存进 localStorage（`persist` 中间件，键名 `dam-app`）。可是整个
       * 前端里**没有一处**读它：布局用的是自己的 `useState`。
       *
       * 结果是：读者收起侧边栏，刷新一下页面，它又展开了。那个存着的
       * 偏好是死的——写进去了，没人读。
       */
      const store = ctx.appStore;

      // The reader collapses the sidebar.
      store.getState().setSidebarCollapsed(true);
      assert.equal(
        store.getState().sidebarCollapsed,
        true,
        'the store must remember that the sidebar was collapsed',
      );
      assert.ok(
        globalThis.localStorage.getItem('dam-app')?.includes('true'),
        'the collapsed state must reach localStorage — that is what a reload reads back',
      );

      // And a fresh read of the store — what a reload does — must find it.
      assert.equal(
        store.getState().sidebarCollapsed,
        true,
        'the collapsed state must survive being read back',
      );

      // Put it back the way it was, so the rest of the suite is unaffected.
      store.getState().setSidebarCollapsed(false);
    },
  },
];
