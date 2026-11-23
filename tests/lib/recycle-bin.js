/**
 * 回收站必须够得着。
 *
 * ## 为什么这条规则存在
 *
 * 删除一个资产是**软删除**：行移到回收站（`status='deleted'`），文件还在
 * 磁盘上。界面上写着「文件仍然保留，可随时从回收站恢复」——这是一句承诺。
 *
 * 承诺要算数，就得有一条**真的路**：
 *
 *   - 页面得能列出回收站里的资产（后端的过滤参数是 `status=deleted`）；
 *   - 页面得能把某个资产**恢复**回去（`POST /assets/:id/restore`）。
 *
 * 这不是理论上的担心。资产库页面（`src/client/pages/Library.tsx`）里那句
 * 「可随时从回收站恢复」存在了很久，而**整个界面里没有任何一条通往回收站
 * 的路**：没有开关，没有入口，唯一一个调 `assetsApi.restore` 的页面
 * （`src/client/pages/Assets.tsx`）根本没有挂在路由上。用户删完东西，就再也
 * 找不回来了——而界面还在说它找得回来。
 *
 * ## 这条规则怎么判
 *
 * 它读三样东西：
 *
 *   1. **后端的状态词汇**——`src/server/lib/asset-query.js` 的
 *      `ASSET_STATUSES`，回收站的那一个状态叫什么；
 *   2. **页面发出的查询**——它有没有把那个状态当作过滤条件发出去；
 *   3. **恢复那条路**——页面上有没有一个真的会调用恢复接口的入口；
 *   4. **彻底删除那条路**——回收站里的东西得能清空，不然它只会一直堆着。
 *
 * 四样都齐，这条路才存在。少一样，界面上的那句话就是假的。
 *
 * ## 为什么不能用正则
 *
 * 页面的查询是拼出来的：`buildQuery` 收集参数，`URLSearchParams` 负责
 * 编码。`status=deleted` 在源码里**不是**一个连续的字符串——它是
 * `search.set('status', 'deleted')` 这个调用。所以规则读的是语法树：
 * 有没有一个 `set('status', …)`，以及那个值是不是后端认识的那个状态。
 *
 * 至于「恢复那条路」，规则找的是**真的调用**：某个函数体里出现了
 * `assetsApi.restore(...)`。一个只在注释里提到恢复的页面不算有路。
 */

import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const ts = require('typescript');

/**
 * 回收站在后端的那个状态名。
 *
 * `deleted` 是软删除之后行所在的状态——`buildAssetWhere` 用它把回收站
 * 里的行**筛进来**，而默认视图用 `a.status != 'deleted'` 把它们藏起来。
 * 所以「回收站」这个视图的查询参数就是 `status=deleted`。
 */
const TRASH_STATUS = 'deleted';

/**
 * 恢复接口在 API 层的方法名。
 *
 * 页面必须通过 `assetsApi.restore` 走——那是唯一知道 URL 和动词的地方。
 * 直接 `apiPost('/assets/:id/restore')` 会绕过 `AssetListParams` 的类型，
 * 也让这条规则看不见。
 */
const RESTORE_METHOD = 'restore';

/**
 * 彻底删除在 API 层的方法名。
 *
 * `assetsApi.remove(id, true)` —— 第二个参数是 `permanent`。规则找的是
 * **带了这个参数**的调用：不带 `true` 的是移进回收站，不是彻底删除。
 */
const PURGE_METHOD = 'remove';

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
 * 后端认识的状态词汇。
 *
 * 它从后端自己的源码里读出来，不在这里另抄一份——抄一份的话，后端改了
 * 状态名，这条规则会继续拿着一份过期的词汇说「没问题」。
 *
 * @param {string} repoRoot
 * @returns {string[]} the status names, empty when the file cannot be read
 */
export function readBackendAssetStatuses(repoRoot) {
  const file = path.join(repoRoot, 'src', 'server', 'lib', 'asset-query.js');
  const source = fs.readFileSync(file, 'utf8');
  const match = /ASSET_STATUSES\s*=\s*\[([^\]]*)\]/.exec(source);
  if (match === null) return [];
  return match[1]
    .split(',')
    .map((entry) => entry.trim().replace(/^['"]|['"]$/g, ''))
    .filter((entry) => entry.length > 0);
}

/**
 * 页面发出的查询里，有没有把某个状态当作过滤条件。
 *
 * 找的是 `search.set('status', …)` 这种调用——`URLSearchParams` 的
 * `set`/`append` 都算——然后看它的值是不是一个字面量。
 *
 * @param {import('typescript').SourceFile} parsed
 * @returns {Array<{line: number, value: string|null}>}
 */
export function findStatusFilters(parsed) {
  const found = [];
  const visit = (node) => {
    if (
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      (node.expression.name.text === 'set' || node.expression.name.text === 'append')
    ) {
      const owner = node.expression.expression;
      const ownerName = ts.isIdentifier(owner) ? owner.text : '';
      const [keyArgument, valueArgument] = node.arguments;
      if (ownerName.toLowerCase().includes('search') && keyArgument) {
        const key = ts.isStringLiteral(keyArgument) ? keyArgument.text : null;
        if (key === 'status') {
          let value = null;
          if (valueArgument && ts.isStringLiteral(valueArgument)) {
            value = valueArgument.text;
          }
          found.push({
            line: parsed.getLineAndCharacterOfPosition(node.getStart()).line + 1,
            value,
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
 * 页面有没有真的会恢复资产的入口。
 *
 * 找的是一个 `assetsApi.restore(...)` 的调用——不管它在哪个函数里。
 * 注释里的「恢复」不算：这条路得是**真的能走**的。
 *
 * @param {import('typescript').SourceFile} parsed
 * @returns {Array<{line: number}>}
 */
export function findRestoreCalls(parsed) {
  const found = [];
  const visit = (node) => {
    if (
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      node.expression.name.text === RESTORE_METHOD
    ) {
      const owner = node.expression.expression;
      // `assetsApi.restore(...)` —— 属性访问的根是 `assetsApi`。
      const ownerName = ts.isIdentifier(owner) ? owner.text : '';
      if (ownerName === 'assetsApi') {
        found.push({ line: parsed.getLineAndCharacterOfPosition(node.getStart()).line + 1 });
      }
    }
    node.forEachChild(visit);
  };
  visit(parsed);
  return found;
}

/**
 * 页面有没有真的会**彻底删除**资产的入口。
 *
 * 找的是 `assetsApi.remove(id, true)` —— 第二个参数必须是 `true`。
 * `assetsApi.remove(id)` 是移进回收站，不算数：那样的话回收站里的东西
 * 永远清不空。
 *
 * @param {import('typescript').SourceFile} parsed
 * @returns {Array<{line: number}>}
 */
export function findPurgeCalls(parsed) {
  const found = [];
  const visit = (node) => {
    if (
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      node.expression.name.text === PURGE_METHOD
    ) {
      const owner = node.expression.expression;
      const ownerName = ts.isIdentifier(owner) ? owner.text : '';
      if (ownerName !== 'assetsApi') return;
      // 第二个参数必须是 `true` —— 那才是「彻底删除」。
      const permanent = node.arguments[1];
      if (permanent && permanent.kind === ts.SyntaxKind.TrueKeyword) {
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
 * @param {{repoRoot: string, file: string, statuses?: string[]}} input
 * @returns {string[]}
 */
export function findRecycleBinProblemsInFile({ repoRoot, file, statuses }) {
  const problems = [];
  const relative = path.relative(repoRoot, file).split(path.sep).join('/');

  let parsed;
  try {
    parsed = parseFile(file);
  } catch (error) {
    return [`${relative} could not be parsed: ${error instanceof Error ? error.message : error}`];
  }

  const known = statuses ?? readBackendAssetStatuses(repoRoot);
  if (!known.includes(TRASH_STATUS)) {
    return [
      `${relative} — the backend no longer knows a "${TRASH_STATUS}" status ` +
        `(${known.join(', ') || 'none'}), so the recycle bin has no vocabulary to ask for`,
    ];
  }

  const filters = findStatusFilters(parsed);
  const trashFilter = filters.find((entry) => entry.value === TRASH_STATUS);

  if (!trashFilter) {
    problems.push(
      `${relative} — the page cannot reach the recycle bin: it never sends ` +
        `status=${TRASH_STATUS}, so the deleted assets it promises to show are not in the ` +
        'result set. The list has to ask for them by that status',
    );
  }

  const restores = findRestoreCalls(parsed);
  if (restores.length === 0) {
    problems.push(
      `${relative} — the page cannot bring an asset back: it never calls ` +
        `assetsApi.${RESTORE_METHOD}(), so the promise that a deleted asset can be restored ` +
        'is one the interface cannot keep',
    );
  }

  const purges = findPurgeCalls(parsed);
  if (purges.length === 0) {
    problems.push(
      `${relative} — the page cannot empty the recycle bin: it never calls ` +
        `assetsApi.${PURGE_METHOD}(id, true), so a trashed asset can be brought back but ` +
        'never erased for good — the bin only ever fills up',
    );
  }

  return problems;
}

/**
 * 整个前端里的问题。
 *
 * @param {{repoRoot: string, file: string, statuses?: string[]}} input
 * @returns {string[]}
 */
export function findRecycleBinProblems({ repoRoot, file, statuses }) {
  return findRecycleBinProblemsInFile({ repoRoot, file, statuses });
}
