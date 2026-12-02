/**
 * 抓「用了一个不存在于这里的名字」。
 *
 * ## 这条规则为什么存在
 *
 * 重构 `routes/apikeys.js` 的 import 时，`clampScopes` 被从顶部删掉了，
 * 但 `PUT /api-keys/:id` 里还在用它。当时是怎么验的？
 *
 *   - `node -e "require('./routes/apikeys')"` 打印 loads ok —— **函数体没有
 *     被执行**，所以那个名字从没被求值；
 *   - 类型检查只管前端 TypeScript；
 *   - 契约检查读的是路由表，不读函数体；
 *   - 单元测试没有覆盖 PUT。
 *
 * 四条路都放它过去。于是租户管理员点一下「停用」，服务端 500：
 * `ReferenceError: clampScopes is not defined`。
 *
 * 这是**一个名字**的错误，不是逻辑错误，所以它应该被静态地抓到，而不是等
 * 用户点到。这里用 TypeScript 的解析器读源码，检查每个标识符在它出现的
 * 位置是否可见：导入、参数、局部声明、Node 全局，或者同文件里声明过。
 *
 * ## 它不做什么
 *
 * 它不是完整的 linter：不查未使用的变量、不查类型、不查风格。它只回答
 * 一个问题——**这个名字在这里存在吗**。
 */

import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const ts = require('typescript');

/** Names that exist everywhere in a Node module. */
const NODE_GLOBALS = new Set([
  'require', 'module', 'exports', '__dirname', '__filename', 'process', 'console',
  'Buffer', 'global', 'globalThis', 'setTimeout', 'clearTimeout', 'setInterval',
  'clearInterval', 'setImmediate', 'clearImmediate', 'queueMicrotask', 'URL',
  'URLSearchParams', 'TextEncoder', 'TextDecoder', 'AbortController', 'fetch',
  'FormData', 'Blob', 'Headers', 'Request', 'Response', 'structuredClone',
  'Promise', 'JSON', 'Math', 'Date', 'RegExp', 'Error', 'TypeError', 'RangeError',
  'SyntaxError', 'ReferenceError', 'Map', 'Set', 'WeakMap', 'WeakSet', 'Symbol',
  'Number', 'String', 'Boolean', 'Array', 'Object', 'Function', 'BigInt', 'Intl',
  'parseInt', 'parseFloat', 'isNaN', 'isFinite', 'encodeURIComponent',
  'decodeURIComponent', 'encodeURI', 'decodeURI', 'escape', 'unescape', 'undefined',
  'NaN', 'Infinity', 'arguments', 'eval', 'Reflect', 'Proxy', 'ArrayBuffer',
  'DataView', 'Uint8Array', 'Int8Array', 'Uint16Array', 'Int16Array',
  'Uint32Array', 'Int32Array', 'Float32Array', 'Float64Array', 'BigInt64Array',
  'BigUint64Array', 'Atomics', 'SharedArrayBuffer', 'AggregateError',
  // Node ≥18 web globals.
  'ReadableStream', 'WritableStream', 'TransformStream', 'ByteLengthQueuingStrategy',
  'CountQueuingStrategy', 'crypto', 'performance', 'atob', 'btoa',
]);

/** Every name a binding pattern introduces (`{ a, b: c }`, `[x]`, `...rest`). */
function addBindingNames(name, into) {
  if (!name) return;
  if (ts.isIdentifier(name)) {
    into.add(name.text);
    return;
  }
  for (const element of name.elements || []) {
    if (ts.isBindingElement(element)) addBindingNames(element.name, into);
  }
}

/** Declarations introduced by one statement, if any. */
function collectDeclared(statement, into) {
  if (ts.isImportDeclaration(statement)) {
    const clause = statement.importClause;
    if (!clause) return;
    if (clause.name) into.add(clause.name.text);
    const bindings = clause.namedBindings;
    if (!bindings) return;
    if (ts.isNamespaceImport(bindings)) {
      into.add(bindings.name.text);
      return;
    }
    // `{ put: putStoredFile }` — the local name is the right-hand one; the
    // left is the exported name and is not a variable here.
    for (const element of bindings.elements || []) into.add(element.name.text);
    return;
  }
  if (ts.isVariableStatement(statement)) {
    for (const declaration of statement.declarationList.declarations) {
      addBindingNames(declaration.name, into);
    }
    return;
  }
  if (
    (ts.isFunctionDeclaration(statement) || ts.isClassDeclaration(statement)) &&
    statement.name
  ) {
    into.add(statement.name.text);
  }
}

/**
 * The names visible at `node`.
 *
 * Walks up the tree and, at each scope-owning level, collects the declarations
 * that scope introduces: a module's statements see each other, a block sees its
 * own statements plus the enclosing function's parameters, and a `for`
 * statement's binding is visible to its own body and test.
 */
function visibleNamesAt(node) {
  const names = new Set(NODE_GLOBALS);

  for (let current = node; current; current = current.parent) {
    const container = current.parent;

    if (container && (ts.isSourceFile(container) || ts.isCaseBlock(container))) {
      for (const statement of container.statements || []) collectDeclared(statement, names);
    } else if (container && ts.isBlock(container)) {
      for (const statement of container.statements || []) collectDeclared(statement, names);
      if (container.parent && ts.isFunctionLike(container.parent)) {
        for (const parameter of container.parent.parameters || []) {
          addBindingNames(parameter.name, names);
        }
      }
    }

    // `for (let i = 0; …)` / `for (const x of …)` — the binding belongs to the
    // loop, not to the enclosing block, so it is collected from the loop node.
    if (
      container &&
      (ts.isForStatement(container) ||
        ts.isForOfStatement(container) ||
        ts.isForInStatement(container))
    ) {
      const initializer = container.initializer;
      if (initializer && ts.isVariableDeclarationList(initializer)) {
        for (const declaration of initializer.declarations) {
          addBindingNames(declaration.name, names);
        }
      }
    }

    // Arrow / function expressions introduce parameters without a block of
    // their own before the body.
    if (ts.isFunctionLike(current)) {
      for (const parameter of current.parameters || []) addBindingNames(parameter.name, names);
    }
    if (ts.isCatchClause(current) && current.variableDeclaration) {
      addBindingNames(current.variableDeclaration.name, names);
    }
    if (ts.isVariableDeclaration(current)) addBindingNames(current.name, names);
    if (
      (ts.isFunctionDeclaration(current) || ts.isClassDeclaration(current)) &&
      current.name
    ) {
      names.add(current.name.text);
    }
  }

  return names;
}

/** True when this identifier is a *read* of a name rather than a declaration. */
function isReference(node) {
  const parent = node.parent;
  if (!parent) return false;
  if (ts.isPropertyAccessExpression(parent) && parent.name === node) return false;
  if (ts.isPropertyAssignment(parent) && parent.name === node) return false;
  // Object literal method / accessor names: `{ get(id) { … } }`, `{ set x(v) {} }`.
  if (
    (ts.isMethodDeclaration(parent) || ts.isGetAccessorDeclaration(parent) ||
      ts.isSetAccessorDeclaration(parent)) &&
    parent.name === node
  ) {
    return false;
  }
  if (ts.isShorthandPropertyAssignment(parent)) return true;
  if (ts.isVariableDeclaration(parent) && parent.name === node) return false;
  if (ts.isFunctionDeclaration(parent) && parent.name === node) return false;
  // A named function *expression* (`function wrapped() {}` inside a return) —
  // the name is bound inside its own body only, not in the enclosing scope.
  if (ts.isFunctionExpression(parent) && parent.name === node) return false;
  if (ts.isClassDeclaration(parent) && parent.name === node) return false;
  if (ts.isParameter(parent) && parent.name === node) return false;
  if (ts.isImportSpecifier(parent) || ts.isImportClause(parent)) return false;
  if (ts.isNamespaceImport(parent)) return false;
  if (ts.isBindingElement(parent) && parent.name === node) return false;
  // `{ put: putStoredFile }` — the left side is the exported name, not a
  // variable in this file.
  if (ts.isBindingElement(parent) && parent.propertyName === node) return false;
  if (ts.isLabeledStatement(parent) && parent.label === node) return false;
  if (ts.isBreakStatement(parent) || ts.isContinueStatement(parent)) return false;
  if (ts.isTypeReferenceNode(parent)) return false;
  return true;
}

/**
 * Undefined references in one file.
 *
 * @param {string} filePath absolute path
 * @returns {string[]} one line per problem
 */
export function checkFile(filePath) {
  const source = fs.readFileSync(filePath, 'utf8');
  const scriptKind = filePath.endsWith('.tsx')
    ? ts.ScriptKind.TSX
    : filePath.endsWith('.ts')
      ? ts.ScriptKind.TS
      : ts.ScriptKind.JS;
  const sourceFile = ts.createSourceFile(filePath, source, ts.ScriptTarget.Latest, true, scriptKind);

  const problems = [];

  const visit = (node) => {
    if (node && ts.isIdentifier(node) && isReference(node) && node.text !== 'undefined') {
      if (!visibleNamesAt(node).has(node.text)) {
        const { line } = sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile));
        problems.push(
          `${path.relative(process.cwd(), filePath).split(path.sep).join('/')}:${line + 1} — ` +
            `"${node.text}" is used but never defined here`,
        );
      }
    }
    ts.forEachChild(node, visit);
  };

  visit(sourceFile);
  return problems;
}

/** Every `.js` file under a directory. */
function collectFiles(root) {
  const out = [];
  const walk = (directory) => {
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      const full = path.join(directory, entry.name);
      if (entry.isDirectory()) {
        walk(full);
        continue;
      }
      if (entry.name.endsWith('.js')) out.push(full);
    }
  };
  walk(root);
  return out;
}

/**
 * Undefined references across the server tree.
 *
 * @param {{repoRoot?: string, files?: string[]}} [options]
 * @returns {string[]} one line per problem
 */
export function findUndefinedReferences(options = {}) {
  const repoRoot = options.repoRoot || process.cwd();
  const files =
    options.files ||
    collectFiles(path.join(repoRoot, 'src', 'server'));

  const problems = [];
  for (const file of files) {
    problems.push(...checkFile(path.resolve(repoRoot, file)));
  }
  return problems;
}
