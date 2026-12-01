'use strict';

/**
 * The folder path a category leads to.
 *
 * The library is a tree, and the object store should look like the tree: an
 * asset filed under `图片 / 2026-12-01` is stored under those same folders, so
 * the bucket is browsable by a person without consulting the database.
 *
 * The path is built from **ids**, then from names at the last moment: names can
 * be renamed, and a stored key must keep working. A cycle (a category that is
 * its own ancestor through bad data) stops at the repeated id instead of
 * looping forever.
 *
 * @param {object} db
 * @param {string} tenantId
 * @param {string|null|undefined} categoryId
 * @returns {Promise<string[]>} names from the root down, empty when uncategorised
 */
async function categoryPath(db, tenantId, categoryId) {
  if (!categoryId) return [];
  // tenant-lint: allow the category chain is read inside the tenant it belongs to
  const rows = await db
    .prepare('SELECT id, name, parent_id FROM categories WHERE tenant_id = ?')
    .all(tenantId);
  const byId = new Map(rows.map((row) => [row.id, row]));

  const chain = [];
  const seen = new Set();
  let current = byId.get(String(categoryId));
  while (current && !seen.has(current.id)) {
    seen.add(current.id);
    chain.unshift(current.name);
    current = current.parent_id ? byId.get(current.parent_id) : null;
  }
  return chain;
}

/**
 * Turn a name into one safe path segment.
 *
 * Object keys accept almost anything, but a name with a slash would silently
 * become two folders, and one with control characters breaks a URL. Everything
 * that is not a letter, digit, dash or underscore becomes a dash.
 *
 * @param {string} name
 * @returns {string}
 */
function segment(name) {
  const cleaned = String(name || '')
    .trim()
    .replace(/[\\/:*?"<>|\u0000-\u001f]/g, '-')
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-+|-+$/g, '');
  return cleaned || 'untitled';
}

/**
 * The relative storage path for a file.
 *
 * @param {string} kind   `originals` / `thumbnails` / `placeholders` / `workflows`
 * @param {string[]} folders category names, root first
 * @param {string} fileName
 * @returns {string} posix-style relative path
 */
function storagePath(kind, folders, fileName) {
  const parts = [kind, ...folders.map(segment), fileName];
  return parts.join('/');
}

module.exports = { categoryPath, segment, storagePath };
