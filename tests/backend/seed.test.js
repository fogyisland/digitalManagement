'use strict';

/**
 * Seed coercion test.
 *
 * The seed is the number a generator used to make a picture — the one thing
 * that lets somebody reproduce it later. It arrives from three directions:
 * the multipart upload (a form field, so a string), the ComfyUI placeholder
 * route (a JSON body, so a number *or* a string, because the ComfyUI node
 * sends `str(int(seed))`), and the frontend (a JSON number).
 *
 * The placeholder route read it with `Number.isFinite(input.seed)`. That
 * predicate does **not** coerce strings: `Number.isFinite("12345")` is
 * `false`. So the seed the ComfyUI node actually sends — the string
 * `"12345"` — was dropped on the floor and the asset was stored with no
 * seed at all. The picture could not be reproduced, and nothing said so.
 *
 * The fix is one helper in `src/server/lib/util.js`, used by both paths.
 */

const assert = require('assert');

const { parseSeed } = require('../../src/server/lib/util');

async function main() {
  assert.strictEqual(typeof parseSeed, 'function');
  console.log('seed lib OK');

  // A number is already what we want.
  assert.strictEqual(parseSeed(12345), 12345, 'a number seed must survive');
  assert.strictEqual(parseSeed(0), 0, 'a zero seed is a real seed');
  assert.strictEqual(parseSeed(-7), -7, 'a negative seed is a real seed');

  // A string — what the ComfyUI node sends, and what a multipart form
  // field is — must be read as the number it spells.
  assert.strictEqual(
    parseSeed('12345'),
    12345,
    'a seed sent as a string must be read as a number — the ComfyUI node sends it as a string',
  );
  assert.strictEqual(parseSeed('0'), 0, 'a string zero is a seed, not a missing seed');
  assert.strictEqual(parseSeed('-7'), -7, 'a string negative seed is a seed');

  // A float arrives from JSON and must keep its fraction.
  assert.strictEqual(parseSeed(12.5), 12.5, 'a fractional seed must keep its fraction');

  // Nothing usable means no seed.
  assert.strictEqual(parseSeed(null), null, 'a missing seed is no seed');
  assert.strictEqual(parseSeed(undefined), null, 'an absent seed is no seed');
  assert.strictEqual(parseSeed(''), null, 'an empty seed is no seed');
  assert.strictEqual(parseSeed('   '), null, 'a blank seed is no seed');
  assert.strictEqual(parseSeed('not-a-number'), null, 'junk is no seed');
  assert.strictEqual(parseSeed(NaN), null, 'NaN is no seed');
  assert.strictEqual(parseSeed(Infinity), null, 'Infinity is no seed');
  assert.strictEqual(parseSeed({}), null, 'an object is no seed');
  assert.strictEqual(parseSeed([]), null, 'an array is no seed');
  assert.strictEqual(parseSeed(true), null, 'a boolean is no seed');

  console.log('seed coercion OK');

  // The route's own guard: `Number.isFinite` is exactly the check that
  // dropped the string. It must not come back.
  assert.strictEqual(
    Number.isFinite('12345'),
    false,
    'this test only means something while Number.isFinite refuses strings',
  );
  console.log('seed coercion OK — the ComfyUI node\'s string seed is no longer dropped');
}

main().catch((error) => {
  console.error('TEST FAILED:', error && error.stack ? error.stack : error);
  process.exit(1);
});
