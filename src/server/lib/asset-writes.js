'use strict';

/**
 * 资产的写操作。
 *
 * ## 为什么这些另立一个文件
 *
 * `assets.js` 里的东西分成两半：一半是**把文件变成资产**（上传、去重、缩略
 * 图），一半是**把已经存在的资产改掉**（改字段、删、复原、永久删）。
 *
 * 它们挤在一个文件里的时候，那一半把这一半挤出了五百行的门槛——而门槛就
 * 在契约护栏里，是会让构建变红的那种。
 *
 * 所以按**动作**分：读取在 `asset-query.js`，标签在 `asset-tags.js`，写的
 * 这一半在这里，上传那一半留在 `assets.js`。
 *
 * ## 为什么调用方一个都不用改
 *
 * `assets.js` 把这里的函数**原样再导出**一遍。调用方还是
 * `require('../lib/assets')`，还是用同样的名字拿同样的函数——变的只是文件
 * 的摆放，不是接口。
 *
 * 这样拆分的代价就只剩「文件多了一个」，而不是「全仓库的调用点都改了」。
 *
 * ## 这一半和另一半共用什么
 *
 * 事件的播报（`emitAssetEvent`）在这里：改一个资产是要让 webhook 知道
 * 的，而播报只发生在写的这一侧。它跟着写走。
 */

const fs = require('fs');
const path = require('path');
const { DEFAULT_TENANT_ID } = require('./tenant-schema');
const { toAsset, parseWebhookEvents } = require('./dto');
const webhookLib = require('./webhook');
const { findAssetById } = require('./asset-query');
const storageBackend = require('./storage-backend');
const {
  detachAllTags,
  replaceTags,
  syncTagUsageCounts,
  syncTagUsageCountsWithout,
} = require('./asset-tags');
const { metadataText } = require('./util');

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
 * Check a category id against the tenant that owns the asset.
 *
 * The category has to be one of the asset's own tenant — otherwise the asset
 * would point at a category its own tenant cannot see, and the other tenant's
 * delete would not clean the reference up. So the id is checked against the
 * tenant the asset belongs to, and an id that is not one of its own is dropped
 * rather than written.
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
  // The row says where the bytes live. Delete from that backend, not from
  // whatever the tenant is configured to use today: switching storage must not
  // strand — or silently keep — an old file.
  try {
    await storageBackend.remove(db, asset.tenant_id, asset.storage_path, asset.storage_backend);
    if (asset.thumbnail_path) {
      await storageBackend.remove(db, asset.tenant_id, asset.thumbnail_path, asset.storage_backend);
    }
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
 * @param {{title?: string, description?: string, category_id?: string, tag_names?: string, status?: string, metadata?: unknown}} body
 * @returns {Promise<any>} the updated asset row
 */
async function updateAsset(db, scope, asset, body) {
  const { title, description, category_id, tag_names, status, metadata } = body || {};
  if (
    status !== undefined &&
    status !== null &&
    !['ready', 'processing', 'failed'].includes(String(status))
  ) {
    throw Object.assign(new Error(`Unsupported status: ${status}`), { status: 400 });
  }
  // A trashed asset may only come back through the restore route. That route
  // is admin-only and does the whole job: clears `deleted_at`, recounts tag
  // usage and emits `asset.restored`. Letting an editor set `status: 'ready'`
  // here would resurrect the row without any of those side effects — and the
  // same hole exists through the MCP `update_asset` tool, which calls this
  // function too.
  if (asset.status === 'deleted' && status !== undefined && status !== null) {
    throw Object.assign(
      new Error('A trashed asset must be restored through the restore endpoint'),
      { status: 400, code: 'USE_RESTORE_ENDPOINT' },
    );
  }
  await db
    .prepare(
      `UPDATE assets SET title = COALESCE(?, title), description = ?, category_id = ?, status = COALESCE(?, status),
       metadata_json = COALESCE(?, metadata_json),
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
      // The metadata is text, and the text is the caller's own — the same
      // text that goes into the column is the text that comes back out. A
      // payload that is not JSON is kept as it arrived rather than being
      // dropped or half-stored. (See `metadataText`.)
      //
      // `COALESCE` means a caller that does not mention the metadata leaves
      // it alone: the field that was not given keeps its value.
      metadata === undefined || metadata === null ? null : metadataText(metadata),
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
  endpointSubscribesTo,
  emitAssetEvent,
  resolveCategoryId,
  softDeleteAsset,
  restoreAsset,
  permanentlyDeleteAsset,
  updateAsset,
};
