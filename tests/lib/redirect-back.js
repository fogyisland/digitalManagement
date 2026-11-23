/**
 * 登录之后要回到用户本来要去的地方。
 *
 * ## 为什么这条规则存在
 *
 * 页面上的守卫会把没登录的人送到登录页：
 *
 * ```tsx
 * if (!user) return <Navigate to="/login" replace />;
 * ```
 *
 * 登录页**已经在等这个地址**了 —— `Login.tsx` 里有：
 *
 * ```tsx
 * const state = (location.state as { from?: string } | null);
 * const from = state?.from || '/';
 * navigate(from, { replace: true });
 * ```
 *
 * 但守卫从来不传这个 `state`。于是 `from` 永远是 `'/'`，登录完一律回
 * 首页 —— 用户想去的那一页不见了。
 *
 * 这个承诺写在代码里（登录页读了 `from`），只是守卫没有兑现它。
 *
 * ## 这条规则怎么判
 *
 * 它读两处：
 *
 *   1. `router.tsx` —— 每一个把人送去登录页的 `<Navigate to="/login">`
 *      都得带着 `state`，而且那个 `state` 里的 `from` 得是**当前的地址**，
 *      不是某个写死的字符串；
 *   2. `Login.tsx` —— 登录页得**读**那个 `from`，否则带也是白带。
 *
 * 第 2 条同样重要：只改守卫不改登录页，等于把一个坏的地方换成另一个坏
 * 的地方。
 *
 * ## 为什么不用正则
 *
 * `<Navigate to="/login" replace state={{ from: location.pathname }} />` 在
 * 源码里是**一段**，`state` 是不是挂在 `Navigate` 上、`from` 是不是当前
 * 路径，都不是一行正则能分辨的。规则读的是语法树。
 */

import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const ts = require('typescript');

/** 路由表所在的源码文件（相对仓库根）。 */
export const ROUTER_FILE = 'src/client/router.tsx';

/** 登录页所在的源码文件（相对仓库根）。 */
export const LOGIN_FILE = 'src/client/pages/Login.tsx';

/**
 * 解析一个 TSX 文件。
 *
 * @param {string} file
 * @returns {import('typescript').SourceFile}
 */
export function parseTsxFile(file) {
  const source = fs.readFileSync(file, 'utf8');
  return ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
}

/**
 * 这个人是不是正被送去登录页？
 *
 * @param {import('typescript').Node} node
 * @returns {boolean}
 */
function isNavigateToLogin(node) {
  if (!ts.isJsxSelfClosingElement(node) && !ts.isJsxOpeningElement(node)) return false;
  const tagName = node.tagName.getText();
  if (tagName !== 'Navigate') return false;
  for (const attribute of node.attributes.properties) {
    if (!ts.isJsxAttribute(attribute)) continue;
    if (attribute.name.getText() !== 'to') continue;
    const initializer = attribute.initializer;
    if (!initializer || !ts.isStringLiteral(initializer)) continue;
    if (initializer.text === '/login') return true;
  }
  return false;
}

/**
 * 这个 `state` 属性里，`from` 是不是**当前的地址**？
 *
 * 「当前」指 `location.pathname`、`location.search` 或者两者拼起来的那个
 * 表达式 —— 也就是读者当时想去的那一页。写死的字符串不算：它把人送到一
 * 个固定的页面，而读者想去的那一页可能不是它。
 *
 * 「当前地址」也可能是**同一个文件里的一个函数**算出来的：
 * `state={{ from: returnAddress(location) }}` 里的 `returnAddress` 读的就是
 * `location.pathname`。所以规则顺着文件里的函数追一步 —— 只有本地定义的
 * 函数才算，导入进来的函数不算：本地定义的才看得见它读的是什么。
 *
 * @param {import('typescript').SourceFile} parsed
 * @param {import('typescript').JsxAttribute} stateAttribute
 * @returns {boolean}
 */
function stateCarriesTheCurrentAddress(parsed, stateAttribute) {
  const initializer = stateAttribute.initializer;
  if (!initializer || !ts.isJsxExpression(initializer) || !initializer.expression) return false;
  const expression = initializer.expression;

  // `state={{ from: location.pathname + location.search }}`
  // `state={{ from: location.pathname }}`
  const text = expression.getText();
  if (!/\bfrom\b/.test(text)) return false;
  if (/\blocation\.(pathname|search|hash)\b/.test(text)) return true;

  // `state={{ from: returnAddress(location) }}` —— 顺着本地函数追一步。
  const helperNames = localFunctionNames(parsed);
  for (const name of helperNames) {
    if (!new RegExp(`\\b${name}\\s*\\(`).test(text)) continue;
    if (helperReadsTheCurrentAddress(parsed, name)) return true;
  }
  return false;
}

/**
 * 这个文件里本地定义的函数的���名。
 *
 * @param {import('typescript').SourceFile} parsed
 * @returns {string[]}
 */
function localFunctionNames(parsed) {
  const names = [];
  const visit = (node) => {
    if (ts.isFunctionDeclaration(node) && node.name) {
      names.push(node.name.text);
    }
    node.forEachChild(visit);
  };
  visit(parsed);
  return names;
}

/**
 * 这个本地函数读不读当前的地址？
 *
 * @param {import('typescript').SourceFile} parsed
 * @param {string} name
 * @returns {boolean}
 */
function helperReadsTheCurrentAddress(parsed, name) {
  let reads = false;
  const visit = (node) => {
    if (ts.isFunctionDeclaration(node) && node.name && node.name.text === name) {
      const text = node.getText();
      if (/\blocation\.(pathname|search|hash)\b/.test(text)) reads = true;
    }
    node.forEachChild(visit);
  };
  visit(parsed);
  return reads;
}

/**
 * 路由表里的守卫有没有把读者本来要去的地方带过去。
 *
 * @param {import('typescript').SourceFile} parsed
 * @returns {string[]} one line per problem, empty when every guard carries it
 */
export function findRouterGuardProblems(parsed) {
  const problems = [];

  const visit = (node) => {
    if (isNavigateToLogin(node)) {
      const stateAttribute = node.attributes.properties.find(
        (attribute) => ts.isJsxAttribute(attribute) && attribute.name.getText() === 'state',
      );
      const line = parsed.getLineAndCharacterOfPosition(node.getStart()).line + 1;

      if (!stateAttribute) {
        problems.push(
          `${ROUTER_FILE}:${line} — the guard sends the reader to the login page without ` +
            'saying where they came from: `state.from` stays empty, so the login page ' +
            'always returns to the home page. Pass `state={{ from: location.pathname }}`',
        );
      } else if (!stateCarriesTheCurrentAddress(parsed, stateAttribute)) {
        problems.push(
          `${ROUTER_FILE}:${line} — the guard's \`state.from\` does not name the address ` +
            'the reader was trying to reach, so they are returned to the wrong page. ' +
            'Pass the current location',
        );
      }
    }
    node.forEachChild(visit);
  };
  visit(parsed);

  return problems;
}

/**
 * 登录页读不读那个 `from`？
 *
 * @param {import('typescript').SourceFile} parsed
 * @returns {boolean}
 */
export function loginPageReadsFrom(parsed) {
  let reads = false;
  const visit = (node) => {
    if (ts.isPropertyAccessExpression(node) && node.name.text === 'state') {
      reads = true;
    }
    node.forEachChild(visit);
  };
  visit(parsed);
  return reads;
}

/**
 * 这条规则在源码里发现了什么。
 *
 * @param {{repoRoot: string}} input
 * @returns {string[]} one line per problem, empty when the two ends agree
 */
export function findRedirectBackProblems({ repoRoot }) {
  const problems = [];

  const routerFile = path.join(repoRoot, ...ROUTER_FILE.split('/'));
  const loginFile = path.join(repoRoot, ...LOGIN_FILE.split('/'));

  if (!fs.existsSync(routerFile)) {
    return [`${ROUTER_FILE} is missing — the rule cannot check the guards`];
  }
  if (!fs.existsSync(loginFile)) {
    return [`${LOGIN_FILE} is missing — the rule cannot check the login page`];
  }

  problems.push(...findRouterGuardProblems(parseTsxFile(routerFile)));

  if (!loginPageReadsFrom(parseTsxFile(loginFile))) {
    problems.push(
      `${LOGIN_FILE} — the login page does not read \`location.state\`, so the address the ` +
        'guard carried is thrown away and the reader lands on the home page anyway',
    );
  }

  return problems;
}
