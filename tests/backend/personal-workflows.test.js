'use strict';

/**
 * The personal workflow library: a workflow JSON is filed under its owner and
 * a bad document is refused rather than stored.
 *
 * The storage write is faked, so this checks what decides whether the record
 * is trustworthy: the owner is written, the backend is recorded on the row,
 * and the JSON must parse.
 */

const assert = require('node:assert/strict');
const path = require('node:path');
const Module = require('node:module');

// `saveWorkflow` writes through the storage backend; replace that module
// before personal-workflows requires it, so no file or cloud call happens.
const backendPath = require.resolve('../../src/server/lib/storage-backend');
const written = [];
require.cache[backendPath] = {
  id: backendPath,
  filename: backendPath,
  loaded: true,
  exports: {
    configFor: async () => ({ storage_backend: 'local' }),
    put: async (_db, _tenantId, relativePath, body) => {
      written.push({ relativePath, body });
    },
  },
};
// Drop a cached copy that may have been loaded with the real backend.
delete require.cache[require.resolve('../../src/server/lib/personal-workflows')];
const { saveWorkflow } = require('../../src/server/lib/personal-workflows');

function fakeDb(existing) {
  const calls = { insert: null, update: null };
  return {
    calls,
    prepare(sql) {
      return {
        get() {
          if (sql.includes('SELECT id, file_path')) return existing;
          return { id: 'wf-1', tenant_id: 't1', user_id: 7, job_id: 'job-1', name: 'job-1' };
        },
        run(...params) {
          if (sql.includes('INSERT')) calls.insert = params;
          if (sql.includes('UPDATE')) calls.update = params;
          return { affectedRows: 1 };
        },
      };
    },
  };
}

async function main() {
  // A valid document is written and its owner recorded.
  written.length = 0;
  const db = fakeDb(null);
  const row = await saveWorkflow(db, '/tmp/storage', {
    tenantId: 't1',
    userId: 7,
    jobId: 'job-1',
    jsonText: '{"nodes":[{"id":1}]}',
    name: '第一张',
  });
  assert.ok(row, 'a valid workflow must return its row');
  assert.equal(written.length, 1, 'the JSON must be written exactly once');
  // A new workflow gets its own nanoid; the path is `workflows/<id>.json`.
  assert.match(written[0].relativePath, /^workflows[\\/][A-Za-z0-9_-]+\.json$/);
  assert.equal(db.calls.insert[2], 7, 'the owner must be written to the row');
  assert.equal(db.calls.insert[4], '第一张');

  // Invalid JSON is refused — a workflow library full of unparseable files is
  // worse than a missing one, because the interface promises a usable document.
  written.length = 0;
  const bad = await saveWorkflow(fakeDb(null), '/tmp/storage', {
    tenantId: 't1',
    userId: 7,
    jobId: 'job-2',
    jsonText: '{not json',
  });
  assert.equal(bad, null);
  assert.equal(written.length, 0, 'an invalid document must not be written');

  // Re-submitting the same job updates the existing row instead of adding a
  // second copy, and the file keeps its original name.
  written.length = 0;
  const again = fakeDb({ id: 'wf-9', file_path: path.join('workflows', 'wf-9.json') });
  await saveWorkflow(again, '/tmp/storage', {
    tenantId: 't1',
    userId: 7,
    jobId: 'job-1',
    jsonText: '{}',
  });
  assert.ok(again.calls.update, 'the same job id must update, not insert');
  assert.equal(again.calls.insert, null);
  assert.ok(written[0].relativePath.endsWith('wf-9.json'));
  // The row records the backend that holds the JSON, so a later tenant switch
  // does not make the existing document unreadable.
  assert.equal(again.calls.update[4], 'local');
  assert.equal(written[0].body, '{}');

  // No tenant or no job id means nothing to file.
  assert.equal(await saveWorkflow(fakeDb(null), '/tmp/storage', { tenantId: '', jobId: 'j', jsonText: '{}' }), null);
  assert.equal(await saveWorkflow(fakeDb(null), '/tmp/storage', { tenantId: 't1', jobId: '', jsonText: '{}' }), null);

  console.log('personal workflows OK — owner recorded, invalid JSON refused, re-submit updates');
}

main().catch((error) => {
  console.error('TEST FAILED:', error && error.stack ? error.stack : error);
  process.exitCode = 1;
});
