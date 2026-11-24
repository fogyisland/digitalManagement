'use strict';

/**
 * The route table the server really has, printed as JSON.
 *
 * This runs in its own process, because the only honest source for "which
 * routes are mounted" is the Express router stack of a running server —
 * and booting that server inside the test process would drag its database
 * pool, its schema creation and its module cache into the test's own
 * lifetime.
 *
 * The parent (`route-table.test.js`) reads the JSON and compares it with
 * what the source scanner sees. The two must agree.
 */

const fs = require('node:fs');
const path = require('node:path');

const SERVER = path.resolve(__dirname, '..', '..', 'src', 'server', 'server.js');

/**
 * The prefix a router was mounted under.
 *
 * Express 4 keeps the prefix in the layer's regular expression, not in a
 * readable field: `layer.path` is undefined and `layer.matchers` does not
 * exist. The source of that regular expression starts with the literal
 * prefix — `^\/api\/v1\/?(?=\/|$)` for `/api/v1` — and that literal is
 * what this reads back.
 *
 * @param {object} layer
 * @returns {string|null} the prefix, or null when it cannot be read
 */
function mountPrefix(layer) {
  const source = layer.regexp && layer.regexp.source;
  if (typeof source !== 'string') return null;
  // `^\/api\/v1\/?(?=\/|$)` → the part between `^` and the optional
  // trailing slash. The characters are escaped in the source, so they are
  // unescaped again here. The pattern is built rather than written as a
  // literal because it contains forward slashes, which would end a regular
  // expression literal.
  const pattern = new RegExp(
    '^\\^((?:\\\\.|[^\\\\])*?)(?:\\\\/\\?)?\\(\\?=\\\\/|\\$\\)$',
  );
  const match = pattern.exec(source);
  if (match === null) return null;
  return match[1].replace(/\\(.)/g, '$1');
}

/**
 * The path with its parameter names unified.
 *
 * The runtime route says `/assets/:id`; the source scanner says `/assets/:p`
 * — it renames every parameter, because the name is the programmer's choice
 * and only the shape matters to the contract. The two are compared as
 * shapes, so the runtime side is normalised the same way.
 *
 * @param {string} value
 * @returns {string}
 */
function normalize(value) {
  return value.replace(/:[A-Za-z_][\w]*/g, ':p').replace(/\/+$/, '') || '/';
}

/**
 * Every route the Express router stack holds.
 *
 * `app._router.stack` is the list the router matches against, in
 * registration order. A layer that carries a `route` is a route; a layer
 * without one is middleware.
 *
 * A mounted router is a layer *without* a `route` but *with* a stack of its
 * own: `layer.handle.stack`. Those routes live one level down, under the
 * prefix the router was mounted at. So the walk is recursive, and every
 * level carries the prefix it was mounted under.
 *
 * @param {import('express').Application} app
 * @returns {Array<{method: string, path: string}>}
 */
function runtimeRoutes(app) {
  const routes = [];

  /**
   * @param {object[]} stack
   * @param {string} prefix
   */
  const walk = (stack, prefix) => {
    if (!Array.isArray(stack)) return;
    for (const layer of stack) {
      if (layer.route) {
        // A route's path is a string for every route this server registers.
        // A regular expression path is skipped: it has no name to compare
        // against the source scanner's, and pretending otherwise would make
        // this check fail on a route that exists.
        const routePath = layer.route.path;
        if (typeof routePath !== 'string') continue;
        for (const method of Object.keys(layer.route.methods)) {
          if (!layer.route.methods[method]) continue;
          routes.push({
            method: method.toUpperCase(),
            path: normalize(join(prefix, routePath)),
          });
        }
        continue;
      }
      // A mounted router: its own stack lives under `handle`.
      const nested = layer.handle && layer.handle.stack;
      if (!Array.isArray(nested)) continue;
      const mounted = mountPrefix(layer);
      if (mounted === null) continue;
      walk(nested, join(prefix, mounted));
    }
  };

  walk(app._router && app._router.stack, '');
  return routes;
}

/**
 * Join a mount prefix and a route path.
 *
 * @param {string} prefix
 * @param {string} routePath
 * @returns {string}
 */
function join(prefix, routePath) {
  const left = prefix.replace(/\/+$/, '');
  const right = routePath.startsWith('/') ? routePath : `/${routePath}`;
  return `${left}${right}` || '/';
}

async function main() {
  const app = require(SERVER);
  await app.locals.ready;
  // The route table goes to a file, not to stdout: the server writes its
  // startup banner to stdout too, and the two would have to be told apart
  // by a parser that has to guess. A file has one writer and one reader.
  const outFile = process.env.ROUTE_TABLE_OUT;
  if (!outFile) {
    throw new Error('ROUTE_TABLE_OUT is not set — there is nowhere to write the route table');
  }
  fs.writeFileSync(outFile, JSON.stringify(runtimeRoutes(app)));
  // The server keeps a database pool and two timers alive. The route table
  // has already been read, so the process ends here rather than waiting for
  // a pool that will never close on its own.
  process.exit(0);
}

main().catch((error) => {
  process.stderr.write(`${error && error.stack ? error.stack : error}\n`);
  process.exit(1);
});
