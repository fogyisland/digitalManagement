'use strict';

/**
 * The secondary indexes, created only when missing.
 *
 * `CREATE INDEX` has no `IF NOT EXISTS` in MySQL 5.7, so each table's index set
 * is read once and compared before anything is created. The same file holds
 * the one unique index that is not part of a table's DDL because an existing
 * database may already violate it.
 */

/** Plain indexes: `[name, 'table (column)']`. */
const INDEX_DEFS = [
  ['idx_assets_hash', 'assets (file_hash)'],
  ['idx_assets_type', 'assets (asset_type)'],
  ['idx_assets_created', 'assets (created_at)'],
  ['idx_assets_job_id', 'assets (job_id)'],
  // "What did that machine send me?" is a filter the console makes, so it is a
  // filter the database should not have to scan for.
  ['idx_assets_node_key', 'assets (node_key)'],
  ['idx_assets_source_tool', 'assets (source_tool(191))'],
  ['idx_assets_status', 'assets (status)'],
  ['idx_asset_tags_tag', 'asset_tags (tag_id)'],

  // Every read of `assets` narrows to one tenant first, and the list view also
  // sorts by `created_at`. Without a tenant-leading index the optimiser had to
  // choose between the two single-column indexes and took neither: the count
  // scanned the whole table, and even the paginated SELECT did a full scan
  // plus a filesort to return twenty rows.
  ['idx_assets_tenant_created', 'assets (tenant_id, created_at)'],
  // The quota check sums `file_size` for one owner on every upload, before a
  // single byte is written.
  ['idx_assets_tenant_owner', 'assets (tenant_id, owner_user_id)'],
  // `audit_logs` had no index at all beyond its primary key, and nothing ever
  // deletes from it, so both the page and its count scanned every change ever
  // made and then sorted it.
  ['idx_audit_logs_tenant_created', 'audit_logs (tenant_id, created_at)'],
  // The primary key leads with `tenant_id`, so detaching an asset's tags by
  // `asset_id` fell back to walking the whole `idx_asset_tags_tag` index.
  ['idx_asset_tags_asset', 'asset_tags (asset_id)'],
  // The pending-write scan filters on `status` and orders by `created_at`.
  ['idx_manifest_writes_pending', 'manifest_writes (status, created_at)'],
  // The user directory pages by `created_at`.
  ['idx_users_tenant_created', 'users (tenant_id, created_at)'],
];

/**
 * @param {object} db
 * @param {import('./db').IndexSet} [cache]
 * @returns {Promise<void>}
 */
async function ensureIndexes(db, existingIndexes, cache = new Map()) {
  // The index set of a table does not change while its indexes are being
  // created, so each table is read once instead of once per index.
  const indexesByTable = cache;
  for (const [name, target] of INDEX_DEFS) {
    const table = target.split(' ')[0];
    if (!indexesByTable.has(table)) {
      indexesByTable.set(table, await existingIndexes(db, table));
    }
    if (indexesByTable.get(table).has(name)) continue;
    await db.exec(`CREATE INDEX ${name} ON ${target}`);
    indexesByTable.get(table).add(name);
  }
}

/**
 * One email address identifies one person on the platform.
 *
 * Two accounts sharing an address are one person signing in twice, and a
 * password reset would go to whichever row the query returned first. The index
 * lives here rather than in the table DDL because an existing database may
 * already contain duplicates: creating it would fail, and a failed boot is a
 * worse answer than a warning that names the problem.
 *
 * MySQL does not compare NULLs in a unique index, so accounts without an
 * address are unaffected.
 *
 * @param {object} db
 * @param {(db: object, table: string) => Promise<Set<string>>} existingIndexes
 * @returns {Promise<void>}
 */
async function ensureUniqueEmailIndex(db, existingIndexes) {
  const present = await existingIndexes(db, 'users');
  if (present.has('uq_users_email')) return;
  try {
    await db.exec('ALTER TABLE users ADD UNIQUE KEY uq_users_email (email)');
  } catch (error) {
    // A duplicate is the only expected failure here, and it is not something
    // the server can fix on its own: an operator has to decide which account
    // keeps the address. Say so instead of refusing to boot.
    console.warn(
      '[schema] could not add the unique email index — existing accounts share an address:',
      error.code === 'ER_DUP_ENTRY' ? 'duplicate email found' : error.message,
    );
  }
}

module.exports = { INDEX_DEFS, ensureIndexes, ensureUniqueEmailIndex };
