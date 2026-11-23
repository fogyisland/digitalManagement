/**
 * 一个组件没人引用，它就永远不会跑。
 *
 * ## 为什么这条规则存在
 *
 * 这个项目里真的发生过一件事：一个上传组件（`AssetUploader.tsx`）被改好了
 * ——分类下拉框取不到分类时会告诉读者，不再只往控制台里写一行。结果那个
 * 修复**一行都没生效**，因为真正在跑的传界面是另一个文件
 * （`ImportUploadTab.tsx`），它压根不 import 这个组件。
 *
 * 一个改好了但没人用的组件，比一个没改的组件更糟：它让人以为这件事已经
 * 做完了。
 *
 * ## 这条规则怎么判
 *
 * 它从**入口**出发做可达性分析：
 *
 *   1. 入口是 `main.tsx`（应用真正的起点）；
 *   2. 从入口出发，跟着 import 走；
 *   3. 走不到的文件，就是死代码。
 *
 * 走不到不是因为没人写 import，而是因为**写错了**：一个组件改了名，import
 * 还指着旧名字，编译会报错；但一个组件被整个删掉了用法，import 还留着，
 * 编译不报错——那个组件就静静地躺在那儿，永远不跑。
 *
 * 路由是第二条入口线：`router.tsx` 里 lazy import 的页面，读者点进去才会
 * 加载。它们算活的。
 *
 * ## 测试套件用到的模块也是活的
 *
 * 应用走不到 ≠ 死代码。`api/comfyNodes.ts` 应用从不 import 它——页面是
 * 直接调 `/comfy-nodes` 的——但**契约测试**import 它，用来检查 ComfyUI
 * 节点登记之后租户看得见自己的节点。把它当成死代码删掉，测试就断了。
 *
 * 所以除了应用的两个入口，还要把**测试套件 import 的模块**也算作活路：
 * 一个文件只要被测试 import 了，它就不是死的。
 *
 * ## 为什么不用正则
 *
 * import 有好几种写法：`import X from './X'`、`import { X } from './X'`、
 * `import type { X } from './X'`、动态 `import('./X')`。还要跟清楚
 * `@/` 这个别名指向哪儿。正则分不清这些，而可达性分析只要把 import 的
 * **模块说明符**读准就行。
 */

import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const ts = require('typescript');

/**
 * 入口文件：从它们出发能走到的，都算活的。
 */
export const DEFAULT_ENTRY_FILES = ['main.tsx', 'router.tsx'];

/**
 * 解析一个文件。
 *
 * @param {string} file
 * @returns {import('typescript').SourceFile}
 */
function parseFile(file) {
  const source = fs.readFileSync(file, 'utf8');
  return ts.createSourceFile(
    file,
    source,
    ts.ScriptTarget.Latest,
    true,
    file.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );
}

/**
 * 这个文件依赖哪些模块。
 *
 * 三种都要算：
 *
 *   - `import X from './X'` —— 静态 import；
 *   - `export { X } from './X'` —— **桶文件**（barrel）。页面经常写
 *     `import { Panel } from '@/components/ui'`，真正被 import 的是桶，
 *     不是 `Panel.tsx` 自己。只看 import 的话，每个组件都会被判成死代码。
 *   - `import('./X')` —— 动态 import。路由的页面是 lazy import 的，只看
 *     静态 import 会把每一个页面都判成死代码。
 *
 * @param {import('typescript').SourceFile} parsed
 * @returns {string[]} the module specifiers, verbatim
 */
export function findImports(parsed) {
  const specifiers = [];
  const visit = (node) => {
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
      specifiers.push(node.moduleSpecifier.text);
    }
    if (
      ts.isExportDeclaration(node) &&
      node.moduleSpecifier &&
      ts.isStringLiteral(node.moduleSpecifier)
    ) {
      specifiers.push(node.moduleSpecifier.text);
    }
    if (
      ts.isCallExpression(node) &&
      node.expression.kind === ts.SyntaxKind.ImportKeyword &&
      node.arguments.length > 0 &&
      ts.isStringLiteral(node.arguments[0])
    ) {
      specifiers.push(node.arguments[0].text);
    }
    node.forEachChild(visit);
  };
  visit(parsed);
  return specifiers;
}

/**
 * 把一个 import 说明符解析成磁盘上的文件。
 *
 * `@/…` 是 `src/client` 的别名；`./…` 和 `../…` 是相对路径。
 *
 * @param {string} srcDir
 * @param {string} fromFile
 * @param {string} specifier
 * @returns {string|null} the resolved file, or null when it is not ours
 */
export function resolveImport(srcDir, fromFile, specifier) {
  let base = null;
  if (specifier.startsWith('@/')) {
    base = path.join(srcDir, specifier.slice(2));
  } else if (specifier.startsWith('./') || specifier.startsWith('../')) {
    base = path.resolve(path.dirname(fromFile), specifier);
  } else {
    // A package — not our business.
    return null;
  }

  const candidates = [
    base,
    `${base}.ts`,
    `${base}.tsx`,
    `${base}.js`,
    `${base}.jsx`,
    path.join(base, 'index.ts'),
    path.join(base, 'index.tsx'),
    path.join(base, 'index.js'),
  ];
  for (const candidate of candidates) {
    try {
      if (fs.statSync(candidate).isFile()) return candidate;
    } catch {
      // keep looking
    }
  }
  return null;
}

/**
 * 递归收集目录下的源文件。
 *
 * @param {string} dir
 * @returns {string[]}
 */
export function collectSourceFiles(dir) {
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
 * 从入口出发，能走到的文件。
 *
 * @param {{srcDir: string, entryFiles?: string[]}} input
 * @returns {Set<string>} the reachable files, absolute
 */
export function findReachableFiles({ srcDir, entryFiles = DEFAULT_ENTRY_FILES }) {
  const reachable = new Set();
  const queue = [];

  for (const entry of entryFiles) {
    const full = path.join(srcDir, entry);
    try {
      if (fs.statSync(full).isFile()) queue.push(full);
    } catch {
      // An entry that does not exist is a different problem; skip it.
    }
  }

  while (queue.length > 0) {
    const file = queue.shift();
    if (!file) continue;
    const resolved = path.resolve(file);
    if (reachable.has(resolved)) continue;
    reachable.add(resolved);

    let parsed;
    try {
      parsed = parseFile(file);
    } catch {
      continue;
    }
    for (const specifier of findImports(parsed)) {
      const target = resolveImport(srcDir, file, specifier);
      if (target) queue.push(target);
    }
  }
  return reachable;
}

/**
 * 看起来像「前端模块路径」的字符串参数。
 *
 * 契约测试按路径加载前端模块：
 * `importFrontendModule(srcDir, 'api/comfyNodes.ts')`。模块说明符是**字符串
 * 参数**，不是 import 语句——静态分析看不见它。
 *
 * 只收「带前端后缀、且看起来像相对路径」的字面量：否则测试里每一个普通
 * 字符串（比如 `'GET /assets'`）都会变成一个候选路径。
 *
 * @param {import('typescript').SourceFile} parsed
 * @returns {string[]} the relative paths, verbatim
 */
export function findPathArguments(parsed) {
  const found = [];
  const visit = (node) => {
    if (
      ts.isCallExpression(node) &&
      node.arguments.some(
        (arg) =>
          ts.isStringLiteral(arg) &&
          /^[\w./@-]+\.(ts|tsx|js|jsx)$/.test(arg.text) &&
          !arg.text.startsWith('.'),
      )
    ) {
      for (const arg of node.arguments) {
        if (
          ts.isStringLiteral(arg) &&
          /^[\w./@-]+\.(ts|tsx|js|jsx)$/.test(arg.text) &&
          !arg.text.startsWith('.')
        ) {
          found.push(arg.text);
        }
      }
    }
    node.forEachChild(visit);
  };
  visit(parsed);
  return found;
}

/**
 * 把「前端模块的相对路径」解析成磁盘上的文件。
 *
 * @param {string} srcDir
 * @param {string} relative e.g. `api/comfyNodes.ts`
 * @returns {string|null}
 */
export function resolveFrontendPath(srcDir, relative) {
  const base = path.join(srcDir, relative);
  const candidates = [base, `${base}.ts`, `${base}.tsx`, path.join(base, 'index.ts')];
  for (const candidate of candidates) {
    try {
      if (fs.statSync(candidate).isFile()) return candidate;
    } catch {
      // keep looking
    }
  }
  return null;
}

/**
 * 测试套件 import 的模块。
 *
 * 契约测试把前端的模块直接 import 进来，在真实的服务器上跑它们
 * （`tests/lib/runtime.js` 的 `importFrontendModule`）。这些模块应用本身
 * 走不到——它们是**测试的入口**——但它们是活的：删掉一个，测试就断了。
 *
 * 而且有两种写法：
 *
 *   - 静态 import：`import { onlyTheTests } from '../src/client/api/OnlyTheTests'`
 *   - 按路径加载：`importFrontendModule(srcDir, 'api/comfyNodes.ts')`——
 *     契约测试就是这么加载前端模块的：模块说明符是一个**字符串**，不是
 *     import 语句。只认静态 import 的话，这一条路就漏了。
 *
 * @param {{repoRoot: string, srcDir: string}} input
 * @returns {Set<string>} the absolute paths the test suite imports
 */
export function findTestImportedModules({ repoRoot, srcDir }) {
  const imported = new Set();
  const testsDir = path.join(repoRoot, 'tests');

  const files = [];
  const walk = (dir) => {
    let entries = [];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (/\.(tsx?|jsx?)$/.test(entry.name)) files.push(full);
    }
  };
  walk(testsDir);

  for (const file of files) {
    let parsed;
    try {
      parsed = parseFile(file);
    } catch {
      continue;
    }
    for (const specifier of findImports(parsed)) {
      const target = resolveImport(srcDir, file, specifier);
      if (target) imported.add(path.resolve(target));
    }
    // The path-shaped strings: a module loaded by its path under `src/`.
    for (const relative of findPathArguments(parsed)) {
      const target = resolveFrontendPath(srcDir, relative);
      if (target) imported.add(path.resolve(target));
    }
  }
  return imported;
}

/**
 * 走不到的文件。
 *
 * @param {{repoRoot: string, srcDir: string, entryFiles?: string[]}} input
 * @returns {string[]} one line per unreachable file
 */
export function findDeadComponentProblems({ repoRoot, srcDir, entryFiles = DEFAULT_ENTRY_FILES }) {
  const reachable = findReachableFiles({ srcDir, entryFiles });
  // The test suite is an entry point of its own: a module it imports is
  // alive even when the application never reaches it.
  const testImported = findTestImportedModules({ repoRoot, srcDir });
  const problems = [];

  for (const file of collectSourceFiles(srcDir)) {
    const resolved = path.resolve(file);
    if (reachable.has(resolved)) continue;
    if (testImported.has(resolved)) continue;
    const relative = path.relative(repoRoot, file).split(path.sep).join('/');
    problems.push(
      `${relative} — nothing imports it, so it will never run: ` +
        `neither \`main.tsx\` nor \`router.tsx\` can reach it, and no other file imports it. ` +
        'A component nobody reaches is not a feature — it is a file that looks like one',
    );
  }
  return problems;
}
