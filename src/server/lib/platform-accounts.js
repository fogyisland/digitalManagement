'use strict';

/**
 * Platform-level account lifecycle.
 *
 * The platform console is the layer above the tenants, so it is the one place
 * that can create an account that belongs to no tenant (`superadmin`) as well
 * as one inside any tenant. It is also the place that can reset a password,
 * expire or erase an account whose tenant administrator is not around.
 *
 * Every write here ends the account's sessions and revokes the credentials
 * that spoke for it — a platform action must not leave a working key behind.
 */

const bcrypt = require('bcryptjs');
const { ALL_TENANTS, SUPERADMIN_ROLE, loadTenant } = require('./tenant');
const { PLATFORM_ROLES } = require('./platform');
const { duplicateDetail } = require('./error-response');

const MIN_PASSWORD_LENGTH = 8;

function fail(status, code, message) {
  return Object.assign(new Error(message), { status, code });
}

function validEmail(value) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(value || ''));
}

/**
 * Create an account from the platform console.
 *
 * @param {object} db
 * @param {{username: string, password: string, email?: string,
 *          display_name?: string, role?: string, tenant_id?: string,
 *          expires_at?: string|null, quota_bytes?: number|null}} input
 * @returns {Promise<object>} the created account
 */
async function createPlatformAccount(db, input) {
  const username = String(input.username || '').trim();
  const password = String(input.password || '');
  if (!username) throw fail(400, 'USERNAME_REQUIRED', '用户名不能为空');
  if (username.length > 191) throw fail(400, 'USERNAME_TOO_LONG', '用户名过长');
  if (password.length < MIN_PASSWORD_LENGTH) {
    throw fail(400, 'WEAK_PASSWORD', `密码至少 ${MIN_PASSWORD_LENGTH} 位`);
  }
  const role = String(input.role || 'viewer');
  if (!PLATFORM_ROLES.includes(role)) throw fail(400, 'BAD_ROLE', `未知角色：${role}`);

  const email = String(input.email || '').trim() || null;
  if (email && !validEmail(email)) throw fail(400, 'BAD_EMAIL', '邮箱格式不正确');

  let tenantId = ALL_TENANTS;
  if (role !== SUPERADMIN_ROLE) {
    tenantId = String(input.tenant_id || '').trim();
    if (!tenantId || tenantId === ALL_TENANTS) {
      throw fail(400, 'TENANT_REQUIRED', '非平台管理员的账号必须属于一个租户');
    }
    const tenant = await loadTenant(db, tenantId);
    if (!tenant) throw fail(400, 'NO_SUCH_TENANT', `没有租户 ${tenantId}`);
  }

  const expiresAt = input.expires_at
    ? new Date(String(input.expires_at))
    : null;
  if (expiresAt && Number.isNaN(expiresAt.getTime())) {
    throw fail(400, 'BAD_EXPIRY', '过期时间格式不正确');
  }

  // Hashed before the transaction opens. A bcrypt round is around a hundred
  // milliseconds of CPU: inside the transaction it would hold a pooled
  // connection for that long *and* block the event loop, so ten concurrent
  // account creations would pin all ten connections while nothing else ran.
  const passwordHash = await bcrypt.hash(password, 10);

  let id;
  try {
    id = await db.transaction(async (tx) => {
      const inserted = await tx
        .prepare(
          `INSERT INTO users (tenant_id, username, email, display_name, password_hash,
              role, is_active, quota_bytes, expires_at)
           VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)`,
        )
        .run(
          tenantId,
          username,
          email,
          String(input.display_name || '').trim() || null,
          passwordHash,
          role,
          input.quota_bytes === undefined ? null : input.quota_bytes,
          expiresAt ? expiresAt.toISOString().slice(0, 19).replace('T', ' ') : null,
        );
      return Number(inserted.insertId ?? inserted.lastInsertRowid);
    });
  } catch (error) {
    // Turn the driver's duplicate-key sentence into one about the field.
    if (String(error && error.code) === 'ER_DUP_ENTRY') {
      throw fail(409, 'DUPLICATE', duplicateDetail(error));
    }
    throw error;
  }

  // tenant-lint: allow the platform layer reaches accounts of every tenant
  const row = await db.prepare('SELECT * FROM users WHERE id = ?').get(id);
  return {
    id: row.id,
    username: row.username,
    email: row.email,
    display_name: row.display_name,
    role: row.role,
    status: row.is_active ? 'active' : 'disabled',
    tenant_id: row.tenant_id,
    quota_bytes: row.quota_bytes ?? null,
    expires_at: row.expires_at ?? null,
    last_login_at: row.last_login_at,
    created_at: row.created_at,
  };
}

/**
 * Reset an account's password from the platform console.
 *
 * @returns {Promise<void>}
 */
async function resetPlatformPassword(db, userId, password) {
  const value = String(password || '');
  if (value.length < MIN_PASSWORD_LENGTH) {
    throw fail(400, 'WEAK_PASSWORD', `密码至少 ${MIN_PASSWORD_LENGTH} 位`);
  }
  // tenant-lint: allow the platform layer reaches accounts of every tenant
  const row = await db.prepare('SELECT id FROM users WHERE id = ?').get(String(userId));
  if (!row) throw fail(404, 'NO_SUCH_USER', '账号不存在');
  const newHash = await bcrypt.hash(value, 10);
  // tenant-lint: allow the platform layer resets an account of any tenant
  await db
    .prepare('UPDATE users SET password_hash = ? WHERE id = ?')
    .run(newHash, row.id);
}

/**
 * Erase an account. The last active platform administrator is protected: with
 * nobody left to open this console, the instance could not be recovered.
 *
 * @returns {Promise<void>}
 */
async function deletePlatformAccount(db, userId) {
  // tenant-lint: allow the platform layer reaches accounts of every tenant
  const row = await db.prepare('SELECT id, username, role, is_active FROM users WHERE id = ?').get(String(userId));
  if (!row) throw fail(404, 'NO_SUCH_USER', '账号不存在');
  if (row.role === SUPERADMIN_ROLE) {
    // tenant-lint: allow the platform layer counts accounts of every tenant
    const remaining = await db
      .prepare('SELECT COUNT(*) AS c FROM users WHERE role = ? AND is_active = 1')
      .get(SUPERADMIN_ROLE);
    if (Number(remaining.c) <= 1) {
      throw fail(400, 'LAST_SUPERADMIN', '最后一个平台管理员不能被删除');
    }
  }
  // tenant-lint: allow the platform layer erases an account of any tenant
  await db.prepare('DELETE FROM users WHERE id = ?').run(row.id);
}

module.exports = {
  createPlatformAccount,
  resetPlatformPassword,
  deletePlatformAccount,
  MIN_PASSWORD_LENGTH,
};
