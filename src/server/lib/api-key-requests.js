'use strict';

/**
 * API Key 的申请与签发。
 *
 * ## 两种进入方式
 *
 *   - **即时创建**：`editor` 及以上的人自己建一把，立刻可用。这是原来就有的
 *     行为，留着它是因为工作区的主力用户天天要建 Key，走审批只是摩擦。
 *   - **申请审批**：`viewer` 没有创建权限，但同样需要接入（读数、跑脚本）。
 *     他可以提交申请，由**租户管理员**批准；批准那一刻才真正生成本地的
 *     Key 明文，并且只给申请人看一次。
 *
 * ## 为什么 pending 行不存 key_hash
 *
 * `api_keys` 对 `(tenant_id, key_hash)` 有唯一约束，而一个待审批的申请还没有
 * 可用的 Key。做法是 pending 行写一个占位 hash（`pending:<id>`），批准时再
 * 换成真正的 hash——这样「唯一的 key_hash」这件事在批准之前就已经成立，不会
 * 因为两条 pending 行撞上而报错。
 *
 * ## 明文只出现一次
 *
 * 明文从不入库：库里只存 sha256。所以「批准」这一步必须**当场**把明文交给
 * 申请人——申请人之后要看，只能重新申请。MCP 令牌的做法相同。
 */

const crypto = require('crypto');
const { nanoid } = require('nanoid');
const { toMysqlDateTime } = require('./util');
const { clampScopes, unknownScopes } = require('./api-key-scopes');

/** A key that cannot authenticate yet. */
const PENDING = 'pending';
/** A key that works. */
const ACTIVE = 'active';
/** A request that was turned down. */
const REJECTED = 'rejected';

/** The hash a pending row carries: unique per row, usable by nobody. */
function placeholderHash(id) {
  return `pending:${id}`;
}

/**
 * Mint a key: the raw value, the hash that is stored, and the prefix shown.
 *
 * @returns {{raw: string, hash: string, prefix: string}}
 */
function mintKey() {
  const raw = `dam_${crypto.randomBytes(24).toString('hex')}`;
  return {
    raw,
    hash: crypto.createHash('sha256').update(raw).digest('hex'),
    prefix: raw.slice(0, 12),
  };
}

/**
 * Validate a request body the way both doors need it.
 *
 * @param {{name?: string, scopes?: unknown, expires_at?: unknown}} body
 * @returns {{name: string, scopes: unknown, expiresAt: string|null}}
 * @throws {Error & {status: number}} 400 when a field is not usable
 */
function parseKeyInput(body) {
  const name = String((body && body.name) || '').trim();
  if (!name) {
    throw Object.assign(new Error('name required'), { status: 400 });
  }
  const unknown = unknownScopes(body.scopes);
  if (unknown.length > 0) {
    throw Object.assign(new Error(`Unsupported scopes: ${unknown.join(', ')}`), { status: 400 });
  }
  const rawExpiry = body.expires_at;
  const expiresAt = rawExpiry ? toMysqlDateTime(rawExpiry) : null;
  if (rawExpiry && !expiresAt) {
    throw Object.assign(new Error('expires_at must be a valid date'), { status: 400 });
  }
  return { name, scopes: body.scopes, expiresAt };
}

/**
 * Create a key that works immediately.
 *
 * @param {object} db
 * @param {{tenantId: string, userId: number|string, role: string}} owner
 * @param {{name: string, scopes: unknown, expiresAt: string|null, description?: unknown}} input
 * @returns {Promise<{row: object, raw: string}>}
 */
async function createActiveKey(db, owner, input) {
  const scopes = clampScopes(input.scopes, owner.role);
  const minted = mintKey();
  const id = nanoid();
  // tenant-lint: allow the key is written inside the tenant it belongs to
  await db
    .prepare(
      `INSERT INTO api_keys
         (id, tenant_id, user_id, name, key_prefix, key_hash, scopes, description, expires_at, status)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      id,
      owner.tenantId,
      owner.userId,
      input.name,
      minted.prefix,
      minted.hash,
      scopes.join(','),
      input.description ? String(input.description) : null,
      input.expiresAt,
      ACTIVE,
    );
  // tenant-lint: allow the row read back is the one just written
  const row = await db.prepare('SELECT * FROM api_keys WHERE id = ?').get(id);
  return { row, raw: minted.raw };
}

/**
 * Record a request without minting anything usable.
 *
 * The scope clamp still applies at request time, so an applicant cannot ask
 * for more than their role allows — the approver sees the scopes that were
 * actually recorded, not the ones that were typed.
 *
 * @param {object} db
 * @param {{tenantId: string, userId: number|string, role: string}} owner
 * @param {{name: string, scopes: unknown, expiresAt: string|null, description?: unknown, note?: unknown}} input
 * @returns {Promise<object>} the pending row
 */
async function createKeyRequest(db, owner, input) {
  const scopes = clampScopes(input.scopes, owner.role);
  const id = nanoid();
  // tenant-lint: allow the request is written inside the tenant it belongs to
  await db
    .prepare(
      `INSERT INTO api_keys
         (id, tenant_id, user_id, name, key_prefix, key_hash, scopes, description,
          expires_at, status, decision_note)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      id,
      owner.tenantId,
      owner.userId,
      input.name,
      // No usable credential exists yet; the prefix column is NOT NULL, so it
      // carries a marker that cannot be mistaken for a real key.
      'pending',
      placeholderHash(id),
      scopes.join(','),
      input.description ? String(input.description) : null,
      input.expiresAt,
      PENDING,
      input.note ? String(input.note) : null,
    );
  // tenant-lint: allow the row read back is the one just written
  return db.prepare('SELECT * FROM api_keys WHERE id = ?').get(id);
}

/**
 * Approve a pending request and hand back the one-time secret.
 *
 * Approval is the moment the key starts existing: the placeholder hash is
 * replaced with a real one, and the raw value is returned **once**.
 *
 * @param {object} db
 * @param {string} id
 * @param {{tenantId: string, userId: number|string}} approver
 * @param {{scopes?: unknown}} [changes] the approver may narrow the scopes
 * @returns {Promise<{row: object, raw: string}|null>} null when no pending row matches
 */
async function approveKeyRequest(db, id, approver, changes = {}) {
  // tenant-lint: allow the request is read inside the approver's tenant
  const pending = await db
    .prepare('SELECT * FROM api_keys WHERE id = ? AND tenant_id = ? AND status = ?')
    .get(id, approver.tenantId, PENDING);
  if (!pending) return null;

  // The approver decides the final scopes. They may narrow what was asked for
  // but never widen it beyond the applicant's role — an approver who could
  // widen would be able to hand out a credential the applicant may not hold.
  const requested = String(pending.scopes || '')
    .split(',')
    .map((scope) => scope.trim())
    .filter(Boolean);
  const finalScopes =
    changes.scopes === undefined ? requested : clampScopes(changes.scopes, 'viewer');

  const minted = mintKey();
  // tenant-lint: allow the update is scoped to the approver's tenant
  await db
    .prepare(
      `UPDATE api_keys
          SET key_prefix = ?, key_hash = ?, scopes = ?, status = ?, decided_by = ?, decided_at = NOW()
        WHERE id = ? AND tenant_id = ? AND status = ?`,
    )
    .run(
      minted.prefix,
      minted.hash,
      finalScopes.join(','),
      ACTIVE,
      approver.userId,
      id,
      approver.tenantId,
      PENDING,
    );
  // tenant-lint: allow the row read back is the one just approved
  const row = await db.prepare('SELECT * FROM api_keys WHERE id = ?').get(id);
  return { row, raw: minted.raw };
}

/**
 * Turn a request down. No credential is ever minted.
 *
 * @param {object} db
 * @param {string} id
 * @param {{tenantId: string, userId: number|string}} approver
 * @param {string|null} [note]
 * @returns {Promise<object|null>}
 */
async function rejectKeyRequest(db, id, approver, note = null) {
  // tenant-lint: allow the request is read inside the approver's tenant
  const pending = await db
    .prepare('SELECT id FROM api_keys WHERE id = ? AND tenant_id = ? AND status = ?')
    .get(id, approver.tenantId, PENDING);
  if (!pending) return null;
  // tenant-lint: allow the update is scoped to the approver's tenant
  await db
    .prepare(
      `UPDATE api_keys
          SET status = ?, decided_by = ?, decided_at = NOW(), decision_note = ?, is_active = 0
        WHERE id = ? AND tenant_id = ? AND status = ?`,
    )
    .run(REJECTED, approver.userId, note, id, approver.tenantId, PENDING);
  // tenant-lint: allow the row read back is the one just rejected
  return db.prepare('SELECT * FROM api_keys WHERE id = ?').get(id);
}

module.exports = {
  PENDING,
  ACTIVE,
  REJECTED,
  mintKey,
  parseKeyInput,
  createActiveKey,
  createKeyRequest,
  approveKeyRequest,
  rejectKeyRequest,
};