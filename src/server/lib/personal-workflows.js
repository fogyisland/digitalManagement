'use strict';

/**
 * The personal workflow library.
 *
 * A ComfyUI node submits the workflow JSON that produced a batch of photos.
 * That document belongs to the person whose API key announced the node — the
 * tenant only manages the person and may promote selected output into its
 * shared asset library. The JSON is kept as a real file under STORAGE_DIR so
 * it can be downloaded and reused, and its location is recorded per tenant
 * and per job.
 */

const path = require('path');
const { nanoid } = require('nanoid');
const storageBackendModule = require('./storage-backend');

/**
 * Persist the JSON a node submitted for one job.
 *
 * @param {object} db
 * @param {string} storageDir
 * @param {{tenantId: string, userId: number|string|null, jobId: string,
 *          jsonText: string, name?: string}} input
 * @returns {Promise<object|null>} null when no usable JSON was submitted
 */
async function saveWorkflow(db, storageDir, input) {
  const tenantId = String(input.tenantId || '').trim();
  const jobId = String(input.jobId || '').trim();
  const jsonText = typeof input.jsonText === 'string' ? input.jsonText.trim() : '';
  if (!tenantId || !jobId || !jsonText) return null;
  try {
    JSON.parse(jsonText);
  } catch (error) {
    console.warn(`[workflow] job ${jobId} submitted invalid JSON, skipping:`, error.message);
    return null;
  }

  // tenant-lint: allow a workflow row is scoped to the tenant that owns it
  const existing = await db
    .prepare('SELECT id, file_path FROM personal_workflows WHERE tenant_id = ? AND job_id = ?')
    .get(tenantId, jobId);
  const id = existing ? existing.id : nanoid();
  const relativePath = path.join('workflows', `${id}.json`);
  const preferred = (await storageBackendModule.configFor(db, tenantId)).storage_backend;
  const written = await storageBackendModule.put(
    db,
    tenantId,
    relativePath,
    jsonText,
    'application/json',
    preferred,
  );
  // Record where the bytes really are, so a fallback does not leave a row
  // pointing at a store that never received the file.
  const activeBackend = written && written.backend ? written.backend : preferred;

  const name = String(input.name || '').trim() || jobId;
  if (existing) {
    await db
      .prepare(
        `UPDATE personal_workflows SET user_id = ?, name = ?, file_path = ?, file_size = ?, storage_backend = ?
          WHERE id = ? AND tenant_id = ?`,
      )
      .run(
        input.userId ?? null,
        name,
        relativePath,
        Buffer.byteLength(jsonText),
        activeBackend,
        id,
        tenantId,
      );
  } else {
    await db
      .prepare(
        `INSERT INTO personal_workflows
           (id, tenant_id, user_id, job_id, name, file_path, file_size, storage_backend, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, NOW())`,
      )
      .run(
        id,
        tenantId,
        input.userId ?? null,
        jobId,
        name,
        relativePath,
        Buffer.byteLength(jsonText),
        activeBackend,
      );
  }
  return db
    .prepare(
      'SELECT id, tenant_id, user_id, job_id, name, file_path, file_size, storage_backend, created_at FROM personal_workflows WHERE id = ? AND tenant_id = ?',
    )
    .get(id, tenantId);
}

module.exports = { saveWorkflow };
