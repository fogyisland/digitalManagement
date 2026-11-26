'use strict';

/**
 * The shutdown door.
 *
 * ## Why this door exists
 *
 * A server that is asked to stop has to release what it holds: the
 * listening socket and the database pool. Without that, the port stays in
 * the kernel's table and the next start answers `EADDRINUSE` against a
 * process the operator did not just launch.
 *
 * The door exists because of Windows. There, a signal sent to another
 * process is not delivered as a signal — `process.kill(pid, 'SIGTERM')`
 * terminates the target outright, and the target's own handlers never run.
 * So a Windows operator has no way to ask the process to release its port,
 * and the only way out is to kill it — which is exactly the thing that
 * leaves the port behind.
 *
 * This door is that way out: the process is **asked**, over a connection it
 * is itself serving, and it lets go.
 *
 * ## Who may ask
 *
 * It is the most sensitive door in the application — it stops the instance
 * for everybody — so it takes the platform administrator's token, the same
 * gate the platform settings use.
 */

const express = require('express');
const { superadminRequired } = require('../lib/auth');
const { asyncHandler } = require('../lib/http');
const { shutdown } = require('../lib/shutdown');

/**
 * @param {{db: object, getServer: () => object}} deps
 * @returns {import('express').Router}
 */
function createShutdownRouter({ db, getServer }) {
  const router = express.Router();

  router.post(
    '/',
    superadminRequired(db),
    asyncHandler(async (_req, res) => {
      // The answer goes out **before** the shutdown runs. The listener
      // closes in a moment, and a response that arrives after that would be
      // a dropped connection — which reads as "the request failed" rather
      // than "the server did what you asked".
      res.json({ status: 'stopping' });

      // The shutdown is not awaited: the response is already on its way,
      // and the process is about to close the socket this answer travels
      // on. Awaiting it here would mean the answer never leaves.
      shutdown({
        server: getServer(),
        // A getter, so the pool that gets closed is the one in use at this
        // moment. The wizard can rebind the handle onto another database,
        // and the pool the application is really using is the one that has
        // to be closed.
        pool: () => db.pool,
        signal: 'the shutdown door',
      }).catch((error) => {
        console.error(
          '[shutdown] the shutdown failed:',
          error && error.message ? error.message : error,
        );
        process.exit(1);
      });
      return undefined;
    }),
  );

  return router;
}

module.exports = createShutdownRouter;
