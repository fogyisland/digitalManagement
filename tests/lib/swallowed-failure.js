/**
 * 取数失败不能只写进控制台。
 *
 * ## 为什么这条规则存在
 *
 * `useApi` 那条规则（`silent-failure.js`）管的是**页面自己**用 `useApi`
 * 取的数据。它管不到另一种取法：组件在 `useEffect` 里直接调 API 模块的
 * 裸 promise。
 *
 * 过去那个上传组件就是这么写的（它已经删掉了，但写法还在别处）：
 *
 * ```tsx
 * categoriesApi.tree()
 *   .then((tree) => setCategories(tree))
 *   .catch((error: unknown) => {
 *     console.warn('[upload] could not load the category tree:', error)
 *   })
 * ```
 *
 * 分类取不到的时候，`categories` 停在 `[]`，分类下拉框**正常地**渲染成
 * 「一个没有选项的下拉框」——看上去像是这个租户还没有分类。用户挑好文件、
 * 填好标题、按下上传，文件进了库，却没有分类；界面上没有任何一句话说
 * 「分类没取到」。
 *
 * 「这个租户真的没有分类」和「分类取不到了」在界面上长得一模一样。
 *
 * 控制台不是界面。读者在浏览器里，看不见控制台。
 *
 * ## 这条规则怎么判
 *
 * 它读 TypeScript 的语法树，找**吞掉的失败**：
 *
 *   - 一条 promise 链的末尾挂着一个 `catch`，而那个 `catch` 的函数体里
 *     只有 `console.warn` / `console.error` / `console.log` 这类调用，
 *     没有别的语句；
 *   - 或者一个 `catch` 回调整体只做了一件事：写控制台。
 *
 * 失败「说出来」只有一种办法：把它交给一个会渲染它的东西——
 *
 *   - `message.error(describeError(e, …))`；
 *   - `StateBlock` / `Alert` 的 `error` 属性；
 *   - 一个名字里带 `error` 的属性。
 *
 * 规则不认这些：
 *
 *   - `console.warn(...)` —— 控制台不是界面；
 *   - 把错误存进 state 但页面从不渲染它（那是**藏起来**，不是说出来）；
 *   - 注释里提到失败。
 *
 * ## 为什么不用正则
 *
 * `catch` 的函数体里有什么、那个 `error` 最后去了哪儿，中间隔着变量、
 * 解构、还有调用。正则分不清 `console.warn(e)`（吞了）和
 * `console.warn(e); message.error(e)`（说出来了）。
 */

import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const ts = require('typescript');

/**
 * 这些调用只会写控制台。控制台不是界面。
 */
const CONSOLE_METHODS = new Set(['warn', 'error', 'log', 'info', 'debug']);

/**
 * 这些名字的组件会把传进去的 `error` 渲染出来。
 */
const ERROR_RENDERERS = new Set(['StateBlock', 'Alert']);

/**
 * 这些名字的属性能装下一个错误。
 */
const ERROR_PROP_PATTERN = /error/i;

/**
 * 豁免的写法：`// swallowed-failure: allow <理由>`。
 *
 * 有些失败**本来就不该**说出来。注销就是一个：会话被清掉了，界面上已经
 * 没有读者了，再弹一条「注销失败」只会吓人。豁免必须写理由——空着的豁免
 * 等于没有豁免，只是安静地把问题藏起来。
 *
 * 跟 `tenant-lint` 的写法一样。豁免可以写在 catch 的上面几行，也可以写在
 * catch 回调的里面——理由往往就写在那个警告的旁边。
 */
const EXEMPTION_PATTERN = /\/\/\s*swallowed-failure:\s*allow[ \t]+\S/;
/**
 * 这一段文字里有没有写豁免。
 *
 * @param {string} text
 * @returns {boolean}
 */
function mentionsExemption(text) {
  return EXEMPTION_PATTERN.test(text);
}

/**
 * 这个 catch 回调上面有没有写豁免。
 *
 * @param {import('typescript').SourceFile} parsed
 * @param {number} position
 * @returns {boolean}
 */
function hasExemptionAbove(parsed, position) {
  const line = parsed.getLineAndCharacterOfPosition(position).line;
  const lines = parsed.getFullText().split('\n');
  // 豁免写在 catch 那一行，或者它上面的几行——理由往往写在上面。
  for (let offset = 0; offset <= 3; offset += 1) {
    const index = line - offset;
    if (index < 0) break;
    if (mentionsExemption(lines[index] || '')) return true;
  }
  return false;
}

/**
 * 这个 catch 回调里面有没有写豁免。
 *
 * @param {import('typescript').ArrowFunction | import('typescript').FunctionExpression} callback
 * @returns {boolean}
 */
function hasExemptionInside(callback) {
  const text = callback.getFullText();
  return mentionsExemption(text);
}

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
 * 这个表达式是不是「控制台调用」。
 *
 * @param {import('typescript').Expression} node
 * @returns {boolean}
 */
function isConsoleCall(node) {
  if (!ts.isCallExpression(node)) return false;
  const callee = node.expression;
  if (!ts.isPropertyAccessExpression(callee)) return false;
  if (!CONSOLE_METHODS.has(callee.name.text)) return false;
  const owner = callee.expression;
  return ts.isIdentifier(owner) && owner.text === 'console';
}

/**
 * 这个函数体是不是只写了控制台。
 *
 * 「只写控制台」的意思是：里面每一条语句都是控制台调用——可能还有一句
 * `return`，那不算。
 *
 * @param {import('typescript').Block | import('typescript').Expression} body
 * @returns {boolean}
 */
function onlyWritesToConsole(body) {
  const statements = ts.isBlock(body) ? body.statements : [body];
  if (!statements.length) return false;
  let sawConsole = false;
  for (const statement of statements) {
    if (ts.isReturnStatement(statement)) continue;
    if (ts.isExpressionStatement(statement)) {
      if (isConsoleCall(statement.expression)) {
        sawConsole = true;
        continue;
      }
      // `console.warn(...)` sometimes carries a `void` or a `??` around it.
      const expression = statement.expression;
      if (ts.isVoidExpression(expression) && isConsoleCall(expression.expression)) {
        sawConsole = true;
        continue;
      }
      return false;
    }
    return false;
  }
  return sawConsole;
}

/**
 * 这个 catch 回调有没有把失败说出来。
 *
 * @param {import('typescript').ArrowFunction | import('typescript').FunctionExpression} callback
 * @param {import('typescript').SourceFile} parsed
 * @returns {boolean}
 */
function saysTheFailure(callback, parsed) {
  let said = false;

  const visit = (node) => {
    if (said) return;

    // `message.error(describeError(e, …))` —— 说出来了。
    if (ts.isCallExpression(node)) {
      const callee = node.expression;
      if (ts.isPropertyAccessExpression(callee) && callee.name.text === 'error') {
        const owner = callee.expression;
        if (ts.isIdentifier(owner) && owner.text !== 'console') {
          said = true;
          return;
        }
      }
    }

    // `<StateBlock status="error" error={e} />` —— 说出来了。
    if (ts.isJsxSelfClosingElement(node) || ts.isJsxOpeningElement(node)) {
      const tagName = node.tagName.getText();
      for (const attribute of node.attributes.properties) {
        if (!ts.isJsxAttribute(attribute)) continue;
        const attributeName = attribute.name.getText();
        if (attributeName === 'onError') continue;
        const isRenderer = ERROR_RENDERERS.has(tagName) && attributeName === 'error';
        const isErrorProp = ERROR_PROP_PATTERN.test(attributeName);
        if (!isRenderer && !isErrorProp) continue;
        const initializer = attribute.initializer;
        if (initializer && ts.isJsxExpression(initializer) && initializer.expression) {
          said = true;
          return;
        }
      }
    }

    node.forEachChild(visit);
  };

  visit(callback);
  return said;
}

/**
 * 这个 catch 回调是不是**什么都不做**。
 *
 * 有两种“什么都不做”：
 *
 *   - 函数体是空的 —— 一条语句都没有（只有一句注释）；
 *   - 函数体只有 `return`，没有别的 —— 失败被接住了，然后原地丢掉。
 *
 * 这两种都比「只写控制台」更安静：控制台至少还留着失败，而这个连控制台都
 * 没有。读者在界面上看到的，和「本来就没有这个值」一模一样。
 *
 * @param {import('typescript').ArrowFunction | import('typescript').FunctionExpression} callback
 * @returns {boolean}
 */
function doesNothing(callback) {
  const body = callback.body;
  if (!body) return false;
  if (!ts.isBlock(body)) return false;
  return body.statements.every((statement) => ts.isReturnStatement(statement));
}

/**
 * 一个文件里的问题。
 *
 * @param {{repoRoot: string, file: string}} input
 * @returns {string[]} one line per problem, empty when the file holds up
 */
export function findSwallowedFailureProblemsInFile({ repoRoot, file }) {
  const problems = [];
  const relative = path.relative(repoRoot, file).split(path.sep).join('/');

  let parsed;
  try {
    parsed = parseFile(file);
  } catch (error) {
    return [`${relative} could not be parsed: ${error instanceof Error ? error.message : error}`];
  }

  const visit = (node) => {
    // `.catch((error) => { console.warn(…) })`
    if (ts.isCallExpression(node)) {
      const callee = node.expression;
      if (ts.isPropertyAccessExpression(callee) && callee.name.text === 'catch') {
        const callback = node.arguments[0];
        if (
          callback &&
          (ts.isArrowFunction(callback) || ts.isFunctionExpression(callback)) &&
          callback.body &&
          !saysTheFailure(callback, parsed) &&
          !hasExemptionAbove(parsed, node.getStart()) &&
          !hasExemptionInside(callback)
        ) {
          // Two shapes of the same fault: the catch swallows the failure
          // into the console, or it swallows it into nothing at all.
          const silent = doesNothing(callback);
          const intoConsole = !silent && onlyWritesToConsole(callback.body);
          if (silent || intoConsole) {
            const line = parsed.getLineAndCharacterOfPosition(node.getStart()).line + 1;
            const how = silent
              ? 'the catch does nothing at all, so the failure reaches neither the reader ' +
                'nor the console — a value that failed to load looks exactly like a value ' +
                'that was never set'
              : 'the catch only writes to the console, so the reader sees an empty list ' +
                'and no word about the failure';
            problems.push(
              `${relative}:${line} — a failed request is swallowed into ${silent ? 'nothing' : 'the console'}: ` +
                `${how}. Say it — message.error(describeError(e, …)), a StateBlock, or an Alert`,
            );
          }
        }
      }
    }
    node.forEachChild(visit);
  };
  visit(parsed);

  return problems;
}

/**
 * 整个前端里的问题。
 *
 * @param {{srcDir: string, repoRoot: string}} input
 * @returns {string[]}
 */
export function findSwallowedFailureProblems({ srcDir, repoRoot }) {
  const problems = [];
  for (const file of collectSourceFiles(srcDir)) {
    problems.push(...findSwallowedFailureProblemsInFile({ repoRoot, file }));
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
