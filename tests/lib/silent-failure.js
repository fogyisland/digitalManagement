/**
 * 取数失败不能悄悄变成「空列表」。
 *
 * ## 为什么这条规则存在
 *
 * `useApi` 会把一次失败变成两样东西：`data` 变成 `undefined`，`error`
 * 变成一个 `Error`。页面**必须**把后一样东西显示出来——否则失败的样子
 * 就是「什么都没有」。
 *
 * 这个坑在分类下拉框上踩过一次，而且很难看出来：
 *
 *   - `Library.tsx` 取分类（`GET /categories`）；
 *   - 失败了，`categoriesState.error` 有值，`categoriesState.data` 是
 *     `undefined`；
 *   - 分类列表被摊平成 `[]`（`flattenCategories(undefined)`）；
 *   - 下拉框拿到一个空数组，于是它**正常地**渲染成「一个没有选项的
 *     下拉框」——看上去像是这个租户还没有分类。
 *
 * 用户看到的一个「能打开但没有选项」的筛选框。没有红字，没有重试，
 * 没有任何提示说这次取数其实失败了。用户会以为这个租户没有分类，然后
 * 去「整理」页面自己建一遍。
 *
 * 而「这个租户真的没有分类」和「分类取不到了」在界面上长得一模一样——
 * 这正是这条规则要拦下的。
 *
 * ## 这条规则怎么判
 *
 * 它读 TypeScript 的语法树，找**页面自己**取的那几份数据（`useApi(...)`
 * 的结果），然后看它有没有把失败说出来。
 *
 * 失败「说出来」只有一种办法：把那个 `error` 交给某个会渲染它的东西。
 * 规则认这几种形状：
 *
 *   - `<StateBlock status="error" error={…} />`；
 *   - `<Alert error={…} />` 之类的自定义属性——名字里带 `error`；
 *   - 交给子组件的属性名里带 `error`（`categoriesError={…}`）——子组件
 *     拿得到，就有机会渲染它；
 *   - `message.error(describeError(e, …))`——把失败**说了出来**（虽然
 *     这一条对 `useApi` 不适用：`useApi` 不抛，它只是把错误放在状态里）。
 *
 * 规则不认这些：
 *
 *   - `data` 被摊平成 `[]`（那是**藏起来**，不是说出来）；
 *   - `loading` 被传下去（那只是说「还在取」）；
 *   - 注释里提到失败。
 *
 * ## 为什么不用正则
 *
 * `error` 从 `useApi` 的结果里到「会渲染它的地方」，中间隔着属性名、
 * 解构、还有中间变量。正则分不清 `categoriesState.error`（真的错误）和
 * `categoriesState.errorMessage`（也许只是个字符串），也看不出
 * `error={categoriesState.error}` 和 `onError={…}` 的区别。
 */

import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const ts = require('typescript');

/**
 * 这些名字的组件会把传进去的 `error` 渲染出来。
 *
 * `StateBlock` 是项目自己的「加载 / 空 / 坏了」三态块；`Alert` 是 antd 的
 * 警示条。两者都接受一个叫 `error` 的属性。
 */
const ERROR_RENDERERS = new Set(['StateBlock', 'Alert']);

/**
 * 这些名字的属性能装下一个错误。
 *
 * 子组件拿到错误才有机会渲染它——`categoriesError={…}` 传进去，规则就
 * 放行；至于子组件真的渲染不渲染，是子组件自己的事。
 */
const ERROR_PROP_PATTERN = /error/i;

/**
 * 解析一个 TSX 文件。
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
 * 页面自己取的那些数据：`const xxx = useApi(...)`。
 *
 * 规则只管**页面自己取的**：子组件自己取的数据，子组件自己负责说出来，
 * 父页面管不着。
 *
 * @param {import('typescript').SourceFile} parsed
 * @returns {Array<{name: string, line: number}>}
 */
export function findFetchedStates(parsed) {
  const found = [];
  const visit = (node) => {
    if (ts.isVariableDeclaration(node) && node.initializer && ts.isCallExpression(node.initializer)) {
      const callee = node.initializer.expression;
      const calleeName = ts.isIdentifier(callee) ? callee.text : '';
      if (calleeName === 'useApi' && ts.isIdentifier(node.name)) {
        found.push({
          name: node.name.text,
          line: parsed.getLineAndCharacterOfPosition(node.getStart()).line + 1,
        });
      }
    }
    node.forEachChild(visit);
  };
  visit(parsed);
  return found;
}

/**
 * 这个表达式是不是「那个错误」？
 *
 * `xxx.error`、`xxx.error` 传进属性、或者从 `xxx` 上解构出来的 `error`
 * ——都算。
 *
 * @param {import('typescript').Expression} node
 * @param {string} stateName
 * @returns {boolean}
 */
function isTheError(node, stateName) {
  if (ts.isPropertyAccessExpression(node)) {
    if (node.name.text !== 'error') return false;
    const owner = node.expression;
    return ts.isIdentifier(owner) && owner.text === stateName;
  }
  // 解构出来的 `const { error } = xxx;`
  if (ts.isIdentifier(node)) return node.text === 'error';
  return false;
}

/**
 * 这个 JSX 属性值里有没有那个错误？
 *
 * @param {import('typescript').JsxAttribute} attribute
 * @param {string} stateName
 * @returns {boolean}
 */
function attributeCarriesTheError(attribute, stateName) {
  const initializer = attribute.initializer;
  if (!initializer) return false;
  if (ts.isJsxExpression(initializer) && initializer.expression) {
    return isTheError(initializer.expression, stateName);
  }
  return false;
}

/**
 * 页面有没有把 `xxx.error` 说出来。
 *
 * @param {import('typescript').SourceFile} parsed
 * @param {string} stateName
 * @returns {boolean}
 */
export function surfacesTheError(parsed, stateName) {
  let found = false;

  const visit = (node) => {
    if (found) return;

    // `<StateBlock status="error" error={xxx.error} />`
    // `<Alert error={xxx.error} />`
    if (ts.isJsxSelfClosingElement(node) || ts.isJsxOpeningElement(node)) {
      const tagName = node.tagName.getText();
      for (const attribute of node.attributes.properties) {
        if (!ts.isJsxAttribute(attribute)) continue;
        const attributeName = attribute.name.getText();

        if (ERROR_RENDERERS.has(tagName) && attributeName === 'error') {
          if (attributeCarriesTheError(attribute, stateName)) {
            found = true;
            return;
          }
        }

        // `<LibraryFilters categoriesError={xxx.error} />` —— 属性名里带
        // `error`，子组件拿得到，就有机会渲染它。
        if (
          ERROR_PROP_PATTERN.test(attributeName) &&
          attributeName !== 'onError' &&
          attributeCarriesTheError(attribute, stateName)
        ) {
          found = true;
          return;
        }
      }
    }

    node.forEachChild(visit);
  };

  visit(parsed);
  return found;
}

/**
 * 一个文件里的问题。
 *
 * @param {{repoRoot: string, file: string}} input
 * @returns {string[]} one line per problem, empty when the file holds up
 */
export function findSilentFailureProblemsInFile({ repoRoot, file }) {
  const problems = [];
  const relative = path.relative(repoRoot, file).split(path.sep).join('/');

  let parsed;
  try {
    parsed = parseFile(file);
  } catch (error) {
    return [`${relative} could not be parsed: ${error instanceof Error ? error.message : error}`];
  }

  for (const state of findFetchedStates(parsed)) {
    if (surfacesTheError(parsed, state.name)) continue;
    problems.push(
      `${relative}:${state.line} — ${state.name} fetched something and never says when it ` +
        `failed: its error is dropped on the floor, so a failed request looks exactly like ` +
        'an empty one. Hand the error to a StateBlock, an Alert, or a prop whose name ' +
        'mentions error',
    );
  }

  return problems;
}

/**
 * 整个前端里的问题。
 *
 * @param {{srcDir: string, repoRoot: string}} input
 * @returns {string[]}
 */
export function findSilentFailureProblems({ srcDir, repoRoot }) {
  const problems = [];
  for (const file of collectSourceFiles(srcDir)) {
    problems.push(...findSilentFailureProblemsInFile({ repoRoot, file }));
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
