/**
 * 搜索框里什么都没有的时候，按回车得有点动静。
 *
 * ## 为什么这条规则存在
 *
 * 顶栏的搜索框把关键词交给 `/library?q=…`。它以前是这样的：
 *
 * ```tsx
 * const onSearch = (value: string) => {
 *   const trimmed = value.trim();
 *   if (trimmed) navigate(`/library?q=${encodeURIComponent(trimmed)}`);
 * };
 * ```
 *
 * 关键词为空的时候，它**什么都不做**——不跳转，不改地址，也不说话。
 *
 * 读者按了回车，页面纹丝不动。他不知道是搜索没生效，还是这个词真的没有
 * 结果。而他在 `/library?q=xx` 上把搜索框清空（`allowClear` 的 × 按钮）
 * 再按回车时，他多半是想**取消这个搜索**——回到全部资产。
 *
 * 界面里已经有这个意思了：`Library.tsx` 自己的搜索框就是这么做的——
 *
 * ```tsx
 * if (trimmed) next.set('q', trimmed);
 * else next.delete('q');
 * ```
 *
 * 空 = 取消。顶栏和页面内这两个搜索框是同一个东西的两扇门，一扇说
 * 「空是取消」，另一扇说「空是什么都没有」。同一个动作，两个意思。
 *
 * ## 这条规则怎么判
 *
 * 它在顶栏的搜索处理器里找**「只处理了关键词的一边」**这个形状：
 *
 *   - 处理器把关键词 `trim()` 之后存进一个变量；
 *   - 有一个 `if` 的条件直接点名那个变量（`if (trimmed)` 或
 *     `if (!trimmed)`）；
 *   - 而那个 `if` **没有 else** —— 另一边什么都不做。
 *
 * 有 else 的版本是对的：空的时候也有话说（去 `/library`，把 `q` 丢掉）。
 * 没有 else 的版本就是缺陷。
 *
 * ## 为什么不用正则
 *
 * 处理器里那条语句是 `navigate(...)` 还是 `window.location.assign(...)`，
 * 条件是 `if (trimmed)` 还是 `if (keyword.length > 0)`，正则分不清。
 * 而且「if 没有 else」这件事，本来就只存在于语法树里。
 */

import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const ts = require('typescript');

/**
 * 顶栏搜索框所在的文件（相对仓库根）。
 */
export const MAIN_LAYOUT_FILE = 'src/client/components/layout/MainLayout.tsx';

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
 * 这个表达式是不是一次「取字符串」？
 *
 * 认的是 `value.trim()` 这种形状：关键词先被修剪一遍，存进一个变量。
 *
 * @param {import('typescript').Node} node
 * @returns {boolean}
 */
function isTrimmedValue(node) {
  if (!ts.isCallExpression(node)) return false;
  const callee = node.expression;
  if (!ts.isPropertyAccessExpression(callee)) return false;
  if (callee.name.text !== 'trim') return false;
  return ts.isIdentifier(callee.expression);
}

/**
 * 这个文件里的问题。
 *
 * @param {{repoRoot: string, file: string}} input
 * @returns {string[]} one line per problem, empty when the file holds up
 */
export function findEmptySearchProblemsInFile({ repoRoot, file }) {
  const problems = [];
  const relative = path.relative(repoRoot, file).split(path.sep).join('/');

  let parsed;
  try {
    parsed = parseTsxFile(file);
  } catch (error) {
    return [`${relative} could not be parsed: ${error instanceof Error ? error.message : error}`];
  }

  // 关键词变量：被 `trim()` 过的那些名字。
  const keywordNames = new Set();
  const visitNames = (node) => {
    if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      node.initializer &&
      isTrimmedValue(node.initializer)
    ) {
      keywordNames.add(node.name.text);
    }
    node.forEachChild(visitNames);
  };
  visitNames(parsed);

  if (keywordNames.size === 0) return problems;

  const visit = (node) => {
    if (ts.isIfStatement(node)) {
      // TypeScript 5 calls the condition `expression`; `condition` was the
      // 4.x name and reads `undefined` here.
      const condition = node.expression;
      // A condition that names the keyword — `if (trimmed)` or
      // `if (!trimmed)`. Either way, the branch is one side of the
      // "empty or not" question.
      const namesKeyword =
        condition && ts.isIdentifier(condition) && keywordNames.has(condition.text);
      if (namesKeyword && !node.elseStatement) {
        const line = parsed.getLineAndCharacterOfPosition(node.getStart()).line + 1;
        problems.push(
          `${relative}:${line} — an empty search does nothing: the handler only navigates ` +
            'on one side of the "is there a keyword" question, so pressing Enter on an empty ' +
            'box leaves the reader where they were with no word about it. An empty search is ' +
            'a cancelled search — go to `/library` and drop the `q`, the way the library ' +
            "page's own search box does",
        );
      }
    }
    node.forEachChild(visit);
  };
  visit(parsed);

  return problems;
}

/**
 * 这些文件里的问题。
 *
 * @param {{repoRoot: string, files?: string[]}} input
 * @returns {string[]}
 */
export function findEmptySearchProblems({ repoRoot, files = [MAIN_LAYOUT_FILE] }) {
  const problems = [];
  for (const relative of files) {
    const file = path.join(repoRoot, ...relative.split('/'));
    if (!fs.existsSync(file)) {
      problems.push(`${relative} does not exist — the rule cannot check it`);
      continue;
    }
    problems.push(...findEmptySearchProblemsInFile({ repoRoot, file }));
  }
  return problems;
}
