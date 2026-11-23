/**
 * 存下来的偏好，得有人去读。
 *
 * ## 为什么这条规则存在
 *
 * `stores/appStore.ts` 把侧边栏收起的状态写进 localStorage（zustand 的
 * `persist` 中间件）。这个 store 从头到尾**没有一处被用过**——
 * `MainLayout` 用的是自己的 `useState`。
 *
 * 后果很具体：读者收起侧边栏，刷新一下页面，它又展开了。收起的这件
 * 事只活在那一次渲染里。而那份偏好确实躺在 localStorage 里——写下来的
 * 东西没人读，等于没写。
 *
 * 一个专门的 store、一套持久化的键名、一个写得挺好的中间件配置——全都
 * 指向一个**从来不生效**的功能。
 *
 * ## 这条规则怎么判
 *
 * 它找两种东西：
 *
 *   1. **存了什么**——`persist(...)` 里面声明了哪些偏好（那些 state 的
 *      键名）；
 *   2. **谁在读**——前端有没有哪个文件从那个 store 里取过这些键。
 *
 * 存了没人读，就是一条问题。
 *
 * ## 为什么不用正则
 *
 * 取一个 state 有好几种写法：`useAppStore((s) => s.sidebarCollapsed)`、
 * `useAppStore.getState().sidebarCollapsed`、解构出来的 selector。正则
 * 分不清「读了 `sidebarCollapsed`」和「注释里提到了它」。
 *
 * 所以规则读的是语法树：属性访问的根是不是那个 store，以及取的是不是
 * 那个键。
 */

import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const ts = require('typescript');

/**
 * 解析一个 TSX/TS 文件。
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
 * 这个 store 存了哪些偏好。
 *
 * 找的是 `persist(...)` 那个调用里作为 state 传进去的对象字面量——
 * 它的键名就是被存下来的偏好。
 *
 * **函数不算偏好**：一个 setter 存在 store 里，是为了改那个偏好；它自己
 * 不该被存下来，也不该被人从 selector 里读。
 *
 * @param {import('typescript').SourceFile} parsed
 * @returns {string[]} the persisted state keys
 */
export function findPersistedKeys(parsed) {
  const keys = [];
  const visit = (node) => {
    if (
      ts.isCallExpression(node) &&
      ts.isIdentifier(node.expression) &&
      node.expression.text === 'persist'
    ) {
      // `persist((set) => ({ … }), { name })` —— the state is the first
      // argument's body.
      const stateArgument = node.arguments[0];
      if (!stateArgument) return;
      const visitState = (stateNode) => {
        if (!stateNode) return;
        if (ts.isParenthesizedExpression(stateNode)) {
          visitState(stateNode.expression);
          return;
        }
        if (ts.isArrowFunction(stateNode) || ts.isFunctionExpression(stateNode)) {
          visitState(stateNode.body);
          return;
        }
        if (ts.isBlock(stateNode)) {
          for (const statement of stateNode.statements) {
            if (ts.isReturnStatement(statement)) visitState(statement.expression);
          }
          return;
        }
        if (ts.isObjectLiteralExpression(stateNode)) {
          for (const property of stateNode.properties) {
            if (!ts.isPropertyAssignment(property)) continue;
            const name = property.name;
            const key = ts.isIdentifier(name) || ts.isStringLiteral(name) ? name.text : '';
            if (!key) continue;
            // A setter is a function — the shorthand `toggleSidebar,` and
            // the explicit `toggleSidebar: () => …` both count.
            const isFunction =
              ts.isFunctionExpression(property.initializer) ||
              ts.isArrowFunction(property.initializer) ||
              (ts.isShorthandPropertyAssignment(property) &&
                ts.isFunctionDeclaration(property.name));
            if (isFunction) continue;
            keys.push(key);
          }
        }
      };
      visitState(stateArgument);
    }
    node.forEachChild(visit);
  };
  visit(parsed);
  return keys;
}

/**
 * 这个文件从 store 里取了哪些键。
 *
 * `useAppStore((s) => s.sidebarCollapsed)` —— 属性访问的根是 `s`，而 `s`
 * 是那个 selector 的参数。
 *
 * @param {import('typescript').SourceFile} parsed
 * @param {string} storeName
 * @returns {string[]} the keys that are read
 */
export function findStoreReads(parsed, storeName) {
  const keys = [];
  const visit = (node) => {
    if (
      ts.isCallExpression(node) &&
      ts.isIdentifier(node.expression) &&
      node.expression.text === storeName
    ) {
      const selector = node.arguments[0];
      if (selector && (ts.isArrowFunction(selector) || ts.isFunctionExpression(selector))) {
        const body = selector.body;
        const target = ts.isParenthesizedExpression(body) ? body.expression : body;
        if (ts.isPropertyAccessExpression(target)) {
          const key = target.name.text;
          if (key) keys.push(key);
        }
      }
    }
    node.forEachChild(visit);
  };
  visit(parsed);
  return keys;
}

/**
 * 一个页面或组件里的问题。
 *
 * **只有用了这个 store 的文件才算数。** 一个跟 store 毫无关系的文件
 * （比如 `api/apikeys.ts`）不是读者，它「没读」某个偏好不构成问题——
 * 否则每一个文件都会替这个偏好背一次锅。
 *
 * @param {{repoRoot: string, file: string, storeName: string, persisted: string[]}} input
 * @returns {string[]}
 */
export function findPersistedPreferenceProblemsInFile({
  repoRoot,
  file,
  storeName,
  persisted,
}) {
  if (persisted.length === 0) return [];

  const relative = path.relative(repoRoot, file).split(path.sep).join('/');
  let parsed;
  try {
    parsed = parseFile(file);
  } catch (error) {
    return [`${relative} could not be parsed: ${error instanceof Error ? error.message : error}`];
  }

  // Does this file touch the store at all? If not, it is not a reader and
  // has nothing to say about the preference.
  if (!referencesStore(parsed, storeName)) return [];

  const reads = findStoreReads(parsed, storeName);
  const problems = [];
  for (const key of persisted) {
    if (reads.includes(key)) continue;
    problems.push(
      `${relative} — the preference "${key}" is stored but never read: ` +
        `\`${storeName}\` writes it (and zustand's \`persist\` puts it in localStorage), ` +
        `but nothing in the interface reads it back. The preference is dead — the reader ` +
        'changes it and the interface forgets it the moment the page reloads',
    );
  }
  return problems;
}

/**
 * 这个文件有没有提到那个 store。
 *
 * @param {import('typescript').SourceFile} parsed
 * @param {string} storeName
 * @returns {boolean}
 */
export function referencesStore(parsed, storeName) {
  let found = false;
  const visit = (node) => {
    if (found) return;
    if (ts.isIdentifier(node) && node.text === storeName) {
      found = true;
      return;
    }
    node.forEachChild(visit);
  };
  visit(parsed);
  return found;
}

/**
 * 整个前端里的问题。
 *
 * @param {{repoRoot: string, srcDir: string, storeFile: string, storeName: string}} input
 * @returns {string[]}
 */
export function findPersistedPreferenceProblems({
  repoRoot,
  srcDir,
  storeFile,
  storeName,
}) {
  const storePath = path.join(srcDir, storeFile);
  let persisted = [];
  try {
    persisted = findPersistedKeys(parseFile(storePath));
  } catch (error) {
    return [
      `${storeFile} could not be parsed: ${error instanceof Error ? error.message : error}`,
    ];
  }
  if (persisted.length === 0) return [];

  const problems = [];
  // Which keys did *somebody* read? A key that nobody reads is dead, and
  // it is dead once — not once per file in the tree.
  const readSomewhere = new Set();
  for (const file of collectSourceFiles(srcDir)) {
    // The store itself does not count as a reader — it declares the
    // preference; reading it back is somebody else's job.
    if (path.resolve(file) === path.resolve(storePath)) continue;

    let parsed;
    try {
      parsed = parseFile(file);
    } catch {
      continue;
    }
    if (!referencesStore(parsed, storeName)) continue;

    // Every file that touches the store tells us which preferences are
    // alive — including the files that read all of them and therefore
    // have nothing to complain about.
    for (const key of findStoreReads(parsed, storeName)) readSomewhere.add(key);

    problems.push(
      ...findPersistedPreferenceProblemsInFile({
        repoRoot,
        file,
        storeName,
        persisted,
      }),
    );
  }

  // A preference nobody reads anywhere: report it against the store that
  // keeps it, once.
  for (const key of persisted) {
    if (readSomewhere.has(key)) continue;
    const alreadyReported = problems.some((problem) => problem.includes(`"${key}"`));
    if (alreadyReported) continue;
    problems.push(
      `${storeFile} — the preference "${key}" is stored but never read: ` +
        `\`${storeName}\` writes it (and zustand's \`persist\` puts it in localStorage), ` +
        `but nothing in the interface reads it back. The preference is dead — the reader ` +
        'changes it and the interface forgets it the moment the page reloads',
    );
  }
  return problems;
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
