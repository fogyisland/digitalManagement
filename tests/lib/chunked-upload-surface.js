/**
 * 分片上传这条路上得有一个真的界面。
 *
 * ## 为什么这条规则存在
 *
 * 后端有一整套分片上传的协议（`src/server/routes/upload.js`）：
 *
 *   - `POST /upload/init` —— 领一个会话，拿到 `chunk_size` 和
 *     `total_chunks`；
 *   - `PUT /upload/chunk/:session_id?chunk_index=N` —— 传一片，字段名是
 *     `chunk`（**单数**）；
 *   - `POST /upload/complete` —— 收尾，后端在**磁盘上**把碎片按序号拼起来。
 *
 * 前端也有一整套对应的封装（`src/client/api/assets.ts` 的 `initUpload` /
 * `uploadChunk` / `completeUpload`），还有对应的类型。
 *
 * 而**没有任何一个界面走这条路**。导入页的 `ImportUploadTab` 只发一次
 * `POST /assets/upload`——整个文件在浏览器内存里，在一次请求里送到服务器。
 *
 * 这不是「少一个优化」，是**功能没做完**：后端专门为「文件放不进内存」这
 * 个场景写的协议，前端没有入口。整份文件必须在浏览器里完整地待着。
 *
 * ## 这条规则怎么判
 *
 * 它找前端**界面**里（`pages/` 和 `components/`，不算 `api/`）有没有真的
 * 调那三个方法之一：
 *
 *   - `assetsApi.initUpload(...)`
 *   - `assetsApi.uploadChunk(...)`
 *   - `assetsApi.completeUpload(...)`
 *
 * 只在 `api/` 里出现不算——封装本身就在那里，规则要问的是「有没有人用它」。
 *
 * ## 为什么不用正则
 *
 * 三个方法名都是普通标识符，正则能匹配——但正则分不清
 * `assetsApi.initUpload` 和某个同名局部变量。规则读的是语法树：属性访问
 * 的根必须**就是** `assetsApi`。
 *
 * ## 「有没有人用它」还不够
 *
 * 第一版的规则问的是「有没有哪个文件调了那三个方法」，答案是有——
 * `hooks/useChunkedUpload.ts`。于是规则通过了，而这条路上**一个界面都
 * 没有**：那个 hook 自己没被任何页面用，整个功能从外面看根本不存在。
 *
 * 一条只问「有没有人调」的规则，会被一段**没人调**的代码满足。
 *
 * 所以规则现在问的是「**有没有人调，而且这个人是界面的一部分**」：
 * 从调了那三个方法的文件出发，沿着 import 往上走，一直走到 `pages/`
 * 里的一个页面为止。走得到，这条路是通的；走不到，那段代码是死的。
 */

import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const ts = require('typescript');

/**
 * 分片上传那三个方法名。
 *
 * 三个都得有：领会话、传片、收尾。少一个，这条路都走不通。
 */
const CHUNK_METHODS = ['initUpload', 'uploadChunk', 'completeUpload'];

/**
 * 这些目录是「界面」。
 *
 * `api/` 不在其中——封装本身就在那里，规则要问的是「有没有人用它」。
 * `hooks/` 在其中：走这条路的那段代码可以住在一个 hook 里，而 hook 就是
 * 界面的一部分。
 */
const UI_DIRS = ['pages', 'components', 'hooks'];

/**
 * 界面的「根」——人真正能打开的那一层。
 *
 * 只有 `pages/` 里的东西是**能到达**的：`hooks/` 和 `components/` 里的
 * 代码，如果没人从页面引过去，就是死的。
 */
const PAGE_DIR = 'pages';
/**
 * 递归收集目录下的源文件。
 *
 * @param {string} dir
 * @returns {string[]}
 */
function collectSourceFiles(dir) {
  const found = [];
  let entries = [];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return found;
  }
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      found.push(...collectSourceFiles(full));
    } else if (/\.tsx?$/.test(entry.name) && !entry.name.endsWith('.d.ts')) {
      found.push(full);
    }
  }
  return found;
}

/**
 * 界面里真的调了那几个方法吗。
 *
 * @param {import('typescript').SourceFile} parsed
 * @returns {Set<string>} the method names that were called
 */
export function findChunkedUploadCalls(parsed) {
  const called = new Set();
  const visit = (node) => {
    if (
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      CHUNK_METHODS.includes(node.expression.name.text)
    ) {
      const owner = node.expression.expression;
      // `assetsApi.uploadChunk(...)` —— 属性访问的根必须是 `assetsApi`。
      if (ts.isIdentifier(owner) && owner.text === 'assetsApi') {
        called.add(node.expression.name.text);
      }
    }
    node.forEachChild(visit);
  };
  visit(parsed);
  return called;
}

/**
 * 一个文件里的问题。
 *
 * @param {{repoRoot: string, file: string}} input
 * @returns {string[]} one line per problem, empty when the file holds up
 */
export function findChunkedUploadProblemsInFile({ repoRoot, file }) {
  const problems = [];
  const relative = path.relative(repoRoot, file).split(path.sep).join('/');

  let parsed;
  try {
    parsed = ts.createSourceFile(
      file,
      fs.readFileSync(file, 'utf8'),
      ts.ScriptTarget.Latest,
      true,
      file.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
    );
  } catch (error) {
    return [`${relative} could not be parsed: ${error instanceof Error ? error.message : error}`];
  }

  const called = findChunkedUploadCalls(parsed);
  for (const method of CHUNK_METHODS) {
    if (called.has(method)) continue;
    problems.push(
      `${relative} — the chunked upload path is not driven here: nothing calls ` +
        `assetsApi.${method}(), so a file that does not fit in the browser's memory has ` +
        'no way in. The backend has the whole protocol; the interface must reach it',
    );
  }

  return problems;
}

/**
 * 整个前端里的问题。
 *
 * 规则问的是「**有没有**一个界面走这条路」，不是「每一个界面都走这条路」。
 * 所以这里把三个方法**合起来**看：谁把这条路整个走完了，谁就是那条路。
 * 三个方法散在三个页面上，谁也没走完——那也算没有路。
 *
 * @param {{srcDir: string, repoRoot: string}} input
 * @returns {string[]}
 */
export function findChunkedUploadProblems({ srcDir, repoRoot }) {
  return findChunkedUploadProblemsInDirs({
    dirs: UI_DIRS.map((dir) => path.join(srcDir, dir)),
    repoRoot,
  });
}

/**
 * 一组目录里的问题。
 *
 * 夹具用这个：把夹具的目录传进来，规则就在夹具上跑，夹具说的就是规则
 * 真的会说的那些话。
 *
 * @param {{dirs: string[], repoRoot: string}} input
 * @returns {string[]}
 */
export function findChunkedUploadProblemsInDirs({ dirs, repoRoot }) {
  const drivers = [];
  const allCalled = new Set();

  for (const dir of dirs) {
    for (const file of collectSourceFiles(dir)) {
      const called = findChunkedUploadCalls(parseUiFile(file));
      if (called.size === 0) continue;
      const relative = path.relative(repoRoot, file).split(path.sep).join('/');
      drivers.push({ file: relative, called });
      for (const method of called) allCalled.add(method);
    }
  }

  const problems = [];
  for (const method of CHUNK_METHODS) {
    if (allCalled.has(method)) continue;
    problems.push(
      `no interface drives the chunked upload: nothing calls assetsApi.${method}(), ` +
        "so a file that does not fit in the browser's memory has no way in. The " +
        'backend has the whole protocol; the interface must reach it',
    );
  }

  // 三个方法散在几个页面上，谁也没走完——那也是没有路。
  if (allCalled.size === CHUNK_METHODS.length) {
    const complete = drivers.find((driver) => CHUNK_METHODS.every((m) => driver.called.has(m)));
    if (!complete) {
      problems.push(
        'the chunked upload is split across files, so no one file walks the whole path: ' +
          `assetsApi.initUpload / uploadChunk / completeUpload are called from ` +
          `${drivers.map((d) => d.file).join(', ')} — one caller has to do all three, ` +
          'or the session is opened and abandoned',
      );
    }
  }

  // And the path has to be **reachable**. A hook that walks the whole
  // protocol and that no page ever calls is not a path — it is code.
  problems.push(...findUnreachableProblems({ dirs, repoRoot, drivers }));

  return problems;
}

/**
 * 找出「有人调，但没人用得着」的那条路。
 *
 * 从调了那三个方法的文件出发，沿着 import 往上走，走到 `pages/` 里的一个
 * 页面为止。走得到——这条路是通的。走不到——那段代码是死的，功能对外面
 * 来说不存在。
 *
 * @param {{dirs: string[], repoRoot: string, drivers: {file: string, called: Set<string>}[]}} input
 * @returns {string[]}
 */
export function findUnreachableProblems({ dirs, repoRoot, drivers }) {
  // The complete walk has to be in one place: a file that calls all three
  // methods is the one that owns the path.
  const complete = drivers.find((driver) => CHUNK_METHODS.every((m) => driver.called.has(m)));
  if (!complete) return [];

  // Every path is absolute from here on: the directories may be given
  // relative to the caller's cwd, and the walk compares paths it read from
  // the filesystem with paths it built from a repo-relative name. Mixing
  // the two makes the comparison silently fail.
  const files = [];
  for (const dir of dirs) files.push(...collectSourceFiles(dir).map((f) => path.resolve(f)));

  // Who imports whom. The edges are the other way round: from the file that
  // drives the protocol, walk *up* to the files that pull it in.
  const importers = buildImporterIndex(files);

  const start = path.resolve(repoRoot, complete.file);
  if (!files.includes(start)) {
    // The driver lives outside the directories being scanned — the caller
    // knows more than this rule does, so it stays quiet.
    return [];
  }

  // The walk up. A file in `pages/` is the end of it: a person can open
  // that page, and the page can pull the driver in.
  const seen = new Set([start]);
  const queue = [start];
  let reachable = false;

  while (queue.length > 0) {
    const current = queue.shift();
    if (isInPageDir(current, repoRoot)) {
      reachable = true;
      break;
    }
    for (const importer of importers.get(current) ?? []) {
      if (seen.has(importer)) continue;
      seen.add(importer);
      queue.push(importer);
    }
  }

  if (reachable) return [];

  return [
    'the chunked upload is unreachable: ' +
      `${complete.file} drives the whole protocol, but no page in ${PAGE_DIR}/ imports it ` +
      '(directly or through a hook or a component). The code is correct and the feature is ' +
      'still absent — a page has to reach it, or the path does not exist',
  ];
}

/**
 * 这个文件在 `pages/` 里吗。
 *
 * @param {string} file
 * @param {string} repoRoot
 * @returns {boolean}
 */
function isInPageDir(file, repoRoot) {
  const relative = path.relative(repoRoot, file).split(path.sep);
  return relative.includes(PAGE_DIR);
}

/**
 * 这个文件是不是在扫描的目录**外面**。
 *
 * @param {string} file
 * @param {string[]} dirs
 * @returns {boolean}
 */
function isInsideAnyDir(file, dirs) {
  const absolute = path.resolve(file);
  return dirs.some((dir) => {
    const base = path.resolve(dir);
    const relative = path.relative(base, absolute);
    return relative !== '' && !relative.startsWith('..') && !path.isAbsolute(relative);
  });
}

/**
 * 谁引了谁——反过来的一张表。
 *
 * @param {string[]} files
 * @returns {Map<string, string[]>} 被引用的文件 → 引它的文件
 */
function buildImporterIndex(files) {
  const index = new Map();
  const known = new Set(files);

  for (const file of files) {
    const parsed = parseUiFile(file);
    for (const specifier of collectImportSpecifiers(parsed)) {
      const target = resolveRelativeImport(file, specifier);
      if (!target) continue;
      // Only the files being scanned matter: the walk is about the
      // interface's own structure.
      if (!known.has(target)) continue;
      const list = index.get(target) ?? [];
      list.push(file);
      index.set(target, list);
    }
  }

  return index;
}

/**
 * 这个文件 import 了哪些模块。
 *
 * @param {import('typescript').SourceFile} parsed
 * @returns {string[]}
 */
function collectImportSpecifiers(parsed) {
  const specifiers = [];
  const visit = (node) => {
    if (
      (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) &&
      node.moduleSpecifier &&
      ts.isStringLiteral(node.moduleSpecifier)
    ) {
      specifiers.push(node.moduleSpecifier.text);
    }
    node.forEachChild(visit);
  };
  visit(parsed);
  return specifiers;
}

/**
 * 把一个 import 说明符解成一个真实路径。
 *
 * 只认相对说明符（`./x`、`../x`）和 `@/` 别名——那两种是前端自己的写法。
 * 别的（`react`、`antd`）不是界面里的文件。
 *
 * @param {string} fromFile
 * @param {string} specifier
 * @returns {string|null}
 */
function resolveRelativeImport(fromFile, specifier) {
  const dir = path.dirname(fromFile);
  let base = null;
  if (specifier.startsWith('./') || specifier.startsWith('../')) {
    base = path.resolve(dir, specifier);
  } else if (specifier.startsWith('@/')) {
    // The `@/` alias points at the source root, which is two levels up from
    // a file in `pages/`, `components/` or `hooks/`.
    const srcRoot = findSourceRoot(fromFile);
    if (!srcRoot) return null;
    base = path.join(srcRoot, specifier.slice(2));
  } else {
    return null;
  }

  const candidates = [
    base,
    `${base}.ts`,
    `${base}.tsx`,
    path.join(base, 'index.ts'),
    path.join(base, 'index.tsx'),
  ];
  for (const candidate of candidates) {
    try {
      if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) return candidate;
    } catch {
      // A path that cannot be read is a path that is not there.
    }
  }
  return null;
}

/**
 * 找到源码根目录——`@/` 别名指的那个。
 *
 * 根目录是那个**同时装着 `pages/`** 的目录：前端源码的根就是
 * `src/client`，而 `pages/` 住在它下面。往上走的时候不能只看当前这条
 * 路径——一个住在 `components/` 里的文件的上级里没有 `pages/`，所以要找
 * 的是某个**祖先**的兄弟目录 `pages/`。
 *
 * @param {string} file
 * @returns {string|null}
 */
function findSourceRoot(file) {
  let dir = path.dirname(file);
  for (let depth = 0; depth < 8; depth += 1) {
    const parent = path.dirname(dir);
    if (parent === dir) break;
    // The ancestor that also holds a `pages/` directory is the source root.
    if (fs.existsSync(path.join(dir, PAGE_DIR)) && fs.statSync(path.join(dir, PAGE_DIR)).isDirectory()) {
      return dir;
    }
    dir = parent;
  }
  return null;
}

/**
 * 解析一个界面文件。
 *
 * @param {string} file
 * @returns {import('typescript').SourceFile}
 */
function parseUiFile(file) {
  return ts.createSourceFile(
    file,
    fs.readFileSync(file, 'utf8'),
    ts.ScriptTarget.Latest,
    true,
    file.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );
}
