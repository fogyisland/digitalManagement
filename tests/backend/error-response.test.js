'use strict';

/**
 * A failed request must not publish the shape of the schema.
 *
 * The global error handler answered with `err.message` for every failure.
 * For the errors the application raises on purpose that is right — they
 * name themselves (`TENANT_REQUIRED`, `NO_SUCH_TENANT`), and a caller that
 * has to branch on the reason cannot read a reason out of a sentence.
 *
 * For the errors nobody planned for it is a disclosure. A database error's
 * message is the driver's own text, and it names the schema, the table and
 * the column:
 *
 *   - `Table 'digital_management.users' doesn't exist`
 *   - `Unknown column 'password_hash' in 'field list'`
 *
 * Anyone who can trigger one of those gets the schema for free. The API has
 * no reason to publish that, and it publishes it to whoever asks.
 *
 * The facts about the driver's messages were established by a probe against
 * the real database — this file quotes what the driver actually says.
 */

const assert = require('assert');

const {
  errorBody,
  isPublishableError,
  isCallerFault,
  databaseErrorBody,
} = require('../../src/server/lib/error-response');

/**
 * The refusals the application raises on purpose keep their message.
 */
{
  const error = Object.assign(new Error('A platform administrator must name the tenant to write into (X-Tenant)'), {
    status: 400,
    code: 'TENANT_REQUIRED',
  });
  assert.ok(isPublishableError(error), 'a refusal the application raised is publishable');
  const body = errorBody(error);
  assert.strictEqual(
    body.detail,
    'A platform administrator must name the tenant to write into (X-Tenant)',
    'the caller has to read why it was refused',
  );
  assert.strictEqual(body.code, 'TENANT_REQUIRED', 'the refusal keeps the name it branches on');
  console.log('a refusal the application raised keeps its message and its code');
}

/**
 * The refusals without a code still keep their message.
 */
{
  const error = Object.assign(new Error('Unsupported role: administrator'), { status: 400 });
  const body = errorBody(error);
  assert.strictEqual(body.detail, 'Unsupported role: administrator', 'the refusal is the answer');
  assert.strictEqual(body.code, undefined, 'a refusal without a code does not invent one');
  console.log('a refusal without a code keeps its message');
}

/**
 * The database errors. These are the driver's messages, quoted exactly as
 * the driver said them.
 */
const DATABASE_ERRORS = [
  {
    name: 'a missing table',
    error: Object.assign(
      new Error("Table 'digital_management.no_such_table_here' doesn't exist"),
      { code: 'ER_NO_SUCH_TABLE' },
    ),
    secret: 'digital_management',
  },
  {
    name: 'a missing column',
    error: Object.assign(new Error("Unknown column 'password_hash' in 'field list'"), {
      code: 'ER_BAD_FIELD_ERROR',
    }),
    secret: 'password_hash',
  },
];

for (const testCase of DATABASE_ERRORS) {
  // A driver error carries no status — it is the unhandled kind.
  assert.ok(
    !isPublishableError(testCase.error),
    `${testCase.name} is not a refusal the application raised`,
  );
  const body = errorBody(testCase.error);
  assert.strictEqual(
    body.detail,
    'Internal error',
    `${testCase.name} must not publish the driver's message`,
  );
  assert.ok(
    !JSON.stringify(body).includes(testCase.secret),
    `${testCase.name} must not leak "${testCase.secret}" to the caller: ${JSON.stringify(body)}`,
  );
  assert.ok(
    !body.code,
    `${testCase.name} must not publish the driver's error code either`,
  );
  console.log(`${testCase.name} is answered with a plain refusal`);
}

/**
 * A 5xx that the application raised on purpose still does not publish its
 * message — a caller cannot act on it, and its text is usually internals.
 */
{
  const error = Object.assign(new Error('the storage root is not writable'), { status: 500 });
  const body = errorBody(error);
  assert.strictEqual(body.detail, 'Internal error', 'a 5xx does not publish its message');
  console.log('a 5xx does not publish its message');
}

/**
 * An error with no status at all — the unhandled kind.
 */
{
  const body = errorBody(new Error('something nobody planned for'));
  assert.strictEqual(body.detail, 'Internal error', 'an unhandled error does not publish its message');
  console.log('an unhandled error does not publish its message');
}

/**
 * A non-error — a thrown string, a thrown null. The handler has to survive
 * it.
 */
{
  assert.strictEqual(errorBody('a thrown string').detail, 'Internal error', 'a thrown string');
  assert.strictEqual(errorBody(null).detail, 'Internal error', 'a thrown null');
  assert.strictEqual(errorBody(undefined).detail, 'Internal error', 'a thrown undefined');
  console.log('a thrown non-error is still answered with a plain refusal');
}

console.log('error responses OK — a failure publishes a refusal, not the internals');

/**
 * A duplicate key is the caller's mistake, and the message is the answer.
 *
 * The routes catch an insert failure and answer 400. For a duplicate that
 * is right — "the slug is taken" is exactly what the caller needs to hear.
 *
 * The test is the driver's **code**, never its message: a message is prose,
 * and prose is what leaks the schema.
 */
{
  const duplicate = Object.assign(new Error("Duplicate entry 'taken' for key 'categories.slug'"), {
    code: 'ER_DUP_ENTRY',
  });
  assert.ok(isCallerFault(duplicate), 'a duplicate key is the caller\'s mistake');
  const body = databaseErrorBody(duplicate);
  // The driver's sentence names the **index** (`categories.slug`), which is
  // schema detail, not an answer a person can act on. What the caller gets is a
  // sentence about the value: "这个值已经被占用". The refusal still carries a
  // code the client can branch on, and it is a stable one rather than the
  // driver's own — `DUPLICATE` says what happened without naming the table.
  assert.strictEqual(
    body.detail,
    '这个值已经被占用',
    'a duplicate is answered in the caller\'s terms, not the driver\'s',
  );
  assert.strictEqual(body.code, 'DUPLICATE', 'the refusal carries a stable code');
  assert.ok(
    !/categories\.|key '.*'/.test(body.detail),
    'the answer must not leak the table or the index name',
  );
  console.log('a duplicate key is answered in words the caller can act on');
}

/**
 * Every other database failure gets a plain refusal.
 */
{
  const missingTable = Object.assign(
    new Error("Table 'digital_management.categories' doesn't exist"),
    { code: 'ER_NO_SUCH_TABLE' },
  );
  assert.ok(!isCallerFault(missingTable), 'a missing table is the server\'s problem');
  const body = databaseErrorBody(missingTable);
  assert.strictEqual(body.detail, 'Internal error', 'the message does not go out');
  assert.ok(
    !JSON.stringify(body).includes('digital_management'),
    `the schema name must not reach the caller: ${JSON.stringify(body)}`,
  );
  console.log('a missing table is answered with a plain refusal');
}

/**
 * An error with no code at all — a driver that said nothing useful.
 */
{
  const body = databaseErrorBody(new Error('connection reset'));
  assert.strictEqual(body.detail, 'Internal error', 'an uncoded failure does not publish');
  console.log('an uncoded database failure does not publish');
}

/**
 * The caller's mistake is still a mistake, and the status stays a 400.
 */
{
  const duplicate = Object.assign(new Error('Duplicate entry'), { code: 'ER_DUP_ENTRY' });
  const body = databaseErrorBody(duplicate, 'The value is already taken');
  // A duplicate is always answered in the caller's terms — the driver's
  // sentence is not reused even when the message happens to say nothing about
  // the schema, because the same branch handles the ones that do.
  assert.strictEqual(
    body.detail,
    '这个值已经被占用',
    'a duplicate is described in the caller\'s terms',
  );
  assert.strictEqual(body.code, 'DUPLICATE');

  // A non-duplicate caller fault does use the driver's message: `ER_DATA_TOO_LONG`
  // says which value was too long, and that is the answer.
  const tooLong = Object.assign(new Error('Data too long for column \'name\''), {
    code: 'ER_DATA_TOO_LONG',
  });
  const longBody = databaseErrorBody(tooLong, 'The value is too long');
  assert.strictEqual(
    longBody.detail,
    "Data too long for column 'name'",
    'a caller fault the driver described is reported as described',
  );
  console.log('a duplicate is reworded; a described caller fault is kept');
}
