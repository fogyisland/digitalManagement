/**
 * Front ↔ back API contract guard.
 *
 * Run with `npm test` from `frontend/`. Two independent checks run back to
 * back; both must pass.
 *
 * ---------------------------------------------------------------------------
 * Part A — static route lint
 * ---------------------------------------------------------------------------
 * The backend's route table is **derived from the source**, not hard-coded:
 * `backend/src/server.js` mounts router factories, each factory file
 * registers `router.<verb>('<path>')`. `tests/lib/backend-routes.js` puts
 * those three facts together and checks the wiring in both directions — a
 * route file nobody mounts, a factory without a file, a router mounted
 * outside an `/api` namespace, a literal path shadowed by a parameterised
 * one — all fail the run.
 *
 * Every HTTP call site in `src/` is then matched against that table.
 *
 * The check that matters most: the axios instance in `src/api/client.ts`
 * already points at `/api/v1`, so a call site that *also* carries the prefix
 * would be sent to `/api/v1/api/v1/...` and answer 404. That was the state
 * of the whole legacy API layer — every login, list and upload silently
 * 404'd. A path that still carries the prefix is a hard failure here, and a
 * call site with **no** matching backend route is a hard failure too. There
 * is no allow-list of known gaps any more: the frontend and the backend are
 * one system, so a gap between them is a bug, not a to-do item.
 *
 * Call sites whose path is built at runtime cannot be checked statically.
 * They are counted and listed — separated into the ones that merely forward a
 * parameter and the ones that name a route the check cannot resolve — so the
 * summary never claims more coverage than it has.
 *
 * ---------------------------------------------------------------------------
 * Part B — runtime integration
 * ---------------------------------------------------------------------------
 * A real backend is started on an isolated database and storage directory,
 * and the frontend's own API modules are imported and driven against it:
 * login, token rotation, the list endpoints, the multipart upload under the
 * backend's `files` field name, the three deletion states, the chunked
 * upload, the import-by-URL guard, the delivery API and its scopes.
 *
 * This is the part that would have caught the original double-prefix bug
 * and the `file` vs `files` multipart mismatch — both of which are silent
 * at compile time and fatal at runtime.
 *
 * The instance serves the pages from the same port, so the way it delivers
 * the front end is part of the contract too: the shell must not be cached
 * (it names the hashed chunks), the chunks must be, and a chunk that is gone
 * must answer 404 rather than a page of HTML. Those checks need the built
 * front end and step aside — loudly — on a tree that has never been built.
 *
 * The user's live `backend/data/dam.db` is never touched: the server is
 * spawned with `DB_PATH` and `STORAGE_DIR` pointing at a fresh temp dir.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  ADMIN_NAMESPACE,
  buildRouteIndex,
  findShadowingProblems,
  parseBackendRoutes,
} from './lib/backend-routes.js';
import { parseFrontendCallSites } from './lib/frontend-calls.js';
import {
  createContractAdministrator,
  installBrowserGlobals,
  installTypeScriptResolver,
  loadFrontendApis,
  startBackend,
  waitForHealth,
} from './lib/runtime.js';
import { runRuntimeChecks } from './lib/runtime-checks.js';
import { runStaticHostingChecks } from './lib/runtime-checks-static.js';
import { loadInitSteps } from './lib/runtime-checks-init.js';
import { describeExemptions, findUnscopedQueries } from './lib/tenant-lint.js';
import { findComposedClauseProblems } from './lib/tenant-clause-fixtures.js';
import { findEventVocabularyDrift } from './lib/event-parity.js';
import { MAX_SOURCE_LINES, findOversizedFiles } from './lib/file-size.js';
import { findInitTokenStorageProblems } from './lib/init-token-storage.js';
import {
  INIT_TOKEN_STORAGE_CASES,
  findInitTokenStorageFixtureProblems,
} from './lib/init-token-storage-fixtures.js';
import { findSpaRouteCollisions, parseSpaRoutes } from './lib/spa-routes.js';
import { SPA_ROUTE_CASES, findSpaRouteFixtureProblems } from './lib/spa-route-fixtures.js';
import { findHintTriggerProblems } from './lib/hint-trigger.js';
import { HINT_TRIGGER_CASES, findHintTriggerFixtureProblems } from './lib/hint-trigger-fixtures.js';
import { findErrorSurfaceProblems } from './lib/error-surface.js';
import { findUnhandledRejectionProblems } from './lib/unhandled-rejection.js';
import {
  UNHANDLED_REJECTION_CASES,
  findUnhandledRejectionFixtureProblems,
} from './lib/unhandled-rejection-fixtures.js';
import { findRecycleBinProblems } from './lib/recycle-bin.js';
import { RECYCLE_BIN_CASES, findRecycleBinFixtureProblems } from './lib/recycle-bin-fixtures.js';
import { findJobIdSearchProblems } from './lib/job-id-search.js';
import { JOB_ID_SEARCH_CASES, findJobIdSearchFixtureProblems } from './lib/job-id-search-fixtures.js';
import { findRedirectBackProblems } from './lib/redirect-back.js';
import {
  REDIRECT_BACK_CASES,
  findRedirectBackFixtureProblems,
} from './lib/redirect-back-fixtures.js';
import { findTenantSwitchProblems } from './lib/tenant-switch.js';
import {
  TENANT_SWITCH_CASES,
  findTenantSwitchFixtureProblems,
} from './lib/tenant-switch-fixtures.js';
import { findEmptySearchProblems } from './lib/empty-search.js';
import {
  EMPTY_SEARCH_CASES,
  findEmptySearchFixtureProblems,
} from './lib/empty-search-fixtures.js';
import { findSignInDoorProblems } from './lib/sign-in-door.js';
import {
  SIGN_IN_DOOR_CASES,
  findSignInDoorFixtureProblems,
} from './lib/sign-in-door-fixtures.js';
import { findUserFilterProblems } from './lib/user-filter.js';
import {
  USER_FILTER_CASES,
  findUserFilterFixtureProblems,
} from './lib/user-filter-fixtures.js';
import { findWriteRoleGateProblems } from './lib/write-role-gate.js';
import {
  WRITE_ROLE_GATE_CASES,
  findWriteRoleGateFixtureProblems,
} from './lib/write-role-gate-fixtures.js';
import { findPagedListProblems } from './lib/paged-list.js';
import { PAGED_LIST_CASES, findPagedListFixtureProblems } from './lib/paged-list-fixtures.js';
import { findTenantNameProblems } from './lib/tenant-name.js';
import {
  TENANT_NAME_CASES,
  findTenantNameFixtureProblems,
} from './lib/tenant-name-fixtures.js';
import { findFilterEnumProblems } from './lib/filter-enum.js';
import { findUndefinedReferences } from './lib/undefined-references.js';
import {
  FILTER_ENUM_CASES,
  findFilterEnumFixtureProblems,
} from './lib/filter-enum-fixtures.js';
import { findDeleteBodyProblems } from './lib/delete-body.js';
import {
  DELETE_BODY_CASES,
  findDeleteBodyFixtureProblems,
} from './lib/delete-body-fixtures.js';
import { findDocumentedFieldProblems } from './lib/documented-field.js';
import {
  DOCUMENTED_FIELD_CASES,
  findDocumentedFieldFixtureProblems,
} from './lib/documented-field-fixtures.js';
import { findPersistedPreferenceProblems } from './lib/persisted-preference.js';
import {
  PERSISTED_PREFERENCE_CASES,
  findPersistedPreferenceFixtureProblems,
} from './lib/persisted-preference-fixtures.js';
import { findUploadTypeParityProblems } from './lib/upload-type-parity.js';
import {
  UPLOAD_TYPE_PARITY_CASES,
  findUploadTypeParityFixtureProblems,
} from './lib/upload-type-parity-fixtures.js';
import { findDeadComponentProblems } from './lib/dead-component.js';
import {
  DEAD_COMPONENT_CASES,
  findDeadComponentFixtureProblems,
} from './lib/dead-component-fixtures.js';
import { ERROR_SURFACE_CASES, findErrorSurfaceFixtureProblems } from './lib/error-surface-fixtures.js';
import { findSilentFailureProblems } from './lib/silent-failure.js';
import {
  SILENT_FAILURE_CASES,
  findSilentFailureFixtureProblems,
} from './lib/silent-failure-fixtures.js';
import { findSwallowedFailureProblems } from './lib/swallowed-failure.js';
import {
  SWALLOWED_FAILURE_CASES,
  findSwallowedFailureFixtureProblems,
} from './lib/swallowed-failure-fixtures.js';
import { findAssetEditProblems } from './lib/asset-edit-surface.js';
import {
  ASSET_EDIT_CASES,
  findAssetEditFixtureProblems,
} from './lib/asset-edit-surface-fixtures.js';
import { findChunkedUploadProblems } from './lib/chunked-upload-surface.js';
import {
  CHUNKED_UPLOAD_CASES,
  findChunkedUploadFixtureProblems,
} from './lib/chunked-upload-surface-fixtures.js';
import {
  MINIMUM_LINKS,
  findDeadLinkProblems,
  parseInternalLinks,
} from './lib/frontend-links.js';
import {
  FRONTEND_LINK_CASES,
  findFrontendLinkFixtureProblems,
} from './lib/frontend-link-fixtures.js';
import { findSpecProblems, readSpec, specOperations } from './lib/openapi-contract.js';
import { findAdminGuardProblems } from './lib/admin-guard.js';
import {
  ADMIN_GUARD_CASES,
  findAdminGuardFixtureProblems,
} from './lib/admin-guard-fixtures.js';
import {
  SOURCE_SCAN_CASES,
  findSourceScanFixtureProblems,
} from './lib/source-scan-fixtures.js';
import { findFixedSchemaProblems } from './lib/fixed-schema.js';
import {
  FIXED_SCHEMA_CASES,
  findFixedSchemaFixtureProblems,
} from './lib/fixed-schema-fixtures.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');
const BACKEND_SRC = path.join(REPO_ROOT, 'src', 'server', 'server.js');
const BACKEND_ROUTES = path.join(REPO_ROOT, 'src', 'server', 'routes');
const SERVER_DIR = path.join(REPO_ROOT, 'src', 'server');
const SPEC_FILE = path.join(SERVER_DIR, 'openapi.yaml');
const SRC_DIR = path.join(REPO_ROOT, 'src', 'client');
const INIT_DIR = path.join(SRC_DIR, 'pages', 'init');

/* ==========================================================================
   Part A — static route lint
   ========================================================================== */

/**
 * Check the shared axios instance still points at the namespace the backend
 * mounts the admin API under.
 *
 * @param {string[]} violations
 */
function checkBaseUrl(violations) {
  const clientSource = fs.readFileSync(path.join(SRC_DIR, 'api', 'client.ts'), 'utf8');
  const match = /baseURL\s*:\s*(['"`])([^'"`]+)\1/.exec(clientSource);
  if (match === null) {
    violations.push('src/api/client.ts — no baseURL found on the shared axios instance');
    return;
  }
  if (match[2] !== ADMIN_NAMESPACE) {
    violations.push(
      `src/api/client.ts baseURL is "${match[2]}" — expected "${ADMIN_NAMESPACE}"`,
    );
  }
}

/**
 * Run Part A.
 *
 * @returns {{callSites: number, backendRoutes: number, dynamic: number, forwarded: number}}
 */
function runStaticLint() {
  // Every scanner in this guard reads the masked copy of the source. A mask
  // that stops too early does not report a problem — it reports *less*, and
  // a check that looks at half a file looks exactly like a file with nothing
  // in it. The fixtures pin the mask's behaviour in both directions.
  const scanFixtureProblems = findSourceScanFixtureProblems();
  assert.deepEqual(
    scanFixtureProblems,
    [],
    `the source scanner mis-read a fixture:\n` +
      scanFixtureProblems.map((v) => `  - ${v}`).join('\n'),
  );
  console.log(
    `source masking OK — comments, strings and regular expressions are blanked ` +
      `out correctly (${SOURCE_SCAN_CASES.length} fixtures)`,
  );

  const { routes, problems, mounts, uiRoutes } = parseBackendRoutes({
    serverFile: BACKEND_SRC,
    routesDir: BACKEND_ROUTES,
    repoRoot: REPO_ROOT,
  });

  // The specification the instance serves. It is read once, here, because
  // two rules below need it: the one that checks the route table and the
  // one that checks what a DELETE says it sends.
  const spec = readSpec(SPEC_FILE);

  const violations = [...problems];
  violations.push(...findShadowingProblems(routes));

  const index = buildRouteIndex(routes, ADMIN_NAMESPACE);
  const { sites, skipped } = parseFrontendCallSites({ srcDir: SRC_DIR, repoRoot: REPO_ROOT });

  for (const site of sites) {
    const where = `${site.file}:${site.line}`;

    if (site.method === 'PATCH') {
      violations.push(`${where} uses PATCH — the backend serves no PATCH route`);
      continue;
    }

    if (site.rawPath.startsWith('/api/v1')) {
      violations.push(
        `${where} path "${site.rawPath}" still carries the /api/v1 prefix — ` +
          'the axios instance already points there, so the request resolves to ' +
          `/api/v1${site.rawPath} and answers 404`,
      );
      continue;
    }

    const key = `${site.method} ${site.path}`;
    if (!index.has(key)) {
      violations.push(`${where} ${site.method} ${site.path} — no matching backend route`);
    }
  }

  checkBaseUrl(violations);

  assert.deepEqual(
    violations,
    [],
    `API contract lint failed:\n${violations.map((v) => `  - ${v}`).join('\n')}`,
  );

  // Every business query has to carry the tenant condition. This is the
  // half of the multi-tenant design that does not rely on a handler
  // remembering: the SQL is read as text and a missing `tenant_id` fails the
  // build, naming the file and line.
  const unscoped = findUnscopedQueries({ srcDir: SERVER_DIR, repoRoot: REPO_ROOT });
  assert.deepEqual(
    unscoped,
    [],
    `tenant-scope lint failed (add "tenant_id" to the query, or list it as an ` +
      `exemption with a reason):\n${unscoped.map((v) => `  - ${v}`).join('\n')}`,
  );
  console.log(
    `tenant-scope lint OK — every business query names a tenant ` +
      `(${describeExemptions().length} exemption(s))`,
  );

  // The text check above cannot see a condition assembled at runtime. Where a
  // statement defers to a builder via the `-- tenant` marker, the builder
  // itself is audited: the tenant fragment has to be the one the conditions
  // are joined onto, and no fragment may carry a bare OR that escapes it. The
  // fixtures under `tests/fixtures/tenant-lint/` are the rule's own tests —
  // without them a rule that silently stopped matching would look like a pass.
  const composed = findComposedClauseProblems();
  assert.deepEqual(
    composed,
    [],
    `tenant composed-clause lint failed:\n${composed.map((v) => `  - ${v}`).join('\n')}`,
  );
  console.log('tenant composed-clause lint OK — every marker-bearing builder is auditable');

  // A source file nobody can hold in their head is the file nobody reviews.
  // The limit is the project's own (CLAUDE.md §1.3), checked over the server
  // source — the half this plan grew past it.
  const oversized = findOversizedFiles({ dirs: [SERVER_DIR], repoRoot: REPO_ROOT });
  assert.deepEqual(
    oversized,
    [],
    `source file length lint failed (split the file; the limit is ${MAX_SOURCE_LINES} lines):\n` +
      oversized.map((entry) => `  - ${entry.file} — ${entry.lines} lines`).join('\n'),
  );
  console.log(`source file length OK — every server file is within ${MAX_SOURCE_LINES} lines`);

  // The webhook vocabulary exists twice — once in the backend, once in the
  // frontend — and the two have to agree: an event the UI offers but the
  // backend rejects is a subscription the user can never fix, and an event
  // the backend sends but the UI never offers is invisible.
  const drift = findEventVocabularyDrift({ repoRoot: REPO_ROOT });
  assert.deepEqual(
    drift,
    [],
    `webhook event vocabulary drift:\n${drift.map((v) => `  - ${v}`).join('\n')}`,
  );
  console.log('event vocabulary parity OK — backend and frontend agree');

  // The init token is the credential that creates the platform administrator.
  // It is minted per boot and handed over once, on the console — so it must
  // not be parked anywhere a later script or a later tab can read it. The
  // fixtures pin the rule in both directions: a storage write is a violation,
  // a comment that merely names `localStorage` is not.
  const fixtureDrift = findInitTokenStorageFixtureProblems();
  assert.deepEqual(
    fixtureDrift,
    [],
    `the init-token storage rule mis-read a fixture:\n` +
      fixtureDrift.map((v) => `  - ${v}`).join('\n'),
  );
  const storedTokens = findInitTokenStorageProblems({
    initDir: INIT_DIR,
    repoRoot: REPO_ROOT,
  });
  assert.deepEqual(
    storedTokens,
    [],
    `wizard storage lint failed:\n${storedTokens.map((v) => `  - ${v}`).join('\n')}`,
  );
  console.log(
    `wizard storage OK — the setup pages keep their values in memory ` +
      `(${INIT_TOKEN_STORAGE_CASES.length} fixtures)`,
  );

  // A page and a mounted router cannot share a path. The server answers the
  // path it owns first, so the page works on the click and 404s (or 405s, or
  // answers JSON) on the reload — a page nobody can bookmark or share.
  const spaFixtureProblems = findSpaRouteFixtureProblems();
  assert.deepEqual(
    spaFixtureProblems,
    [],
    `the SPA route rule mis-read a fixture:\n` +
      spaFixtureProblems.map((v) => `  - ${v}`).join('\n'),
  );
  const routerFile = path.join(SRC_DIR, 'router.tsx');
  const spaRoutes = parseSpaRoutes({ routerFile });
  const collisions = findSpaRouteCollisions({
    spaRoutes,
    mounts,
    routerLabel: 'src/client/router.tsx',
  });
  assert.deepEqual(
    collisions,
    [],
    `SPA route lint failed (a page may not live on a path the server mounts):\n` +
      collisions.map((v) => `  - ${v}`).join('\n'),
  );
  console.log(
    `SPA route lint OK — ${spaRoutes.length} page paths, none on a mounted path ` +
      `(${SPA_ROUTE_CASES.length} fixtures)`,
  );

  // A link in the interface is a promise. The SPA answers every unknown path
  // with its own "not found" page, so a link to somewhere that does not
  // exist comes back as HTTP 200 and a dead end. The settings page used to
  // advertise `/docs` as "Swagger UI" for an address nothing ever served.
  const linkFixtureProblems = findFrontendLinkFixtureProblems();
  assert.deepEqual(
    linkFixtureProblems,
    [],
    `the internal-link rule mis-read a fixture:\n` +
      linkFixtureProblems.map((v) => `  - ${v}`).join('\n'),
  );
  const { links, skipped: skippedLinks } = parseInternalLinks({ srcDir: SRC_DIR });
  assert.ok(
    links.length >= MINIMUM_LINKS,
    `the internal-link lint found ${links.length} link(s) — a scan that finds ` +
      `almost nothing is not a scan, it is a rule that stopped working`,
  );
  const deadLinks = findDeadLinkProblems({
    links,
    spaRoutes,
    backendRoutes: routes,
    mounts,
    uiRoutes,
    staticRoots: [path.join(REPO_ROOT, 'public'), path.join(REPO_ROOT, 'dist')],
  });
  assert.deepEqual(
    deadLinks,
    [],
    `internal-link lint failed (a link may not point at a place that does not exist):\n` +
      deadLinks.map((v) => `  - ${v}`).join('\n'),
  );
  console.log(
    `internal-link lint OK — ${links.length} link(s), all of them lead somewhere ` +
      `(${FRONTEND_LINK_CASES.length} fixtures)`,
  );

  // A page's own "just in case" guard must not be stricter than the server
  // it talks to. The backend's `adminRequired` and the router's `AdminOnly`
  // both admit the platform administrator; a guard that admits only the
  // tenant administrator turns them away with a panel that says the account
  // has no permission here.
  const adminGuardFixtureProblems = findAdminGuardFixtureProblems();
  assert.deepEqual(
    adminGuardFixtureProblems,
    [],
    `the admin-guard rule mis-read a fixture:\n` +
      adminGuardFixtureProblems.map((v) => `  - ${v}`).join('\n'),
  );
  const adminGuardProblems = findAdminGuardProblems({ srcDir: SRC_DIR });
  assert.deepEqual(
    adminGuardProblems,
    [],
    `admin-guard lint failed (a page's guard may not be stricter than the server):\n` +
      adminGuardProblems.map((v) => `  - ${v}`).join('\n'),
  );
  console.log(
    `admin-guard lint OK — the pages' own guards admit the same administrators ` +
      `the server does (${ADMIN_GUARD_CASES.length} fixtures)`,
  );

  // A button that is greyed out and cannot say why is a dead end: the reader
  // sees a disabled control and no reason. The browser gives a disabled form
  // control no mouse events, so a tooltip attached to the control itself
  // disappears exactly when it is needed. The rule renders the shared
  // primitive and looks at where antd actually attaches the tooltip — the
  // fixtures pin it in both directions.
  const hintFixtureProblems = findHintTriggerFixtureProblems();
  assert.deepEqual(
    hintFixtureProblems,
    [],
    `the hint-trigger rule mis-read a fixture:\n` +
      hintFixtureProblems.map((v) => `  - ${v}`).join('\n'),
  );
  const hintProblems = findHintTriggerProblems({
    repoRoot: REPO_ROOT,
    hintFile: path.join(SRC_DIR, 'components', 'ui', 'Hint.tsx'),
  });
  assert.deepEqual(
    hintProblems,
    [],
    `hint-trigger lint failed:\n${hintProblems.map((v) => `  - ${v}`).join('\n')}`,
  );
  console.log(
    'hint trigger OK — a disabled button still has something that can explain it ' +
      `(${HINT_TRIGGER_CASES.length} fixtures)`,
  );

  // The backend speaks English; the front end speaks Chinese — and the
  // translation happens in exactly one place, `describeError`. A page that
  // shows the error without going through it puts the raw sentence back in
  // front of the reader. The rule reads the syntax tree and checks that the
  // caught error only ever reaches the reader through a translator; the
  // fixtures pin it in both directions.
  const errorSurfaceFixtureProblems = findErrorSurfaceFixtureProblems();
  assert.deepEqual(
    errorSurfaceFixtureProblems,
    [],
    `the error-surface rule mis-read a fixture:\n` +
      errorSurfaceFixtureProblems.map((v) => `  - ${v}`).join('\n'),
  );
  const errorSurfaceProblems = findErrorSurfaceProblems({ srcDir: SRC_DIR, repoRoot: REPO_ROOT });
  assert.deepEqual(
    errorSurfaceProblems,
    [],
    `error-surface lint failed (an error may only reach the reader through ` +
      `describeError()):\n${errorSurfaceProblems.map((v) => `  - ${v}`).join('\n')}`,
  );
  console.log(
    'error surface OK — every backend error reaches the reader in Chinese ' +
      `(${ERROR_SURFACE_CASES.length} fixtures)`,
  );

  // An `await` that nothing catches is a failure the reader never hears
  // about: the rejection reaches the event loop, the console prints a
  // stack, and the form sits there as if it had worked.
  //
  // Only the UI layer is in view. The transport layer (`src/client/api/`)
  // is *supposed* to reject — that is how the failure reaches the caller
  // who will report it — so it is not scanned here.
  //
  // The fixtures pin the rule in both directions first: a rule that stops
  // reporting anything looks exactly like a rule that is working.
  const unhandledRejectionFixtureProblems = findUnhandledRejectionFixtureProblems();
  assert.deepEqual(
    unhandledRejectionFixtureProblems,
    [],
    `the unhandled-rejection rule mis-read a fixture:\n` +
      unhandledRejectionFixtureProblems.map((v) => `  - ${v}`).join('\n'),
  );
  const unhandledRejectionProblems = findUnhandledRejectionProblems({
    srcDirs: [path.join(SRC_DIR, 'pages'), path.join(SRC_DIR, 'components')],
    repoRoot: REPO_ROOT,
  });
  assert.deepEqual(
    unhandledRejectionProblems,
    [],
    `unhandled-rejection lint failed (an awaited failure must be caught and ` +
      `reported with describeError()):\n${unhandledRejectionProblems.map((v) => `  - ${v}`).join('\n')}`,
  );
  console.log(
    'unhandled rejections OK — every awaited failure is caught ' +
      `(${UNHANDLED_REJECTION_CASES.length} fixtures)`,
  );

  // A promise the interface makes to the reader has to be a path that
  // exists. The asset library says a deleted asset can be restored "from the
  // recycle bin at any time" — so the library has to be able to list the
  // trashed assets and to bring one back. It could not: the only page that
  // called the restore endpoint was not even mounted on a route.
  //
  // The fixtures pin the rule in both directions first: a rule that stops
  // reporting anything looks exactly like a rule that is working.
  const recycleFixtureProblems = findRecycleBinFixtureProblems();
  assert.deepEqual(
    recycleFixtureProblems,
    [],
    `the recycle-bin rule mis-read a fixture:\n` +
      recycleFixtureProblems.map((v) => `  - ${v}`).join('\n'),
  );
  const recycleProblems = findRecycleBinProblems({
    repoRoot: REPO_ROOT,
    file: path.join(SRC_DIR, 'pages', 'Library.tsx'),
  });
  assert.deepEqual(
    recycleProblems,
    [],
    `recycle-bin lint failed (the page must be able to list the trashed assets ` +
      `and to restore one):\n${recycleProblems.map((v) => `  - ${v}`).join('\n')}`,
  );
  console.log(
    'recycle bin OK — the asset library can reach the trash, restore from it and empty it ' +
      `(${RECYCLE_BIN_CASES.length} fixtures)`,
  );

  // "在 Jobs 中反查" is a button on the asset detail page, and the search
  // box promises "按 job_id 或标题搜索". Both are promises that the job id
  // can be looked up — and the page used to stuff it into the free-text
  // search, which does not look at the job id at all. So the button led
  // to an empty list.
  //
  // The fixtures pin the rule in both directions first: a rule that stops
  // reporting anything looks exactly like a rule that is working.
  const jobIdFixtureProblems = findJobIdSearchFixtureProblems();
  assert.deepEqual(
    jobIdFixtureProblems,
    [],
    `the job-id search rule mis-read a fixture:\n` +
      jobIdFixtureProblems.map((v) => `  - ${v}`).join('\n'),
  );
  const jobIdProblems = findJobIdSearchProblems({ repoRoot: REPO_ROOT });
  assert.deepEqual(
    jobIdProblems,
    [],
    `job-id search lint failed (the page must send the backend's job_id filter, ` +
      `not the free-text search):\n${jobIdProblems.map((v) => `  - ${v}`).join('\n')}`,
  );
  console.log(
    'job id search OK — "在 Jobs 中反查" finds the job it was sent ' +
      `(${JOB_ID_SEARCH_CASES.length} fixtures)`,
  );

  // A guard that sends the reader to the login page has to say where they
  // came from — otherwise the login page, which is already waiting for that
  // address, returns them to the home page and the page they wanted is
  // gone.
  //
  // The fixtures pin the rule in both directions first: a rule that stops
  // reporting anything looks exactly like a rule that is working.
  const redirectBackFixtureProblems = findRedirectBackFixtureProblems();
  assert.deepEqual(
    redirectBackFixtureProblems,
    [],
    `the redirect-back rule mis-read a fixture:\n` +
      redirectBackFixtureProblems.map((v) => `  - ${v}`).join('\n'),
  );
  const redirectBackProblems = findRedirectBackProblems({ repoRoot: REPO_ROOT });
  assert.deepEqual(
    redirectBackProblems,
    [],
    `redirect-back lint failed (a guard must carry the address the reader wanted):\n` +
      redirectBackProblems.map((v) => `  - ${v}`).join('\n'),
  );
  console.log(
    'redirect back OK — signing in returns the reader to the page they wanted ' +
      `(${REDIRECT_BACK_CASES.length} fixtures)`,
  );

  // Switching tenants has to change what the page shows. The same address
  // answers a different tenant once the `X-Tenant` header changes, so a
  // fetch that does not name the tenant keeps the previous tenant's rows
  // on screen under the new tenant's name.
  //
  // The fixtures pin the rule in both directions first: a rule that stops
  // reporting anything looks exactly like a rule that is working.
  const tenantSwitchFixtureProblems = findTenantSwitchFixtureProblems();
  assert.deepEqual(
    tenantSwitchFixtureProblems,
    [],
    `the tenant-switch rule mis-read a fixture:\n` +
      tenantSwitchFixtureProblems.map((v) => `  - ${v}`).join('\n'),
  );
  const tenantSwitchProblems = findTenantSwitchProblems({ repoRoot: REPO_ROOT });
  assert.deepEqual(
    tenantSwitchProblems,
    [],
    `tenant-switch lint failed (a fetch must follow the tenant it reads for):\n` +
      tenantSwitchProblems.map((v) => `  - ${v}`).join('\n'),
  );
  console.log(
    'tenant switch OK — the pages that read a tenant follow it when it changes ' +
      `(${TENANT_SWITCH_CASES.length} fixtures)`,
  );

  // Pressing Enter on an empty search box has to do something. The header
  // search and the library page's own search box are the same box seen from
  // two places, and they used to disagree: the library page read an empty
  // keyword as "cancelled the search", the header read it as "nothing to
  // do" — so the reader cleared the box and pressed Enter, and the page
  // stayed where it was with no word about it.
  //
  // The fixtures pin the rule in both directions first: a rule that stops
  // reporting anything looks exactly like a rule that is working.
  const emptySearchFixtureProblems = findEmptySearchFixtureProblems();
  assert.deepEqual(
    emptySearchFixtureProblems,
    [],
    `the empty-search rule mis-read a fixture:\n` +
      emptySearchFixtureProblems.map((v) => `  - ${v}`).join('\n'),
  );
  const emptySearchProblems = findEmptySearchProblems({ repoRoot: REPO_ROOT });
  assert.deepEqual(
    emptySearchProblems,
    [],
    `empty-search lint failed (an empty search is a cancelled search):\n` +
      emptySearchProblems.map((v) => `  - ${v}`).join('\n'),
  );
  console.log(
    'empty search OK — an empty keyword cancels the search instead of doing nothing ' +
      `(${EMPTY_SEARCH_CASES.length} fixtures)`,
  );

  // A reader whose session just ended is sent back to the door that will
  // let them back in. This instance has two, and the server refuses a
  // platform administrator at the tenant one — so sending every expired
  // session to `/login` dropped them at a door that turned them away and
  // told them to go and find the other one.
  //
  // The fixtures pin the rule in both directions first: a rule that stops
  // reporting anything looks exactly like a rule that is working.
  const signInDoorFixtureProblems = findSignInDoorFixtureProblems();
  assert.deepEqual(
    signInDoorFixtureProblems,
    [],
    `the sign-in-door rule mis-read a fixture:\n` +
      signInDoorFixtureProblems.map((v) => `  - ${v}`).join('\n'),
  );
  const signInDoorProblems = findSignInDoorProblems({ repoRoot: REPO_ROOT });
  assert.deepEqual(
    signInDoorProblems,
    [],
    `sign-in-door lint failed (an expired session goes back to the door that opens):\n` +
      signInDoorProblems.map((v) => `  - ${v}`).join('\n'),
  );
  console.log(
    'sign-in door OK — an expired session goes back to the door for the layer it was on ' +
      `(${SIGN_IN_DOOR_CASES.length} fixtures)`,
  );

  // A filter the backend accepts is a filter the reader can use. The user
  // directory sent only a keyword, so an administrator looking for "the
  // disabled editors" had no way to ask for them — the two filters the
  // backend has had all along sat there unused.
  //
  // The fixtures pin the rule in both directions first: a rule that stops
  // reporting anything looks exactly like a rule that is working.
  const userFilterFixtureProblems = findUserFilterFixtureProblems();
  assert.deepEqual(
    userFilterFixtureProblems,
    [],
    `the user-filter rule mis-read a fixture:\n` +
      userFilterFixtureProblems.map((v) => `  - ${v}`).join('\n'),
  );
  const userFilterProblems = findUserFilterProblems({ repoRoot: REPO_ROOT });
  assert.deepEqual(
    userFilterProblems,
    [],
    `user-filter lint failed (a filter the backend accepts has to be reachable):\n` +
      userFilterProblems.map((v) => `  - ${v}`).join('\n'),
  );
  console.log(
    'user filters OK — the user directory can narrow by role and status, as the backend allows ' +
      `(${USER_FILTER_CASES.length} fixtures)`,
  );

  // Every write route carries a role gate. The HTTP write routes took
  // `authRequired(db)`, which asks one question — "is this a signed-in
  // account?" — and no second one. A viewer holding an ordinary session
  // token could upload an asset, change one, delete one, mint an API key and
  // create a webhook. The interface hid those buttons; the server did not
  // refuse them.
  //
  // The fixtures pin the rule in both directions first: a rule that stops
  // reporting anything looks exactly like a rule that is working.
  const writeRoleGateFixtureProblems = findWriteRoleGateFixtureProblems();
  assert.deepEqual(
    writeRoleGateFixtureProblems,
    [],
    `the write-role-gate rule mis-read a fixture:\n` +
      writeRoleGateFixtureProblems.map((v) => `  - ${v}`).join('\n'),
  );
  const writeRoleGateProblems = findWriteRoleGateProblems({ repoRoot: REPO_ROOT });
  assert.deepEqual(
    writeRoleGateProblems,
    [],
    `write-role-gate lint failed (a write route answers to any signed-in account without a gate):\n` +
      writeRoleGateProblems.map((v) => `  - ${v}`).join('\n'),
  );
  console.log(
    'write role gates OK — every write route carries the gate its role level calls for ' +
      `(${WRITE_ROLE_GATE_CASES.length} fixtures)`,
  );

  // The platform pages show a tenant to a person, and a person reads a name,
  // not an id. The account directory and the traffic log used to fall back to
  // the raw id when the tenant registry could not be read — and said nothing,
  // so a failed read looked exactly like a tenant whose name was `a1b2c3d4`.
  // The audit page printed the id straight from the record.
  //
  // The fixtures pin the rule in both directions first: a rule that stops
  // reporting anything looks exactly like a rule that is working.
  const tenantNameFixtureProblems = findTenantNameFixtureProblems();
  assert.deepEqual(
    tenantNameFixtureProblems,
    [],
    `the tenant-name rule mis-read a fixture:\n` +
      tenantNameFixtureProblems.map((v) => `  - ${v}`).join('\n'),
  );
  const tenantNameProblems = findTenantNameProblems({ repoRoot: REPO_ROOT });
  assert.deepEqual(
    tenantNameProblems,
    [],
    `tenant-name lint failed (a tenant is shown to a person, and a person reads a name):\n` +
      tenantNameProblems.map((v) => `  - ${v}`).join('\n'),
  );
  console.log(
    'tenant names OK — the platform pages show a tenant by name, and say when the name could not ' +
      `be read (${TENANT_NAME_CASES.length} fixtures)`,
  );

  // An `enum` in the API document is a promise: the parameter accepts these
  // values. The traffic log broke it — the document offered `2xx`, `3xx`,
  // `4xx` and `5xx`, and the handler had no `3xx` branch. An unknown filter
  // falls through to "no filter", and "no filter" is the range `0`–`0`,
  // which switches the SQL status condition off entirely. So
  // `status_class=3xx` returned **every request** — the 200s, the 400s, the
  // 500s, all of it — with a `total` that matched and nothing in the answer
  // saying the filter had been ignored.
  //
  // That is the worst shape a filter can have. A filter that returns more
  // than the unfiltered call does not look broken; it looks like a quiet
  // period, and the reader concludes the opposite of the truth.
  //
  // The fixtures pin the rule in both directions first: a rule that stops
  // reporting anything looks exactly like a rule that is working.
  const filterEnumFixtureProblems = findFilterEnumFixtureProblems();
  assert.deepEqual(
    filterEnumFixtureProblems,
    [],
    `the filter-enum rule mis-read a fixture:\n` +
      filterEnumFixtureProblems.map((v) => `  - ${v}`).join('\n'),
  );
  const filterEnumProblems = findFilterEnumProblems({ repoRoot: REPO_ROOT });
  assert.deepEqual(
    filterEnumProblems,
    [],
    `filter-enum lint failed (a filter the document offers has to filter):\n` +
      filterEnumProblems.map((v) => `  - ${v}`).join('\n'),
  );
  console.log(
    'filter enums OK — every value a filter offers filters, and a filter that matches nothing ' +
      `says so (${FILTER_ENUM_CASES.length} fixtures)`,
  );

  // 服务端引用了一个不存在的名字。
  //
  // 这不是「文档与实现不一致」，是**代码本身会抛异常**：重构时删掉一个
  // import，函数体里还在用它，`node -e require(...)` 照样打印 loads ok，
  // 因为函数体没被执行。四条校验（语法、类型、路由表、单元测试）都能放它
  // 过去，最后是用户点一下按钮收到 500。
  const undefinedRefs = findUndefinedReferences({ repoRoot: REPO_ROOT });
  assert.deepEqual(
    undefinedRefs,
    [],
    'undefined-reference lint failed (a name used but never defined):\n' +
      undefinedRefs.map((v) => `  - ${v}`).join('\n'),
  );
  console.log('undefined references OK — every name used in src/server exists');

  // A DELETE that answers with no body must not be documented as one that
  // does. Seven of them said `200` with `{ok: true}` in the document while
  // the server answered `204` — so a caller written to the document waited
  // for a body that never came, and `response.json()` threw on the empty
  // answer.
  //
  // The eighth DELETE is the other way round: it answers with a body, and
  // the document now says so.
  const deleteBodyFixtureProblems = findDeleteBodyFixtureProblems();
  assert.deepEqual(
    deleteBodyFixtureProblems,
    [],
    `the delete-body rule mis-read a fixture:\n` +
      deleteBodyFixtureProblems.map((v) => `  - ${v}`).join('\n'),
  );
  const deleteBodyProblems = findDeleteBodyProblems({ spec, repoRoot: REPO_ROOT });
  assert.deepEqual(
    deleteBodyProblems,
    [],
    `delete-body lint failed (a response that promises a body has to send one):\n` +
      deleteBodyProblems.map((v) => `  - ${v}`).join('\n'),
  );
  console.log(
    'delete bodies OK — every DELETE documents the body it actually sends ' +
      `(${DELETE_BODY_CASES.length} fixtures)`,
  );

  // A field the document promises has to be a field the handler reads.
  //
  // The ingest door — the one an external system comes back to say what it
  // knows about the file it produced — documented a `metadata` object and
  // the handler took it out of the request body and dropped it. The caller
  // got a success and the asset got nothing. That is a document that lies,
  // which is worse than no document: a caller written to it waits for a
  // promise nobody keeps.
  //
  // The other way round was true too: the handler read four fields the
  // document never mentioned, so a caller written to the document never
  // found out they existed.
  //
  // The rule reads both whitelists from the source — the handler's own
  // destructuring and the document's own properties — so neither one can
  // drift without the rule noticing.
  const documentedFieldFixtureProblems = findDocumentedFieldFixtureProblems();
  assert.deepEqual(
    documentedFieldFixtureProblems,
    [],
    `the documented-field rule mis-read a fixture:\n` +
      documentedFieldFixtureProblems.map((v) => `  - ${v}`).join('\n'),
  );
  const documentedFieldProblems = findDocumentedFieldProblems({ spec, repoRoot: REPO_ROOT });
  assert.deepEqual(
    documentedFieldProblems,
    [],
    `documented-field lint failed (a field the document promises has to be a field the handler reads):\n` +
      documentedFieldProblems.map((v) => `  - ${v}`).join('\n'),
  );
  console.log(
    'documented fields OK — every field the document promises is one the handler reads, ' +
      `and every field the handler reads is one the document names (${DOCUMENTED_FIELD_CASES.length} fixtures)`,
  );

  // A test suite that works in a schema of its own must get a schema of its
  // own **per run**. A name written out is the same in every process, so two
  // runs work in the same tables: they overwrite each other's rows and drop
  // each other's tables mid-run, and the failure looks like a product defect
  // — a `Duplicate key name` on a table nobody asked to be created twice.
  //
  // It was found by running the suite twice at once, which is what a
  // developer and a CI job at the same time do.
  const fixedSchemaFixtureProblems = findFixedSchemaFixtureProblems();
  assert.deepEqual(
    fixedSchemaFixtureProblems,
    [],
    `the fixed-schema rule mis-read a fixture:\n` +
      fixedSchemaFixtureProblems.map((v) => `  - ${v}`).join('\n'),
  );
  const fixedSchemaProblems = findFixedSchemaProblems({
    dir: path.join(REPO_ROOT, 'tests', 'backend'),
  });
  assert.deepEqual(
    fixedSchemaProblems,
    [],
    `fixed-schema lint failed (a suite's schema must belong to that run alone):\n` +
      fixedSchemaProblems.map((v) => `  - ${v}`).join('\n'),
  );
  console.log(
    'suite schemas OK — every test suite works in a schema no other run uses ' +
      `(${FIXED_SCHEMA_CASES.length} fixtures)`,
  );

  // The library stores what it is given and serves it back from this
  // origin, so there is a list of what may be stored at all. The interface
  // carries a copy of that list — the file picker's `accept`, the filter on
  // a dropped file, the sentence in the panel.
  //
  // The two copies have to say the same thing. They used not to: the
  // interface judged a file by the browser's content type (`f.type`), the
  // library judges it by the extension, and `image/svg+xml` passed the
  // interface and was refused by the library. So the picker offered a file
  // the upload could not deliver.
  //
  // The fixtures pin the rule in both directions first: a rule that stops
  // reporting anything looks exactly like a rule that is working.
  const uploadTypeParityFixtureProblems = findUploadTypeParityFixtureProblems();
  assert.deepEqual(
    uploadTypeParityFixtureProblems,
    [],
    `the upload-type-parity rule mis-read a fixture:\n` +
      uploadTypeParityFixtureProblems.map((v) => `  - ${v}`).join('\n'),
  );
  const uploadTypeParityProblems = findUploadTypeParityProblems({ repoRoot: REPO_ROOT });
  assert.deepEqual(
    uploadTypeParityProblems,
    [],
    `upload-type-parity lint failed (the interface and the library have to accept the same files):\n` +
      uploadTypeParityProblems.map((v) => `  - ${v}`).join('\n'),
  );
  console.log(
    'upload types OK — the interface and the library accept the same files, and the picker judges ' +
      `by extension (${UPLOAD_TYPE_PARITY_CASES.length} fixtures)`,
  );

  // A list that says how many rows there are has to let the reader reach
  // them. The platform's account directory and its traffic log both had a
  // total in their heading and a first window in their table — and no way
  // to ask for the next one, so the rows past the first window did not
  // exist for the reader.
  //
  // The fixtures pin the rule in both directions first: a rule that stops
  // reporting anything looks exactly like a rule that is working.
  const pagedListFixtureProblems = findPagedListFixtureProblems();
  assert.deepEqual(
    pagedListFixtureProblems,
    [],
    `the paged-list rule mis-read a fixture:\n` +
      pagedListFixtureProblems.map((v) => `  - ${v}`).join('\n'),
  );
  const pagedListProblems = findPagedListProblems({ repoRoot: REPO_ROOT, srcDir: SRC_DIR });
  assert.deepEqual(
    pagedListProblems,
    [],
    `paged-list lint failed (a list that reports a total must let the reader reach ` +
      `the rows past the first window):\n${pagedListProblems.map((v) => `  - ${v}`).join('\n')}`,
  );
  console.log(
    'paged lists OK — every list that reports a total can be paged through ' +
      `(${PAGED_LIST_CASES.length} fixtures)`,
  );

  // A preference that is written down and never read back is a preference
  // the reader does not have. The sidebar's collapsed state had been
  // sitting in localStorage since the app store was written — and nothing
  // in the interface ever read it, so collapsing the sidebar was forgotten
  // the moment the page reloaded.
  //
  // The fixtures pin the rule in both directions first: a rule that stops
  // reporting anything looks exactly like a rule that is working.
  const persistedFixtureProblems = findPersistedPreferenceFixtureProblems();
  assert.deepEqual(
    persistedFixtureProblems,
    [],
    `the persisted-preference rule mis-read a fixture:\n` +
      persistedFixtureProblems.map((v) => `  - ${v}`).join('\n'),
  );
  const persistedProblems = findPersistedPreferenceProblems({
    repoRoot: REPO_ROOT,
    srcDir: SRC_DIR,
    storeFile: path.join('stores', 'appStore.ts'),
    storeName: 'useAppStore',
  });
  assert.deepEqual(
    persistedProblems,
    [],
    `persisted-preference lint failed (a stored preference has to be read back):\n` +
      persistedProblems.map((v) => `  - ${v}`).join('\n'),
  );
  console.log(
    'persisted preferences OK — every stored preference is read back ' +
      `(${PERSISTED_PREFERENCE_CASES.length} fixtures)`,
  );

  // A component nobody reaches is not a feature — it is a file that looks
  // like one.
  //
  // This one earned its place the hard way: the asset uploader was hardened
  // once (commit 31dad56) and it was a *dead* file — the live uploader is a
  // different component with a different mechanism. A fix applied to a file
  // that never runs is worse than no fix at all: it reads like the work was
  // done, and nothing changes.
  //
  // So the reachability is checked, from the entry points outward: a file
  // that neither `main.tsx` nor `router.tsx` can reach, and that no other
  // file imports, will never run.
  //
  // The fixtures pin the rule in both directions first: a rule that stops
  // reporting anything looks exactly like a rule that is working — and a
  // rule that reports live code (a barrel file, a lazily-loaded page) is
  // worse than no rule.
  const deadComponentFixtureProblems = findDeadComponentFixtureProblems();
  assert.deepEqual(
    deadComponentFixtureProblems,
    [],
    `the dead-component rule mis-read a fixture:\n` +
      deadComponentFixtureProblems.map((v) => `  - ${v}`).join('\n'),
  );
  const deadComponentProblems = findDeadComponentProblems({
    repoRoot: REPO_ROOT,
    srcDir: SRC_DIR,
  });
  assert.deepEqual(
    deadComponentProblems,
    [],
    `dead-component lint failed (a component nobody reaches will never run):\n` +
      deadComponentProblems.map((v) => `  - ${v}`).join('\n'),
  );
  console.log(
    'reachable components OK — every component is reachable from the entry points ' +
      `(${DEAD_COMPONENT_CASES.length} fixtures)`,
  );

  // A failed request has to *look* failed. `useApi` turns a failure into
  // `data === undefined` plus an `error`; a page that never reads the
  // error shows the reader an empty list, which is exactly what "this
  // tenant has no categories" looks like too. The asset library's
  // category dropdown had that shape: a failed `GET /categories` became a
  // dropdown with no options and no explanation.
  //
  // The fixtures pin the rule in both directions first: a rule that stops
  // reporting anything looks exactly like a rule that is working.
  const silentFailureFixtureProblems = findSilentFailureFixtureProblems();
  assert.deepEqual(
    silentFailureFixtureProblems,
    [],
    `the silent-failure rule mis-read a fixture:\n` +
      silentFailureFixtureProblems.map((v) => `  - ${v}`).join('\n'),
  );
  const silentFailureProblems = findSilentFailureProblems({ srcDir: SRC_DIR, repoRoot: REPO_ROOT });
  assert.deepEqual(
    silentFailureProblems,
    [],
    `silent-failure lint failed (a failed request must not look like an empty one):\n` +
      silentFailureProblems.map((v) => `  - ${v}`).join('\n'),
  );
  console.log(
    'silent failures OK — every fetched list says when it failed ' +
      `(${SILENT_FAILURE_CASES.length} fixtures)`,
  );

  // The rule above watches `useApi`. It cannot see the other way a page
  // fetches: a component calling the API module's promise directly. There
  // the failure used to land in `console.warn` — and the console is not
  // the interface. The uploader's category dropdown showed an empty list
  // with no word about why, which looks exactly like a tenant that has no
  // categories.
  //
  // The fixtures pin the rule in both directions first: a rule that stops
  // reporting anything looks exactly like a rule that is working.
  const swallowedFailureFixtureProblems = findSwallowedFailureFixtureProblems();
  assert.deepEqual(
    swallowedFailureFixtureProblems,
    [],
    `the swallowed-failure rule mis-read a fixture:\n` +
      swallowedFailureFixtureProblems.map((v) => `  - ${v}`).join('\n'),
  );
  const swallowedFailureProblems = findSwallowedFailureProblems({ srcDir: SRC_DIR, repoRoot: REPO_ROOT });
  assert.deepEqual(
    swallowedFailureProblems,
    [],
    `swallowed-failure lint failed (a failed request must not be hidden in the console):\n` +
      swallowedFailureProblems.map((v) => `  - ${v}`).join('\n'),
  );
  console.log(
    'swallowed failures OK — a failure in the console is not a failure the reader was told about ' +
      `(${SWALLOWED_FAILURE_CASES.length} fixtures)`,
  );

  // The backend's asset whitelist is the truth: `updateAsset` destructures
  // the request body, and those names are what it will honour. The detail
  // page's edit form has to reach all of them — a reader who opens an
  // asset and wants to file it under a category needs a box to type it in.
  //
  // The fixtures pin the rule in both directions first: a rule that stops
  // reporting anything looks exactly like a rule that is working.
  const assetEditFixtureProblems = findAssetEditFixtureProblems();
  assert.deepEqual(
    assetEditFixtureProblems,
    [],
    `the asset-edit-surface rule mis-read a fixture:\n` +
      assetEditFixtureProblems.map((v) => `  - ${v}`).join('\n'),
  );
  const assetEditProblems = findAssetEditProblems({
    repoRoot: REPO_ROOT,
    file: path.join(SRC_DIR, 'pages', 'AssetDetail.tsx'),
  });
  assert.deepEqual(
    assetEditProblems,
    [],
    `asset-edit-surface lint failed (the edit form must reach every field the ` +
      `backend accepts):\n${assetEditProblems.map((v) => `  - ${v}`).join('\n')}`,
  );
  console.log(
    'asset edit surface OK — the detail form reaches every field the backend accepts ' +
      `(${ASSET_EDIT_CASES.length} fixtures)`,
  );

  // The backend has a whole chunked-upload protocol — a session, the parts
  // themselves, and the close. It was built for the file that does not fit
  // in the browser's memory. The frontend has the matching wrappers and the
  // matching types. But no interface drove it: both upload surfaces sent
  // the whole file in one request.
  //
  // The fixtures pin the rule in both directions first: a rule that stops
  // reporting anything looks exactly like a rule that is working.
  const chunkedUploadFixtureProblems = findChunkedUploadFixtureProblems();
  assert.deepEqual(
    chunkedUploadFixtureProblems,
    [],
    `the chunked-upload-surface rule mis-read a fixture:\n` +
      chunkedUploadFixtureProblems.map((v) => `  - ${v}`).join('\n'),
  );
  const chunkedUploadProblems = findChunkedUploadProblems({ srcDir: SRC_DIR, repoRoot: REPO_ROOT });
  assert.deepEqual(
    chunkedUploadProblems,
    [],
    `chunked-upload-surface lint failed (an interface must drive the whole chunked ` +
      `path):\n${chunkedUploadProblems.map((v) => `  - ${v}`).join('\n')}`,
  );
  console.log(
    'chunked upload surface OK — an interface drives the whole chunked path ' +
      `(${CHUNKED_UPLOAD_CASES.length} fixtures)`,
  );

  if (skippedLinks.length > 0) {
    console.log(
      `${skippedLinks.length} link(s) are not internal literals and are NOT statically checked:`,
    );
    for (const entry of skippedLinks) {
      console.log(`  - ${entry.file} — ${entry.reason}`);
    }
  }

  // The specification the instance serves has to describe the API the instance
  // really serves — in both directions. A specification that drifts from the
  // code is worse than none: it lies with the authority of a machine-readable
  // document, and the reader who trusts it finds out at runtime.
  const specProblems = findSpecProblems({ spec, backendRoutes: routes });
  assert.deepEqual(
    specProblems,
    [],
    `the OpenAPI specification does not match the backend:\n` +
      specProblems.map((v) => `  - ${v}`).join('\n'),
  );
  console.log(
    `OpenAPI specification OK — ${specOperations(spec).length} operation(s) describe ` +
      'the backend exactly, none missing and none invented',
  );

  console.log(
    `static route lint OK — ${sites.length} call sites checked against ` +
      `${index.size} backend routes in ${ADMIN_NAMESPACE}`,
  );

  const dynamic = skipped.filter((entry) => entry.kind === 'dynamic');
  const forwarded = skipped.filter((entry) => entry.kind === 'forwarded');
  const resolved = sites.filter((site) => site.isResolved === true);

  if (resolved.length > 0) {
    console.log(`${resolved.length} call site(s) build their path at runtime and were resolved to a literal:`);
    for (const site of resolved) {
      console.log(`  - ${site.file}:${site.line} → ${site.method} ${site.path}`);
    }
  }
  if (dynamic.length > 0) {
    console.log(`${dynamic.length} call site(s) build their path at runtime and are NOT statically checked:`);
    for (const entry of dynamic) {
      console.log(`  - ${entry.file}:${entry.line} — ${entry.reason}`);
    }
  }
  if (forwarded.length > 0) {
    console.log(`${forwarded.length} call site(s) forward a path from a parameter — no route is named there:`);
    for (const entry of forwarded) {
      console.log(`  - ${entry.file}:${entry.line} — ${entry.reason}`);
    }
  }

  return {
    callSites: sites.length,
    backendRoutes: index.size,
    resolved: resolved.length,
    dynamic: dynamic.length,
    forwarded: forwarded.length,
  };
}

/* ==========================================================================
   Part B — runtime integration
   ========================================================================== */

/**
 * Run Part B.
 *
 * @returns {Promise<number>} the number of checks that passed
 */
async function runRuntimeIntegration() {
  installBrowserGlobals();
  installTypeScriptResolver(SRC_DIR);

  const server = await startBackend({ backendEntry: BACKEND_SRC });
  try {
    await waitForHealth(server.port, server.child);

    // The instance has a database and a signing key, but no administrator:
    // the seed creates the catalogue, not an account. The guard makes its
    // own account, the way the setup wizard does, so every check after this
    // one has somebody to sign in as.
    await createContractAdministrator(server.dbName);

    const apis = await loadFrontendApis(SRC_DIR);
    // The browser resolves the relative baseURL against the page origin; in
    // Node we point the very same instance at the test server.
    apis.client.apiClient.defaults.baseURL = `${server.origin}/api/v1`;

    // The wizard's step mapping is pure logic, so it is loaded straight from
    // the frontend source — the check and the wizard read the same function.
    const initSteps = await loadInitSteps(SRC_DIR);

    const context = {
      origin: server.origin,
      srcDir: SRC_DIR,
      dbName: server.dbName,
      ...apis,
      initSteps,
      state: {},
    };
    const passed = await runRuntimeChecks(context);
    console.log(`runtime integration OK — ${passed.length} checks passed`);

    // The instance also serves the pages, from the very same port. Those
    // checks need the built front end, so they step aside on a tree that has
    // never been built — and they say so rather than passing quietly.
    const hosting = await runStaticHostingChecks({
      origin: server.origin,
      distDir: path.join(REPO_ROOT, 'dist'),
    });
    if (hosting.skipped) {
      console.log(`static hosting SKIPPED — ${hosting.reason}`);
    } else {
      console.log(`static hosting OK — ${hosting.passed.length} checks passed`);
    }

    return passed.length;
  } catch (error) {
    console.error('--- backend log ---');
    console.error(server.log().trim());
    throw error;
  } finally {
    await server.stop();
  }
}

/* ==========================================================================
   Entry point
   ========================================================================== */

async function main() {
  runStaticLint();

  // The static half needs nothing but the source tree; the runtime half
  // needs a MySQL server. `CONTRACT_STATIC_ONLY=1` runs the first one alone,
  // which is useful when the database is not reachable.
  if (process.env.CONTRACT_STATIC_ONLY === '1') {
    console.log('\nStatic contract check passed (runtime half skipped).');
    return;
  }

  await runRuntimeIntegration();
  console.log('\nAll contract checks passed.');
}

main().catch((error) => {
  console.error('\nContract check failed:');
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
