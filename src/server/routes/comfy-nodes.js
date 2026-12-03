'use strict';

/**
 * The ComfyUI nodes this tenant talks to.
 *
 * A node is a ComfyUI installation that pushes assets into this instance. It
 * announces itself when it starts working and refreshes its row every time it
 * does, so the list is a picture of the fleet rather than a log of logins.
 *
 * The route is read-only on purpose. A node is registered by the node itself,
 * through the ingest door, and the credential it uses says which tenant it
 * writes into — so there is nothing here for a person to change.
 *
 * Contract (mirrored by `frontend/src/api/comfyNodes.ts`):
 *   GET /comfy-nodes -> ComfyNode[]
 */

const express = require('express');
const { authRequired } = require('../lib/auth');
const { listNodes, pushesByNode } = require('../lib/comfy-nodes');
const { asyncHandler } = require('../lib/http');

/**
 * @param {{db: object}} deps
 * @returns {import('express').Router}
 */
function createComfyNodesRouter({ db }) {
  const router = express.Router();

  router.get(
    '/comfy-nodes',
    authRequired(db),
    asyncHandler(async (req, res) => {
      const nodes = await listNodes(db, req.tenantScope);
      return res.json(nodes);
    }),
  );

  /**
   * What each node has pushed, so the console can say more than "alive".
   *
   * A separate route rather than a field on the node list: the list is a walk
   * over the registered machines, this is a `GROUP BY` over the assets, and one
   * is cheap while the other is not. Answering both in one response would make
   * every console refresh pay for the aggregate even when nobody looks at it.
   */
  router.get(
    '/comfy-nodes/pushes',
    authRequired(db),
    asyncHandler(async (req, res) => {
      const rows = await pushesByNode(db, req.tenantScope);
      return res.json(rows);
    }),
  );

  return router;
}

module.exports = createComfyNodesRouter;
