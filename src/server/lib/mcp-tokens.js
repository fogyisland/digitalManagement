'use strict';

/**
 * Per-account MCP tokens: a separate, revocable credential for each AI client.
 * A token inherits its account's tenant and role, is issued only after a
 * platform administrator approves the application, and is stored as a hash
 * with a display prefix. The clear value is revealed once to its owner.
 */

const { nanoid } = require('nanoid');
const core = require('./mcp-token-core');
const approval = require('./mcp-token-approval');
const { resolveTenantFromUser, resolveScope, isAllTenants } = require('./tenant');

const {
  MCP_SCOPES,
  ROLE_SCOPES,
  TOKEN_STATUSES,
  TOKEN_COLUMNS,
  sha256,
  mintToken,
  scopesForRole,
  normalizeScopes,
  tokenScopes,
  encryptSecret,
} = core;

/**
 * Issue a token for an account. The answer is a pending application — the
 * clear token is encrypted into the row until a platform administrator
 * approves it and its owner reveals it once.
 *
 * @param {object} db
 * @param {{id: number, role: string, tenant_id: string}} user
 * @param {{name?: string, scopes?: string[]}} input
 * @returns {Promise<object>} the pending application
 */
async function issueMcpToken(db, user, input = {}) {
  const name = String(input.name || '').trim() || `${user.username} 的 MCP 接入`;
  const scopes = normalizeScopes(input.scopes, scopesForRole(user.role));
  const minted = mintToken();
  const id = nanoid();

  await db
    .prepare(
      `INSERT INTO mcp_tokens
         (id, tenant_id, user_id, name, token_prefix, token_hash, scopes, status, token_secret)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', ?)`,
    )
    .run([
      id,
      user.tenant_id,
      user.id,
      name,
      minted.prefix,
      minted.hash,
      scopes.join(','),
      encryptSecret(minted.token),
    ]);

  // tenant-lint: allow the row was just created for this account's tenant
  const row = await db
    .prepare(`SELECT ${TOKEN_COLUMNS} FROM mcp_tokens WHERE id = ?`)
    .get(id);

  return {
    ...(row || {}),
    id,
    name,
    token_prefix: minted.prefix,
    scopes,
    status: 'pending',
    is_active: true,
    last_used_at: null,
    created_at: row && row.created_at ? row.created_at : new Date().toISOString(),
    tenant_id: user.tenant_id,
    user_id: user.id,
  };
}

/**
 * The token rows one caller may see: the whole platform for a platform
 * administrator, a tenant for its administrator, and one's own otherwise.
 *
 * @param {object} db
 * @param {object} user
 * @param {{tenantId: string, isSuperadmin: boolean}} scope
 * @param {boolean} includeTenant when true, every account of the tenant is listed
 * @returns {Promise<object[]>}
 */
async function listMcpTokens(db, user, scope, includeTenant) {
  const tenantId = scope.tenantId;
  // 只列**可用的**令牌。已撤销的行留在库里（审计要能回答「这个令牌存在过、
  // 谁在什么时候撤的」），但它不再是一把钥匙，列出来只会让人误以为还挂着。
  if (isAllTenants(scope)) {
    // tenant-lint: allow a platform administrator reads across every tenant
    return db
      .prepare(
        `SELECT ${TOKEN_COLUMNS} FROM mcp_tokens WHERE is_active = 1 ORDER BY created_at DESC`,
      )
      .all();
  }
  if (includeTenant) {
    return db
      .prepare(
        `SELECT ${TOKEN_COLUMNS} FROM mcp_tokens
          WHERE tenant_id = ? AND is_active = 1 ORDER BY created_at DESC`,
      )
      .all(tenantId);
  }
  return db
    .prepare(
      `SELECT ${TOKEN_COLUMNS} FROM mcp_tokens
        WHERE tenant_id = ? AND user_id = ? AND is_active = 1 ORDER BY created_at DESC`,
    )
    .all(tenantId, user.id);
}

/**
 * Revoke a token: the row is kept and switched off, so the audit trail still
 * shows that the credential existed. A platform administrator may cut any
 * token, an administrator any of the tenant's, everybody else only their own.
 *
 * @param {object} db
 * @param {string} id
 * @param {{scope: {tenantId: string, isSuperadmin: boolean}, userId: number, isAdmin: boolean}} options
 * @returns {Promise<boolean>} whether a row was switched off
 */
async function revokeMcpToken(db, id, options = {}) {
  const { scope, userId, isAdmin } = options;
  if (isAllTenants(scope)) {
    // tenant-lint: allow a platform administrator revokes any tenant's token
    const result = await db.prepare('UPDATE mcp_tokens SET is_active = 0 WHERE id = ?').run(String(id));
    return result.changes > 0;
  }
  if (isAdmin) {
    const result = await db
      .prepare('UPDATE mcp_tokens SET is_active = 0 WHERE id = ? AND tenant_id = ? AND is_active = 1')
      .run(String(id), scope.tenantId);
    return result.changes > 0;
  }
  const result = await db
    .prepare(
      'UPDATE mcp_tokens SET is_active = 0 WHERE id = ? AND tenant_id = ? AND user_id = ? AND is_active = 1',
    )
    .run(String(id), scope.tenantId, userId);
  return result.changes > 0;
}

/**
 * Resolve a presented token into the account it speaks for. The token's own
 * row is its whole authority: the maker's role is only the ceiling, and an
 * unapproved application is not a credential at all.
 *
 * @param {object} db
 * @param {string|null|undefined} presented
 * @param {import('express').Request} [req]
 * @returns {Promise<{token: object, user: object, tenant: object, scope: object, scopes: string[]}|null>}
 */
async function resolveMcpPrincipal(db, presented, req) {
  if (!presented) return null;

  // tenant-lint: allow a token hash is globally unique and carries its own tenant
  const row = await db
    .prepare(
      `SELECT ${TOKEN_COLUMNS} FROM mcp_tokens WHERE token_hash = ? AND is_active = 1`,
    )
    .get(sha256(presented));
  // An application is not a credential until a platform administrator approves it.
  if (!row || row.status !== 'approved') return null;

  const user = await db
    .prepare('SELECT id, username, role, is_active, expires_at, tenant_id FROM users WHERE id = ? AND tenant_id = ?')
    .get([row.user_id, row.tenant_id]);
  if (!user || !user.is_active) return null;
  // An account past its expiry stops at **every** door, not only at sign-in:
  // a token issued before the expiry would otherwise outlive it. `mcp_tokens`
  // has no expiry column of its own (`lib/schema.js`), so the account's own
  // expiry is the only lifetime control this credential has — and it is
  // enforced by the login door (`routes/auth.js`), the session door and the
  // API-key door (`lib/auth.js`) alike. This door was the one that ignored it,
  // which left a time-limited account holding a live, unattended, full-scope
  // AI-client credential after its expiry.
  if (user.expires_at && new Date(user.expires_at) <= new Date()) return null;

  const tenant = await resolveTenantFromUser(db, user);
  if (!tenant) return null;
  if (tenant.status !== 'active') return null;

  const resolved = await resolveScope(db, user, tenant, req);
  return {
    token: row,
    user,
    tenant: resolved.tenant,
    scope: resolved.scope,
    scopes: tokenScopes(row, user.role),
  };
}

/** @returns {Promise<void>} */
async function touchMcpToken(db, tokenId, tenantId) {
  try {
    await db
      .prepare('UPDATE mcp_tokens SET last_used_at = NOW() WHERE id = ? AND tenant_id = ?')
      .run(String(tokenId), tenantId);
  } catch (error) {
    console.warn('[mcp] last_used_at update failed:', error.message);
  }
}

module.exports = {
  MCP_SCOPES,
  ROLE_SCOPES,
  TOKEN_STATUSES,
  TOKEN_COLUMNS,
  sha256,
  mintToken,
  scopesForRole,
  normalizeScopes,
  tokenScopes,
  issueMcpToken,
  listMcpTokens,
  revokeMcpToken,
  resolveMcpPrincipal,
  touchMcpToken,
  ...approval,
};
