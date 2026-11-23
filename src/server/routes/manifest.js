'use strict';

/**
 * The manifest index.
 *
 * The manifest is the library's own listing — the JSON index an external
 * tool reads to learn what the DAM holds. It used to be a static file under
 * the storage root (`storage/manifests/index.json`), served by the static
 * mount, which meant anybody who could name the file could read a listing
 * of every tenant's assets: their titles, their prompts, their seeds, their
 * file names.
 *
 * It is served here instead, to an authenticated caller, and it carries the
 * caller's own tenant only. The file on disk is still written on boot — it
 * is the index the storage layer maintains, and the local tools read it —
 * but the HTTP surface that exposes it is this route.
 *
 * Contract:
 *   GET /manifest -> {version, updated_at, count, total, page, page_size, assets[]}
 *
 * The listing is paged. It used to answer with the whole library in one
 * response — one query, one array, one JSON document — which on a large
 * library is a request the process cannot answer: the body is built in
 * memory, and the heap gives out before the caller sees a byte. The page
 * size is clamped the way every other listing clamps it, so a caller cannot
 * ask for everything at once.
 */

const express = require('express');
const { authRequiredOrApiKey } = require('../lib/auth');
const { isAllTenants } = require('../lib/tenant');
const { safeParse, parsePositiveInt } = require('../lib/util');
const { asyncHandler } = require('../lib/http');

/** The largest page the manifest will answer with. */
const MAX_PAGE_SIZE = 200;

/**
 * @param {{db: object}} deps
 * @returns {import('express').Router}
 */
function createManifestRouter({ db }) {
  const router = express.Router();

  router.get('/manifest', authRequiredOrApiKey(db), asyncHandler(async (req, res) => {
    const scope = req.tenantScope;
    const page = parsePositiveInt(req.query.page, 1, 100000);
    const pageSize = parsePositiveInt(req.query.page_size, 20, MAX_PAGE_SIZE);
    const offset = (page - 1) * pageSize;
    // The listing is the caller's tenant's. A platform administrator's scope
    // covers every tenant — unless they named one in `X-Tenant`, which
    // narrows the scope to it. The question is therefore "how far does this
    // scope reach", not "who is the caller".
    const allTenants = isAllTenants(scope);

    // The condition is assembled from literal fragments, so the tenant slice
    // stays auditable: the guard can read that `tenant_id` is the first
    // condition and that no later fragment widens it with an `OR`.
    const where = [];
    const params = [];
    if (allTenants) {
      where.push("tenant_id IS NOT NULL");
    } else {
      where.push('tenant_id = ?');
      params.push(scope.tenantId);
    }
    where.push("status != 'deleted'");
    const whereSql = `WHERE ${where.join(' AND ')}`;

    const countRow = await db
      .prepare(`SELECT COUNT(*) AS c FROM assets ${whereSql} -- tenant`)
      .get(...params);
    const total = Number(countRow.c);

    const rows = await db
      .prepare(
        `SELECT id, tenant_id, title, asset_type, file_size, original_name, mime_type,
                width, height, duration, source_tool, prompt, seed, model_name,
                job_id, metadata_json, storage_path, thumbnail_path, created_at,
                updated_at, status
           FROM assets
          ${whereSql}
          ORDER BY created_at DESC
          LIMIT ? OFFSET ? -- tenant`,
      )
      .all(...params, pageSize, offset);
    return res.json({
      version: 1,
      updated_at: new Date().toISOString(),
      count: rows.length,
      total,
      page,
      page_size: pageSize,
      assets: rows.map((row) => ({
        id: row.id,
        tenant_id: row.tenant_id,
        title: row.title,
        asset_type: row.asset_type,
        file_size: row.file_size,
        original_name: row.original_name,
        mime_type: row.mime_type,
        width: row.width,
        height: row.height,
        duration: row.duration,
        source_tool: row.source_tool,
        prompt: row.prompt,
        seed: row.seed,
        model_name: row.model_name,
        job_id: row.job_id,
        metadata: row.metadata_json ? safeParse(row.metadata_json) : null,
        status: row.status,
        original_path: row.storage_path,
        thumbnail_path: row.thumbnail_path || null,
        created_at: row.created_at,
        updated_at: row.updated_at,
      })),
    });
  }));

  return router;
}

module.exports = createManifestRouter;
