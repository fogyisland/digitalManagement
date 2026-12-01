'use strict';

/**
 * What a failed request is allowed to say.
 *
 * The global error handler used to answer with `err.message` for every
 * failure. That is right for the errors the application raises on purpose —
 * they name themselves (`TENANT_REQUIRED`, `NO_SUCH_TENANT`), and a caller
 * that has to branch on the reason cannot read a reason out of a sentence.
 *
 * It is wrong for the errors nobody planned for. A database error's message
 * is the driver's own text, and it names the schema, the table and the
 * column:
 *
 *   - `Table 'digital_management.users' doesn't exist`
 *   - `Unknown column 'password_hash' in 'field list'`
 *
 * A caller who can trigger one of those — a malformed request, a race with
 * a migration, a bug — gets the shape of the schema for free. That is
 * information the API has no reason to publish, and it is published to
 * whoever asks.
 *
 * So the two are told apart: an error the application raised **on purpose**,
 * with a status and a code, keeps its message; anything else gets a plain
 * refusal, and the real reason goes to the log, where the operator can read
 * it.
 */

/**
 * Does this error carry a message the application meant to publish?
 *
 * The test is the status: an error with a 4xx status was raised on purpose
 * — that is what the routes do when they refuse a request. A 5xx with no
 * status is the unhandled kind: a bug, a driver error, a failure nobody
 * planned for.
 *
 * @param {any} error
 * @returns {boolean}
 */
function isPublishableError(error) {
  if (!error || typeof error !== 'object') return false;
  const status = Number(error.status);
  if (!Number.isFinite(status)) return false;
  // Only a refusal carries a message worth publishing. A 5xx is a failure
  // the caller cannot do anything about — and its message is usually the
  // internals of whatever broke.
  return status >= 400 && status < 500;
}

/**
 * The body a failed request answers with.
 *
 * @param {any} error
 * @returns {{detail: string, code?: string}}
 */
function errorBody(error) {
  if (isPublishableError(error)) {
    const body = { detail: error.message || 'Request refused' };
    if (error.code) body.code = error.code;
    return body;
  }
  // The refusal is the same for every failure the caller cannot cause and
  // cannot fix. Nothing about the internals goes out.
  return { detail: 'Internal error' };
}

/**
 * The driver's error codes that mean "the value you sent is not acceptable".
 *
 * A duplicate key is the caller's mistake and the message is the answer:
 * "the slug is taken". Every other database failure is the server's problem,
 * and its message names the schema.
 */
const CALLER_FAULT_CODES = new Set([
  'ER_DUP_ENTRY', // 1062 — a unique key already holds this value
  'ER_DATA_TOO_LONG', // 1406 — a value is longer than the column
  'ER_BAD_NULL_ERROR', // 1048 — a column that may not be null
  'ER_NO_REFERENCED_ROW_2', // 1452 — a foreign key names a row that is not there
  'ER_ROW_IS_REFERENCED_2', // 1451 — a row still points at this one
  'ER_CHECK_CONSTRAINT_VIOLATED', // 3819 — a check constraint refused the value
]);

/**
 * Is this database failure the caller's mistake?
 *
 * The test is the driver's **code**, never its message: a message is prose,
 * and prose is what leaks the schema. The codes are a fixed vocabulary, and
 * a caller who trips one of them gets told what was wrong with their value.
 *
 * @param {any} error
 * @returns {boolean}
 */
function isCallerFault(error) {
  if (!error || typeof error !== 'object') return false;
  return CALLER_FAULT_CODES.has(String(error.code || ''));
}

/**
 * The refusal a database failure earns.
 *
 * A duplicate is the caller's mistake and the message is the answer. Every
 * other failure is the server's — and the answer is a plain refusal, with
 * the reason in the log.
 *
 * @param {any} error
 * @param {string} fallback the message to use when the driver has none
 * @returns {{detail: string, code?: string}}
 */
function databaseErrorBody(error, fallback = 'The value could not be saved') {
  if (isCallerFault(error)) {
    // A duplicate is the caller's mistake, but the driver's sentence is not
    // an answer a person can act on: it names the index, not the field. The
    // unique key in the message is what says which value was repeated.
    if (String(error.code) === 'ER_DUP_ENTRY') {
      const body = { detail: duplicateDetail(error), code: 'DUPLICATE' };
      return body;
    }
    const body = { detail: error.message || fallback };
    if (error.code) body.code = error.code;
    return body;
  }
  return { detail: 'Internal error' };
}

/**
 * Turn a duplicate-key error into a sentence about the field.
 *
 * The driver says `Duplicate entry 'a@b.c' for key 'uq_users_email'`. Which
 * part of that the reader needs is the field, so the known keys are mapped to
 * their meaning; an unknown key falls back to the driver's own text.
 *
 * @param {any} error
 * @returns {string}
 */
function duplicateDetail(error) {
  const message = String(error && error.message ? error.message : '');
  if (message.includes('uq_users_email')) return '这个邮箱已经被其他账号使用';
  if (message.includes('uq_users_tenant_username') || message.includes('uq_users_username')) {
    return '这个租户里已经有同名账号';
  }
  if (message.includes('uq_tenants_slug')) return '这个租户标识已经被占用';
  return '这个值已经被占用';
}

module.exports = {
  isPublishableError,
  errorBody,
  isCallerFault,
  databaseErrorBody,
  duplicateDetail,
  CALLER_FAULT_CODES,
};
