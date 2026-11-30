'use strict';

/**
 * The shared vocabulary and secret handling of the MCP token family.
 *
 * Split out of `mcp-tokens.js` so the approval workflow can be reviewed on
 * its own: both the issuance module and the approval module read the same
 * scope rules and the same encrypted-secret format — there is no second
 * declaration that could drift.
 */

const crypto = require('crypto');
const { getConfig } = require('../config');

const MCP_SCOPES = ['read', 'write', 'delete', 'manage', 'platform'];

/**
 * What each role may do through MCP; the token never carries more.
 *
 * `manage` is the tenant administrator's scope: accounts and token approvals
 * inside one tenant. `platform` is the platform administrator's alone: tenants
 * and platform-wide reads. The two are deliberately separate — a tenant
 * administrator must never gain platform reach through a token.
 */
const ROLE_SCOPES = {
  viewer: ['read'],
  editor: ['read', 'write'],
  admin: ['read', 'write', 'delete', 'manage'],
  superadmin: ['read', 'write', 'delete', 'manage', 'platform'],
};

/** The states of an application for a credential. */
const TOKEN_STATUSES = ['pending', 'approved', 'rejected'];

/** The columns a caller may see — never the hash or the encrypted secret. */
const TOKEN_COLUMNS =
  'id, tenant_id, user_id, name, token_prefix, scopes, is_active, ' +
  'status, approved_by, approved_at, reject_reason, last_used_at, created_at';

/** @param {string} value */
function sha256(value) {
  return crypto.createHash('sha256').update(String(value)).digest('hex');
}

/** @returns {{token: string, prefix: string, hash: string}} */
function mintToken() {
  const raw = `dam_mcp_${crypto.randomBytes(24).toString('hex')}`;
  return { token: raw, prefix: raw.slice(0, 16), hash: sha256(raw) };
}

/** @param {string} role */
function scopesForRole(role) {
  return (ROLE_SCOPES[role] || ROLE_SCOPES.viewer).slice();
}

/** @param {unknown} value @param {string[]} allowed */
function normalizeScopes(value, allowed) {
  const asked = Array.isArray(value)
    ? value.map((scope) => String(scope).trim()).filter(Boolean)
    : String(value || '')
        .split(',')
        .map((scope) => scope.trim())
        .filter(Boolean);
  const usable = asked.filter((scope) => MCP_SCOPES.includes(scope) && allowed.includes(scope));
  return usable.length ? usable : allowed.slice();
}

/** @param {{scopes?: string|null}} row @param {string} role */
function tokenScopes(row, role) {
  const allowed = scopesForRole(role);
  const stored = String((row && row.scopes) || '')
    .split(',')
    .map((scope) => scope.trim())
    .filter(Boolean);
  const usable = stored.filter((scope) => MCP_SCOPES.includes(scope) && allowed.includes(scope));
  return usable.length > 0 ? usable : allowed.slice();
}

// The clear secret is encrypted with a key derived from the JWT secret until
// the owner reveals it once; the approver never receives the plaintext.
function secretKey() {
  return crypto.createHash('sha256').update(getConfig().jwtSecret).digest();
}

/** @param {string} token */
function encryptSecret(token) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', secretKey(), iv);
  const encrypted = Buffer.concat([cipher.update(String(token), 'utf8'), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), encrypted]).toString('base64');
}

/** @param {string} stored */
function decryptSecret(stored) {
  const raw = Buffer.from(String(stored || ''), 'base64');
  if (raw.length < 29) throw new Error('The token secret is missing');
  const decipher = crypto.createDecipheriv('aes-256-gcm', secretKey(), raw.subarray(0, 12));
  decipher.setAuthTag(raw.subarray(12, 28));
  return Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]).toString('utf8');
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
  encryptSecret,
  decryptSecret,
};
