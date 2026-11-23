'use strict';

/**
 * The tag links of an asset.
 *
 * An asset carries tags, and every tag counts the assets that carry it.
 * That count — `usage_count` — is what the tag list is ordered by and what
 * the interface shows, so it has to match reality: a tag that nobody uses
 * any more must count nobody.
 *
 * Three operations live here:
 *
 *   - `attachTags` adds a list of tag names, creating the tags that do not
 *     exist yet
 *   - `replaceTags` makes an asset carry exactly the tags it is given
 *   - `detachAllTags` removes every link of one asset
 *
 * The counts move with the links: one up per link made, one down per link
 * dropped, and never below zero.
 */

const { nanoid } = require('nanoid');
const { slugify } = require('./util');

/**
 * Attach a comma separated list of tag names to an asset, creating the tags
 * that do not exist yet.
 *
 * @param {object} db
 * @param {string} tenantId the tenant the asset belongs to
 * @param {string} assetId
 * @param {string|null|undefined} tagNames
 * @returns {Promise<string[]>} the tag ids that are now linked
 */
async function attachTags(db, tenantId, assetId, tagNames) {
  const names = String(tagNames || '')
    .split(',')
    .map((name) => name.trim())
    .filter(Boolean);
  if (!names.length) return [];

  const findTag = db.prepare('SELECT id FROM tags WHERE tenant_id = ? AND name = ?');
  const insertTag = db.prepare('INSERT INTO tags (id, tenant_id, name, slug) VALUES (?, ?, ?, ?)');
  const link = db.prepare(
    'INSERT IGNORE INTO asset_tags (tenant_id, asset_id, tag_id) VALUES (?, ?, ?)',
  );
  const bump = db.prepare(
    'UPDATE tags SET usage_count = usage_count + 1 WHERE tenant_id = ? AND id = ?',
  );

  const linked = [];
  for (const name of names) {
    let row = await findTag.get(tenantId, name);
    if (!row) {
      const id = nanoid();
      try {
        await insertTag.run(id, tenantId, name, slugify(name));
        row = { id };
      } catch (e) {
        // A concurrent insert won the race (UNIQUE name) — re-read it
        // inside the same tenant, where the row may now exist.
        row = await findTag.get(tenantId, name);
      }
    }
    if (!row) continue;
    const result = await link.run(tenantId, assetId, row.id);
    if (result.changes > 0) await bump.run(tenantId, row.id);
    linked.push(row.id);
  }
  return linked;
}

/**
 * Remove every tag link of an asset and keep `usage_count` in sync.
 *
 * The count is moved down by one per link — the asset was one of the
 * carriers, and it is not any more. That is right when the asset was live
 * and counted.
 *
 * It is **not** right when the asset came out of the trash: the trash has
 * already taken it out of the count, so the decrement would subtract one
 * that was never there. A caller in that position recounts instead — see
 * `syncTagUsageCountsWithout` — and passes `adjustCounts: false` so the two
 * do not fight over the same number.
 *
 * @param {object} db
 * @param {string} assetId
 * @param {{adjustCounts?: boolean}} [options] whether to move the counts down
 * @returns {Promise<void>}
 */
async function detachAllTags(db, assetId, options = {}) {
  const adjustCounts = options.adjustCounts !== false;
  const rows = await db
    .prepare('SELECT tenant_id, tag_id FROM asset_tags WHERE asset_id = ?')
    .all(assetId);
  for (const row of rows) {
    if (!adjustCounts) continue;
    // SQLite's two-argument `MAX()` is MySQL's `GREATEST()`.
    await db
      .prepare(
        'UPDATE tags SET usage_count = GREATEST(usage_count - 1, 0) WHERE tenant_id = ? AND id = ?',
      )
      .run(row.tenant_id, row.tag_id);
  }
  // An asset id is a nanoid — globally unique — so the links of one asset
  // cannot belong to two tenants. The tenant is on every row above anyway.
  // tenant-lint: allow the asset id already identifies one tenant's rows
  await db.prepare('DELETE FROM asset_tags WHERE asset_id = ?').run(assetId);
}

/**
 * Replace an asset's tags with a new list.
 *
 * The update carries the tags the asset should have **now** — the ones that
 * were dropped have to go. Only attaching the new ones left every tag an
 * asset had ever been given still attached to it: a reader who took a tag
 * off saw it come back on the next read, and the tag's `usage_count` kept
 * counting assets that no longer carried it.
 *
 * A tag that survives the update is left attached — it is not detached and
 * re-attached — so its count does not wobble by one.
 *
 * @param {object} db
 * @param {string} tenantId the tenant the asset belongs to
 * @param {string} assetId
 * @param {string|null|undefined} tagNames the tags the asset should carry
 * @returns {Promise<string[]>} the tag ids that are now linked
 */
async function replaceTags(db, tenantId, assetId, tagNames) {
  const names = String(tagNames || '')
    .split(',')
    .map((name) => name.trim())
    .filter(Boolean);

  const current = await db
    .prepare('SELECT tag_id FROM asset_tags WHERE tenant_id = ? AND asset_id = ?')
    .all(tenantId, assetId);
  const currentIds = current.map((row) => row.tag_id);

  // The tags that survive are the ones whose name is in the new list. The
  // names are read from the tag rows themselves, so a tag that was renamed
  // elsewhere is judged by the name it carries now.
  const wanted = new Set();
  if (names.length) {
    const rows = await db
      .prepare('SELECT id, name FROM tags WHERE tenant_id = ?')
      .all(tenantId);
    for (const row of rows) {
      if (names.includes(row.name)) wanted.add(row.id);
    }
  }

  // Detach the ones that are no longer wanted, and move their counts down.
  const detach = db.prepare(
    'DELETE FROM asset_tags WHERE tenant_id = ? AND asset_id = ? AND tag_id = ?',
  );
  const bumpDown = db.prepare(
    'UPDATE tags SET usage_count = GREATEST(usage_count - 1, 0) WHERE tenant_id = ? AND id = ?',
  );
  for (const tagId of currentIds) {
    if (wanted.has(tagId)) continue;
    await detach.run(tenantId, assetId, tagId);
    await bumpDown.run(tenantId, tagId);
  }

  // Attach the new ones — `attachTags` ignores a link that is already there,
  // so a tag that survived keeps its count.
  return attachTags(db, tenantId, assetId, names);
}

/**
 * Recount the usage of the tags one asset carries.
 *
 * The count is not "how many links exist" — it is "how many **live** assets
 * carry the tag". A trashed asset is out of the library: the default listing
 * hides it, the recycle bin is a separate view, and a tag that only the
 * trashed asset carried must not sit at the top of the tag list saying it is
 * used once.
 *
 * So the count is recounted from the links, and a link only counts when the
 * asset on the other end is not deleted. The links themselves stay: a soft
 * delete promises the asset can be restored, and a restore has to bring its
 * tags back with it — detaching the links would throw the tags away.
 *
 * The count is recounted rather than nudged by one because the trash is a
 * state, not an event: an asset can reach it and leave it by several roads
 * (the API, the ingest door, a restore), and a nudge that one of them forgot
 * to send leaves the number permanently wrong.
 *
 * @param {object} db
 * @param {string} tenantId
 * @param {string} assetId
 * @returns {Promise<void>}
 */
async function syncTagUsageCounts(db, tenantId, assetId) {
  const rows = await db
    .prepare('SELECT tag_id FROM asset_tags WHERE tenant_id = ? AND asset_id = ?')
    .all(tenantId, assetId);
  for (const row of rows) {
    const countRow = await db
      .prepare(
        `SELECT COUNT(*) AS c
           FROM asset_tags at
           JOIN assets a ON a.id = at.asset_id AND a.tenant_id = at.tenant_id
          WHERE at.tenant_id = ? AND at.tag_id = ? AND a.status != 'deleted'`,
      )
      .get(tenantId, row.tag_id);
    await db
      .prepare('UPDATE tags SET usage_count = ? WHERE tenant_id = ? AND id = ?')
      .run(Number(countRow.c) || 0, tenantId, row.tag_id);
  }
}

/**
 * Recount the usage of the tags one asset carries, **as if the asset were
 * gone**.
 *
 * The plain recount counts the live assets that carry a tag. When the asset
 * being erased is itself still live, that recount would count it — and then
 * the links go, and the count is one too high. So this variant excludes the
 * asset explicitly, whether it is in the trash or still in the library.
 *
 * @param {object} db
 * @param {string} tenantId
 * @param {string} assetId the asset that is going away
 * @returns {Promise<void>}
 */
async function syncTagUsageCountsWithout(db, tenantId, assetId) {
  const rows = await db
    .prepare('SELECT tag_id FROM asset_tags WHERE tenant_id = ? AND asset_id = ?')
    .all(tenantId, assetId);
  for (const row of rows) {
    const countRow = await db
      .prepare(
        `SELECT COUNT(*) AS c
           FROM asset_tags at
           JOIN assets a ON a.id = at.asset_id AND a.tenant_id = at.tenant_id
          WHERE at.tenant_id = ? AND at.tag_id = ?
            AND a.status != 'deleted'
            AND a.id != ?`,
      )
      .get(tenantId, row.tag_id, assetId);
    await db
      .prepare('UPDATE tags SET usage_count = ? WHERE tenant_id = ? AND id = ?')
      .run(Number(countRow.c) || 0, tenantId, row.tag_id);
  }
}

module.exports = {
  attachTags,
  detachAllTags,
  replaceTags,
  syncTagUsageCounts,
  syncTagUsageCountsWithout,
};
