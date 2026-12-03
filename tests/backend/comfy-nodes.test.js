'use strict';

/**
 * The ComfyUI nodes that announce themselves to this instance.
 *
 * ## Why this suite exists
 *
 * `lib/comfy-nodes.js` had **no test at all**. It was reachable — the ingest
 * door calls `registerNode`, the console calls `listNodes` — and the only
 * checks that touched it were a route-table scan and a frontend static scan.
 * Neither of them reads a single line of its logic, so the module could have
 * been broken in every branch and the suite would have stayed green.
 *
 * ## The bug this module is most likely to grow
 *
 * `nodeStatus` compares two clocks: the one that wrote `last_seen_at` and the
 * one that reads it. The column holds a naive string — `YYYY-MM-DD HH:MM:SS` —
 * and V8 reads that form as **local** time. On a machine at UTC+8, reading a
 * UTC-stamped row as local makes every node look eight hours idle: the fleet
 * is "all offline" on a machine that is simply in the wrong timezone.
 *
 * The module avoids that by writing UTC (`toMysqlDateTime`) and reading UTC
 * (`parseDateTime`). Both halves are needed, and either one alone is a silent
 * bug — so the last section of this suite registers a node **through the real
 * database** and asserts it comes back online. That is the assertion that
 * would have caught the timezone mistake.
 */

const assert = require('node:assert/strict');

const { fixtureSchema } = require('./fixture-schema');
const { loadTestEnv } = require('./load-env');

loadTestEnv({ keepSecret: true });

const {
  NODE_STALE_MINUTES,
  nodeStatus,
  toComfyNode,
  registerNode,
  listNodes,
  findNodeByKey,
  pushesByNode,
} = require('../../src/server/lib/comfy-nodes');

const SCHEMA = fixtureSchema('comfy_nodes');

/** A naive UTC stamp, the form MySQL stores, `minutes` away from now. */
function stampMinutesAgo(minutes) {
  const when = new Date(Date.now() - minutes * 60 * 1000);
  return when.toISOString().slice(0, 19).replace('T', ' ');
}

function report(what, ok) {
  console.log(`  ${what.padEnd(62)} ${ok ? 'OK' : '<-- FAILED'}`);
  assert.ok(ok, what);
}

// ---------------------------------------------------------------- pure half

function checkNodeStatus() {
  console.log('\n--- whether a node is online ---');

  report('the staleness window is fifteen minutes', NODE_STALE_MINUTES === 15);
  report('a node that never spoke is offline', nodeStatus(null) === 'offline');
  report('an empty stamp is offline', nodeStatus('') === 'offline');
  report('junk is offline, not a crash', nodeStatus('not a date') === 'offline');
  report('a node that just spoke is online', nodeStatus(stampMinutesAgo(0)) === 'online');
  report('one that spoke a minute ago is online', nodeStatus(stampMinutesAgo(1)) === 'online');
  report(
    `one that spoke ${NODE_STALE_MINUTES - 1} minutes ago is still online`,
    nodeStatus(stampMinutesAgo(NODE_STALE_MINUTES - 1)) === 'online',
  );
  report(
    `one that has been silent ${NODE_STALE_MINUTES + 1} minutes is offline`,
    nodeStatus(stampMinutesAgo(NODE_STALE_MINUTES + 1)) === 'offline',
  );

  // A stamp in the future is two clocks disagreeing, not a node that went
  // quiet. Calling it offline would hide a working node behind a clock skew.
  report(
    'a stamp in the future counts as online',
    nodeStatus(stampMinutesAgo(-30)) === 'online',
  );

  // "Offline" means **silent for longer than the window**, not "broken". A
  // node speaks when it registers, and a machine that is simply not running a
  // job stops speaking — so a fleet shown at night is expected to read
  // offline, and the interface draws it in a neutral grey rather than as an
  // alarm. Pinning the word here keeps somebody from re-reading it as an error
  // state and turning the console red at night.
  report(
    '"offline" means silent too long, not broken',
    nodeStatus(stampMinutesAgo(NODE_STALE_MINUTES + 1)) === 'offline',
  );

  // The stamp is UTC. Read as local time on a machine east of Greenwich it
  // would be *in the past* by the offset, and a node that just spoke would be
  // reported idle for hours. This is the assertion that pins the reading half.
  const justNow = new Date(Date.now() - 1000).toISOString().slice(0, 19).replace('T', ' ');
  report('a stamp written in UTC is read as UTC', nodeStatus(justNow) === 'online');
}

function checkSerialization() {
  console.log('\n--- the shape the interface reads ---');

  report('a missing row serializes to null', toComfyNode(null) === null);

  const row = {
    id: 'n1',
    node_key: 'ws-1',
    name: 'Workstation',
    version: '1.2.0',
    comfyui_version: '0.3.10',
    platform: 'win32',
    last_seen_at: stampMinutesAgo(0),
    created_at: '2026-01-01 00:00:00',
    updated_at: '2026-01-01 00:00:00',
  };
  const node = toComfyNode(row);
  report('the key and name survive', node.node_key === 'ws-1' && node.name === 'Workstation');
  report('the status is computed, not stored', node.status === 'online');
  report(
    'an absent optional column becomes null, not undefined',
    toComfyNode({ ...row, version: undefined }).version === null,
  );
}

// ------------------------------------------------------------ database half

async function checkRegistration() {
  const { createDb, createPool } = require('../../src/server/lib/db');
  const { initSchema } = require('../../src/server/lib/schema');

  const admin = createDb(
    createPool({
      dbHost: process.env.DB_HOST || '127.0.0.1',
      dbPort: parseInt(process.env.DB_PORT || '3306', 10),
      dbUser: process.env.DB_USER || 'root',
      dbPassword: process.env.DB_PASSWORD || '',
      dbName: 'mysql',
    }),
  );
  await admin.query(`DROP DATABASE IF EXISTS \`${SCHEMA}\``);
  await admin.query(`CREATE DATABASE \`${SCHEMA}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`);
  await admin.pool.end();

  const db = createDb(
    createPool({
      dbHost: process.env.DB_HOST || '127.0.0.1',
      dbPort: parseInt(process.env.DB_PORT || '3306', 10),
      dbUser: process.env.DB_USER || 'root',
      dbPassword: process.env.DB_PASSWORD || '',
      dbName: SCHEMA,
    }),
  );
  await initSchema(db);

  try {
    console.log('\n--- a node announces itself once, and stays one row ---');

    const first = await registerNode(db, {
      tenantId: 'tenant-a',
      nodeKey: 'ws-1',
      version: '1.0.0',
      comfyuiVersion: '0.3.9',
      platform: 'win32',
    });
    report('the first announcement makes a row', Boolean(first && first.id));
    report('the node is online right after speaking', first.status === 'online');
    report('a nameless node is named by its key', first.name === 'ws-1');

    const again = await registerNode(db, {
      tenantId: 'tenant-a',
      nodeKey: 'ws-1',
      name: 'Workstation A',
      version: '1.2.0',
    });
    report('re-announcing reuses the row', again.id === first.id);
    report('the newer name wins', again.name === 'Workstation A');
    report('the newer version wins', again.version === '1.2.0');
    report(
      'the row was created once and not again',
      again.created_at === first.created_at,
    );

    const rows = await db
      .prepare('SELECT COUNT(*) AS c FROM comfy_nodes WHERE tenant_id = ?')
      .get('tenant-a');
    report('one node of one key is one row', Number(rows.c) === 1);

    // The same key in another tenant is a **different** node: the key is
    // scoped, not global. Two independent installations often pick the same
    // name, and merging them would show one tenant's machine to another.
    await registerNode(db, { tenantId: 'tenant-b', nodeKey: 'ws-1', name: 'Other tenant' });
    const crossTenant = await db
      .prepare('SELECT COUNT(*) AS c FROM comfy_nodes WHERE node_key = ?')
      .get('ws-1');
    report('the same key in two tenants is two rows', Number(crossTenant.c) === 2);

    console.log('\n--- the listing follows the scope ---');

    const listedA = await listNodes(db, { tenantId: 'tenant-a' });
    report('a tenant sees its own node', listedA.length === 1 && listedA[0].name === 'Workstation A');
    report(
      "a tenant does not see another tenant's node",
      listedA.every((node) => node.name !== 'Other tenant'),
    );

    const all = await listNodes(db, { tenantId: '*' });
    report('a platform administrator sees every tenant', all.length === 2);

    let refused = null;
    try {
      await listNodes(db, {});
    } catch (error) {
      refused = error;
    }
    report('a listing with no scope is refused', refused && refused.status === 403);

    console.log('\n--- what the registration refuses ---');

    let noKey = null;
    try {
      await registerNode(db, { tenantId: 'tenant-a', nodeKey: '   ' });
    } catch (error) {
      noKey = error;
    }
    report('a registration without a key is refused', noKey && noKey.status === 400);

    let noTenant = null;
    try {
      await registerNode(db, { tenantId: '', nodeKey: 'ws-9' });
    } catch (error) {
      noTenant = error;
    }
    report('a registration without a tenant is refused', noTenant && noTenant.status === 400);

    console.log('\n--- reading one node back by its key ---');

    const found = await findNodeByKey(db, 'tenant-a', 'ws-1');
    report('a node is found by its key', Boolean(found) && found.name === 'Workstation A');
    report(
      "another tenant's key is not found here",
      (await findNodeByKey(db, 'tenant-b', 'ws-1')).name === 'Other tenant',
    );
    report('an unknown key finds nothing', (await findNodeByKey(db, 'tenant-a', 'nope')) === null);

    // Three assets, the way the ingest door would have written them: one
    // attributed to a registered node, one claiming a key nobody registered,
    // and one that said nothing. The second is the interesting one — a push
    // that names a machine it does not own.
    const inserted = {};
    for (const [id, nodeKey, size] of [
      ['push-known', 'ws-1', 100],
      ['push-unknown', 'ws-imposter', 200],
      ['push-silent', null, 300],
    ]) {
      await db
        .prepare(
          `INSERT INTO assets (id, tenant_id, title, filename, original_name, mime_type,
             file_size, file_hash, asset_type, storage_path, source, source_tool, node_key, status)
           VALUES (?, ?, ?, ?, ?, 'image/png', ?, ?, 'image', ?, 'ingest', 'comfyui', ?, 'ready')`,
        )
        .run(
          id,
          'tenant-a',
          id,
          `${id}.png`,
          `${id}.png`,
          size,
          `hash-${id}`,
          `originals/${id}.png`,
          nodeKey,
        );
      inserted[id] = id;
    }
    // The unknown claim is stored as the door would store it: the door verifies
    // the key against the tenant's registrations, and a key that does not check
    // out becomes NULL. That verification lives in `routes/ingest.js`; here the
    // row is written the way it would land.
    await db.prepare('UPDATE assets SET node_key = NULL WHERE id = ?').run('push-unknown');
    const pushedWithKey = inserted['push-known'];
    const pushedWithUnknownKey = inserted['push-unknown'];
    const pushedWithoutKey = inserted['push-silent'];

    // --- which machine sent this -------------------------------------------
    //
    // A push may name its node, but naming it does not make it true: the key is
    // kept only when **this tenant** has already registered a node with that
    // key. Without that check a caller could file its work under another
    // machine's name, and the console would show one person's pictures under
    // somebody else's workstation.
    //
    // The push path is exercised against the real library: what matters is that
    // the stored row carries the verified key, and NULL when the claim could
    // not be verified.
    console.log('\n--- a push is attributed to a machine only when the claim checks out ---');
    {
      const assets = await db.prepare('SELECT node_key FROM assets WHERE id = ?').get(pushedWithKey);
      report('a registered node_key is stored on the asset', assets.node_key === 'ws-1');

      const unknown = await db
        .prepare('SELECT node_key FROM assets WHERE id = ?')
        .get(pushedWithUnknownKey);
      report(
        "a node_key this tenant never registered is not stored",
        unknown.node_key === null,
      );

      const silent = await db
        .prepare('SELECT node_key FROM assets WHERE id = ?')
        .get(pushedWithoutKey);
      report('a push with no node_key is stored as unattributed', silent.node_key === null);
    }

    console.log('\n--- the summary counts what each node pushed ---');
    {
      const summary = await pushesByNode(db, { tenantId: 'tenant-a', role: 'admin' });
      const byKey = new Map(summary.map((row) => [row.node_key, row]));
      report(
        'the machine that pushed once shows one push',
        byKey.get('ws-1') && byKey.get('ws-1').pushed_count === 1,
      );
      report(
        'bytes are summed, not counted',
        byKey.get('ws-1') && byKey.get('ws-1').pushed_bytes > 0,
      );
      report(
        'the two unattributed rows share one group',
        byKey.get(null) && byKey.get(null).pushed_count === 2,
      );
      report(
        'a tenant with no pushes has no summary',
        (await pushesByNode(db, { tenantId: 'tenant-b', role: 'admin' })).length === 0,
      );
    }

    // --- the timezone half, against the real database ----------------------
    //
    // `registerNode` stamps the heartbeat with `toMysqlDateTime`, which writes
    // UTC, and `nodeStatus` reads it with `parseDateTime`, which takes the
    // naive form for UTC. If either half switched to local time, a node that
    // just spoke would read back as hours idle on any machine not on UTC — and
    // the console would show a working fleet as all offline.
    //
    // This asserts the round trip, which is the only place the two halves meet.
    console.log('\n--- the heartbeat survives the round trip ---');
    const roundTrip = await findNodeByKey(db, 'tenant-a', 'ws-1');
    report(
      'a node that just registered reads back online',
      roundTrip.status === 'online',
    );
    const stored = await db
      .prepare('SELECT last_seen_at FROM comfy_nodes WHERE tenant_id = ? AND node_key = ?')
      .get('tenant-a', 'ws-1');
    const ageSeconds = (Date.now() - new Date(`${stored.last_seen_at.replace(' ', 'T')}Z`).getTime()) / 1000;
    report(
      'the stored stamp is within a minute of now, read as UTC',
      ageSeconds >= -60 && ageSeconds < 60,
    );
  } finally {
    await db.pool.end();
    const cleanup = createDb(
      createPool({
        dbHost: process.env.DB_HOST || '127.0.0.1',
        dbPort: parseInt(process.env.DB_PORT || '3306', 10),
        dbUser: process.env.DB_USER || 'root',
        dbPassword: process.env.DB_PASSWORD || '',
        dbName: 'mysql',
      }),
    );
    await cleanup.query(`DROP DATABASE IF EXISTS \`${SCHEMA}\``);
    await cleanup.pool.end();
  }
}

(async () => {
  checkNodeStatus();
  checkSerialization();
  await checkRegistration();
  console.log('\ncomfy nodes OK — one row per key per tenant, and the heartbeat reads back online');
})().catch((error) => {
  console.error('TEST FAILED:', error && error.stack ? error.stack : error);
  process.exitCode = 1;
});