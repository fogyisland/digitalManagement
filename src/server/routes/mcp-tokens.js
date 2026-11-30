'use strict';

/**
 * The MCP token routes.
 *
 * Contract (mirrored by `frontend/src/api/mcp.ts`):
 *   GET    /mcp/tools                   -> the tool catalogue
 *   GET    /mcp/tokens                  -> {items: McpToken[]}
 *   POST   /mcp/tokens                  {name?, scopes?} -> a pending application (201)
 *   GET    /mcp/tokens/requests         -> applications awaiting review (platform admin)
 *   POST   /mcp/tokens/resolve          {token} -> the account a token is bound to
 *   POST   /mcp/tokens/:id/approve      {scopes?} -> approve (platform admin)
 *   POST   /mcp/tokens/:id/reject       {reason?} -> reject (platform admin)
 *   POST   /mcp/tokens/:id/reveal       -> the clear token, once, to its owner
 *   DELETE /mcp/tokens/:id              -> 204 (the row is kept, switched off)
 *
 * Issuing a credential is a two-step act: the account applies, and a platform
 * administrator approves. The applicant may be any signed-in account — even a
 * viewer may ask for a read-only credential, because the approval is the gate.
 * The clear token is never shown to the approver; it is revealed once to the
 * owner after approval, and only the hash remains afterwards.
 */

const express = require('express');
const { authRequired, superadminRequired } = require('../lib/auth');
const { deleteRequired } = require('../lib/role-gate');
const { toMcpToken } = require('../lib/dto');
const { auditAction } = require('../lib/audit');
const { SUPERADMIN_ROLE } = require('../lib/tenant');
const {
  issueMcpToken,
  listMcpTokens,
  listMcpTokenRequests,
  decideMcpToken,
  revealMcpToken,
  resolveUserByToken,
  revokeMcpToken,
  scopesForRole,
} = require('../lib/mcp-tokens');
const { toolsForScopes } = require('../lib/mcp-tool-catalogue');
const { asyncHandler } = require('../lib/http');

/**
 * @param {{db: object}} deps
 * @returns {import('express').Router}
 */
function createMcpTokensRouter({ db }) {
  const router = express.Router();

  // The tool catalogue: what a token of this account unlocks. It is read from
  // the same declaration the MCP server registers its tools from, so a token
  // cannot promise a tool that is not there.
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
      const rows = await listMcpTokens(db, req.user, req.tenantScope, isAdmin);
      return res.json({ items: rows.map(toMcpToken) });
    }),
  );

  // Static paths come before `/:id` — otherwise the id would swallow them.
  router.get(
    '/mcp/tokens/requests',
    // Tenant administrators decide the tokens of their own tenant; a platform
    // administrator sees every tenant's queue.
    deleteRequired(db),
    asyncHandler(async (req, res) => {
      const rows = await listMcpTokenRequests(db, req.tenantScope, req.query.status);
      return res.json({ items: rows.map(toMcpToken) });
    }),
  );

  /**
   * Reverse binding: an external system holds a token and asks which user it
   * speaks for. Platform administrators only — a token is a credential, and
   * naming the account behind one must not be available to any token holder.
   */
  router.post(
    '/mcp/tokens/resolve',
    superadminRequired(db),
    asyncHandler(async (req, res) => {
      const bound = await resolveUserByToken(db, (req.body || {}).token);
      if (!bound) {
        return res.status(404).json({ detail: 'No approved token matches that value' });
      }
      await auditAction(db, req, {
        action: 'mcp_token.resolved',
        resourceType: 'mcp_token',
        resourceId: bound.token_id,
        details: { user_id: bound.user_id, tenant_id: bound.tenant_id },
      });
      return res.json(bound);
    }),
  );

  router.post(
    '/mcp/tokens',
    // Every role may apply. The approval is the gate; refusing the application
    // here would make the gate unreachable for viewers.
    authRequired(db),
    asyncHandler(async (req, res) => {
      const { name, scopes } = req.body || {};
      const created = await issueMcpToken(db, req.user, { name, scopes });
      await auditAction(db, req, {
        action: 'mcp_token.requested',
        resourceType: 'mcp_token',
        resourceId: created.id,
        details: { name: created.name, scopes: created.scopes },
      });
      return res.status(201).json({
        ...toMcpToken(created),
        warning: '申请已提交，等待平台管理员审批；批准后可在此获取明文令牌。',
      });
    }),
  );

  router.post(
    '/mcp/tokens/:id/approve',
    deleteRequired(db),
    asyncHandler(async (req, res) => {
      const updated = await decideMcpToken(db, req.params.id, req.user, {
        action: 'approve',
        scopes: (req.body || {}).scopes,
        scope: req.tenantScope,
      });
      if (!updated) return res.status(404).json({ detail: 'No pending application with that id' });
      await auditAction(db, req, {
        action: 'mcp_token.approved',
        resourceType: 'mcp_token',
        resourceId: updated.id,
        details: { user_id: updated.user_id, scopes: updated.scopes },
      });
      return res.json(toMcpToken(updated));
    }),
  );

  router.post(
    '/mcp/tokens/:id/reject',
    deleteRequired(db),
    asyncHandler(async (req, res) => {
      const updated = await decideMcpToken(db, req.params.id, req.user, {
        action: 'reject',
        reason: (req.body || {}).reason,
        scope: req.tenantScope,
      });
      if (!updated) return res.status(404).json({ detail: 'No pending application with that id' });
      await auditAction(db, req, {
        action: 'mcp_token.rejected',
        resourceType: 'mcp_token',
        resourceId: updated.id,
        details: { user_id: updated.user_id, reason: updated.reject_reason },
      });
      return res.json(toMcpToken(updated));
    }),
  );

  router.post(
    '/mcp/tokens/:id/reveal',
    authRequired(db),
    asyncHandler(async (req, res) => {
      const revealed = await revealMcpToken(db, req.params.id, req.user, req.tenantScope,
        req.user.role === 'admin' || req.user.role === SUPERADMIN_ROLE);
      if (!revealed) {
        return res.status(404).json({ detail: 'No approved token is waiting to be revealed' });
      }
      await auditAction(db, req, {
        action: 'mcp_token.revealed',
        resourceType: 'mcp_token',
        resourceId: req.params.id,
      });
      return res.json(revealed);
    }),
  );

  router.delete(
    '/mcp/tokens/:id',
    // `revokeMcpToken` decides how far the revocation reaches: an admin may
    // cut any token of the tenant, everybody else only their own.
    authRequired(db),
    asyncHandler(async (req, res) => {
      const revoked = await revokeMcpToken(db, req.params.id, {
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
