'use strict';

/**
 * Tenant self-registration applications.
 *
 * A registration is not a tenant and its applicant is not an account until a
 * platform administrator approves it. The password is hashed at submission
 * time so the operator does not have to choose one later, but no user row is
 * written before approval — a pending application cannot sign in.
 */

const crypto = require('node:crypto');
const bcrypt = require('bcryptjs');
const { nanoid } = require('nanoid');
const { createTenant } = require('./tenant-registry');

const REGISTRATION_STATUSES = ['pending', 'approved', 'rejected'];

const PUBLIC_COLUMNS =
  'id, name, slug, admin_username, admin_email, status, reject_reason, tenant_id, created_at, reviewed_at';

/** The columns an applicant may see about their own application. */
const APPLICANT_COLUMNS =
  'id, name, slug, status, reject_reason, tenant_id, created_at, reviewed_at';

/** The raw token is shown once; only its digest is stored. */
function hashStatusToken(token) {
  return crypto.createHash('sha256').update(String(token)).digest('hex');
}

/**
 * @param {object} input
 * @returns {{name: string, slug: string, admin_username: string,
 *            admin_email: string, password: string}}
 * @throws {Error & {status: number, code: string}} 400 when a value is not usable
 */
function normalizeInput(input) {
  const data = input || {};
  const name = String(data.name || '').trim();
  const slug = String(data.slug || '').trim().toLowerCase();
  const adminUsername = String(data.admin_username || '').trim();
  const adminEmail = String(data.admin_email || '').trim().toLowerCase();
  const password = String(data.password || '');
  const fail = (code, detail) => {
    throw Object.assign(new Error(detail), { status: 400, code });
  };
  if (name.length < 2 || name.length > 191) fail('BAD_TENANT_NAME', '租户名称长度必须在 2 到 191 之间');
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug)) {
    fail('BAD_SLUG', '租户标识只能是小写字母、数字和连字符，且不能以连字符开头或结尾');
  }
  if (!adminUsername || adminUsername.length > 191) fail('BAD_USERNAME', '管理员用户名不能为空');
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(adminEmail)) fail('BAD_EMAIL', '管理员邮箱格式不正确');
  if (password.length < 10 || !/[A-Za-z]/.test(password) || !/\d/.test(password)) {
    fail('WEAK_PASSWORD', '密码至少 10 位，且同时包含字母和数字');
  }
  return {
    name,
    slug,
    admin_username: adminUsername,
    admin_email: adminEmail,
    password,
  };
}

/**
 * Submit an application. It is returned as pending; no tenant and no account
 * is created yet.
 *
 * @param {object} db
 * @param {object} input
 * @returns {Promise<object>} the pending application
 */
async function submitRegistration(db, input) {
  const values = normalizeInput(input);
  const taken = await db
    .prepare('SELECT id FROM tenants WHERE id = ? OR slug = ? OR name = ?')
    .get([values.slug, values.slug, values.name]);
  if (taken) {
    throw Object.assign(new Error('A tenant with that name or id already exists'), {
      status: 409,
      code: 'TENANT_EXISTS',
    });
  }
  const pending = await db
    .prepare('SELECT id FROM tenant_registrations WHERE (slug = ? OR name = ?) AND status = ?')
    .get([values.slug, values.name, 'pending']);
  if (pending) {
    throw Object.assign(new Error('An application with that name or id is already pending'), {
      status: 409,
      code: 'REGISTRATION_EXISTS',
    });
  }

  const id = nanoid();
  const statusToken = nanoid(32);
  await db
    .prepare(
      `INSERT INTO tenant_registrations
         (id, name, slug, admin_username, admin_email, password_hash,
          status_token_hash, status, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', NOW())`,
    )
    .run([
      id,
      values.name,
      values.slug,
      values.admin_username,
      values.admin_email,
      bcrypt.hashSync(values.password, 10),
      hashStatusToken(statusToken),
    ]);
  const row = await db
    .prepare(`SELECT ${PUBLIC_COLUMNS} FROM tenant_registrations WHERE id = ?`)
    .get(id);
  // The raw token goes back to the applicant exactly once. It is never stored
  // in clear text and never returned by any list or read route.
  return { ...row, status: 'pending', status_token: statusToken };
}

/**
 * @param {object} db
 * @param {string} [statusFilter]
 * @returns {Promise<object[]>}
 */
async function listRegistrations(db, statusFilter) {
  const valid = REGISTRATION_STATUSES.includes(String(statusFilter));
  // tenant-lint: allow tenant applications are platform-level rows, not tenant data
  const sql = valid
    ? `SELECT ${PUBLIC_COLUMNS} FROM tenant_registrations WHERE status = ? ORDER BY created_at DESC`
    : `SELECT ${PUBLIC_COLUMNS} FROM tenant_registrations ORDER BY created_at DESC`;
  const rows = valid ? await db.prepare(sql).all(String(statusFilter)) : await db.prepare(sql).all();
  return rows.map((row) => ({ ...row, status: row.status || 'pending' }));
}

/**
 * Approve or reject an application. Approval creates the tenant (with its
 * starter catalogue) and the tenant administrator in one step.
 *
 * @param {object} db
 * @param {string} id
 * @param {{id: number}} admin
 * @param {{action: 'approve'|'reject', reason?: string}} decision
 * @returns {Promise<object|null>} the updated application
 */
async function decideRegistration(db, id, admin, decision) {
  const row = await db
    .prepare('SELECT * FROM tenant_registrations WHERE id = ?')
    .get(String(id));
  if (!row || row.status !== 'pending') return null;

  if (decision.action === 'approve') {
    // A tenant that already carries this id is either a half-finished
    // approval (the tenant was created, the administrator step failed) or a
    // tenant somebody made by hand. Both are recoverable: reuse the row
    // instead of failing, and let the account step say what is wrong.
    const existing = await db
      .prepare('SELECT id, name, slug, status FROM tenants WHERE id = ? OR slug = ?')
      .get(row.slug, row.slug);

    let tenantId = row.slug;
    if (existing) {
      tenantId = existing.id;
      // Another tenant took the slug for a different id — nothing sensible can
      // be done here, so the operator is told exactly that.
      if (existing.slug !== row.slug) {
        throw Object.assign(
          new Error(`租户标识 "${row.slug}" 已被另一个租户占用`),
          { status: 409, code: 'TENANT_SLUG_TAKEN' },
        );
      }
    } else {
      await createTenant(db, {
        name: row.name,
        slug: row.slug,
        id: row.slug,
        status: 'active',
      });
    }

    // The account is the part that can still fail, and it must fail with a
    // sentence the operator can act on. The registration stays `pending` in
    // that case, so the same button works after the address is freed.
    try {
      await db
        .prepare(
          `INSERT INTO users (tenant_id, username, email, password_hash, role, is_active)
           VALUES (?, ?, ?, ?, 'admin', 1)`,
        )
        .run(tenantId, row.admin_username, row.admin_email, row.password_hash);
    } catch (error) {
      if (String(error && error.code) === 'ER_DUP_ENTRY') {
        // Keep the half-made tenant but say which value blocked it: the
        // common case is an address that already belongs to an account, and
        // the operator can change it on the application before retrying.
        throw Object.assign(
          new Error(
            error.message.includes('uq_users_email')
              ? `邮箱 ${row.admin_email} 已被其他账号使用，请修改申请中的管理员邮箱后重试`
              : `该租户里已有用户名 ${row.admin_username}，请修改后重试`,
          ),
          { status: 409, code: 'ACCOUNT_CONFLICT', tenant_id: tenantId },
        );
      }
      throw error;
    }

    await db
      .prepare(
        "UPDATE tenant_registrations SET status = 'approved', tenant_id = ?, reviewed_at = NOW() WHERE id = ?",
      )
      .run(tenantId, row.id);
  } else {
    await db
      .prepare(
        "UPDATE tenant_registrations SET status = 'rejected', reject_reason = ?, reviewed_at = NOW() WHERE id = ?",
      )
      .run(String(decision.reason || '').trim().slice(0, 255) || '申请被拒绝', row.id);
  }
  await db
    .prepare(
      `INSERT INTO audit_logs (id, tenant_id, user_id, action, resource_type, resource_id, details, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, NOW())`,
    )
    .run(
      nanoid(),
      '*',
      admin.id,
      decision.action === 'approve' ? 'platform.tenant_registration.approved' : 'platform.tenant_registration.rejected',
      'tenant_registration',
      row.id,
      JSON.stringify({ name: row.name, slug: row.slug, admin_email: row.admin_email }),
    );
  return db
    .prepare(`SELECT ${PUBLIC_COLUMNS} FROM tenant_registrations WHERE id = ?`)
    .get(row.id);
}

/**
 * The account the applicant chose, for the approval notice.
 *
 * @param {object} db
 * @param {string} id
 * @returns {Promise<{admin_email: string, admin_username: string}|null>}
 */
async function applicantOf(db, id) {
  return db
    .prepare('SELECT admin_email, admin_username FROM tenant_registrations WHERE id = ?')
    .get(String(id)) || null;
}

/**
 * Look up an application by its id **and** the private token handed to the
 * applicant at submission. An email address alone is never enough: it is not
 * a secret and anyone could type one in. A wrong token is indistinguishable
 * from an unknown id.
 *
 * @param {object} db
 * @param {string} id
 * @param {string} token
 * @returns {Promise<object|null>}
 */
async function statusForApplicant(db, id, token) {
  const applicationId = String(id || '').trim();
  const rawToken = String(token || '').trim();
  if (!applicationId || !rawToken) return null;
  const row = await db
    .prepare(
      `SELECT ${APPLICANT_COLUMNS} FROM tenant_registrations
       WHERE id = ? AND status_token_hash = ?`,
    )
    .get([applicationId, hashStatusToken(rawToken)]);
  if (!row) return null;
  return { ...row, status: row.status || 'pending' };
}

module.exports = {
  REGISTRATION_STATUSES,
  submitRegistration,
  listRegistrations,
  decideRegistration,
  applicantOf,
  statusForApplicant,
};
