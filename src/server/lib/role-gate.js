'use strict';

/**
 * The role gates on the HTTP write routes.
 *
 * ## Why this file exists
 *
 * The instance has three roles below the platform layer, and they mean
 * something:
 *
 *   - `viewer`  — reads
 *   - `editor`  — reads and writes
 *   - `admin`   — reads, writes and deletes
 *
 * That model was already spoken in three places, and they agreed:
 *
 *   - the interface's `canWrite()` — a viewer sees no write buttons;
 *   - the MCP tool set (`mcp-tools.js`) — a viewer's token does not even
 *     register the write tools, and an editor's does not register the
 *     delete tool;
 *   - the API key scopes (`api-key-scopes.js`) — a key may never be
 *     stronger than the account that made it, and `delete` needs the admin
 *     level.
 *
 * The HTTP write routes were the one place the model was never applied.
 * Every one of them took `authRequired(db)`, which asks a single question:
 * *is this a signed-in account?* — and no more. So a `viewer` holding an
 * ordinary session token could upload an asset, change one, delete one, mint
 * an API key and create a webhook. The interface hid those buttons; the
 * server did not refuse them. **A button that is hidden is not a
 * permission** — one changed request walks straight past it.
 *
 * ## The levels come from one place
 *
 * `api-key-scopes.js` already owns the role hierarchy (`ROLE_LEVELS`,
 * `roleLevel()`), because the API key family and the MCP token family both
 * have to answer the same question about the same account. The HTTP doors
 * are a third family of that kind, so they ask the same module — the
 * hierarchy is stated once, and a change to it moves all of them together.
 *
 * ## What is *not* gated here
 *
 *   - the API key routes (`public.js`, `ingest.js`) — a key is not an
 *     account; it carries its own scopes, already clamped to its maker;
 *   - the reads — a viewer reads everything its tenant holds;
 *   - `POST /auth/change-password` and `POST /auth/logout` — a viewer must
 *     be able to change its own password and end its own session;
 *   - the wizard (`init.js`) — it answers to the init token, before there
 *     is an account at all;
 *   - the MCP endpoint (`mcp.js`) — a token's scopes decide what it may do,
 *     and those scopes come from the role already.
 *
 * ## Why the trash belongs to the administrator
 *
 * `DELETE /assets/:id` throws the asset away, and `?permanent=true` throws
 * away the file with it. The MCP layer gives an editor no delete tool at
 * all — so an editor cannot even move an asset to the trash there. The HTTP
 * door must not be wider than the other one, or the same account would be
 * able to do more over HTTP than over MCP. Restoring from the trash is part
 * of the same place, so it is gated the same way.
 */

const { authRequired } = require('./auth');
const { roleLevel } = require('./api-key-scopes');

/** The level a write needs. */
const WRITE_LEVEL = 2;

/** The level a delete needs. */
const DELETE_LEVEL = 3;

/**
 * Middleware: require an account whose role may write.
 *
 * The gate reads the **role**, not the scope. A platform administrator who
 * narrowed their request to one tenant with `X-Tenant` still is one — the
 * header chooses which tenant the request speaks for, it does not unmake
 * the account.
 *
 * @param {object} db
 * @returns {import('express').RequestHandler}
 */
function writeRequired(db) {
  return roleGate(db, WRITE_LEVEL, 'Editor role required');
}

/**
 * Middleware: require an account whose role may delete.
 *
 * @param {object} db
 * @returns {import('express').RequestHandler}
 */
function deleteRequired(db) {
  return roleGate(db, DELETE_LEVEL, 'Admin role required');
}

/**
 * Build a gate that asks for a level.
 *
 * @param {object} db
 * @param {number} level the level the role has to reach
 * @param {string} detail what the answer says when the role is too low
 * @returns {import('express').RequestHandler}
 */
function roleGate(db, level, detail) {
  const requireAuth = authRequired(db);
  return (req, res, next) => {
    requireAuth(req, res, (err) => {
      // `authRequired` only calls the callback on success; a failure it
      // forwarded to the error handler arrives here as `err`.
      if (err) return next(err);
      if (roleLevel(req.user.role) < level) {
        return res.status(403).json({ detail });
      }
      return next();
    });
  };
}

module.exports = {
  DELETE_LEVEL,
  WRITE_LEVEL,
  deleteRequired,
  writeRequired,
};
