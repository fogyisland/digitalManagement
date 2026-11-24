'use strict';

/**
 * The MCP token routes.
 *
 * Contract (mirrored by `frontend/src/api/mcp.ts`):
 *   GET    /mcp/tokens            -> {items: McpToken[]}
 *   POST   /mcp/tokens            {name?, scopes?} -> McpTokenCreated (201)
 *   DELETE /mcp/tokens/:id        -> 204   (the row is kept, switched off)
 *
 * The tokens are the account's own: anybody may issue one for themselves,
 * because the token speaks for the account that issued it and can do nothing
 * that account cannot. An administrator sees the tokens of their tenant —
 * who holds a credential is worth knowing — and a platform administrator sees
 * all of them.
 *
 * The clear token is returned exactly once, when it is issued. It is stored
 * hashed, so it cannot be shown again.
 */

const express = require('express');
const { authRequired } = require('../lib/auth');
const { writeRequired, deleteRequired } = require('../lib/role-gate');
const { toMcpToken } = require('../lib/dto');
const { SUPERADMIN_ROLE } = require('../lib/tenant');
const { issueMcpToken, listMcpTokens, revokeMcpToken, scopesForRole } = require('../lib/mcp-tokens');
const { toolsForScopes } = require('../lib/mcp-tool-catalogue');
const { asyncHandler } = require('../lib/http');

/**
 * @param {{db: object}} deps
 * @returns {import('express').Router}
 */
function createMcpTokensRouter({ db }) {
  const router = express.Router();

  // The tool catalogue: what a token of this account unlocks.
  //
  // The person configuring an AI client has to know which tools the client
  // will get. The answer is the same one the MCP server itself works from —
  // the catalogue is the declaration the tools are registered from — so this
  // list cannot promise a tool that is not there, or hide one that is.
  //
  // The list is the account's, not the request's: it says what a token
  // issued to this account would carry, which is the question the reader is
  // actually asking. The scopes shown are the ones the account may hold;
  // a token may ask for less, never for more.
  router.get(
    '/mcp/tools',
    authRequired(db),
    asyncHandler(async (req, res) => {
      const scopes = scopesForRole(req.user.role);
      return res.json({
        tools: toolsForScopes(scopes),
        scopes,
        role: req.user.role,
      });
    }),
  );

  router.get(
    '/mcp/tokens',
    authRequired(db),
    asyncHandler(async (req, res) => {
      const isAdmin = req.user.role === 'admin' || req.user.role === SUPERADMIN_ROLE;
      // The scope decides how far the list reaches — a platform administrator
      // who named a tenant sees that tenant's tokens, not every tenant's.
      const rows = await listMcpTokens(db, req.user, req.tenantScope, isAdmin);
      return res.json({ items: rows.map(toMcpToken) });
    }),
  );

  router.post(
    '/mcp/tokens',
    writeRequired(db),
    asyncHandler(async (req, res) => {
      const { name, scopes } = req.body || {};
      const created = await issueMcpToken(db, req.user, { name, scopes });
      return res.status(201).json({
        ...toMcpToken(created),
        token: created.token,
        warning: 'Save this token now. It will not be shown again.',
      });
    }),
  );

  router.delete(
    '/mcp/tokens/:id',
    deleteRequired(db),
    asyncHandler(async (req, res) => {
      const revoked = await revokeMcpToken(db, req.params.id, {
        // The scope decides how far the revocation reaches, and the role
        // decides whose credential it may be: a platform administrator may
        // cut off any token of the tenant the request speaks for, an
        // administrator any token of their own tenant, and everybody else
        // only their own.
        scope: req.tenantScope,
        userId: req.user.id,
        isAdmin: req.user.role === 'admin' || req.user.role === SUPERADMIN_ROLE,
      });
      if (!revoked) return res.status(404).json({ detail: 'Not found' });
      return res.status(204).end();
    }),
  );

  return router;
}

module.exports = createMcpTokensRouter;
