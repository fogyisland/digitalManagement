'use strict';

/**
 * Asset routes.
 *
 * Contract (mirrored by `frontend/src/api/assets.ts`):
 *   GET    /assets                    ?q=&asset_type=&category_id=&tag_names=
 *                                     &uploader_id=&source_tool=&job_id=&status=
 *                                     &include_deleted=&order_by=&page=&page_size=
 *                                     -> PageResponse<Asset>
 *   GET    /assets/:id                -> Asset
 *   GET    /assets/:id/manifest       -> AssetManifest
 *   POST   /assets/upload             multipart "files" -> {items: Asset[], count}
 *   PUT    /assets/:id                -> Asset
 *   DELETE /assets/:id                -> 204   (soft delete; ?permanent=true erases)
 *   POST   /assets/:id/restore        -> Asset
 *   POST   /assets/:id/download       -> {download_url, filename, size, mime_type}
 *   GET    /assets/:id/workflow       -> the ComfyUI workflow, as a file
 *   POST   /assets/import-url         {url, title?, source_tool?, ...} -> Asset
 *   POST   /assets/from-comfyui/:job_id {url?, title?, ...} -> Asset
 *
 * Deletion is destructive in two different ways and the API makes that
 * explicit: the default is a soft delete (the row and its files stay, the
 * asset can be restored), `?permanent=true` erases the row and the files.
 *
 * Route order matters: the concrete paths (`/assets/upload`,
 * `/assets/from-comfyui/:job_id`) are registered BEFORE the `:id` variants
 * so a literal segment is never swallowed by the parameterised one.
 */

const express = require('express');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { nanoid } = require('nanoid');
const { getConfig } = require('../config');
const { authRequired } = require('../lib/auth');
const { writeRequired, deleteRequired } = require('../lib/role-gate');
const { resolveWriteTenant } = require('../lib/tenant');
const { auditAction } = require('../lib/audit');
const { toAsset, storageUrl } = require('../lib/dto');
const {
  listAssets,
  findAssetById,
  updateAsset,
  softDeleteAsset,
  restoreAsset,
  permanentlyDeleteAsset,
  processUpload,
} = require('../lib/assets');
const { fetchRemoteFile } = require('../lib/net');
const { metadataText, safeParse, parseBoolean, parseSeed, slugify } = require('../lib/util');
const { uploadExtras } = require('../lib/upload');
const { configFor: storageConfigFor } = require('../lib/storage-backend');
const { asyncHandler } = require('../lib/http');

/**
 * Build a `Content-Disposition` header for a file name.
 *
 * A header value is bytes, not text: Node refuses to write a non-ASCII
 * character into one, and a Chinese asset title makes for a non-ASCII file
 * name. The header therefore carries two names — an ASCII one for the
 * clients that read only the plain parameter, and the UTF-8 one
 * (RFC 5987) for the ones that read the real thing.
 *
 * @param {string} filename
 * @returns {string}
 */
function contentDisposition(filename) {
  const name = String(filename || 'download');
  const ascii = name.replace(/[^\x20-\x7E]/g, '_').replace(/["\\]/g, '') || 'download';
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(name)}`;
}

/**
 * @param {{db: object, uploader: import('multer').Multer}} deps
 * @returns {import('express').Router}
 */
function createAssetsRouter({ db, uploader }) {
  const router = express.Router();

  // --- Concrete paths first -------------------------------------------------

  router.post(
    '/assets/upload',
    writeRequired(db),
    uploader.array('files', 20),
    asyncHandler(async (req, res) => {
      if (!req.files || !req.files.length) {
        return res.status(400).json({ detail: 'No files' });
      }
      const extras = uploadExtras(req.body || {});
      const storageDir = getConfig().storageDir;
      // A write lands in one concrete tenant — see `resolveWriteTenant`.
      const tenantId = await resolveWriteTenant(db, req.tenantScope);
      const results = [];
      for (let index = 0; index < req.files.length; index += 1) {
        const file = req.files[index];
        const perFile = { ...extras };
        // A shared title across a batch would produce indistinguishable rows,
        // so each file gets its own numbered variant.
        if (extras.title && req.files.length > 1) {
          perFile.title = `${extras.title} (${index + 1})`;
        }
        const result = await processUpload({
          db,
          storageDir,
          file,
          ownerId: req.user.id,
          source: 'admin',
          extra: perFile,
          tenantId,
        });
        results.push(result.asset);
      }
      await auditAction(db, req, {
        action: 'asset.created',
        resourceType: 'asset',
        resourceId: results.length === 1 ? results[0].id : null,
        details: { count: results.length, titles: results.map((asset) => asset.title).slice(0, 10) },
      });
      return res.status(201).json({ items: results.map(toAsset), count: results.length });
    }),
  );

  router.post('/assets/import-url', writeRequired(db), asyncHandler(async (req, res) => {
    const body = req.body || {};
    if (!body.url) return res.status(400).json({ detail: 'url required' });
    let downloaded;
    try {
      downloaded = await fetchRemoteFile(body.url, getConfig().maxFileSize);
    } catch (e) {
      const status = e && e.status ? e.status : 502;
      return res.status(status).json({ detail: e.message });
    }
    // The library stores what it is given and serves it back from this
    // origin, so there is a list of what may be stored at all. The name
    // comes from the URL path, and a URL is under the caller's control —
    // so a URL ending in `.html` is refused here.
    //
    // The refusal has to say *which* file was refused, and where it came
    // from: "the type .html is not accepted" on its own leaves the reader
    // with nothing to act on.
    try {
      const result = await processUpload({
        db,
        storageDir: getConfig().storageDir,
        file: {
          buffer: downloaded.buffer,
          originalname: downloaded.originalname,
          mimetype: downloaded.mimetype,
          size: downloaded.buffer.length,
        },
        ownerId: req.user.id,
        source: 'import-url',
        extra: {
          ...uploadExtras(body),
          source_tool: body.source_tool || 'import-url',
        },
        tenantId: await resolveWriteTenant(db, req.tenantScope),
      });
      await auditAction(db, req, {
        action: 'asset.created',
        resourceType: 'asset',
        resourceId: result.asset.id,
        details: { title: result.asset.title, source: 'import-url', url: body.url },
      });
      return res.status(201).json(toAsset(result.asset));
    } catch (e) {
      if (e && e.status === 400) {
        return res.status(400).json({
          detail:
            `${e.message} ` +
            `(fetched from ${body.url}; the file name decides the type, so the URL has to end in ` +
            'the extension of a supported type)',
        });
      }
      throw e;
    }
  }));

  router.post('/assets/from-comfyui/:job_id', writeRequired(db), asyncHandler(async (req, res) => {
    const jobId = String(req.params.job_id || '').trim();
    if (!jobId) return res.status(400).json({ detail: 'job_id required' });
    const body = req.body || {};
    // A write lands in one concrete tenant — see `resolveWriteTenant`.
    const tenantId = await resolveWriteTenant(db, req.tenantScope);

    const existing = await db
      .prepare(
        "SELECT id FROM assets WHERE tenant_id = ? AND job_id = ? AND status != 'deleted' ORDER BY created_at DESC",
      )
      .get(tenantId, jobId);
    if (existing) {
      return res.json(toAsset(await findAssetById(db, req.tenantScope, existing.id)));
    }

    // With a `url` the real output is downloaded now; without one the asset
    // is registered as a placeholder that waits for the ComfyUI output.
    if (body.url) {
      let downloaded;
      try {
        downloaded = await fetchRemoteFile(body.url, getConfig().maxFileSize);
      } catch (e) {
        const status = e && e.status ? e.status : 502;
        return res.status(status).json({ detail: e.message });
      }
      const result = await processUpload({
        db,
        storageDir: getConfig().storageDir,
        file: {
          buffer: downloaded.buffer,
          originalname: downloaded.originalname,
          mimetype: downloaded.mimetype,
          size: downloaded.buffer.length,
        },
        ownerId: req.user.id,
        source: 'comfyui',
        extra: { ...uploadExtras(body), job_id: jobId, source_tool: body.source_tool || 'comfyui' },
        tenantId,
      });
      await auditAction(db, req, {
        action: 'asset.created',
        resourceType: 'asset',
        resourceId: result.asset.id,
        details: { title: result.asset.title, source: 'comfyui', job_id: jobId },
      });
      return res.status(201).json(toAsset(result.asset));
    }

    const asset = await createPlaceholderAsset(db, {
      tenantId,
      jobId,
      ownerId: req.user.id,
      scope: req.tenantScope,
      storageBackend: (await storageConfigFor(db, tenantId)).storage_backend,
      title: body.title || null,
      prompt: body.prompt || null,
      seed: body.seed,
      model_name: body.model_name || null,
      metadata: body.metadata ? metadataText(body.metadata) : null,
    });
    await auditAction(db, req, {
      action: 'asset.created',
      resourceType: 'asset',
      resourceId: asset.id,
      details: { title: asset.title, source: 'comfyui', job_id: jobId, placeholder: true },
    });
    return res.status(201).json(toAsset(asset));
  }));

  // --- Parameterised paths ---------------------------------------------------

  router.get('/assets', authRequired(db), asyncHandler(async (req, res) => {
    try {
      const { items, total, page, page_size: pageSize } = await listAssets(
        db,
        req.tenantScope,
        req.query,
      );
      return res.json({
        items: items.map(toAsset),
        total: Number(total),
        page,
        page_size: pageSize,
        total_pages: Math.ceil(total / (pageSize > 0 ? pageSize : 1)),
      });
    } catch (e) {
      if (e && e.status === 400) {
        return res.status(400).json({ detail: e.message });
      }
      throw e;
    }
  }));

  router.get('/assets/:id', authRequired(db), asyncHandler(async (req, res) => {
    const asset = await findAssetById(db, req.tenantScope, req.params.id);
    if (!asset) return res.status(404).json({ detail: 'Not found' });
    return res.json(toAsset(asset));
  }));

  router.get('/assets/:id/manifest', authRequired(db), asyncHandler(async (req, res) => {
    const asset = await findAssetById(db, req.tenantScope, req.params.id);
    if (!asset) {
      return res.status(404).json({ code: 'NOT_FOUND', message: 'Asset not found', request_id: nanoid() });
    }
    const extension = path.extname(asset.original_name || '') || '';
    // The file is served through the signed URL route, so the link carries
    // the signature that proves the server issued it for this asset. The URL
    // is absolute when the platform says what address this instance answers
    // at, so the link works outside the browser that asked for it.
    const signedUrl = storageUrl(
      path.posix.join('originals', `${asset.id}${extension}`),
      asset.tenant_id,
    );
    return res.json({
      id: asset.id,
      title: asset.title,
      asset_type: asset.asset_type,
      source_tool: asset.source_tool,
      job_id: asset.job_id,
      prompt: asset.prompt,
      seed: asset.seed,
      model_name: asset.model_name,
      metadata: asset.metadata_json ? safeParse(asset.metadata_json) : null,
      original_path: `originals/${asset.id}${extension}`,
      thumbnail_path: asset.thumbnail_path || null,
      public_url: signedUrl,
      created_at: asset.created_at,
    });
  }));

  router.put('/assets/:id', writeRequired(db), asyncHandler(async (req, res) => {
    const asset = await findAssetById(db, req.tenantScope, req.params.id);
    if (!asset) return res.status(404).json({ detail: 'Not found' });
    // The change itself lives in the library, so this route and the MCP tool
    // change an asset the same way.
    const updated = await updateAsset(db, req.tenantScope, asset, req.body || {});
    await auditAction(db, req, {
      action: 'asset.updated',
      resourceType: 'asset',
      resourceId: asset.id,
      details: { title: updated.title },
    });
    return res.json(toAsset(updated));
  }));

  router.delete('/assets/:id', deleteRequired(db), asyncHandler(async (req, res) => {
    const asset = await findAssetById(db, req.tenantScope, req.params.id);
    if (!asset) return res.status(404).json({ detail: 'Not found' });
    if (parseBoolean(req.query.permanent)) {
      await permanentlyDeleteAsset(db, getConfig().storageDir, req.tenantScope, asset);
    } else {
      await softDeleteAsset(db, req.tenantScope, asset);
    }
    await auditAction(db, req, {
      action: 'asset.deleted',
      resourceType: 'asset',
      resourceId: asset.id,
      details: { title: asset.title, permanent: parseBoolean(req.query.permanent) },
    });
    return res.status(204).end();
  }));

  router.post('/assets/:id/restore', deleteRequired(db), asyncHandler(async (req, res) => {
    const asset = await findAssetById(db, req.tenantScope, req.params.id);
    if (!asset) return res.status(404).json({ detail: 'Not found' });
    if (asset.status !== 'deleted') {
      return res.status(400).json({ detail: 'Asset is not in the trash' });
    }
    const restored = await restoreAsset(db, req.tenantScope, asset);
    await auditAction(db, req, {
      action: 'asset.restored',
      resourceType: 'asset',
      resourceId: asset.id,
      details: { title: restored.title },
    });
    return res.json(toAsset(restored));
  }));

  router.post('/assets/:id/download', authRequired(db), asyncHandler(async (req, res) => {
    const asset = await findAssetById(db, req.tenantScope, req.params.id);
    if (!asset) return res.status(404).json({ detail: 'Not found' });
    const absolute = path.join(getConfig().storageDir, asset.storage_path);
    if (!fs.existsSync(absolute)) {
      return res.status(410).json({ detail: 'The stored file is no longer available' });
    }
    return res.json({
      download_url: storageUrl(asset.storage_path, asset.tenant_id),
      filename: asset.original_name || asset.filename,
      size: asset.file_size,
      mime_type: asset.mime_type,
    });
  }));

  // The ComfyUI workflow that produced the asset, as a file.
  //
  // The workflow lives in the database rather than on disk — it is a document
  // that came with the asset, not a file that was uploaded — so it is handed
  // over here as the document it is. It is served with the same tenant scope
  // as the asset: the workflow is the asset's own history, and a caller who
  // may not see the asset may not see how it was made.
  router.get('/assets/:id/workflow', authRequired(db), asyncHandler(async (req, res) => {
    const asset = await findAssetById(db, req.tenantScope, req.params.id);
    if (!asset) return res.status(404).json({ detail: 'Not found' });

    // The asset's own tenant is the condition, not the caller's scope: a
    // platform administrator who is looking at another tenant's asset reads
    // that tenant's workflow, and nobody else's.
    const row = await db
      .prepare('SELECT workflow_json FROM assets WHERE id = ? AND tenant_id = ?')
      .get(String(asset.id), String(asset.tenant_id));
    const workflow = row && row.workflow_json ? String(row.workflow_json) : null;
    if (!workflow) {
      return res.status(404).json({ detail: 'This asset has no workflow' });
    }

    // The bytes are the node's own. If they are not JSON, saying they are
    // would be a lie — the file is handed over as it came.
    let isJson = false;
    try {
      JSON.parse(workflow);
      isJson = true;
    } catch {
      isJson = false;
    }
    const filename = `${slugify(asset.title || asset.original_name || asset.id) || asset.id}.comfyui.json`;
    res.setHeader('Content-Type', isJson ? 'application/json; charset=utf-8' : 'application/octet-stream');
    res.setHeader('Content-Disposition', contentDisposition(filename));
    res.setHeader('Content-Length', String(Buffer.byteLength(workflow, 'utf8')));
    return res.send(workflow);
  }));

  return router;
}

/**
 * Register a ComfyUI job that has not produced a file yet.
 *
 * The row points at a small JSON descriptor on disk so that the asset has a
 * real file behind it — the storage layout stays consistent and the asset
 * can be rendered without special cases.
 *
 * @param {object} db
 * @param {{jobId: string, ownerId: string, scope: object, title: string|null,
 *          prompt: string|null, seed: number|null|undefined, model_name: string|null,
 *          metadata: unknown|null}} input `scope` is the caller's own tenant
 *          scope — the row is read back with it, so the read can never see
 *          more than the caller already may.
 * @returns {Promise<any>} the created asset row
 */
async function createPlaceholderAsset(db, input) {
  const storageDir = getConfig().storageDir;
  const tenantId = input.tenantId || 'default';
  const id = nanoid();
  const relativePath = path.join('placeholders', `${id}.json`);
  // The metadata is text, the same text that goes into the column. A payload
  // that is not valid JSON is text that does not parse — it is still the
  // reader's text, and it is kept as it arrived. (See `metadataText`.)
  const metadataJson = input.metadata ? metadataText(input.metadata) : null;
  const descriptor = {
    placeholder: true,
    job_id: input.jobId,
    title: input.title,
    prompt: input.prompt,
    seed: parseSeed(input.seed),
    model_name: input.model_name,
    metadata: metadataJson,
    registered_at: new Date().toISOString(),
  };
  fs.mkdirSync(path.join(storageDir, 'placeholders'), { recursive: true });
  fs.writeFileSync(path.join(storageDir, relativePath), JSON.stringify(descriptor, null, 2));

  const fileHash = crypto.createHash('sha256').update(`comfyui-placeholder:${input.jobId}`).digest('hex');
  await db
    .prepare(
      // 23 columns, 23 placeholders, 23 arguments — the three lists have to be
      // the same length. `storage_backend` joined the columns and the
      // arguments; the placeholder list kept an extra `?`, so MySQL answered
      // `ER_WRONG_VALUE_COUNT_ON_ROW` and every placeholder registration was a
      // 500. The contract check catches it — it was hidden behind an earlier
      // failure in the same run.
      `INSERT INTO assets (id, tenant_id, title, filename, original_name, mime_type, file_size, file_hash, asset_type,
       storage_path, thumbnail_path, uploaded_by, owner_user_id, library_kind, storage_backend,
       source, status, source_tool, prompt, seed, model_name, job_id, metadata_json)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
    id,
    tenantId,
    input.title || `ComfyUI job ${input.jobId}`,
    `${id}.json`,
    input.jobId,
    'application/x-dam-placeholder',
    0,
    fileHash,
    'other',
    relativePath,
    null,
    input.ownerId,
    input.ownerId,
    'personal',
    input.storageBackend || 'local',
    'comfyui',
    'processing',
    'comfyui',
    input.prompt,
    parseSeed(input.seed),
    input.model_name,
    input.jobId,
    input.metadata ? metadataText(input.metadata) : null,
  );
  // Read the row back with a scope that can see it. The placeholder is
  // `library_kind = 'personal'`, so a scope with neither `userId` nor `role`
  // hits the personal-library rule in `findAssetById` and answers null — the
  // caller then read `.id` off it and the route was a 500.
  return await findAssetById(db, input.scope, id);
}

module.exports = createAssetsRouter;
