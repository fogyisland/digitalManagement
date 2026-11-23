'use strict';

/**
 * The audit trail — the record of what people changed.
 *
 * One row per change: who made it, when, against what, and in which tenant.
 *
 * The trail spans both layers, and the tenant is what tells them apart:
 *
 *   - a tenant's own changes belong to that tenant, and that tenant's
 *     administrator reads them
 *   - the platform layer's changes — a tenant created, an account moved —
 *     belong to no tenant. They are recorded against the wildcard `*`, so
 *     deleting a tenant does not erase the record that it was deleted.
 *
 * The request log (`request-log.js`) is the other half of the story: it says
 * what the instance was *asked* to do, this says what a person *changed*.
 */

const { nanoid } = require('nanoid');
const { ALL_TENANTS } = require('./tenant');

/**
 * The actions the trail records.
 *
 * The names are grouped by the thing that was changed — `asset.created`,
 * `category.deleted` — so a reader can filter by resource without knowing the
 * verbs. The platform layer's actions keep their `platform.` prefix, because
 * they happen one layer above the tenants.
 */
const AUDIT_ACTIONS = [
  'asset.created',
  'asset.updated',
  'asset.deleted',
  'asset.restored',
  'category.created',
  'category.updated',
  'category.deleted',
  'tag.created',
  'tag.updated',
  'tag.deleted',
  'user.created',
  'user.updated',
  'user.deleted',
  'user.password_reset',
  'apikey.created',
  'apikey.updated',
  'apikey.deleted',
  'webhook.created',
  'webhook.updated',
  'webhook.deleted',
  'platform.tenant.created',
  'platform.tenant.updated',
  'platform.tenant.deleted',
  'platform.account.updated',
];

/**
 * Write one entry into the audit trail.
 *
 * The tenant is part of the entry, not a detail of it: an entry that names no
 * tenant belongs to the platform's own actions, which outlive the tenant they
 * were made against.
 *
 * A trail that can break the operation it records is worse than no trail: the
 * change has already happened by the time this runs, so a failure here is
 * reported and dropped rather than raised.
 *
 * ## 为什么失败不能抛出去
 *
 * 顺序永远是先改、后记：改完的那一刻，资产已经在库里了，标签已经存在了，
 * 账号已经建好了。这时候 INSERT 失败，抛出去只会做一件事——让接口对一件
 * **已经成功** 的事回答 500。
 *
 * 读者看到 500 会重试，重试才会造出那条重复的记录。
 *
 * 所以这一条记录写不进去，就写不进去：改动照旧成立，丢掉的那条记在日志
 * 里，运维看得见。仅此而已。
 *
 * @param {object} db
 * @param {{action: string, resourceType: string, resourceId?: string,
 *          details?: object, tenantId?: string, userId?: string, ip?: string}} entry
 * @returns {Promise<void>}
 */
async function writeAudit(db, entry) {
  try {
    await db
      .prepare(
        `INSERT INTO audit_logs (id, tenant_id, user_id, action, resource_type, resource_id, details, ip_address, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, NOW())`,
      )
      .run(
        nanoid(),
        entry.tenantId ? String(entry.tenantId) : ALL_TENANTS,
        entry.userId || null,
        String(entry.action),
        String(entry.resourceType),
        entry.resourceId ? String(entry.resourceId) : null,
        entry.details ? JSON.stringify(entry.details) : null,
        entry.ip ? String(entry.ip) : null,
      );
  } catch (error) {
    // The change already happened. Raising here would answer 500 for work
    // that succeeded, and the reader's retry is what creates the duplicate.
    console.warn(
      '[audit] could not write the trail entry:',
      error instanceof Error ? error.message : error,
    );
  }
}

/**
 * Record a change that was made through a request.
 *
 * The tenant comes from the request's scope — the same scope the change was
 * made in — so an entry cannot end up in a tenant the change did not happen
 * in. For a write, that scope is always one concrete tenant: a write that
 * resolved no tenant was refused before it ran.
 *
 * @param {object} db
 * @param {import('express').Request} req
 * @param {{action: string, resourceType: string, resourceId?: string, details?: object}} entry
 * @returns {Promise<void>}
 */
async function auditAction(db, req, entry) {
  const scope = req.tenantScope;
  await writeAudit(db, {
    tenantId: scope ? scope.tenantId : ALL_TENANTS,
    userId: req.user ? req.user.id : null,
    ip: req.ip,
    ...entry,
  });
}

/**
 * The trail of one tenant, newest first.
 *
 * The wildcard names the **platform's own** actions — the ones recorded against
 * the wildcard tenant, which belong to no tenant. Every other tenant asks for
 * its own trail and gets exactly that.
 *
 * `allTenants` is a different thing: it asks for the whole platform's trail,
 * every tenant's rows together. The scope that reaches every tenant wants
 * that; the platform console's own audit tab wants the wildcard rows.
 *
 * A `userId` narrows the trail further, to the actions of one account: that
 * is what a member of the tenant sees, because a shared workspace's trail is
 * the administrator's to read and the member's own is theirs.
 *
 * The trail is paged: `limit` says how many rows this window holds, `offset`
 * says where it starts, and the answer carries the `total` — so a reader can
 * see how much there is and reach the rows past the first window.
 *
 * @param {object} db
 * @param {{tenantId?: string, allTenants?: boolean, userId?: string, limit?: number, offset?: number}} options
 * @returns {Promise<{items: object[], total: number}>}
 */
async function listAudit(db, options = {}) {
  const tenantId = String(options.tenantId === undefined ? ALL_TENANTS : options.tenantId).trim();
  const allTenants = Boolean(options.allTenants);
  const userId = options.userId ? String(options.userId) : '';
  const limit = Math.min(Math.max(Number(options.limit) || 100, 1), 500);
  const offset = Math.max(Number(options.offset) || 0, 0);

  // The statements are written out rather than assembled: a WHERE clause that
  // only exists at runtime cannot be audited, and this is the query whose
  // scope decides who may read whose trail.
  //
  // Each branch asks the same question twice — once for the rows and once for
  // the count — because the count has to answer the *same* question. A count
  // taken from a different scope would report a total that does not match the
  // rows beside it.
  let rows;
  let counted;
  if (allTenants) {
    rows = await db
      // tenant-lint: allow the whole platform's trail spans every tenant
      .prepare(
        `SELECT a.id, a.tenant_id, a.user_id, a.action, a.resource_type, a.resource_id,
                a.details, a.ip_address, a.created_at, u.username
           FROM audit_logs a
           LEFT JOIN users u ON u.id = a.user_id
          ORDER BY a.created_at DESC, a.id DESC
          LIMIT ? OFFSET ?`,
      )
      .all(limit, offset);
    counted = await db
      // tenant-lint: allow the whole platform's trail spans every tenant
      .prepare('SELECT COUNT(*) AS c FROM audit_logs')
      .get();
  } else if (tenantId === ALL_TENANTS) {
    rows = await db
      .prepare(
        `SELECT a.id, a.tenant_id, a.user_id, a.action, a.resource_type, a.resource_id,
                a.details, a.ip_address, a.created_at, u.username
           FROM audit_logs a
           LEFT JOIN users u ON u.id = a.user_id
          WHERE a.tenant_id = ?
          ORDER BY a.created_at DESC, a.id DESC
          LIMIT ? OFFSET ?`,
      )
      .all(ALL_TENANTS, limit, offset);
    counted = await db
      .prepare('SELECT COUNT(*) AS c FROM audit_logs WHERE tenant_id = ?')
      .get(ALL_TENANTS);
  } else if (userId) {
    rows = await db
      .prepare(
        `SELECT a.id, a.tenant_id, a.user_id, a.action, a.resource_type, a.resource_id,
                a.details, a.ip_address, a.created_at, u.username
           FROM audit_logs a
           LEFT JOIN users u ON u.id = a.user_id
          WHERE a.tenant_id = ? AND a.user_id = ?
          ORDER BY a.created_at DESC, a.id DESC
          LIMIT ? OFFSET ?`,
      )
      .all(tenantId, userId, limit, offset);
    counted = await db
      .prepare('SELECT COUNT(*) AS c FROM audit_logs WHERE tenant_id = ? AND user_id = ?')
      .get(tenantId, userId);
  } else {
    rows = await db
      .prepare(
        `SELECT a.id, a.tenant_id, a.user_id, a.action, a.resource_type, a.resource_id,
                a.details, a.ip_address, a.created_at, u.username
           FROM audit_logs a
           LEFT JOIN users u ON u.id = a.user_id
          WHERE a.tenant_id = ?
          ORDER BY a.created_at DESC, a.id DESC
          LIMIT ? OFFSET ?`,
      )
      .all(tenantId, limit, offset);
    counted = await db
      .prepare('SELECT COUNT(*) AS c FROM audit_logs WHERE tenant_id = ?')
      .get(tenantId);
  }

  return {
    items: rows.map((row) => ({
      id: row.id,
      tenant_id: row.tenant_id,
      user_id: row.user_id,
      username: row.username,
      action: row.action,
      resource_type: row.resource_type,
      resource_id: row.resource_id,
      details: row.details,
      ip_address: row.ip_address,
      created_at: row.created_at,
    })),
    total: Number(counted.c),
  };
}

module.exports = {
  AUDIT_ACTIONS,
  writeAudit,
  auditAction,
  listAudit,
};
