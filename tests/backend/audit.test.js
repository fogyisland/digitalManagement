'use strict';

/**
 * The audit trail must not be able to break the operation it records.
 *
 * The order is always the same: the change happens first, the trail entry
 * second. By the time the entry is written, the change is already a fact —
 * the asset is in the library, the tag exists, the account was created.
 *
 * So a failed insert cannot be raised. If it were, the handler would answer
 * 500 for work that had already succeeded, and the reader would retry —
 * and the retry is what creates the duplicate. A trail that can break the
 * change it records is worse than no trail: it turns "the change happened"
 * into "the change might have happened", which is exactly the doubt a trail
 * exists to remove.
 *
 * The trail is dropped, and the drop is reported — the operator sees it in
 * the log, and the change still stands.
 */

const assert = require('assert');

const { writeAudit, auditAction } = require('../../src/server/lib/audit');

/**
 * A database whose audit insert always fails.
 *
 * @returns {object}
 */
function failingDb() {
  return {
    prepare: () => ({
      run: async () => {
        throw new Error('audit_logs is gone');
      },
    }),
  };
}

/**
 * A database whose audit insert always succeeds.
 *
 * @returns {{rows: object[], db: object}}
 */
function workingDb() {
  const rows = [];
  return {
    rows,
    db: {
      prepare: () => ({
        run: async (...params) => {
          rows.push(params);
          return { changes: 1 };
        },
      }),
    },
  };
}

/**
 * Capture what the code writes to the console.
 *
 * @param {() => Promise<void>} run
 * @returns {Promise<string[]>} the lines it printed
 */
async function captureWarnings(run) {
  const original = console.warn;
  const lines = [];
  console.warn = (...args) => {
    lines.push(args.map((a) => (a instanceof Error ? a.message : String(a))).join(' '));
  };
  try {
    await run();
  } finally {
    console.warn = original;
  }
  return lines;
}

(async () => {
  // 1. A failed insert must not reject — the change already happened.
  await writeAudit(failingDb(), {
    action: 'asset.created',
    resourceType: 'asset',
    resourceId: 'a1',
    tenantId: 't1',
  });
  console.log('a failed audit insert does not reject the caller');

  // 2. But it must be reported — a silently dropped trail is a hole the
  //    operator cannot see.
  const warned = await captureWarnings(() =>
    writeAudit(failingDb(), {
      action: 'asset.created',
      resourceType: 'asset',
      resourceId: 'a1',
      tenantId: 't1',
    }),
  );
  assert.ok(warned.length > 0, 'a failed audit insert must be reported');
  assert.ok(
    warned.some((line) => /audit/i.test(line)),
    `the report must name the audit trail, got: ${warned.join(' | ')}`,
  );

  // 3. A working insert still writes the row — the fix must not turn the
  //    trail off.
  const { rows, db } = workingDb();
  await writeAudit(db, {
    action: 'tag.created',
    resourceType: 'tag',
    resourceId: 'g1',
    tenantId: 't1',
  });
  assert.strictEqual(rows.length, 1, 'a working insert writes exactly one row');

  // 4. The same holds for the request-shaped helper.
  await auditAction(
    failingDb(),
    { tenantScope: { tenantId: 't1' }, user: { id: 'u1' }, ip: '127.0.0.1' },
    { action: 'user.created', resourceType: 'user', resourceId: 'u1' },
  );
  console.log('a failed audit insert does not reject the request helper either');

  console.log('audit trail OK — a broken trail does not break the change');
})().catch((error) => {
  console.error('TEST FAILED:', error && error.stack ? error.stack : error);
  process.exitCode = 1;
});
