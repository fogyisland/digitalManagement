'use strict';

/**
 * The ingest API — the way an external system pushes data in.
 *
 * It lives in its own namespace (`/api/ingest/v1`) and authenticates with an
 * API key, not a user token: the caller is a generator, a render farm or a
 * script, and the key *is* the tenant it writes into. That is the whole
 * design — there is no tenant field in any request body.
 *
 * Ingest is not a second implementation of uploading. It calls
 * `processUpload`, the same function the admin upload uses, so de-duplication,
 * thumbnails, the manifest and the webhook fan-out behave identically no
 * matter which door a file came through.
 *
 * The router is mounted at `/api/ingest/v1`, so the paths below are relative
 * to that prefix. Contract:
 *   POST /assets              (scope upload) multipart `files`, or JSON `{url}`
 *   POST /comfyui/:job_id     (scope upload) multipart `files` — the ComfyUI door
 *   POST /assets/:id/metadata (scope write)  {title?, description?, tags?, category_id?, status?}
 *   POST /events              (scope write)  {event, payload?}
 *   POST /nodes/register      (scope upload) {node_key, name?, ...} — a node says hello
 */

const express = require('express');
const { getConfig } = require('../config');
const { apiKeyRequired } = require('../lib/auth');
const { toAsset } = require('../lib/dto');
const { findAssetById, processUpload, replaceTags, resolveCategoryId } = require('../lib/assets');
const { registerNode, attributedNodeKey } = require('../lib/comfy-nodes');
const { saveWorkflow } = require('../lib/personal-workflows');
const { storageSummary } = require('../lib/storage-summary');
const { currentSettings } = require('../lib/platform-settings');
const { fetchRemoteFile } = require('../lib/net');
const { metadataText, parseSeed } = require('../lib/util');
const { asyncHandler } = require('../lib/http');
const { nanoid } = require('nanoid');
const { writeAudit } = require('../lib/audit');

/** The statuses an ingest caller may set. */
const INGEST_STATUSES = ['ready', 'processing', 'failed'];

/**
 * The address this instance is reached at, when the platform has not been
 * told one.
 *
 * The node asks the instance where it lives, so it needs an answer even on an
 * installation whose access domain was never set. The address the request
 * arrived on is the best guess available — it is where the node just reached
 * us, so it is reachable from there.
 *
 * @param {import('express').Request} req
 * @returns {string}
 */
function requestOrigin(req) {
  const forwardedProto = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim();
  const proto = forwardedProto || req.protocol || 'http';
  const host = String(req.headers.host || '').trim();
  return host ? `${proto}://${host}` : '';
}

/**
 * Record an ingest change in the tenant's audit trail.
 *
 * The admin doors write a row for every change they make, and the ingest
 * doors wrote none — so an asset that arrived through an API key, or a
 * title changed through one, left no trace in the trail at all. The trail
 * answered "what changed here?" and the answer was "nothing happened",
 * which is a lie.
 *
 * The caller is an API key, not a person: there is no user behind it. The
 * key's own id goes into `user_id`, and the key's name into the details, so
 * a reader can tell which integration made the change.
 *
 * @param {object} db
 * @param {import('express').Request} req
 * @param {{action: string, resourceType: string, resourceId?: string, details?: object}} entry
 * @returns {Promise<void>}
 */
async function auditIngest(db, req, entry) {
  const scope = req.tenantScope;
  const key = req.apiKey;
  await writeAudit(db, {
    tenantId: scope ? scope.tenantId : '*',
    // A key is not an account: `user_id` is an integer user number now, so
    // the key is identified in the details instead.
    userId: null,
    ip: req.ip,
    ...entry,
    details: {
      ...(entry.details || {}),
      source: 'ingest',
      api_key: key ? key.name : null,
      api_key_id: key ? key.id : null,
    },
  });
}

/**
 * Build the `extra` payload `processUpload` takes from a multipart body.
 *
 * @param {Record<string, unknown>} body
 * @returns {Record<string, unknown>}
 */
function uploadExtras(body) {
  const rawSeed = body.seed;
  const rawMetadata = body.metadata || body.metadata_json;
  return {
    source_tool: body.source_tool || null,
    prompt: body.prompt || null,
    seed: parseSeed(rawSeed),
    model_name: body.model_name || null,
    job_id: body.job_id || null,
    // Which machine sent this. The door does not trust the claim on its own —
    // it is checked against the node keys this tenant has actually registered
    // before it is stored (see `claimedNodeKey`).
    node_key: body.node_key || null,
    metadata: metadataText(rawMetadata),
    // The ComfyUI workflow that produced the asset. It is stored as it
    // arrived: the node's own document, byte for byte, so that what comes
    // back out is what the transport delivered.
    workflow_json: body.workflow_json ? String(body.workflow_json) : null,
    title: body.title || null,
    description: body.description || null,
    category_id: body.category_id || null,
    tag_names: body.tag_names || null,
  };
}

/**
 * @param {{db: object, uploader: import('multer').Multer}} deps
 * @returns {import('express').Router}
 */
function createIngestRouter({ db, uploader }) {
  const router = express.Router();

  // --- assets ---------------------------------------------------------------
  router.post(
    '/assets',
    apiKeyRequired(db, 'upload'),
    // The file limit is the same one the admin upload uses: an API key must
    // not be a way around the configured maximum.
    uploader.array('files', 20),
    asyncHandler(async (req, res) => {
      const tenantId = req.tenantScope.tenantId;
      const body = req.body || {};

      // A JSON body with a `url` is the "pull it for me" form; multipart with
      // files is the "here it is" form. Both land through `processUpload`.
      if ((!req.files || req.files.length === 0) && body.url) {
        let downloaded;
        try {
          downloaded = await fetchRemoteFile(String(body.url), getConfig().maxFileSize);
        } catch (error) {
          const status = error && error.status ? error.status : 502;
          return res.status(status).json({ detail: error.message });
        }
        const extras = uploadExtras(body);
        extras.node_key = await attributedNodeKey(db, req.tenantScope, extras.node_key);
        const result = await processUpload({
          db,
          storageDir: getConfig().storageDir,
          file: {
            buffer: downloaded.buffer,
            originalname: downloaded.originalname,
            mimetype: downloaded.mimetype,
            size: downloaded.buffer.length,
          },
          ownerId: req.apiKey?.user_id ?? null,
          source: 'ingest',
          tenantId,
          extra: extras,
        });
        if (!result.duplicate) {
          await auditIngest(db, req, {
            action: 'asset.created',
            resourceType: 'asset',
            resourceId: result.asset.id,
            details: { title: result.asset.title },
          });
        }
        return res
          .status(result.duplicate ? 200 : 201)
          .json({ items: [toAsset(result.asset)], count: 1 });
      }

      if (!req.files || req.files.length === 0) {
        return res.status(400).json({ detail: 'files or url required' });
      }

      const extras = uploadExtras(body);
      extras.node_key = await attributedNodeKey(db, req.tenantScope, extras.node_key);
      const items = [];
      let anyCreated = false;
      for (let index = 0; index < req.files.length; index += 1) {
        const file = req.files[index];
        const perFile = { ...extras };
        // A shared title across a batch would produce indistinguishable rows.
        if (extras.title && req.files.length > 1) {
          perFile.title = `${extras.title} (${index + 1})`;
        }
        const result = await processUpload({
          db,
          storageDir: getConfig().storageDir,
          file,
          ownerId: req.apiKey?.user_id ?? null,
          source: 'ingest',
          tenantId,
          extra: perFile,
        });
        if (!result.duplicate) {
          anyCreated = true;
          await auditIngest(db, req, {
            action: 'asset.created',
            resourceType: 'asset',
            resourceId: result.asset.id,
            details: { title: result.asset.title },
          });
        }
        items.push(toAsset(result.asset));
      }
      return res.status(anyCreated ? 201 : 200).json({ items, count: items.length });
    }),
  );

  // --- metadata -------------------------------------------------------------
  router.post(
    '/assets/:id/metadata',
    apiKeyRequired(db, 'write'),
    asyncHandler(async (req, res) => {
      const asset = await findAssetById(db, req.tenantScope, req.params.id);
      if (!asset) return res.status(404).json({ detail: 'Not found' });

      const body = req.body || {};
      const { title, description, tags, tag_names, category_id, status, metadata } = body;

      if (status !== undefined && status !== null && !INGEST_STATUSES.includes(String(status))) {
        return res.status(400).json({ detail: `Unsupported status: ${status}` });
      }

      await db
        .prepare(
          `UPDATE assets SET title = COALESCE(?, title), description = COALESCE(?, description),
             category_id = COALESCE(?, category_id), status = COALESCE(?, status),
             metadata_json = COALESCE(?, metadata_json), updated_at = NOW()
           WHERE id = ? AND tenant_id = ?`,
        )
        .run(
          title === undefined || title === null ? null : String(title),
          description === undefined || description === null ? null : String(description),
          // The category has to be one of the key's own tenant — the same
          // check the admin path makes. Writing the id straight from the
          // body let a key file an asset under a category its tenant cannot
          // even see.
          category_id === undefined || category_id === null
            ? null
            : await resolveCategoryId(db, req.tenantScope.tenantId, category_id),
          status === undefined || status === null ? null : String(status),
          // The metadata is the reason this door exists: an external system
          // comes back and says what it knows about the file it produced —
          // the workflow parameters, the prompt, the seed. That payload is
          // the metadata, and it is stored as the caller's own text.
          //
          // A caller that does not mention it leaves it alone: the field
          // that was not given keeps its value.
          metadata === undefined || metadata === null ? null : metadataText(metadata),
          asset.id,
          req.tenantScope.tenantId,
        );

      const names = tags !== undefined ? tags : tag_names;
      if (names !== undefined && names !== null) {
        const csv = Array.isArray(names) ? names.join(',') : String(names);
        // The list replaces the old one — the tags that are no longer named
        // go, and their `usage_count` moves down with them. Attaching only
        // would leave every tag the asset had ever been given still on it.
        await replaceTags(db, req.tenantScope.tenantId, asset.id, csv);
      }

      const updated = await findAssetById(db, req.tenantScope, asset.id);
      // The trail records the change — the same `asset.updated` the admin
      // path writes, with the details saying which door it came in by.
      await auditIngest(db, req, {
        action: 'asset.updated',
        resourceType: 'asset',
        resourceId: asset.id,
        details: { title: updated.title },
      });
      // An ingest that changed metadata is exactly what `asset.metadata_updated`
      // exists for; the admin path emits `asset.updated`.
      await require('../lib/assets').emitAssetEvent(db, 'asset.metadata_updated', updated);
      return res.json(toAsset(updated));
    }),
  );

  // --- nodes ----------------------------------------------------------------
  //
  // A ComfyUI installation says hello here, and keeps saying hello: the
  // registration is idempotent, so a node that announces itself on every run
  // refreshes one row instead of piling up copies of itself.
  //
  // The answer carries the address this instance is reached at, because the
  // node asked for it — that is the one thing a node cannot know on its own.
  router.post(
    '/nodes/register',
    apiKeyRequired(db, 'upload'),
    asyncHandler(async (req, res) => {
      const body = req.body || {};
      const nodeKey = String(body.node_key || '').trim();
      if (!nodeKey) return res.status(400).json({ detail: 'node_key required' });

      const node = await registerNode(db, {
        tenantId: req.tenantScope.tenantId,
        nodeKey,
        name: body.name,
        version: body.version,
        comfyuiVersion: body.comfyui_version,
        platform: body.platform,
        // The node is registered by the person whose key announced it; that
        // person's library is where its jobs land.
        userId: req.apiKey?.user_id ?? null,
      });

      // The platform's own answer wins: it is the address an operator says
      // this instance answers at. When nobody has said one, the address the
      // request arrived on is the next best thing — it is where the node just
      // reached us, so it is reachable from there.
      const settings = currentSettings();
      const platformUrl = settings.access_domain || requestOrigin(req);

      // The node is told where its files will land, so the operator can see
      // the active backend in ComfyUI without opening the console. No
      // credential is in this answer: the node uploads through this server.
      const storage = await storageSummary(db, req.tenantScope.tenantId);

      return res.json({
        node_id: node.id,
        node_key: node.node_key,
        name: node.name,
        platform_url: platformUrl,
        status: node.status,
        last_seen_at: node.last_seen_at,
        storage,
      });
    }),
  );

  // Where this tenant's uploads go, for a node that wants to show it.
  router.get(
    '/storage',
    apiKeyRequired(db, 'read'),
    asyncHandler(async (req, res) => {
      return res.json(await storageSummary(db, req.tenantScope.tenantId));
    }),
  );

  // --- comfyui --------------------------------------------------------------
  router.post(
    '/comfyui/:job_id',
    apiKeyRequired(db, 'upload'),
    // The same file limit as every other door: an API key must not be a way
    // around the configured maximum.
    uploader.array('files', 20),
    asyncHandler(async (req, res) => {
      const jobId = String(req.params.job_id || '').trim();
      if (!jobId) return res.status(400).json({ detail: 'job_id required' });

      const body = req.body || {};
      if (!req.files || req.files.length === 0) {
        return res.status(400).json({ detail: 'files required' });
      }

      // The job id in the path is the correlation — it wins over whatever the
      // body claims, so a caller cannot file one artifact under another's job.
      const extras = uploadExtras({ ...body, job_id: jobId, source_tool: 'comfyui' });
      if (!extras.title) extras.title = jobId;
      // Which node pushed it. Verified against this tenant's registrations, so
      // a caller cannot attribute its work to another machine.
      extras.node_key = await attributedNodeKey(db, req.tenantScope, extras.node_key);

      const items = [];
      let anyCreated = false;
      for (let index = 0; index < req.files.length; index += 1) {
        const perFile = { ...extras };
        if (req.files.length > 1) {
          perFile.title = `${extras.title} (${index + 1})`;
        }
        const result = await processUpload({
          db,
          storageDir: getConfig().storageDir,
          file: req.files[index],
          ownerId: req.apiKey?.user_id ?? null,
          source: 'ingest',
          tenantId: req.tenantScope.tenantId,
          extra: perFile,
        });
        if (!result.duplicate) {
          anyCreated = true;
          await auditIngest(db, req, {
            action: 'asset.created',
            resourceType: 'asset',
            resourceId: result.asset.id,
            details: { title: result.asset.title, job_id: jobId, source_tool: 'comfyui' },
          });
        }
        items.push(toAsset(result.asset));
      }
      // The JSON document is the person's workflow record, kept next to the
      // photos it produced. It is written by the same request, under the same
      // owner, so a workflow can never belong to a different account than its
      // output.
      await saveWorkflow(db, getConfig().storageDir, {
        tenantId: req.tenantScope.tenantId,
        userId: req.apiKey?.user_id ?? null,
        jobId,
        jsonText: body.workflow_json,
        name: extras.title || jobId,
      });
      return res.status(anyCreated ? 201 : 200).json({ items, count: items.length });
    }),
  );

  // --- events ---------------------------------------------------------------
  router.post(
    '/events',
    apiKeyRequired(db, 'write'),
    asyncHandler(async (req, res) => {
      const body = req.body || {};
      const event = String(body.event || '').trim();
      if (!event) return res.status(400).json({ detail: 'event required' });
      if (!/^[a-z][a-z0-9_.]{2,80}$/.test(event)) {
        return res.status(400).json({ detail: 'event must be a dotted lower-case name' });
      }

      const payload = body.payload === undefined ? null : body.payload;
      const id = nanoid();
      // The audit trail is the record: who pushed what, under which key.
      await db
        .prepare(
          'INSERT INTO audit_logs (id, tenant_id, user_id, action, resource_type, resource_id, details, ip_address) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
        )
        .run(
          id,
          req.tenantScope.tenantId,
          null,
          event,
          'ingest',
          body.resource_id ? String(body.resource_id) : null,
          payload === null ? null : JSON.stringify(payload),
          String(req.ip || ''),
        );

      // An event the vocabulary knows is also delivered to the tenant's
      // webhooks, so a receiver does not have to poll the audit log.
      const { WEBHOOK_EVENTS, dispatch } = require('../lib/webhook');
      const { endpointSubscribesTo } = require('../lib/assets');
      let delivered = 0;
      if (WEBHOOK_EVENTS.includes(event)) {
        const endpoints = await db
          .prepare(
            'SELECT id, url, secret, events, tenant_id FROM webhook_endpoints WHERE tenant_id = ? AND is_active = 1',
          )
          .all(req.tenantScope.tenantId);
        for (const endpoint of endpoints) {
          // The subscription list is the whole point of the list: an
          // endpoint that asked for `asset.created` is not handed
          // `asset.updated`. An endpoint with no list at all wants
          // everything — see `endpointSubscribesTo`.
          if (!endpointSubscribesTo(endpoint.events, event)) continue;
          delivered += 1;
          dispatch(db, endpoint, event, payload === null ? {} : payload).catch((error) => {
            console.warn('[ingest] webhook dispatch failed', {
              endpointId: endpoint.id,
              err: error.message,
            });
          });
        }
      }

      return res.status(202).json({ ok: true, id, event, webhooks: delivered });
    }),
  );

  return router;
}

module.exports = createIngestRouter;
