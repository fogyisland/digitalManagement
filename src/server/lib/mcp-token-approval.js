'use strict';

/**
 * The approval half of the MCP token family.
 *
 * A token is an application until a platform administrator approves it. The
 * applicant never sees the clear value at submission time; after approval the
 * owner reveals it once. This module owns every step that changes a decision,
 * so the rules cannot be applied by one door and forgotten by another.
 */

const {
  TOKEN_STATUSES,
  TOKEN_COLUMNS,
  normalizeScopes,
  scopesForRole,
  tokenScopes,
  sha256,
  decryptSecret,
} = require('./mcp-token-core');
const { isAllTenants } = require('./tenant');

/**
 * Applications for a platform administrator to decide on, joined with the
 * accounts that made them.
 *
 * @param {object} db
 * @param {{tenantId: string, isSuperadmin: boolean}} scope
 * @param {string} [statusFilter] pending / approved / rejected
 * @returns {Promise<object[]>}
 */
async function listMcpTokenRequests(db, scope, statusFilter) {
  const where = [];
  const params = [];
  if (!isAllTenants(scope)) {
    where.push('t.tenant_id = ?');
    params.push(scope.tenantId);
  }
  if (TOKEN_STATUSES.includes(String(statusFilter))) {
    where.push('t.status = ?');
    params.push(String(statusFilter));
  }
  const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
  // Joined queries need qualified names: both tables carry id, tenant_id and
  // created_at, and an unqualified column is ambiguous to MySQL.
  const columns = TOKEN_COLUMNS.split(', ')
    .map((column) => `t.${column}`)
    .join(', ');
  // tenant-lint: allow a platform administrator reviews requests across tenants
  return db
    .prepare(
      `SELECT ${columns}, u.username AS user_name, u.role AS user_role
         FROM mcp_tokens t JOIN users u ON u.id = t.user_id
         ${whereSql} ORDER BY t.created_at DESC`,
    )
    .all(...params);
}

/**
 * Approve or reject an application. Approval may narrow scopes, never widen
 * them past the applicant's role.
 *
 * @param {object} db
 * @param {string} id
 * @param {{id: number}} admin
 * @param {{action: 'approve'|'reject', scopes?: unknown, reason?: string,
 *          scope?: {tenantId: string, isSuperadmin: boolean}}} decision
 * @returns {Promise<object|null>} the updated row, or null if no such request
 */
async function decideMcpToken(db, id, admin, decision) {
  // tenant-lint: allow the decision is narrowed to the caller's tenant below
  const row = await db
    .prepare(`SELECT ${TOKEN_COLUMNS} FROM mcp_tokens WHERE id = ?`)
    .get(String(id));
  if (!row || row.status !== 'pending') return null;
  // A tenant administrator may decide only their own tenant's applications;
  // a platform administrator may decide every tenant's.
  if (
    decision.scope &&
    !isAllTenants(decision.scope) &&
    row.tenant_id !== decision.scope.tenantId
  ) {
    return null;
  }

  if (decision.action === 'approve') {
    // tenant-lint: allow the applicant is named by the application's integer user_id
    const applicant = await db
      .prepare('SELECT id, role FROM users WHERE id = ?')
      .get(row.user_id);
    if (!applicant) return null;
    const scopes = normalizeScopes(
      decision.scopes === undefined ? row.scopes : decision.scopes,
      scopesForRole(applicant.role),
    );
    // tenant-lint: allow a platform administrator decides applications of every tenant
    await db
      .prepare(
        "UPDATE mcp_tokens SET status = 'approved', scopes = ?, approved_by = ?, approved_at = NOW(), reject_reason = NULL WHERE id = ?",
      )
      .run(scopes.join(','), admin.id, row.id);
  } else {
    // tenant-lint: allow a platform administrator decides applications of every tenant
    await db
      .prepare(
        "UPDATE mcp_tokens SET status = 'rejected', reject_reason = ?, approved_by = ?, approved_at = NOW() WHERE id = ?",
      )
      .run(
        String(decision.reason || '').trim().slice(0, 255) || '申请被拒绝',
        admin.id,
        row.id,
      );
  }
  // tenant-lint: allow the decision above already scoped the row by id
  return db.prepare(`SELECT ${TOKEN_COLUMNS} FROM mcp_tokens WHERE id = ?`).get(row.id);
}

/**
 * Hand the clear token to its owner exactly once, after approval, erasing it
 * from the row in the same operation.
 *
 * @param {object} db
 * @param {string} id
 * @param {{id: number}} user
 * @param {{tenantId: string, isSuperadmin: boolean}} scope
 * @param {boolean} isAdmin
 * @returns {Promise<{token: string}|null>}
 */
async function revealMcpToken(db, id, user, scope, isAdmin) {
  // tenant-lint: allow ownership is checked against the row's tenant below
  const row = await db
    .prepare('SELECT id, tenant_id, user_id, status, token_secret FROM mcp_tokens WHERE id = ?')
    .get(String(id));
  if (!row || row.status !== 'approved' || !row.token_secret) return null;
  const owner = row.user_id === user.id;
  const inScope = isAllTenants(scope) || row.tenant_id === scope.tenantId;
  if (!owner && !(isAdmin && inScope)) return null;
  const token = decryptSecret(row.token_secret);
  // tenant-lint: allow the row's tenant was checked above
  await db.prepare('UPDATE mcp_tokens SET token_secret = NULL WHERE id = ?').run(row.id);
  return { token };
}

/**
 * Resolve a token back to the account it was approved for — the reverse
 * binding an external system needs.
 *
 * @param {object} db
 * @param {string|null|undefined} presented
 * @returns {Promise<object|null>}
 */
async function resolveUserByToken(db, presented) {
  if (!presented) return null;
  // tenant-lint: allow a token hash is globally unique and carries its own tenant
  const row = await db
    .prepare(
      `SELECT ${TOKEN_COLUMNS} FROM mcp_tokens
        WHERE token_hash = ? AND status = 'approved' AND is_active = 1`,
    )
    .get(sha256(String(presented)));
  if (!row) return null;
  const user = await db
    .prepare('SELECT id, username, role, tenant_id, is_active FROM users WHERE id = ? AND tenant_id = ?')
    .get(row.user_id, row.tenant_id);
  if (!user || !user.is_active) return null;
  return {
    token_id: row.id,
    user_id: user.id,
    username: user.username,
    role: user.role,
    tenant_id: user.tenant_id,
    scopes: tokenScopes(row, user.role),
    status: row.status,
  };
}

module.exports = {
  listMcpTokenRequests,
  decideMcpToken,
  revealMcpToken,
  resolveUserByToken,
};
