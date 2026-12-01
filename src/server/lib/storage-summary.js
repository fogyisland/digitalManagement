'use strict';

/**
 * What an ingest caller is allowed to know about the tenant's storage.
 *
 * A ComfyUI node asks "where do my files go?" and shows the answer to the
 * operator. The answer is the active backend and where it is, never a
 * credential: the node uploads through this server, which is the only party
 * that holds the key.
 *
 * The reported backend is the one a write would **really** use. A tenant whose
 * Baidu form was saved but never finished is writing to platform storage, and
 * telling the node "百度网盘" would be a lie the operator only discovers when a
 * read fails.
 */

const { configFor, effectiveBackend, backendAvailability } = require('./storage-backend');

const LABELS = {
  local: '平台存储',
  s3: 'S3 / OSS',
  azure: 'Azure Blob',
  baidu: '百度网盘',
};

/** The four media folders every tenant starts with, when it has none yet. */
const DEFAULT_FOLDERS = ['图片', '影片', '音频', '其他'];

/**
 * The top level of the tenant's catalogue, in the order it is shown.
 *
 * The library's roots are the media types; reading them from the database
 * rather than hardcoding keeps the node and the console saying the same names
 * after somebody renames a folder.
 *
 * @param {object} db
 * @param {string} tenantId
 * @returns {Promise<string[]>}
 */
async function rootFolders(db, tenantId) {
  // tenant-lint: allow the roots are read inside the tenant they belong to
  const rows = await db
    .prepare(
      'SELECT name FROM categories WHERE tenant_id = ? AND parent_id IS NULL ORDER BY sort_order ASC, created_at ASC',
    )
    .all(tenantId);
  const names = rows.map((row) => String(row.name || '').trim()).filter(Boolean);
  return names.length > 0 ? names : DEFAULT_FOLDERS;
}

/**
 * @param {object} db
 * @param {string} tenantId
 * @returns {Promise<{backend: string, label: string, requested: string,
 *                    configured: boolean, target: string|null, folders: string[]}>}
 */
async function storageSummary(db, tenantId) {
  const config = await configFor(db, tenantId);
  const requested = config.storage_backend || 'local';
  const backend = effectiveBackend(config, requested);
  let target = null;
  if (backend === 's3') target = config.s3.bucket || null;
  if (backend === 'azure') target = config.azure.container || null;
  if (backend === 'baidu') target = config.baidu.appName ? `/apps/${config.baidu.appName}` : null;
  // Every backend the tenant could switch to, so a node can show the whole
  // picture rather than only the one in use. A credential is never part of
  // this: the node uploads through the server, which is the only party that
  // holds a key.
  const available = backendAvailability(config).map((entry) => ({
    backend: entry.backend,
    label: entry.label,
    enabled: entry.enabled,
    active: entry.backend === backend,
  }));
  return {
    backend,
    label: LABELS[backend] || backend,
    // What the settings page says, so a node can warn that the choice is not
    // in effect yet instead of silently showing the wrong place.
    requested,
    configured: backend === requested,
    target,
    available,
    // The folder layout is the library's own: one folder per media type, then
    // the day folder the server creates for today's output.
    folders: await rootFolders(db, tenantId),
  };
}

module.exports = { storageSummary, rootFolders, STORAGE_LABELS: LABELS };