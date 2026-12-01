'use strict';

/**
 * Bring existing tenants up to the two-level default catalogue.
 *
 * A tenant seeded before the tree existed holds four flat categories. Running
 * this adds the missing nodes *around* them: nothing is renamed, nothing is
 * re-pointed, and a category the operator deleted stays deleted. Re-running is
 * safe — every node is created only when its slug is absent.
 *
 *   npm run catalogue:migrate              # every tenant
 *   npm run catalogue:migrate -- --tenant information
 */

const path = require('node:path');

require('dotenv').config({ path: path.join(__dirname, '..', '..', '..', '.env') });

const { getConfig } = require('../config');
const { createDb, createPool } = require('../lib/db');
const { initSchema } = require('../lib/schema');
const { seedCatalogue } = require('../lib/seed-catalogue');

function parseArgs(argv) {
  const out = { tenant: null };
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--tenant') out.tenant = argv[i + 1] || null;
  }
  return out;
}

async function run(db) {
  const args = parseArgs(process.argv.slice(2));
  await initSchema(db);

  let tenants;
  if (args.tenant) {
    // tenant-lint: allow the operator command names the tenant it seeds
    const row = await db.prepare('SELECT id FROM tenants WHERE id = ?').get(args.tenant);
    tenants = row ? [row.id] : [];
  } else {
    // tenant-lint: allow the operator command walks every tenant
    tenants = (await db.prepare('SELECT id FROM tenants ORDER BY created_at ASC').all()).map(
      (row) => row.id,
    );
  }

  if (tenants.length === 0) {
    console.log('[catalogue] no tenant to migrate');
    return;
  }

  for (const tenantId of tenants) {
    // `force` bypasses the "tenant already has categories" gate: the point is
    // to add the new nodes next to whatever is already there.
    await seedCatalogue(db, tenantId, { force: true });
    const counts = await db
      .prepare(
        `SELECT
           (SELECT COUNT(*) FROM categories WHERE tenant_id = ?) AS categories,
           (SELECT COUNT(*) FROM categories WHERE tenant_id = ? AND parent_id IS NULL) AS roots`,
      )
      .get(tenantId, tenantId);
    console.log(
      `[catalogue] ${tenantId}: ${counts.categories} categories (${counts.roots} roots)`,
    );
  }
}

async function main() {
  const db = createDb(createPool(getConfig()));
  try {
    await run(db);
  } finally {
    // Always release the pool: a failed migration used to leave the process
    // holding open connections, so the command hung instead of exiting.
    await db.pool.end().catch(() => {});
  }
}

main().catch((error) => {
  console.error('[catalogue] failed:', error && error.message ? error.message : error);
  process.exitCode = 1;
});
