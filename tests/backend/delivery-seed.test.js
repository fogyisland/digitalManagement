'use strict';

/**
 * The delivery door's seed.
 *
 * The seed is the number a generator used to make a picture — the one thing
 * that lets somebody reproduce it later. Every other door that accepts a seed
 * reads it with `parseSeed` (`src/server/lib/util.js`), which is careful
 * about what a seed may spell: a string of digits is a seed, a fractional
 * number keeps its fraction, and anything that spells no number is no seed.
 *
 * The delivery door (`POST /api/public/v1/delivery/upload`) read it with a
 * bare `parseInt`. That is a different parser, and the difference is the
 * bug:
 *
 *   "12.5"   -> 12      the fraction is gone, so the seed no longer
 *                        reproduces the picture
 *   "12abc"  -> 12      junk becomes a number
 *   "abc"    -> NaN     a NaN is handed to the database driver, not a null
 *   "1e3"    -> 1       scientific notation is mangled
 *
 * The route then hands the value to `processUpload`, which parses it *again*
 * with `parseSeed`. So the corruption happens first and the careful parser
 * never gets to see the original spelling: `parseSeed(parseInt("12.5"))` is
 * `12`, because `parseInt` already threw the fraction away.
 *
 * The delivery door is the door an **external system** uses. An external
 * system holds an API key, not a user token — so this is the one door whose
 * caller is a program that was handed the same numbers the ComfyUI node
 * sends, and it is the one door that quietly corrupted them.
 */

const assert = require('assert');

const { parseSeed } = require('../../src/server/lib/util');
const publicRouter = require('../../src/server/routes/public');

/**
 * The seed the delivery door builds.
 *
 * The route's own helper is used, so this test cannot drift away from the
 * code it is testing — the failure it exists to catch is exactly the kind
 * that a hand-written copy would hide.
 *
 * @param {unknown} value
 * @returns {number|null}
 */
function deliverySeed(value) {
  return publicRouter.deliverySeed(value);
}

(async () => {
  // The seed the route must produce, for every spelling a client may use.
  //
  // The list is the one `parseSeed` already documents and already has a
  // test for (`tests/backend/seed.test.js`). The delivery door has to agree
  // with it — one door may not spell a seed differently from another.
  const spellings = [
    ['12345', 12345, 'an integer seed'],
    ['0', 0, 'a zero seed is a real seed'],
    ['-7', -7, 'a negative seed is a real seed'],
    ['12.5', 12.5, 'a fractional seed must keep its fraction'],
    ['  42  ', 42, 'a padded seed is a seed'],
    ['1e3', 1000, 'a scientific-notation seed is a number'],
  ];

  for (const [raw, expected, label] of spellings) {
    assert.strictEqual(
      deliverySeed(raw),
      expected,
      `${label}: the delivery door must read "${raw}" as ${expected}`,
    );
  }

  // Anything that spells no number is no seed — a null, not a zero and not
  // a guess.
  assert.strictEqual(deliverySeed('abc'), null, 'junk is no seed');
  assert.strictEqual(deliverySeed('12abc'), null, 'a number with letters on the end is junk');
  assert.strictEqual(deliverySeed(''), null, 'an empty seed is no seed');

  // The values `parseInt` produces that `parseSeed` never would: a NaN is
  // not a number, and it must not reach the database.
  const junk = deliverySeed('abc');
  assert.ok(
    !Number.isNaN(junk),
    'the delivery door must not hand a NaN to the database — a NaN is not a seed',
  );
  assert.strictEqual(junk, null, 'junk is no seed');

  // The fraction is the one that matters. `parseInt` throws it away, and a
  // seed that lost its fraction cannot reproduce the picture.
  assert.strictEqual(
    parseInt('12.5', 10),
    12,
    'this test only means something while parseInt truncates a fraction',
  );
  assert.strictEqual(
    parseSeed('12.5'),
    12.5,
    'the shared parser must keep the fraction — the delivery door has to use it',
  );

  console.log('the delivery seed OK — the door an external system uses keeps the seed it is given');
})().catch((error) => {
  console.error('TEST FAILED:', error && error.stack ? error.stack : error);
  process.exitCode = 1;
});
