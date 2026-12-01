'use strict';

/**
 * The day folder a file is stored under.
 *
 * Every asset lands in a directory that mirrors the library: the media type
 * first, then the day it arrived.
 *
 *   图片 / 2026 / 2026-12 / 2026-12-01 / <id>.png
 *
 * Two reasons the date lives here rather than as a row in `categories`:
 *
 *   - a date is an **attribute of the file**, not something a person files
 *     things into. A row per day would bury the real categories under an ever
 *     growing list of folders nobody maintains;
 *   - `categories` is unique on `(tenant_id, name)`, so `图片/2026` and
 *     `视频/2026` could not both exist. The same name under two parents is
 *     exactly what a date tree needs.
 *
 * The browser shows dates through the tree view's 按日期 grouping, which is
 * computed from `created_at`. The storage layout is the other half: a bucket
 * browsed by hand looks the same as the library.
 *
 * The date is the day the file **arrived**, not its EXIF date — "今天的产出"
 * means what came in today.
 */

/** The four media roots, with their stable slugs. */
const MEDIA_ROOTS = {
  image: { slug: 'image', name: '图片' },
  video: { slug: 'video', name: '影片' },
  audio: { slug: 'audio', name: '音频' },
  other: { slug: 'other', name: '其他' },
};

/** `YYYY` / `YYYY-MM` / `YYYY-MM-DD` in local time. */
function dayParts(date) {
  const value = date instanceof Date ? date : new Date();
  // `toISOString` is UTC: a file saved at 08:00 on the 2nd in UTC+8 would be
  // filed under the 1st. The operator's calendar is the one that matters.
  const year = String(value.getFullYear());
  const month = String(value.getMonth() + 1).padStart(2, '0');
  const day = String(value.getDate()).padStart(2, '0');
  return { iso: `${year}-${month}-${day}`, year, month, day };
}

/**
 * The folder chain for a file that names no category.
 *
 * @param {string|undefined|null} assetType `image` / `video` / `audio` / `other`
 * @param {Date} [now]
 * @returns {string[]} folder names, root first
 */
function dayFolders(assetType, now) {
  const media = MEDIA_ROOTS[assetType] || MEDIA_ROOTS.other;
  const parts = dayParts(now);
  return [media.name, parts.year, `${parts.year}-${parts.month}`, parts.iso];
}

/**
 * The same chain, named by the tenant's own root category.
 *
 * The storage folder should be the folder the library shows. A tenant seeded
 * before the tree was finalised may call the video root `视频` where the code
 * calls it `影片`; naming the directory from the database keeps the bucket and
 * the tree saying the same word, and keeps working after somebody renames a
 * root.
 *
 * @param {object} db
 * @param {string} tenantId
 * @param {string|undefined|null} assetType
 * @param {Date} [now]
 * @returns {Promise<string[]>}
 */
async function dayFoldersFor(db, tenantId, assetType, now) {
  const media = MEDIA_ROOTS[assetType] || MEDIA_ROOTS.other;
  const parts = dayParts(now);
  // tenant-lint: allow the root is read inside the tenant it belongs to
  const root = await db
    .prepare('SELECT name FROM categories WHERE tenant_id = ? AND slug = ? AND parent_id IS NULL')
    .get(tenantId, media.slug);
  const rootName = String((root && root.name) || '').trim() || media.name;
  return [rootName, parts.year, `${parts.year}-${parts.month}`, parts.iso];
}

module.exports = { dayFolders, dayFoldersFor, dayParts, MEDIA_ROOTS };