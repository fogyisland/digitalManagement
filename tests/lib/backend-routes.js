/**
 * Backend route table extraction.
 *
 * The backend used to register every route directly on `app` in
 * `src/server/server.js`. It has since been split into router factories
 * under `src/server/routes/`, so a scanner that only looks for
 * `app.get(...)` finds **nothing** and the front↔back contract guard
 * silently degrades into a no-op.
 *
 * This module reconstructs the real route table:
 *
 *   1. `server.js` declares `const createXxxRouter = require('./routes/xxx')`
 *      — that maps a local factory name to a route file.
 *   2. `server.js` mounts those factories with `app.use('<prefix>', factory)`
 *      — that maps a factory to the namespace its routes live in.
 *   3. Each route file registers `router.<verb>('<path>')` — that is the
 *      route itself.
 *
 * From those three facts the module derives the full table, checks that the
 * wiring is consistent in both directions, and checks that no route is
 * shadowed by an earlier one (Express matches in registration order, so
 * `/assets/:id` registered before `/assets/upload` would make `/assets/upload`
 * unreachable).
 */

import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import {
  maskSource,
  readBalancedRange,
  findCallOpenParen,
  readLiteralAt,
  normalizePath,
  splitTopLevelArgs,
  collectIdentifiers,
} from './source-scan.js';

/** The namespace the frontend's axios instance points at. */
export const ADMIN_NAMESPACE = '/api/v1';

/** The namespace the delivery API lives in. */
export const PUBLIC_NAMESPACE = '/api/public/v1';

/**
 * The token substituted for a path parameter when probing whether an
 * earlier route would swallow a later one. It must not contain a slash.
 */
const SHADOW_PLACEHOLDER = 'x-contract-placeholder';

/** The route verbs the backend uses. */
const ROUTE_VERBS = ['get', 'post', 'put', 'patch', 'delete'];

/**
 * The prefixes that serve something other than the JSON API.
 *
 * Every *router* has to live under an `/api` namespace, because a router
 * mounted without one answers every path the app sees. A file route is not
 * an API route: it serves bytes, and the frontend puts its URL straight
 * into an `<img src>`, so the URL cannot live under `/api` without changing
 * the contract on both sides.
 *
 * Each entry names the prefix and says why it is not an API — an exemption
 * nobody can read is a hole, exactly as in the tenant lint.
 */
export const NON_API_MOUNTS = [
  {
    prefix: '/storage',
    reason:
      "the stored files are served as bytes, not as JSON — the frontend puts " +
      "the URL straight into an `<img src>`, which cannot live under `/api`",
  },
  {
    prefix: '/mcp',
    reason:
      'the MCP endpoint speaks JSON-RPC, not the REST API — an MCP client is ' +
      'configured with a URL and expects to find it where the protocol says, ' +
      'and it carries its own per-account credential',
  },
];

/**
 * Join a mount prefix and a route path into the path the server answers.
 *
 * The trailing slash is dropped, and it has to be dropped for the same
 * reason the runtime side drops it: Express answers `POST /mcp` for a
 * router mounted at `/mcp` that registers `router.post('/')` — the mount
 * point *is* the route, and the path the server serves has no trailing
 * slash. The runtime probe normalises the same way before the two tables
 * are compared, so the scanner has to agree with it exactly.
 *
 * Without this, a router whose only route sits at its own root was
 * invisible to the scanner: the scanner said `/mcp/` and the runtime said
 * `/mcp`. The two never met, because the comparison filtered the route
 * out — the mismatch was invisible in both directions.
 *
 * @param {string} prefix
 * @param {string} routePath
 * @returns {string}
 */
function joinPath(prefix, routePath) {
  const left = prefix.replace(/\/+$/, '');
  const right = routePath.startsWith('/') ? routePath : `/${routePath}`;
  return `${left}${right}`.replace(/\/+$/, '') || '/';
}

/**
 * Escape a path segment for use inside a regular expression.
 *
 * @param {string} value
 * @returns {string}
 */
function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Would a request for `concretePath` be answered by the route registered at
 * `pattern`?
 *
 * @param {string} pattern the normalised route pattern (`:p` = parameter)
 * @param {string} concretePath the path a client would actually request
 * @returns {boolean}
 */
export function pathMatches(pattern, concretePath) {
  const source = pattern
    .split('/')
    .map((segment) => (segment === ':p' ? '[^/]+' : escapeRegExp(segment)))
    .join('/');
  return new RegExp(`^${source}$`).test(concretePath);
}

/**
 * Map every local factory name to the route file it was required from.
 *
 * @param {string} masked the masked `server.js`
 * @param {string} original the untouched `server.js`
 * @returns {Map<string, string>} factory name → route file (no extension)
 */
function parseRouterFactories(masked, original) {
  const factories = new Map();
  const re = /const\s+([A-Za-z_$][\w$]*)\s*=\s*require\s*\(\s*(['"`])/g;
  let match;
  while ((match = re.exec(masked)) !== null) {
    const quoteIndex = match.index + match[0].length - 1;
    const literal = readLiteralAt(original, quoteIndex);
    if (literal === null) continue;
    if (!literal.raw.startsWith('./routes/')) continue;
    const file = literal.raw.slice('./routes/'.length).replace(/\.js$/, '');
    factories.set(match[1], file);
  }
  return factories;
}

/**
 * Find every `app.use(...)` that mounts a router factory.
 *
 * Mounts that carry no factory (CORS, the JSON body parser, the static file
 * handler, the 404 catch-all) are not routers and are skipped.
 *
 * @param {string} masked
 * @param {string} original
 * @param {Map<string, string>} factories
 * @returns {Array<{prefix: string|null, factories: string[], line: number}>}
 */
function parseRouterMounts(masked, original, factories) {
  const mounts = [];
  const re = /\bapp\s*\.\s*use\s*\(/g;
  let match;
  while ((match = re.exec(masked)) !== null) {
    const parenIndex = findCallOpenParen(masked, match.index + match[0].length - 1);
    if (parenIndex === null) continue;
    const range = readBalancedRange(masked, parenIndex);
    if (range === null) continue;
    const argsMasked = masked.slice(range.start, range.end);
    const args = splitTopLevelArgs(argsMasked);

    const usedFactories = [];
    for (const arg of args) {
      for (const identifier of collectIdentifiers(arg.text)) {
        if (factories.has(identifier) && !usedFactories.includes(identifier)) {
          usedFactories.push(identifier);
        }
      }
    }
    if (usedFactories.length === 0) continue;

    const first = args[0].text;
    const lead = first.length - first.trimStart().length;
    const prefixLiteral = readLiteralAt(original, range.start + lead);

    mounts.push({
      prefix: prefixLiteral === null ? null : prefixLiteral.raw.replace(/\/+$/, ''),
      factories: usedFactories,
      line: original.slice(0, match.index).split('\n').length,
    });
  }
  return mounts;
}

/**
 * Extract the routes a single router file registers.
 *
 * @param {string} filePath
 * @returns {Array<{method: string, path: string, rawPath: string, line: number}>}
 */
export function parseRouterRoutes(filePath) {
  const source = fs.readFileSync(filePath, 'utf8');
  const masked = maskSource(source);
  const routes = [];
  const re = new RegExp(`\\brouter\\s*\\.\\s*(${ROUTE_VERBS.join('|')})\\s*\\(\\s*(['"\`])`, 'g');
  let match;
  while ((match = re.exec(masked)) !== null) {
    const quoteIndex = match.index + match[0].length - 1;
    const literal = readLiteralAt(source, quoteIndex);
    if (literal === null) continue;
    routes.push({
      method: match[1].toUpperCase(),
      path: normalizePath(literal.raw, literal.isTemplate),
      rawPath: literal.raw,
      line: source.slice(0, match.index).split('\n').length,
    });
  }
  return routes;
}

/**
 * Extract the routes registered directly on `app` in `server.js`.
 *
 * Only `/api/...` paths count — the SPA fallback (`app.get('/')` and the
 * catch-all regex) is not part of the API surface.
 *
 * @param {string} source
 * @param {string} masked
 * @param {string} fileLabel the file the routes belong to
 * @returns {Array<{method: string, path: string, rawPath: string, line: number}>}
 */
function parseDirectAppRoutes(source, masked, fileLabel) {
  const routes = [];
  const re = new RegExp(`\\bapp\\s*\\.\\s*(${ROUTE_VERBS.join('|')})\\s*\\(\\s*(['"\`])`, 'g');
  let match;
  while ((match = re.exec(masked)) !== null) {
    const quoteIndex = match.index + match[0].length - 1;
    const literal = readLiteralAt(source, quoteIndex);
    if (literal === null) continue;
    if (!literal.raw.startsWith('/api')) continue;
    routes.push({
      method: match[1].toUpperCase(),
      path: normalizePath(literal.raw, literal.isTemplate),
      rawPath: literal.raw,
      line: source.slice(0, match.index).split('\n').length,
      file: fileLabel,
    });
  }
  return routes;
}

/**
 * Every JavaScript file under a directory.
 *
 * @param {string} dir
 * @returns {string[]}
 */
function collectJsFiles(dir) {
  const found = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) found.push(...collectJsFiles(full));
    else if (entry.name.endsWith('.js')) found.push(full);
  }
  return found;
}

/**
 * The paths the server serves itself, outside the API.
 *
 * The route table above is the **API** — the operations the specification
 * describes. These are the pages the instance answers with something other
 * than JSON: the documentation (`/docs`, `/redoc`), for instance. They are
 * not API operations, so the specification does not describe them, but they
 * are real destinations — a link in the interface may point at them.
 *
 * A path a router factory already claims is not repeated here: the mount
 * prefixes carry it. The whole server directory is read, because a page may
 * be mounted from a library rather than from `server.js` — the documentation
 * is.
 *
 * @param {{serverFile: string, serverDir?: string, mounts?: Array<{prefix: string|null}>}} input
 * @returns {Array<{path: string, line: number, file: string}>}
 */
export function parseServerUiRoutes({ serverFile, serverDir, mounts = [] }) {
  const claimed = new Set(mounts.map((mount) => mount.prefix).filter(Boolean));
  const files = serverDir
    ? collectJsFiles(serverDir).filter((file) => path.resolve(file) !== path.resolve(serverFile))
    : [];
  const all = [serverFile, ...files];

  const routes = [];
  const re = new RegExp(
    `\\bapp\\s*\\.\\s*(${ROUTE_VERBS.join('|')}|use)\\s*\\(\\s*(['"\`])`,
    'g',
  );

  for (const file of all) {
    const source = fs.readFileSync(file, 'utf8');
    const masked = maskSource(source);
    let match;
    while ((match = re.exec(masked)) !== null) {
      const quoteIndex = match.index + match[0].length - 1;
      const literal = readLiteralAt(source, quoteIndex);
      if (literal === null) continue;
      const raw = literal.raw.trim();
      // The API belongs to the route table; the SPA's own entry point belongs
      // to the router.
      if (raw === '' || raw === '/' || raw.startsWith('/api')) continue;
      if (claimed.has(raw)) continue;
      if (routes.some((route) => route.path === raw)) continue;
      routes.push({
        path: raw,
        line: source.slice(0, match.index).split('\n').length,
        file: path.basename(file),
      });
    }
  }
  return routes;
}

/**
 * The assembly table: the one place that says which router lives under which
 * prefix.
 *
 * The backend keeps that list as data in `src/server/lib/router-assembly.js`
 * and mounts from it. This module reads the same list, so the guard and the
 * runtime cannot drift apart — and the two are compared against each other
 * as well, so a table that says something the code does not do is reported
 * rather than believed.
 *
 * @param {string} assemblyFile
 * @returns {{mounts: Array<{prefix: string, factories: string[]}>, error: string|null}}
 */
export function parseAssemblyTable(assemblyFile) {
  if (!fs.existsSync(assemblyFile)) {
    return {
      mounts: [],
      error: `the assembly table ${assemblyFile} does not exist`,
    };
  }
  let module_;
  try {
    // `createRequire` loads a CommonJS module from an ES module.
    module_ = createRequire(import.meta.url)(assemblyFile);
  } catch (error) {
    return {
      mounts: [],
      error: `the assembly table could not be loaded: ${error.message}`,
    };
  }
  const table = module_.MOUNTS;
  const roots = module_.ROOT_MOUNTS;
  if (!Array.isArray(table)) {
    return {
      mounts: [],
      error: 'the assembly table does not export MOUNTS as an array',
    };
  }
  const mounts = [];
  for (const entry of table) {
    if (!entry || typeof entry.prefix !== 'string' || !Array.isArray(entry.factories)) {
      return {
        mounts: [],
        error: 'an entry of the assembly table is not a {prefix, factories} pair',
      };
    }
    mounts.push({ prefix: entry.prefix, factories: entry.factories });
  }
  // The routers the composition root builds itself are named here too, so the
  // guard knows their routes exist even though the root mounts them.
  if (Array.isArray(roots)) {
    for (const entry of roots) {
      if (!entry || typeof entry.prefix !== 'string' || typeof entry.factory !== 'string') {
        return {
          mounts: [],
          error: 'an entry of ROOT_MOUNTS is not a {prefix, factory} pair',
        };
      }
      mounts.push({ prefix: entry.prefix, factories: [entry.factory] });
    }
  }
  return { mounts, error: null };
}

/**
 * Every prefix an `app.use(...)` call in a file mounts something under.
 *
 * The prefix is the first argument when it is a string literal. A call that
 * mounts without one — `app.use(middleware)` — has no prefix and is not
 * counted.
 *
 * @param {string} filePath
 * @returns {Set<string>} the prefixes, without a trailing slash
 */
export function parseMountPrefixes(filePath) {
  const source = fs.readFileSync(filePath, 'utf8');
  const masked = maskSource(source);
  const prefixes = new Set();
  const re = /\bapp\s*\.\s*use\s*\(/g;
  let match;
  while ((match = re.exec(masked)) !== null) {
    const parenIndex = findCallOpenParen(masked, match.index + match[0].length - 1);
    if (parenIndex === null) continue;
    const range = readBalancedRange(masked, parenIndex);
    if (range === null) continue;
    const args = splitTopLevelArgs(masked.slice(range.start, range.end));
    if (args.length === 0) continue;
    const first = args[0].text;
    const lead = first.length - first.trimStart().length;
    const literal = readLiteralAt(source, range.start + lead);
    if (literal === null) continue;
    prefixes.add(literal.raw.replace(/\/+$/, ''));
  }
  return prefixes;
}

/**
 * Build the full backend route table.
 *
 * @param {{serverFile: string, routesDir: string, repoRoot: string, assemblyFile?: string}} input
 * @returns {{
 *   routes: Array<{method: string, path: string, rawPath: string, namespace: string,
 *                  fullPath: string, file: string, line: number}>,
 *   problems: string[],
 *   mounts: Array<{prefix: string|null, factories: string[], line: number}>,
 *   routeFiles: string[],
 *   uiRoutes: Array<{path: string, line: number}>,
 * }}
 */
export function parseBackendRoutes({ serverFile, routesDir, repoRoot, assemblyFile }) {
  const problems = [];
  const serverSource = fs.readFileSync(serverFile, 'utf8');
  const serverMasked = maskSource(serverSource);
  const serverLabel = path.relative(repoRoot, serverFile).replace(/\\/g, '/');

  const factories = parseRouterFactories(serverMasked, serverSource);
  const sourceMounts = parseRouterMounts(serverMasked, serverSource, factories);

  // --- The assembly table is the authority --------------------------------
  //
  // The table says which router lives under which prefix. The source scan
  // says where the mount call is written. Both are read; the routes come
  // from the table, and a disagreement between the two is reported.
  const tablePath = assemblyFile || path.join(path.dirname(serverFile), 'lib', 'router-assembly.js');
  const table = parseAssemblyTable(tablePath);
  if (table.error !== null) {
    problems.push(table.error);
  }

  const mounts = table.mounts.map((entry) => ({
    prefix: entry.prefix,
    factories: entry.factories,
    line: 0,
  }));

  // --- The table and the code must agree ----------------------------------
  //
  // The table decides where a route lives; the code says where the mount
  // call is written. The two have to agree on the **prefix**: a table entry
  // whose prefix is never mounted is a router nobody can reach, and a mount
  // whose prefix is not in the table is a router the guard does not check.
  //
  // The mount may be written in either file — `server.js` mounts the admin
  // API and the wizard, the assembly module mounts the doors that live
  // outside `/api/v1` — so both are read.
  const codePrefixes = new Set([
    ...parseMountPrefixes(serverFile),
    ...(fs.existsSync(tablePath) ? parseMountPrefixes(tablePath) : []),
  ]);
  for (const mount of mounts) {
    if (!codePrefixes.has(mount.prefix)) {
      problems.push(
        `the assembly table mounts "${mount.prefix}" but no app.use() mounts ` +
          'that prefix — the table and the code disagree',
      );
    }
  }

  const routeFiles = fs
    .readdirSync(routesDir)
    .filter((name) => name.endsWith('.js'))
    .map((name) => name.replace(/\.js$/, ''));

  const mountedFiles = new Set();
  const routes = [];

  // --- Routes registered directly on `app` (the health probes) -------------
  for (const route of parseDirectAppRoutes(serverSource, serverMasked, serverLabel)) {
    routes.push({
      ...route,
      namespace: '',
      fullPath: route.path,
    });
  }

  // --- Routes registered by the mounted routers ---------------------------
  for (const mount of mounts) {
    if (mount.prefix === null) {
      problems.push(
        `${serverLabel}:${mount.line} mounts a router without a path prefix — ` +
          'every router must live under an /api namespace',
      );
      continue;
    }
    if (!mount.prefix.startsWith('/api/')) {
      // A file route may live outside `/api` when it is named here.
      const exempt = NON_API_MOUNTS.some((entry) => entry.prefix === mount.prefix);
      if (!exempt) {
        problems.push(
          `${serverLabel}:${mount.line} mounts a router on "${mount.prefix}" — ` +
            'every router must live under an /api namespace',
        );
        continue;
      }
    }
    for (const factoryName of mount.factories) {
      // The table names the route file, not a JavaScript identifier: the
      // table is read from outside the module that declared the factories.
      const absolute = path.join(routesDir, `${factoryName}.js`);
      if (!fs.existsSync(absolute)) {
        problems.push(
          `the assembly table mounts "${factoryName}" → ` +
            `src/server/routes/${factoryName}.js, which does not exist`,
        );
        continue;
      }
      mountedFiles.add(factoryName);
      const fileLabel = path.relative(repoRoot, absolute).replace(/\\/g, '/');
      for (const route of parseRouterRoutes(absolute)) {
        routes.push({
          ...route,
          file: fileLabel,
          namespace: mount.prefix,
          fullPath: joinPath(mount.prefix, route.path),
        });
      }
    }
  }

  // --- Every route file must actually be reachable ------------------------
  for (const file of routeFiles) {
    if (!mountedFiles.has(file)) {
      problems.push(
        `src/server/routes/${file}.js is never mounted — ` +
          'add it to the assembly table or delete it',
      );
    }
  }

  return {
    routes,
    problems,
    mounts,
    routeFiles,
    uiRoutes: parseServerUiRoutes({
      serverFile,
      serverDir: path.dirname(serverFile),
      mounts,
    }),
  };
}

/**
 * Find routes that an earlier route would swallow.
 *
 * Express matches in registration order, so a parameterised route registered
 * before a literal one makes the literal one unreachable.
 *
 * @param {Array<{method: string, path: string, namespace: string, fullPath: string, file: string, line: number}>} routes
 * @returns {string[]} human readable problems
 */
export function findShadowingProblems(routes) {
  const problems = [];
  const groups = new Map();
  for (const route of routes) {
    const key = `${route.method} ${route.namespace}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(route);
  }

  for (const group of groups.values()) {
    for (let i = 0; i < group.length; i += 1) {
      for (let j = i + 1; j < group.length; j += 1) {
        const earlier = group[i];
        const later = group[j];
        const concrete = later.path.replace(/:p/g, SHADOW_PLACEHOLDER);
        if (!pathMatches(earlier.path, concrete)) continue;
        problems.push(
          `${earlier.file}:${earlier.line} registers ${earlier.method} ${earlier.fullPath} ` +
            `before ${later.file}:${later.line} registers ${later.method} ${later.fullPath} — ` +
            'Express answers the later request with the earlier handler',
        );
      }
    }
  }
  return problems;
}

/**
 * Index the routes of one namespace by `METHOD /path`.
 *
 * @param {Array<object>} routes
 * @param {string} namespace
 * @returns {Map<string, object>}
 */
export function buildRouteIndex(routes, namespace = ADMIN_NAMESPACE) {
  const index = new Map();
  for (const route of routes) {
    if (route.namespace !== namespace) continue;
    index.set(`${route.method} ${route.path}`, route);
  }
  return index;
}
