'use strict';

/**
 * A malformed URL is the caller's mistake, not a server failure.
 *
 * The storage route decoded its path with `decodeURIComponent`, which throws
 * a `URIError` on a malformed percent-escape — `%ZZ`, `%`, a truncated
 * UTF-8 sequence. The throw happened *inside* the handler, with no status
 * attached to it, so the global error handler saw a 500.
 *
 * A 500 says "the server is broken". This is the caller asking for a path
 * that is not a path, and the honest answer is 400: the request was
 * malformed, nothing else was wrong, and retrying it will not help.
 *
 * The distinction matters more than it looks: a 500 on a bad URL is what a
 * scanner looks for, and it is what turns one broken link into an alert
 * that says the instance is down.
 */

const assert = require('assert');

const { decodeStoragePath } = require('../../src/server/routes/storage');

/**
 * A path that decodes cleanly.
 */
{
  const decoded = decodeStoragePath('originals/abc123.png');
  assert.strictEqual(
    decoded,
    'originals/abc123.png',
    'a well-formed path must decode to itself',
  );
  console.log('a well-formed path decodes to itself');
}

/**
 * The leading slashes are stripped: the route is mounted under `/storage`,
 * so the path the handler sees starts with a slash it must not treat as a
 * directory.
 */
{
  const decoded = decodeStoragePath('/originals/abc123.png');
  assert.strictEqual(
    decoded,
    'originals/abc123.png',
    'the leading slashes must be stripped',
  );
  console.log('the leading slashes are stripped');
}

/**
 * A percent-escape that names a character decodes to that character.
 */
{
  const decoded = decodeStoragePath('originals/%E4%B8%AD%E6%96%87.png');
  assert.strictEqual(
    decoded,
    'originals/中文.png',
    'a valid escape must decode to the character it names',
  );
  console.log('a valid escape decodes to the character it names');
}

/**
 * The malformed ones. Each must be refused with a 400 — and the refusal
 * has to *name* itself, so the caller can tell a bad path from a missing
 * file.
 */
const MALFORMED = [
  { name: 'an incomplete escape', path: 'originals/%ZZ.png' },
  { name: 'a bare percent sign', path: 'originals/100%.png' },
  { name: 'a truncated escape', path: 'originals/%E4%B8.png' },
  { name: 'a stray percent sign at the end', path: 'originals/file%' },
];

for (const testCase of MALFORMED) {
  let caught = null;
  try {
    decodeStoragePath(testCase.path);
  } catch (error) {
    caught = error;
  }
  assert.ok(caught, `${testCase.name} must be refused, not decoded`);
  assert.strictEqual(
    caught.status,
    400,
    `${testCase.name} is the caller's mistake — it must answer 400, not 500 ` +
      `(got ${caught.status}: ${caught.message})`,
  );
  assert.ok(
    !/\bURIError\b/.test(String(caught.message)),
    `${testCase.name} must be refused in plain words, not by leaking the decoder's own error`,
  );
  console.log(`${testCase.name} is refused with a 400`);
}

/**
 * The refusal is a refusal of the *path*, so it says what was wrong with it
 * rather than what went wrong internally.
 */
{
  let caught = null;
  try {
    decodeStoragePath('originals/%ZZ.png');
  } catch (error) {
    caught = error;
  }
  assert.match(
    String(caught.message),
    /path|malformed|invalid/i,
    'the refusal must say the path is malformed',
  );
  console.log('the refusal names the malformed path');
}

console.log('storage paths OK — a malformed path is a 400, not a 500');
