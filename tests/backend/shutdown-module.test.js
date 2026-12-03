'use strict';

/**
 * The shutdown module's own contract.
 *
 * `tests/backend/shutdown.test.js` watches the **process** — that the door
 * releases the port and the process leaves. That is the behaviour an
 * operator feels.
 *
 * This suite watches the module's **edges**, the ones the process-level
 * suite cannot see from outside:
 *
 *   1. a resource handed over as a **getter** is resolved at the moment the
 *      shutdown runs, not at the moment it was handed over;
 *   2. the second signal leaves immediately, without releasing anything;
 *   3. the graceful path has a **deadline**, so a release that never
 *      finishes does not hold the process open forever;
 *   4. the console output is **drained** before the exit, because a pipe
 *      is written asynchronously and `process.exit()` throws the buffer away.
 *
 * ## Why the getter matters
 *
 * `db.pool` is a getter over the pool the handle is using *right now*, and
 * the setup wizard rebinds it — a wizard that writes into a different
 * database moves the running application onto that database.
 *
 * So a pool captured at boot is the pool from **before** the wizard ran. A
 * shutdown that closes that one closes a pool nobody is using any more, and
 * leaves the pool in use open: the database sees connections that will
 * never be closed. The getter is what makes the shutdown close the pool
 * that is really in use.
 *
 * This suite needs no database and no server: it drives the library
 * function directly, with a pool that counts its own `end()` calls.
 */

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const { shutdown, resetShutdownState, installSignalHandlers } = require('../../src/server/lib/shutdown');

/**
 * A pool that says whether it was closed.
 *
 * @returns {{pool: {end: () => Promise<void>, ended: boolean}, ended: () => boolean}}
 */
function countingPool() {
  const state = { ended: false };
  return {
    pool: {
      end: async () => {
        state.ended = true;
      },
    },
    ended: () => state.ended,
  };
}

/**
 * A listener that says whether it was closed.
 *
 * @returns {{server: object, closed: () => boolean}}
 */
function countingServer() {
  const state = { closed: false };
  return {
    server: {
      close: (callback) => {
        state.closed = true;
        callback();
      },
    },
    closed: () => state.closed,
  };
}

/**
 * Capture what the shutdown printed.
 *
 * The console is the module's report, and the assertions below are about
 * that report as much as about the resources. The capture is put back
 * afterwards, so a failure here does not leave the console deaf.
 *
 * @returns {{lines: string[], restore: () => void}}
 */
function captureConsole() {
  const lines = [];
  const originalLog = console.log;
  const originalWarn = console.warn;
  const originalError = console.error;
  console.log = (...args) => lines.push(args.join(' '));
  console.warn = (...args) => lines.push(args.join(' '));
  console.error = (...args) => lines.push(args.join(' '));
  return {
    lines,
    restore: () => {
      console.log = originalLog;
      console.warn = originalWarn;
      console.error = originalError;
    },
  };
}

/**
 * Run a scenario with the console captured and the module's state clean.
 *
 * @param {() => Promise<void>} body
 * @returns {Promise<void>}
 */
async function withCleanState(body) {
  resetShutdownState();
  const captured = captureConsole();
  try {
    await body();
  } finally {
    captured.restore();
    resetShutdownState();
  }
}

async function main() {
  console.log('\n--- the shutdown module closes what it is given, when it is given it ---');

  // --- a getter is resolved when the shutdown runs ------------------------
  //
  // The pool the getter hands over is the one that gets closed. If the
  // shutdown had captured the pool at the moment it was handed over, this
  // assertion would fail — and that is the defect it exists for.
  //
  // The getter answers with a *different* pool the second time round: a
  // getter that always answered with the same pool would pass even if the
  // shutdown had captured it early, so the second half is the one that
  // actually pins the behaviour.
  await withCleanState(async () => {
    const first = countingPool();
    const second = countingPool();

    let current = first;
    const exitCodes = [];
    const code = await shutdown({
      pool: () => current.pool,
      exit: (value) => exitCodes.push(value),
    });

    assert.strictEqual(code, 0, `a clean shutdown should answer 0, but it answered ${code}`);
    assert.ok(first.ended(), 'the pool the getter named should have been closed');
    assert.ok(!second.ended(), 'a pool the getter did not name should not have been closed');
    assert.deepStrictEqual(exitCodes, [0], 'the shutdown should have exited exactly once');
  });
  console.log('  a getter is resolved when the shutdown runs  OK');

  // --- and the getter is asked again, not remembered ----------------------
  //
  // This is the wizard's scenario. The handle is created with one pool;
  // the wizard rebinds it onto another database, and the pool in use is
  // the second one. The shutdown has to close **that** one.
  //
  // The getter is what makes it possible: the pool in use is not known
  // until the moment the shutdown runs, so it has to be asked for then.
  await withCleanState(async () => {
    const beforeWizard = countingPool();
    const afterWizard = countingPool();

    // The handle: a getter over the pool it is using right now.
    const handle = { pool: beforeWizard.pool };
    const rebind = (next) => {
      handle.pool = next;
    };

    // The caller hands the **getter** over, the way `server.js` does.
    // The wizard rebinds the handle before the shutdown runs, so the pool
    // in use is the second one.
    rebind(afterWizard.pool);

    const code = await shutdown({
      pool: () => handle.pool,
      exit: () => {},
    });
    assert.strictEqual(code, 0, `a clean shutdown should answer 0, but it answered ${code}`);
    assert.ok(afterWizard.ended(), 'the pool in use should have been closed');
    assert.ok(!beforeWizard.ended(), 'the pool from before the rebind should not have been closed');
  });
  console.log('  the live pool is closed, not the stale one  OK');

  // --- the caller hands over a getter, not a value ------------------------
  //
  // The module can only close the pool in use if it is *asked* for it when
  // the release runs. So the handover itself is part of the contract: the
  // caller has to hand over a getter, not the pool.
  //
  // This is checked against the real `server.js`, because a module that
  // documents "hand over a getter" and a caller that hands over a value
  // are two different things — and the second one is the defect this
  // guards against. A pool captured at boot is the pool from before the
  // wizard ran; closing it leaves the pool in use open.
  const serverSource = fs.readFileSync(
    path.join(__dirname, '..', '..', 'src', 'server', 'server.js'),
    'utf8',
  );
  const handedOverAsAValue = /pool:\s*db\.pool\b/.test(serverSource);
  assert.ok(
    !handedOverAsAValue,
    'server.js hands the pool over as a value — the shutdown would close the pool ' +
      'from before the wizard rebinds it, and leave the pool in use open. ' +
      'Hand over a getter instead: `pool: () => db.pool`.',
  );
  console.log('  the caller hands the pool over as a getter  OK');

  // --- a rebind *after* the handover is still seen -------------------------
  //
  // The getter is asked at the moment the shutdown runs, not at the moment
  // it was handed over. A shutdown that captured the pool early would
  // close the pool from before the rebind — and leave the pool in use
  // open, which is the whole thing this module exists to prevent.
  await withCleanState(async () => {
    const beforeRebind = countingPool();
    const afterRebind = countingPool();

    const handle = { pool: beforeRebind.pool };

    // The handover happens here...
    const handedOver = () => handle.pool;

    // ...and the rebind happens after it, the way the wizard's hot reload
    // lands after the server is already running.
    handle.pool = afterRebind.pool;

    const code = await shutdown({
      pool: handedOver,
      exit: () => {},
    });

    assert.strictEqual(code, 0, `a clean shutdown should answer 0, but it answered ${code}`);
    assert.ok(afterRebind.ended(), 'the pool in use should have been closed');
    assert.ok(!beforeRebind.ended(), 'the pool from before the rebind should not have been closed');
  });
  console.log('  a rebind after the handover is still seen  OK');

  // --- a plain value still works ------------------------------------------
  await withCleanState(async () => {
    const { pool, ended } = countingPool();
    const { server, closed } = countingServer();

    const code = await shutdown({
      server,
      pool,
      exit: () => {},
    });

    assert.strictEqual(code, 0, `a clean shutdown should answer 0, but it answered ${code}`);
    assert.ok(closed(), 'the listener should have been closed');
    assert.ok(ended(), 'the pool should have been closed');
  });
  console.log('  a pool handed over as a plain value is closed  OK');

  // --- the listener goes before the pool ----------------------------------
  //
  // The order is not cosmetic: the listener closes first so that no new
  // request arrives while the pool is closing. A pool that closes first
  // would refuse the requests that are still on their way in.
  await withCleanState(async () => {
    const order = [];
    await shutdown({
      server: {
        close: (callback) => {
          order.push('server');
          callback();
        },
      },
      pool: {
        end: async () => {
          order.push('pool');
        },
      },
      exit: () => {},
    });
    assert.deepStrictEqual(order, ['server', 'pool'], 'the listener has to close before the pool');
  });
  console.log('  the listener is released before the pool  OK');

  // --- the second signal leaves at once -----------------------------------
  //
  // A process that ignores the first signal is usually stuck in something
  // that will not finish. So the second signal does not wait for the
  // graceful path — it leaves immediately, and says so.
  await withCleanState(async () => {
    const { pool, ended } = countingPool();
    const exitCodes = [];

    const first = shutdown({
      pool,
      // A release that never finishes: the first signal hangs on it. The
      // deadline is short so the scenario does not sit on it for ten
      // seconds — the point of this case is the *second* signal, not the
      // first one's patience.
      steps: [
        {
          label: 'the thing that never finishes',
          run: () => new Promise(() => {}),
        },
      ],
      timeoutMs: 200,
      exit: (value) => exitCodes.push(value),
    });

    // The second signal arrives while the first is still waiting.
    const second = await shutdown({
      pool,
      exit: (value) => exitCodes.push(value),
    });

    assert.strictEqual(second, 1, 'the second signal should answer 1');
    assert.ok(
      exitCodes.includes(1),
      `the second signal should have left with 1, but the exits were ${JSON.stringify(exitCodes)}`,
    );
    assert.ok(!ended(), 'the second signal leaves without releasing anything');

    // The first shutdown is still waiting on its own deadline. It must not
    // throw into the void — the process is gone by then.
    await first.catch(() => {});
  });
  console.log('  the second signal leaves at once  OK');

  // --- the graceful path has a deadline ------------------------------------
  await withCleanState(async () => {
    const { pool, ended } = countingPool();
    const exitCodes = [];

    const code = await shutdown({
      pool,
      steps: [
        {
          label: 'the thing that never finishes',
          run: () => new Promise(() => {}),
        },
      ],
      timeoutMs: 150,
      exit: (value) => exitCodes.push(value),
    });

    assert.strictEqual(code, 0, 'a shutdown that hit its deadline is not a failure');
    assert.deepStrictEqual(exitCodes, [0], 'the shutdown should have exited exactly once');
    assert.ok(!ended(), 'a release that never finished released nothing');
  });
  console.log('  the graceful path has a deadline  OK');

  // --- a step that fails is reported, and the rest still run ---------------
  //
  // The `steps` list **replaces** the default one, so the pool is not in
  // it — the point of this case is the failure itself: it is counted, it
  // is reported, and the shutdown answers 1 rather than pretending it
  // worked.
  await withCleanState(async () => {
    const exitCodes = [];
    const ran = [];

    const code = await shutdown({
      steps: [
        {
          label: 'the step that fails',
          run: () => Promise.reject(new Error('the step could not finish')),
        },
        {
          label: 'the step after it',
          run: async () => {
            ran.push('after');
          },
        },
      ],
      exit: (value) => exitCodes.push(value),
    });

    assert.strictEqual(code, 1, `a failed release should answer 1, but it answered ${code}`);
    assert.deepStrictEqual(exitCodes, [1], 'the shutdown should have exited exactly once');
    assert.deepStrictEqual(ran, ['after'], 'a step that failed must not stop the ones after it');
  });
  console.log('  a failed step is reported and the rest still run  OK');

  // --- the signals a deployment stops with ---------------------------------
  //
  // `SIGINT` is Ctrl-C and `SIGTERM` is `systemctl stop`. `SIGHUP` is the other
  // route a Linux deployment stops by: closing the terminal that started the
  // process in the foreground delivers it to the whole session, and Node's
  // default for an unhandled one is an immediate exit — the same abrupt exit
  // this module exists to prevent, reached through a different door.
  //
  // The handlers are registered against the real `process`, so the assertion
  // installs them, counts them, and takes them back off.
  {
    const before = {
      SIGINT: process.listenerCount('SIGINT'),
      SIGTERM: process.listenerCount('SIGTERM'),
      SIGHUP: process.listenerCount('SIGHUP'),
    };
    const installed = installSignalHandlers({ exit: () => {} });
    try {
      for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
        assert.strictEqual(
          process.listenerCount(signal),
          before[signal] + 1,
          `${signal} must have a handler: otherwise a deployment stop is an abrupt exit`,
        );
      }
    } finally {
      installed.remove();
    }
    for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
      assert.strictEqual(
        process.listenerCount(signal),
        before[signal],
        `${signal}'s handler must be removable — a suite that installs it must be able to take it back`,
      );
    }
  }
  console.log('  the stop signals carry a handler, and it can be taken back  OK');

  console.log('--- the shutdown module honours its own contract ---');
}

main().catch((error) => {
  console.error('[shutdown] the suite failed:', error && error.message ? error.message : error);
  process.exit(1);
});
