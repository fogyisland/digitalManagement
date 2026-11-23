'use strict';

/**
 * The periodic sweeps that keep the instance from filling up on its own.
 *
 * Two things grow without a caller: the upload sessions that were never
 * completed (their chunks stay on disk) and the request log (one row per
 * API call). Both are swept at boot and then every so often, and a sweep
 * that fails must not take the boot down with it — the instance is still
 * serving; it is only doing housekeeping less well.
 *
 * They are the same shape, so they are one function.
 */

/**
 * Run a sweep at boot and then on a timer.
 *
 * The timer must not hold the process open on its own, so it is unref'd
 * where the runtime allows it.
 *
 * @param {object} options
 * @param {string} options.label the name the warnings are logged under
 * @param {() => Promise<void>} options.sweep what to run
 * @param {number} options.intervalMs how often to run it
 * @returns {Promise<void>} resolves once the first sweep has finished
 */
async function startSweep({ label, sweep, intervalMs }) {
  const run = async () => {
    try {
      await sweep();
    } catch (error) {
      console.warn(`[${label}] the sweep failed:`, error && error.message ? error.message : error);
    }
  };
  await run();
  const timer = setInterval(run, intervalMs);
  // The timer must not hold the process open on its own.
  if (typeof timer.unref === 'function') timer.unref();
}

module.exports = {
  startSweep,
};
