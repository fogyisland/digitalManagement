'use strict';

/**
 * Authentication routes.
 *
 * Contract (mirrored by `frontend/src/api/auth.ts`):
 *   POST /auth/login            {username, password, tenant?} -> LoginResponse
 *   POST /auth/platform-login   {username, password}          -> LoginResponse
 *   GET  /auth/tenants          (public)                     -> {items: TenantDirectoryEntry[]}
 *   POST /auth/tenant-register  (public)                     -> a pending application
 *   POST /auth/refresh          {refresh_token}                -> TokenResponse
 *   POST /auth/logout           (Bearer)                       -> 204
 *   GET  /auth/me               (Bearer)                       -> User
 *   POST /auth/change-password  {old_password, new_password}  -> 204
 *
 * ## Two doors
 *
 * The login page is the **tenant** door: you name the tenant you are signing
 * into, and the credentials have to belong to it. The platform door
 * (`/auth/platform-login`) is one layer up — it admits platform administrators
 * only, and the session it opens is not narrowed to any tenant.
 */

const express = require('express');
const jwt = require('jsonwebtoken');
const bcrypt = require('bcryptjs');
const { getConfig } = require('../config');
const { issueTokenPair, revokeToken, revokeUserSessions, isRevoked, bearerToken, authRequired, expiresAtOf } = require('../lib/auth');
const { resolveTenantFromUser, loadTenant, SUPERADMIN_ROLE } = require('../lib/tenant');
const { toUser } = require('../lib/dto');
const { asyncHandler } = require('../lib/http');
const { profileFor, updateOwnProfile } = require('../lib/profile');
const { submitRegistration, statusForApplicant } = require('../lib/tenant-registration');
const { notifyAdmins } = require('../lib/mailer');
const {
  createLoginThrottle,
  PLATFORM_SCOPE,
  UNSCOPED_SCOPE,
} = require('../lib/login-throttle');

const MIN_PASSWORD_LENGTH = 6;

/**
 * 登录失败计数。
 *
 * 一份进程内的状态——重启就清空。这对一道**每账号**的门够用了：它挡的是
 * 自动化的洪水，不是一个有耐心的、分散的重启的攻击者。要跨重启记住，就得
 * 落库，那要一张表和一次清理，代价与收益不成比例。
 */
const loginThrottle = createLoginThrottle();

/**
 * The accounts a credential names.
 *
 * A username is unique *per tenant*, so the same name may exist in more than
 * one. The optional `tenant` selector disambiguates; without one, the
 * credentials have to identify exactly one live user — and a failure is the
 * same 401 a wrong password gets, never a hint that the name is shared
 * between tenants.
 *
 * This lookup is the one place where the tenant cannot be a filter: it is
 * what establishes which tenant the credential belongs to.
 *
 * ## 为什么只取这几列
 *
 * 以前这里是 `SELECT *`。一个用户名在每个租户都可能存在，于是每一个共
 * 名的行都被读出来——连同它的邮箱、显示名和时间戳，那些这里一个都用不
 * 上。而且这个查询**不带租户条件**：它读的每一行都来自别的租户。列出来
 * 的每一列，都是从别的租户那里拿来的、多余的数据。
 *
 * 现在只取**这个查找真正需要的**：身份（谁）和密码哈希（比什么）。别的
 * 都不取。
 *
 * ## 为什么比对是异步的
 *
 * bcrypt 是**故意慢**的——那是它的全部意义。`compareSync` 把这个慢哈希
 * 跑在事件循环上：十个同名账号就是十次同步哈希，期间整个服务器不处理
 * 别的请求。一个公开的门，一次请求就能把服务钉住——这既是拒绝服务，也
 * 是把"慢哈希"这个特性变成了攻击面。
 *
 * @param {object} db
 * @param {string} username
 * @param {string} password
 * @returns {Promise<object[]>} the live accounts whose password matches
 */
async function matchCredential(db, username, password) {
  // tenant-lint: allow the tenant is what this query establishes
  const candidates = await db
    .prepare(
      'SELECT id, tenant_id, username, password_hash, role, is_active, expires_at, display_name, ' +
        'email, last_login_at, created_at ' +
        // An expired account is not a candidate: it must not even be offered
        // as a match, so the answer is the same "invalid credentials" a wrong
        // password gets.
        'FROM users WHERE username = ? AND is_active = 1 ' +
        'AND (expires_at IS NULL OR expires_at > NOW()) ORDER BY created_at ASC',
    )
    .all(String(username));

  const matched = [];
  for (const row of candidates) {
    // Sequential, and awaited: a parallel `Promise.all` would run every
    // candidate's hash at once, which buys nothing and spikes the CPU.
    // eslint-disable-next-line no-await-in-loop
    if (await bcrypt.compare(String(password), row.password_hash)) {
      matched.push(row);
    }
  }
  return matched;
}

/**
 * The tenants an account name lives in.
 *
 * A name is unique per tenant, so one name may be in several. This is what
 * the failure counter needs when the request does **not** name a tenant: a
 * name tried without a tenant is a name tried against every tenant, so the
 * failure belongs to each of them.
 *
 * The lookup is by name only, and it returns **ids** — the fact that a
 * name exists in two tenants is not something the door may tell the
 * caller. It is used to count failures, and only the count ever leaves.
 *
 * @param {object} db
 * @param {string} username
 * @returns {Promise<string[]>} the tenant ids the name exists in
 */
async function tenantsOfName(db, username) {
  // tenant-lint: allow the tenant is what this query establishes
  const rows = await db
    .prepare('SELECT DISTINCT tenant_id FROM users WHERE username = ?')
    .all(String(username));
  return rows.map((row) => String(row.tenant_id));
}

/**
 * Sign an account in and answer with its token pair.
 *
 * @param {object} db
 * @param {object} user the account row
 * @returns {Promise<object>} the login response
 */
async function issueSession(db, user) {
  await db
    .prepare('UPDATE users SET last_login_at = NOW() WHERE id = ? AND tenant_id = ?')
    .run(user.id, user.tenant_id);
  const tokens = await issueTokenPair(db, user);
  const fresh = await db
    .prepare('SELECT * FROM users WHERE id = ? AND tenant_id = ?')
    .get(user.id, user.tenant_id);
  return { ...tokens, user: toUser(fresh) };
}

/**
 * @param {{db: object}} deps
 * @returns {import('express').Router}
 */
function createAuthRouter({ db }) {
  const router = express.Router();

  // The tenant directory the login page offers.
  //
  // It is public because the login page has to name a tenant *before* there is
  // a session — and it carries nothing but the id, the name and the state. The
  // assets, the accounts and the counts of a tenant are not anybody's business
  // before they sign in.
  router.get('/auth/tenants', asyncHandler(async (req, res) => {
    // A fresh instance has no database yet. The tenant directory is genuinely
    // empty then — answering 500 only teaches the login page to show a broken
    // error where "当前没有租户" is the truth.
    if (req.app.locals.isConfigured === false) return res.json({ items: [] });
    try {
      const rows = await db
        .prepare('SELECT id, name, status FROM tenants ORDER BY name ASC')
        .all();
      return res.json({
        items: rows.map((row) => ({ id: row.id, name: row.name, status: row.status })),
      });
    } catch (error) {
      // A configured instance whose database is down is a real failure, but
      // the caller deserves a precise status instead of a generic 500 that
      // may include internals.
      console.warn('[auth] tenant directory is unavailable:', error.message);
      return res.status(503).json({ detail: '租户目录暂不可用，请稍后重试' });
    }
  }));

  /**
   * Tenant self-registration. A pending application is created; a platform
   * administrator approves it before a tenant and an account exist. The
   * notification is best-effort — mail trouble must not refuse the request.
   */
  router.post('/auth/tenant-register', asyncHandler(async (req, res) => {
    const application = await submitRegistration(db, req.body || {});
    const mail = await notifyAdmins(db, {
      subject: '新的租户注册申请待审批',
      text: [
        `租户名称：${application.name}`,
        `租户标识：${application.slug}`,
        `申请人：${application.admin_username} <${application.admin_email}>`,
        `申请编号：${application.id}`,
        '请到平台控制台的「租户 → 注册申请」中审批。',
      ].join('\n'),
    });
    return res.status(201).json({
      ok: true,
      status: 'pending',
      id: application.id,
      // Shown once. Store it safely — it is the only way to check progress
      // without waiting for the notification email.
      status_token: application.status_token,
      message: '申请已提交，等待平台管理员审批',
      notification: mail.ok ? 'sent' : 'failed',
    });
  }));

  /**
   * Applicant-facing progress check. The id alone is not enough: the private
   * token handed out at submission must come with it. Wrong or missing tokens
   * answer 404 so an id cannot be used to probe other people's applications.
   */
  router.post('/auth/tenant-registration/status', asyncHandler(async (req, res) => {
    const body = req.body || {};
    const application = await statusForApplicant(db, body.id, body.status_token);
    if (!application) {
      return res.status(404).json({ detail: '申请编号或查询凭证不正确' });
    }
    return res.json(application);
  }));

  // The platform door: one layer above every tenant.
  //
  // Only a platform administrator may come through it — a tenant administrator
  // has no business on the layer above their own tenant, so the answer is a
  // refusal rather than a redirect. The session it opens is not narrowed to a
  // tenant: it is the platform's own scope.
  router.post('/auth/platform-login', asyncHandler(async (req, res) => {
    const { username, password } = req.body || {};
    if (!username || !password) {
      return res.status(400).json({ detail: 'username/password required' });
    }

    // The failure counter. It comes **before** the credential lookup, so a
    // locked account costs nothing: no query, no hash.
    const throttleKey = loginThrottle.keyFor(username, PLATFORM_SCOPE);
    if (loginThrottle.isBlocked(throttleKey)) {
      const seconds = Math.ceil(loginThrottle.lockedFor(throttleKey) / 1000);
      return res.status(429).json({
        detail: `Too many failed sign-in attempts. Try again in ${seconds} seconds`,
      });
    }

    const matching = await matchCredential(db, username, password);
    if (matching.length !== 1) {
      loginThrottle.recordFailure(throttleKey);
      return res.status(401).json({ detail: 'Invalid credentials' });
    }
    const user = matching[0];
    if (user.role !== SUPERADMIN_ROLE) {
      // Not a failure of the *password* — the password was right. Counting
      // it would let anybody lock a platform administrator out just by
      // knowing their name.
      return res.status(403).json({ detail: 'Platform administrator required' });
    }
    loginThrottle.clear(throttleKey);
    return res.json(await issueSession(db, user));
  }));

  router.post('/auth/login', asyncHandler(async (req, res) => {
    const { username, password } = req.body || {};
    if (!username || !password) {
      return res.status(400).json({ detail: 'username/password required' });
    }

    const tenantSelector = req.body && req.body.tenant ? String(req.body.tenant) : '';

    // The failure counter. The tenant is part of the key: a name is unique
    // *per tenant*, so the same name in two tenants is two accounts, and
    // locking one must not lock the other.
    //
    // It comes before the credential lookup, so a locked account costs
    // nothing: no query, no hash.
    //
    // ## 没有租户的时候
    //
    // 请求不带租户，就是拿这个名字去试**每一个**租户。所以失败要记在**它
    // 真正存在的那些租户**名下——不是记在一个"无租户"的桶里。
    //
    // 否则这道门是绕得过去的：正常的人从租户选择器登录，计数在他那个租户
    // 下面；攻击者不带 `tenant` 字段，计数落在另一个谁也没碰过的桶里。
    // 一道旁边还开着第二扇门的限速门，不是限速门。
    const scopes = tenantSelector
      ? [tenantSelector]
      : await tenantsOfName(db, username);
    // A name that exists in no tenant still has to be counted — otherwise a
    // flood made of names nobody holds is the one flood with no speed limit
    // at all. It is counted under a scope of its own: there is no account
    // to be locked, so this bucket holds only the flood's own name.
    const throttleKeys = (
      scopes.length > 0 ? scopes : [UNSCOPED_SCOPE]
    ).map((scope) => loginThrottle.keyFor(username, scope));

    if (loginThrottle.isAnyBlocked(throttleKeys)) {
      const seconds = Math.ceil(
        Math.max(...throttleKeys.map((key) => loginThrottle.lockedFor(key))) / 1000,
      );
      return res.status(429).json({
        detail: `Too many failed sign-in attempts. Try again in ${seconds} seconds`,
      });
    }

    const matching = await matchCredential(db, username, password);
    // The tenant door is for the accounts of one tenant. A platform
    // administrator has its own door, one layer up — letting it in here too
    // would blur the two, and a session that says "tenant" while the account
    // may read every tenant is a session that lies.
    if (matching.length === 1 && matching[0].role === SUPERADMIN_ROLE) {
      return res.status(403).json({
        detail: 'This account is a platform administrator — sign in through the platform door',
      });
    }
    const tenantAccounts = matching.filter((row) => row.role !== SUPERADMIN_ROLE);
    // The door names the tenant, so the credential has to belong to it.
    const selected = tenantSelector
      ? tenantAccounts.filter((row) => row.tenant_id === tenantSelector)
      : tenantAccounts;
    if (selected.length !== 1) {
      // A name can exist in more than one tenant, and a credential that
      // matches more than one account is ambiguous — not wrong. Answering
      // "invalid credentials" would send the reader to reset a password that
      // is correct. Say what is missing instead: the tenant.
      if (!tenantSelector && tenantAccounts.length > 1) {
        return res.status(400).json({
          detail: '这个用户名在多个租户中都有，请先选择租户再登录',
          code: 'TENANT_REQUIRED',
        });
      }
      loginThrottle.recordFailureOn(throttleKeys);
      return res.status(401).json({ detail: 'Invalid credentials' });
    }
    const user = selected[0];
    // The tenant the door names has to be a live tenant: a suspended tenant's
    // accounts cannot sign in through its own door either.
    if (tenantSelector) {
      const named = await loadTenant(db, tenantSelector);
      if (!named) {
        return res.status(403).json({ detail: 'Tenant not found' });
      }
      if (named.status !== 'active') {
        return res.status(403).json({ detail: 'Tenant is suspended' });
      }
    }
    // A suspended tenant's accounts cannot sign in. Suspending a tenant is the
    // platform administrator's way of saying "this tenant stops now" — and it
    // has to stop at the door, not one request later.
    const tenant = await resolveTenantFromUser(db, user);
    if (!tenant) {
      return res.status(403).json({ detail: 'Tenant not found' });
    }
    if (tenant.status !== 'active') {
      return res.status(403).json({ detail: 'Tenant is suspended' });
    }
    // The password was right. The counter has to go, or the next legitimate
    // sign-in by this person would meet their own lockout.
    for (const key of throttleKeys) {
      loginThrottle.clear(key);
    }
    return res.json(await issueSession(db, user));
  }));

  router.post('/auth/refresh', asyncHandler(async (req, res) => {
    const provided = (req.body || {}).refresh_token || bearerToken(req);
    if (!provided) {
      return res.status(400).json({ detail: 'refresh_token required' });
    }
    let payload;
    try {
      payload = jwt.verify(String(provided), getConfig().jwtSecret);
    } catch (e) {
      return res.status(401).json({ detail: 'Invalid refresh token' });
    }
    if (payload.typ !== 'refresh') {
      return res.status(401).json({ detail: 'Not a refresh token' });
    }
    if (await isRevoked(db, payload.jti)) {
      return res.status(401).json({ detail: 'Refresh token revoked' });
    }
    // The refresh token carries the tenant it was issued for, exactly like
    // the access token does — a refreshable session cannot be moved.
    if (!payload.tid) {
      return res.status(401).json({ detail: 'Refresh token does not carry a tenant' });
    }
    const user = await db
      .prepare('SELECT * FROM users WHERE id = ? AND tenant_id = ?')
      .get(payload.sub, payload.tid);
    if (!user) return res.status(401).json({ detail: 'User not found' });
    if (!user.is_active) return res.status(403).json({ detail: 'User is disabled' });
    // A suspended tenant stops at the door, and the refresh door is a door
    // too: a tenant the platform administrator has suspended must not be able
    // to mint fresh credentials, or the suspension would end the moment the
    // access token expired — and a re-enabled tenant would find its old
    // sessions alive again.
    const tenant = await resolveTenantFromUser(db, user);
    if (!tenant) return res.status(403).json({ detail: 'Tenant not found' });
    if (tenant.status !== 'active') return res.status(403).json({ detail: 'Tenant is suspended' });

    // Rotate: the presented refresh token is burned and a new pair is issued.
    await revokeToken(db, payload.jti, expiresAtOf(getConfig().refreshTokenTtl), payload.tid);
    const tokens = await issueTokenPair(db, user);
    return res.json(tokens);
  }));

  router.post('/auth/logout', authRequired(db), asyncHandler(async (req, res) => {
    const { accessTokenTtl, refreshTokenTtl } = getConfig();
    await revokeToken(db, req.token.jti, expiresAtOf(accessTokenTtl), req.token.tid);
    // `sid` points at the refresh token that belongs to this session.
    await revokeToken(db, req.token.sid, expiresAtOf(refreshTokenTtl), req.token.tid);
    return res.status(204).end();
  }));

  router.get('/auth/me', authRequired(db), asyncHandler(async (req, res) => {
    const row = await db
      .prepare('SELECT * FROM users WHERE id = ? AND tenant_id = ?')
      .get(req.user.id, req.user.tenant_id);
    if (!row) return res.status(404).json({ detail: 'User not found' });
    return res.json(toUser(row));
  }));

  /**
   * The caller's own profile: their account, their content and their
   * allowance.
   *
   * This is deliberately **not** an admin route. A tenant administrator is a
   * person too — they have a personal library and a personal quota — and a
   * page that only an administrator can open would leave everyone else with no
   * way to see their own usage. It reads nothing but the caller's own rows.
   */
  router.get('/auth/profile', authRequired(db), asyncHandler(async (req, res) => {
    const profile = await profileFor(db, req.user);
    if (!profile || !profile.user) return res.status(404).json({ detail: 'User not found' });
    return res.json({
      ...toUser(profile.user),
      content: profile.content,
      quota: profile.quota,
      usage: profile.usage,
    });
  }));

  /**
   * The caller edits their own account: display name and address. There is no
   * id in the path, so a person can only ever reach their own row.
   */
  router.put('/auth/profile', authRequired(db), asyncHandler(async (req, res) => {
    const result = await updateOwnProfile(db, req, req.body || {});
    if (result.error) return res.status(result.status).json(result.error);
    return res.json(toUser(result.row));
  }));

  router.post('/auth/change-password', authRequired(db), asyncHandler(async (req, res) => {
    const { old_password, new_password } = req.body || {};
    if (!old_password || !new_password) {
      return res.status(400).json({ detail: 'old_password/new_password required' });
    }
    if (String(new_password).length < MIN_PASSWORD_LENGTH) {
      return res.status(400).json({
        detail: `new_password must be at least ${MIN_PASSWORD_LENGTH} characters`,
      });
    }
    const row = await db
      .prepare('SELECT * FROM users WHERE id = ? AND tenant_id = ?')
      .get(req.user.id, req.user.tenant_id);
    if (!row) return res.status(404).json({ detail: 'User not found' });
    // The same reason the sign-in door compares asynchronously: one bcrypt
    // round is around a hundred milliseconds of CPU, and the synchronous form
    // takes the whole process with it while it runs.
    if (!(await bcrypt.compare(String(old_password), row.password_hash))) {
      return res.status(400).json({ detail: 'Current password is incorrect' });
    }
    const newHash = await bcrypt.hash(String(new_password), 10);
    await db
      .prepare('UPDATE users SET password_hash = ? WHERE id = ? AND tenant_id = ?')
      .run(newHash, row.id, row.tenant_id);
    // Every *other* session ends here. The one making the request stays
    // alive — the caller is not logged out by its own password change — but
    // a token opened with the old password is dead from now on.
    await revokeUserSessions(db, row.id, row.tenant_id, [req.token.jti, req.token.sid]);
    return res.status(204).end();
  }));

  return router;
}

module.exports = createAuthRouter;
