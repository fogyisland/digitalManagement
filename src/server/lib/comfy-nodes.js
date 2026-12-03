'use strict';

/**
 * The ComfyUI nodes that talk to this instance.
 *
 * A node announces itself with `POST /api/ingest/v1/nodes/register` and keeps
 * announcing itself: the row is keyed by the node's own key, so the same
 * ComfyUI installation is one row that gets newer, not a growing list of
 * copies.
 *
 * The tenant is the one the announcing API key belongs to — the node never
 * names it, and it cannot: the key is the credential, and the credential
 * already knows whose data it may write.
 *
 * There is no `status` column. Whether a node is online is a question about
 * how long ago it last spoke, and that answer changes with the clock rather
 * than with the row — so it is computed when the node is read.
 */

const { nanoid } = require('nanoid');
const { parseDateTime } = require('./auth');
const { toMysqlDateTime } = require('./util');
const { ALL_TENANTS } = require('./tenant');

/**
 * How long a node may stay silent and still count as online.
 *
 * A node that says nothing for a quarter of an hour is not doing work. The
 * number is a judgement, not a fact, and it is written down here so that the
 * interface and the API cannot disagree about it.
 */
const NODE_STALE_MINUTES = 15;

/** The same judgement, in the unit the clock counts in. */
const NODE_STALE_MS = NODE_STALE_MINUTES * 60 * 1000;

/**
 * The columns a node row is read with.
 *
 * The status is not among them: it changes with the clock rather than with the
 * row, and a stored copy would go stale by itself.
 */
const NODE_COLUMNS = `id, node_key, name, version, comfyui_version, platform, user_id,
       last_seen_at, created_at, updated_at`;

/**
 * Whether a node is online.
 *
 * The question is "how long ago did it last speak", and answering it needs
 * two clocks to agree: the one that wrote the timestamp and the one that
 * reads it. The column holds a naive string — `YYYY-MM-DD HH:MM:SS` — and V8
 * reads that form as LOCAL time, which on a machine that is not on UTC shifts
 * the answer by the machine's offset. Enough to call every node offline, and
 * enough to call a live node idle for eight hours.
 *
 * So the string is read the one way this codebase reads a DATETIME:
 * `parseDateTime`, which takes the naive form for the UTC instant it is.
 *
 * The other half of the question is the clock the answer is compared against.
 * `last_seen_at` is stamped by this process, not by the database, so both
 * sides of the subtraction come from the same clock and cannot drift apart.
 *
 * @param {string|Date|null|undefined} lastSeenAt
 * @returns {'online'|'offline'}
 */
function nodeStatus(lastSeenAt) {
  const when = parseDateTime(lastSeenAt);
  if (!when) return 'offline';
  const age = Date.now() - when.getTime();
  // A timestamp in the future means the two clocks disagree — the node spoke
  // after the moment we are comparing against, not that it went quiet.
  if (age < 0) return 'online';
  return age <= NODE_STALE_MS ? 'online' : 'offline';
}

/**
 * Serialize a `comfy_nodes` row into the shape the interface and the node
 * both read.
 *
 * @param {any} row
 * @returns {object}
 */
function toComfyNode(row) {
  if (!row) return null;
  return {
    id: row.id,
    node_key: row.node_key,
    name: row.name,
    version: row.version ?? null,
    comfyui_version: row.comfyui_version ?? null,
    platform: row.platform ?? null,
    status: nodeStatus(row.last_seen_at),
    last_seen_at: row.last_seen_at ?? null,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

/**
 * Register a node, or refresh the row of a node that is already registered.
 *
 * The registration is idempotent: the same `node_key` in the same tenant
 * always lands on the same row, so a node that re-announces itself every time
 * it runs leaves one row behind, not one per run.
 *
 * @param {object} db
 * @param {{tenantId: string, nodeKey: string, name?: string, version?: string,
 *          comfyuiVersion?: string, platform?: string}} input
 * @returns {Promise<object>} the row, as `toComfyNode` renders it
 */
async function registerNode(db, input) {
  const tenantId = String(input.tenantId || '').trim();
  if (!tenantId) {
    throw Object.assign(new Error('A node registration needs a tenant'), {
      status: 400,
      code: 'TENANT_REQUIRED',
    });
  }
  const nodeKey = String(input.nodeKey || '').trim();
  if (!nodeKey) {
    throw Object.assign(new Error('node_key required'), {
      status: 400,
      code: 'NODE_KEY_REQUIRED',
    });
  }
  // The name is what an operator reads in the interface, so a nameless node
  // falls back to its key rather than to an empty cell.
  const name = String(input.name || '').trim() || nodeKey;
  const version = String(input.version || '').trim() || null;
  const comfyuiVersion = String(input.comfyuiVersion || '').trim() || null;
  const platform = String(input.platform || '').trim() || null;
  // The heartbeat is stamped here rather than by the database, so that the
  // moment it records and the moment it is read against are the same clock.
  const seenAt = toMysqlDateTime(new Date());

  const existing = await db
    .prepare('SELECT id FROM comfy_nodes WHERE tenant_id = ? AND node_key = ?')
    .get(tenantId, nodeKey);

  if (existing) {
    await db
      .prepare(
        `UPDATE comfy_nodes SET name = ?, version = ?, comfyui_version = ?, platform = ?,
                user_id = COALESCE(?, user_id), last_seen_at = ?
           WHERE id = ? AND tenant_id = ?`,
      )
      .run(name, version, comfyuiVersion, platform, input.userId ?? null, seenAt, existing.id, tenantId);
    const row = await db
      .prepare(`SELECT ${NODE_COLUMNS} FROM comfy_nodes WHERE id = ? AND tenant_id = ?`)
      .get(existing.id, tenantId);
    return toComfyNode(row);
  }

  const id = nanoid();
  await db
    .prepare(
      `INSERT INTO comfy_nodes (id, tenant_id, user_id, node_key, name, version, comfyui_version, platform, last_seen_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(id, tenantId, input.userId ?? null, nodeKey, name, version, comfyuiVersion, platform, seenAt);

  const row = await db
    .prepare(`SELECT ${NODE_COLUMNS} FROM comfy_nodes WHERE id = ? AND tenant_id = ?`)
    .get(id, tenantId);
  return toComfyNode(row);
}

/**
 * The nodes of one tenant, newest announcement first.
 *
 * @param {object} db
 * @param {{tenantId: string}} scope
 * @returns {Promise<object[]>}
 */
async function listNodes(db, scope) {
  const tenantId = scope && scope.tenantId;
  if (!tenantId) {
    throw Object.assign(new Error('A node listing needs a tenant scope'), {
      status: 403,
      code: 'NO_TENANT_SCOPE',
    });
  }
  if (tenantId === ALL_TENANTS) {
    // A platform administrator's scope covers every tenant, so this branch
    // deliberately has no tenant condition.
    // tenant-lint: allow a superadmin reads across every tenant
    const rows = await db
      .prepare(`SELECT ${NODE_COLUMNS} FROM comfy_nodes ORDER BY last_seen_at DESC, created_at DESC`)
      .all();
    return rows.map(toComfyNode);
  }
  const rows = await db
    .prepare(
      `SELECT ${NODE_COLUMNS} FROM comfy_nodes WHERE tenant_id = ?
        ORDER BY last_seen_at DESC, created_at DESC`,
    )
    .all(tenantId);
  return rows.map(toComfyNode);
}

/**
 * Read one node by its own key.
 *
 * @param {object} db
 * @param {string} tenantId
 * @param {string} nodeKey
 * @returns {Promise<object|null>}
 */
async function findNodeByKey(db, tenantId, nodeKey) {
  const row = await db
    .prepare(`SELECT ${NODE_COLUMNS} FROM comfy_nodes WHERE tenant_id = ? AND node_key = ?`)
    .get(String(tenantId), String(nodeKey));
  return row ? toComfyNode(row) : null;
}

/**
 * What each node has pushed, newest activity first.
 *
 * ## Why this is its own query
 *
 * The console asks two questions about a node: "is it alive?" (a heartbeat) and
 * "what did it send me?" (the pushes). The second one is a `GROUP BY` over the
 * assets, not a walk over a list — answering it per node from the list would be
 * one query per machine.
 *
 * ## Who may see it
 *
 * The same rule the library runs under: a member sees the company rows plus
 * their own personal ones, an administrator sees the whole tenant. A push is an
 * asset, and counting rows the caller may not open would let the summary say
 * "12 files" above a list of three.
 *
 * @param {object} db
 * @param {{tenantId: string, role?: string|null, userId?: string|number|null}} scope
 * @returns {Promise<Array<{node_key: string|null, name: string|null, count: number,
 *                          bytes: number, last_pushed_at: string|null}>>}
 */
async function pushesByNode(db, scope) {
  const tenantId = scope && scope.tenantId;
  if (!tenantId) {
    throw Object.assign(new Error('A summary needs a tenant scope'), {
      status: 403,
      code: 'NO_TENANT_SCOPE',
    });
  }

  // The same visibility rule the asset list uses, written out here so the two
  // cannot disagree: company rows are everyone's, personal rows are the
  // owner's, an administrator sees both.
  //
  // The "is this a push?" condition is **parenthesised**. Written bare, the
  // `OR` binds looser than the `AND`s around it — `tenant = ? AND node IS NOT
  // NULL OR source = 'comfyui'` reads as `(tenant AND node) OR (comfyui)`, and
  // every ComfyUI asset of every tenant came back in one tenant's summary.
  const where = ['(a.node_key IS NOT NULL OR a.source_tool = ?)', "a.status != 'deleted'"];
  const params = ['comfyui'];
  if (tenantId !== ALL_TENANTS) {
    where.unshift('a.tenant_id = ?');
    params.unshift(tenantId);
    const seesEverything = scope.role === 'admin' || scope.role === 'superadmin';
    if (!seesEverything) {
      where.push("(a.library_kind = 'company' OR a.owner_user_id = ?)");
      params.push(scope.userId ?? null);
    }
  }

  // tenant-lint: allow the summary is scoped by the conditions above
  const rows = await db
    .prepare(
      `SELECT a.node_key AS node_key,
              COUNT(*) AS pushed_count,
              COALESCE(SUM(a.file_size), 0) AS pushed_bytes,
              MAX(a.created_at) AS last_pushed_at
         FROM assets a
        WHERE ${where.join(' AND ')}
        GROUP BY a.node_key`,
    )
    .all(...params);

  return rows.map((row) => ({
    node_key: row.node_key ?? null,
    pushed_count: Number(row.pushed_count || 0),
    pushed_bytes: Number(row.pushed_bytes || 0),
    last_pushed_at: row.last_pushed_at ?? null,
  }));
}

/**
 * The node a push is allowed to be attributed to.
 *
 * A request may say `node_key: "ws-1"`, but saying it does not make it true.
 * The key is kept only when the **same tenant** has already registered a node
 * with that key — otherwise a caller could file its work under another
 * machine's name, and the console would show one person's pictures under
 * somebody else's workstation.
 *
 * An unknown or omitted key is not an error: older node packages do not send
 * one, and a push with no attribution is still a valid push. It is filed as
 * unattributed (`NULL`), which the console shows as "未标注节点".
 *
 * @param {object} db
 * @param {{tenantId: string}} scope
 * @param {unknown} claimed
 * @returns {Promise<string|null>}
 */
async function attributedNodeKey(db, scope, claimed) {
  const key = String(claimed ?? '').trim();
  if (!key) return null;
  const known = await findNodeByKey(db, scope.tenantId, key);
  return known ? known.node_key : null;
}

module.exports = {
  NODE_STALE_MINUTES,
  nodeStatus,
  toComfyNode,
  registerNode,
  listNodes,
  findNodeByKey,
  pushesByNode,
  attributedNodeKey,
};
