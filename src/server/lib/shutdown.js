'use strict';

/**
 * The graceful shutdown.
 *
 * ## Why this exists
 *
 * A server that is killed rather than asked to stop leaves the machine in a
 * state that looks like a bug:
 *
 *   - the listening socket stays in the kernel's table, so the port answers
 *     `EADDRINUSE` to the next start, and the operator cannot tell that the
 *     process holding it is not the one they just launched;
 *   - the MySQL pool keeps its sockets open until the OS reaps them, so the
 *     database sees connections that will never be closed;
 *   - a request that was half-written is lost without a word.
 *
 * ## What "asked to stop" means
 *
 * `SIGINT` is Ctrl-C. `SIGTERM` is what a service manager (systemd, Docker,
 * the Windows service control manager) sends. Both mean the same thing here:
 * stop accepting new work, finish what is in flight, release the resources,
 * exit.
 *
 * ## The second signal
 *
 * A process that ignores the first signal is usually stuck in something that
 * will not finish. So the second signal does not wait for the graceful path —
 * it leaves immediately, and says so. An operator who has to press Ctrl-C
 * twice has learned that Ctrl-C does not work, and that is worth saying out
 * loud rather than hanging silently.
 *
 * ## The timer
 *
 * The graceful path has a deadline. Without one, a connection that never
 * closes would hold the process open forever — which is the same problem
 * this module exists to solve, one level down.
 */

const DEFAULT_TIMEOUT_MS = 10000;

/**
 * Whether the process is already shutting down.
 *
 * The second signal has to be able to tell "still shutting down" from
 * "shutting down for the first time", and the flag is what tells them apart.
 */
let shuttingDown = false;

/**
 * The resources to release, in the order they have to go.
 *
 * The order matters: the listener goes first so no new request arrives,
 * then the pool closes so the connections that are still open are told.
 */
const DEFAULT_STEPS = [
  {
    label: 'the HTTP listener',
    run: (context) => {
      const server = context.server;
      if (!server) return Promise.resolve();
      return new Promise((resolve) => {
        // `close` waits for the requests that are in flight to finish. It
        // calls back with an error when the server was not listening — that
        // is not a failure worth reporting, so it is swallowed here.
        server.close(() => resolve());
      });
    },
  },
  {
    label: 'the database pool',
    run: (context) => {
      const pool = context.pool;
      if (!pool || typeof pool.end !== 'function') return Promise.resolve();
      return pool.end();
    },
  },
];

/**
 * Resolve a resource that may be handed over as a value or as a getter.
 *
 * The database pool is the reason this exists. `db.pool` is a **getter**
 * over the pool the handle is currently using, and the setup wizard
 * rebinds it: a wizard that writes into a different database moves the
 * running application onto that database, and the old pool is left for the
 * caller to close.
 *
 * So a pool captured at boot is the pool from *before* the wizard ran.
 * Closing that one leaves the pool the application is actually using open
 * — the connections stay, and the database sees them linger. The getter
 * is what makes the shutdown close the pool that is really in use.
 *
 * A plain value is still accepted: a server and a pool that never move do
 * not need a getter, and the test suite hands over plain objects.
 *
 * @param {object|(() => object)|undefined} resource
 * @returns {object|undefined}
 */
function resolveResource(resource) {
  if (typeof resource === 'function') {
    const resolved = resource();
    return resolved === null || resolved === undefined ? undefined : resolved;
  }
  return resource;
}

/**
 * Stop the process, and say what is happening while it happens.
 *
 * ## The three ways in
 *
 *   - a **signal** (`SIGINT` from Ctrl-C, `SIGTERM` from a service manager).
 *     This is how a server on Linux or macOS is asked to stop.
 *   - the **shutdown endpoint**, called over HTTP. This is the way that
 *     works on Windows, where a signal sent to another process is not
 *     delivered as a signal at all — `process.kill(pid, 'SIGTERM')` on
 *     Windows terminates the target outright, and the target's own handlers
 *     never run. A Windows operator therefore has no way to ask the process
 *     to release its port, and the next start fails with `EADDRINUSE`
 *     against a process they did not just launch.
 *   - a **direct call**, for the test suite and for anything that embeds
 *     this module.
 *
 * All three end in the same place: the listener closes, the pool closes,
 * the process leaves.
 *
 * @param {object} [options]
 * @param {import('http').Server|(() => import('http').Server)} [options.server]
 *   the HTTP listener, or a getter that answers for it
 * @param {{end: () => Promise<void>}|(() => {end: () => Promise<void>})} [options.pool]
 *   the database pool, or a getter that answers for it
 * @param {Array<{label: string, run: (context: object) => Promise<void>}>} [options.steps]
 * @param {number} [options.timeoutMs] the deadline for the graceful path
 * @param {string} [options.signal] what triggered the stop, for the log
 * @param {(code: number) => void} [options.exit] how to leave — `process.exit`
 * @returns {Promise<number>} the exit code
 */
async function shutdown(options = {}) {
  const {
    server,
    pool,
    steps = DEFAULT_STEPS,
    timeoutMs = DEFAULT_TIMEOUT_MS,
    signal = 'SIGTERM',
    exit = (code) => process.exit(code),
  } = options;

  if (shuttingDown) {
    // The second signal: the operator has asked twice. Waiting any longer
    // only makes it look like the process is stuck.
    console.warn(`[shutdown] ${signal} again — leaving now, without releasing the resources.`);
    // The line is written first and the exit happens after the write lands:
    // a pipe is asynchronous, and an exit would throw the line away.
    //
    // The drain is **awaited**, so this call returns when the exit has
    // happened. The graceful path does the same, and a caller that awaits
    // one shutdown has to be able to await the other: a caller that got
    // back before the process left could not tell the difference between
    // "it is stopping" and "it has stopped".
    await drainOutput();
    exit(1);
    return 1;
  }
  shuttingDown = true;

  console.log(`[shutdown] ${signal} received — stopping.`);
  const startedAt = Date.now();

  // The resources are resolved **here**, not where they were handed over.
  // The pool is a getter over the pool the application is using right now,
  // and the wizard rebinds it — a pool captured at boot is the pool from
  // before the wizard ran, and closing that one leaves the pool in use
  // open.
  const context = { server: resolveResource(server), pool: resolveResource(pool) };
  let failed = 0;

  // The deadline. Without one, a connection that never closes would hold
  // the process open forever — which is the same problem this module
  // exists to solve, one level down.
  //
  // The timer is **not** unref'd, and that matters more than it looks. An
  // unref'd timer does not keep the event loop alive, so once the last
  // request finished there would be nothing left to wait for: the process
  // would exit while the shutdown was still running, and the pool would
  // never be closed. The deadline is what the shutdown waits for when
  // everything else is stuck, so it has to be the thing that keeps the
  // process alive until it fires.
  //
  // It is cleared as soon as the steps are done, so once the shutdown has
  // finished it holds nothing open.
  let deadlineTimer = null;
  const deadline = new Promise((resolve) => {
    deadlineTimer = setTimeout(() => {
      console.warn(
        `[shutdown] the release did not finish within ${timeoutMs} ms — leaving anyway.`,
      );
      resolve('timeout');
    }, timeoutMs);
  });

  const release = (async () => {
    for (const step of steps) {
      try {
        await step.run(context);
        console.log(`[shutdown] ${step.label}: released.`);
      } catch (error) {
        failed += 1;
        console.warn(
          `[shutdown] ${step.label}: not released — ${error && error.message ? error.message : error}`,
        );
      }
    }
    return 'done';
  })();

  await Promise.race([release, deadline]);

  // The deadline has done its job — or the release finished first. Either
  // way the timer is cleared, so a shutdown that finished does not hold
  // the process open for the rest of the timeout.
  if (deadlineTimer !== null) {
    clearTimeout(deadlineTimer);
    deadlineTimer = null;
  }

  const elapsed = Date.now() - startedAt;
  console.log(`[shutdown] done in ${elapsed} ms.`);
  await drainOutput();
  exit(failed > 0 ? 1 : 0);
  return failed > 0 ? 1 : 0;
}

/**
 * Wait for the console output to reach the pipe.
 *
 * ## Why this is needed
 *
 * Node writes to a **pipe** asynchronously — and a background server's
 * output is a pipe, not a terminal. `process.exit()` does not wait for
 * that write. So the last lines the shutdown printed — the ones that say
 * the port was released and the pool was closed — are thrown away, and the
 * operator sees a process that left without saying anything.
 *
 * The lines are written first and the exit happens after, so what is left
 * is to wait for the write to land. `write()`'s callback is that signal:
 * it fires when the chunk has been handed to the operating system.
 *
 * A terminal is synchronous, so there is nothing to wait for there — the
 * guard below skips the wait entirely rather than adding a millisecond to
 * every shutdown.
 *
 * @param {number} [timeoutMs] how long to wait for the output
 * @returns {Promise<void>}
 */
function drainOutput(timeoutMs = 1000) {
  const streams = [process.stdout, process.stderr].filter(
    (stream) => stream && !stream.isTTY && typeof stream.write === 'function',
  );
  if (streams.length === 0) return Promise.resolve();

  return Promise.all(
    streams.map(
      (stream) =>
        new Promise((resolve) => {
          const timer = setTimeout(resolve, timeoutMs);
          timer.unref();
          try {
            stream.write('', () => {
              clearTimeout(timer);
              resolve();
            });
          } catch {
            // The stream is already gone — there is nothing left to drain.
            clearTimeout(timer);
            resolve();
          }
        }),
    ),
  ).then(() => undefined);
}

/**
 * Install the handlers for the stop signals.
 *
 * The handler is registered once per signal and does nothing until the
 * signal arrives.
 *
 * The handle it returns takes the handlers back off the process. The
 * server never calls it: the shutdown ends the process, and a process
 * that is ending has no listeners to leak. It is there for the case where
 * the handlers are installed in a process that has to keep running — a
 * test that starts and stops a server several times in one process, say.
 *
 * @param {object} [options] the same options `shutdown` takes
 * @returns {{remove: () => void}} a handle that takes the handlers back off
 */
function installSignalHandlers(options = {}) {
  // `SIGHUP` is in the list because of how a Linux deployment is stopped.
  //
  // `SIGINT` is Ctrl-C and `SIGTERM` is what `systemctl stop` sends. `SIGHUP`
  // arrives from the other direction: closing the terminal that started a
  // foreground process delivers it to the whole session — `nohup` is the way
  // people work around it. Without a handler left open, Node's default for
  // an unhandled `SIGHUP` is to exit at once: the listening socket is never
  // closed, the MySQL pool keeps its connections, and a request in flight is
  // lost. That is the same abrupt exit this module was written to stop for
  // `SIGTERM`, reached through a different door.
  //
  // Node ignores `SIGHUP` on Windows, so registering it there costs nothing.
  const signals = ['SIGINT', 'SIGTERM', 'SIGHUP'];
  const handlers = new Map();

  for (const signal of signals) {
    const handler = () => {
      // The promise is deliberately not awaited: the handler cannot be
      // `async` in a way that would make Node wait for it, and the exit
      // inside `shutdown` is what ends the process.
      shutdown({ ...options, signal }).catch((error) => {
        console.error('[shutdown] the shutdown itself failed:', error && error.message ? error.message : error);
        process.exit(1);
      });
    };
    handlers.set(signal, handler);
    process.on(signal, handler);
  }

  return {
    remove: () => {
      for (const [signal, handler] of handlers) {
        process.removeListener(signal, handler);
      }
    },
  };
}

/**
 * Reset the module's state.
 *
 * The module remembers that a shutdown has already run, so that a second
 * signal leaves at once instead of starting the graceful path again. That
 * memory is right for a process — the process is on its way out — and
 * wrong for a test that drives the module several times in one process.
 *
 * So this exists for the caller that keeps the process alive: the test
 * suite, which runs the shutdown again and again against the same module.
 *
 * @returns {void}
 */
function resetShutdownState() {
  shuttingDown = false;
}

module.exports = {
  shutdown,
  installSignalHandlers,
  resetShutdownState,
  DEFAULT_TIMEOUT_MS,
};
