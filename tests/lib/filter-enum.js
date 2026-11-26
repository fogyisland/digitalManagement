/**
 * 一个声明了取值范围的过滤器，得把每一个取值都接住。
 *
 * ## 为什么这条规则存在
 *
 * API 文档里的 `enum` 是一个**承诺**：这个参数接受这些值。后端没接住
 * 其中一个，承诺就成了空话——而且是最坏的那种空话。
 *
 * 调用日志的 `status_class` 就是这么坏的。文档写着
 * `['2xx', '3xx', '4xx', '5xx']`，后端只认 `2xx`、`4xx`、`5xx`。
 * `3xx` 落进了 `default` 分支，而 `default` 是「不过滤」。
 *
 * 「不过滤」在 SQL 里是这么表达的：范围 `0`–`0`，外加一个
 * `(? = 0 OR (status >= ? AND status <= ?))` —— 下界是 0 的时候，整个
 * 状态条件被关掉。于是 `status_class=3xx` 返回了**所有请求**：200 的、
 * 400 的、500 的，全都回来了，`total` 也对得上，答案里没有任何地方说
 * 「这个过滤器被忽略了」。
 *
 * 这是过滤器最坏的形状。一个**没生效**的过滤器看起来像一段平静期，
 * 读的人会得出与事实相反的结论；一个**缺失**的过滤器至少是看得见的，
 * 而这个不是。
 *
 * ## 这条规则问什么
 *
 * 它把 API 文档里**带 enum 的查询参数**一个个拿出来，然后去后端找
 * 它们的处理代码，问两件事：
 *
 *   1. **参数本身被读了吗** —— 后端有没有把这个查询参数接过去；
 *   2. **每一个取值都被接住了吗** —— enum 里的每一个值，在处理代码里
 *      都找得到对应的字面量。
 *
 * ## 为什么问的是「字面量」
 *
 * 因为有的取值是**写在一张表**里的：`ASSET_STATUSES` 是一个数组，
 * `statusRange` 是一个 `switch`。正则读得懂数组，读不懂 `switch` 的
 * 每一个分支——但读得懂「这个值出现在处理代码里」这件事本身，而那正是
 * 我们要问的。
 *
 * 所以规则找的是**带引号的**形式：`case '3xx':` 是它，`'ready'` 也是它。
 * 裸词不算，因为裸词在代码里出现的地方太多了，说明不了任何事。
 *
 * 至于那行代码在不在分支上——那是这条规则管不着的部分。它管的是
 * **这个取值被接住了没有**：文档承诺了，就得在代码里看得见。
 */

import fs from 'node:fs';
import path from 'node:path';
import * as yaml from 'js-yaml';

/**
 * 后端的库文件在哪。
 *
 * 平台层的大多数列表在库里读，不在路由里：`status_class` 就是
 * `listRequests` 读的，路由只是把它传下去。所以规则不只认路由文件，
 * 也认这些库。
 */
const LIB_FILES = [
  'src/server/lib/request-log-report.js',
  'src/server/lib/asset-query.js',
  'src/server/lib/platform.js',
  'src/server/lib/audit.js',
  'src/server/lib/manifest.js',
  'src/server/lib/user-filter.js',
];

/**
 * 把注释从代码里去掉，只留下真正会跑的东西。
 *
 * 这一步是必须的，而且是被真事逼出来的。
 *
 * `request-log-report.js` 的文档注释里写着 `'3xx'`——那段注释正是在
 * 解释「`3xx` 这个分支以前漏了」。于是把 `case '3xx':` 删掉之后，
 * 规则去代码里找 `'3xx'`，**在注释里找到了**，于是报告说「这个取值
 * 被接住了」。
 *
 * 规则问的是「这个取值被接住了没有」，而**注释不接住任何东西**。
 * 一段解释它为什么要被接住的注释，恰恰是最像接住了的样子。
 *
 * 去掉的是：行注释、块注释，以及它们在字符串里的样子
 * （一个网址里的 `//` 不能动）。
 *
 * @param {string} source the code
 * @returns {string} the code without its comments
 */
export function stripComments(source) {
  let out = '';
  let index = 0;

  while (index < source.length) {
    const char = source[index];
    const next = source[index + 1];

    // A line comment.
    if (char === '/' && next === '/') {
      while (index < source.length && source[index] !== '\n') index += 1;
      continue;
    }

    // A block comment.
    if (char === '/' && next === '*') {
      index += 2;
      while (index < source.length && !(source[index] === '*' && source[index + 1] === '/')) {
        index += 1;
      }
      index += 2;
      continue;
    }

    // A string or a template literal — copied through untouched, so a `//`
    // inside one is not mistaken for a comment.
    if (char === "'" || char === '"' || char === '`') {
      const quote = char;
      out += char;
      index += 1;
      while (index < source.length) {
        const inner = source[index];
        if (inner === '\\') {
          out += source.slice(index, index + 2);
          index += 2;
          continue;
        }
        out += inner;
        index += 1;
        if (inner === quote) break;
      }
      continue;
    }

    out += char;
    index += 1;
  }

  return out;
}

/**
 * 一段代码里有没有提到这个字面量。
 *
 * 找的是**带引号的**形式——`case '3xx'`、`'ready'`。裸词不算，因为
 * 裸词在代码里出现的地方太多了，说明不了任何事。
 *
 * @param {string} source the code, without its comments
 * @param {string} value the literal to look for
 * @returns {boolean}
 */
function mentions(source, value) {
  return source.includes(`'${value}'`) || source.includes(`"${value}"`);
}

/**
 * 把 spec 里带 enum 的查询参数找出来。
 *
 * @param {object} spec the parsed specification
 * @returns {Array<{method: string, path: string, name: string, values: string[]}>}
 */
function enumQueryParameters(spec) {
  const found = [];
  for (const [routePath, operations] of Object.entries(spec.paths || {})) {
    for (const [method, operation] of Object.entries(operations)) {
      if (method === 'parameters') continue;
      if (!operation || typeof operation !== 'object') continue;
      for (const parameter of operation.parameters || []) {
        const values = parameter && parameter.schema && parameter.schema.enum;
        if (!Array.isArray(values) || values.length === 0) continue;
        found.push({
          method: method.toUpperCase(),
          path: routePath,
          name: parameter.name,
          values: values.map((value) => String(value)),
        });
      }
    }
  }
  return found;
}

/**
 * 这个查询参数的处理代码在哪些文件里。
 *
 * 认亲靠**路径的段落**：`/api/v1/platform/requests` 认 `platform.js`，
 * `/api/v1/assets` 认 `assets.js`；两者都在 `src/server/routes` 里。
 * 段落认不出来就把同名的库文件也带上——认错了的规则该少报，
 * 不该多报。
 *
 * @param {string} routePath the path from the spec
 * @param {string} repoRoot the repository root
 * @returns {string[]} the paths of the files to read
 */
function handlerFilesFor(routePath, repoRoot) {
  const segments = routePath.split('/').filter(Boolean);
  const candidates = [];
  for (const segment of segments) {
    for (const directory of ['src/server/routes', 'src/server/lib']) {
      const file = path.join(repoRoot, directory, `${segment}.js`);
      if (fs.existsSync(file) && !candidates.includes(file)) candidates.push(file);
    }
  }
  // The libraries that read query parameters are always candidates: the
  // platform layer does most of its filtering there.
  for (const file of LIB_FILES) {
    const full = path.join(repoRoot, file);
    if (fs.existsSync(full) && !candidates.includes(full)) candidates.push(full);
  }
  return candidates;
}

/**
 * 路由把参数**交给**哪个库了。
 *
 * 这是把词表算到哪个路由头上的关键。
 *
 * 规则原来把每个库都算给每条路由：于是 `/api/v1/platform/accounts` 的
 * `status`（这个过滤器的取值是 `active` / `disabled`）被算上了
 * `asset-query.js` 里的 `ASSET_STATUSES`（`ready` / `processing` /
 * `failed` / `deleted`）。两个 `status` 同名，但**是两回事**——一个是
 * 账号有没有被停用，一个是资产处理到哪一步了。
 *
 * 认亲的办法是看**这个路由的代码有没有把这个参数交给这个库**：
 * `platform.js` 写着 `status: req.query.status` 交给了
 * `listAccounts`，那就该看 `platform.js` 的词表；它没碰
 * `asset-query.js`，那 `ASSET_STATUSES` 就跟这条路由无关。
 *
 * @param {string[]} routeSources the route files, without their comments
 * @param {string} name the parameter name from the document
 * @param {string} libPath the library's path relative to the repository root
 * @returns {boolean} true when the route hands the parameter to that library
 */
function handsParameterTo(routeSources, name, libPath) {
  const spellings = spellingsOf(name);
  const libraryName = path.basename(libPath, '.js');
  return routeSources.some((text) => {
    if (!spellings.some((spelling) => text.includes(spelling))) return false;
    // The route has to name the library — by its file name or by the
    // function it calls. `listAccounts` in `platform.js` is enough.
    return text.includes(libraryName);
  });
}

/**
 * 这个路由**真正经手**这个参数的文件。
 *
 * 路由自己的文件永远算——它读 `req.query.x` 的那一刻，它就经手了。
 * 一个库只有在路由把参数交给它的时候才算。
 *
 * 规则原来把每个库都算给每条路由，于是 `platform/accounts` 的 `status`
 * 借了 `asset-query.js` 的 `ASSET_STATUSES` 来充数：一个账号的
 * 「停用了没有」和一个资产的「作业走到哪一步」是**两回事**，同名的
 * `status` 不代表它们相关。
 *
 * @param {{name: string}} parameter the parameter from the document
 * @param {string[]} files the candidate files
 * @param {string} repoRoot the repository root
 * @returns {string[]} the files that handle this parameter
 */
function responsibleFiles(parameter, files, repoRoot) {
  const responsible = [];
  const routeSources = [];

  for (const file of files) {
    const relative = path.relative(repoRoot, file).split(path.sep).join('/');
    const source = stripComments(fs.readFileSync(file, 'utf8'));

    if (!relative.startsWith('src/server/lib/')) {
      // A route file: it handles the parameter if it reads it.
      routeSources.push(source);
      if (readsParameter([source], parameter.name)) responsible.push(file);
      continue;
    }

    // A library: it handles the parameter if a route that names this
    // library hands the parameter to it.
    const callers = routeFilesFor(relative, repoRoot);
    const callerSources = callers.map((caller) => stripComments(fs.readFileSync(caller, 'utf8')));
    if (handsParameterTo(callerSources, parameter.name, relative)) responsible.push(file);
  }

  // A route that names a library but reads the parameter itself still owns
  // it — the library may only be where the vocabulary lives.
  if (responsible.length === 0 && routeSources.length > 0) {
    const reads = routeSources.some((text) => readsParameter([text], parameter.name));
    if (reads) responsible.push(...files.filter((file) => !file.includes(`${path.sep}lib${path.sep}`)));
  }

  return responsible;
}

/**
 * 后端给这个参数准备的那份**词表**。
 *
 * 有些过滤器不认字符串，认一张表：`ASSET_STATUSES` 就是后端认的那几个
 * 状态。文档漏了其中一个，就有一类资产永远查不出来——`failed` 就是
 * 这么消失的：一次什么都没产出的作业留下的状态，后端认，文档不说。
 *
 * 词表长得都像这样：一个常量，名字里带着 `STATUS` 或者 `SCOPE`，
 * 值是一个字符串数组。
 *
 * 词表是**逐个文件**找的，而且一个库只有在路由把参数交给它的时候才算。
 * 理由在 `handsParameterTo` 那里：两个参数可以同名而不同义。
 *
 * @param {{name: string}} parameter the parameter from the document
 * @param {string[]} files the candidate files
 * @param {string} repoRoot the repository root
 * @returns {string[]} the values the backend accepts, empty when there is no vocabulary
 */
function vocabularyFor(parameter, files, repoRoot) {
  const found = [];
  for (const file of files) {
    const source = stripComments(fs.readFileSync(file, 'utf8'));
    const relative = path.relative(repoRoot, file).split(path.sep).join('/');

    // A route file owns its own vocabulary.
    const isLibrary = LIB_FILES.includes(relative);
    if (isLibrary) {
      // The library's own callers have to hand it the parameter. The route
      // files are the callers; they are found by looking for the library's
      // name in them.
      const callers = routeFilesFor(relative, repoRoot);
      const callerSources = callers.map((caller) => stripComments(fs.readFileSync(caller, 'utf8')));
      if (!handsParameterTo(callerSources, parameter.name, relative)) continue;
    }

    const values = vocabularyInSource(source, parameter.name);
    for (const value of values) {
      if (!found.includes(value)) found.push(value);
    }
  }
  return found;
}

/**
 * 哪个路由文件会调用这个库。
 *
 * 认亲靠库名出现在路由文件里——`platform.js` 里的 `listAccounts` 就是
 * `platform.js` 里的那个词表的调用者。
 *
 * @param {string} libPath the library's path relative to the repository root
 * @param {string} repoRoot the repository root
 * @returns {string[]} the route files that name the library
 */
function routeFilesFor(libPath, repoRoot) {
  const libraryName = path.basename(libPath, '.js');
  const routesDir = path.join(repoRoot, 'src', 'server', 'routes');
  if (!fs.existsSync(routesDir)) return [];
  const found = [];
  for (const entry of fs.readdirSync(routesDir)) {
    if (!entry.endsWith('.js')) continue;
    const full = path.join(routesDir, entry);
    const source = stripComments(fs.readFileSync(full, 'utf8'));
    if (source.includes(libraryName)) found.push(full);
  }
  return found;
}

/**
 * 一份代码里给这个参数准备的词表。
 *
 * @param {string} source the code, without its comments
 * @param {string} name the parameter name
 * @returns {string[]} the values the backend accepts
 */
function vocabularyInSource(source, name) {
  const camel = spellingsOf(name)[1] || name;
  // `ASSET_STATUSES` for `status`, `MCP_SCOPES` for `scopes`.
  const stem = camel.replace(/([a-z0-9])([A-Z])/g, '$1_$2').toUpperCase();
  const pattern = new RegExp(
    `const\\s+[A-Z0-9_]*${stem}[A-Z0-9_]*\\s*=\\s*\\[([^\\]]*)\\]`,
    'g',
  );
  const found = [];
  let match = pattern.exec(source);
  while (match) {
    for (const literal of match[1].match(/'[^']*'|"[^"]*"/g) || []) {
      found.push(literal.slice(1, -1));
    }
    match = pattern.exec(source);
  }
  return found;
}

/**
 * 这个查询参数的名字，可能长什么样。
 *
 * 文档里是 `status_class`，路由里读的是 `req.query.status_class`，
 * 传给库的时候又变成了 `statusClass`。三处拼写不一样，指的是同一个
 * 参数。所以规则问「参数被读了吗」的时候，三种拼法都算数。
 *
 * @param {string} name the parameter name from the document
 * @returns {string[]} the spellings that all mean the same parameter
 */
function spellingsOf(name) {
  const snake = String(name || '').trim();
  if (!snake) return [];
  const camel = snake.replace(/_([a-z0-9])/g, (_match, letter) => letter.toUpperCase());
  const kebab = snake.replace(/_/g, '-');
  return [...new Set([snake, camel, kebab])];
}

/**
 * 这段代码里有没有把这个参数接过去。
 *
 * @param {string[]} sources the code
 * @param {string} name the parameter name from the document
 * @returns {boolean}
 */
function readsParameter(sources, name) {
  const spellings = spellingsOf(name);
  return sources.some((text) => spellings.some((spelling) => text.includes(spelling)));
}

/**
 * The problems in one specification.
 *
 * @param {{repoRoot: string, specFile?: string}} options
 * @returns {string[]} the problems, empty when the specification holds
 */
export function findFilterEnumProblems({ repoRoot, specFile }) {
  const specPath = specFile || path.join(repoRoot, 'src', 'server', 'openapi.yaml');
  if (!fs.existsSync(specPath)) return [];
  const spec = yaml.load(fs.readFileSync(specPath, 'utf8'));

  const problems = [];
  for (const parameter of enumQueryParameters(spec)) {
    const files = handlerFilesFor(parameter.path, repoRoot);
    if (files.length === 0) continue;

    const sources = files.map((file) => stripComments(fs.readFileSync(file, 'utf8')));
    const source = sources.join('\n');

    // The parameter itself has to be read somewhere.
    if (!readsParameter(sources, parameter.name)) {
      problems.push(
        `${parameter.method} ${parameter.path}: the parameter \`${parameter.name}\` is declared ` +
          `with the values ${JSON.stringify(parameter.values)} but nothing reads it — ` +
          `a caller that filters by it gets the unfiltered answer`,
      );
      continue;
    }

    // And every value the document promises has to be handled.
    //
    // The value has to appear in a file that **takes part in this route**:
    // the route's own file, or a library the route hands the parameter to.
    // Counting a value that only appears in an unrelated library would let
    // a promise look honoured when it is not.
    const responsible = responsibleFiles(parameter, files, repoRoot);
    const responsibleSource = responsible
      .map((file) => stripComments(fs.readFileSync(file, 'utf8')))
      .join('\n');
    const missing = parameter.values.filter((value) => !mentions(responsibleSource, value));
    if (missing.length > 0) {
      problems.push(
        `${parameter.method} ${parameter.path}: the parameter \`${parameter.name}\` promises ` +
          `${JSON.stringify(parameter.values)}, but ${JSON.stringify(missing)} ` +
          `${missing.length === 1 ? 'is' : 'are'} never handled — a caller that asks for ` +
          `${missing.length === 1 ? 'it' : 'them'} gets an answer that does not honour the filter`,
      );
    }

    // And the other way round: a value the backend accepts but the document
    // does not offer is a class of thing a caller written to the document
    // can never ask for. The document is not wrong in the dangerous
    // direction — the filter still works — but it is wrong in the direction
    // that hides a state from the people who read the document.
    //
    // `failed` is the one that was missing: an asset whose job produced
    // nothing. The backend has always accepted it; the document never
    // mentioned it, so nobody knew it could be filtered for.
    //
    // The vocabulary is looked up **per file**, and a library only counts
    // when the route hands the parameter to it. Two parameters can share a
    // name and mean different things: `status` on the account directory
    // means "is this account switched off", `status` on the asset library
    // means "how far did the job get". The word `status` alone does not
    // tell them apart — the call does.
    const vocabulary = vocabularyFor(parameter, files, repoRoot);
    if (vocabulary.length > 0) {
      const undeclared = vocabulary.filter((value) => !parameter.values.includes(value));
      if (undeclared.length > 0) {
        problems.push(
          `${parameter.method} ${parameter.path}: the parameter \`${parameter.name}\` accepts ` +
            `${JSON.stringify(vocabulary)} on the server, but the document only offers ` +
            `${JSON.stringify(parameter.values)} — ${JSON.stringify(undeclared)} ` +
            `${undeclared.length === 1 ? 'is' : 'are'} unreachable for a caller written to it`,
        );
      }
    }
  }
  return problems;
}
