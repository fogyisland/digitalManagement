'use strict';

/**
 * Per-person and per-tenant storage quotas.
 *
 * The platform administrator sets a tenant's total quota and the default
 * quota each person in it gets (`tenants.quota_bytes`,
 * `tenants.default_user_quota_bytes`). A tenant administrator can then give a
 * person a different allowance (`users.quota_bytes`); a NULL user quota means
 * "use the tenant default". A NULL tenant quota means unlimited, which keeps
 * databases created before this release working unchanged.
 *
 * Content is owned by a person, so usage is charged to `owner_user_id`, not to
 * the tenant as a whole. The tenant total is checked as well: one person's
 * allowance cannot push the whole tenant past its ceiling.
 */

const GIB = 1024 * 1024 * 1024;
const DEFAULT_TENANT_QUOTA_BYTES = GIB;
const DEFAULT_USER_QUOTA_BYTES = Math.floor(GIB / 4);

/** Parse a quota supplied by an operator. Bytes; `null` means unlimited. */
function normalizeQuotaBytes(value) {
  if (value === null || value === undefined || value === '') return null;
  const bytes = Math.floor(Number(value));
  if (!Number.isFinite(bytes) || bytes < 0) {
    throw Object.assign(new Error('quota must be a non-negative number of bytes'), {
      status: 400,
      code: 'BAD_QUOTA',
    });
  }
  return bytes;
}

/**
 * Resolve the effective allowance of a person inside a tenant.
 *
 * @param {{quota_bytes?: number|null}} tenant
 * @param {{quota_bytes?: number|null}} user
 * @returns {number|null} null = unlimited
 */
function userQuotaBytes(tenant, user) {
  if (user && user.quota_bytes !== null && user.quota_bytes !== undefined) {
    return Number(user.quota_bytes);
  }
  if (tenant && tenant.default_user_quota_bytes !== null && tenant.default_user_quota_bytes !== undefined) {
    return Number(tenant.default_user_quota_bytes);
  }
  return DEFAULT_USER_QUOTA_BYTES;
}

/**
 * Sum the non-deleted bytes charged to a person (or to the whole tenant).
 * `ownerId` omitted means the tenant total.
 *
 * @param {object} db
 * @param {string} tenantId
 * @param {number|string|null} [ownerId]
 * @returns {Promise<number>}
 */
async function usedBytes(db, tenantId, ownerId) {
  // tenant-lint: allow quota reads are scoped by the tenant they measure
  const row = ownerId
    ? await db
        .prepare(
          'SELECT COALESCE(SUM(file_size), 0) AS used FROM assets WHERE tenant_id = ? AND owner_user_id = ? AND status != ?',
        )
        .get(tenantId, ownerId, 'deleted')
    : await db
        .prepare(
          'SELECT COALESCE(SUM(file_size), 0) AS used FROM assets WHERE tenant_id = ? AND status != ?',
        )
        .get(tenantId, 'deleted');
  return Number((row && row.used) || 0);
}

/**
 * Refuse a write that would cross either ceiling. Called before any bytes are
 * written, so a refused upload leaves no file and no row.
 *
 * @param {object} db
 * @param {string} tenantId
 * @param {number|string|null} ownerId
 * @param {number} addedBytes
 * @returns {Promise<void>}
 * @throws {Error & {status: number, code: string}} 413 QUOTA_EXCEEDED
 */
async function assertQuota(db, tenantId, ownerId, addedBytes) {
  // tenant-lint: allow the tenant row is the quota authority for its own scope
  const tenant = await db.prepare('SELECT quota_bytes, default_user_quota_bytes FROM tenants WHERE id = ?').get(tenantId);
  const tenantLimit = tenant && tenant.quota_bytes !== null && tenant.quota_bytes !== undefined
    ? Number(tenant.quota_bytes)
    : null;
  if (tenantLimit !== null) {
    const current = await usedBytes(db, tenantId, null);
    if (current + addedBytes > tenantLimit) {
      const error = new Error('租户空间配额不足');
      error.status = 413;
      error.code = 'TENANT_QUOTA_EXCEEDED';
      throw error;
    }
  }
  if (ownerId) {
    // tenant-lint: allow the user row is read to resolve that person's quota
    const user = await db.prepare('SELECT quota_bytes FROM users WHERE id = ?').get(ownerId);
    const limit = userQuotaBytes(tenant || {}, user || {});
    if (limit !== null) {
      const current = await usedBytes(db, tenantId, ownerId);
      if (current + addedBytes > limit) {
        const error = new Error('个人空间配额不足');
        error.status = 413;
        error.code = 'USER_QUOTA_EXCEEDED';
        throw error;
      }
    }
  }
}

/**
 * The numbers the console shows: used, tenant ceiling and person ceiling.
 *
 * @param {object} db
 * @param {string} tenantId
 * @param {number|string|null} ownerId
 * @returns {Promise<object>}
 */
async function quotaInfo(db, tenantId, ownerId) {
  // tenant-lint: allow quota reads are scoped by the tenant they measure
  const tenant = await db.prepare('SELECT quota_bytes, default_user_quota_bytes FROM tenants WHERE id = ?').get(tenantId);
  const tenantLimit = tenant && tenant.quota_bytes !== null && tenant.quota_bytes !== undefined
    ? Number(tenant.quota_bytes)
    : null;
  // tenant-lint: allow the user row is read to resolve that person's quota
  const user = ownerId ? await db.prepare('SELECT quota_bytes FROM users WHERE id = ?').get(ownerId) : null;
  return {
    tenant_used_bytes: await usedBytes(db, tenantId, null),
    tenant_quota_bytes: tenantLimit,
    user_used_bytes: ownerId ? await usedBytes(db, tenantId, ownerId) : 0,
    user_quota_bytes: ownerId ? userQuotaBytes(tenant || {}, user || {}) : null,
  };
}

module.exports = {
  GIB,
  DEFAULT_TENANT_QUOTA_BYTES,
  DEFAULT_USER_QUOTA_BYTES,
  normalizeQuotaBytes,
  userQuotaBytes,
  usedBytes,
  assertQuota,
  quotaInfo,
};
