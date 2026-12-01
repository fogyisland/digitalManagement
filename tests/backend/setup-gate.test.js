'use strict';

/**
 * The setup gate: before setup the browser belongs on `/init`, after setup
 * `/init` is gone.
 *
 * The failure this prevents is a reader landing on a login form for an
 * installation with no administrator — a door that cannot open — and the
 * opposite one: an initialized instance offering the wizard again.
 */

const assert = require('node:assert/strict');
const { createSetupGate } = require('../../src/server/lib/setup-gate');

function fakeResponse() {
  return {
    statusCode: 200,
    headers: {},
    body: null,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(payload) {
      this.body = payload;
      return this;
    },
    redirect(code, location) {
      this.statusCode = code;
      this.headers.location = location;
      return this;
    },
  };
}

async function run(gate, pathname) {
  const req = { path: pathname };
  const res = fakeResponse();
  let called = false;
  await gate(req, res, () => {
    called = true;
  });
  return { res, called };
}

async function main() {
  const open = createSetupGate({ status: async () => ({ initialized: false }) });

  // Before setup: the wizard, its API and static assets pass.
  for (const path of ['/init', '/api/init/status', '/api/health', '/assets/index.js', '/logo-mark.webp']) {
    const { called } = await run(open, path);
    assert.equal(called, true, `${path} must be reachable before setup`);
  }

  // The landing page, the login doors and the app all go to the wizard.
  for (const path of ['/', '/login', '/platform/login', '/register', '/about', '/app', '/app/library']) {
    const { res, called } = await run(open, path);
    assert.equal(called, false, `${path} must not render before setup`);
    assert.equal(res.statusCode, 302, `${path} must redirect`);
    assert.equal(res.headers.location, '/init');
  }

  // An API call before setup is refused with a code, not redirected: a JSON
  // client cannot follow a 302 to an HTML page.
  const api = await run(open, '/api/v1/auth/tenants');
  assert.equal(api.called, false);
  assert.equal(api.res.statusCode, 409);
  assert.equal(api.res.body.code, 'NOT_INITIALIZED');

  const done = createSetupGate({ status: async () => ({ initialized: true }) });

  // After setup the wizard is gone; everything else is served.
  const wizard = await run(done, '/init');
  assert.equal(wizard.res.statusCode, 302);
  assert.equal(wizard.res.headers.location, '/login');
  for (const path of ['/login', '/app', '/api/v1/auth/tenants']) {
    const { called } = await run(done, path);
    assert.equal(called, true, `${path} must be served after setup`);
  }

  // After setup the wizard's own endpoints are closed too: a cached page must
  // not be able to re-post a step.
  const step = await run(done, '/api/init/database');
  assert.equal(step.called, false);
  assert.equal(step.res.statusCode, 404);

  // A status that cannot be read is not proof of a finished setup.
  const broken = createSetupGate({
    status: async () => {
      throw new Error('database is down');
    },
  });
  const fallback = await run(broken, '/login');
  assert.equal(fallback.res.statusCode, 302);
  assert.equal(fallback.res.headers.location, '/init');

  console.log('setup gate OK — the wizard is the only door before setup, and it closes after');
}

main().catch((error) => {
  console.error('TEST FAILED:', error && error.stack ? error.stack : error);
  process.exitCode = 1;
});
