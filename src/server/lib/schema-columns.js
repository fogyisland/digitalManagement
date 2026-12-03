'use strict';

/**
 * Post-release columns, kept apart from the DDL so `schema.js` stays under the
 * project's file-size ceiling. Every list here is applied by `ensureColumns` on
 * an existing database; a fresh database already carries the columns in DDL.
 *
 * Ownership columns are `BIGINT UNSIGNED` because `users.id` is a MySQL
 * auto-increment integer. A missing owner means "not attributed to a person" —
 * legacy rows from before this release — and such rows keep working.
 */

const ASSETS_COLUMN_DEFS = [
  'source_tool TEXT',
  'prompt TEXT',
  'seed BIGINT',
  'model_name VARCHAR(191)',
  'job_id VARCHAR(64)',
  // Which ComfyUI node pushed this asset. NULL means "not attributed": the row
  // predates this column, or it came from a node package that does not send
  // `node_key` yet. Only a node key **already registered to the same tenant**
  // is stored, so a caller cannot file its work under someone else's machine.
  'node_key VARCHAR(64)',
  'metadata_json TEXT',
  // A workflow is a document of its own, often tens of kilobytes; MEDIUMTEXT
  // because it outgrows the 64 KB TEXT limit.
  'workflow_json MEDIUMTEXT',
  'deleted_at DATETIME',
  "owner_user_id BIGINT UNSIGNED",
  "library_kind VARCHAR(16) NOT NULL DEFAULT 'personal'",
  'expires_at DATETIME',
  "storage_backend VARCHAR(16) NOT NULL DEFAULT 'local'",
];

const USERS_COLUMN_DEFS = [
  'display_name VARCHAR(191)',
  'last_login_at DATETIME',
  'quota_bytes BIGINT',
  'expires_at DATETIME',
];

const TAGS_COLUMN_DEFS = ['description TEXT'];

const API_KEYS_COLUMN_DEFS = [
  'description TEXT',
  'user_id BIGINT UNSIGNED',
  // A key may be **requested** before it is usable: `pending` until a tenant
  // administrator approves it, `active` once it can authenticate, `rejected`
  // when it was turned down. Existing rows are `active` — they were minted
  // under the old immediate-create rule and are already in use.
  "status VARCHAR(16) NOT NULL DEFAULT 'active'",
  // Who decided a request, and when. Kept for the audit trail's sake.
  'decided_by BIGINT UNSIGNED NULL',
  'decided_at DATETIME NULL',
  'decision_note TEXT NULL',
];

const WEBHOOK_ENDPOINTS_COLUMN_DEFS = ['events TEXT', 'user_id BIGINT UNSIGNED'];

const COMFY_NODES_COLUMN_DEFS = ['user_id BIGINT UNSIGNED'];

const TENANTS_COLUMN_DEFS = [
  'quota_bytes BIGINT',
  'default_user_quota_bytes BIGINT',
  "storage_backend VARCHAR(16) NOT NULL DEFAULT 'local'",
  's3_endpoint VARCHAR(255)',
  's3_bucket VARCHAR(191)',
  's3_region VARCHAR(64)',
  's3_prefix VARCHAR(191)',
  's3_access_key VARCHAR(191)',
  's3_secret_key VARCHAR(255)',
  's3_path_style TINYINT(1) NOT NULL DEFAULT 0',
  'azure_account VARCHAR(191)',
  'azure_container VARCHAR(191)',
  'azure_key VARCHAR(255)',
  'azure_suffix VARCHAR(191)',
  'azure_prefix VARCHAR(191)',
  'baidu_app_name VARCHAR(191)',
  'baidu_app_key VARCHAR(191)',
  'baidu_app_secret VARCHAR(255)',
  'baidu_refresh_token VARCHAR(255)',
  'baidu_prefix VARCHAR(191)',
];

const PERSONAL_WORKFLOW_COLUMN_DEFS = [
  "storage_backend VARCHAR(16) NOT NULL DEFAULT 'local'",
  // The model the workflow was run with. It is stored on the row rather than
  // joined from the assets it produced, so the plaza can search on it without
  // a join — and a workflow whose photos were deleted still says what it is.
  'model_name VARCHAR(191)',
  // Published to the tenant's workflow plaza. Public means every member of the
  // **same tenant** may read it and copy it into their own library; it never
  // crosses a tenant boundary, which is what keeps the tenant scope intact.
  'is_public TINYINT(1) NOT NULL DEFAULT 0',
  // When it was published, for the plaza's ordering. Null while private.
  'published_at DATETIME NULL',
  // Set on a copy made from the plaza, so a fork can say where it came from.
  'source_workflow_id VARCHAR(64) NULL',
];

const TENANT_REGISTRATION_COLUMN_DEFS = ['status_token_hash VARCHAR(64)'];

module.exports = {
  ASSETS_COLUMN_DEFS,
  USERS_COLUMN_DEFS,
  TAGS_COLUMN_DEFS,
  API_KEYS_COLUMN_DEFS,
  WEBHOOK_ENDPOINTS_COLUMN_DEFS,
  COMFY_NODES_COLUMN_DEFS,
  TENANTS_COLUMN_DEFS,
  PERSONAL_WORKFLOW_COLUMN_DEFS,
  TENANT_REGISTRATION_COLUMN_DEFS,
};
