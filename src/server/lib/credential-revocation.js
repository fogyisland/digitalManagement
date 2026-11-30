'use strict';

/**
 * Everything a person owns in the access layer is revoked together.
 *
 * A tenant administrator manages the people belonging to the tenant, not
 * their credentials. When a person is removed or disabled, the credentials
 * that spoke for them must stop working at the same moment — a live API key or
 * MCP token would otherwise outlive the account it represented.
 */

const TABLES = ['api_keys', 'mcp_tokens', 'webhook_endpoints'];

/**
 * @param {object} db
 * @param {string} tenantId
 * @param {number|string} userId
 * @returns {Promise<Record<string, number>>} rows revoked per table
 */
async function revokePersonalCredentials(db, tenantId, userId) {
  const result = {};
  if (!userId) return result;
  for (const table of TABLES) {
    // The table name comes from the constant above, never from a request.
    const info = await db
      .prepare(`UPDATE ${table} SET is_active = 0 WHERE tenant_id = ? AND user_id = ? AND is_active = 1`)
      .run(tenantId, userId);
    result[table] = info && typeof info.affectedRows === 'number' ? info.affectedRows : 0;
  }
  // Sessions are not stored in these tables. Required lazily to avoid a
  // circular module load with auth.js.
  try {
    await require('./auth').revokeUserSessions(db, userId, tenantId);
  } catch (error) {
    console.warn('[credentials] session revocation failed:', error.message);
  }
  return result;
}

module.exports = { revokePersonalCredentials, CREDENTIAL_TABLES: TABLES };
