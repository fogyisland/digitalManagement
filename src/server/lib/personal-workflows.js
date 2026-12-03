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
 *
 * ## The plaza
 *
 * A person may publish one of their own workflows to the tenant's plaza. That
 * never crosses a tenant boundary: "public" means every member of the **same
 * tenant** may read it and copy it into their own library. A copy is a real
 * row of its own — from then on it belongs to the person who took it.
 */

const path = require('path');
const { nanoid } = require('nanoid');
const storageBackendModule = require('./storage-backend');

/** Every column a workflow row is read back with. */
const WORKFLOW_COLUMNS =
  'id, tenant_id, user_id, job_id, name, file_path, file_size, storage_backend, ' +
  'model_name, is_public, published_at, source_workflow_id, created_at';

/**
 * Persist the JSON a node submitted for one job.
 *
 * @param {object} db
 * @param {string} storageDir
 * @param {{tenantId: string, userId: number|string|null, jobId: string,
 *          jsonText: string, name?: string, modelName?: string|null}} input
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
  const modelName = String(input.modelName || '').trim() || null;
  if (existing) {
    // `is_public` is deliberately not touched: a re-push refreshes the
    // document, it does not silently withdraw a workflow from the plaza.
    await db
      .prepare(
        `UPDATE personal_workflows
            SET user_id = ?, name = ?, file_path = ?, file_size = ?, storage_backend = ?, model_name = ?
          WHERE id = ? AND tenant_id = ?`,
      )
      .run(
        input.userId ?? null,
        name,
        relativePath,
        Buffer.byteLength(jsonText),
        activeBackend,
        modelName,
        id,
        tenantId,
      );
  } else {
    await db
      .prepare(
        `INSERT INTO personal_workflows
           (id, tenant_id, user_id, job_id, name, file_path, file_size, storage_backend,
            model_name, is_public, published_at, source_workflow_id, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, NULL, NULL, NOW())`,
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
        modelName,
      );
  }
  return db
    .prepare(`SELECT ${WORKFLOW_COLUMNS} FROM personal_workflows WHERE id = ? AND tenant_id = ?`)
    .get(id, tenantId);
}

/**
 * Publish one of a person's own workflows, or take it back down.
 *
 * The owner is part of the condition, so a key that does not speak for the
 * owner changes nothing. The caller cannot tell "not yours" from "not there",
 * and that is deliberate — the difference would let anybody probe which ids
 * exist in the tenant.
 *
 * @param {object} db
 * @param {string} tenantId
 * @param {string} workflowId
 * @param {number|string} userId the caller
 * @param {boolean} isPublic
 * @returns {Promise<object|null>} the row afterwards, or null when it is not theirs
 */
async function setWorkflowPublic(db, tenantId, workflowId, userId, isPublic) {
  // tenant-lint: allow the row is scoped by the tenant that owns it
  const result = await db
    .prepare(
      `UPDATE personal_workflows
          SET is_public = ?, published_at = ${isPublic ? 'NOW()' : 'NULL'}
        WHERE id = ? AND tenant_id = ? AND user_id = ?`,
    )
    .run(isPublic ? 1 : 0, workflowId, tenantId, userId);
  if (!result || !result.affectedRows) return null;
  // tenant-lint: allow the row is scoped by the tenant that owns it
  return db
    .prepare(`SELECT ${WORKFLOW_COLUMNS} FROM personal_workflows WHERE id = ? AND tenant_id = ?`)
    .get(workflowId, tenantId);
}

/**
 * Copy a workflow into somebody else's library.
 *
 * The copy points at the **same file**. Workflows are never deleted today, so
 * two rows reading one document is safe, and it is what keeps a fork cheap
 * enough to do on every pull. The moment a workflow can be deleted — or a
 * person can edit a copy without the original — this has to become a real byte
 * copy, and the place to do it is here.
 *
 * @param {object} db
 * @param {string} tenantId
 * @param {object} source the row being copied, already read by the caller
 * @param {number|string} userId the new owner
 * @returns {Promise<object>} the new row
 */
async function forkWorkflow(db, tenantId, source, userId) {
  const id = nanoid();
  // A copy has no job of its own yet: the person who takes it will push new
  // output under whatever job id their node makes. A fresh one keeps the
  // `(tenant_id, job_id)` key satisfied without colliding with the original.
  const jobId = `fork-${nanoid(12)}`;
  // tenant-lint: allow the new row is written into the tenant that owns it
  await db
    .prepare(
      `INSERT INTO personal_workflows
         (id, tenant_id, user_id, job_id, name, file_path, file_size, storage_backend,
          model_name, is_public, published_at, source_workflow_id, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, NULL, ?, NOW())`,
    )
    .run(
      id,
      tenantId,
      userId,
      jobId,
      source.name,
      source.file_path,
      source.file_size,
      source.storage_backend,
      source.model_name ?? null,
      source.id,
    );
  // tenant-lint: allow the row is scoped by the tenant that owns it
  return db
    .prepare(`SELECT ${WORKFLOW_COLUMNS} FROM personal_workflows WHERE id = ? AND tenant_id = ?`)
    .get(id, tenantId);
}

module.exports = { saveWorkflow, setWorkflowPublic, forkWorkflow, WORKFLOW_COLUMNS };
