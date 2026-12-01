'use strict';

/**
 * Initialisation state and the `.env` file.
 *
 * A fresh installation has no configuration yet, so the wizard is what turns
 * one into a working instance: it tests the database, creates the platform
 * administrator, then writes the secrets. Everything that touches the
 * environment file lives here — the routes only decide *when* to call it.
 *
 * The environment file path is configurable (`ENV_FILE`) so the test suite
 * can exercise the wizard without ever writing the developer's real `.env`.
 */

const fs = require('fs');
const path = require('path');
const { PLACEHOLDER_SECRETS } = require('../config');
const { SUPERADMIN_ROLE } = require('./tenant');

/**
 * Read a `.env` file into an object.
 *
 * Only `KEY=value` lines are read; comments and blank lines are skipped, and
 * a `#` inside a value is kept because only a *leading* `#` starts a comment.
 * A missing file is an empty configuration, not an error — that is exactly
 * the state a fresh installation is in.
 *
 * @param {string} file
 * @returns {Record<string, string>}
 */
function readEnvFile(file) {
  if (!fs.existsSync(file)) return {};
  const text = fs.readFileSync(file, 'utf8');
  const values = {};
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) continue;
    let value = line.slice(eq + 1).trim();
    // A quoted value is taken literally; an unquoted one ends at an
    // unescaped `#` (an inline comment).
    const quote = value[0];
    if ((quote === '"' || quote === "'") && value.lastIndexOf(quote) > 0) {
      value = value.slice(1, value.lastIndexOf(quote));
    } else {
      const hash = value.indexOf(' #');
      if (hash !== -1) value = value.slice(0, hash).trim();
    }
    values[key] = value;
  }
  return values;
}

/**
 * The template the wizard fills in.
 *
 * `.env.example` is the skeleton: its key order and its comments are kept so
 * the file the wizard writes explains itself. A key that is in the template
 * keeps its comment; a key that is not is appended in a small trailing block.
 *
 * @param {Record<string, string>} values
 * @param {string} [templateFile]
 * @returns {string}
 */
function renderEnv(values, templateFile) {
  const template = templateFile && fs.existsSync(templateFile)
    ? fs.readFileSync(templateFile, 'utf8')
    : '';
  const written = new Set();
  const lines = template.split(/\r?\n/).map((line) => {
    const match = /^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/.exec(line);
    if (!match) return line;
    const key = match[1];
    written.add(key);
    const value = Object.prototype.hasOwnProperty.call(values, key)
      ? values[key]
      : match[2];
    return `${key}=${value}`;
  });

  const extra = Object.keys(values).filter((key) => !written.has(key));
  if (extra.length > 0) {
    lines.push('', '# --- Added by the setup wizard ----------------------------------------------');
    for (const key of extra) lines.push(`${key}=${values[key]}`);
  }
  return `${lines.join('\n').replace(/\n+$/, '')}\n`;
}

/**
 * Write the environment file atomically.
 *
 * A half-written `.env` would leave the next boot with a broken
 * configuration, so the content goes to a temporary file first and is then
 * renamed over the original — a rename is atomic on every platform this
 * project runs on.
 *
 * The content is rendered *before* anything is opened, so a template that
 * cannot be read fails with the existing file untouched. And if the swap
 * itself fails, the staged file is removed: a leftover `<file>.tmp` next to
 * the real one looks like a configuration somebody wrote, and an operator
 * recovering from a failed setup has no way to tell which one the server
 * reads.
 *
 * @param {string} file
 * @param {Record<string, string>} values
 * @param {string} [templateFile]
 * @returns {void}
 */
function writeEnvFile(file, values, templateFile) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const content = renderEnv(values, templateFile);
  const tmp = `${file}.tmp`;
  // `mode: 0o600` — the file holds the signing key and the database
  // password, so it must not be group- or world-readable.
  fs.writeFileSync(tmp, content, { encoding: 'utf8', mode: 0o600 });
  try {
    fs.renameSync(tmp, file);
  } catch (error) {
    // The staged copy is dead weight once the swap has failed, and leaving it
    // behind is worse than a failed write: the operator gets two files and no
    // way to tell which one won. A removal that itself fails must not hide
    // the original error, so it is logged and dropped.
    try {
      fs.rmSync(tmp, { force: true });
    } catch (cleanupError) {
      console.warn('[init] could not remove the staged env file:', cleanupError.message);
    }
    throw error;
  }
}

/**
 * The values the wizard writes, with the current file as the base.
 *
 * @param {string} file
 * @param {Record<string, string>} patch
 * @returns {Record<string, string>}
 */
function mergeEnv(file, patch) {
  return { ...readEnvFile(file), ...patch };
}

/**
 * The signing key this instance runs with, wherever it comes from.
 *
 * A deployment that configures through container environment variables never
 * writes the file, so the process environment counts; an installation that
 * ran the wizard keeps the key in the file. Both are the same fact — *this
 * instance has a signing key* — and it is the one the boot and the wizard
 * both have to agree on.
 *
 * They used to answer it differently: the boot accepted the process
 * environment, the wizard only looked at the file. A container deployment
 * therefore booted as a working instance while the wizard reported it as
 * uninitialized — the front end sent every user to the setup wizard, and the
 * wizard's own endpoints stayed open on a live instance, where the database
 * step can repoint the whole thing. One helper, one answer.
 *
 * ## The placeholder is not a key
 *
 * The project ships a public signing key so that a fresh checkout boots
 * without a readme. **Public** means it is in the repository, so an
 * instance that runs with it signs tokens anybody can forge.
 *
 * So the placeholder does not count as a key. A fresh install that ships
 * with it has *no* key, which is the truth, and the truth is what lets the
 * wizard offer to replace it. Counting the placeholder as a key would say
 * "this instance is configured" about an instance that is signing
 * forgeable tokens, and the wizard would never ask.
 *
 * @param {string} envFile
 * @returns {string} the key, or an empty string when there is none
 */
function effectiveSecret(envFile) {
  const fromProcess = String(process.env.JWT_SECRET || '').trim();
  if (fromProcess.length > 0 && !PLACEHOLDER_SECRETS.includes(fromProcess)) {
    return fromProcess;
  }
  const env = readEnvFile(envFile);
  const fromFile = typeof env.JWT_SECRET === 'string' ? env.JWT_SECRET.trim() : '';
  if (fromFile.length === 0 || PLACEHOLDER_SECRETS.includes(fromFile)) return '';
  return fromFile;
}

/**
 * Is this installation set up?
 *
 * The spec's two conditions, both required: the instance carries a non-empty
 * signing key, **and** the database already has a tenant. Either one alone is
 * a half-finished wizard, and the wizard has to be resumable from that state.
 *
 * The database is allowed to be unreachable here: an installation whose
 * database is not set up yet is by definition not initialized, and this is
 * called on the wizard's first page.
 *
 * @param {{envFile: string, db?: object}} input
 * @returns {Promise<boolean>}
 */
async function isInitialized({ envFile, db }) {
  if (initializedMarker(envFile)) return true;
  if (effectiveSecret(envFile).length === 0) return false;
  if (!db) return false;
  try {
    const row = await db.prepare('SELECT COUNT(*) AS c FROM tenants').get();
    return Number(row.c) > 0;
  } catch (error) {
    // No `tenants` table yet — the schema has not been created. That is a
    // "no", not a failure of the check.
    return false;
  }
}

/**
 * Has this installation been configured at all?
 *
 * The one marker the boot can read before the database is reachable: a
 * signing key, from the environment file or from the process environment.
 * A fresh checkout has neither, so it boots into the wizard instead of
 * seeding a library nobody asked for.
 *
 * @param {string} envFile
 * @returns {boolean}
 */
function hasConfiguration(envFile) {
  return effectiveSecret(envFile).length > 0;
}

/**
 * Which wizard steps are already done.
 *
 * `initialized` is the spec's combined condition; the steps let the wizard
 * resume in the middle without asking the operator to redo a step.
 *
 * ## Each step reports on what that step did
 *
 * The steps used to be reported as a chain, and the chain was a knot.
 *
 * `database` was `hasDatabase && hasTenant`. `hasDatabase` means "the
 * environment file names a schema" — that is what the database step
 * writes. `hasTenant` means "a tenant row exists" — and a tenant row is
 * created by the **administrator** step, one step later.
 *
 * So after the database step succeeded, `steps.database` was `false`: the
 * very step that had just run reported itself as unfinished. The wizard
 * opens on the first unfinished step, so it opened on the database form
 * again — a form for a database that already existed.
 *
 * And the operator could not get past it. The administrator step refuses
 * with "The database step has not run yet" while the database step has not
 * reported itself as done, and the database step did not report itself as
 * done because it was waiting for a tenant. Each step waited for the
 * other.
 *
 * So each step now answers for itself:
 *
 *   - `database` — the schema is written down. The database step's whole
 *     job.
 *   - `admin` — a platform administrator exists. The administrator step's
 *     whole job.
 *   - `seed` — there is a signing key. The seed step's whole job.
 *
 * ## And `initialized` asks for all three
 *
 * `initialized` used to be `hasSecret && hasTenant`, on the reasoning that
 * a tenant implied an administrator — because the seed created one
 * whenever the tenant had no users.
 *
 * The seed does not create accounts any more. So a tenant can exist
 * without an administrator, and such an instance is a locked door: a
 * database, a signing key, and no way in. The wizard was closed on it, so
 * the only way out — the wizard's administrator step — was closed too.
 *
 * So `initialized` asks for an administrator as well. Until there is one,
 * the wizard stays open, and the operator can walk through the
 * administrator step to make one.
 *
 * ## And a tenant is not part of the gate
 *
 * The gate used to ask for a tenant as well, because the administrator step
 * created one — so a tenant was the entry point to the whole instance.
 *
 * It is not any more. The administrator step makes a **platform
 * administrator**: a user with the role `superadmin` on the wildcard tenant.
 * The wildcard is a scope rather than a tenant row, so the account is
 * usable on an installation that has no tenants — which is exactly the
 * shape of a fresh one. The first tenant is created from the platform
 * console, by that administrator, after they sign in.
 *
 * So an instance with a signing key and a platform administrator is
 * **initialized**, tenant or no tenant. Requiring a tenant would leave the
 * wizard open on an instance that is perfectly usable, and the operator
 * would be invited to make a second platform administrator.
 *
 * @param {{envFile: string, db?: object}} input
 * @returns {Promise<{initialized: boolean, steps: {database: boolean, admin: boolean, seed: boolean}}>}
 */
async function initStatus({ envFile, db }) {
  const env = readEnvFile(envFile);
  // The same precedence the wizard's own connection uses: the process
  // environment first, the file as the fallback. A deployment that hands the
  // schema to the process — a container, a service manager — has named its
  // database, and the wizard has to know it is the same database the server
  // is serving. Reading only the file made the wizard offer to repoint a
  // live instance at whatever the file happened to say.
  const hasDatabase = Boolean(
    String(process.env.DB_NAME || env.DB_NAME || '').trim(),
  );
  // The same answer the boot gives — see `effectiveSecret`. A deployment
  // that configures through the environment has a signing key whether or not
  // a file was ever written, and an instance with one is not a fresh
  // installation the wizard should be offering to set up again.
  const hasSecret = effectiveSecret(envFile).length > 0;

  let hasPlatformAdmin = false;
  if (db) {
    try {
      // The platform administrator: a user with the role `superadmin`. It
      // lives on the wildcard tenant, which is a scope and not a tenant
      // row — so an installation with **no tenants at all** can still have
      // one, and can still be initialized.
      //
      // The wizard predates any credential: it counts across every tenant
      // on purpose, because it is the step that creates the first one.
      // tenant-lint: allow the wizard runs before any credential exists
      const admins = await db
        .prepare('SELECT COUNT(*) AS c FROM users WHERE role = ?')
        .get(SUPERADMIN_ROLE);
      hasPlatformAdmin = Number(admins.c) > 0;
    } catch (error) {
      // The schema does not exist yet.
      hasPlatformAdmin = false;
    }
  }

  return {
    // An instance is finished when it has a signing key **and a platform
    // administrator**. The administrator used to be the last thing missing:
    // the seed created one whenever the tenant had no users, so a tenant
    // implied an administrator.
    //
    // The seed does not create accounts any more — the wizard does, with the
    // password the operator chooses. So an instance can have a database and
    // a signing key and no way in. That is a locked door: the wizard's
    // administrator step is the only way out of it, so the wizard has to
    // stay open until it has been used.
    //
    // A **tenant** is not part of the gate. The wizard's administrator is a
    // platform administrator — a superadmin on the wildcard tenant — and it
    // needs no tenant to exist. The first tenant is created from the
    // platform console afterwards.
    // The explicit marker wins; without it, the two conditions still have to
    // hold, so an installation set up by an older release stays locked.
    initialized: initializedMarker(envFile) || (hasSecret && hasPlatformAdmin),
    steps: {
      database: hasDatabase,
      admin: hasPlatformAdmin,
      seed: hasSecret,
    },
  };
}

/**
 * A strong-enough administrator password: at least ten characters, with at
 * least one letter and one digit.
 *
 * @param {unknown} password
 * @returns {boolean}
 */
function isStrongPassword(password) {
  const value = String(password || '');
  return value.length >= 10 && /[A-Za-z]/.test(value) && /\d/.test(value);
}

/**
 * The keys the wizard owns. Everything else in the file is a template
 * default and must not overwrite what the process was started with.
 */
const WIZARD_ENV_KEYS = [
  'DB_HOST',
  'DB_PORT',
  'DB_USER',
  'DB_PASSWORD',
  'DB_NAME',
  'JWT_SECRET',
  'INITIALIZED',
];

/**
 * The explicit lock the wizard writes when it finishes.
 *
 * Deriving "set up" from a signing key plus an administrator row is a guess
 * about two other things; this marker is the answer itself. Once it is `true`
 * the setup wizard is closed for good, even if a later check would have
 * disagreed. An operator who wants to re-run setup removes the line by hand —
 * which is the deliberate act it should be.
 *
 * @param {string} envFile
 * @returns {boolean}
 */
function initializedMarker(envFile) {
  const fromProcess = String(process.env.INITIALIZED || '').trim().toLowerCase();
  if (fromProcess === 'true') return true;
  const env = readEnvFile(envFile);
  return String(env.INITIALIZED || '').trim().toLowerCase() === 'true';
}

/**
 * Apply the wizard-owned keys of an environment file to this process.
 *
 * The file the wizard writes is rendered from `.env.example`, so it carries
 * every template default (`PORT`, `HOST`, `STORAGE_DIR`, ...). Copying the
 * whole file into `process.env` would overwrite values the operator
 * injected through the shell or the container — the hot reload would move
 * the application's storage directory out from under it. Only the six keys
 * the wizard owns are applied.
 *
 * @param {string} envFile
 * @returns {void}
 */
function applyEnvToProcess(envFile) {
  const values = readEnvFile(envFile);
  for (const key of WIZARD_ENV_KEYS) {
    if (Object.prototype.hasOwnProperty.call(values, key)) {
      process.env[key] = values[key];
    }
  }
}

module.exports = {
  readEnvFile,
  renderEnv,
  effectiveSecret,
  initializedMarker,
  hasConfiguration,
  writeEnvFile,
  mergeEnv,
  applyEnvToProcess,
  isInitialized,
  initStatus,
  isStrongPassword,
};
