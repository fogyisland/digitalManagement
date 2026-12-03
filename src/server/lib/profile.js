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
const { databaseErrorBody, isCallerFault } = require('./error-response');
const { auditAction } = require('./audit');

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

/** How many folders the breakdown names before folding the rest into one line. */
const MAX_FOLDER_ROWS = 8;

/** The page's own limits; the columns are wider than these. */
const MAX_DISPLAY_NAME = 100;
const MAX_EMAIL = 191;
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/**
 * What a person's own space is filled with.
 *
 * `personalContent` answers "how much"; this answers "what". Both count the
 * same rows — the person's own, inside their own tenant — so the two sets of
 * numbers add up to each other on the page.
 *
 * Folders are folded to their **top-level** ancestor. Someone who files
 * everything under 「2026 / 11 月 / 人物」 thinks of that as one folder, and a
 * breakdown of every leaf would bury the big ones under the deep ones.
 *
 * @param {object} db
 * @param {string} tenantId
 * @param {number|string} userId
 * @returns {Promise<{by_type: object[], by_folder: object[]}>}
 */
async function personalUsage(db, tenantId, userId) {
  // tenant-lint: allow a person's content is counted inside their own tenant
  const byType = await db
    .prepare(
      `SELECT asset_type, COUNT(*) AS files, COALESCE(SUM(file_size), 0) AS bytes
         FROM assets
        WHERE tenant_id = ? AND owner_user_id = ? AND status != 'deleted'
        GROUP BY asset_type
        ORDER BY bytes DESC`,
    )
    .all(tenantId, userId);

  // tenant-lint: allow a person's content is counted inside their own tenant
  const byCategory = await db
    .prepare(
      `SELECT category_id, COUNT(*) AS files, COALESCE(SUM(file_size), 0) AS bytes
         FROM assets
        WHERE tenant_id = ? AND owner_user_id = ? AND status != 'deleted'
        GROUP BY category_id`,
    )
    .all(tenantId, userId);

  // The whole tenant's category list, not only the folders in use: folding
  // walks the parents, and a parent holding no files of its own is still the
  // answer to "which top-level folder is this?".
  // tenant-lint: allow the folder names come from the caller's own tenant
  const categories = await db
    .prepare('SELECT id, name, parent_id FROM categories WHERE tenant_id = ?')
    .all(tenantId);
  const parentOf = new Map(
    categories.map((row) => [
      String(row.id),
      row.parent_id === null || row.parent_id === undefined ? null : String(row.parent_id),
    ]),
  );
  const nameOf = new Map(categories.map((row) => [String(row.id), row.name]));

  const rootOf = (id) => {
    let current = String(id);
    const seen = new Set();
    // The guard is for a parent chain that loops back on itself: it must stop
    // rather than spin, and a folder that no longer exists simply has no parent.
    while (parentOf.get(current) != null && !seen.has(current)) {
      seen.add(current);
      current = parentOf.get(current);
    }
    return current;
  };

  const folders = new Map();
  for (const row of byCategory) {
    const isUnfiled = row.category_id === null || row.category_id === undefined;
    const root = isUnfiled ? null : rootOf(row.category_id);
    const key = root === null ? '' : root;
    const bucket = folders.get(key) || {
      category_id: root,
      name: root === null ? '未分类' : nameOf.get(key) || '已删除的目录',
      files: 0,
      bytes: 0,
    };
    bucket.files += Number(row.files || 0);
    bucket.bytes += Number(row.bytes || 0);
    folders.set(key, bucket);
  }

  const sorted = [...folders.values()].sort((left, right) => right.bytes - left.bytes);
  // A long tail of folders would push the panel past the end of the page, so
  // it is folded into one line rather than dropped — the numbers still add up.
  const head = sorted.slice(0, MAX_FOLDER_ROWS);
  const tail = sorted.slice(MAX_FOLDER_ROWS);
  if (tail.length > 0) {
    head.push({
      category_id: null,
      name: `其余 ${tail.length} 个目录`,
      files: tail.reduce((sum, folder) => sum + folder.files, 0),
      bytes: tail.reduce((sum, folder) => sum + folder.bytes, 0),
      is_other: true,
    });
  }

  return {
    by_type: byType.map((row) => ({
      key: String(row.asset_type || 'other'),
      files: Number(row.files || 0),
      bytes: Number(row.bytes || 0),
    })),
    by_folder: head,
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
  const usage = await personalUsage(db, user.tenant_id, user.id);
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
    usage,
  };
}

/**
 * A person edits their own account.
 *
 * Two fields, both the person's own business: the name shown beside their
 * account and the address notifications go to. There is no id in the request —
 * the row is the caller's, so one account can never reach another's.
 *
 * A field that is **absent** stays as it is. That matters: an address an
 * administrator set to something this door would refuse must not stop the
 * person from saving their display name.
 *
 * @param {object} db
 * @param {import('express').Request} req the caller, for the audit trail
 * @param {object} body
 * @returns {Promise<{row?: object, status?: number, error?: object}>}
 */
async function updateOwnProfile(db, req, body) {
  const { display_name: displayName, email } = body || {};
  if (displayName === undefined && email === undefined) {
    return { status: 400, error: { detail: '没有要修改的字段' } };
  }

  let nextDisplayName;
  if (displayName !== undefined) {
    const trimmed = String(displayName ?? '').trim();
    if (trimmed.length > MAX_DISPLAY_NAME) {
      return { status: 400, error: { detail: `显示名最多 ${MAX_DISPLAY_NAME} 个字符` } };
    }
    nextDisplayName = trimmed === '' ? null : trimmed;
  }

  let nextEmail;
  if (email !== undefined) {
    const trimmed = String(email ?? '').trim();
    if (trimmed.length > MAX_EMAIL) {
      return { status: 400, error: { detail: `邮箱最多 ${MAX_EMAIL} 个字符` } };
    }
    if (trimmed !== '' && !EMAIL_PATTERN.test(trimmed)) {
      return { status: 400, error: { detail: '邮箱格式不正确' } };
    }
    nextEmail = trimmed === '' ? null : trimmed;
  }

  // tenant-lint: allow the account is read inside its own tenant
  const current = await db
    .prepare('SELECT * FROM users WHERE id = ? AND tenant_id = ?')
    .get(req.user.id, req.user.tenant_id);
  if (!current) return { status: 404, error: { detail: 'User not found' } };

  try {
    await db
      .prepare('UPDATE users SET display_name = ?, email = ? WHERE id = ? AND tenant_id = ?')
      .run(
        nextDisplayName === undefined ? current.display_name : nextDisplayName,
        nextEmail === undefined ? current.email : nextEmail,
        current.id,
        current.tenant_id,
      );
  } catch (e) {
    // An address that already belongs to another account is the caller's
    // mistake and the unique key says so; anything else is the server's and
    // belongs to the error handler, which answers 500 without publishing it.
    if (!isCallerFault(e)) throw e;
    return { status: 400, error: databaseErrorBody(e, '资料无法保存') };
  }

  // tenant-lint: allow the account is read inside its own tenant
  const row = await db
    .prepare('SELECT * FROM users WHERE id = ? AND tenant_id = ?')
    .get(current.id, current.tenant_id);

  // Which fields changed, not what they became: the trail records the act, and
  // an address does not belong in it twice over.
  const fields = [];
  if (nextDisplayName !== undefined && nextDisplayName !== current.display_name) fields.push('display_name');
  if (nextEmail !== undefined && nextEmail !== current.email) fields.push('email');
  await auditAction(db, req, {
    action: 'user.self_updated',
    resourceType: 'user',
    resourceId: current.id,
    details: { fields },
  });
  return { row };
}

module.exports = { profileFor, personalContent, personalUsage, updateOwnProfile };
