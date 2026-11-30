'use strict';

/**
 * DDL for tenant self-registration applications.
 *
 * Kept in its own module so the schema assembly stays under the project's
 * 500-line ceiling. A row here is not a tenant: it is a request that a
 * platform administrator must approve. The applicant's password is hashed at
 * submission time, but no account exists until approval.
 */

/**
 * @param {string} ID the id column type
 * @param {string} TIMESTAMP the timestamp column type
 * @param {string} CHARSET the table charset clause
 */
/** Columns added after the initial release: only the status-token digest. */
const TENANT_REGISTRATION_COLUMN_DEFS = ['status_token_hash VARCHAR(64)'];

function tenantRegistrationTableSql(ID, TIMESTAMP, CHARSET) {
  return `
CREATE TABLE IF NOT EXISTS tenant_registrations (
  id ${ID} NOT NULL PRIMARY KEY,
  name VARCHAR(191) NOT NULL,
  slug VARCHAR(191) NOT NULL,
  admin_username VARCHAR(191) NOT NULL,
  admin_email VARCHAR(191) NOT NULL,
  password_hash VARCHAR(191) NOT NULL,
  status_token_hash VARCHAR(64),
  status VARCHAR(16) NOT NULL DEFAULT 'pending',
  reject_reason VARCHAR(255),
  tenant_id ${ID},
  created_at ${TIMESTAMP},
  reviewed_at DATETIME,
  KEY idx_tenant_reg_status (status)
) ENGINE=InnoDB ${CHARSET}`;
}

module.exports = { tenantRegistrationTableSql, TENANT_REGISTRATION_COLUMN_DEFS };
