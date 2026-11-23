/**
 * 没人接住的失败。
 *
 * ## 为什么这条规则存在
 *
 * 一个 `await` 抛出的异常，只有被 `try/catch` 接住，才会有人告诉用户。
 * 没有 `catch` 的话，拒绝会一路冒到事件循环：浏览器控制台里一句
 * "Uncaught (in promise) AxiosError: Request failed with status code 400"，
 * 界面上什么都没有——弹窗还开着，按钮不转了，人看不出发生了什么。
 *
 * 这不是理论上的难看。`FormModal` 的提交处理器曾经是
 * `try { await onSubmit(values) } finally { setSubmitting(false) }`:
 * 没有 `catch`，所以任何一个保存失败都是静默的。而拦截器不弹提示
 * （它只管令牌轮换和跳登录页），于是九个页面的写操作全是哑的。
 *
 * ## 这条规则盯哪一层
 *
 * **只有 UI 层**（`src/client/pages/` 与 `src/client/components/`）。
 *
 * 传输层（`src/client/api/`）的职责就是**拒绝**：它把后端的拒绝原样往
 * 上抛，让调用方去处理。给 `apiGet` 套一个 catch 只会把错误吞掉，让每个
 * 调用方都以为成功——那是更糟的 bug，不是更好的。
 *
 * `src/client/pages/init/initApi.ts` 也是传输层：向导的每一步都自己
 * `try/catch`（见 `InitAdmin.tsx`、`InitSeed.tsx`），它只需要把拒绝
 * 往上抛。
 *
 * ## 传输层在哪儿
 *
 * 传输层不是靠目录划分的——`src/client/pages/init/initApi.ts` 住在
 * `pages/` 下面，却是向导自己的 API 层。规则按**文件**排除它，因为
 * 「拒绝是约定」这件事是逐个模块说的，不是逐个目录说的。
 *
 * ## 什么算「没人接住」
 *
 * 三件事同时成立才算：
 *
 *   1. 这个 `await` **可能拒绝**；
 *   2. 它**不在**某个带 `catch` 的 `try` 块里；
 *   3. 它的链路上**没有** `.catch(...)`。
 *
 * 第 1 条不是想当然，有两处需要特别小心：
 *
 *   - `Promise.allSettled(...)` **永远不拒绝**——它把每一项的成败都收进
 *     结果数组里，自己只会在极端情况下抛。所以 `await` 它是安全的。
 *   - 一个**在本文件里定义、自己会接住失败的函数**，也不会拒绝。
 *     `useApi` 的 `reload` 就是这样：它在内部 `catch` 了，把错误放进
 *     state，所以 `await reload()` 永远不抛。规则会顺着调用找到那个定义，
 *     看见里面自带 `catch`，就不再报。
 *
 * ## 为什么盯本地函数
 *
 * 一个**导出**的函数，它的拒绝是它对调用方的**约定**：调用方可以接住。
 * `apiGet` 就是这么用的。
 *
 * 但一个**本地**的函数——组件里的 `const onCreate = async () => {…}`——
 * 它的拒绝没有约定可言：React 调用它，然后就没有然后了。规则报的是
 * 这一类。
 *
 * `FormModal` 的 `handleOk` 正是这样：它是组件里的局部函数，调用点是
 * `onOk={() => void handleOk()}`——`void` 明明白白地说「我不等它」。
 */

import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const ts = require('typescript');

/**
 * 这些调用不会拒绝，所以 `await` 它们是安全的。
 *
 * `message` 之类的东西不在这里——它们返回 `void`，`await` 一个 `void`
 * 根本不该出现在代码里。
 */
const NEVER_REJECTS = new Set([
  'setTimeout',
  'setInterval',
  'Promise',
  'structuredClone',
  'resolve',
  'allSettled',
]);

/**
 * 传输层的文件：它们的拒绝是它们对调用方的约定。
 *
 * 相对仓库根的路径。`src/client/api/` 整个目录由扫描范围排除，这里
 * 只列**住在 UI 层目录里、却其实是传输层**的文件。
 */
const TRANSPORT_FILES = new Set(['src/client/pages/init/initApi.ts']);

/**
 * 这个文件是传输层吗？
 *
 * @param {string} relative 相对仓库根的路径（正斜杠）
 * @returns {boolean}
 */
function isTransportFile(relative) {
  return TRANSPORT_FILES.has(relative);
}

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
    file.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TSX,
  );
}

/**
 * 被调用的那个名字。
 *
 * @param {import('typescript').Expression} expression
 * @returns {string}
 */
function calleeName(expression) {
  if (ts.isIdentifier(expression)) return expression.text;
  if (ts.isPropertyAccessExpression(expression)) return expression.name.text;
  return '';
}

/**
 * 这个初始化式里藏着的那份函数。
 *
 * `const load = async () => {…}` 的初始化式**就是**函数；
 * `const load = useCallback(async () => {…}, [deps])` 的初始化式是**调用**，
 * 函数藏在它的第一个参数里——两种都要认，否则 `useCallback` 包出来的
 * 本地函数就被漏掉了。
 *
 * @param {import('typescript').Expression} initializer
 * @returns {import('typescript').FunctionLikeDeclaration | undefined}
 */
function functionInInitializer(initializer) {
  if (ts.isArrowFunction(initializer) || ts.isFunctionExpression(initializer)) {
    return initializer;
  }
  if (
    ts.isCallExpression(initializer) &&
    initializer.arguments.length > 0 &&
    (ts.isArrowFunction(initializer.arguments[0]) ||
      ts.isFunctionExpression(initializer.arguments[0]))
  ) {
    return initializer.arguments[0];
  }
  return undefined;
}

/**
 * 收集这个文件里**本文件定义**的函数：名字 → 定义节点。
 *
 * 只收本文件的定义：别的文件的函数不在这一层的判断里（跨文件的调用链
 * 追不到，追到了也说不清）。
 *
 * @param {import('typescript').SourceFile} parsed
 * @returns {Map<string, import('typescript').FunctionLikeDeclaration>}
 */
function collectLocalFunctions(parsed) {
  const found = new Map();
  const visit = (node) => {
    if (ts.isFunctionDeclaration(node) && node.name) {
      found.set(node.name.text, node);
    }
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer) {
      const fn = functionInInitializer(node.initializer);
      if (fn) found.set(node.name.text, fn);
    }
    node.forEachChild(visit);
  };
  visit(parsed);
  return found;
}

/**
 * 收集这个文件里 `useApi(...)` 的结果变量名，以及从它们身上解构出来的
 * `reload` 的本地名字。
 *
 * `useApi` 的 `reload` **不会拒绝**：它在自己的 `catch` 里把失败收进
 * state，然后正常返回。所以 `await state.reload()` 永远不抛——等着它是
 * 安全的，规则不该报它。
 *
 * 规则认的是「这个 `reload` 是从 `useApi` 来的」，不是「这个函数叫
 * reload」——后者会把任何叫 `reload` 的函数都放过，那就漏了。
 *
 * 解构也算：`const { reload: fetchCategories } = categoriesState;` 之后
 * `await fetchCategories()` 一样不抛。所以解构出来的名字也要认。
 *
 * @param {import('typescript').SourceFile} parsed
 * @returns {{results: Set<string>, reloads: Set<string>}}
 */
function collectUseApiResults(parsed) {
  const results = new Set();
  const reloads = new Set();

  const visit = (node) => {
    if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      node.initializer &&
      ts.isCallExpression(node.initializer) &&
      calleeName(node.initializer.expression) === 'useApi'
    ) {
      results.add(node.name.text);
    }
    // `const { reload: fetchCategories } = categoriesState;`
    if (
      ts.isVariableDeclaration(node) &&
      ts.isObjectBindingPattern(node.name) &&
      node.initializer &&
      ts.isIdentifier(node.initializer)
    ) {
      for (const element of node.name.elements) {
        if (
          element.propertyName &&
          ts.isIdentifier(element.propertyName) &&
          element.propertyName.text === 'reload' &&
          ts.isIdentifier(element.name)
        ) {
          reloads.add(element.name.text);
        }
      }
    }
    node.forEachChild(visit);
  };
  visit(parsed);
  return { results, reloads };
}

/**
 * 这个访问是不是 `useApi(...).reload`？
 *
 * @param {import('typescript').Expression} expression
 * @param {{results: Set<string>, reloads: Set<string>}} useApi
 * @returns {boolean}
 */
function isUseApiReload(expression, useApi) {
  if (!ts.isPropertyAccessExpression(expression)) return false;
  if (expression.name.text !== 'reload') return false;
  const owner = expression.expression;
  if (!ts.isIdentifier(owner)) return false;
  return useApi.results.has(owner.text);
}

/**
 * 这个函数体里**自己**接住了失败吗？
 *
 * 有 `catch` 的 `try` 块意味着这个函数不往外抛——`useApi` 的 `run` 就是
 * 这样：它在内部 `catch`，把错误放进 state，然后正常返回。
 *
 * @param {import('typescript').FunctionLikeDeclaration} fn
 * @returns {boolean}
 */
function handlesItsOwnFailure(fn) {
  // 箭头函数可以写成 `() => expr`——那种没有块，也没有 body。
  const body = fn.body;
  if (!body || !ts.isBlock(body)) return false;

  let found = false;
  const visit = (node) => {
    if (found) return;
    if (ts.isTryStatement(node) && node.catchClause) {
      found = true;
      return;
    }
    // 嵌套的函数体不算——它的 catch 接不住外层函数的 await。
    if (ts.isFunctionLike(node) && node !== fn) return;
    node.forEachChild(visit);
  };
  visit(body);
  return found;
}

/**
 * 这个 `await` 的表达式有没有可能拒绝？
 *
 * @param {import('typescript').Expression} expression
 * @param {Map<string, import('typescript').FunctionLikeDeclaration>} localFunctions
 * @returns {boolean}
 */
function mayReject(expression, localFunctions, useApi) {
  if (ts.isAwaitExpression(expression)) {
    return mayReject(expression.expression, localFunctions, useApi);
  }
  if (ts.isCallExpression(expression)) {
    const callee = expression.expression;
    const name = calleeName(callee);
    if (NEVER_REJECTS.has(name)) return false;
    // `new Error(...)` 之类的新建表达式不会拒绝。
    if (callee.kind === ts.SyntaxKind.NewKeyword) return false;
    // `useApi(...).reload()` —— 它在自己的 catch 里收着失败，不往外抛。
    if (isUseApiReload(callee, useApi)) return false;
    // 从 `useApi` 的结果上解构出来的 `reload` —— 同上。
    if (ts.isIdentifier(callee) && useApi.reloads.has(callee.text)) return false;
    // 本文件里定义的、会自己接住失败的函数——它不往外抛。
    if (ts.isIdentifier(callee)) {
      const local = localFunctions.get(callee.text);
      if (local && handlesItsOwnFailure(local)) return false;
    }
    return true;
  }
  if (ts.isIdentifier(expression)) return true;
  if (ts.isPropertyAccessExpression(expression)) return true;
  return false;
}

/**
 * 这个节点是不是在某个带 `catch` 的 `try` 块里？
 *
 * `catch` 块**自己**不算：那里的 `try` 已经触发过一次了，块里的新失败
 * 是新的拒绝，`catch` 接不住它——它得再有一层 `try/catch`。
 *
 * @param {import('typescript').Node} node
 * @param {import('typescript').Node} stopAt 走到这里就停（函数体的边界）
 * @returns {boolean}
 */
function insideHandledTry(node, stopAt) {
  let current = node.parent;
  while (current && current !== stopAt) {
    // 走进了 catch 块——外层那个 try 已经用过了。
    if (ts.isCatchClause(current)) return false;
    if (ts.isTryStatement(current) && current.catchClause) return true;
    current = current.parent;
  }
  return false;
}

/**
 * 这个 `await` 的链路上有没有 `.catch(...)`？
 *
 * `await foo().catch(...)` 和 `(await foo()).catch(...)` 都被接住了；
 * `await foo()` 没有。
 *
 * @param {import('typescript').Expression} expression
 * @returns {boolean}
 */
function hasCatchOnChain(expression) {
  let current = expression;
  while (current) {
    // `foo.catch(…)` —— 成员名是 catch，这就是接住了。
    if (
      ts.isCallExpression(current) &&
      ts.isPropertyAccessExpression(current.expression) &&
      current.expression.name.text === 'catch'
    ) {
      return true;
    }
    // `(await foo()).catch(…)` —— 成员访问在 await 的外面，链还没走到。
    if (ts.isPropertyAccessExpression(current) && current.name.text === 'catch') {
      return true;
    }
    if (ts.isCallExpression(current)) {
      current = current.expression;
      continue;
    }
    if (ts.isPropertyAccessExpression(current)) {
      current = current.expression;
      continue;
    }
    break;
  }
  return false;
}

/**
 * 这个函数是**导出**的吗？
 *
 * 导出的函数，它的拒绝是它对调用方的约定——调用方可以接住。组件里的
 * 局部函数没有这种约定：React 调用它，然后就结束了。
 *
 * 只看**这个函数自己**。一个 `export default function Page()` 里面的
 * `const onSave = async () => {…}` 仍然是局部的：React 调用的是 `onSave`，
 * 不是 `Page`，所以 `onSave` 的拒绝照样跑到事件循环里去。
 *
 * @param {import('typescript').Node} node
 * @returns {boolean}
 */
function isExported(node) {
  if (ts.isFunctionDeclaration(node)) {
    const modifiers = ts.getCombinedModifierFlags(node);
    return (modifiers & ts.ModifierFlags.Export) !== 0;
  }
  if (ts.isVariableDeclaration(node)) {
    // `export const foo = async () => {…}` —— 变量声明自己带 export 修饰符。
    const modifiers = ts.getCombinedModifierFlags(node);
    return (modifiers & ts.ModifierFlags.Export) !== 0;
  }
  // `export const foo = async () => {…}` 里的箭头函数：修饰符在它外层的
  // 变量声明上。
  if (ts.isArrowFunction(node) || ts.isFunctionExpression(node)) {
    const declaration = node.parent;
    if (declaration && ts.isVariableDeclaration(declaration)) {
      const modifiers = ts.getCombinedModifierFlags(declaration);
      return (modifiers & ts.ModifierFlags.Export) !== 0;
    }
  }
  return false;
}

/**
 * 找到所有没有被接住的 `await`。
 *
 * 每个函数都是**自己的**边界：`await` 找的是离它最近的那个函数的
 * `try/catch`。一个 `try` 在外层函数里，接不住内层函数的 `await`。
 *
 * @param {import('typescript').Node} node
 * @param {import('typescript').Node} functionBoundary 走到这里就停（函数体的边界）
 * @param {Map<string, import('typescript').FunctionLikeDeclaration>} localFunctions
 * @param {{results: Set<string>, reloads: Set<string>}} useApi
 * @param {import('typescript').AwaitExpression[]} out
 * @returns {void}
 */
function findUncaughtAwaits(node, functionBoundary, localFunctions, useApi, out) {
  if (ts.isAwaitExpression(node)) {
    const inner = node.expression;
    if (
      !insideHandledTry(node, functionBoundary) &&
      !hasCatchOnChain(inner) &&
      mayReject(inner, localFunctions, useApi) &&
      !isExported(functionBoundary)
    ) {
      out.push(node);
    }
  }
  node.forEachChild((child) => {
    // 进了另一个函数，边界就换成那个函数——它自己的 `try/catch` 才能
    // 接住它的 `await`。
    const boundary = ts.isFunctionLike(child) ? child : functionBoundary;
    findUncaughtAwaits(child, boundary, localFunctions, useApi, out);
  });
}

/**
 * 一个文件里的问题。
 *
 * @param {{repoRoot: string, file: string}} input
 * @returns {string[]}
 */
export function findUnhandledRejectionProblemsInFile({ repoRoot, file }) {
  const problems = [];
  const relative = path.relative(repoRoot, file).split(path.sep).join('/');
  if (isTransportFile(relative)) return problems;
  let parsed;
  try {
    parsed = parseFile(file);
  } catch (error) {
    return [`${relative} could not be parsed: ${error instanceof Error ? error.message : error}`];
  }

  const localFunctions = collectLocalFunctions(parsed);
  const useApi = collectUseApiResults(parsed);

  /** @type {import('typescript').AwaitExpression[]} */
  const awaits = [];
  findUncaughtAwaits(parsed, parsed, localFunctions, useApi, awaits);

  for (const node of awaits) {
    const line = parsed.getLineAndCharacterOfPosition(node.getStart()).line + 1;
    problems.push(
      `${relative}:${line} — this await has nothing to catch its failure: the rejection ` +
        'reaches the event loop, the reader sees nothing, and the form sits there as if it had ' +
        'worked. Wrap it in try/catch and report it with describeError()',
    );
  }
  return problems;
}

/**
 * 整个前端 UI 层里的问题。
 *
 * 传输层不在视野里——它的拒绝是它对调用方的约定。
 *
 * @param {{srcDirs: string[], repoRoot: string}} input
 * @returns {string[]}
 */
export function findUnhandledRejectionProblems({ srcDirs, repoRoot }) {
  const problems = [];
  for (const dir of srcDirs) {
    for (const file of collectSourceFiles(dir)) {
      problems.push(...findUnhandledRejectionProblemsInFile({ repoRoot, file }));
    }
  }
  return problems;
}
