/**
 * 「在 Jobs 中反查」必须真的查得到。
 *
 * ## 为什么这条规则存在
 *
 * 资产详情页有一个按钮：「在 Jobs 中反查」。它把任务 id 交给 Jobs 页
 * （`/jobs?job_id=…`），Jobs 页据此列出那个任务。
 *
 * 后端有两个**不一样**的搜索：
 *
 *   - `q` —— 自由文本，查的是标题、描述、原始文件名
 *     （`buildAssetWhere`：`a.title LIKE ? OR a.description LIKE ? OR
 *     a.original_name LIKE ?`）；
 *   - `job_id` —— 任务 id 自己的一列，`a.job_id = ?`。
 *
 * 任务 id **不在** `q` 查的字段里。所以把任务 id 塞进 `q`，查出来的
 * 是「标题里含有这个 id 的资产」——正常情况下是零条。
 *
 * 按钮写着「在 Jobs 中反查」，搜索框的提示写着「按 job_id 或标题搜索」，
 * 两句话都承诺了按任务 id 查得到。页面以前做的事是把 id 当成 `q` 发出去
 * ——于是这句话是假的：点进去什么都看不到。
 *
 * ## 这条规则问三件事
 *
 *   1. **后端认不认 `job_id` 这个过滤参数**——它得是后端真的支持的那一个；
 *   2. **Jobs 页发不发这个参数**——`search.set('job_id', …)` 得在页面的
 *      查询里出现；
 *   3. **深链接走的是同一个过滤**——`?job_id=…` 这个参数说的是「这是一个
 *      任务 id」，所以它不该再被当成一个待猜测的关键词。
 *
 * 三样都要。少一样，那个按钮就是一条死路。
 *
 * ## 为什么不用正则
 *
 * 页面的查询是拼出来的：`search.set('job_id', …)` 在源码里**不是**一个
 * 连续的字符串。所以规则读的是语法树。
 */

import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const ts = require('typescript');

/**
 * 后端支持的任务 id 过滤参数名。
 *
 * 它必须和 `buildAssetWhere` 里认的那个名字一致——规则自己去后端读那个
 * 名字，而不是把两边各写一份：写两份，就有一份会先过期。
 */
const JOB_ID_PARAM = 'job_id';

/**
 * Jobs 页的源码位置（相对仓库根）。
 */
const JOBS_PAGE = 'src/client/pages/Jobs.tsx';

/**
 * 后端认任务 id 的那个文件（相对仓库根）。
 */
const ASSET_QUERY = 'src/server/lib/asset-query.js';

/**
 * 把一个源文件读进来并解析成语法树。
 *
 * @param {string} file
 * @returns {import('typescript').SourceFile}
 */
function parseFile(file) {
  const require = createRequire(import.meta.url);
  const ts = require('typescript');
  const source = fs.readFileSync(file, 'utf8');
  return ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
}

/**
 * 后端的 `buildAssetWhere` 认不认 `job_id` 这个过滤参数？
 *
 * 找的是 `where.push('a.job_id = ?')` 这种调用——参数名必须是字面量，
 * 因为拼出来的名字是查不到的。
 *
 * @param {import('typescript').SourceFile} parsed
 * @returns {boolean}
 */
export function backendSupportsJobIdFilter(parsed) {
  let found = false;
  const visit = (node) => {
    if (
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      node.expression.name.text === 'push' &&
      node.arguments.length > 0
    ) {
      const [first] = node.arguments;
      if (ts.isStringLiteral(first) && /\ba\.job_id\s*=/.test(first.text)) {
        found = true;
      }
    }
    node.forEachChild(visit);
  };
  visit(parsed);
  return found;
}

/**
 * 页面的查询里，有没有把任务 id 当成一个过滤条件发出去？
 *
 * 找的是 `search.set('job_id', …)`——`URLSearchParams` 的 `set` 和
 * `append` 都算。
 *
 * @param {import('typescript').SourceFile} parsed
 * @returns {Array<{line: number}>}
 */
export function findJobIdFilters(parsed) {
  const found = [];
  const visit = (node) => {
    if (
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      (node.expression.name.text === 'set' || node.expression.name.text === 'append')
    ) {
      const owner = node.expression.expression;
      const ownerName = ts.isIdentifier(owner) ? owner.text : '';
      const [keyArgument] = node.arguments;
      if (ownerName.toLowerCase().includes('search') && keyArgument) {
        if (ts.isStringLiteral(keyArgument) && keyArgument.text === JOB_ID_PARAM) {
          found.push({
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
 * 页面从 URL 里把任务 id 取出来了吗？
 *
 * 找的是 `searchParams.get('job_id')` 这种调用——参数名必须是字面量。
 *
 * @param {import('typescript').SourceFile} parsed
 * @returns {boolean}
 */
export function readsJobIdFromUrl(parsed) {
  let found = false;
  const visit = (node) => {
    if (
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      node.expression.name.text === 'get'
    ) {
      const [keyArgument] = node.arguments;
      if (keyArgument && ts.isStringLiteral(keyArgument) && keyArgument.text === JOB_ID_PARAM) {
        found = true;
      }
    }
    node.forEachChild(visit);
  };
  visit(parsed);
  return found;
}

/**
 * 深链接的任务 id，是不是被当成任务 id 交出去的？
 *
 * 深链接的参数明说是任务 id——它不需要被猜。所以规则问的是两件事：
 *
 *   1. 页面从 `?job_id=…` 里把那个值取出来了吗（`searchParams.get('job_id')`）；
 *   2. 那个值**没有**流进自由文本的 `q`。
 *
 * 第二条是关键：`q` 查的是标题、描述、原始文件名——不含任务 id。把任务
 * id 塞进 `q`，就是把它交给一个查不到它的地方。
 *
 * 追踪的办法是顺着标识符走：任务 id 从 `searchParams.get('job_id')` 出来
 * 之后，被存进哪个变量名，那个变量（或者装着它的那个对象的属性）又被谁
 * 用作 `q` 的值。值的流向只要一步——因为 `q` 的值要么直接就是那个变量，
 * 要么是 `params.q` 这样的转发。
 *
 * @param {import('typescript').SourceFile} parsed
 * @returns {boolean}
 */
export function deepLinkUsesJobIdFilter(parsed) {
  // 任务 id 从 URL 里出来之后，进了哪些名字。
  const jobIdNames = new Set();
  // 装着任务 id 的那个对象——`buildPath({ q: deepLinkJobId })` 里的对象字面量。
  const carriers = new Set();

  const visit = (node) => {
    // `const deepLinkJobId = searchParams.get('job_id') ?? ''`
    if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      node.initializer
    ) {
      const text = node.initializer.getText();
      if (/get\(\s*['"]job_id['"]\s*\)/.test(text)) {
        jobIdNames.add(node.name.text);
      }
      // `const { q } = params` —— 转发也记下来。
      if (ts.isObjectBindingPattern(node.name)) {
        for (const element of node.name.elements) {
          const propertyName = element.propertyName && element.propertyName.getText();
          const localName = element.name.getText();
          if (propertyName && jobIdNames.has(propertyName.replace(/['"]/g, ''))) {
            jobIdNames.add(localName);
          }
        }
      }
    }
    // `buildPath({ q: deepLinkJobId })` —— 任务 id 被装进了一个对象。
    if (ts.isObjectLiteralExpression(node)) {
      for (const property of node.properties) {
        if (!ts.isPropertyAssignment(property)) continue;
        const propertyName = property.name.getText().replace(/['"]/g, '');
        const value = property.initializer.getText();
        for (const name of jobIdNames) {
          if (new RegExp(`\\b${name}\\b`).test(value)) {
            carriers.add(propertyName);
          }
        }
      }
    }
    node.forEachChild(visit);
  };
  visit(parsed);

  if (jobIdNames.size === 0) return false;

  // 有没有哪个 `q` 过滤的值是其中之一？
  let reachesTextSearch = false;
  const visitUses = (node) => {
    if (
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      (node.expression.name.text === 'set' || node.expression.name.text === 'append')
    ) {
      const owner = node.expression.expression;
      const ownerName = ts.isIdentifier(owner) ? owner.text : '';
      const [keyArgument] = node.arguments;
      if (
        ownerName.toLowerCase().includes('search') &&
        keyArgument &&
        ts.isStringLiteral(keyArgument) &&
        keyArgument.text === 'q'
      ) {
        const valueArgument = node.arguments[1];
        if (valueArgument) {
          const valueText = valueArgument.getText();
          for (const name of jobIdNames) {
            if (new RegExp(`\\b${name}\\b`).test(valueText)) {
              reachesTextSearch = true;
            }
          }
          // `params.q` —— 装着任务 id 的属性被转发过来了。
          for (const carrier of carriers) {
            if (new RegExp(`\\.${carrier}\\b`).test(valueText)) {
              reachesTextSearch = true;
            }
          }
        }
      }
    }
    node.forEachChild(visitUses);
  };
  visitUses(parsed);

  return !reachesTextSearch;
}

/**
 * 这条规则在 Jobs 页上发现了什么。
 *
 * @param {{repoRoot: string}} input
 * @returns {string[]} one message per problem, empty when the page is right
 */
export function findJobIdSearchProblems({ repoRoot }) {
  const problems = [];

  const backendFile = path.join(repoRoot, ...ASSET_QUERY.split('/'));
  const pageFile = path.join(repoRoot, ...JOBS_PAGE.split('/'));

  if (!fs.existsSync(backendFile)) {
    return [`${ASSET_QUERY} is missing — the rule cannot tell whether the backend knows the filter`];
  }
  if (!fs.existsSync(pageFile)) {
    return [`${JOBS_PAGE} is missing — the rule cannot tell whether the page sends it`];
  }

  const backendParsed = parseFile(backendFile);
  if (!backendSupportsJobIdFilter(backendParsed)) {
    problems.push(
      `${ASSET_QUERY} — the backend has no \`${JOB_ID_PARAM}\` filter, so no page can filter by job id`,
    );
  }

  const pageParsed = parseFile(pageFile);
  const filters = findJobIdFilters(pageParsed);
  if (filters.length === 0) {
    problems.push(
      `${JOBS_PAGE} — the page never sends a \`${JOB_ID_PARAM}\` filter, so "在 Jobs 中反查" ` +
        'finds nothing: the free-text search does not look at the job id',
    );
  }
  // The deep-link half only applies to a page that has a deep link at all.
  // A page with no `?job_id=` link has no deep link to get wrong.
  if (readsJobIdFromUrl(pageParsed) && !deepLinkUsesJobIdFilter(pageParsed)) {
    problems.push(
      `${JOBS_PAGE} — the deep link's job id does not reach the \`${JOB_ID_PARAM}\` filter, ` +
        'so the page that was linked to finds nothing',
    );
  }

  return problems;
}
