'use strict';

/**
 * Asset domain logic: uploading a file into an asset, and the tag links that
 * go with it.
 *
 * The module is split by **what the caller is doing**:
 *
 *   - `asset-query.js` — reading: the row's columns, the filter builder, the
 *     list, the single-row read;
 *   - `asset-tags.js` — the tag links and their counts;
 *   - `asset-writes.js` — changing an asset that already exists: its fields,
 *     the three deletion states, and the event fan-out;
 *   - this file — turning a file that just arrived into an asset.
 *
 * All four are re-exported here, so every caller still requires `lib/assets`
 * and nothing but the file layout changed. The splits exist because the
 * halves are edited for different reasons (a list filter versus an upload
 * path versus a tag count versus a field edit), and one file holding all of
 * them grew past the project's 500-line limit.
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { nanoid } = require('nanoid');
const { parseSeed, metadataText } = require('./util');
const { DEFAULT_TENANT_ID } = require('./tenant-schema');
const { isAllTenants } = require('./tenant');
const assetQuery = require('./asset-query');
const storageConfig = require('./storage-backend');
const assetTags = require('./asset-tags');
const assetWrites = require('./asset-writes');
const { detectAssetType, findAssetById } = assetQuery;
const { attachTags } = assetTags;
const { emitAssetEvent, restoreAsset, resolveCategoryId } = assetWrites;
const { parseWebhookEvents } = require('./dto');
const { assertQuota } = require('./quota');
const { put: putStoredFile } = storageConfig;
const { categoryPath, storagePath: storagePathFor } = require('./category-path');
const { dayFoldersFor } = require('./day-folder');
const {
  extensionOf,
  contentTypeForUpload,
  assertAllowedUploadType,
} = require('./upload-types');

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
  // The scope used to read the row back after writing it.
  //
  // This is not a permission check — every door that calls this function has
  // already authorised the write. It is the **writer asking for its own row**,
  // and the personal-library rule would otherwise hide it: the row is written
  // as `library_kind = 'personal'` with `owner_user_id = ownerId`, and a scope
  // without a role sees only company rows. An ingest through a tenant key has
  // no account behind it at all (`ownerId` is null), so the owner's own view
  // could not find its own row either.
  //
  // The tenant's whole view is exactly the set that contains a row just
  // inserted under this tenant, so that is the view used here.
  const scope = { tenantId: effectiveTenantId, isSuperadmin: false, role: 'admin' };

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

  // Content is charged to the person who ingested it and to the tenant they
  // belong to. Refuse before writing a byte — a rejected upload leaves no
  // file, no row and no thumbnail behind.
  await assertQuota(db, effectiveTenantId, ownerId || null, Number(file.size) || 0);

  // The row records which backend holds the bytes. A tenant may switch later;
  // the file stays where it was written, and the read side asks the row, not
  // the current tenant setting. The value recorded is the one the write
  // **really** used, not the one the settings page asked for: an unfinished
  // backend falls back to platform storage, and a row that kept saying
  // otherwise would send every later read to a store that never got the file.
  const preferredBackend = (await storageConfig.configFor(db, effectiveTenantId)).storage_backend;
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
  // Read the incoming metadata before the path is built: the folder chain
  // comes from the category the row will actually point at.
  const {
    source_tool = null,
    prompt = null,
    seed = null,
    model_name = null,
    job_id = null,
    node_key = null,
    metadata = null,
    workflow_json = null,
    title = null,
    description = null,
    category_id = null,
    tag_names = null,
  } = extra || {};
  // A file that names no folder is filed under its media type and the day it
  // arrived. This lives here, not at each door, so the admin upload, the URL
  // import, the chunked upload and the ComfyUI hand-back all behave the same
  // way and a door added later inherits the rule.
  //
  // The date is part of the **storage path**, not a category row: a date is an
  // attribute of the file, and `categories` is unique on `(tenant_id, name)`,
  // which two same-named date folders would violate.
  const assetType = detectAssetType(mimeType);
  const safeCategoryId = category_id
    ? await resolveCategoryId(db, effectiveTenantId, category_id)
    : null;
  // `folders` is either the category chain or the date chain; both describe the
  // directory the file is written into.
  const folders = safeCategoryId
    ? await categoryPath(db, effectiveTenantId, safeCategoryId)
    : await dayFoldersFor(db, effectiveTenantId, assetType);
  const storagePath = folders.length
    ? storagePathFor('originals', folders, storageName)
    : path.join('originals', storageName);
  // The tenant may keep its files locally or in an S3-compatible store. The
  // backend decides where the bytes go; the relative path stays the same in
  // both cases so signed links and asset rows never change shape.
  const written = await putStoredFile(
    db,
    effectiveTenantId,
    storagePath,
    sourcePath ? { path: sourcePath } : file.buffer,
    mimeType,
    preferredBackend,
  );
  // What the write really used. Everything below — the thumbnail and the row —
  // follows this, so a fallback never splits one asset across two stores.
  const activeBackend = written && written.backend ? written.backend : preferredBackend;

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
      const thumbRelative = folders.length
        ? storagePathFor('thumbnails', folders, thumbName)
        : path.join('thumbnails', thumbName);
      const thumbnail = await sharp(pixels)
        .resize(400, 400, { fit: 'cover' })
        .webp({ quality: 80 })
        .toBuffer();
      await putStoredFile(db, effectiveTenantId, thumbRelative, thumbnail, 'image/webp', activeBackend);
      // The path is recorded only once the file is really there. A thumbnail
      // that could not be written must not leave a link behind that opens
      // nothing: the interface would show a broken image, and the reader
      // would blame the asset instead of the picture it could not make.
      thumbnailPath = thumbRelative;
    }
  } catch (e) {
    console.warn('[thumb] failed (non-fatal):', e.message);
  }

  const { library_kind = null, expires_at = null } = extra || {};
  // Which machine sent this. Empty means "not attributed" — an older node
  // package, or a door that has no node to name. It is stored as NULL rather
  // than as an empty string so that a later `WHERE node_key IS NULL` can find
  // exactly the unattributed rows.
  const nodeKey = String(node_key ?? '').trim() || null;
  // Ingested content starts in the person's own library. A tenant administrator
  // can later promote it into the company library; the caller cannot choose
  // that on ingestion.
  const libraryKind = library_kind === 'company' ? 'company' : 'personal';
  const expiresAt = expires_at
    ? String(expires_at).replace('T', ' ').slice(0, 19)
    : null;
  // The metadata arrives as **text** and is stored as text.
  //
  // It used to be parsed on the way in and re-serialized here, so a payload
  // that was not valid JSON was read as `null` and thrown away — silently,
  // while the interface had promised the reader that the original text was
  // kept. Now the text is carried through unchanged: the column is a text
  // column, and what the reader sent is what the reader gets back.
  //
  // A caller that hands over a **structure** instead of a string is a
  // different case: there is no text to carry, so the structure is
  // serialized into text here.
  const metadataJson =
    metadata === null || metadata === undefined
      ? null
      : typeof metadata === 'string'
        ? metadata
        : JSON.stringify(metadata);
  // The workflow arrives as text and is stored as text. It is a document, not
  // a structure the database has to understand, and it is written as it
  // arrived — what comes back out is what the transport delivered, byte for
  // byte. (A multipart client normalises the line breaks in a field value;
  // that happens on the way in, not here.)
  const workflowText =
    workflow_json !== null && workflow_json !== undefined ? String(workflow_json) : null;

  await db
    .prepare(
      `INSERT INTO assets (id, tenant_id, title, description, filename, original_name, mime_type, file_size, file_hash, asset_type,
       category_id, width, height, duration, storage_path, thumbnail_path, uploaded_by, owner_user_id, library_kind, expires_at, storage_backend, source, status,
       source_tool, prompt, seed, model_name, job_id, node_key, metadata_json, workflow_json)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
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
    ownerId || null,
    libraryKind,
    expiresAt,
    activeBackend,
    source || 'admin',
    'ready',
    source_tool,
    prompt,
    parseSeed(seed),
    model_name,
    job_id,
    nodeKey,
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

module.exports = {
  // The read half, re-exported so every caller keeps requiring this module
  // and nothing but the file layout changed.
  ...assetQuery,
  // The write half, the same way — the callers did not move, only the file
  // the code lives in did.
  ...assetWrites,
  // The tag links, the same way.
  ...assetTags,
  attachTags,
  parseWebhookEvents,
  processUpload,
};
