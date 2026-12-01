'use strict';

/**
 * Repairing a tenant application before it is approved.
 *
 * Approval can fail after the tenant row already exists — most often because
 * the applicant's address already belongs to another account. The application
 * stays `pending` so the button can be used again, but only if the conflict
 * can be corrected. This lets the platform administrator fix the applicant's
 * username or address without asking them to register again.
 */

const { duplicateDetail } = require('./error-response');

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/**
 * @param {object} db
 * @param {string} id
 * @param {{admin_username?: string, admin_email?: string}} change
 * @returns {Promise<object|null>} the updated application, or null when there is none
 */
async function updatePendingApplicant(db, id, change) {
  // tenant-lint: allow the platform layer edits a pending application of any tenant
  const row = await db
    .prepare('SELECT id, status FROM tenant_registrations WHERE id = ?')
    .get(String(id));
  if (!row || row.status !== 'pending') return null;

  const username = change.admin_username === undefined
    ? undefined
    : String(change.admin_username || '').trim();
  const email = change.admin_email === undefined
    ? undefined
    : String(change.admin_email || '').trim();

  if (username !== undefined && (username.length === 0 || username.length > 191)) {
    throw Object.assign(new Error('管理员用户名不能为空，且不超过 191 个字符'), {
      status: 400,
      code: 'BAD_USERNAME',
    });
  }
  if (email !== undefined && !EMAIL_RE.test(email)) {
    throw Object.assign(new Error('管理员邮箱格式不正确'), {
      status: 400,
      code: 'BAD_EMAIL',
    });
  }

  try {
    // tenant-lint: allow the update is scoped by the application's own id
    await db
      .prepare(
        `UPDATE tenant_registrations
            SET admin_username = COALESCE(?, admin_username),
                admin_email = COALESCE(?, admin_email)
          WHERE id = ?`,
      )
      .run(username ?? null, email ?? null, row.id);
  } catch (error) {
    if (String(error && error.code) === 'ER_DUP_ENTRY') {
      throw Object.assign(new Error(duplicateDetail(error)), {
        status: 409,
        code: 'ACCOUNT_CONFLICT',
      });
    }
    throw error;
  }

  // tenant-lint: allow the read is scoped by the application's own id
  return db
    .prepare('SELECT id, name, slug, admin_username, admin_email, status FROM tenant_registrations WHERE id = ?')
    .get(row.id);
}

module.exports = { updatePendingApplicant };
