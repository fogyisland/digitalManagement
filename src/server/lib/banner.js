'use strict';

/**
 * The startup banner.
 *
 * The banner is the operator's first contact with the instance, so it has to
 * say one true thing and nothing else. It used to advertise a fixed
 * administrator with a fixed password — a password that was published in
 * this repository, so the door it described was open to anybody who had
 * read the source.
 *
 * The seed creates no account any more: an account is the setup wizard's
 * job, and the wizard asks the operator for the password. So the banner has
 * two shapes:
 *
 *   - there **are** accounts — list them, with their tenant and their role.
 *     The operator recognises their own.
 *   - there are **none** — say so, and say where to make one: the wizard's
 *     address and its token. An instance with a database and a signing key
 *     and no administrator is a locked door, and the only way out has to be
 *     named or the operator stands in front of it with nothing to do.
 */

const { ALL_TENANTS } = require('./tenant');

/**
 * The accounts that can open a door on this instance.
 *
 * Only the active ones: an account that has been switched off cannot sign
 * in, so listing it would send the operator to a door that does not open.
 *
 * @param {object} db
 * @returns {Promise<Array<{tenant_id: string, username: string, role: string}>>}
 */
async function listLoginAccounts(db) {
  return db
    .prepare(
      `SELECT tenant_id, username, role FROM users
       WHERE is_active = 1
       ORDER BY tenant_id, username`,
    )
    .all();
}

/**
 * Print the accounts that exist — or, when there are none, the way to make
 * one.
 *
 * @param {Array<{tenant_id: string, username: string, role: string}>} accounts
 * @param {{token: string}} initToken the wizard's token
 * @param {number} port the port the instance listens on
 */
function printAccounts(accounts, initToken, port) {
  if (!accounts.length) {
    console.log('  Accounts: none yet — this instance has no administrator');
    console.log(`[init] open http://localhost:${port}/init and use this token:`);
    console.log(`[init]   ${initToken.token}`);
    console.log('  (no account is created for you — the wizard does it)');
    return;
  }
  console.log('  Accounts:');
  for (const account of accounts) {
    console.log(
      `    tenant=${account.tenant_id.padEnd(12)}${account.username.padEnd(16)}${account.role}`,
    );
  }
  // The wildcard tenant in the list is a scope rather than a tenant row:
  // a platform administrator belongs to no single tenant. Saying so saves
  // the operator from wondering where that tenant went.
  if (accounts.some((account) => account.tenant_id === ALL_TENANTS)) {
    console.log('    (tenant=* is the platform layer — it is not a tenant)');
  }
}

/**
 * The whole banner, in the order it is printed.
 *
 * @param {object} input
 * @param {object} input.config the instance's configuration
 * @param {Array<{tenant_id: string, username: string, role: string}>} input.accounts
 * @param {{token: string}} input.initToken the wizard's token
 * @param {boolean} input.usesDefaultSecret whether the signing key is the
 *   one the project publishes — a key anybody can forge a token with
 */
function printBanner({ config, accounts, initToken, usesDefaultSecret }) {
  console.log(`\nDAM backend listening on http://localhost:${config.port}`);
  console.log(`  Database: ${config.dbUser}@${config.dbHost}:${config.dbPort}/${config.dbName}`);
  console.log('  API:    /api/v1/* (admin JWT)');
  console.log('  Public: /api/public/v1/* (API Key)');
  console.log('  Files:  /storage/*  (signed URLs)');
  printAccounts(accounts, initToken, config.port);
  console.log('');
  if (usesDefaultSecret) {
    // The signing key the project ships with is public. An instance that
    // still uses it signs tokens anybody can forge, so it is worth a
    // line on the console that says so.
    console.warn('');
    console.warn('  [security] JWT_SECRET is still the placeholder the project ships with.');
    console.warn('  [security] Every token this instance signs can be forged. Set a');
    console.warn('  [security] real one in .env (or the environment) before exposing it.');
    console.warn('');
  }
}

module.exports = { listLoginAccounts, printAccounts, printBanner };
