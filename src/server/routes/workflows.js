'use strict';

/**
 * The read side of the personal workflow library.
 *
 * A ComfyUI node writes the workflow JSON together with its photos through the
 * ingest door. Here a person sees their own workflow records, a tenant
 * administrator sees the records of the people in the tenant, and the platform
 * sees everything. Promoting a workflow's output into the company asset
 * library is a tenant administrator decision.
 *
 * Contract:
 *   GET  /workflows                 -> {items: Workflow[]}
 *   GET  /workflows/:id             -> Workflow
 *   GET  /workflows/:id/file        -> {url: string}
 *   POST /workflows/:id/promote     -> {promoted: number}
 */

const express = require('express');
const { authRequired, adminRequired } = require('../lib/auth');
const { isAllTenants } = require('../lib/tenant');
const { asyncHandler } = require('../lib/http');
const { toWorkflow, storageUrl } = require('../lib/dto');
const { auditAction } = require('../lib/audit');

const WORKFLOW_COLUMNS =
  'id, tenant_id, user_id, job_id, name, file_path, file_size, storage_backend, created_at';

/**
 * @param {{db: object}} deps
 * @returns {import('express').Router}
 */
function createWorkflowsRouter({ db }) {
  const router = express.Router();

  router.get('/workflows', authRequired(db), asyncHandler(async (req, res) => {
    const scope = req.tenantScope;
    // tenant-lint: allow a superadmin reads across every tenant
    const rows = isAllTenants(scope)
      ? await db.prepare(`SELECT ${WORKFLOW_COLUMNS} FROM personal_workflows ORDER BY created_at DESC`).all()
      : req.user.role === 'admin'
        ? // A tenant administrator manages the people and their content, so
          // they see every workflow under their tenant.
          await db
            .prepare(
              `SELECT ${WORKFLOW_COLUMNS} FROM personal_workflows WHERE tenant_id = ? ORDER BY created_at DESC`,
            )
            .all(scope.tenantId)
        : await db
            .prepare(
              `SELECT ${WORKFLOW_COLUMNS} FROM personal_workflows WHERE tenant_id = ? AND user_id = ? ORDER BY created_at DESC`,
            )
            .all(scope.tenantId, req.user.id);
    return res.json({ items: rows.map(toWorkflow) });
  }));

  async function findForReader(req) {
    const scope = req.tenantScope;
    // tenant-lint: allow the row is scoped by the tenant that owns it
    const row = isAllTenants(scope)
      ? await db.prepare(`SELECT ${WORKFLOW_COLUMNS} FROM personal_workflows WHERE id = ?`).get(req.params.id)
      : req.user.role === 'admin'
        ? await db
            .prepare(
              `SELECT ${WORKFLOW_COLUMNS} FROM personal_workflows WHERE id = ? AND tenant_id = ?`,
            )
            .get(req.params.id, scope.tenantId)
        : await db
            .prepare(
              `SELECT ${WORKFLOW_COLUMNS} FROM personal_workflows WHERE id = ? AND tenant_id = ? AND user_id = ?`,
            )
            .get(req.params.id, scope.tenantId, req.user.id);
    return row || null;
  }

  router.get('/workflows/:id', authRequired(db), asyncHandler(async (req, res) => {
    const row = await findForReader(req);
    if (!row) return res.status(404).json({ detail: 'Not found' });
    return res.json(toWorkflow(row));
  }));

  router.get('/workflows/:id/file', authRequired(db), asyncHandler(async (req, res) => {
    const row = await findForReader(req);
    if (!row) return res.status(404).json({ detail: 'Not found' });
    return res.json({ url: storageUrl(row.file_path, row.tenant_id) });
  }));

  /**
   * Promote the photos a workflow produced into the shared company library.
   * The workflow stays in the person's library — this only changes where its
   * output is listed, and only an administrator may decide that.
   */
  router.post(
    '/workflows/:id/promote',
    adminRequired(db),
    asyncHandler(async (req, res) => {
      const row = await findForReader(req);
      if (!row) return res.status(404).json({ detail: 'Not found' });
      // tenant-lint: allow the update is scoped by the workflow's own tenant
      const result = await db
        .prepare(
          "UPDATE assets SET library_kind = 'company' WHERE tenant_id = ? AND job_id = ? AND library_kind = 'personal' AND status != 'deleted'",
        )
        .run(row.tenant_id, row.job_id);
      await auditAction(db, req, {
        action: 'workflow.promoted',
        resourceType: 'workflow',
        resourceId: row.id,
        details: { job_id: row.job_id, promoted: result.affectedRows || 0 },
      });
      return res.json({ promoted: result.affectedRows || 0 });
    }),
  );

  return router;
}

module.exports = createWorkflowsRouter;
