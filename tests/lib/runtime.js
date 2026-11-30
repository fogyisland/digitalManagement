/**
 * Runtime harness for the contract guard.
 *
 * Starts a real backend on an isolated database and storage directory and
 * points the frontend's own axios instance at it. The user's live
 * `backend/data/dam.db` is never touched: the server is spawned with
 * `DB_PATH` and `STORAGE_DIR` pointing at a fresh temp directory.
 *
 * The frontend API modules are imported **as they are** — the same
 * `src/api/client.ts` the browser loads — so a broken contract fails here
 * instead of in production.
 */

import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { registerHooks } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import dotenv from 'dotenv';
import mysql from 'mysql2/promise';
import bcrypt from 'bcryptjs';

/**
 * The account the contract run signs in as.
 *
 * The seed does **not** create accounts any more — the setup wizard does,
 * with the password the operator chooses. So the contract run has to make
 * its own administrator, the same way a real installation does: it writes
 * the tenant and the account into the throw-away schema itself.
 *
 * These are the values the runtime checks sign in with. They are not a
 * published default — they are this run's own account, in this run's own
 * throw-away schema, and the schema is dropped when the run ends.
 */
export const ADMIN_USERNAME = 'admin';
export const ADMIN_PASSWORD = 'Admin@123456';

/**
 * The repository root — two levels above `tests/lib/`.
 *
 * The backend reads its configuration from the `.env` file at the root, and
 * the guard starts the backend as a separate process, so the same file has
 * to be loaded here as well.
 */
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

dotenv.config({ path: path.join(REPO_ROOT, '.env') });

/**
 * Minimal `localStorage` stand-in — the client module reads tokens from it.
 *
 * `location` is a plain object on purpose: the client's 401 handler assigns
 * `location.href`, and in a browser that would navigate. Here it must not.
 *
 * `window` is here for zustand's `persist` middleware: it reads
 * `window.localStorage` (`createJSONStorage(() => window.localStorage)`),
 * not the bare global. Without a `window`, `persist` finds no storage at
 * all and quietly stops writing — the preference looks fine in the store
 * and never reaches disk, which is exactly the failure this harness has to
 * be able to see.
 */
export function installBrowserGlobals() {
  const store = new Map();
  globalThis.localStorage = {
    getItem: (key) => (store.has(key) ? store.get(key) : null),
    setItem: (key, value) => {
      store.set(key, String(value));
    },
    removeItem: (key) => {
      store.delete(key);
    },
    clear: () => {
      store.clear();
    },
  };
  globalThis.location = { pathname: '/', href: '' };
  globalThis.window = globalThis.window ?? {
    localStorage: globalThis.localStorage,
    location: globalThis.location,
    // zustand's `persist` subscribes to the storage event to sync across
    // tabs. A no-op listener is enough: nothing here has a second tab.
    addEventListener: () => {},
    removeEventListener: () => {},
  };
}

/**
 * Node's ESM resolver does not try extensions, and it knows nothing about the
 * `@/` alias the frontend uses. The frontend's API modules import each other
 * as `./client`, so teach the resolver to find `.ts` — and to turn `@/x` into
 * `<srcDir>/x`.
 *
 * `registerHooks` landed in Node 22.15, so the guard needs that or newer.
 * The repository declares no Node floor, which makes this the one place the
 * requirement is written down.
 *
 * @param {string} srcDir the frontend source root (`src/client`)
 */
export function installTypeScriptResolver(srcDir) {
  registerHooks({
    resolve(specifier, context, nextResolve) {
      // The alias first: `@/api/tenants` is a real module, not a relative
      // path, and Node would not know where to look.
      if (specifier.startsWith('@/')) {
        const base = path.join(srcDir, specifier.slice(2));
        const candidates = [base, `${base}.ts`, `${base}.tsx`, path.join(base, 'index.ts')];
        for (const candidate of candidates) {
          if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
            return nextResolve(pathToFileURL(candidate).href, context);
          }
        }
      }
      if (!specifier.startsWith('./') && !specifier.startsWith('../')) {
        return nextResolve(specifier, context);
      }
      try {
        return nextResolve(specifier, context);
      } catch (error) {
        if (/\.[cm]?[jt]sx?$/.test(specifier)) throw error;
        try {
          return nextResolve(`${specifier}.ts`, context);
        } catch {
          return nextResolve(`${specifier}.tsx`, context);
        }
      }
    },
  });
}

/**
 * Ask the OS for a port nobody is using.
 *
 * @returns {Promise<number>}
 */
export function findFreePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

/**
 * @param {number} ms
 * @returns {Promise<void>}
 */
export function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Poll `GET /api/health` until the server answers.
 *
 * The default budget is deliberately generous: the backend creates and
 * seeds a whole schema before it listens, and on a machine where a single
 * `CREATE TABLE` costs most of a second that is ~15 s of real work. A tight
 * timeout here produces a "did not become healthy" failure that says
 * nothing about the code.
 *
 * @param {number} port
 * @param {import('node:child_process').ChildProcess} child
 * @param {number} timeoutMs
 * @returns {Promise<void>}
 */
export async function waitForHealth(port, child, timeoutMs = 60000) {
  const deadline = Date.now() + timeoutMs;
  let lastError = 'no attempt made';
  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      throw new Error(`backend exited early with code ${child.exitCode}: ${lastError}`);
    }
    try {
      const response = await fetch(`http://127.0.0.1:${port}/api/health`);
      if (response.ok) {
        const body = await response.json();
        if (body && body.status === 'ok') return;
        lastError = `unexpected health payload: ${JSON.stringify(body)}`;
      } else {
        lastError = `health returned HTTP ${response.status}`;
      }
    } catch (error) {
      lastError = error instanceof Error ? error.message : String(error);
    }
    await sleep(150);
  }
  throw new Error(`backend did not become healthy within ${timeoutMs}ms: ${lastError}`);
}

/**
 * Give the throw-away instance its tenant and its administrator.
 *
 * The seed creates the catalogue, not an account: an account is the setup
 * wizard's job, and the wizard asks the operator for the password. A
 * contract run is not an operator — it has no wizard to walk through, and
 * the instance it boots is already configured — so it makes the account
 * itself, the way the wizard's administrator step does.
 *
 * The point of doing it here rather than letting the seed do it is exactly
 * the point of the change: **no account exists until somebody asks for
 * one.** A guard that got its administrator from the seed would not notice
 * a seed that grew an account back.
 *
 * Two accounts are made, because the instance has two doors:
 *
 *   - a **tenant administrator** on the `default` tenant, which is what the
 *     tenant-scoped checks sign in as;
 *   - a **platform administrator** on the wildcard tenant, which is what
 *     makes the instance report itself initialized — a fresh installation
 *     has no tenant at all, so the wizard's administrator step makes the
 *     platform one, and the first tenant is created from the platform
 *     console afterwards.
 *
 * @param {string} dbName the throw-away schema
 * @returns {Promise<{tenantId: string, platformUsername: string}>}
 */
export async function createContractAdministrator(dbName) {
  const connection = await mysql.createConnection({
    host: process.env.DB_HOST || '127.0.0.1',
    port: parseInt(process.env.DB_PORT || '3306', 10),
    user: process.env.DB_USER || 'root',
    password: process.env.DB_PASSWORD || '',
    database: dbName,
    charset: 'utf8mb4_unicode_ci',
  });
  try {
    await connection.query("SET time_zone = '+00:00'");
    const tenantId = 'default';
    await connection.query(
      'INSERT INTO tenants (id, name, slug, status) VALUES (?, ?, ?, ?) ' +
        'ON DUPLICATE KEY UPDATE name = VALUES(name)',
      [tenantId, '默认租户', tenantId, 'active'],
    );
    await connection.query(
      'INSERT INTO users (id, tenant_id, username, email, password_hash, role, is_active) ' +
        'VALUES (?, ?, ?, ?, ?, ?, 1) ' +
        'ON DUPLICATE KEY UPDATE password_hash = VALUES(password_hash), is_active = 1',
      [
        1, // users.id is an integer that starts at 1
        tenantId,
        ADMIN_USERNAME,
        'admin@contract.test',
        bcrypt.hashSync(ADMIN_PASSWORD, 10),
        'admin',
      ],
    );

    // The platform administrator: the wildcard tenant is a scope rather
    // than a tenant row, so no tenant row is needed for it.
    const platformUsername = 'contract-platform-admin';
    await connection.query(
      'INSERT INTO users (id, tenant_id, username, email, password_hash, role, is_active) ' +
        'VALUES (?, ?, ?, ?, ?, ?, 1) ' +
        'ON DUPLICATE KEY UPDATE password_hash = VALUES(password_hash), is_active = 1',
      [
        2,
        '*',
        platformUsername,
        'platform@contract.test',
        bcrypt.hashSync(ADMIN_PASSWORD, 10),
        'superadmin',
      ],
    );
    // The starter catalogue for the `default` tenant.
    //
    // The tenant is made here, after the boot — and the boot's seed found
    // no tenant, so it wrote nothing. Every other tenant gets its catalogue
    // when it is created (`createTenant` in `src/server/lib/tenant-registry.js`),
    // and this one was made by hand, so the hand has to finish the job.
    const { createDb, createPool } = await import('../../src/server/lib/db.js');
    const { seedCatalogue } = await import('../../src/server/lib/seed.js');
    const pool = createPool({
      dbHost: process.env.DB_HOST || '127.0.0.1',
      dbPort: parseInt(process.env.DB_PORT || '3306', 10),
      dbUser: process.env.DB_USER || 'root',
      dbPassword: process.env.DB_PASSWORD || '',
      dbName,
    });
    const db = createDb(pool);
    try {
      await seedCatalogue(db, tenantId);
    } finally {
      await pool.end();
    }

    return { tenantId, platformUsername };
  } finally {
    await connection.end();
  }
}
/**
 * Spawn the backend against a throw-away database and storage directory.
 *
 * @param {{backendEntry: string}} input
 * @returns {Promise<{port: number, origin: string, child: import('node:child_process').ChildProcess,
 *                    tmpRoot: string, log: () => string, stop: () => Promise<void>}>}
 */
export async function startBackend({ backendEntry }) {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'dam-contract-'));
  const storageDir = path.join(tmpRoot, 'storage');
  // The contract run gets its own schema on the MySQL server, so it never
  // touches the real library.
  const dbName = `dam_contract_${process.pid}_${Date.now().toString(36)}`;
  const port = await findFreePort();

  const child = spawn(process.execPath, [backendEntry], {
    env: {
      ...process.env,
      PORT: String(port),
      HOST: '127.0.0.1',
      DB_NAME: dbName,
      STORAGE_DIR: storageDir,
      JWT_SECRET: 'contract-test-secret',
      // The sample library is a first-boot convenience — a contract run
      // wants a deterministic, empty library.
      SEED_SAMPLE_ASSETS: '0',
      // The webhook endpoints of the contract run point at the loopback
      // interface, which the delivery guard refuses — it exists to stop the
      // server being talked into reaching an address only it can see. The
      // switch is off by default; the guard itself has its own tests.
      WEBHOOK_ALLOW_PRIVATE_TARGETS: '1',
      // The login door counts its failures, and a check has to see it lock.
      // With the production limit that check needs five attempts, and every
      // one of them lands in the request log.
      //
      // A low limit makes the check cheap: two attempts and the door is
      // shut. The behaviour under test is the same at any limit — the
      // limit is a number, not a behaviour.
      LOGIN_FAILURE_LIMIT: '2',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  let serverLog = '';
  child.stdout.on('data', (chunk) => {
    serverLog += chunk.toString();
  });
  child.stderr.on('data', (chunk) => {
    serverLog += chunk.toString();
  });

  const stop = async () => {
    child.kill();
    await new Promise((resolve) => {
      if (child.exitCode !== null) {
        resolve();
        return;
      }
      child.once('exit', resolve);
      setTimeout(resolve, 3000);
    });
    await dropSchema(dbName);
    // A failed cleanup must not mask the real test result.
    try {
      fs.rmSync(tmpRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    } catch (error) {
      console.warn(`could not remove the temp directory ${tmpRoot}:`, error);
    }
  };

  return {
    port,
    origin: `http://127.0.0.1:${port}`,
    child,
    tmpRoot,
    // The throw-away schema's name, so a check that needs to look at a row
    // where it lives can find it.
    dbName,
    log: () => serverLog,
    stop,
  };
}

/**
 * Run a query against the throw-away schema the contract run created.
 *
 * Some facts are only visible where the row lives: the tenant a row belongs
 * to is not in the DTO of a category, for instance. The check that needs it
 * asks here.
 *
 * ## The session clock has to be the server's
 *
 * The server's pool sets `time_zone = '+00:00'` on every connection, so the
 * timestamps it writes are UTC and the `NOW()` it compares against is UTC.
 * This helper talks to the same database from the outside, and the session
 * it gets inherits the **server's** timezone (`SYSTEM`) — local time.
 *
 * The two clocks are hours apart, and the difference is invisible until a
 * query has a window in it: `created_at >= DATE_SUB(NOW(), INTERVAL 1 HOUR)`
 * compares a UTC row against a local "now" that is eight hours ahead, and
 * every row falls outside the window. The query then answers "no calls were
 * made" about a log that is full of them.
 *
 * So the session here is set to UTC as well — the same clock the data was
 * written with.
 *
 * @param {string} dbName the schema the contract run created
 * @param {string} sql the statement
 * @param {unknown[]} [params]
 * @returns {Promise<any[]>} the rows
 */
export async function queryTestDb(dbName, sql, params = []) {
  const connection = await mysql.createConnection({
    host: process.env.DB_HOST || '127.0.0.1',
    port: parseInt(process.env.DB_PORT || '3306', 10),
    user: process.env.DB_USER || 'root',
    password: process.env.DB_PASSWORD || '',
    database: dbName,
    charset: 'utf8mb4_unicode_ci',
  });
  try {
    await connection.query("SET time_zone = '+00:00'");
    const [rows] = await connection.query(sql, params);
    return rows;
  } finally {
    await connection.end();
  }
}

/**
 * Drop the throw-away schema the contract run created.
 *
 * @param {string} dbName
 * @returns {Promise<void>}
 */
async function dropSchema(dbName) {
  const connection = await mysql.createConnection({
    host: process.env.DB_HOST || '127.0.0.1',
    port: parseInt(process.env.DB_PORT || '3306', 10),
    user: process.env.DB_USER || 'root',
    password: process.env.DB_PASSWORD || '',
    charset: 'utf8mb4_unicode_ci',
  });
  try {
    await connection.query(`DROP DATABASE IF EXISTS \`${dbName}\``);
  } finally {
    await connection.end();
  }
}

/**
 * Import a frontend API module by its path under `src/`.
 *
 * @param {string} srcDir
 * @param {string} relativePath e.g. `api/client.ts`
 * @returns {Promise<any>}
 */
export async function importFrontendModule(srcDir, relativePath) {
  const absolute = path.join(srcDir, relativePath);
  return import(pathToFileURL(absolute).href);
}

/**
 * Perform a raw HTTP request against the test server.
 *
 * The frontend's axios instance is not used here on purpose: a rejected
 * axios call triggers the client's logout side effect, which would clear the
 * stored tokens and make the rest of the run meaningless.
 *
 * @param {string} origin
 * @param {string} method
 * @param {string} urlPath
 * @param {{headers?: Record<string, string>, body?: unknown}} [options]
 * @returns {Promise<{status: number, body: any, headers: Record<string, string>}>}
 */
export async function rawRequest(origin, method, urlPath, options = {}) {
  const headers = { ...(options.headers || {}) };
  let body;
  if (options.body !== undefined) {
    if (typeof options.body === 'string') {
      body = options.body;
      headers['Content-Type'] = headers['Content-Type'] || 'application/json';
    } else {
      body = JSON.stringify(options.body);
      headers['Content-Type'] = headers['Content-Type'] || 'application/json';
    }
  }
  const response = await fetch(`${origin}${urlPath}`, { method, headers, body });
  const text = await response.text();
  let parsed = null;
  if (text.length > 0) {
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = text;
    }
  }
  // The headers travel with the answer: the cross-origin check has to look at
  // `Access-Control-Allow-Origin`, and the status alone says nothing about it.
  return {
    status: response.status,
    body: parsed,
    headers: Object.fromEntries(response.headers.entries()),
  };
}

/**
 * Assert that a request fails with a specific HTTP status.
 *
 * @param {Promise<any>} promise
 * @param {number} expected
 * @param {string} label
 * @returns {Promise<any>} the rejection, so the caller can inspect the body
 */
export async function expectStatus(promise, expected, label) {
  let error = null;
  try {
    await promise;
  } catch (caught) {
    error = caught;
  }
  if (error === null) {
    assert.fail(`${label}: expected HTTP ${expected}, but the request succeeded`);
  }
  const status = error && error.response ? error.response.status : null;
  assert.equal(status, expected, `${label}: expected HTTP ${expected}, got ${status}`);
  return error;
}

/**
 * Bytes that are guaranteed not to collide with another upload.
 *
 * The backend de-duplicates uploads by file hash, so two "different" files
 * with identical bytes would come back as the same asset.
 *
 * @param {string} seed
 * @param {number} length
 * @returns {Buffer}
 */
export function uniqueBytes(seed, length) {
  const out = Buffer.alloc(length);
  let offset = 0;
  let counter = 0;
  while (offset < length) {
    const block = crypto.createHash('sha256').update(`${seed}:${counter}`).digest();
    const take = Math.min(block.length, length - offset);
    block.copy(out, offset, 0, take);
    offset += take;
    counter += 1;
  }
  return out;
}

/**
 * @param {Buffer | string} value
 * @returns {string} the hex sha256 digest
 */
export function sha256(value) {
  return crypto.createHash('sha256').update(value).digest('hex');
}

/**
 * A 1×1 PNG — and a *decodable* one.
 *
 * The bytes are the ones sharp itself writes, so every chunk carries the CRC
 * that libpng checks. A hand-written PNG that only looks right is worse than
 * no PNG at all: sharp refuses it, the thumbnail is never written, and the
 * refusal is swallowed as "non-fatal" — so the upload path passes while the
 * thumbnail path is never exercised at all.
 */
export const TINY_PNG = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
  0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4,
  0x89, 0x00, 0x00, 0x00, 0x09, 0x70, 0x48, 0x59,
  0x73, 0x00, 0x00, 0x03, 0xe8, 0x00, 0x00, 0x03,
  0xe8, 0x01, 0xb5, 0x7b, 0x52, 0x6b, 0x00, 0x00,
  0x00, 0x0d, 0x49, 0x44, 0x41, 0x54, 0x08, 0xd7,
  0x63, 0x60, 0x60, 0x60, 0x60, 0x00, 0x00, 0x00,
  0x05, 0x00, 0x01, 0x5e, 0xf3, 0x2a, 0x3a, 0x00,
  0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae,
  0x42, 0x60, 0x82,
]);

/**
 * The frontend modules the runtime checks drive.
 *
 * @param {string} srcDir
 * @returns {Promise<Record<string, any>>}
 */
export async function loadFrontendApis(srcDir) {
  const [
    client,
    auth,
    assets,
    users,
    tags,
    categories,
    apikeys,
    webhooks,
    tenants,
    tenantStore,
    mcp,
    platform,
    audit,
    settings,
    comfyNodes,
    format,
    errors,
    tenantWrite,
    chunkedUpload,
    pagination,
    appStore,
  ] =
    await Promise.all([
      importFrontendModule(srcDir, 'api/client.ts'),
      importFrontendModule(srcDir, 'api/auth.ts'),
      importFrontendModule(srcDir, 'api/assets.ts'),
      importFrontendModule(srcDir, 'api/users.ts'),
      importFrontendModule(srcDir, 'api/tags.ts'),
      importFrontendModule(srcDir, 'api/categories.ts'),
      importFrontendModule(srcDir, 'api/apikeys.ts'),
      importFrontendModule(srcDir, 'api/webhooks.ts'),
      importFrontendModule(srcDir, 'api/tenants.ts'),
      importFrontendModule(srcDir, 'stores/tenantStore.ts'),
      importFrontendModule(srcDir, 'api/mcp.ts'),
      importFrontendModule(srcDir, 'api/platform.ts'),
      importFrontendModule(srcDir, 'api/audit.ts'),
      importFrontendModule(srcDir, 'api/settings.ts'),
      importFrontendModule(srcDir, 'api/comfyNodes.ts'),
      importFrontendModule(srcDir, 'utils/format.ts'),
      importFrontendModule(srcDir, 'utils/errors.ts'),
      importFrontendModule(srcDir, 'hooks/useTenantWrite.ts'),
      importFrontendModule(srcDir, 'hooks/useChunkedUpload.ts'),
      importFrontendModule(srcDir, 'utils/pagination.ts'),
      importFrontendModule(srcDir, 'stores/appStore.ts'),
    ]);

  return {
    client,
    authApi: auth.authApi,
    assetsApi: assets.assetsApi,
    usersApi: users.usersApi,
    tagsApi: tags.tagsApi,
    categoriesApi: categories.categoriesApi,
    apiKeysApi: apikeys.apiKeysApi,
    webhooksApi: webhooks.webhooksApi,
    tenantsApi: tenants.tenantsApi,
    // The MCP tokens — the credential an AI client carries.
    mcpApi: mcp.mcpApi,
    // The platform layer — the desk one layer above the tenants.
    platformApi: platform.platformApi,
    // The tenant's own trail — what its people changed.
    auditApi: audit.auditApi,
    // The instance's own settings — the address it answers at.
    settingsApi: settings.settingsApi,
    // The ComfyUI installations that push assets into this tenant.
    comfyNodesApi: comfyNodes.comfyNodesApi,
    // The one place the interface turns a timestamp into something a person
    // reads — the time helpers the whole front end shares.
    formatUtils: format,
    // The one place the interface turns a failure into something a person
    // reads — including the refusals the backend named.
    errorUtils: errors,
    // The rule for "can this be written right now", and the judgment behind
    // it as a plain function.
    tenantWrite: tenantWrite.tenantWriteState,
    // The chunked upload path — the slicing and the threshold, as plain
    // functions, and the whole walk as one call.
    chunkedUpload: {
      shouldChunk: chunkedUpload.shouldChunk,
      sliceFile: chunkedUpload.sliceFile,
      uploadFile: chunkedUpload.uploadFile,
      thresholdBytes: chunkedUpload.CHUNK_THRESHOLD_BYTES,
    },
    // The paging arithmetic — "which page" translated into the two numbers
    // the list endpoints want.
    pagination: {
      pageToOffset: pagination.pageToOffset,
      lastPage: pagination.lastPage,
      clampPage: pagination.clampPage,
      defaultPageSize: pagination.DEFAULT_PAGE_SIZE,
    },
    // The tenant context store — the piece the UI picks a tenant through.
    tenantStore: tenantStore.useTenantStore,
    // The instance-wide preferences — the sidebar's collapsed state, kept
    // in localStorage so it survives a reload.
    appStore: appStore.useAppStore,
    // The import / job helpers live outside the `assetsApi` object — they are
    // standalone functions in the same module.
    importUrlByUrl: assets.importUrlByUrl,
    lookupComfyUiJob: assets.lookupComfyUiJob,
    registerAssetByComfyJob: assets.registerAssetByComfyJob,
  };
}
