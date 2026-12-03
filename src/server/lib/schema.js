'use strict';

/**
 * Schema and idempotent migrations. Columns are added only when missing —
 * MySQL 5.7 has no `ADD COLUMN IF NOT EXISTS`, and a plain ALTER crashes the
 * second boot with `ER_DUP_FIELDNAME`.
 */

const { ensureColumns, existingIndexes } = require('./db');
const { tenantRegistrationTableSql } = require('./schema-tenant-registration');
const {
  ASSETS_COLUMN_DEFS, USERS_COLUMN_DEFS, TAGS_COLUMN_DEFS,
  API_KEYS_COLUMN_DEFS, WEBHOOK_ENDPOINTS_COLUMN_DEFS,
  COMFY_NODES_COLUMN_DEFS, TENANTS_COLUMN_DEFS,
  PERSONAL_WORKFLOW_COLUMN_DEFS, TENANT_REGISTRATION_COLUMN_DEFS,
} = require('./schema-columns');
const {
  DEFAULT_TENANT_ID,
  TENANT_ID_COLUMN,
  TENANT_SCOPED_TABLES,
  TENANT_UNIQUE_KEYS,
  tenantUniqueKeyName,
  migrateToMultiTenant,
} = require('./tenant-schema');

/** Table charset. `DEFAULT CHARSET=` is the form MySQL expects. */
const CHARSET = 'DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci';

/** Primary key type: nanoid strings, fixed-width and indexable. */
const ID = 'VARCHAR(64)';

/**
 * The user primary key type. Users are numbered from 1 by MySQL
 * (`BIGINT UNSIGNED AUTO_INCREMENT`); every column that points at a user uses
 * this type so a token can be joined straight back to its account.
 */
const USER_ID = 'BIGINT UNSIGNED';

/** A timestamp column. `DATETIME` with a `CURRENT_TIMESTAMP` default. */
const TIMESTAMP = 'DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP';

/**
 * The `tenants` table — the first table, because every other table's rows
 * point at one of its rows.
 */
const TENANTS_TABLE_SQL = `CREATE TABLE IF NOT EXISTS tenants (
  id ${ID} NOT NULL PRIMARY KEY,
  name VARCHAR(191) NOT NULL,
  slug VARCHAR(191) NOT NULL,
  status VARCHAR(32) NOT NULL DEFAULT 'active',
  settings_json TEXT,
  quota_bytes BIGINT,
  default_user_quota_bytes BIGINT,
  storage_backend VARCHAR(16) NOT NULL DEFAULT 'local',
  s3_endpoint VARCHAR(255),
  s3_bucket VARCHAR(191),
  s3_region VARCHAR(64),
  s3_prefix VARCHAR(191),
  s3_access_key VARCHAR(191),
  s3_secret_key VARCHAR(255),
  s3_path_style TINYINT(1) NOT NULL DEFAULT 0,
  azure_account VARCHAR(191),
  azure_container VARCHAR(191),
  azure_key VARCHAR(255),
  azure_suffix VARCHAR(191),
  azure_prefix VARCHAR(191),
  baidu_app_name VARCHAR(191),
  baidu_app_key VARCHAR(191),
  baidu_app_secret VARCHAR(255),
  baidu_refresh_token VARCHAR(255),
  baidu_prefix VARCHAR(191),
  created_at ${TIMESTAMP},
  UNIQUE KEY uq_tenants_slug (slug)
) ENGINE=InnoDB ${CHARSET}`;

/**
 * The statements that create the schema, in dependency order.
 *
 * A fresh database is created *already tenant-scoped*: every business table
 * carries `tenant_id` and every unique key is composite over
 * `(tenant_id, …)`. The ALTER-based migration in `tenant-schema.js` is only
 * needed for a database that was created before the multi-tenant release —
 * building the tables twice would cost a table rebuild per table on every
 * fresh install.
 */
/**
 * The platform's own settings.
 *
 * One row, one purpose: the address this instance is reached at and the
 * origins that are allowed to call it. It belongs to the platform layer and
 * to no tenant — the `tenants` table is the one that says what a tenant is,
 * and this table says what the *instance* is.
 *
 * The settings live in the database rather than in the environment because
 * they are settings an operator changes while the instance is running: an
 * address that needs a restart to change is an address nobody changes.
 */
const PLATFORM_SETTINGS_TABLE_SQL = `
CREATE TABLE IF NOT EXISTS platform_settings (
  id ${ID} NOT NULL PRIMARY KEY,
  access_domain VARCHAR(255) NOT NULL DEFAULT '',
  cors_origins TEXT,
  platform_name VARCHAR(191) NOT NULL DEFAULT '数字资产管理系统',
  smtp_host VARCHAR(191) NOT NULL DEFAULT '',
  smtp_port INT NOT NULL DEFAULT 587,
  smtp_secure TINYINT(1) NOT NULL DEFAULT 0,
  smtp_user VARCHAR(191) NOT NULL DEFAULT '',
  smtp_password VARCHAR(255) NOT NULL DEFAULT '',
  smtp_from VARCHAR(191) NOT NULL DEFAULT '',
  admin_emails TEXT,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  updated_by ${USER_ID}
) ENGINE=InnoDB ${CHARSET}`;

const BASE_SCHEMA_SQL = [
  TENANTS_TABLE_SQL,

  PLATFORM_SETTINGS_TABLE_SQL,

  tenantRegistrationTableSql(ID, TIMESTAMP, CHARSET),

  `CREATE TABLE IF NOT EXISTS users (
  id ${USER_ID} NOT NULL AUTO_INCREMENT PRIMARY KEY,
  ${TENANT_ID_COLUMN},
  username VARCHAR(191) NOT NULL,
  email VARCHAR(191),
  password_hash VARCHAR(191) NOT NULL,
  role VARCHAR(32) NOT NULL DEFAULT 'viewer',
  is_active TINYINT(1) NOT NULL DEFAULT 1,
  display_name VARCHAR(191),
  last_login_at DATETIME,
  quota_bytes BIGINT,
  expires_at DATETIME,
  created_at ${TIMESTAMP},
  UNIQUE KEY ${tenantUniqueKeyName('users', 'username')} (tenant_id, username),
  -- An address identifies one person on the platform: two accounts that share
  -- one are one person signing in twice, and a password reset would be sent
  -- to whichever row the query happened to return. NULL is not compared by
  -- MySQL, so accounts without an address are unaffected.
  UNIQUE KEY uq_users_email (email)
) ENGINE=InnoDB ${CHARSET}`,

  `CREATE TABLE IF NOT EXISTS categories (
  id ${ID} NOT NULL PRIMARY KEY,
  ${TENANT_ID_COLUMN},
  name VARCHAR(191) NOT NULL,
  slug VARCHAR(191) NOT NULL,
  parent_id ${ID},
  description TEXT,
  sort_order INT NOT NULL DEFAULT 0,
  created_at ${TIMESTAMP},
  UNIQUE KEY ${tenantUniqueKeyName('categories', 'name')} (tenant_id, name),
  UNIQUE KEY ${tenantUniqueKeyName('categories', 'slug')} (tenant_id, slug)
) ENGINE=InnoDB ${CHARSET}`,

  `CREATE TABLE IF NOT EXISTS tags (
  id ${ID} NOT NULL PRIMARY KEY,
  ${TENANT_ID_COLUMN},
  name VARCHAR(191) NOT NULL,
  slug VARCHAR(191) NOT NULL,
  color VARCHAR(32),
  description TEXT,
  usage_count INT NOT NULL DEFAULT 0,
  created_at ${TIMESTAMP},
  UNIQUE KEY ${tenantUniqueKeyName('tags', 'name')} (tenant_id, name),
  UNIQUE KEY ${tenantUniqueKeyName('tags', 'slug')} (tenant_id, slug)
) ENGINE=InnoDB ${CHARSET}`,

  `CREATE TABLE IF NOT EXISTS assets (
  id ${ID} NOT NULL PRIMARY KEY,
  ${TENANT_ID_COLUMN},
  title VARCHAR(191) NOT NULL,
  description TEXT,
  filename VARCHAR(255) NOT NULL,
  original_name VARCHAR(255) NOT NULL,
  mime_type VARCHAR(191) NOT NULL,
  file_size BIGINT NOT NULL,
  file_hash VARCHAR(191) NOT NULL,
  asset_type VARCHAR(32) NOT NULL,
  category_id ${ID},
  width INT,
  height INT,
  duration DOUBLE,
  storage_path VARCHAR(255) NOT NULL,
  thumbnail_path VARCHAR(255),
  status VARCHAR(32) NOT NULL DEFAULT 'ready',
  uploaded_by ${USER_ID},
  owner_user_id ${USER_ID},
  library_kind VARCHAR(16) NOT NULL DEFAULT 'personal',
  expires_at DATETIME,
  storage_backend VARCHAR(16) NOT NULL DEFAULT 'local',
  source VARCHAR(32) NOT NULL DEFAULT 'admin',
  source_tool TEXT,
  prompt TEXT,
  seed BIGINT,
  model_name VARCHAR(191),
  job_id VARCHAR(64),
  -- Which ComfyUI node pushed this asset. NULL means "not attributed": the row
  -- came from a node package that does not send a node_key, or it predates the
  -- column. This is what lets the console answer "what did that machine send
  -- me?" without guessing from the job id.
  node_key VARCHAR(64),
  metadata_json TEXT,
  workflow_json MEDIUMTEXT,
  deleted_at DATETIME,
  created_at ${TIMESTAMP},
  updated_at ${TIMESTAMP} ON UPDATE CURRENT_TIMESTAMP
) ENGINE=InnoDB ${CHARSET}`,

  `CREATE TABLE IF NOT EXISTS asset_tags (
  ${TENANT_ID_COLUMN},
  asset_id ${ID} NOT NULL,
  tag_id ${ID} NOT NULL,
  PRIMARY KEY (tenant_id, asset_id, tag_id),
  KEY idx_asset_tags_tag (tag_id)
) ENGINE=InnoDB ${CHARSET}`,

  // The ComfyUI installations that talk to this instance.
  //
  // A node announces itself once and then keeps announcing itself: the row
  // is keyed by the node's own key, so the same ComfyUI box is one row that
  // gets newer, not a growing list of copies. The tenant is the one the
  // announcing API key belongs to — the node never names it.
  //
  // There is no `status` column: whether a node is online is a question about
  // how long ago it last spoke, and the answer to that question changes with
  // the clock, not with the row. It is computed when the node is read.
  `CREATE TABLE IF NOT EXISTS comfy_nodes (
  id ${ID} NOT NULL PRIMARY KEY,
  ${TENANT_ID_COLUMN},
  user_id ${USER_ID},
  node_key VARCHAR(64) NOT NULL,
  name VARCHAR(191) NOT NULL,
  version VARCHAR(64),
  comfyui_version VARCHAR(64),
  platform VARCHAR(191),
  last_seen_at DATETIME,
  created_at ${TIMESTAMP},
  updated_at ${TIMESTAMP} ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY ${tenantUniqueKeyName('comfy_nodes', 'node_key')} (tenant_id, node_key)
) ENGINE=InnoDB ${CHARSET}`,

  `CREATE TABLE IF NOT EXISTS api_keys (
  id ${ID} NOT NULL PRIMARY KEY,
  ${TENANT_ID_COLUMN},
  user_id ${USER_ID},
  name VARCHAR(191) NOT NULL,
  key_prefix VARCHAR(32) NOT NULL,
  key_hash VARCHAR(191) NOT NULL,
  scopes VARCHAR(255) NOT NULL DEFAULT 'read,upload',
  description TEXT,
  is_active TINYINT(1) NOT NULL DEFAULT 1,
  last_used_at DATETIME,
  expires_at DATETIME,
  created_at ${TIMESTAMP},
  -- A key may be requested before it is usable: 'pending' until a tenant
  -- administrator approves it, 'active' once it can authenticate, 'rejected'
  -- when it was turned down. These four columns are also in
  -- API_KEYS_COLUMN_DEFS, which upgrades an older database -- but a fresh
  -- database only runs this DDL, so they must be here as well or the very
  -- first key list query fails with "Unknown column 'status'".
  status VARCHAR(16) NOT NULL DEFAULT 'active',
  decided_by BIGINT UNSIGNED NULL,
  decided_at DATETIME NULL,
  decision_note TEXT NULL,
  UNIQUE KEY ${tenantUniqueKeyName('api_keys', 'key_hash')} (tenant_id, key_hash)
) ENGINE=InnoDB ${CHARSET}`,

  // The MCP tokens: one row per account per client. An MCP token speaks for
  // the account that issued it, so it carries that account's tenant — a
  // credential that could name its own tenant would be able to name somebody
  // else's.
  `CREATE TABLE IF NOT EXISTS mcp_tokens (
  id ${ID} NOT NULL PRIMARY KEY,
  ${TENANT_ID_COLUMN},
  user_id ${USER_ID} NOT NULL,
  name VARCHAR(191) NOT NULL,
  token_prefix VARCHAR(32) NOT NULL,
  token_hash VARCHAR(191) NOT NULL,
  scopes VARCHAR(255) NOT NULL DEFAULT 'read',
  -- A token is a request until a platform administrator approves it. The
  -- clear secret is kept encrypted only until the owner reveals it once.
  status VARCHAR(16) NOT NULL DEFAULT 'pending',
  approved_by ${USER_ID},
  approved_at DATETIME,
  reject_reason VARCHAR(255),
  token_secret TEXT,
  is_active TINYINT(1) NOT NULL DEFAULT 1,
  last_used_at DATETIME,
  created_at ${TIMESTAMP},
  UNIQUE KEY ${tenantUniqueKeyName('mcp_tokens', 'token_hash')} (tenant_id, token_hash)
) ENGINE=InnoDB ${CHARSET}`,

  `CREATE TABLE IF NOT EXISTS audit_logs (
  id ${ID} NOT NULL PRIMARY KEY,
  ${TENANT_ID_COLUMN},
  user_id ${USER_ID},
  action VARCHAR(191) NOT NULL,
  resource_type VARCHAR(191) NOT NULL,
  resource_id VARCHAR(191),
  details TEXT,
  ip_address VARCHAR(64),
  created_at ${TIMESTAMP}
) ENGINE=InnoDB ${CHARSET}`,

  // The request log: one row per API call, with what came in and what went
  // back out.
  //
  // This is the **traffic** record, not the audit trail: the audit trail says
  // what a person changed, this says what the instance was asked to do and how
  // much it moved. A row belongs to the tenant the request spoke for, so the
  // platform layer can read the whole platform's traffic and a tenant can read
  // its own.
  //
  // It grows by one row per request, so it is pruned on a retention window —
  // an unbounded log is a disk that fills on its own.
  `CREATE TABLE IF NOT EXISTS request_logs (
  id ${ID} NOT NULL PRIMARY KEY,
  ${TENANT_ID_COLUMN},
  user_id ${USER_ID},
  method VARCHAR(8) NOT NULL,
  path VARCHAR(255) NOT NULL,
  route VARCHAR(191) NOT NULL DEFAULT '',
  status INT NOT NULL,
  duration_ms INT NOT NULL DEFAULT 0,
  bytes_in BIGINT NOT NULL DEFAULT 0,
  bytes_out BIGINT NOT NULL DEFAULT 0,
  ip_address VARCHAR(64),
  created_at ${TIMESTAMP},
  KEY idx_request_logs_created (created_at),
  KEY idx_request_logs_tenant (tenant_id, created_at)
) ENGINE=InnoDB ${CHARSET}`,

  `CREATE TABLE IF NOT EXISTS webhook_endpoints (
  id ${ID} NOT NULL PRIMARY KEY,
  ${TENANT_ID_COLUMN},
  user_id ${USER_ID},
  name VARCHAR(191) NOT NULL,
  url VARCHAR(1024) NOT NULL,
  secret VARCHAR(191) NOT NULL,
  is_active TINYINT(1) NOT NULL DEFAULT 1,
  events TEXT,
  created_at ${TIMESTAMP}
) ENGINE=InnoDB ${CHARSET}`,

  `CREATE TABLE IF NOT EXISTS webhook_logs (
  id ${ID} NOT NULL PRIMARY KEY,
  ${TENANT_ID_COLUMN},
  endpoint_id ${ID} NOT NULL,
  event VARCHAR(191) NOT NULL,
  payload TEXT NOT NULL,
  status VARCHAR(32) NOT NULL DEFAULT 'pending',
  attempts INT NOT NULL DEFAULT 0,
  last_error TEXT,
  created_at ${TIMESTAMP}
) ENGINE=InnoDB ${CHARSET}`,

  // Personal workflow JSON from a ComfyUI node; the plaza columns are explained in `schema-columns.js`.
  `CREATE TABLE IF NOT EXISTS personal_workflows (
  id ${ID} NOT NULL PRIMARY KEY,
  ${TENANT_ID_COLUMN},
  user_id ${USER_ID},
  job_id VARCHAR(191) NOT NULL,
  name VARCHAR(191) NOT NULL,
  file_path VARCHAR(255) NOT NULL,
  file_size BIGINT NOT NULL DEFAULT 0,
  storage_backend VARCHAR(16) NOT NULL DEFAULT 'local',
  model_name VARCHAR(191),
  is_public TINYINT(1) NOT NULL DEFAULT 0,
  published_at DATETIME NULL,
  source_workflow_id VARCHAR(64) NULL,
  created_at ${TIMESTAMP},
  UNIQUE KEY ${tenantUniqueKeyName('personal_workflows', 'job_id')} (tenant_id, job_id)
) ENGINE=InnoDB ${CHARSET}`,

  `CREATE TABLE IF NOT EXISTS manifest_writes (
  id ${ID} NOT NULL PRIMARY KEY,
  ${TENANT_ID_COLUMN},
  asset_id ${ID},
  op VARCHAR(32) NOT NULL,
  status VARCHAR(32) NOT NULL DEFAULT 'pending',
  attempts INT NOT NULL DEFAULT 0,
  last_error TEXT,
  created_at ${TIMESTAMP}
) ENGINE=InnoDB ${CHARSET}`,

  `CREATE TABLE IF NOT EXISTS revoked_tokens (
  jti ${ID} NOT NULL PRIMARY KEY,
  ${TENANT_ID_COLUMN},
  expires_at DATETIME,
  created_at ${TIMESTAMP}
) ENGINE=InnoDB ${CHARSET}`,

  `CREATE TABLE IF NOT EXISTS token_registry (
  jti ${ID} NOT NULL PRIMARY KEY,
  ${TENANT_ID_COLUMN},
  user_id ${USER_ID},
  kind VARCHAR(32),
  expires_at DATETIME
) ENGINE=InnoDB ${CHARSET}`,

  `CREATE TABLE IF NOT EXISTS upload_sessions (
  id ${ID} NOT NULL PRIMARY KEY,
  ${TENANT_ID_COLUMN},
  owner_id ${USER_ID},
  filename VARCHAR(255) NOT NULL,
  file_size BIGINT NOT NULL,
  mime_type VARCHAR(191),
  file_hash VARCHAR(191),
  chunk_size BIGINT NOT NULL,
  total_chunks INT NOT NULL,
  received_chunks TEXT NOT NULL,
  title VARCHAR(191),
  description TEXT,
  category_id ${ID},
  tag_names TEXT,
  status VARCHAR(32) NOT NULL DEFAULT 'pending',
  expires_at DATETIME,
  created_at ${TIMESTAMP},
  updated_at ${TIMESTAMP} ON UPDATE CURRENT_TIMESTAMP
) ENGINE=InnoDB ${CHARSET}`,
];

const { INDEX_DEFS, ensureIndexes, ensureUniqueEmailIndex } = require('./schema-indexes');

/**
 * Is this database empty — no `tenants` table yet?
 *
 * Checked *before* the DDL runs, so it distinguishes "this module created the
 * schema just now" from "the schema was already here". Only the former can
 * skip the ALTER passes.
 *
 * @param {object} db
 * @returns {Promise<boolean>}
 */
async function isSchemaAbsent(db) {
  const rows = await db.query(
    `SELECT COUNT(*) AS c FROM information_schema.TABLES
      WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tenants'`,
  );
  return Number(rows[0].c) === 0;
}

/**
 * Create the indexes that are missing.
 *
 * @param {object} db
 * @returns {Promise<void>}
 */
const ensureIndexesFor = (db) => ensureIndexes(db, existingIndexes);

/**
 * Create the schema and bring an existing database up to date.
 *
 * @param {object} db
 * @returns {Promise<void>}
 */
async function initSchema(db) {
  const isFreshDatabase = await isSchemaAbsent(db);
  for (const sql of BASE_SCHEMA_SQL) {
    await db.exec(sql);
  }
  // A newly created database already carries every column. Re-running the
  // ALTERs would rebuild each table (~1 s/column, ~20 s boot), so skip them
  // here; databases from an older release still need the passes below.
  if (!isFreshDatabase) {
    await ensureColumns(db, 'assets', ASSETS_COLUMN_DEFS);
    await ensureColumns(db, 'users', USERS_COLUMN_DEFS);
    await ensureColumns(db, 'tags', TAGS_COLUMN_DEFS);
    await ensureColumns(db, 'api_keys', API_KEYS_COLUMN_DEFS);
    await ensureColumns(db, 'webhook_endpoints', WEBHOOK_ENDPOINTS_COLUMN_DEFS);
    await ensureColumns(db, 'tenant_registrations', TENANT_REGISTRATION_COLUMN_DEFS);
    await ensureColumns(db, 'tenants', TENANTS_COLUMN_DEFS);
    await ensureColumns(db, 'comfy_nodes', COMFY_NODES_COLUMN_DEFS);
    await ensureColumns(db, 'personal_workflows', PERSONAL_WORKFLOW_COLUMN_DEFS);
    // An address identifies one person; an existing database may already
    // contain duplicates, so this cannot live in the table DDL.
    await ensureUniqueEmailIndex(db, existingIndexes);
  }
  await ensureIndexesFor(db);
  // The tenant layer comes last: the columns have to exist before the
  // composite unique keys and the composite primary key can reference them.
  // On a fresh database both are already part of the DDL, and the function
  // is a no-op.
  await migrateToMultiTenant(db);
}

module.exports = {
  initSchema,
  ASSETS_COLUMN_DEFS,
  USERS_COLUMN_DEFS,
  TAGS_COLUMN_DEFS,
  API_KEYS_COLUMN_DEFS,
  WEBHOOK_ENDPOINTS_COLUMN_DEFS,
  TENANTS_TABLE_SQL,
  TENANT_SCOPED_TABLES,
  TENANT_UNIQUE_KEYS,
  tenantUniqueKeyName,
  DEFAULT_TENANT_ID,
};
