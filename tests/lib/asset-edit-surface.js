/**
 * 后端能改的，前端得能改。
 *
 * ## 为什么这条规则存在
 *
 * `PUT /assets/:id` 接受五个字段：`title`、`description`、`category_id`、
 * `tag_names`、`status`。它们在 `src/server/lib/assets.js` 的 `updateAsset`
 * 里解构出来——**那一行就是白名单的真相**。
 *
 * 而资产详情页的编辑框只发了两个：`title` 和 `description`。
 *
 * 结果是：一个在浏览器里点开了详情页、看着一个没有分类的资产、想给它
 * 归个类的人，**做不到**。分类和标签只能在「整理」页面改，而那要新建、
 * 删掉再重建一遍绑定；状态更是连 MCP 工具都没开放。前端能做的比后端能
 * 做的少一大截，而界面没有一处说明这件事——它只是**没有那个框**。
 *
 * 这条规则把两边的白名单对上：后端解构出来的那几个字段，前端的编辑
 * 表单**每一个都得有**对应的输入。
 *
 * ## 这条规则怎么判
 *
 *   1. 从后端 `updateAsset` 的解构语句里读出白名单
 *      （`const { title, description, category_id, tag_names, status } = body`）；
 *   2. 在前端的资产详情页里找那个编辑框——`FormModal` 里带 `name="…"`
 *      的 `Form.Item`；
 *   3. 白名单里的每一个字段，都得有一个同名的 `Form.Item`；
 *   4. 提交时也得真的把它发出去——`Form.Item` 有输入框不代表表单值被
 *      送到了后端。
 *
 * 第 4 步是分开查的：表单**提交**的那段代码（`apiClient.put(…, { … })`）
 * 里也得带上这个字段。
 *
 * ## 为什么不用正则
 *
 * 后端的白名单在一行解构里，前端的输入在一个 `Form.Item` 的 `name` 属性
 * 上，提交在另一个 JSX 表达式里。三处都要对上。正则会在字符串里撞车
 * （一个注释里的字段名、一个 `Form.Item` 的 `label`），也会把
 * `category_id` 和 `category_ids` 搞混。
 */

import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const ts = require('typescript');

/**
 * 后端 `updateAsset` 在哪个文件里。
 */
const BACKEND_UPDATE_FILE = ['src', 'server', 'lib', 'assets.js'];

/**
 * 后端的白名单里，**前端不必**暴露的那几个。
 *
 * `status` 是后端自己算出来的状态机（`ready` / `processing` / `failed`）——
 * 它由摄取流程推动，不是人手动摆上去的。所以详情页不提供它是对的。
 *
 * （后端确实接受 `status`，但那是为了 MCP 工具和摄取流程用的，不是给人
 * 手动改的。这条规则不该把流程字段算成人该有的输入。）
 */
const BACKEND_ONLY_FIELDS = new Set(['status']);

/**
 * 解析一个文件。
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
 * 后端的白名单：`updateAsset` 从请求体里解构出来的那几个字段。
 *
 * 它读的是**后端自己的源码**，不在这里另抄一份——抄一份的话，后端改了
 * 白名单，这条规则会继续拿着一份过期的清单说「没问题」。
 *
 * @param {string} repoRoot
 * @returns {string[]} the field names, empty when the file cannot be read
 */
export function readBackendUpdateWhitelist(repoRoot) {
  const file = path.join(repoRoot, ...BACKEND_UPDATE_FILE);
  let source;
  try {
    source = fs.readFileSync(file, 'utf8');
  } catch {
    return [];
  }
  const parsed = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);

  const found = [];
  const visit = (node) => {
    if (ts.isVariableDeclaration(node) && ts.isObjectBindingPattern(node.name)) {
      // `const { title, ... } = body || {};` —— 解构的来源是请求体。
      // 右边可能带一个 `|| {}` 的兜底，所以看的是「那个 body」。
      const initializer = node.initializer;
      const source = initializer && ts.isBinaryExpression(initializer) ? initializer.left : initializer;
      if (source && ts.isIdentifier(source) && source.text === 'body') {
        for (const element of node.name.elements) {
          if (!ts.isBindingElement(element)) continue;
          const name = element.name.getText();
          // `const { title, ... } = body` —— 元素的名字就是要的字段。
          found.push(name);
        }
      }
    }
    node.forEachChild(visit);
  };
  visit(parsed);
  return found;
}

/**
 * 前端编辑表单里那些有输入的字段。
 *
 * 找的是 `Form.Item` 上的 `name="…"` —— 那才是真的有输入的字段。
 *
 * @param {import('typescript').SourceFile} parsed
 * @returns {string[]}
 */
export function findFormFieldNames(parsed) {
  const found = [];
  const visit = (node) => {
    if (ts.isJsxSelfClosingElement(node) || ts.isJsxOpeningElement(node)) {
      if (node.tagName.getText() === 'Form.Item') {
        for (const attribute of node.attributes.properties) {
          if (!ts.isJsxAttribute(attribute)) continue;
          if (attribute.name.getText() !== 'name') continue;
          const initializer = attribute.initializer;
          if (initializer && ts.isStringLiteral(initializer)) {
            found.push(initializer.text);
          }
        }
      }
    }
    node.forEachChild(visit);
  };
  visit(parsed);
  return found;
}

/**
 * 提交时真的发出去的字段。
 *
 * 找的是 `apiClient.put(…, { … })` 那个对象字面量里的键。`Form.Item` 有
 * 输入框不算数——值得被送到后端才算数。
 *
 * @param {import('typescript').SourceFile} parsed
 * @returns {string[]}
 */
export function findSubmittedFieldNames(parsed) {
  const found = [];
  const visit = (node) => {
    if (
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      node.expression.name.text === 'put'
    ) {
      const payload = node.arguments[1];
      if (payload && ts.isObjectLiteralExpression(payload)) {
        for (const property of payload.properties) {
          if (ts.isPropertyAssignment(property) && ts.isIdentifier(property.name)) {
            found.push(property.name.text);
          } else if (ts.isShorthandPropertyAssignment(property)) {
            found.push(property.name.text);
          }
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
 * @param {{repoRoot: string, file: string, whitelist?: string[]}} input
 * @returns {string[]}
 */
export function findAssetEditProblemsInFile({ repoRoot, file, whitelist }) {
  const problems = [];
  const relative = path.relative(repoRoot, file).split(path.sep).join('/');

  const known = whitelist ?? readBackendUpdateWhitelist(repoRoot);
  const editable = known.filter((field) => !BACKEND_ONLY_FIELDS.has(field));
  if (editable.length === 0) {
    return [
      `${relative} — the backend no longer exposes an editable asset whitelist ` +
        `(${known.join(', ') || 'none'}), so the rule has nothing to check against`,
    ];
  }

  let parsed;
  try {
    parsed = parseFile(file, ts.ScriptKind.TSX);
  } catch (error) {
    return [`${relative} could not be parsed: ${error instanceof Error ? error.message : error}`];
  }

  const formFields = findFormFieldNames(parsed);
  const submitted = findSubmittedFieldNames(parsed);

  for (const field of editable) {
    if (!formFields.includes(field)) {
      problems.push(
        `${relative} — the edit form has no input for "${field}": the backend accepts it ` +
          `(${editable.join(', ')}), so a reader who opens the asset and wants to change the ` +
          `${field} has no way to — they have to go and rebuild the binding elsewhere`,
      );
      continue;
    }
    if (!submitted.includes(field)) {
      problems.push(
        `${relative} — the edit form collects "${field}" but never sends it: the PUT ` +
          `payload is missing the key, so the reader fills the field in and the change ` +
          'is silently dropped',
      );
    }
  }

  return problems;
}

/**
 * 整个前端里的问题。
 *
 * @param {{repoRoot: string, file: string, whitelist?: string[]}} input
 * @returns {string[]}
 */
export function findAssetEditProblems({ repoRoot, file, whitelist }) {
  return findAssetEditProblemsInFile({ repoRoot, file, whitelist });
}
