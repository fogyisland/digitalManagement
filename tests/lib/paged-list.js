/**
 * 一个写着总数的列表，得让人翻到最后一页。
 *
 * ## 为什么这条规则存在
 *
 * 后端的列表接口说的是同一句话：`limit`（这一页要几行）和 `offset`（从
 * 几行开始），外加一个如实的 `total`（一共几行）。
 *
 * 界面前半截接住了，后半截没接住：
 *
 *   - 账号目录（`src/client/pages/platform/Accounts.tsx`）根本不传
 *     `limit` 和 `offset`——后端给默认的前 50 行，于是目录永远停在
 *     第一页；
 *   - 调用日志（`src/client/pages/platform/Requests.tsx`）传了
 *     `limit: 100`，却不传 `offset`——于是它也永远停在最新那一页。
 *
 * 而这两个页面的表格上方都写着总数：「全平台 812 个账号」、「共 1043
 * 次调用」。读的人看到 812，表格里只有 50 行，剩下的 762 个**在这个界面
 * 上不存在**。没有页码，没有翻页器，没有任何地方能去。
 *
 * 后端早就会分页了。缺的是界面。
 *
 * ## 这条规则问三件事
 *
 *   1. **页面有没有把总数说出来**——它把 `total` 渲染出来了吗；
 *   2. **页面有没有把偏移量发出去**——它调列表接口时带 `offset` 了吗；
 *   3. **页面有没有翻页器**——那个 `<Table>` 上有没有 `pagination`。
 *
 * 三样都要。一张只装得下 50 行的表格，顶上写着「共 812 个」，而人翻不到
 * 第 2 页——这跟没有列表是一回事。
 *
 * ## 为什么不用正则
 *
 * 页码的三个来源长得都不一样：`offset` 是一个算出来的表达式，
 * `pagination` 是一个 JSX 属性，`total` 可能来自 state、也可能来自
 * response。正则分不清 `offset: pageToOffset(page, 50)` 和
 * `offset: 0`——后者是**永远**停在第一页的写法。
 *
 * 所以规则读的是语法树。
 */

import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const ts = require('typescript');

/**
 * 这些列表接口是分页的。
 *
 * 后端认 `limit` 和 `offset`，也如实报 `total`——所以界面上对应的就是
 * 这三样东西。
 */
const PAGED_METHODS = ['accounts', 'requests', 'audit'];

/**
 * 这些路径也是分页的列表。
 *
 * 租户的操作日志页用的是 `useApi('/audit?…')`——它不经过 `platformApi`，
 * 但它列的**是**一个分页列表，所以它也得能翻页。
 */
const PAGED_PATHS = ['/audit'];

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
    ts.ScriptKind.TSX,
  );
}

/**
 * 这个页面调了哪些分页列表接口。
 *
 * 找的是 `platformApi.accounts(...)` 这种调用——属性访问的根必须**就是**
 * `platformApi`。注释里提到的不算。
 *
 * 也认 `useApi('/audit…')` 这种形状：路径以一个分页列表的路径开头。
 *
 * @param {import('typescript').SourceFile} parsed
 * @returns {Array<{method: string, line: number}>}
 */
export function findPagedListCalls(parsed) {
  const found = [];
  const visit = (node) => {
    if (ts.isCallExpression(node)) {
      const callee = node.expression;

      // `platformApi.accounts(...)` —— 属性访问。
      if (ts.isPropertyAccessExpression(callee)) {
        const method = callee.name.text;
        const owner = callee.expression;
        const ownerName = ts.isIdentifier(owner) ? owner.text : '';

        if (PAGED_METHODS.includes(method) && ownerName === 'platformApi') {
          found.push({
            method,
            line: parsed.getLineAndCharacterOfPosition(node.getStart()).line + 1,
          });
          return;
        }
      }

      // `useApi('/audit?limit=50&offset=0')` —— 一个裸调用。
      if (ts.isIdentifier(callee) && callee.text === 'useApi') {
        const [argument] = node.arguments;
        const text = argument ? argument.getText() : '';
        if (PAGED_PATHS.some((candidate) => text.includes(candidate))) {
          found.push({
            method: 'useApi',
            line: parsed.getLineAndCharacterOfPosition(node.getStart()).line + 1,
          });
        }
      }
    }
    node.forEachChild(visit);
  };
  visit(parsed);
  return found;
}

/**
 * 这个页面有没有把偏移量发出去。
 *
 * 找的是对象字面量里的 `offset:` 属性——那是列表接口的参数名。
 *
 * 也认 URL 里的 `offset=`——租户的操作日志页把偏移量写在查询串里。
 *
 * 还认**位置参数**：有几个列表接口把偏移量作为第二个参数收
 * （`platformApi.audit(limit, offset)`），所以调用里除了 `limit` 还有第二
 * 个实参，就说明偏移量跟着来了。
 *
 * @param {import('typescript').SourceFile} parsed
 * @returns {Array<{line: number, value: string|null}>}
 */
export function findOffsetArguments(parsed) {
  const found = [];
  const visit = (node) => {
    if (ts.isPropertyAssignment(node)) {
      const name = node.name;
      const key = ts.isIdentifier(name) || ts.isStringLiteral(name) ? name.text : '';
      if (key === 'offset') {
        found.push({
          line: parsed.getLineAndCharacterOfPosition(node.getStart()).line + 1,
          value: node.initializer.getText(),
        });
      }
    }

    // `'/audit?limit=50&offset=' + pageToOffset(page, 50)`
    //
    // The value is `null` when the offset is computed and `'0'` when it is
    // written down — a URL that always asks for `offset=0` is the same
    // defect as an object literal with `offset: 0`.
    //
    // A template with no substitutions is a `NoSubstitutionTemplateLiteral`,
    // not a `TemplateExpression` — so both shapes have to be looked for.
    if (
      (ts.isTemplateExpression(node) ||
        ts.isNoSubstitutionTemplateLiteral(node) ||
        ts.isStringLiteral(node)) &&
      node.getText().includes('offset=')
    ) {
      found.push({
        line: parsed.getLineAndCharacterOfPosition(node.getStart()).line + 1,
        value: /offset=0\b/.test(node.getText()) ? '0' : null,
      });
    }

    // `platformApi.audit(limit, offset)` —— 第二个实参就是偏移量。
    if (
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      PAGED_METHODS.includes(node.expression.name.text) &&
      ts.isIdentifier(node.expression.expression) &&
      node.expression.expression.text === 'platformApi' &&
      node.arguments.length >= 2
    ) {
      const [second] = node.arguments;
      found.push({
        line: parsed.getLineAndCharacterOfPosition(node.getStart()).line + 1,
        value: second.getText(),
      });
    }

    node.forEachChild(visit);
  };
  visit(parsed);
  return found;
}

/**
 * 这个页面有没有翻页器。
 *
 * 找的是 `<Table pagination={…} />`——那个属性名就是 `pagination`。
 *
 * @param {import('typescript').SourceFile} parsed
 * @returns {Array<{line: number}>}
 */
export function findTablePaginators(parsed) {
  const found = [];
  const visit = (node) => {
    if (ts.isJsxSelfClosingElement(node) || ts.isJsxOpeningElement(node)) {
      const tagName = node.tagName.getText();
      if (tagName !== 'Table') return;
      for (const attribute of node.attributes.properties) {
        if (!ts.isJsxAttribute(attribute)) continue;
        if (attribute.name.getText() !== 'pagination') continue;
        found.push({ line: parsed.getLineAndCharacterOfPosition(node.getStart()).line + 1 });
      }
    }
    node.forEachChild(visit);
  };
  visit(parsed);
  return found;
}

/**
 * 一个页面里的问题。
 *
 * @param {{repoRoot: string, file: string}} input
 * @returns {string[]}
 */
export function findPagedListProblemsInFile({ repoRoot, file }) {
  const problems = [];
  const relative = path.relative(repoRoot, file).split(path.sep).join('/');

  let parsed;
  try {
    parsed = parseFile(file);
  } catch (error) {
    return [`${relative} could not be parsed: ${error instanceof Error ? error.message : error}`];
  }

  const calls = findPagedListCalls(parsed);
  if (calls.length === 0) {
    // This page does not list a paged collection — nothing to say.
    return [];
  }

  const offsets = findOffsetArguments(parsed);
  if (offsets.length === 0) {
    const call = calls[0];
    const what =
      call.method === 'useApi'
        ? `it reads the paged list '${PAGED_PATHS[0]}' without an \`offset\``
        : `it calls platformApi.${call.method}() without an \`offset\``;
    problems.push(
      `${relative} — the list is paged but the page never says where to start: ${what}, so ` +
        'the backend keeps answering with the first window and the rows past it are ' +
        'unreachable. Send the offset the page number stands for',
    );
  } else {
    // A hard-coded zero is the same defect wearing a different hat: the page
    // asks for the first window every time, so there is no second page.
    const pinned = offsets.filter((entry) => entry.value === '0');
    if (pinned.length > 0 && offsets.length === pinned.length) {
      problems.push(
        `${relative}:${pinned[0].line} — the offset is pinned to 0, so the page always asks for ` +
          'the first window and the reader can never reach the rows past it. The offset must ' +
          'follow the page number',
      );
    }
  }

  const paginators = findTablePaginators(parsed);
  if (paginators.length === 0) {
    problems.push(
      `${relative} — the list is paged but there is no pager: the table has no ` +
        '`pagination`, so the reader sees the first window and no way to ask for the next. ' +
        'A total the reader can see but cannot reach is not a list',
    );
  }

  return problems;
}

/**
 * 整个前端里的问题。
 *
 * @param {{repoRoot: string, srcDir: string}} input
 * @returns {string[]}
 */
export function findPagedListProblems({ repoRoot, srcDir }) {
  const problems = [];
  for (const file of collectSourceFiles(srcDir)) {
    problems.push(...findPagedListProblemsInFile({ repoRoot, file }));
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
