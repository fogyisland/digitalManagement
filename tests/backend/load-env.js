'use strict';

/**
 * Load the repository's `.env` for a backend suite — without its wizard lock.
 *
 * ## Why this exists
 *
 * Every suite below the root calls `dotenv.config()` so it can reach the
 * database the developer configured. That file is the developer's *working*
 * instance, and a working instance has `INITIALIZED=true` in it — the marker
 * that says the setup wizard is finished and must never open again.
 *
 * So a suite that walks the wizard inherited "already set up" from a file it
 * never meant to consult, and `POST /api/init/database` answered 404 before it
 * read the body. The failure looked like a broken wizard; the wizard was
 * behaving exactly as specified. The suites were reading somebody else's
 * answer.
 *
 * ## What it does
 *
 * It loads the file, then removes the two **markers of a finished
 * installation** from the process environment:
 *
 *   - `INITIALIZED` — the explicit lock. Always removed: no suite may inherit
 *     "setup is done" from the developer's instance.
 *   - `JWT_SECRET` — removed only when `keepSecret` is false. A suite that
 *     boots a *configured* server needs a key, and `.env` is where the
 *     developer's lives; a suite that walks the wizard must not have one.
 *
 * The database credentials stay: they are what the suite is actually asking
 * for.
 *
 * @param {{keepSecret?: boolean, path?: string}} [options]
 * @returns {Record<string, string>} the parsed file
 */

const path = require('node:path');
const dotenv = require('dotenv');

const ROOT = path.join(__dirname, '..', '..');

/**
 * @param {{keepSecret?: boolean, path?: string}} [options]
 * @returns {Record<string, string>}
 */
function loadTestEnv(options = {}) {
  const keepSecret = options.keepSecret === true;
  const file = options.path || path.join(ROOT, '.env');

  const parsed = dotenv.config({ path: file }).parsed || {};

  // The lock. A test process is never "an instance that finished setup" —
  // it is a fresh schema, and the wizard is what makes it usable.
  delete process.env.INITIALIZED;

  if (!keepSecret) delete process.env.JWT_SECRET;

  return parsed;
}

module.exports = { loadTestEnv, ROOT };
