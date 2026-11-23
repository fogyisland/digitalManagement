/**
 * 会话没了，要送回**自己那扇门**。
 *
 * ## 为什么这条规则存在
 *
 * 这个实例有两扇门：
 *
 *   - `/login` —— 租户的门。租户管理员、编辑、只读都从这里进。
 *   - `/platform/login` —— 平台的门。只有平台管理员能进，而且服务器在
 *     租户那扇门上**拒绝**他们（403）。
 *
 * 401 的意思是「你的会话没了」。这时候要把读者送回能重新签到的那扇门。
 *
 * 响应拦截器以前无条件地送 `/login`。平台管理员在平台控制台里���话一过期，
 * 就被送到租户那扇门 —— 他在那里签到，服务器拒绝他，页面告诉他
 * 「这个账号是平台管理员，请用页面底部的「平台管理登录」进入」。
 *
 * 他于是明白了，但这是**两次多余的往返**：他得先走进一扇进不去的门，
 * 读到一句拒绝，再自己去找另一扇门。拦截器本来就知道他站在哪一层。
 *
 * ## 这条规则怎么判
 *
 * 它问两件事：
 *
 *   1. **有一扇门是按所在的层选的** —— 有一个函数按当前路径决定送回哪
 *      扇门，而且它**认识平台这一层**；
 *   2. **拦截器用的是那个函数** —— 不是写死的 `/login`。
 *
 * ## 为什么不用正则
 *
 * 那个判断可以写成一长串：`pathname.startsWith('/platform') ? … :
 * pathname.includes('platform') ? … : …`。正则分不清它到底认不认平台
 * 这一层，只能看语法树里有没有那个比较。
 */

import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const ts = require('typescript');

/**
 * 客户端的请求模块（相对仓库根）。
 */
export const CLIENT_FILE = 'src/client/api/client.ts';

/**
 * 平台那一层的路径前缀。
 */
export const PLATFORM_PREFIX = '/platform';

/**
 * 解析一个 TS 文件。
 *
 * @param {string} file
 * @returns {import('typescript').SourceFile}
 */
export function parseTsFile(file) {
  const source = fs.readFileSync(file, 'utf8');
  return ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
}

/**
 * 这个文件里有没有一个函数，按所在的层选门？
 *
 * 找的是：函数体里出现了 `'/platform'` 这个字面量，并且函数返回了一个
 * 以 `'/login'` 或者 `'/platform/login'` 结尾的字符串 —— 也就是说，它**两个
 * 门都认识**，而且平台那扇门是靠路径判断出来的。
 *
 * @param {import('typescript').SourceFile} parsed
 * @returns {boolean}
 */
export function hasLayerAwareSignInDoor(parsed) {
  let found = false;
  const visit = (node) => {
    if (found) return;
    if (
      (ts.isFunctionDeclaration(node) || ts.isArrowFunction(node)) &&
      node.body &&
      ts.isBlock(node.body)
    ) {
      const text = node.body.getText();
      const knowsPlatform = text.includes(`'${PLATFORM_PREFIX}'`) || text.includes(`"${PLATFORM_PREFIX}"`);
      const knowsTenantDoor = /['"]\/login['"]/.test(text);
      const knowsPlatformDoor = /['"]\/platform\/login['"]/.test(text);
      if (knowsPlatform && knowsTenantDoor && knowsPlatformDoor) {
        found = true;
        return;
      }
    }
    node.forEachChild(visit);
  };
  visit(parsed);
  return found;
}

/**
 * 拦截器是不是用了那个函数？
 *
 * 找的是 `location.href = …` 这个赋值：右边**不能**是一个写死的
 * `'/login'` 字面量 —— 那样就绕过了按层选择。
 *
 * @param {import('typescript').SourceFile} parsed
 * @returns {boolean}
 */
export function interceptorUsesTheChosenDoor(parsed) {
  let usesFunction = false;
  let hardcoded = false;
  const visit = (node) => {
    if (
      ts.isBinaryExpression(node) &&
      node.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
      ts.isPropertyAccessExpression(node.left) &&
      node.left.name.text === 'href'
    ) {
      const right = node.right;
      if (ts.isStringLiteral(right)) {
        hardcoded = true;
      } else {
        usesFunction = true;
      }
    }
    node.forEachChild(visit);
  };
  visit(parsed);
  return usesFunction && !hardcoded;
}

/**
 * 这个文件里的问题。
 *
 * @param {{repoRoot: string, file: string}} input
 * @returns {string[]} one line per problem, empty when the file holds up
 */
export function findSignInDoorProblemsInFile({ repoRoot, file }) {
  const problems = [];
  const relative = path.relative(repoRoot, file).split(path.sep).join('/');

  let parsed;
  try {
    parsed = parseTsFile(file);
  } catch (error) {
    return [`${relative} could not be parsed: ${error instanceof Error ? error.message : error}`];
  }

  if (!hasLayerAwareSignInDoor(parsed)) {
    problems.push(
      `${relative} — there is no door that knows which layer the reader is on: the client ` +
        `sends every expired session to the tenant door, so a platform administrator is ` +
        `dropped at a door the server refuses them at. Choose the door by the path — ` +
        `'${PLATFORM_PREFIX}' means the platform door`,
    );
  }

  if (!interceptorUsesTheChosenDoor(parsed)) {
    problems.push(
      `${relative} — the 401 handler sends the reader to a hard-coded door instead of the ` +
        `one chosen for the layer they were on`,
    );
  }

  return problems;
}

/**
 * 这些文件里的问题。
 *
 * @param {{repoRoot: string, files?: string[]}} input
 * @returns {string[]}
 */
export function findSignInDoorProblems({ repoRoot, files = [CLIENT_FILE] }) {
  const problems = [];
  for (const relative of files) {
    const file = path.join(repoRoot, ...relative.split('/'));
    if (!fs.existsSync(file)) {
      problems.push(`${relative} does not exist — the rule cannot check it`);
      continue;
    }
    problems.push(...findSignInDoorProblemsInFile({ repoRoot, file }));
  }
  return problems;
}
