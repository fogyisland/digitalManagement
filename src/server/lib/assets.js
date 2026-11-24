'use strict';

/**
 * Asset domain logic: uploading, tagging and the three deletion states an
 * asset can be in (active / soft-deleted / permanently removed).
 *
 * The read side — the row's columns, the filter builder, the list and the
 * single-row read — lives in `asset-query.js`, and the tag links live in
 * `asset-tags.js`; this module re-exports both, so every caller still
 * requires `lib/assets` and nothing but the file layout changed. The splits
 * exist because the halves are edited for different reasons (a list filter
 * versus an upload path versus a tag count), and one file holding all of
 * them grew past the project's 500-line limit.
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { nanoid } = require('nanoid');
const { parseSeed } = require('./util');
const { DEFAULT_TENANT_ID } = require('./tenant-schema');
const { isAllTenants } = require('./tenant');
const { toAsset, parseWebhookEvents } = require('./dto');
const webhookLib = require('./webhook');
const assetQuery = require('./asset-query');
const assetTags = require('./asset-tags');
const { detectAssetType, findAssetById } = assetQuery;
const { attachTags, detachAllTags, replaceTags, syncTagUsageCounts, syncTagUsageCountsWithout } = assetTags;
const {
  extensionOf,
  contentTypeForUpload,
  assertAllowedUploadType,
} = require('./upload-types');

/**
 * Does this endpoint want to receive `event`?
 *
 * @param {string|null|undefined} csv the raw `events` column
 * @param {string} event
 * @returns {boolean}
 */
function endpointSubscribesTo(csv, event) {
  const subscribed = parseWebhookEvents(csv);
  if (subscribed.length === 0) return true; // no subscription = all events
  return subscribed.includes(event);
}

/**
 * Fan-out an asset event to every active webhook endpoint subscribed to it.
 *
 * Fire-and-forget: each dispatch runs on its own promise chain so the HTTP
 * request never blocks on a slow or dead receiver.
 *
 * @param {object} db
 * @param {string} event
 * @param {Record<string, any>} assetRow
 * @returns {Promise<void>}
 */
async function emitAssetEvent(db, event, assetRow) {
  const asset = toAsset(assetRow) || assetRow;
  let endpoints;
  try {
    const tenantId = (assetRow && assetRow.tenant_id) || DEFAULT_TENANT_ID;
    endpoints = await db
      .prepare(
        'SELECT id, url, secret, events, tenant_id FROM webhook_endpoints WHERE tenant_id = ? AND is_active = 1',
      )
      .all(tenantId);
  } catch (e) {
    console.error('[webhook] failed to list active endpoints', {
      event,
      assetId: asset && asset.id,
      err: e.message,
    });
    return;
  }
  if (!endpoints.length) return;
  for (const endpoint of endpoints) {
    if (!endpointSubscribesTo(endpoint.events, event)) continue;
    webhookLib
      .dispatch(db, endpoint, event, asset)
      .catch((e) => console.warn('[webhook] dispatch err', { event, endpointId: endpoint.id, err: e.message }));
  }
}

/**
 * The sha256 of a file on disk.
 *
 * A file that is too big to hold in memory is hashed by reading it, not by
 * loading it — the same reason the chunked upload merges its parts on disk.
 *
 * @param {string} filePath
 * @returns {Promise<string>} lowercase hex digest
 */
function hashFile(filePath) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const stream = fs.createReadStream(filePath);
    stream.on('error', reject);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('end', () => resolve(hash.digest('hex')));
  });
}

/**
 * Store an uploaded buffer as a new asset.
 *
 * The file arrives either as a buffer (the multipart doors) or as a path on
 * disk (the chunked door, whose whole point is a file that does not fit in
 * memory). The path form never loads the file into memory.
 *
 * @param {Object} params
 * @param {object} params.db
 * @param {string} params.storageDir
 * @param {{buffer?: Buffer, path?: string, originalname: string, mimetype: string, size: number}} params.file
 * @param {string|null} params.ownerId
 * @param {string} params.source
 * @param {Object} [params.extra]
 * @returns {Promise<{duplicate: boolean, asset: any}>}
 */
async function processUpload({ db, storageDir, file, ownerId, source, extra, tenantId }) {
  const effectiveTenantId = tenantId || DEFAULT_TENANT_ID;
  const scope = { tenantId: effectiveTenantId, isSuperadmin: false };

  // --- the type gate ----------------------------------------------------
  //
  // Every door that receives a file ends up here — the admin upload, the
  // URL import, the ComfyUI hand-back, the ingest door, the public
  // delivery door, MCP and the chunked upload. Nine call sites, one
  // function. So this is where the check belongs: a door added later is
  // covered without anyone remembering to cover it.
  //
  // The check comes **before** anything is written. A refused file must not
  // leave bytes on disk, a row in the table, or a thumbnail in the
  // thumbnails folder.
  //
  // The decision is the **extension**, not the content type the caller
  // declared: a declaration is a claim, and a caller who is willing to
  // claim `image/png` for an HTML file is exactly the caller this has to
  // stop. The content type that gets stored is the one the list names, so
  // the row and the bytes always agree.
  const extension = extensionOf(file.originalname);
  assertAllowedUploadType(extension, file.originalname);
  const mimeType = contentTypeForUpload(extension);

  const sourcePath = file.path || null;
  const hash = sourcePath
    ? await hashFile(sourcePath)
    : crypto.createHash('sha256').update(file.buffer).digest('hex');
  const existing = await db
    .prepare('SELECT id, status FROM assets WHERE tenant_id = ? AND file_hash = ?')
    .get(effectiveTenantId, hash);
  if (existing) {
    // A file that only lives in the trash is brought back instead of being
    // reported as a duplicate: re-uploading something the user can see in
    // the trash should put it back in the library, not silently do nothing.
    if (existing.status === 'deleted') {
      const restored = await restoreAsset(db, scope, await findAssetById(db, scope, existing.id));
      return { duplicate: false, asset: restored, restored: true };
    }
    return {
      duplicate: true,
      asset: await findAssetById(db, scope, existing.id),
    };
  }

  const id = nanoid();
  // The stored name carries the extension the list named — not the one the
  // caller's file name happened to have. The two are the same here (the
  // gate refused anything else), but the stored name is what the storage
  // route reads back to decide the content type, so it is written from the
  // list rather than from the request.
  const storageName = `${id}${extension}`;
  const storagePath = path.join('originals', storageName);
  const destination = path.join(storageDir, storagePath);
  if (sourcePath) {
    // The file is already on disk — it is moved into place, not read.
    fs.copyFileSync(sourcePath, destination);
  } else {
    fs.writeFileSync(destination, file.buffer);
  }

  let width = null;
  let height = null;
  let duration = null;
  let thumbnailPath = null;
  try {
    const sharp = require('sharp');
    if (mimeType.startsWith('image/')) {
      // Sharp reads a path or a buffer; the path form keeps the pixels out
      // of this process's memory.
      const pixels = sourcePath || file.buffer;
      const meta = await sharp(pixels).metadata();
      width = meta.width ?? null;
      height = meta.height ?? null;
      const thumbName = `${id}.webp`;
      const thumbRelative = path.join('thumbnails', thumbName);
      await sharp(pixels)
        .resize(400, 400, { fit: 'cover' })
        .webp({ quality: 80 })
        .toFile(path.join(storageDir, thumbRelative));
      // The path is recorded only once the file is really there. A thumbnail
      // that could not be written must not leave a link behind that opens
      // nothing: the interface would show a broken image, and the reader
      // would blame the asset instead of the picture it could not make.
      thumbnailPath = thumbRelative;
    }
  } catch (e) {
    console.warn('[thumb] failed (non-fatal):', e.message);
  }

  const assetType = detectAssetType(mimeType);
  const {
    source_tool = null,
    prompt = null,
    seed = null,
    model_name = null,
    job_id = null,
    metadata = null,
    workflow_json = null,
    title = null,
    description = null,
    category_id = null,
    tag_names = null,
  } = extra || {};
  const metadataJson = metadata !== null && metadata !== undefined ? JSON.stringify(metadata) : null;
  // The workflow arrives as text and is stored as text. It is a document, not
  // a structure the database has to understand, and it is written as it
  // arrived — what comes back out is what the transport delivered, byte for
  // byte. (A multipart client normalises the line breaks in a field value;
  // that happens on the way in, not here.)
  const workflowText =
    workflow_json !== null && workflow_json !== undefined ? String(workflow_json) : null;

  // The category has to be one of this tenant's — see `resolveCategoryId`.
  const safeCategoryId = await resolveCategoryId(db, effectiveTenantId, category_id);

  await db
    .prepare(
      `INSERT INTO assets (id, tenant_id, title, description, filename, original_name, mime_type, file_size, file_hash, asset_type,
       category_id, width, height, duration, storage_path, thumbnail_path, uploaded_by, source, status,
       source_tool, prompt, seed, model_name, job_id, metadata_json, workflow_json)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
    id,
    effectiveTenantId,
    title || file.originalname,
    description,
    storageName,
    file.originalname,
    mimeType,
    file.size,
    hash,
    assetType,
    safeCategoryId,
    width,
    height,
    duration,
    storagePath,
    thumbnailPath,
    ownerId || null,
    source || 'admin',
    'ready',
    source_tool,
    prompt,
    parseSeed(seed),
    model_name,
    job_id,
    metadataJson,
    workflowText,
  );

  if (tag_names) await attachTags(db, effectiveTenantId, id, tag_names);

  try {
    await require('./manifest').markAssetForManifestWrite(db, id, 'create', effectiveTenantId);
    setImmediate(() => {
      require('./manifest')
        .writeManifestIndex(db, storageDir)
        .catch((e) => console.warn('[manifest] write failed', e.message));
    });
  } catch (e) {
    console.warn('[manifest] mark failed', e.message);
  }

  const asset = await findAssetById(db, scope, id);
  await emitAssetEvent(db, 'asset.created', asset);
  return { duplicate: false, asset };
}

/**
 * The category an asset belongs to, if it is one of this tenant's.
 *
 * A category id that names another tenant's category would be a dangling
 * reference: the asset would point at a category its own tenant cannot see,
 * and the other tenant's delete would not clean the reference up. So the id is
 * checked against the tenant the asset belongs to, and an id that is not one
 * of its own is dropped rather than written.
 *
 * @param {object} db
 * @param {string} tenantId the tenant the asset belongs to
 * @param {unknown} categoryId the id that was asked for
 * @returns {Promise<string|null>}
 */
async function resolveCategoryId(db, tenantId, categoryId) {
  if (categoryId === undefined || categoryId === null || categoryId === '') return null;
  const row = await db
    .prepare('SELECT id FROM categories WHERE id = ? AND tenant_id = ?')
    .get(String(categoryId), tenantId);
  return row ? row.id : null;
}

/**
 * Move an asset to the trash. The row and its files stay on disk so the
 * asset can be restored.
 *
 * @param {object} db
 * @param {any} asset
 * @returns {Promise<any>} the updated asset row
 */
async function softDeleteAsset(db, scope, asset) {
  // The row was read through the tenant scope, so the update is conditioned on
  // the asset's **own** tenant: a write lands in the tenant the asset belongs
  // to — not in the wildcard, and not in a tenant the caller chose. A platform
  // administrator who reaches this far has reached one specific asset, and
  // that asset's tenant is where the change belongs.
  await db
    .prepare(
      "UPDATE assets SET status = 'deleted', deleted_at = NOW(), updated_at = NOW() WHERE id = ? AND tenant_id = ?",
    )
    .run(asset.id, asset.tenant_id);
  // The tag counts have to follow the asset out of the library: a trashed
  // asset is not in the library any more, so the tags it carried must not
  // keep counting it. The links stay — a restore brings them back.
  await syncTagUsageCounts(db, asset.tenant_id, asset.id);
  const updated = await findAssetById(db, scope, asset.id);
  await emitAssetEvent(db, 'asset.deleted', updated);
  return updated;
}

/**
 * Bring a soft-deleted asset back.
 *
 * @param {object} db
 * @param {any} asset
 * @returns {Promise<any>} the updated asset row
 */
async function restoreAsset(db, scope, asset) {
  // Conditioned on the asset's own tenant, like the delete above.
  await db
    .prepare(
      "UPDATE assets SET status = 'ready', deleted_at = NULL, updated_at = NOW() WHERE id = ? AND tenant_id = ?",
    )
    .run(asset.id, asset.tenant_id);
  // And the tags count it again — it is back in the library.
  await syncTagUsageCounts(db, asset.tenant_id, asset.id);
  const updated = await findAssetById(db, scope, asset.id);
  await emitAssetEvent(db, 'asset.restored', updated);
  return updated;
}

/**
 * Erase an asset for good: files first, then the row and its tag links.
 *
 * @param {object} db
 * @param {string} storageDir
 * @param {any} asset
 * @returns {Promise<void>}
 */
async function permanentlyDeleteAsset(db, storageDir, scope, asset) {
  try {
    fs.unlinkSync(path.join(storageDir, asset.storage_path));
    if (asset.thumbnail_path) fs.unlinkSync(path.join(storageDir, asset.thumbnail_path));
  } catch (e) {
    console.warn('[delete] file removal failed:', e.message);
  }
  // The count has to be *recounted*, not decremented.
  //
  // `detachAllTags` moves the count down by one per link it drops. That is
  // right for an asset that was live and counted — the asset was one of the
  // carriers, and it is gone.
  //
  // But an asset can arrive here straight from the trash, and the trash has
  // already taken it out of the count: a trashed asset is not in the library,
  // so its tags stopped counting it. The decrement then subtracted one that
  // was never there — a tag carried by two assets ended at 0 when one of
  // them was trashed and then purged, while the other was still carrying it.
  // The tag list then showed a tag in use as unused, and the tags that were
  // still in use sank below the ones that were not.
  //
  // So the count is recounted from the assets that are really carrying the
  // tag — the same rule the trash follows.
  await syncTagUsageCountsWithout(db, asset.tenant_id, asset.id);
  // Now the links go. The recount above already read them — so the links
  // are dropped without moving the counts again.
  await detachAllTags(db, asset.id, { adjustCounts: false });
  // Conditioned on the asset's own tenant, like the delete above.
  await db
    .prepare('DELETE FROM assets WHERE id = ? AND tenant_id = ?')
    .run(asset.id, asset.tenant_id);
  // Send the event with the snapshot we read BEFORE the delete — downstream
  // consumers may want the metadata of what was removed.
  await emitAssetEvent(db, 'asset.deleted', asset);
}

/**
 * Change an asset's metadata.
 *
 * The HTTP route and the MCP tool both change an asset, and they must change
 * it the same way — so the change lives here rather than in either caller.
 *
 * The row was read through the tenant scope, so the update is conditioned on
 * the asset's **own** tenant: a caller can never reach another tenant's asset
 * even if it guessed an id.
 *
 * @param {object} db
 * @param {{tenantId: string, isSuperadmin: boolean}} scope
 * @param {any} asset the asset row, already read through the scope
 * @param {{title?: string, description?: string, category_id?: string, tag_names?: string, status?: string}} body
 * @returns {Promise<any>} the updated asset row
 */
async function updateAsset(db, scope, asset, body) {
  const { title, description, category_id, tag_names, status } = body || {};
  if (
    status !== undefined &&
    status !== null &&
    !['ready', 'processing', 'failed'].includes(String(status))
  ) {
    throw Object.assign(new Error(`Unsupported status: ${status}`), { status: 400 });
  }
  await db
    .prepare(
      `UPDATE assets SET title = COALESCE(?, title), description = ?, category_id = ?, status = COALESCE(?, status),
       updated_at = NOW() WHERE id = ? AND tenant_id = ?`,
    )
    .run(
      title || null,
      description !== undefined ? description : asset.description,
      // The category has to be one of this asset's tenant — see
      // `resolveCategoryId`.
      await resolveCategoryId(
        db,
        asset.tenant_id,
        category_id !== undefined ? category_id : asset.category_id,
      ),
      status || null,
      asset.id,
      asset.tenant_id,
    );
  if (tag_names !== undefined && tag_names !== null) {
    // The tags land in the asset's own tenant — the row was read through the
    // scope above, so this is the tenant the asset belongs to and not the one
    // the request happens to speak for.
    //
    // The list replaces the old one: the tags that are no longer named are
    // detached, and their `usage_count` moves down with them.
    await replaceTags(db, asset.tenant_id, asset.id, tag_names);
  }
  const updated = await findAssetById(db, scope, asset.id);
  await emitAssetEvent(db, 'asset.updated', updated);
  return updated;
}

module.exports = {
  // The read half, re-exported so every caller keeps requiring this module
  // and nothing but the file layout changed.
  ...assetQuery,
  attachTags,
  replaceTags,
  detachAllTags,
  emitAssetEvent,
  parseWebhookEvents,
  endpointSubscribesTo,
  processUpload,
  updateAsset,
  softDeleteAsset,
  restoreAsset,
  permanentlyDeleteAsset,
  resolveCategoryId,
};
