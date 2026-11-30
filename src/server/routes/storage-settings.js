'use strict';

/**
 * Per-tenant storage backend selection.
 *
 * A tenant uses either the platform's filesystem or an S3-compatible object
 * store, never both for a new write. A tenant administrator may switch their
 * own tenant; the platform administrator may switch any tenant with X-Tenant.
 * Credentials are write-only — the read side reports only whether they are set.
 *
 * Contract:
 *   GET  /storage-settings        -> StorageSettings
 *   PUT  /storage-settings        {storage_backend?, s3_*, clear_s3_secret?} -> StorageSettings
 *   POST /storage-settings/test   -> {ok: boolean, reason?: string}
 */

const express = require('express');
const { adminRequired } = require('../lib/auth');
const { asyncHandler } = require('../lib/http');
const { resolveWriteTenant } = require('../lib/tenant');
const { auditAction } = require('../lib/audit');
const storageBackend = require('../lib/storage-backend');

const STORAGE_COLUMNS =
  'storage_backend, s3_endpoint, s3_bucket, s3_region, s3_prefix, s3_access_key, s3_secret_key, s3_path_style';

function toSettings(row) {
  return {
    storage_backend: row.storage_backend === 's3' ? 's3' : 'local',
    s3_endpoint: String(row.s3_endpoint || ''),
    s3_bucket: String(row.s3_bucket || ''),
    s3_region: String(row.s3_region || ''),
    s3_prefix: String(row.s3_prefix || ''),
    s3_access_key_set: Boolean(row.s3_access_key),
    s3_secret_key_set: Boolean(row.s3_secret_key),
    s3_path_style: Boolean(row.s3_path_style),
  };
}

function createStorageSettingsRouter({ db }) {
  const router = express.Router();
  const requireAdmin = adminRequired(db);

  async function readRow(tenantId) {
    // tenant-lint: allow the storage settings belong to the tenant they serve
    return db.prepare(`SELECT ${STORAGE_COLUMNS} FROM tenants WHERE id = ?`).get(tenantId);
  }

  router.get('/storage-settings', requireAdmin, asyncHandler(async (req, res) => {
    const tenantId = await resolveWriteTenant(db, req.tenantScope);
    const row = await readRow(tenantId);
    if (!row) return res.status(404).json({ detail: 'Tenant not found' });
    return res.json(toSettings(row));
  }));

  router.put('/storage-settings', requireAdmin, asyncHandler(async (req, res) => {
    const tenantId = await resolveWriteTenant(db, req.tenantScope);
    const current = await readRow(tenantId);
    if (!current) return res.status(404).json({ detail: 'Tenant not found' });
    const body = req.body || {};
    const backend = body.storage_backend === undefined ? current.storage_backend : String(body.storage_backend);
    if (backend !== 'local' && backend !== 's3') {
      return res.status(400).json({ detail: 'storage_backend must be local or s3' });
    }
    const pick = (name, fallback) =>
      body[name] === undefined ? fallback : String(body[name] || '').trim();
    const next = {
      backend,
      endpoint: pick('s3_endpoint', current.s3_endpoint || ''),
      bucket: pick('s3_bucket', current.s3_bucket || ''),
      region: pick('s3_region', current.s3_region || 'us-east-1'),
      prefix: pick('s3_prefix', current.s3_prefix || ''),
      accessKey: pick('s3_access_key', current.s3_access_key || ''),
      pathStyle:
        body.s3_path_style === undefined
          ? Boolean(current.s3_path_style)
          : Boolean(body.s3_path_style),
    };
    const secret = body.s3_secret_key === undefined
      ? String(current.s3_secret_key || '')
      : body.clear_s3_secret
        ? ''
        : String(body.s3_secret_key || '');

    // tenant-lint: allow the update is scoped by the tenant it configures
    await db
      .prepare(
        `UPDATE tenants SET storage_backend = ?, s3_endpoint = ?, s3_bucket = ?, s3_region = ?,
           s3_prefix = ?, s3_access_key = ?, s3_secret_key = ?, s3_path_style = ?
         WHERE id = ?`,
      )
      .run(
        next.backend,
        next.endpoint,
        next.bucket,
        next.region,
        next.prefix,
        next.accessKey,
        secret,
        next.pathStyle ? 1 : 0,
        tenantId,
      );
    await auditAction(db, req, {
      action: 'tenant.storage.updated',
      resourceType: 'tenant',
      resourceId: tenantId,
      details: { storage_backend: next.backend, s3_bucket: next.bucket },
    });
    return res.json(toSettings(await readRow(tenantId)));
  }));

  router.post('/storage-settings/test', requireAdmin, asyncHandler(async (req, res) => {
    const tenantId = await resolveWriteTenant(db, req.tenantScope);
    try {
      await storageBackend.test(db, tenantId);
      return res.json({ ok: true });
    } catch (error) {
      return res.json({ ok: false, reason: error.message });
    }
  }));

  return router;
}

module.exports = createStorageSettingsRouter;
