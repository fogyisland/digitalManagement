'use strict';

/**
 * API key routes.
 *
 * Contract (mirrored by `frontend/src/api/apikeys.ts`):
 *   GET    /api-keys               -> ApiKey[]   (active keys only)
 *   POST   /api-keys               {name, scopes[], expires_at?, description?}
 *                                    -> 201 ApiKeyCreated (editor+ creates now)
 *                                    -> 202 ApiKeyRequest (viewer files a request)
 *   GET    /api-keys/requests      -> ApiKey[]   (pending + rejected applications)
 *   POST   /api-keys/:id/approve   -> ApiKeyCreated (the one-time secret)
 *   POST   /api-keys/:id/reject    {note?} -> ApiKey
 *   PUT    /api-keys/:id           {name?, scopes[]?, expires_at?, is_active?, description?} -> ApiKey
 *   DELETE /api-keys/:id           -> 204   (soft disable — the row is kept for audit)
 *
 * Two ways to get a key, because there are two kinds of caller:
 *
 *   - an `editor` holds write access already, so a key cannot be stronger than
 *     they are; they create one immediately;
 *   - a `viewer` may not create credentials, but still needs to reach the API.
 *     Their submission becomes a **request** that a tenant administrator
 *     approves. Without it the lowest role had no door at all.
 *
 * `scopes` is stored as a CSV string in the database and exposed as an
 * array on the wire, so the frontend never has to split it.
 *
 * `description` says what the key is for — "the render farm's" and "the CI
 * pipeline's" tell two keys apart long after the raw key is gone. The
 * column and the route handling are the reason it survives.
 */

const express = require('express');
const { authRequired } = require('../lib/auth');
const { writeRequired, deleteRequired } = require('../lib/role-gate');
const { toApiKey } = require('../lib/dto');
const { resolveWriteTenant, SUPERADMIN_ROLE } = require('../lib/tenant');
const { auditAction } = require('../lib/audit');
const { asyncHandler } = require('../lib/http');
const { ROLE_LEVELS, roleLevel, clampScopes, unknownScopes } = require('../lib/api-key-scopes');
const { toMysqlDateTime } = require('../lib/util');
const { maySeeWholeTenant } = require('../lib/requests');
const {
  PENDING,
  ACTIVE,
  parseKeyInput,
  createActiveKey,
  createKeyRequest,
  approveKeyRequest,
  rejectKeyRequest,
} = require('../lib/api-key-requests');

/**
 * @param {{db: object}} deps
 * @returns {import('express').Router}
 */
function createApiKeysRouter({ db }) {
  const router = express.Router();

  router.get(
    '/api-keys',
    authRequired(db),
    asyncHandler(async (req, res) => {
      // An API key belongs to **one tenant**, always. The platform layer has no
      // library of its own, so "every tenant's keys in one list" is not a
      // meaningful view — it mixes credentials that have nothing to do with
      // each other. A platform administrator reads a tenant's keys by naming
      // that tenant (X-Tenant), which is the same rule the rest of the console
      // follows.
      //
      // Within the tenant:
      //
      //   - an **administrator** reads every key, because they answer "who is
      //     automating against us?" and a key that deletes content is exactly
      //     what they have to be able to see and take back;
      //   - everybody else reads only their own.
      const tenantId = await resolveWriteTenant(db, req.tenantScope);
      const columns =
        'id, name, key_prefix, scopes, description, is_active, last_used_at, expires_at, created_at, user_id, status, decided_at, decision_note';
      const isTenantAdmin = req.user.role === 'admin' || req.user.role === SUPERADMIN_ROLE;
      // Pending and rejected rows are **applications**, not credentials: a
      // list of usable keys must not include them. They are served by the
      // requests route, which an administrator reviews.
      // 列表只列**可用的**凭据：
      //
      //   - `status = 'active'` 排除待审批/已拒绝的申请（那些不是凭据）；
      //   - `is_active = 1` 排除已撤销的——撤销之后它就不再是一把能用的
      //     钥匙，列在这里只会让人以为自己名下还有这么多凭据。
      //
      // 行本身留着：审计要能回答「这把 Key 曾经存在过、谁在什么时候撤的」。
      const rows = isTenantAdmin
        ? await db
            .prepare(
              `SELECT ${columns} FROM api_keys
                WHERE tenant_id = ? AND status = 'active' AND is_active = 1
                ORDER BY created_at DESC`,
            )
            .all(tenantId)
        : await db
            .prepare(
              `SELECT ${columns} FROM api_keys
                WHERE tenant_id = ? AND user_id = ? AND status = 'active' AND is_active = 1
                ORDER BY created_at DESC`,
            )
            .all(tenantId, req.user.id);

      // The owner's name is what turns a row of prefixes into "whose key is
      // this". It is read in one query, not one per key, and only inside the
      // tenant the rows came from.
      const ownerIds = [...new Set(rows.map((row) => row.user_id).filter(Boolean))];
      let owners = new Map();
      if (ownerIds.length > 0) {
        // tenant-lint: allow the owners are read inside the tenant the rows came from
        const people = await db
          .prepare(
            `SELECT id, username FROM users WHERE tenant_id = ? AND id IN (${ownerIds.map(() => '?').join(', ')})`,
          )
          .all(tenantId, ...ownerIds);
        owners = new Map(people.map((person) => [person.id, person.username]));
      }
      return res.json(
        rows.map((row) =>
          toApiKey({
            ...row,
            owner_username: row.user_id ? owners.get(row.user_id) ?? null : null,
          }),
        ),
      );
    }),
  );

  /**
   * Create a key, or file a request for one.
   *
   * Two doors, one route, because they are the same intention ("I need a
   * credential") answered by who is asking:
   *
   *   - `editor` and above get the key immediately — they already hold write
   *     access, and a key cannot be stronger than its maker;
   *   - `viewer` cannot create one, so their submission becomes a **request**
   *     that a tenant administrator decides. Without this door the lowest role
   *     had no way to reach the API at all.
   *
   * The response says which happened (`status: 'active' | 'pending'`), so the
   * caller knows whether it holds a working key or a filed application.
   */
  router.post(
    '/api-keys',
    authRequired(db),
    asyncHandler(async (req, res) => {
      // An API key is an **integration inside one tenant**, created by a
      // person who works there. The platform layer sits above the tenants and
      // has no library of its own, so a key minted there would belong to no
      // one; a platform administrator creates one by signing into the tenant
      // it is for.
      //
      // The check is on the **account**, not on the scope: `X-Tenant` narrows
      // a platform administrator's request to one tenant, but it does not
      // turn them into a member of it, and a key in their name would outlive
      // the request with no member behind it.
      if (req.user.role === SUPERADMIN_ROLE) {
        return res.status(403).json({
          detail: '平台管理员不签发 API Key：请以该租户成员的账号创建',
          code: 'API_KEY_NEEDS_TENANT',
        });
      }

      const body = req.body || {};
      let input;
      try {
        input = parseKeyInput(body);
      } catch (error) {
        return res.status(error.status || 400).json({ detail: error.message });
      }

      // A key is born inside one concrete tenant — the tenant is never a
      // request field, since a credential that could name its own tenant
      // would be able to name somebody else's.
      const tenantId = await resolveWriteTenant(db, req.tenantScope);
      const owner = { tenantId, userId: req.user.id, role: req.user.role };

      // The caller says which door it wants:
      //
      //   - `mode: 'request'` — file an application, whoever is asking. An
      //     administrator may also want to go through review (a second pair of
      //     eyes, a paper trail), and a viewer has no other way in;
      //   - otherwise — create now, if the role may. A viewer who sends the
      //     default still ends up with an application, because refusing would
      //     leave them with no door at all.
      //
      // Without an explicit mode the UI could only offer one of the two, and
      // whichever role was reading the page saw the other one missing.
      const wantsRequest = String(body.mode || '') === 'request';
      // A viewer cannot create, so their submission is always an application.
      const mayCreateNow = roleLevel(req.user.role) >= ROLE_LEVELS.editor;
      const fileRequest = wantsRequest || !mayCreateNow;
      if (fileRequest) {
        const row = await createKeyRequest(db, owner, {
          ...input,
          description: body.description,
          note: body.note,
        });
        await auditAction(db, req, {
          action: 'apikey.requested',
          resourceType: 'api_key',
          resourceId: row.id,
          details: { name: row.name, scopes: row.scopes },
        });
        return res.status(202).json({
          ...toApiKey(row),
          status: PENDING,
          warning: '申请已提交，等待租户管理员审批；批准后会显示一次明文 Key。',
        });
      }

      const { row, raw } = await createActiveKey(db, owner, {
        ...input,
        description: body.description,
      });
      // The raw key is returned exactly once — it is never stored in clear.
      await auditAction(db, req, {
        action: 'apikey.created',
        resourceType: 'api_key',
        resourceId: row.id,
        details: { name: row.name, scopes: row.scopes },
      });
      return res.status(201).json({
        id: row.id,
        name: row.name,
        key: raw,
        key_prefix: row.key_prefix,
        user_id: req.user.id,
        scopes: String(row.scopes || '')
          .split(',')
          .filter(Boolean),
        description: row.description ?? null,
        expires_at: row.expires_at ?? null,
        status: ACTIVE,
        warning: 'Save this key now. It will not be shown again.',
      });
    }),
  );

  /**
   * The applications waiting for a decision.
   *
   * Administrators of the tenant see them all; everybody else sees their own,
   * so a viewer can tell that their request is still in the queue instead of
   * wondering whether the submission went anywhere.
   */
  router.get(
    '/api-keys/requests',
    authRequired(db),
    asyncHandler(async (req, res) => {
      const tenantId = await resolveWriteTenant(db, req.tenantScope);
      // 默认按角色决定范围（管理员看全租户，其他人只看自己）。
      // `scope=own` 强制只看自己——个人工作区用它，因为那里讲的是「我的
      // 申请」，不是「本租户的申请」。规则本身在 `lib/requests.js`。
      const isTenantAdmin = maySeeWholeTenant(req.user.role, req.query);
      const columns =
        'id, name, key_prefix, scopes, description, is_active, expires_at, created_at, user_id, status, decided_at, decision_note';
      const rows = isTenantAdmin
        ? await db
            .prepare(
              `SELECT ${columns} FROM api_keys
                WHERE tenant_id = ? AND status IN ('pending', 'rejected')
                ORDER BY created_at DESC`,
            )
            .all(tenantId)
        : await db
            .prepare(
              `SELECT ${columns} FROM api_keys
                WHERE tenant_id = ? AND user_id = ? AND status IN ('pending', 'rejected')
                ORDER BY created_at DESC`,
            )
            .all(tenantId, req.user.id);

      const ownerIds = [...new Set(rows.map((row) => row.user_id).filter(Boolean))];
      let owners = new Map();
      if (ownerIds.length > 0) {
        // tenant-lint: allow the owners are read inside the tenant the rows came from
        const people = await db
          .prepare(
            `SELECT id, username FROM users WHERE tenant_id = ? AND id IN (${ownerIds.map(() => '?').join(', ')})`,
          )
          .all(tenantId, ...ownerIds);
        owners = new Map(people.map((person) => [person.id, person.username]));
      }
      return res.json(
        rows.map((row) =>
          toApiKey({
            ...row,
            owner_username: row.user_id ? owners.get(row.user_id) ?? null : null,
          }),
        ),
      );
    }),
  );

  /**
   * Approve a request: this is the moment the key starts existing.
   *
   * The raw value is returned **once**, to the approver, who hands it to the
   * applicant. It is never stored in clear, so a lost approval means a new
   * request — the same rule the MCP token follows.
   */
  router.post(
    '/api-keys/:id/approve',
    deleteRequired(db),
    asyncHandler(async (req, res) => {
      const tenantId = await resolveWriteTenant(db, req.tenantScope);
      const result = await approveKeyRequest(
        db,
        req.params.id,
        { tenantId, userId: req.user.id },
        { scopes: (req.body || {}).scopes },
      );
      if (!result) {
        return res.status(404).json({ detail: 'No pending request with that id' });
      }
      await auditAction(db, req, {
        action: 'apikey.approved',
        resourceType: 'api_key',
        resourceId: result.row.id,
        details: { name: result.row.name, user_id: result.row.user_id },
      });
      return res.json({
        ...toApiKey(result.row),
        key: result.raw,
        warning: '请把明文 Key 交给申请人一次；之后无法再显示。',
      });
    }),
  );

  /** Turn a request down. Nothing usable is ever minted. */
  router.post(
    '/api-keys/:id/reject',
    deleteRequired(db),
    asyncHandler(async (req, res) => {
      const tenantId = await resolveWriteTenant(db, req.tenantScope);
      const row = await rejectKeyRequest(
        db,
        req.params.id,
        { tenantId, userId: req.user.id },
        (req.body || {}).note || null,
      );
      if (!row) {
        return res.status(404).json({ detail: 'No pending request with that id' });
      }
      await auditAction(db, req, {
        action: 'apikey.rejected',
        resourceType: 'api_key',
        resourceId: row.id,
        details: { name: row.name, note: row.decision_note },
      });
      return res.json(toApiKey(row));
    }),
  );

  router.put(
    '/api-keys/:id',
    writeRequired(db),
    asyncHandler(async (req, res) => {
    // A write lands in one concrete tenant — see `resolveWriteTenant`. A
    // platform administrator who has not named one is refused with a 400 that
    // says so, instead of a 404 that reads like a missing row.
    const tenantId = await resolveWriteTenant(db, req.tenantScope);
      const key = await db
        .prepare('SELECT * FROM api_keys WHERE id = ? AND tenant_id = ?')
        .get(req.params.id, tenantId);
      if (!key) return res.status(404).json({ detail: 'Not found' });
      // The same rule as revoking: a tenant administrator manages the people
      // and credentials of their own tenant, so they may edit a member's key.
      const mayManageOthers =
        req.user.role === SUPERADMIN_ROLE || req.user.role === 'admin';
      if (!mayManageOthers && key.user_id !== req.user.id) {
        return res.status(403).json({ detail: 'This key belongs to another account' });
      }
      const { name, scopes, expires_at, is_active, description } = req.body || {};

      let nextScopes;
      if (scopes !== undefined && scopes !== null) {
        const unknown = unknownScopes(scopes);
        if (unknown.length > 0) {
          return res.status(400).json({ detail: `Unsupported scopes: ${unknown.join(', ')}` });
        }
        // The clamp belongs here as well as on create: a key that may not be
        // minted strong may not be widened into one.
        nextScopes = clampScopes(scopes, req.user.role).join(',');
      } else {
        // A request that only re-enables a key still has to be clamped by the
        // caller's role. Otherwise an editor could disable a key minted by a
        // platform administrator and switch it back on with its `'*'` scope
        // intact — a credential stronger than its holder.
        nextScopes = clampScopes(key.scopes, req.user.role).join(',');
      }

      // The same conversion as on create: MySQL's DATETIME does not accept
      // the ISO-8601 form the API speaks.
      let nextExpiresAt = key.expires_at;
      if (expires_at !== undefined) {
        nextExpiresAt = toMysqlDateTime(expires_at);
        if (expires_at && !nextExpiresAt) {
          return res.status(400).json({ detail: 'expires_at must be a valid date' });
        }
      }

      await db
        .prepare(
          'UPDATE api_keys SET name = ?, scopes = ?, description = ?, expires_at = ?, is_active = ? WHERE id = ? AND tenant_id = ?',
        )
        .run(
          name === undefined || name === null ? key.name : String(name),
          nextScopes,
          description === undefined
            ? key.description ?? null
            : description
              ? String(description)
              : null,
          nextExpiresAt,
          is_active === undefined || is_active === null ? key.is_active : is_active ? 1 : 0,
          key.id,
          tenantId,
        );
      const row = await db
        .prepare('SELECT * FROM api_keys WHERE id = ? AND tenant_id = ?')
        .get(key.id, tenantId);
      await auditAction(db, req, {
        action: 'apikey.updated',
        resourceType: 'api_key',
        resourceId: key.id,
        details: { name: row ? row.name : key.name, scopes: nextScopes },
      });
      return res.json(toApiKey(row));
    }),
  );

  router.delete(
    '/api-keys/:id',
    // **本人可以删自己的 Key**，所以这扇门只问「登录了吗」，不问角色——
    // 归属判定在下面：别人的 Key 只有租户管理员能删。
    //
    // 挂 `deleteRequired` 会让普通成员删不掉自己的凭据（403），而界面
    // 已经把删除按钮给了他。隐藏按钮不是权限，反过来「给了按钮却拒了
    // 请求」更糟：用户以为删了。
    authRequired(db),
    asyncHandler(async (req, res) => {
    // A write lands in one concrete tenant — see `resolveWriteTenant`. A
    // platform administrator who has not named one is refused with a 400 that
    // says so, instead of a 404 that reads like a missing row.
    const tenantId = await resolveWriteTenant(db, req.tenantScope);
      const key = await db
        .prepare('SELECT id, user_id FROM api_keys WHERE id = ? AND tenant_id = ?')
        .get(req.params.id, tenantId);
      if (!key) return res.status(404).json({ detail: 'Not found' });
      // 谁能撤销别人的 Key：
      //
      //   - 平台管理员：跨租户，本来就管所有租户；
      //   - **租户管理员**：他负责这个租户的人和他们的接入。一把 Key 能删
      //     内容，发现「谁在乱用」是他的职责，所以他要能停掉它；
      //   - 其他人：只能撤自己的。
      //
      // 原来这里只放过平台管理员和 Key 本人，租户管理员点删除会收到「这个
      // Key 属于另一个账号」——他明明在管理自己的租户。
      const mayRevokeOthers =
        req.user.role === SUPERADMIN_ROLE || req.user.role === 'admin';
      if (!mayRevokeOthers && key.user_id !== req.user.id) {
        return res.status(403).json({ detail: 'This key belongs to another account' });
      }
      await db
        .prepare('UPDATE api_keys SET is_active = 0 WHERE id = ? AND tenant_id = ?')
        .run(key.id, tenantId);
      await auditAction(db, req, {
        action: 'apikey.deleted',
        resourceType: 'api_key',
        resourceId: key.id,
      });
      return res.status(204).end();
    }),
  );

  return router;
}

module.exports = createApiKeysRouter;
