#!/usr/bin/env node

/**
 * The build, run so it fits on a small machine.
 *
 * ## Why this exists
 *
 * `npm run build` was `tsc -b && vite build`. On a developer machine that
 * is fine. On the machine that *deploys* it — often a 1 GB VPS that is
 * also running MySQL — it is not: the frontend build peaks around 550 MB
 * of resident memory, and a machine with 1 GB to spare does not have
 * 550 MB to spare.
 *
 * So the build is split into two phases that run one after the other, in
 * **separate processes**, each with a **hard heap cap**:
 *
 *   1. `tsc -b` — the type check. Measured peak: 494 MB.
 *   2. `vite build` — the bundling. Measured peak: 554 MB.
 *
 * Running them in one shell (`tsc -b && vite build`) is the same as
 * running them in sequence — `&&` waits for the first to exit — so the
 * peak was already the larger of the two, not their sum. What the caps
 * add is the opposite of what one might expect: they make Node **garbage
 * collect harder** instead of letting the heap grow, and they make the
 * build *fail loudly and early* with a clear message rather than get
 * OOM-killed by the kernel with no explanation.
 *
 * ## What the cap does and does not do
 *
 * It caps the **JavaScript heap**, not the resident set. The build's
 * total RSS stays around 550 MB even with the heap capped at 384 MB,
 * because the module graph, esbuild's own process and the buffers
 * outside the JS heap are not part of that heap. So the cap is not a
 * promise that the build fits in 512 MB of machine memory — it is a
 * promise that the build **fails with an explanation** rather than
 * silently being killed.
 *
 * The cap is 512 MB. The bundling phase was measured to succeed at
 * 384 MB of heap and to fail at 320 MB, so 512 MB is the smallest round
 * number with real headroom over the measured floor. It is a **cap, not
 * a reservation**: Node only uses what it needs, so on a big machine the
 * build uses exactly what it used to.
 *
 * ## And when the machine cannot build at all
 *
 * The whole build peaks at 527 MB of resident memory, measured. So a
 * 512 MB box cannot build this frontend — that is a fact, not a setting.
 * The way out is to build on a bigger machine and ship the `dist/`
 * directory: the release bundle already carries it, so the server never
 * builds at all. See `scripts/release/DEPLOY.md`.
 *
 * ## Usage
 *
 *   node scripts/build.mjs                 type-check, then bundle
 *   node scripts/build.mjs --skip-types    bundle only
 *   node scripts/build.mjs --skip-bundle    type-check only
 */

import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');

/**
 * The heap cap for the bundling phase, in megabytes.
 *
 * Measured: the bundling succeeds at 384 MB of heap and fails at 320 MB.
 * 512 MB is the smallest round number with headroom over that floor.
 */
const BUNDLE_HEAP_MB = 512;

/**
 * The heap cap for the type check, in megabytes.
 *
 * Measured: the type check succeeds at 384 MB of heap and fails at
 * 256 MB, so its floor is well under the bundling phase's. 768 MB leaves
 * room for a project that grows, and the cap is not a reservation —
 * Node only uses what it needs.
 */
const TYPES_HEAP_MB = 768;

/**
 * Whether this run carries a flag.
 *
 * @param {string[]} argv the arguments after the script name
 * @param {string} flag the flag to look for
 * @returns {boolean}
 */
function hasFlag(argv, flag) {
  return argv.includes(flag);
}

/**
 * Run one phase and report how it went.
 *
 * @param {object} options
 * @param {string} options.label what the phase is called
 * @param {string} options.command the executable
 * @param {string[]} options.args its arguments
 * @param {number} options.heapMb the heap cap
 * @returns {number} the exit code
 */
function runPhase({ label, command, args, heapMb }) {
  console.log(`\n[build] ${label} (heap capped at ${heapMb} MB)`);
  const started = Date.now();
  const result = spawnSync(command, args, {
    cwd: ROOT,
    stdio: 'inherit',
    // No shell: the executable is `process.execPath` and the arguments are
    // an array, so nothing has to be re-parsed. A shell would mangle the
    // path to Node on Windows — `C:\Program Files\nodejs\node.exe` has a
    // space in it, and the shell would split it.
    shell: false,
    env: {
      ...process.env,
      // The cap is the whole point of this script: Node collects harder
      // instead of letting the heap grow, and a machine that cannot
      // satisfy it fails with this message rather than being killed.
      NODE_OPTIONS: [
        process.env.NODE_OPTIONS,
        `--max-old-space-size=${heapMb}`,
      ]
        .filter(Boolean)
        .join(' '),
    },
  });
  const seconds = ((Date.now() - started) / 1000).toFixed(1);
  if (result.error) {
    console.error(`[build] ${label} could not start: ${result.error.message}`);
    return 1;
  }
  if (result.status !== 0) {
    console.error(`[build] ${label} failed after ${seconds}s (exit ${result.status})`);
    if (result.status === 1 && heapMb) {
      console.error('[build] if the machine ran out of memory, it does not have enough');
      console.error('[build] for the frontend build. Build on a larger machine and');
      console.error('[build] ship the `dist/` directory — see docs/DEPLOY.md.');
    }
    return result.status ?? 1;
  }
  console.log(`[build] ${label} done in ${seconds}s`);
  return 0;
}

/**
 * The main flow.
 *
 * @returns {number} the exit code
 */
function main() {
  const argv = process.argv.slice(2);
  const skipTypes = hasFlag(argv, '--skip-types');
  const skipBundle = hasFlag(argv, '--skip-bundle');

  if (skipTypes && skipBundle) {
    console.error('[build] nothing to do: both phases were skipped');
    return 1;
  }

  if (!skipTypes) {
    const code = runPhase({
      label: 'type check',
      command: process.execPath,
      args: [path.join(ROOT, 'node_modules', 'typescript', 'bin', 'tsc'), '-b'],
      heapMb: TYPES_HEAP_MB,
    });
    if (code !== 0) return code;
  }

  if (!skipBundle) {
    const code = runPhase({
      label: 'frontend bundle',
      command: process.execPath,
      args: [path.join(ROOT, 'node_modules', 'vite', 'bin', 'vite.js'), 'build'],
      heapMb: BUNDLE_HEAP_MB,
    });
    if (code !== 0) return code;
  }

  console.log('\n[build] done — the frontend is in dist/');
  return 0;
}

process.exit(main());
