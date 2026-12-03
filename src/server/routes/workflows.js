'use strict';

/**
 * The workflow library: a person's own records, and the tenant's plaza.
 *
 * A ComfyUI node writes the workflow JSON together with its photos through the
 * ingest door. Here a person sees their own workflow records, a tenant
 * administrator sees the records of the people in the tenant, and the platform
 * sees everything. Promoting a workflow's output into the company asset
 * library is a tenant administrator decision.
 *
 * ## Two credentials, one listing
 *
 * A person reads with their session token; a ComfyUI node reads with the API
 * key it was issued. Both are answered here, because the node is the whole
 * reason the plaza exists — a workflow nobody can pull back into ComfyUI is
 * not a shared workflow, it is an archive.
 *
 * A key reads **its owner's** library and the plaza. An administrator's key is
 * not an administrator's session: the wide read is a decision a person makes
 * at a browser, not something a script inherits.
 *
 * ## What "public" means
 *
 * Public means every member of the **same tenant** may read a workflow and
 * copy it into their own library. It never crosses a tenant boundary — the
 * plaza query is scoped by `tenant_id` like every other read here.
 *
 * Contract:
 *   GET  /workflows                  -> {items: Workflow[]}
 *   GET  /workflows/plaza            -> WorkflowPage
 *   GET  /workflows/:id              -> Workflow
 *   GET  /workflows/:id/file         -> {url: string}
 *   POST /workflows/:id/promote      -> {promoted: number}  (tenant administrator)
 *   PUT  /workflows/:id/public       -> Workflow           (the owner)
 *   POST /workflows/:id/fork         -> Workflow           (anybody who may read it)
 */

const express = require('express');
const { authRequired, adminRequired, authRequiredOrApiKey } = require('../lib/auth');
const { isAllTenants } = require('../lib/tenant');
const { asyncHandler } = require('../lib/http');
const { toWorkflow, toPage, storageUrl } = require('../lib/dto');
const { auditAction } = require('../lib/audit');
const { WORKFLOW_COLUMNS, forkWorkflow, setWorkflowPublic } = require('../lib/personal-workflows');

const MAX_PAGE_SIZE = 100;
const DEFAULT_PAGE_SIZE = 20;

/**
 * A positive integer, or the fallback. Clamped so one request cannot ask for
 * a page the server will not build.
 *
 * @param {unknown} value
 * @param {number} fallback
 * @param {number} max
 * @returns {number}
 */
function positiveInt(value, fallback, max) {
  const parsed = Number.parseInt(String(value ?? ''), 10);
  if (!Number.isFinite(parsed) || parsed < 1) return fallback;
  return Math.min(parsed, max);
}

/**
 * Who is reading, whichever credential they used.
 *
 * A session carries `req.user`; an API key carries its owner on the scope.
 * Both answer the same two questions — which tenant, and which person — and
 * the answers are what every query below is built from.
 *
 * @param {import('express').Request} req
 * @returns {{tenantId: string|null, userId: number|string|null,
 *            seesTenant: boolean, isSuperadmin: boolean}}
 */
function readerOf(req) {
  const scope = req.tenantScope;
  const user = req.user || null;
  return {
    tenantId: scope ? scope.tenantId : user ? user.tenant_id : null,
    userId: user ? user.id : scope ? scope.userId ?? null : null,
    // A key speaks for one person and reads that person's library. Only a
    // session may widen the read to the whole tenant.
    seesTenant: Boolean(user) && (user.role === 'admin' || user.role === 'superadmin'),
    isSuperadmin: Boolean(scope && scope.isSuperadmin),
  };
}

/**
 * @param {{db: object}} deps
 * @returns {import('express').Router}
 */
function createWorkflowsRouter({ db }) {
  const router = express.Router();

  /**
   * One row the caller may read: their own, the whole tenant's when they are
   * an administrator, or any **public** row in their tenant.
   */
  async function findForReader(req) {
    const reader = readerOf(req);
    // tenant-lint: allow the row is scoped by the tenant that owns it
    if (isAllTenants(req.tenantScope)) {
      return (
        (await db
          .prepare(`SELECT ${WORKFLOW_COLUMNS} FROM personal_workflows WHERE id = ?`)
          .get(req.params.id)) || null
      );
    }
    const row = await db
      .prepare(
        `SELECT ${WORKFLOW_COLUMNS} FROM personal_workflows
          WHERE id = ? AND tenant_id = ?
            AND (user_id = ? OR is_public = 1 OR ? = 1)`,
      )
      .get(req.params.id, reader.tenantId, reader.userId ?? -1, reader.seesTenant ? 1 : 0);
    return row || null;
  }

  /** The `name` / `model_name` search both listings share. */
  function searchClause(keyword, where, params) {
    if (!keyword) return;
    where.push("(name LIKE ? OR COALESCE(model_name, '') LIKE ?)");
    params.push(`%${keyword}%`, `%${keyword}%`);
  }

  router.get('/workflows', authRequiredOrApiKey(db), asyncHandler(async (req, res) => {
    const reader = readerOf(req);
    const keyword = String(req.query.q || '').trim();
    const where = [];
    const params = [];

    searchClause(keyword, where, params);
    if (!reader.seesTenant) {
      // An ownerless key has no library of its own: it sees the plaza and
      // nothing else, which `findForReader` and the listing below agree on.
      where.push('user_id = ?');
      params.push(reader.userId ?? -1);
    }

    // The tenant is part of the filter, not a request parameter — and it is
    // unshifted, so `where[0]` is always the tenant condition whatever the
    // filters above pushed. A platform administrator's scope covers every
    // tenant, so their listing names none.
    if (!isAllTenants(req.tenantScope)) {
      where.unshift('tenant_id = ?');
      params.unshift(reader.tenantId);
    }

    const clause = where.length ? `WHERE ${where.join(' AND ')}` : '';
    // tenant-lint: allow a superadmin reads across every tenant
    const rows = await db
      .prepare(`SELECT ${WORKFLOW_COLUMNS} FROM personal_workflows ${clause} ORDER BY created_at DESC`)
      .all(...params);
    return res.json({ items: rows.map(toWorkflow) });
  }));

  /**
   * The tenant's published workflows.
   *
   * It is paged because it is the one listing here that is not bounded by "my
   * own rows": a tenant with a hundred published workflows still needs a page
   * that ends.
   */
  router.get('/workflows/plaza', authRequiredOrApiKey(db), asyncHandler(async (req, res) => {
    const reader = readerOf(req);
    if (!reader.tenantId || isAllTenants(req.tenantScope)) {
      return res.status(400).json({ detail: '需要先进入一个租户才能看它的广场' });
    }
    const keyword = String(req.query.q || '').trim();
    const page = positiveInt(req.query.page, 1, 100000);
    const pageSize = positiveInt(req.query.page_size, DEFAULT_PAGE_SIZE, MAX_PAGE_SIZE);

    const where = ['tenant_id = ?', 'is_public = 1'];
    const params = [reader.tenantId];
    searchClause(keyword, where, params);
    const clause = `WHERE ${where.join(' AND ')}`;

    // tenant-lint: allow the plaza is scoped by the tenant that owns it
    const counted = await db
      .prepare(`SELECT COUNT(*) AS c FROM personal_workflows ${clause}`)
      .get(...params);
    // tenant-lint: allow the plaza is scoped by the tenant that owns it
    const rows = await db
      .prepare(
        `SELECT ${WORKFLOW_COLUMNS} FROM personal_workflows ${clause}
          ORDER BY published_at DESC, created_at DESC
          LIMIT ? OFFSET ?`,
      )
      .all(...params, pageSize, (page - 1) * pageSize);
    return res.json(toPage(rows.map(toWorkflow), Number(counted.c || 0), page, pageSize));
  }));

  router.get('/workflows/:id', authRequiredOrApiKey(db), asyncHandler(async (req, res) => {
    const row = await findForReader(req);
    if (!row) return res.status(404).json({ detail: 'Not found' });
    return res.json(toWorkflow(row));
  }));

  router.get('/workflows/:id/file', authRequiredOrApiKey(db), asyncHandler(async (req, res) => {
    const row = await findForReader(req);
    if (!row) return res.status(404).json({ detail: 'Not found' });
    return res.json({ url: storageUrl(row.file_path, row.tenant_id) });
  }));

  /**
   * Publish one of the caller's own workflows, or take it back down.
   *
   * The owner is part of the UPDATE's condition, so a key that does not speak
   * for the owner changes nothing — and the answer is 404 either way, because
   * the difference would let anybody probe which ids exist.
   */
  router.put('/workflows/:id/public', authRequiredOrApiKey(db), asyncHandler(async (req, res) => {
    const reader = readerOf(req);
    if (reader.userId == null) {
      return res.status(403).json({ detail: '这把 Key 没有归属账号，不能公开工作流' });
    }
    const body = req.body || {};
    if (typeof body.is_public !== 'boolean') {
      return res.status(400).json({ detail: 'is_public 必须是 true 或 false' });
    }
    const row = await setWorkflowPublic(
      db,
      reader.tenantId,
      req.params.id,
      reader.userId,
      body.is_public,
    );
    if (!row) return res.status(404).json({ detail: 'Not found' });
    await auditAction(db, req, {
      action: 'workflow.public_changed',
      resourceType: 'workflow',
      resourceId: row.id,
      details: { is_public: body.is_public },
    });
    return res.json(toWorkflow(row));
  }));

  /**
   * Copy a workflow the caller may read into their own library.
   *
   * The copy is theirs from then on: they may rename it, publish it again or
   * push new output with it, and nothing they do touches the original.
   */
  router.post('/workflows/:id/fork', authRequiredOrApiKey(db), asyncHandler(async (req, res) => {
    const reader = readerOf(req);
    if (reader.userId == null) {
      return res.status(403).json({ detail: '这把 Key 没有归属账号，不能拉取到个人库' });
    }
    if (isAllTenants(req.tenantScope)) {
      return res.status(400).json({ detail: '平台管理员没有自己的个人库，请先进入一个租户' });
    }
    const source = await findForReader(req);
    if (!source) return res.status(404).json({ detail: 'Not found' });
    if (String(source.user_id) === String(reader.userId)) {
      return res.status(400).json({ detail: '这是你自己的工作流，不需要拉取' });
    }
    const row = await forkWorkflow(db, reader.tenantId, source, reader.userId);
    await auditAction(db, req, {
      action: 'workflow.forked',
      resourceType: 'workflow',
      resourceId: row.id,
      details: { source_workflow_id: source.id },
    });
    return res.status(201).json(toWorkflow(row));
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
