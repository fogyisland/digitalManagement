'use strict';

/**
 * Initialisation wizard routes.
 *
 * A fresh installation has no database, no administrator and no secrets, so
 * it cannot serve the admin API. These endpoints are how it becomes one. The
 * wizard is a one-shot: once the instance reports itself initialized, every
 * endpoint except `GET /api/init/status` answers 404.
 *
 * The router is mounted at `/api/init`, so the paths below are relative to
 * that prefix. Contract (mirrored by `src/client/pages/init/initApi.ts`):
 *   GET  /status       -> { initialized, steps }
 *   POST /database     {host, port, user, password, database} -> { ok, database }
 *   POST /admin        {username, password, email?} -> { ok, tenant_id, user_id }
 *   POST /seed         -> { ok, jwt_secret_written }
 *   GET  /env-preview  -> { content }   (secrets masked)
 *
 * The administrator step creates a **platform administrator** — a user with
 * the role `superadmin` on the wildcard tenant — and **no tenant**. A fresh
 * installation has no tenants: the first one is created from the platform
 * console, by that administrator, after they sign in. The wildcard tenant is
 * a scope rather than a tenant row, so the account needs no tenant to exist.
 *
 * The seed step is the one that ends the wizard: it seeds the catalogue,
 * hot-reloads the running application onto the configured database, and only
 * then writes the signing key. A failure before the key is written leaves the
 * instance uninitialized and the wizard open for another try.
 *
 * The wizard is a plain three-page setup flow: no boot-time token and no
 * credential to copy from the console. It is reachable only while the
 * instance is uninitialized, and closes as soon as the seed step writes the
 * signing key and creates the administrator. Deployers should keep the setup
 * port private until the wizard is finished.
 */

const express = require('express');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const mysql = require('mysql2/promise');
const { getConfig, PLACEHOLDER_SECRETS } = require('../config');
const { initSchema } = require('../lib/schema');
const { seedDatabase } = require('../lib/seed');
const { ALL_TENANTS, SUPERADMIN_ROLE } = require('../lib/tenant');
const { asyncHandler } = require('../lib/http');
const {
  readEnvFile,
  writeEnvFile,
  mergeEnv,
  initStatus,
  isStrongPassword,
} = require('../lib/init');

/** Where the environment file lives; `ENV_FILE` lets the tests redirect it. */
function envFileOf() {
  return process.env.ENV_FILE || path.join(getConfig().rootDir, '.env');
}

/** The `.env.example` template the wizard fills in. */
function templateFileOf() {
  return path.join(getConfig().rootDir, '.env.example');
}

/** The minimum length of a database password the wizard accepts as non-empty. */
const MIN_PASSWORD_LENGTH = 10;

/**
 * The handle the wizard uses to reach the database it is configuring.
 *
 * The server's own handle points at whatever schema the *last* boot chose —
 * on a fresh installation that is nothing at all, because the boot skipped
 * the database work entirely. The wizard therefore walks its own connection,
 * built from the values it wrote into the environment file, and keeps it for
 * as long as the values stay the same.
 *
 * @param {object|null} serverDb the handle the server booted with, if any
 * @returns {Promise<object|null>} null when no database has been configured
 */
let cachedDb = { key: '', handle: null };

/**
 * The seed step while it is running.
 *
 * Two clicks on the finish button arrive as two requests. They share one
 * run: a second `rebind` would overwrite the pool the first one just
 * installed and leak it, and both would end the same previous pool. The
 * second request answers with the first one's result, not with 409 — the
 * operator should see the same success on both screens.
 */
let seedInFlight = null;

/**
 * The database the wizard writes to.
 *
 * The values come from the **process environment first**, and only then from
 * the environment file. The order matters: the process environment is what
 * the operator's service manager, container or shell handed to this boot,
 * and it is the one the server's own connection uses. A wizard that read
 * only the file would write the administrator into a *different* schema
 * than the one the server is serving — the instance would keep answering
 * "no administrator" while an account sat in a database nobody is looking
 * at.
 *
 * The same precedence the signing key uses (`effectiveSecret` in
 * `../lib/init.js`): the process wins, the file is the fallback.
 *
 * @returns {{dbHost: string, dbPort: number, dbUser: string, dbPassword: string, dbName: string}|null}
 *   null when no schema has been named at all
 */
function wizardDatabaseSettings() {
  const env = readEnvFile(envFileOf());
  const dbName = String(process.env.DB_NAME || env.DB_NAME || '').trim();
  if (!dbName) return null;
  return {
    dbHost: String(process.env.DB_HOST || env.DB_HOST || '127.0.0.1').trim(),
    dbPort: parseInt(process.env.DB_PORT || env.DB_PORT || '3306', 10),
    dbUser: String(process.env.DB_USER || env.DB_USER || 'root').trim(),
    dbPassword: process.env.DB_PASSWORD !== undefined
      ? String(process.env.DB_PASSWORD)
      : String(env.DB_PASSWORD || ''),
    dbName,
  };
}

/**
 * `/status` decides whether to show the wizard. An unreachable database must
 * answer "no account found", not 500 — otherwise the page that can fix the
 * connection is hidden by the connection error itself.
 *
 * @param {object|null} serverDb
 * @returns {Promise<object|null>}
 */
async function wizardDbOrNull(serverDb) {
  try {
    return await usableDb(serverDb);
  } catch (error) {
    console.warn('[init] the wizard cannot reach the configured database:', error.message);
    return null;
  }
}

async function usableDb(serverDb) {
  if (serverDb) return serverDb;
  const settings = wizardDatabaseSettings();
  if (!settings) return null;
  const key = [
    settings.dbHost,
    settings.dbPort,
    settings.dbUser,
    settings.dbName,
  ].join('|');
  if (cachedDb.key === key && cachedDb.handle) return cachedDb.handle;
  if (cachedDb.handle) await cachedDb.handle.pool.end().catch(() => {});
  const { connect } = require('../lib/db');
  const handle = await connect(settings);
  cachedDb = { key, handle };
  return handle;
}

/**
 * Drop the cached wizard connection.
 *
 * Called when the configuration changes underneath it (the database step
 * repoints the file) and at the end of a test run.
 *
 * @returns {Promise<void>}
 */
async function closeWizardDb() {
  const handle = cachedDb.handle;
  cachedDb = { key: '', handle: null };
  if (handle) await handle.pool.end().catch(() => {});
}

/**
 * @param {{
 *   db: object|null,
 *   reload: () => Promise<{ok: true}>,
 * }} deps `reload` points the running application at the configuration the
 *   wizard just wrote; it is required, because a wizard that cannot finish
 *   itself would leave the operator with nothing to do but restart by hand.
 * @returns {import('express').Router}
 */
function createInitRouter({ db, reload }) {
  if (typeof reload !== 'function') {
    throw new Error('createInitRouter needs a reload function');
  }
  const router = express.Router();

  // --- the gate -------------------------------------------------------------
  // `status` stays open so the page can decide whether to show the wizard.
  // Every other step is refused once the instance is initialized — the setup
  // door closes itself when there is nothing left to set up.
  router.use(asyncHandler(async (req, res, next) => {
    if (req.path === '/status' && req.method === 'GET') return next();
    const status = await initStatus({ envFile: envFileOf(), db: await wizardDbOrNull(db) });
    if (status.initialized) {
      return res.status(404).json({ detail: 'Not found' });
    }
    return next();
  }));

  router.get('/status', asyncHandler(async (_req, res) => {
    return res.json(await initStatus({ envFile: envFileOf(), db: await wizardDbOrNull(db) }));
  }));

  // --- step 1: the database -------------------------------------------------
  router.post('/database', asyncHandler(async (req, res) => {
    const body = req.body || {};
    const host = String(body.host || '127.0.0.1').trim();
    const port = parseInt(body.port, 10) || 3306;
    const user = String(body.user || '').trim();
    const password = body.password === undefined ? '' : String(body.password);
    const database = String(body.database || '').trim();
    if (!user) return res.status(400).json({ detail: 'user required' });
    if (!database) return res.status(400).json({ detail: 'database required' });
    if (!/^[A-Za-z0-9_$-]+$/.test(database)) {
      return res.status(400).json({ detail: 'database name may only contain letters, digits, _ - $' });
    }

    // 1) does the connection work at all?
    let connection;
    try {
      connection = await mysql.createConnection({
        host,
        port,
        user,
        password,
        charset: 'utf8mb4_unicode_ci',
        connectTimeout: 5000,
      });
    } catch (error) {
      return res.status(400).json({ detail: 'Cannot connect to the database' });
    }

    // 2) create the schema and its tables.
    const pool = mysql.createPool({
      host,
      port,
      user,
      password,
      database,
      charset: 'utf8mb4_unicode_ci',
      dateStrings: true,
      waitForConnections: true,
      connectionLimit: 2,
    });
    try {
      const quoted = database.replace(/`/g, '``');
      await connection.query(
        `CREATE DATABASE IF NOT EXISTS \`${quoted}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`,
      );
      // `initSchema` speaks the app's own handle shape, not a raw pool.
      const { createDb } = require('../lib/db');
      const wizardDb = createDb(pool);
      await initSchema(wizardDb);
      await pool.end();
      pool.end = () => Promise.resolve();
    } catch (error) {
      await pool.end().catch(() => {});
      return res.status(400).json({ detail: `Cannot create the schema: ${error.message}` });
    } finally {
      await connection.end().catch(() => {});
    }

    // 3) record the connection in the environment file. The wizard's cached
    // connection pointed at the previous values and has to be rebuilt.
    await closeWizardDb();
    const envFile = envFileOf();
    // `.env.example` carries a development placeholder for `JWT_SECRET`.
    // Writing it here would make the instance *look* configured before the
    // seed step has generated the real key — and the wizard would close
    // itself. A real secret that is already present is left alone.
    const existingSecret = readEnvFile(envFile).JWT_SECRET || '';
    const keepsSecret =
      existingSecret.trim().length > 0 && !PLACEHOLDER_SECRETS.includes(existingSecret.trim());
    writeEnvFile(
      envFile,
      mergeEnv(envFile, {
        DB_HOST: host,
        DB_PORT: String(port),
        DB_USER: user,
        DB_PASSWORD: password,
        DB_NAME: database,
        ...(keepsSecret ? {} : { JWT_SECRET: '' }),
      }),
      templateFileOf(),
    );

    return res.json({ ok: true, database });
  }));

  // --- step 2: the platform administrator -----------------------------------
  router.post('/admin', asyncHandler(async (req, res) => {
    const body = req.body || {};
    const username = String(body.username || '').trim();
    const password = String(body.password || '');
    const email = body.email ? String(body.email).trim() : null;
    if (!username) return res.status(400).json({ detail: 'username required' });
    if (!isStrongPassword(password)) {
      return res.status(400).json({
        detail: `password must be at least ${MIN_PASSWORD_LENGTH} characters and contain letters and digits`,
      });
    }

    // Connect with the values this boot was given. The server's own handle
    // still points at the old schema until the restart.
    const settings = wizardDatabaseSettings();
    if (!settings) {
      return res.status(400).json({ detail: 'The database step has not run yet' });
    }
    const { connect } = require('../lib/db');
    const wizardDb = await connect(settings);

    try {
      // The account is a **platform administrator**: it lives on the wildcard
      // tenant and it may act across every tenant.
      //
      // It needs no tenant row. The wildcard is a scope, not a tenant — a
      // superadmin resolves to it (`resolveTenantFromUser`), so the account
      // is usable on an installation that has no tenants at all. And an
      // installation that has no tenants is the normal shape: the first
      // tenant is created from the platform console, by this account, after
      // they sign in.
      //
      // It used to be a tenant administrator in a tenant this step created
      // or reused. That made a tenant the entry point — an operator who
      // wanted the platform layer had to invent a tenant first, and the
      // tenant that appeared was then the one that owned the catalogue, the
      // sample assets and the first administrator. A tenant administrator
      // cannot reach the platform console either, so the operator had to go
      // and make a second account somewhere else.
      const taken = await wizardDb
        .prepare('SELECT id FROM users WHERE tenant_id = ? AND username = ?')
        .get(ALL_TENANTS, username);
      if (taken) {
        return res.status(409).json({ detail: 'That username is taken' });
      }

      // Hashed after the name is known to be free, and asynchronously: the
      // synchronous form would hold the event loop for the whole round.
      const passwordHash = await bcrypt.hash(password, 10);
      const inserted = await wizardDb
        .prepare(
          'INSERT INTO users (tenant_id, username, email, password_hash, role, is_active) VALUES (?, ?, ?, ?, ?, 1)',
        )
        .run(ALL_TENANTS, username, email, passwordHash, SUPERADMIN_ROLE);
      // Users are numbered by MySQL from 1 — a token can name this account
      // with a plain integer, with no string-id translation anywhere.
      const userId = Number(inserted.insertId ?? inserted.lastInsertRowid);

      return res.json({ ok: true, tenant_id: ALL_TENANTS, user_id: userId });
    } finally {
      await wizardDb.pool.end().catch(() => {});
    }
  }));

  // --- step 3: the seed, the hot reload and the secret -----------------------
  router.post('/seed', asyncHandler(async (_req, res) => {
    // The seed writes to the database the wizard is pointed at, so it needs
    // one. The `/database` step is what names it — without that step there is
    // no schema to seed, and the step has to say so rather than crash on a
    // missing name.
    //
    // The check lives here, in the route, rather than inside `runSeed`,
    // because `runSeed` has no way to answer: it is the one doing the
    // connecting. The `/admin` step above guards the same way.
    if (!wizardDatabaseSettings()) {
      return res.status(400).json({ detail: 'The database step has not run yet' });
    }
    if (!seedInFlight) {
      seedInFlight = runSeed().finally(() => {
        seedInFlight = null;
      });
    }
    return res.json(await seedInFlight);
  }));

  /**
   * Seed the catalogue, reload the application, then write the secret.
   *
   * The order is the whole point: the secret is what marks the instance as
   * initialized, so it is written last — a failure in any earlier step
   * leaves the wizard open and the operator able to try again.
   *
   * @returns {Promise<{ok: true, jwt_secret_written: true}>}
   */
  async function runSeed() {
    const envFile = envFileOf();
    const settings = wizardDatabaseSettings();
    if (!settings) {
      // The route above checks this too, but `runSeed` is what actually
      // connects — and `connect(null)` would fail deep inside the pool with
      // a message about a property of null. The wizard's own wording is the
      // useful one: the step that is missing is named.
      const error = new Error('The database step has not run yet');
      error.status = 400;
      throw error;
    }
    const { connect } = require('../lib/db');
    const wizardDb = await connect(settings);

    try {
      await initSchema(wizardDb);
      // The seed writes into a tenant: the catalogue, the sample assets, the
      // rows that hang off them. A fresh installation has **no tenant** — the
      // platform administrator creates the first one from the platform
      // console, after they sign in. So there is nothing to seed yet, and
      // the seed step says so instead of making a tenant nobody asked for.
      //
      // The administrator step has to have run before this one: it is what
      // makes the platform administrator, and without that account there is
      // nobody who can create the first tenant.
      const platformAdmin = await wizardDb
        .prepare('SELECT id FROM users WHERE role = ? AND tenant_id = ? LIMIT 1')
        .get(SUPERADMIN_ROLE, ALL_TENANTS);
      if (!platformAdmin) {
        const error = new Error('The administrator step has not run yet');
        error.status = 400;
        throw error;
      }

      const firstTenant = await wizardDb
        .prepare('SELECT id FROM tenants ORDER BY created_at ASC LIMIT 1')
        .get();
      if (firstTenant) {
        await seedDatabase(
          wizardDb,
          process.env.STORAGE_DIR || getConfig().storageDir,
          { tenantId: firstTenant.id },
        );
      } else {
        console.log('[init] no tenant yet — the catalogue is written when the first tenant is created');
      }
    } finally {
      await wizardDb.pool.end().catch(() => {});
    }

    // The application is moved onto the configured database here. It fails
    // loudly: the secret below is not written, so the instance stays
    // uninitialized and the wizard stays open.
    await reload();

    // The secret goes last, and an existing one is never rotated — rotating
    // it would invalidate every token already handed out.
    //
    // The placeholder is the one exception. It is not a key the operator
    // chose: it is the key this repository publishes, so an instance that
    // keeps it signs tokens anybody can forge. The database step already
    // treats it as "no key chosen yet" and clears it; the seed step has to
    // make the same call, or an operator who reaches the seed step with the
    // placeholder still in place finishes the wizard with a forgeable key
    // and never learns it.
    const latest = readEnvFile(envFile);
    const existingSecret = String(latest.JWT_SECRET || '').trim();
    const keepsSecret =
      existingSecret.length > 0 && !PLACEHOLDER_SECRETS.includes(existingSecret.trim());
    const jwtSecret = keepsSecret
      ? existingSecret
      : crypto.randomBytes(32).toString('hex');
    // The marker and the key are written together: from this moment the
    // setup door is closed, and the same file says so. `INITIALIZED` is the
    // authoritative lock — it is not derived from a key or a row, so it cannot
    // quietly reopen if one of them is later removed.
    writeEnvFile(
      envFile,
      mergeEnv(envFile, { JWT_SECRET: jwtSecret, INITIALIZED: 'true' }),
      templateFileOf(),
    );
    process.env.JWT_SECRET = jwtSecret;
    process.env.INITIALIZED = 'true';

    return { ok: true, jwt_secret_written: true, initialized: true };
  }

  // --- the preview ----------------------------------------------------------
  router.get('/env-preview', asyncHandler(async (_req, res) => {
    const env = readEnvFile(envFileOf());
    const masked = { ...env };
    for (const key of Object.keys(masked)) {
      if (/SECRET|PASSWORD|TOKEN/i.test(key) && masked[key]) {
        masked[key] = `${masked[key].slice(0, 4)}${'*'.repeat(8)}`;
      }
    }
    const content = Object.entries(masked)
      .map(([key, value]) => `${key}=${value}`)
      .join('\n');
    return res.json({ content: `${content}\n` });
  }));

  return router;
}

module.exports = createInitRouter;
module.exports.envFileOf = envFileOf;
module.exports.closeWizardDb = closeWizardDb;
