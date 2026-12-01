'use strict';

/**
 * The platform layer's own API.
 *
 * Contract:
 *   GET  /platform/stats          -> PlatformStats
 *   GET  /platform/accounts       -> {items: PlatformAccount[], total: number}
 *   PUT  /platform/accounts/:id   {role?, tenant_id?, status?} -> PlatformAccount
 *   GET  /platform/audit          -> {items: PlatformAuditEntry[], total: number}
 *   GET  /platform/requests       -> {items: PlatformRequest[], total: number}
 *   GET  /platform/traffic        -> {summary, buckets, routes}
 *   GET  /platform/settings       -> PlatformSettings
 *   PUT  /platform/settings       {access_domain?, cors_origins?, ...} -> PlatformSettings
 *   POST /platform/settings/test-email {to} -> {ok, reason?, accepted?, rejected?}
 *   GET  /platform/tenant-registrations -> {items: TenantRegistration[]}
 *   POST /platform/tenant-registrations/:id/approve -> TenantRegistration
 *   POST /platform/tenant-registrations/:id/reject  -> TenantRegistration
 *
 * `PUT /platform/settings` changes only the fields it is given: an empty
 * string clears the address, an empty list clears the cross-origin list, and a
 * field that is not mentioned keeps its value.
 *
 * Every route here is for the platform administrator alone. This is the layer
 * *above* the tenants, so it answers for the platform itself: how much the
 * platform holds, who holds an account on it, what the platform layer did, and
 * what the platform was asked to do.
 */

const express = require('express');
const { superadminRequired, revokeUserSessions } = require('../lib/auth');
const { asyncHandler } = require('../lib/http');
const { listRequests, trafficReport } = require('../lib/request-log-report');
const { readSettings, saveSettings } = require('../lib/platform-settings');
const {
  listRegistrations,
  decideRegistration,
  applicantOf,
} = require('../lib/tenant-registration');
const { updatePendingApplicant } = require('../lib/tenant-registration-edit');
const { notifyAddress, testDelivery } = require('../lib/mailer');
const { revokePersonalCredentials } = require('../lib/credential-revocation');
const {
  platformStats,
  listAccounts,
  updateAccount,
  writeAudit,
  listAudit,
} = require('../lib/platform');
const {
  createPlatformAccount,
  resetPlatformPassword,
  deletePlatformAccount,
} = require('../lib/platform-accounts');

/**
 * @param {{db: object}} deps
 * @returns {import('express').Router}
 */
function createPlatformRouter({ db }) {
  const router = express.Router();

  // What the platform holds: tenants, accounts, assets, storage.
  router.get(
    '/platform/stats',
    superadminRequired(db),
    asyncHandler(async (_req, res) => {
      return res.json(await platformStats(db));
    }),
  );

  // Every account on the platform, whichever tenant it belongs to.
  router.get(
    '/platform/accounts',
    superadminRequired(db),
    asyncHandler(async (req, res) => {
      const result = await listAccounts(db, {
        keyword: req.query.keyword,
        role: req.query.role,
        status: req.query.status,
        limit: req.query.limit,
        offset: req.query.offset,
      });
      return res.json(result);
    }),
  );

  // Create an account from the platform layer. It can belong to any tenant, or
  // to none (`superadmin`); the tenant administrator's own page cannot make a
  // platform administrator, so this is the only door that can.
  router.post(
    '/platform/accounts',
    superadminRequired(db),
    asyncHandler(async (req, res) => {
      const created = await createPlatformAccount(db, req.body || {});
      await writeAudit(db, {
        action: 'platform.account.created',
        resourceType: 'user',
        resourceId: created.id,
        details: { username: created.username, role: created.role, tenant_id: created.tenant_id },
        userId: req.user.id,
        ip: req.ip,
      });
      return res.status(201).json(created);
    }),
  );

  // Reset an account's password. Every session it had ends here: a password
  // reset the account does not notice is a password reset that did nothing.
  router.post(
    '/platform/accounts/:id/password',
    superadminRequired(db),
    asyncHandler(async (req, res) => {
      const password = (req.body || {}).password;
      await resetPlatformPassword(db, req.params.id, password);
      await revokeUserSessions(db, req.params.id);
      await writeAudit(db, {
        action: 'platform.account.password_reset',
        resourceType: 'user',
        resourceId: String(req.params.id),
        details: {},
        userId: req.user.id,
        ip: req.ip,
      });
      return res.status(204).end();
    }),
  );

  // Erase an account. The last platform administrator is refused by the lib.
  router.delete(
    '/platform/accounts/:id',
    superadminRequired(db),
    asyncHandler(async (req, res) => {
      // tenant-lint: allow the platform layer reaches accounts of every tenant
      const row = await db
        .prepare('SELECT id, tenant_id, username FROM users WHERE id = ?')
        .get(String(req.params.id));
      if (!row) return res.status(404).json({ detail: 'Not found' });
      await deletePlatformAccount(db, req.params.id);
      await revokePersonalCredentials(db, row.tenant_id, row.id);
      await revokeUserSessions(db, row.id);
      await writeAudit(db, {
        action: 'platform.account.deleted',
        resourceType: 'user',
        resourceId: String(row.id),
        details: { username: row.username, tenant_id: row.tenant_id },
        userId: req.user.id,
        ip: req.ip,
      });
      return res.status(204).end();
    }),
  );

  // Move an account: another role, another tenant, or switched off.
  //
  // A token carries the role and the tenant it was signed with, so the
  // account's sessions end with the change — a credential that outlives the
  // role it was issued under is one the platform cannot take back.
  router.put(
    '/platform/accounts/:id',
    superadminRequired(db),
    asyncHandler(async (req, res) => {
      const updated = await updateAccount(db, req.params.id, req.body || {});
      // A disabled account must lose its credentials too, on whichever door
      // disabled it — the tenant users page and this platform page both lead
      // to the same access layer.
      if (updated.status === 'disabled') {
        await revokePersonalCredentials(db, updated.tenant_id, updated.id);
      }
      await revokeUserSessions(db, updated.id);
      await writeAudit(db, {
        action: 'platform.account.updated',
        resourceType: 'user',
        resourceId: updated.id,
        details: {
          username: updated.username,
          role: updated.role,
          tenant_id: updated.tenant_id,
          tenant_name: updated.tenant_name,
          status: updated.status,
        },
        userId: req.user.id,
        ip: req.ip,
      });
      return res.json(updated);
    }),
  );

  // What the platform layer did.
  router.get(
    '/platform/audit',
    superadminRequired(db),
    asyncHandler(async (req, res) => {
      return res.json(
        await listAudit(db, { limit: req.query.limit, offset: req.query.offset }),
      );
    }),
  );

  // The traffic: the request log itself, newest first.
  //
  // The log spans every tenant, so the platform reads it whole — and may
  // narrow it to one tenant when it is looking for what one of them is doing.
  router.get(
    '/platform/requests',
    superadminRequired(db),
    asyncHandler(async (req, res) => {
      const result = await listRequests(db, {
        tenantId: req.query.tenant_id,
        keyword: req.query.keyword,
        method: req.query.method,
        statusClass: req.query.status_class,
        hours: req.query.hours,
        limit: req.query.limit,
        offset: req.query.offset,
      });
      return res.json(result);
    }),
  );

  // The same traffic, counted: the totals over a window, the shape over time,
  // and the endpoints that carry it.
  router.get(
    '/platform/traffic',
    superadminRequired(db),
    asyncHandler(async (req, res) => {
      const report = await trafficReport(db, {
        tenantId: req.query.tenant_id,
        hours: req.query.hours,
        buckets: req.query.buckets,
      });
      return res.json(report);
    }),
  );

  // Tenant self-registration queue. A decision creates the tenant and its
  // administrator in one step, then mails the applicant the outcome.
  router.get(
    '/platform/tenant-registrations',
    superadminRequired(db),
    asyncHandler(async (req, res) => {
      return res.json({ items: await listRegistrations(db, req.query.status) });
    }),
  );

  router.post(
    '/platform/tenant-registrations/:id/approve',
    superadminRequired(db),
    asyncHandler(async (req, res) => {
      const approved = await decideRegistration(db, req.params.id, req.user, {
        action: 'approve',
      });
      if (!approved) return res.status(404).json({ detail: 'No pending application with that id' });
      const applicant = await applicantOf(db, approved.id);
      const mail = applicant
        ? await notifyAddress(db, applicant.admin_email, {
            subject: '租户注册申请已批准',
            text: [
              `${approved.name} 的注册申请已批准。`,
              `登录地址：/login（租户标识 ${approved.slug}）`,
              `管理员账号：${approved.admin_username}`,
              '请用申请时填写的密码登录。',
            ].join('\n'),
          })
        : { ok: false, reason: 'applicant not found' };
      return res.json({ ...approved, notification: mail.ok ? 'sent' : 'failed' });
    }),
  );

  // Repair a pending application before approving it again. Approval can
  // fail on the applicant's account (an address already in use, a name taken
  // in the tenant it just created); this is how the operator fixes that
  // without asking the applicant to register a second time.
  router.put(
    '/platform/tenant-registrations/:id',
    superadminRequired(db),
    asyncHandler(async (req, res) => {
      const updated = await updatePendingApplicant(db, req.params.id, req.body || {});
      if (!updated) return res.status(404).json({ detail: '没有这条待审申请' });
      await writeAudit(db, {
        action: 'platform.tenant_registration.updated',
        resourceType: 'tenant_registration',
        resourceId: updated.id,
        details: { admin_username: updated.admin_username, admin_email: updated.admin_email },
        userId: req.user.id,
        ip: req.ip,
      });
      return res.json(updated);
    }),
  );

  router.post(
    '/platform/tenant-registrations/:id/reject',
    superadminRequired(db),
    asyncHandler(async (req, res) => {
      const rejected = await decideRegistration(db, req.params.id, req.user, {
        action: 'reject',
        reason: (req.body || {}).reason,
      });
      if (!rejected) return res.status(404).json({ detail: 'No pending application with that id' });
      const applicant = await applicantOf(db, rejected.id);
      const mail = applicant
        ? await notifyAddress(db, applicant.admin_email, {
            subject: '租户注册申请未通过',
            text: [`${rejected.name} 的注册申请未通过。`, `原因：${rejected.reject_reason || '未说明'}`].join('\n'),
          })
        : { ok: false, reason: 'applicant not found' };
      return res.json({ ...rejected, notification: mail.ok ? 'sent' : 'failed' });
    }),
  );

  // The instance's own settings: the address it is reached at and the origins
  // allowed to call it. The platform administrator is the only one who may
  // change them — the address is what every link the instance hands out is
  // built from, and the allow-list is what says who may call it.
  router.get(
    '/platform/settings',
    superadminRequired(db),
    asyncHandler(async (_req, res) => {
      return res.json(await readSettings(db));
    }),
  );

  router.put(
    '/platform/settings',
    superadminRequired(db),
    asyncHandler(async (req, res) => {
      const saved = await saveSettings(db, req.body || {}, { userId: req.user.id });
      await writeAudit(db, {
        action: 'platform.settings.updated',
        resourceType: 'platform_settings',
        resourceId: 'platform',
        details: {
          access_domain: saved.access_domain,
          cors_origins: saved.cors_origins.join(', '),
        },
        userId: req.user.id,
        ip: req.ip,
      });
      return res.json(saved);
    }),
  );

  /**
   * Send a test message with the currently saved SMTP settings. Delivery is
   * best-effort and the answer is explicit about what it proves: a server that
   * accepted the message is not a guarantee that it reached the inbox. The
   * recipient is supplied by the operator — admin_emails may still be empty
   * before the first registration arrives.
   */
  router.post(
    '/platform/settings/test-email',
    superadminRequired(db),
    asyncHandler(async (req, res) => {
      const result = await testDelivery(db, (req.body || {}).to);
      return res.json(result);
    }),
  );

  return router;
}

module.exports = createPlatformRouter;
