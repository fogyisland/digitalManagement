'use strict';

/**
 * The setup gate.
 *
 * An installation that has not finished the wizard has no usable login: no
 * administrator, no signing key. Serving the landing page or the login form in
 * that state is a dead end — the reader tries a door that cannot open. This
 * middleware keeps the browser on `/init` until setup is finished.
 *
 * Once setup is finished the door closes the other way: `/init` is no longer a
 * page anyone may enter, because the wizard's endpoints answer 404 and the page
 * would only show an empty shell.
 *
 * The status is cached briefly: it costs a database round-trip, and every
 * static asset request would otherwise pay for it.
 */

const CACHE_MS = 2000;

/** Paths that must stay reachable before setup, or the wizard cannot load. */
const ALWAYS_ALLOWED = [
  '/init',
  '/api/init',
  '/api/health',
  '/health',
  '/assets/',
  '/favicon',
  '/logo-mark',
  '/logo-full',
  '/vite.svg',
];

function startsWithAny(pathname, prefixes) {
  return prefixes.some((prefix) => pathname === prefix || pathname.startsWith(prefix));
}

/**
 * @param {{status: () => Promise<{initialized: boolean}>,
 *          onMissing?: (req: import('express').Request,
 *                      res: import('express').Response) => boolean}} deps
 * @returns {import('express').RequestHandler}
 */
function createSetupGate({ status }) {
  let cached = null;
  let cachedAt = 0;
  let inflight = null;

  async function initialized() {
    const now = Date.now();
    if (cached !== null && now - cachedAt < CACHE_MS) return cached;
    if (!inflight) {
      inflight = status()
        .then((value) => value && value.initialized === true)
        // A status that cannot be read is not proof of a finished setup: keep
        // the gate closed rather than exposing pages that cannot work.
        .catch(() => false)
        .then((value) => {
          cached = value;
          cachedAt = Date.now();
          inflight = null;
          return value;
        });
    }
    return inflight;
  }

  /**
   * Drop the cached answer. The wizard calls this after it finishes, so the
   * very next request sees the closed door instead of waiting out the cache.
   */
  function invalidate() {
    cached = null;
    cachedAt = 0;
  }

  async function setupGate(req, res, next) {
    try {
      const pathname = req.path || '/';
      const isApi = pathname.startsWith('/api/');
      const done = await initialized();

      if (!done) {
        // Before setup: only the wizard, its API and static assets.
        if (startsWithAny(pathname, ALWAYS_ALLOWED)) return next();
        if (isApi) {
          return res.status(409).json({
            detail: 'This installation has not been set up yet',
            code: 'NOT_INITIALIZED',
          });
        }
        return res.redirect(302, '/init');
      }

      // After setup: the wizard is gone, its API included. A 404 is what the
      // wizard's own gate answers, so a cached page cannot re-post a step.
      if (pathname === '/init' || pathname.startsWith('/init/')) {
        return res.redirect(302, '/login');
      }
      if (pathname.startsWith('/api/init/') && pathname !== '/api/init/status') {
        return res.status(404).json({ detail: 'Not found' });
      }
      return next();
    } catch (error) {
      return next(error);
    }
  }

  setupGate.invalidate = invalidate;
  return setupGate;
}

module.exports = { createSetupGate, ALWAYS_ALLOWED };
