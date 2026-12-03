'use strict';

/**
 * Per-tenant storage backend selection.
 *
 * Four choices, one at a time: the platform filesystem, an S3-compatible
 * object store, Azure Blob Storage, or Baidu Netdisk. A tenant administrator
 * switches their own tenant; the platform administrator may switch any tenant.
 * Every credential is write-only — the read side reports only whether it is
 * set.
 *
 * Contract:
 *   GET  /storage-settings        -> StorageSettings
 *   PUT  /storage-settings        {storage_backend?, ...provider fields} -> StorageSettings
 *   POST /storage-settings/test   -> {ok, reason?}
 */

const express = require('express');
const { adminRequired } = require('../lib/auth');
const { asyncHandler } = require('../lib/http');
const { resolveWriteTenant, isAllTenants } = require('../lib/tenant');
const { auditAction } = require('../lib/audit');
const storageBackend = require('../lib/storage-backend');
const s3 = require('../lib/s3');

const COLUMNS = [
  'storage_backend',
  's3_endpoint', 's3_bucket', 's3_region', 's3_prefix', 's3_access_key', 's3_secret_key', 's3_path_style',
  'azure_account', 'azure_container', 'azure_key', 'azure_suffix', 'azure_prefix',
  'baidu_app_name', 'baidu_app_key', 'baidu_app_secret', 'baidu_refresh_token', 'baidu_prefix',
].join(', ');

function text(value) {
  return String(value || '');
}

function toSettings(row) {
  const backend = ['s3', 'azure', 'baidu'].includes(row.storage_backend) ? row.storage_backend : 'local';
  // Whether the selected backend is finished. A tenant that chose Baidu and
  // has not filled the credentials in is writing to platform storage, and the
  // settings page has to say so — otherwise the form says one thing and the
  // files do another.
  const configured = storageBackend.credentialsComplete(
    {
      storage_backend: backend,
      s3: {
        endpoint: text(row.s3_endpoint),
        bucket: text(row.s3_bucket),
        accessKey: text(row.s3_access_key),
        secretKey: text(row.s3_secret_key),
      },
      azure: {
        account: text(row.azure_account),
        container: text(row.azure_container),
        key: text(row.azure_key),
      },
      baidu: {
        appName: text(row.baidu_app_name),
        appKey: text(row.baidu_app_key),
        appSecret: text(row.baidu_app_secret),
        refreshToken: text(row.baidu_refresh_token),
      },
    },
    backend,
  );
  return {
    storage_backend: backend,
    // What new uploads really use right now.
    effective_backend: configured ? backend : 'local',
    backend_configured: configured,
    s3_endpoint: text(row.s3_endpoint),
    s3_bucket: text(row.s3_bucket),
    s3_region: text(row.s3_region) || 'us-east-1',
    s3_prefix: text(row.s3_prefix),
    s3_path_style: Boolean(row.s3_path_style),
    s3_access_key_set: Boolean(row.s3_access_key),
    s3_secret_key_set: Boolean(row.s3_secret_key),
    azure_account: text(row.azure_account),
    azure_container: text(row.azure_container),
    azure_suffix: text(row.azure_suffix) || 'blob.core.windows.net',
    azure_prefix: text(row.azure_prefix),
    azure_key_set: Boolean(row.azure_key),
    baidu_app_name: text(row.baidu_app_name),
    baidu_app_key: text(row.baidu_app_key),
    baidu_prefix: text(row.baidu_prefix),
    baidu_app_secret_set: Boolean(row.baidu_app_secret),
    baidu_refresh_token_set: Boolean(row.baidu_refresh_token),
  };
}

function createStorageSettingsRouter({ db }) {
  const router = express.Router();
  const requireAdmin = adminRequired(db);

  async function readRow(tenantId) {
    // tenant-lint: allow the storage settings belong to the tenant they serve
    return db.prepare(`SELECT ${COLUMNS} FROM tenants WHERE id = ?`).get(tenantId);
  }

  router.get('/storage-settings', requireAdmin, asyncHandler(async (req, res) => {
    // Reading the configuration is not a write. A platform administrator
    // looking at 偏好设置 before choosing a tenant gets the platform's own
    // default instead of a 400 that reads like a broken page.
    if (isAllTenants(req.tenantScope)) {
      return res.json({
        storage_backend: 'local',
        effective_backend: 'local',
        backend_configured: true,
        s3_endpoint: '',
        s3_bucket: '',
        s3_region: 'us-east-1',
        s3_prefix: '',
        s3_path_style: false,
        s3_access_key_set: false,
        s3_secret_key_set: false,
        azure_account: '',
        azure_container: '',
        azure_suffix: 'blob.core.windows.net',
        azure_prefix: '',
        azure_key_set: false,
        baidu_app_name: '',
        baidu_app_key: '',
        baidu_prefix: '',
        baidu_app_secret_set: false,
        baidu_refresh_token_set: false,
      });
    }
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
    if (!['local', 's3', 'azure', 'baidu'].includes(backend)) {
      return res.status(400).json({ detail: 'storage_backend must be local, s3, azure or baidu' });
    }
    // A field that is absent keeps its value; an explicit empty string clears.
    const pick = (name, fallback) => (body[name] === undefined ? fallback : String(body[name] || '').trim());
    const secret = (name, fallback) => (body[name] === undefined ? fallback : String(body[name] || ''));

    const s3Endpoint = pick('s3_endpoint', current.s3_endpoint);
    // The endpoint is the server's own outbound request, so it is checked
    // before it is **stored**, not only when the connection test runs. A tenant
    // administrator passes `adminRequired`, and an endpoint pointing at
    // `169.254.169.254`, `127.0.0.1` or an internal service would otherwise be
    // written to the tenant row and then fetched on every upload. The same
    // guard `lib/net.js` gives the "import by URL" feature and the webhook
    // door, with the same opt-out for an object store on a private network.
    if (s3Endpoint) {
      try {
        await s3.assertPublicEndpoint(s3Endpoint);
      } catch (error) {
        return res.status(error.status || 400).json({ detail: error.message });
      }
    }

    const next = [
      backend,
      s3Endpoint,
      pick('s3_bucket', current.s3_bucket),
      pick('s3_region', current.s3_region) || 'us-east-1',
      pick('s3_prefix', current.s3_prefix),
      pick('s3_access_key', current.s3_access_key),
      secret('s3_secret_key', current.s3_secret_key),
      body.s3_path_style === undefined ? Boolean(current.s3_path_style) : Boolean(body.s3_path_style),
      pick('azure_account', current.azure_account),
      pick('azure_container', current.azure_container),
      secret('azure_key', current.azure_key),
      pick('azure_suffix', current.azure_suffix) || 'blob.core.windows.net',
      pick('azure_prefix', current.azure_prefix),
      pick('baidu_app_name', current.baidu_app_name),
      pick('baidu_app_key', current.baidu_app_key),
      secret('baidu_app_secret', current.baidu_app_secret),
      secret('baidu_refresh_token', current.baidu_refresh_token),
      pick('baidu_prefix', current.baidu_prefix),
    ];
    // tenant-lint: allow the update is scoped by the tenant it configures
    await db
      .prepare(
        `UPDATE tenants SET storage_backend = ?, s3_endpoint = ?, s3_bucket = ?, s3_region = ?,
           s3_prefix = ?, s3_access_key = ?, s3_secret_key = ?, s3_path_style = ?,
           azure_account = ?, azure_container = ?, azure_key = ?, azure_suffix = ?, azure_prefix = ?,
           baidu_app_name = ?, baidu_app_key = ?, baidu_app_secret = ?, baidu_refresh_token = ?, baidu_prefix = ?
         WHERE id = ?`,
      )
      .run(...next, tenantId);
    await auditAction(db, req, {
      action: 'tenant.storage.updated',
      resourceType: 'tenant',
      resourceId: tenantId,
      details: { storage_backend: backend },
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