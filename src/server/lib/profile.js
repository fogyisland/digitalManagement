'use strict';

/**
 * One person's own profile — the numbers behind `/app/profile`.
 *
 * A tenant administrator is also a person: they have a personal library, a
 * personal storage allowance and their own credentials. Putting those numbers
 * only on an admin-only page meant the administrator could not see their own
 * usage, and everyone else had no page at all.
 *
 * So this describes **one account inside one tenant**, and it says nothing
 * about the tenant's configuration. The tenant-level numbers (total quota,
 * storage backend, webhooks) live on 偏好设置 and are admin-only.
 *
 * Everything is read by `id` and `tenant_id` together: a person's usage is
 * their own, and a row that belongs to another tenant is not theirs to see.
 */

const { quotaInfo } = require('./quota');

/**
 * Personal content, counted the way the library counts it.
 *
 * `assets` and `bytes` are the live library; `trashed` is what sits in the
 * recycle bin. Both are charged against the same allowance, so both are
 * reported — a person who deleted everything and still sees "full" needs to
 * know why.
 *
 * @param {object} db
 * @param {string} tenantId
 * @param {number|string} userId
 * @returns {Promise<object>}
 */
async function personalContent(db, tenantId, userId) {
  // tenant-lint: allow a person's content is counted inside their own tenant
  const assets = await db
    .prepare(
      `SELECT
         COUNT(*) AS total,
         SUM(CASE WHEN status = 'deleted' THEN 1 ELSE 0 END) AS trashed,
         SUM(CASE WHEN status != 'deleted' AND library_kind = 'personal' THEN 1 ELSE 0 END) AS personal,
         SUM(CASE WHEN status != 'deleted' AND library_kind = 'company' THEN 1 ELSE 0 END) AS company,
         COALESCE(SUM(CASE WHEN status != 'deleted' THEN file_size ELSE 0 END), 0) AS bytes
       FROM assets
       WHERE tenant_id = ? AND owner_user_id = ?`,
    )
    .get(tenantId, userId);

  // The credentials this person holds. They are personal by construction —
  // an API key speaks for its maker — so the counts belong on this page.
  // tenant-lint: allow a person's credentials are counted inside their own tenant
  const credentials = await db
    .prepare(
      `SELECT
         (SELECT COUNT(*) FROM api_keys WHERE tenant_id = ? AND user_id = ? AND is_active = 1) AS api_keys,
         (SELECT COUNT(*) FROM mcp_tokens WHERE tenant_id = ? AND user_id = ?) AS mcp_tokens,
         (SELECT COUNT(*) FROM personal_workflows WHERE tenant_id = ? AND user_id = ?) AS workflows
       FROM DUAL`,
    )
    .get(tenantId, userId, tenantId, userId, tenantId, userId);

  return {
    assets: Number(assets.total || 0),
    trashed_assets: Number(assets.trashed || 0),
    personal_assets: Number(assets.personal || 0),
    company_assets: Number(assets.company || 0),
    storage_bytes: Number(assets.bytes || 0),
    api_keys: Number(credentials.api_keys || 0),
    mcp_tokens: Number(credentials.mcp_tokens || 0),
    workflows: Number(credentials.workflows || 0),
  };
}

/**
 * The whole profile of one account.
 *
 * @param {object} db
 * @param {{id: number|string, tenant_id: string}} user the signed-in account
 * @returns {Promise<object>}
 */
async function profileFor(db, user) {
  const content = await personalContent(db, user.tenant_id, user.id);
  const quota = await quotaInfo(db, user.tenant_id, user.id);
  return {
    // Whose usage this is. The name is repeated here so the page can say
    // "这是 fogyisland 的个人空间" without a second round trip.
    // tenant-lint: allow the account is read inside its own tenant
    user: await db
      .prepare(
        'SELECT id, username, email, display_name, role, is_active, tenant_id, quota_bytes, last_login_at, created_at FROM users WHERE id = ? AND tenant_id = ?',
      )
      .get(user.id, user.tenant_id),
    content,
    quota,
  };
}

module.exports = { profileFor, personalContent };
