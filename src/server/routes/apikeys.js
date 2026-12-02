'use strict';

/**
 * API key routes.
 *
 * Contract (mirrored by `frontend/src/api/apikeys.ts`):
 *   GET    /api-keys     -> ApiKey[]
 *   POST   /api-keys     {name, scopes[], expires_at?, description?} -> ApiKeyCreated
 *   PUT    /api-keys/:id {name?, scopes[]?, expires_at?, is_active?, description?} -> ApiKey
 *   DELETE /api-keys/:id -> 204   (soft disable — the row is kept for audit)
 *
 * `scopes` is stored as a CSV string in the database and exposed as an
 * array on the wire, so the frontend never has to split it.
 *
 * `description` says what the key is for — "the render farm's" and "the CI
 * pipeline's" tell two keys apart long after the raw key is gone. The
 * column and the route handling are the reason it survives.
 */

const express = require('express');
const crypto = require('crypto');
const { nanoid } = require('nanoid');
const { authRequired } = require('../lib/auth');
const { writeRequired, deleteRequired } = require('../lib/role-gate');
const { toApiKey } = require('../lib/dto');
const { resolveWriteTenant, SUPERADMIN_ROLE } = require('../lib/tenant');
const { auditAction } = require('../lib/audit');
const { asyncHandler } = require('../lib/http');
const { toMysqlDateTime } = require('../lib/util');
const { clampScopes, unknownScopes } = require('../lib/api-key-scopes');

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
        'id, name, key_prefix, scopes, description, is_active, last_used_at, expires_at, created_at, user_id';
      const isTenantAdmin = req.user.role === 'admin' || req.user.role === SUPERADMIN_ROLE;
      const rows = isTenantAdmin
        ? await db
            .prepare(`SELECT ${columns} FROM api_keys WHERE tenant_id = ? ORDER BY created_at DESC`)
            .all(tenantId)
        : await db
            .prepare(
              `SELECT ${columns} FROM api_keys WHERE tenant_id = ? AND user_id = ? ORDER BY created_at DESC`,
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

  router.post(
    '/api-keys',
    writeRequired(db),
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
      const { name, scopes, expires_at, description } = req.body || {};
      if (!name) return res.status(400).json({ detail: 'name required' });
      // A scope the API does not offer is a typo, and it is refused.
      const unknown = unknownScopes(scopes);
      if (unknown.length > 0) {
        return res.status(400).json({ detail: `Unsupported scopes: ${unknown.join(', ')}` });
      }
      // A key may not be stronger than the account that made it.
      //
      // The key acts on its own scopes, so a `viewer` that could mint one
      // carrying `delete` would hold a credential that passes a gate the
      // viewer itself may not pass. The MCP token is clamped the same way,
      // so the two doors answer alike.
      const effectiveScopes = clampScopes(scopes, req.user.role);

      const raw = `dam_${crypto.randomBytes(24).toString('hex')}`;
      const hash = crypto.createHash('sha256').update(raw).digest('hex');
      const prefix = raw.slice(0, 12);
      const id = nanoid();

      // MySQL only accepts `YYYY-MM-DD HH:MM:SS` in a DATETIME column, so
      // the client's ISO-8601 value has to be converted first.
      const expiresAt = toMysqlDateTime(expires_at);
      if (expires_at && !expiresAt) {
        return res.status(400).json({ detail: 'expires_at must be a valid date' });
      }

      // A key is born inside one concrete tenant — the tenant is never a
      // request field, since a credential that could name its own tenant
      // would be able to name somebody else's. Everybody else gets it from
      // their credential; a platform administrator names it in `X-Tenant`.
      const tenantId = await resolveWriteTenant(db, req.tenantScope);
      await db
        .prepare(
          'INSERT INTO api_keys (id, tenant_id, user_id, name, key_prefix, key_hash, scopes, description, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
        )
        .run(
          id,
          tenantId,
          req.user.id,
          String(name),
          prefix,
          hash,
          effectiveScopes.join(','),
          description ? String(description) : null,
          expiresAt,
        );

      // The raw key is returned exactly once — it is never stored in clear.
      await auditAction(db, req, {
        action: 'apikey.created',
        resourceType: 'api_key',
        resourceId: id,
        details: { name: String(name), scopes: effectiveScopes.join(',') },
      });
      return res.status(201).json({
        id,
        name: String(name),
        key: raw,
        key_prefix: prefix,
        user_id: req.user.id,
        scopes: effectiveScopes,
        description: description ? String(description) : null,
        expires_at: expiresAt,
        warning: 'Save this key now. It will not be shown again.',
      });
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
      if (req.user.role !== 'superadmin' && key.user_id !== req.user.id) {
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
    deleteRequired(db),
    asyncHandler(async (req, res) => {
    // A write lands in one concrete tenant — see `resolveWriteTenant`. A
    // platform administrator who has not named one is refused with a 400 that
    // says so, instead of a 404 that reads like a missing row.
    const tenantId = await resolveWriteTenant(db, req.tenantScope);
      const key = await db
        .prepare('SELECT id, user_id FROM api_keys WHERE id = ? AND tenant_id = ?')
        .get(req.params.id, tenantId);
      if (!key) return res.status(404).json({ detail: 'Not found' });
      if (req.user.role !== 'superadmin' && key.user_id !== req.user.id) {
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
