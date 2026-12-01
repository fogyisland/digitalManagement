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

  console.log('init marker OK — INITIALIZED=true is the lock, and it outranks every derived check');
}

main().catch((error) => {
  console.error('TEST FAILED:', error && error.stack ? error.stack : error);
  process.exitCode = 1;
});
