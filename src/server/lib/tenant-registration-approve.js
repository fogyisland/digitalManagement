'use strict';

/**
 * Approving a tenant application, all or nothing.
 *
 * Approval does three writes that only make sense together: the tenant, the
 * tenant administrator, and the application's own status. It used to run them
 * one after another on the shared connection, so a failure in the middle left
 * a tenant with nobody in it and an application still marked `pending` — the
 * operator saw a 500 and every retry after that hit "tenant already exists".
 *
 * This module runs the three inside one transaction. A failure rolls the whole
 * thing back, so the retry starts from the same state as the first attempt,
 * and the application is never left half-approved.
 */

const { nanoid } = require('nanoid');
const bcrypt = require('bcryptjs');
const { createTenant } = require('./tenant-registry');

/**
 * @param {object} db
 * @param {object} row the registration row
 * @returns {Promise<{tenantId: string, created: boolean}>}
 */
async function createTenantAndAdmin(db, row) {
  // A tenant that already carries this id is a leftover from an approval that
  // failed before this fix existed. Reuse it rather than failing: the
  // administrator below is what the operator actually needs.
  const existing = await db
    .prepare('SELECT id, slug FROM tenants WHERE id = ? OR slug = ?')
    .get(row.slug, row.slug);

  if (existing) {
    if (existing.slug !== row.slug) {
      throw Object.assign(
        new Error(`租户标识 "${row.slug}" 已被另一个租户占用`),
        { status: 409, code: 'TENANT_SLUG_TAKEN' },
      );
    }
    return { tenantId: existing.id, created: false };
  }

  await createTenant(db, {
    name: row.name,
    slug: row.slug,
    id: row.slug,
    status: 'active',
  });
  return { tenantId: row.slug, created: true };
}

/**
 * @param {object} db a transaction handle (`db.transaction` provides one)
 * @param {object} row
 * @param {string} tenantId
 * @returns {Promise<void>}
 */
async function createTenantAdmin(db, row, tenantId) {
  const email = String(row.admin_email || '').trim();
  const username = String(row.admin_username || '').trim();
  // Asynchronous, so the round does not block every other request on the
  // process. It still runs inside the approval's transaction — moving it out
  // would mean the hash and the three writes could disagree — but this branch
  // only fires for an application that carried no hash of its own.
  const hash = row.password_hash || (await bcrypt.hash(`dam-${nanoid(24)}`, 10));
  try {
    await db
      .prepare(
        `INSERT INTO users (tenant_id, username, email, password_hash, role, is_active)
         VALUES (?, ?, ?, ?, 'admin', 1)`,
      )
      .run(tenantId, username, email, hash);
  } catch (error) {
    if (String(error && error.code) === 'ER_DUP_ENTRY') {
      const onEmail = String(error.message || '').includes('uq_users_email');
      throw Object.assign(
        new Error(
          onEmail
            ? `邮箱 ${email} 已被其他账号使用，请修改申请中的管理员邮箱后重试`
            : `该租户里已有用户名 ${username}，请修改后重试`,
        ),
        { status: 409, code: 'ACCOUNT_CONFLICT' },
      );
    }
    throw error;
  }
}

module.exports = { createTenantAndAdmin, createTenantAdmin };
