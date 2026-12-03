'use strict';

/**
 * An API key must not be stronger than the account that made it.
 *
 * ## Why this file exists
 *
 * There are two ways into this instance with a credential, and they used to
 * disagree about what a role means:
 *
 *   - an **MCP token** — `mcp-tokens.js` clamps the requested scopes to the
 *     ones the account's role allows. A `viewer` asking for `delete` gets a
 *     token that can only read;
 *   - an **API key** — `POST /api/v1/api-keys` took the requested scopes
 *     verbatim. A `viewer` asking for `delete` got a key that can delete.
 *
 * The scopes are not decoration. They are what the door reads:
 * `apiKeyRequired(db, 'upload')` on the ingest routes, `apiKeyRequired(db,
 * 'read')` on the delivery routes, `apiKeyRequired(db, 'write')` on the
 * update route. A key carrying `delete` passes a gate that a `viewer` may
 * not pass.
 *
 * A key acts on **its own** scopes, not on its maker's permissions — that
 * is what makes it a credential. So the rule has to be applied when it is
 * minted, and again when it is changed: a viewer that could mint a
 * harmless key and then widen it would have the very power the mint
 * refused.
 *
 * ## Why the scopes are not shared with the MCP token
 *
 * The two credential families speak different vocabularies:
 *
 *   - an MCP token carries `read` / `write` / `delete` — the scopes the
 *     MCP tools are named after;
 *   - an API key carries `read` / `upload` / `delete` / `write` / `*` —
 *     the scopes the HTTP doors are named after.
 *
 * They share the *roles*, not the *scopes*. So the role hierarchy is the
 * one thing stated once, here, and each family names its own scopes
 * against it.
 */

/**
 * What each role may do, stated as a level rather than as a scope list.
 *
 * The levels are the vocabulary the two credential families share; the
 * scopes are what each family calls them.
 */
const ROLE_LEVELS = {
  viewer: 1,
  editor: 2,
  admin: 3,
  superadmin: 4,
};

/**
 * The scopes an API key may carry, and what each one needs.
 *
 * `read` is what every signed-in account can do. `upload` and `write` are
 * what an editor adds — the interface lets an editor create and change
 * assets. `delete` is the tenant administrator's. `*` is the platform
 * administrator's: it passes every scope check there is.
 *
 * The level is the role's level — the number the scope needs, expressed as
 * the level that grants it.
 */
const API_KEY_SCOPES = {
  read: ROLE_LEVELS.viewer,
  upload: ROLE_LEVELS.editor,
  write: ROLE_LEVELS.editor,
  delete: ROLE_LEVELS.admin,
  '*': ROLE_LEVELS.superadmin,
};

/**
 * The scopes a key with no scopes asked for gets.
 *
 * `read` and `upload` — what an ordinary integration needs. The default is
 * then clamped like any other request, so a `viewer` asking for nothing
 * gets a read-only key.
 */
const DEFAULT_API_KEY_SCOPES = ['read', 'upload'];

/**
 * The level of a role. An unknown role gets the least — a key may never be
 * stronger than the account that made it, and an account nobody recognizes
 * is one nobody has granted anything to.
 *
 * @param {unknown} role
 * @returns {number}
 */
function roleLevel(role) {
  const level = ROLE_LEVELS[String(role)];
  return typeof level === 'number' ? level : ROLE_LEVELS.viewer;
}

/**
 * The scopes a role may put on a key.
 *
 * @param {unknown} role
 * @returns {string[]}
 */
function scopesForRole(role) {
  const level = roleLevel(role);
  return Object.keys(API_KEY_SCOPES).filter((scope) => API_KEY_SCOPES[scope] <= level);
}

/**
 * The scopes a request asks for, as a clean list.
 *
 * @param {unknown} value an array, or a CSV string
 * @returns {string[]}
 */
function requestedScopes(value) {
  if (Array.isArray(value)) {
    return value.map((scope) => String(scope).trim()).filter(Boolean);
  }
  if (typeof value === 'string') {
    return value
      .split(',')
      .map((scope) => scope.trim())
      .filter(Boolean);
  }
  return [];
}

/**
 * The scopes the request names that the API does not offer.
 *
 * A typo is the caller's mistake, and it is refused rather than quietly
 * dropped — a key that came back missing a scope would leave the caller
 * wondering which one was dropped and why.
 *
 * @param {unknown} value
 * @returns {string[]} the unknown scopes, empty when the request is well-formed
 */
function unknownScopes(value) {
  return requestedScopes(value).filter(
    (scope) => !Object.prototype.hasOwnProperty.call(API_KEY_SCOPES, scope),
  );
}

/**
 * Clamp a requested scope list to what the role allows.
 *
 * The clamp is not a refusal: the request is answered, carrying the scopes
 * its maker may actually have. Asking for scopes that are all out of reach
 * falls back to the role's own set — the same rule the MCP token follows,
 * so the two doors answer alike.
 *
 * @param {unknown} value an array, or a CSV string
 * @param {unknown} role
 * @returns {string[]} the scopes the key may carry
 */
function clampScopes(value, role) {
  const allowed = scopesForRole(role);
  const asked = requestedScopes(value);
  const usable = asked.filter((scope) => allowed.includes(scope));
  if (usable.length > 0) return usable;
  if (asked.length > 0) return allowed;
  // Nothing was asked for: the defaults, clamped the same way.
  const defaults = DEFAULT_API_KEY_SCOPES.filter((scope) => allowed.includes(scope));
  return defaults.length > 0 ? defaults : allowed;
}

/**
 * The scopes a key may actually use, given its owner's **current** role.
 *
 * The rule is applied when a key is minted and when it is edited, but that is
 * not enough: a role can change afterwards, and the key would keep authority
 * its owner no longer has. So the door applies it again on every request.
 *
 * This is an intersection, never a widening — a scope the role no longer
 * allows is dropped and nothing is ever added. A key whose every scope is out
 * of reach still reads: `read` is what every signed-in account can do, and a
 * credential that answers 403 to everything is one nobody can diagnose.
 *
 * @param {unknown} stored the key's stored scopes (array or CSV)
 * @param {unknown} role the owner's role, as it is right now
 * @returns {string[]} the scopes the key may use
 */
function effectiveScopes(stored, role) {
  const allowed = scopesForRole(role);
  const usable = requestedScopes(stored).filter((scope) => allowed.includes(scope));
  return usable.length > 0 ? usable : ['read'];
}

module.exports = {
  API_KEY_SCOPES,
  DEFAULT_API_KEY_SCOPES,
  ROLE_LEVELS,
  clampScopes,
  effectiveScopes,
  requestedScopes,
  roleLevel,
  scopesForRole,
  unknownScopes,
};
