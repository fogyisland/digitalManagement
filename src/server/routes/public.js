'use strict';

/**
 * Public delivery routes — authenticated with an API key, not a user token.
 *
 * These endpoints are what an upstream generator (or any external system)
 * calls to push assets into the library or to read the catalogue back.
 *
 * Contract:
 *   GET  /delivery/assets  (x-api-key, scope "read")  -> PageResponse<Asset>
 *   POST /delivery/upload  (x-api-key, scope "upload") -> {items: Asset[], count}
 *
 * The router is mounted at `/api/public/v1`, so the paths above are relative
 * to that prefix.
 */

const express = require('express');
const { getConfig } = require('../config');
const { apiKeyRequired } = require('../lib/auth');
const { toAsset } = require('../lib/dto');
const { listAssets, processUpload } = require('../lib/assets');
const { metadataText, parseSeed } = require('../lib/util');
const { asyncHandler } = require('../lib/http');
const { writeAudit } = require('../lib/audit');

/**
 * @param {{db: object, uploader: import('multer').Multer}} deps
 * @returns {import('express').Router}
 */
function createPublicRouter({ db, uploader }) {
  const router = express.Router();

  router.get('/delivery/assets', apiKeyRequired(db, 'read'), asyncHandler(async (req, res) => {
    try {
      const { items, total, page, page_size: pageSize } = await listAssets(
        db,
        req.tenantScope,
        req.query,
      );
      return res.json({
        items: items.map(toAsset),
        total,
        page,
        page_size: pageSize,
        total_pages: Math.ceil(total / (pageSize > 0 ? pageSize : 1)),
      });
    } catch (e) {
      if (e && e.status === 400) {
        return res.status(400).json({ detail: e.message });
      }
      throw e;
    }
  }));

  router.post(
    '/delivery/upload',
    apiKeyRequired(db, 'upload'),
    uploader.array('files', 20),
    asyncHandler(async (req, res) => {
      if (!req.files || !req.files.length) {
        return res.status(400).json({ detail: 'No files' });
      }
      const body = req.body || {};
      const extra = {
        source_tool: body.source_tool || null,
        prompt: body.prompt || null,
        // The seed is read with the same parser every other door uses.
        //
        // A bare `parseInt` truncated a fractional seed ("12.5" -> 12) and
        // turned junk into a number ("12abc" -> 12), and a value that spells
        // no number at all became a `NaN` on its way to the database. The
        // picture could not be reproduced and nothing said so.
        seed: parseSeed(body.seed),
        model_name: body.model_name || null,
        job_id: body.job_id || null,
        metadata: metadataText(body.metadata),
        title: body.title || null,
        description: body.description || null,
        category_id: body.category_id || null,
        tag_names: body.tag_names || null,
      };
      const results = [];
      for (const file of req.files) {
        const result = await processUpload({
          db,
          storageDir: getConfig().storageDir,
          file,
          ownerId: req.apiKey?.user_id ?? null,
          source: 'public',
          extra,
          tenantId: req.tenantScope.tenantId,
        });
        results.push(result.asset);
      }

      // The trail. The delivery door is the door an external system uses,
      // it authenticates with an API key rather than a person, and it runs
      // unattended — so it is the door where a missing record is most
      // expensive. A tenant administrator asking "who put this asset here?"
      // used to get "nothing happened", which is a lie.
      //
      // The caller is a key, not a person. `user_id` names an integer user
      // account, so the key's id and name go into the details instead — that
      // is where a reader looks to see which integration made the change.
      const key = req.apiKey;
      await writeAudit(db, {
        tenantId: req.tenantScope ? req.tenantScope.tenantId : '*',
        userId: null,
        ip: req.ip,
        action: 'asset.created',
        resourceType: 'asset',
        resourceId: results.length === 1 ? results[0].id : null,
        details: {
          source: 'public',
          api_key: key ? key.name : null,
          api_key_id: key ? key.id : null,
          count: results.length,
          titles: results.map((asset) => asset.title).slice(0, 10),
        },
      });

      return res.status(201).json({ items: results.map(toAsset), count: results.length });
    }),
  );

  return router;
}

module.exports = createPublicRouter;
module.exports.deliverySeed = parseSeed;
