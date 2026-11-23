/**
 * 换租户就要换数据。
 *
 * ## 为什么这条规则存在
 *
 * 这个实例的平台管理员可以在左边换一个租户。换了租户之后，同一个地址
 * 回答的是**另一个租户**的数据——请求拦截器加的 `X-Tenant` 头变了。
 *
 * 所以「取数」这件事得跟着租户一起变。有两条路能做到：
 *
 *   - `useApi(path)` —— 它把 `tenantId` 放在自己的依赖里，租户一变就
 *     重取；
 *   - 自己写的 `useCallback(…, [tenantId])` —— 显式地把它列进依赖。
 *
 * 两条都漏掉的时候，页面会**继续显示上一个租户的行**，顶头上挂着的却
 * 是新租户的名字。读的人会以为这些是刚看的那个租户的。
 *
 * 这样的页面有两个：
 *
 *   - `Audit.tsx` —— 操作日志。租户管理员在这里看的是「这个租户里有人
 *     改过什么」，而换了租户之后，它列的还是上一个租户的流水。
 *   - `Mcp.tsx` —— 令牌列表。令牌是租户的凭据，列的是上一个租户的令牌。
 *
 * ## 这条规则怎么判
 *
 * 它找出**页面自己**发起的取数 —— 一个 `useCallback` 里的 API 调用 ——
 * 然后看那个 `useCallback` 的依赖里有没有 `tenantId`。
 *
 * `useApi` 不算「自己发起的取数」：它自己就带着 `tenantId` 依赖，所以用
 * 它的页面不需要再声明一遍。
 *
 * ## 为什么不用正则
 *
 * 依赖数组是语法树里的一个节点，`[q, deepLinkActive, …]` 和 `[]` 在正则
 * 眼里是同一种东西。
 */

import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const ts = require('typescript');

/**
 * 这些页面取的是**租户范围内**的数据。
 *
 * 它们读的是这个租户的流水、这个租户的凭据 —— 换租户就得换内容。
 */
export const TENANT_SCOPED_PAGES = [
  'src/client/pages/Audit.tsx',
  'src/client/pages/Mcp.tsx',
];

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
 * 这个表达式是不是一次 API 调用？
 *
 * 认的是 `xxxApi.list()` / `xxxApi.get()` 这种形状：成员访问 + 调用。
 * `useApi(...)` 不算 —— 它自己带着租户依赖。
 *
 * @param {import('typescript').Node} node
 * @returns {boolean}
 */
function isApiCall(node) {
  if (!ts.isCallExpression(node)) return false;
  const callee = node.expression;
  if (!ts.isPropertyAccessExpression(callee)) return false;
  const owner = callee.expression;
  if (!ts.isIdentifier(owner)) return false;
  // `mcpApi.list()` / `auditApi.list()` —— 模块名以 `Api` 结尾。
  if (!/Api$/.test(owner.text)) return false;
  return true;
}

/**
 * 这个 `useCallback` 里有没有一次 API 调用？
 *
 * @param {import('typescript').CallExpression} node
 * @returns {boolean}
 */
function callbackCallsTheApi(node) {
  const [callback] = node.arguments;
  if (!callback || (!ts.isArrowFunction(callback) && !ts.isFunctionExpression(callback))) {
    return false;
  }
  let found = false;
  const visit = (child) => {
    if (found) return;
    if (isApiCall(child)) {
      found = true;
      return;
    }
    child.forEachChild(visit);
  };
  visit(callback.body);
  return found;
}

/**
 * 这个依赖数组里有没有 `tenantId`？
 *
 * @param {import('typescript').CallExpression} node
 * @returns {boolean}
 */
function dependsOnTenant(node) {
  const callbackArgument = node.arguments[1];
  if (!callbackArgument) return false;
  if (!ts.isArrayLiteralExpression(callbackArgument)) return false;
  return callbackArgument.elements.some(
    (element) => ts.isIdentifier(element) && element.text === 'tenantId',
  );
}

/**
 * 这个文件里的问题。
 *
 * @param {{repoRoot: string, file: string}} input
 * @returns {string[]} one line per problem, empty when the page is right
 */
export function findTenantSwitchProblemsInFile({ repoRoot, file }) {
  const problems = [];
  const relative = path.relative(repoRoot, file).split(path.sep).join('/');

  let parsed;
  try {
    parsed = parseTsxFile(file);
  } catch (error) {
    return [`${relative} could not be parsed: ${error instanceof Error ? error.message : error}`];
  }

  const visit = (node) => {
    if (
      ts.isCallExpression(node) &&
      ts.isIdentifier(node.expression) &&
      node.expression.text === 'useCallback' &&
      callbackCallsTheApi(node)
    ) {
      if (!dependsOnTenant(node)) {
        const line = parsed.getLineAndCharacterOfPosition(node.getStart()).line + 1;
        problems.push(
          `${relative}:${line} — the fetch does not follow the tenant: the dependency ` +
            'list does not name `tenantId`, so switching tenants leaves the previous ' +
            "tenant's rows on screen under the new tenant's name. Add `tenantId` to the " +
            'dependencies, or fetch through `useApi`, which already depends on it',
        );
      }
    }
    node.forEachChild(visit);
  };
  visit(parsed);

  return problems;
}

/**
 * 这些页面里的问题。
 *
 * @param {{repoRoot: string, pages?: string[]}} input
 * @returns {string[]}
 */
export function findTenantSwitchProblems({ repoRoot, pages = TENANT_SCOPED_PAGES }) {
  const problems = [];
  for (const page of pages) {
    const file = path.join(repoRoot, ...page.split('/'));
    if (!fs.existsSync(file)) {
      problems.push(`${page} does not exist — the rule cannot check it`);
      continue;
    }
    problems.push(...findTenantSwitchProblemsInFile({ repoRoot, file }));
  }
  return problems;
}
