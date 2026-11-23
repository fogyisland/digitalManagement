/**
 * 筛选条件要真的送到后端去。
 *
 * ## 为什么这条规则存在
 *
 * `GET /api/v1/users` 接受三个筛选条件：
 *
 *   - `keyword` —— 用户名 / 邮箱 / 显示名的自由文本；
 *   - `role` —— `admin` / `editor` / `viewer`，别的值后端回 400；
 *   - `status` —— `active` / `disabled`，别的值后端回 400。
 *
 * 用户管理页以前**只发关键词**。后端那两把筛子一直在那儿，没有人用过。
 *
 * 于是管理员想找「停用的编辑者」时，他能做的只有把整个租户的人拉出来，
 * 自己用眼睛扫表格 —— 一页二十行，翻到底也不一定找得到他要的那一个。
 * 表格上写着「共 37 个用户」，一个筛子也没有。
 *
 * 平台的账号目录一直是对的（`platform/Accounts.tsx` 有角色和状态两个
 * 下拉框）。同一个概念，两扇门给了两种能力。
 *
 * ## 这条规则怎么判
 *
 * 它把**后端认的筛选条件**和**页面发的筛选条件**对着看：
 *
 *   1. 后端那份代码里，`role` 和 `status` 是不是真的成了 `where` 里的
 *      一条？（它认了，就得用）
 *   2. 页面那个列表请求里，`role` 和 `status` 是不是真的被送出去了？
 *
 * 两边都要。页面发了一个后端不认的条件，它会 400；后端认了一个页面
 * 不发的条件，它是死路。
 *
 * ## 为什么不用正则
 *
 * 页面那一行是 `role: role || undefined` 还是 `role` 还是
 * `...(role && { role })`，写法不同，意思一样。后端那一份的 `where.push`
 * 也可能写在任何地方。正则分不清「送出去了」和「提到了」。
 */

import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const ts = require('typescript');

/**
 * 用户列表的后端（相对仓库根）。
 */
export const USERS_ROUTE = 'src/server/routes/users.js';

/**
 * 用户管理的页面（相对仓库根）。
 */
export const USERS_PAGE = 'src/client/pages/Users.tsx';

/**
 * 这两个筛选条件，页面得会发。
 *
 * 它们是后端认的那两个 —— 不是页面自己发明的。
 */
export const FILTERS = ['role', 'status'];

/**
 * 解析一个源文件。
 *
 * @param {string} file
 * @param {import('typescript').ScriptKind} kind
 * @returns {import('typescript').SourceFile}
 */
function parseFile(file, kind) {
  const source = fs.readFileSync(file, 'utf8');
  return ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, kind);
}

/**
 * 后端认这个筛选条件吗？
 *
 * 判定分两步，两步都要：
 *
 *   1. **这个筛选条件被读了** —— `req.query.role` / `req.query.status`。
 *      不读，就不是一把筛子。
 *   2. **它把 `where` 狭化了** —— 有一个条件句，条件里提到了这个筛选条件
 *      （直接提到，或者经由一个同名变量提到），而那个条件句的里面往 `where`
 *      里推了一条。
 *
 * 第二步为什么这么绕：后端把两个条件落到不同的列上（`role` 落到 `role`
 * 列，`status` 落到 `is_active`），而且都先存进一个变量再用
 * （`const status = String(req.query.status || '')`，然后
 * `if (status === 'active')`）。所以「推了哪一列」说明不了任何事，要看的
 * 是**推它的那一句，条件里有没有这把筛子**。
 *
 * @param {import('typescript').SourceFile} parsed
 * @param {string} filter
 * @returns {boolean}
 */
export function backendSupportsFilter(parsed, filter) {
  // 第一步：这个名字被读了吗？
  let read = false;
  const findReaders = (node) => {
    if (
      ts.isPropertyAccessExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      node.expression.name.text === 'query' &&
      node.name.text === filter
    ) {
      read = true;
    }
    node.forEachChild(findReaders);
  };
  findReaders(parsed);
  if (!read) return false;

  // 第二步：有一个条件句提到了它，而那个条件句的里面推了一条 `where`。
  let pushed = false;
  const visit = (node) => {
    if (pushed) return;
    if (ts.isIfStatement(node)) {
      const condition = node.expression;
      const mentions =
        condition &&
        (condition.getText().includes(filter) ||
          (ts.isIdentifier(condition) && condition.text === filter));
      if (mentions) {
        const inside = (child) => {
          if (
            ts.isCallExpression(child) &&
            ts.isPropertyAccessExpression(child.expression) &&
            child.expression.name.text === 'push' &&
            child.expression.expression.getText() === 'where'
          ) {
            pushed = true;
          }
          child.forEachChild(inside);
        };
        node.thenStatement.forEachChild(inside);
        if (node.elseStatement) node.elseStatement.forEachChild(inside);
      }
    }
    node.forEachChild(visit);
  };
  visit(parsed);

  return pushed;
}

/**
 * 页面把��个筛选条件送出去了吗？
 *
 * 找的是列表请求里的那个对象字面量：`usersApi.list({ … })`。里面得有一
 * 个属性，名字就是这个筛选条件。
 *
 * @param {import('typescript').SourceFile} parsed
 * @param {string} filter
 * @returns {boolean}
 */
export function pageSendsFilter(parsed, filter) {
  let found = false;
  const visit = (node) => {
    if (
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      node.expression.name.text === 'list'
    ) {
      const owner = node.expression.expression;
      if (!ts.isIdentifier(owner) || !/Api$/.test(owner.text)) return;
      const [argument] = node.arguments;
      if (!argument || !ts.isObjectLiteralExpression(argument)) return;
      for (const property of argument.properties) {
        if (!ts.isPropertyAssignment(property)) continue;
        const name = property.name.getText().replace(/['"]/g, '');
        if (name === filter) {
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
 * 这个文件里的问题。
 *
 * @param {{repoRoot: string, file: string, kind: import('typescript').ScriptKind}} input
 * @returns {string[]}
 */
function findProblemsInFile({ repoRoot, file, kind, subject, isBackend }) {
  const problems = [];
  const relative = path.relative(repoRoot, file).split(path.sep).join('/');

  let parsed;
  try {
    parsed = parseFile(file, kind);
  } catch (error) {
    return [`${relative} could not be parsed: ${error instanceof Error ? error.message : error}`];
  }

  for (const filter of FILTERS) {
    const supported = isBackend
      ? backendSupportsFilter(parsed, filter)
      : pageSendsFilter(parsed, filter);
    if (!supported) {
      problems.push(
        isBackend
          ? `${relative} — the backend does not filter by \`${filter}\`, so the page cannot offer it`
          : `${relative} — the page never sends the \`${filter}\` filter: the backend accepts it, ` +
            `but an administrator looking for that subset has no way to ask for it. Add a ` +
            `control for it and pass it to the list request`,
      );
    }
  }

  return problems;
}

/**
 * 这两个文件里的问题。
 *
 * @param {{repoRoot: string}} input
 * @returns {string[]}
 */
export function findUserFilterProblems({ repoRoot }) {
  const problems = [];

  const backendFile = path.join(repoRoot, ...USERS_ROUTE.split('/'));
  if (!fs.existsSync(backendFile)) {
    problems.push(`${USERS_ROUTE} does not exist — the rule cannot check it`);
  } else {
    problems.push(
      ...findProblemsInFile({
        repoRoot,
        file: backendFile,
        kind: ts.ScriptKind.JS,
        isBackend: true,
      }),
    );
  }

  const pageFile = path.join(repoRoot, ...USERS_PAGE.split('/'));
  if (!fs.existsSync(pageFile)) {
    problems.push(`${USERS_PAGE} does not exist — the rule cannot check it`);
  } else {
    problems.push(
      ...findProblemsInFile({
        repoRoot,
        file: pageFile,
        kind: ts.ScriptKind.TSX,
        isBackend: false,
      }),
    );
  }

  return problems;
}
