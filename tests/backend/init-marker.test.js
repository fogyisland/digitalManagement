'use strict';

/**
 * The `INITIALIZED` marker is the lock, not a hint.
 *
 * An installation whose `.env` says `INITIALIZED=true` is finished, whatever
 * else is or is not still in the file. That is what makes the setup door close
 * for good: a later deployment that removes a key, or a database that loses its
 * administrator row, must not reopen a wizard that can repoint the instance.
 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { initStatus, initializedMarker, isInitialized } = require('../../src/server/lib/init');

function envFileWith(contents) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dam-init-marker-'));
  const file = path.join(dir, '.env');
  fs.writeFileSync(file, contents, 'utf8');
  return file;
}

async function main() {
  const marked = envFileWith('INITIALIZED=true\n');
  assert.equal(initializedMarker(marked), true, 'the marker must be read from the file');

  const unmarked = envFileWith('JWT_SECRET=abc\n');
  assert.equal(initializedMarker(unmarked), false, 'a key is not the marker');

  // Case and surrounding space do not matter; anything else is not "true".
  assert.equal(initializedMarker(envFileWith('INITIALIZED = TRUE \n')), true);
  assert.equal(initializedMarker(envFileWith('INITIALIZED=yes\n')), false);

  // The two facts the marker replaces: key and administrator. A marker on its
  // own is enough even when both are missing.
  const noDbStatus = await initStatus({ envFile: marked, db: null });
  assert.equal(noDbStatus.initialized, true, 'the marker must close the wizard on its own');

  // A database that lost its administrator does not reopen setup.
  const emptyDb = {
    prepare: () => ({ get: async () => ({ c: 0 }) }),
  };
  const lostAdmin = await initStatus({ envFile: marked, db: emptyDb });
  assert.equal(lostAdmin.initialized, true);

  // A key and an administrator are *not* the answer. They both exist while
  // the wizard is still running, which is exactly when the seed step must
  // stay reachable.
  const midSetup = envFileWith('JWT_SECRET=0123456789abcdef0123456789abcdef\n');
  const adminDb = {
    prepare: () => ({ get: async () => ({ c: 1 }) }),
  };
  assert.equal(await isInitialized({ envFile: midSetup, db: adminDb }), false);
  assert.equal(await isInitialized({ envFile: midSetup, db: emptyDb }), false);
  assert.equal(
    (await initStatus({ envFile: midSetup, db: adminDb })).initialized,
    false,
    'an administrator created mid-wizard must not close the wizard',
  );
  // Finishing writes the marker; from then on it is done.
  const finished = envFileWith('JWT_SECRET=0123456789abcdef0123456789abcdef\nINITIALIZED=true\n');
  assert.equal(await isInitialized({ envFile: finished, db: adminDb }), true);

  // --- a container deployment is set up, and its wizard must be closed -----
  //
  // `docker-compose.yml` passes `JWT_SECRET` through the **environment** and
  // ships no `.env` at all, so the wizard never runs on it. Reading only the
  // marker left such an instance reporting itself as a fresh installation
  // forever — and `POST /api/init/database` takes the host, user and schema
  // from the request body, so anyone who could reach the port could move the
  // instance onto a database they control.
  //
  // This is also the case that used to pass for the wrong reason: the old
  // suite asserted `initialized === true` here after the wizard had run in the
  // same process, which put `INITIALIZED` in `process.env`. The assertion must
  // hold with a thrown-away marker too.
  {
    const missingFile = path.join(os.tmpdir(), `no-such-env-${process.pid}-${Date.now()}`);
    const savedSecret = process.env.JWT_SECRET;
    const savedMarker = process.env.INITIALIZED;
    process.env.JWT_SECRET = 'a-container-deployment-secret';
    delete process.env.INITIALIZED;
    try {
      const container = await initStatus({ envFile: missingFile, db: adminDb });
      assert.equal(
        container.initialized,
        true,
        'a key supplied from the environment, on an instance that already has a ' +
          'platform administrator, is configured — its setup door must be closed',
      );
      assert.equal(
        await isInitialized({ envFile: missingFile, db: adminDb }),
        true,
        'the same answer has to come from isInitialized, or a caller reads the other one',
      );

      // A **brand-new** container has a supplied key and an empty database.
      // It is not set up: closing the wizard there leaves the operator with a
      // running instance and no way to make the first account.
      assert.equal(
        (await initStatus({ envFile: missingFile, db: emptyDb })).initialized,
        false,
        'a container that has no administrator yet must still be able to finish setup',
      );

      // And the wizard's own key is **not** "supplied": it is written to the
      // file and then applied to the process, so the file names it too. If
      // that counted, the wizard would close on its own seed step.
      const wizardWrote = envFileWith('JWT_SECRET=a-container-deployment-secret\n');
      assert.equal(
        (await initStatus({ envFile: wizardWrote, db: adminDb })).initialized,
        false,
        'a key the environment and the file agree on is the wizard\'s own, not a supplied one',
      );
    } finally {
      if (savedSecret === undefined) delete process.env.JWT_SECRET;
      else process.env.JWT_SECRET = savedSecret;
      if (savedMarker !== undefined) process.env.INITIALIZED = savedMarker;
    }
  }

  console.log(
    'init marker OK — the marker closes the wizard, a supplied key closes it once ' +
      'an administrator exists, and a wizard-written key never does',
  );
}

main().catch((error) => {
  console.error('TEST FAILED:', error && error.stack ? error.stack : error);
  process.exitCode = 1;
});
