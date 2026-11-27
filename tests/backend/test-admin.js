'use strict';

/**
 * The administrator a probe signs in as.
 *
 * The seed creates the catalogue, not an account — an account is the setup
 * wizard's job, and the wizard asks the operator for the password. So a
 * probe that boots an instance has to make its own administrator, exactly
 * the way a real installation does.
 *
 * The password here is **this repository's** account for the probes. It is
 * not a shipped default: the server does not create it, nothing in the
 * product reads it, and the schema it lives in is dropped when the probe
 * ends. It exists so a probe can sign in without a wizard.
 */

/** The account every probe signs in as. */
const ADMIN_USERNAME = 'admin';

/** The password of that account. */
const ADMIN_PASSWORD = 'Admin@123456';

/**
 * Make the administrator, the way the wizard's administrator step does.
 *
 * The wizard writes the tenant first (an account hangs from a tenant), then
 * the account itself, with the password hashed the way the server hashes
 * it. This does the same thing against the probe's own schema.
 *
 * @param {object} db a `db.prepare(...)` handle over the probe's schema
 * @param {string} [tenantId] the tenant the account belongs to
 * @param {string} [username]
 * @param {string} [password]
 * @returns {Promise<void>}
 */
async function createTestAdministrator(db, tenantId, username, password) {
  const bcrypt = require('bcryptjs');
  const targetTenant = tenantId || 'default';
  const name = username || ADMIN_USERNAME;
  const secret = password || ADMIN_PASSWORD;

  const tenant = await db.prepare('SELECT id FROM tenants WHERE id = ?').get([targetTenant]);
  if (!tenant) {
    await db
      .prepare('INSERT INTO tenants (id, name, slug, status) VALUES (?, ?, ?, ?)')
      .run([targetTenant, '默认租户', targetTenant, 'active']);
  }

  await db
    .prepare(
      'INSERT INTO users (id, tenant_id, username, email, password_hash, role, is_active) ' +
        'VALUES (?, ?, ?, ?, ?, ?, 1)',
    )
    .run([
      `probe-admin-${targetTenant}`,
      targetTenant,
      name,
      `${name}@probe.local`,
      bcrypt.hashSync(secret, 10),
      'admin',
    ]);
}

module.exports = {
  ADMIN_USERNAME,
  ADMIN_PASSWORD,
  createTestAdministrator,
};
