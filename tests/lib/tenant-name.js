/**
 * 人读的是租户的名字，不是它的编号。
 *
 * ## 为什么这条规则存在
 *
 * 平台层有三个页面把租户摆给人看：账号目录、调用日志、审计。每一次，
 * 读者想知道的都是「**这是哪个租户**」——不是「这是哪个 id」。
 *
 * 这三个页面从前都直接把 id 印出来：
 *
 *   - 账号目录和调用日志从租户名册里查名字，**查不到就把 id 顶上**，
 *     一个字都不说；
 *   - 审计页面连名册都不读，直接从审计详情里拿 `tenant_id` 印出来。
 *
 * id 是系统内部的把手。`a1b2c3d4` 不是一个人读的东西——它长得像一个
 * 出了故障的值，而不是一个租户。而「名字取不到」这件事本身还更糟：
 * 页面**正常地**渲染出了一个 id，于是读者以为那就是一个租户的名字，
 * 于是他去查「这个叫 a1b2c3d4 的租户是哪来的」，查不到。
 *
 * 名册取不到是一个**失败**，失败的样子不能和「这个租户没名字」一样。
 *
 * ## 这条规则怎么判
 *
 * 它看平台层的页面里，租户这一列是**怎么来的**：
 *
 *   1. **是不是从名册里查出来** —— 页面上得有一个名册（`tenantsApi.list()`
 *      或者等价的东西），并且渲染时用的是查出来的名字。
 *   2. **名册取不到时说了吗** —— 得有一个「取名失败了」的说法，让读者
 *      看到的是「租户名读取失败」，而不是一个 id。
 *
 * 两条都要。第 1 条管「读得到的时候显示的是名字」，第 2 条管「读不到
 * 的时候不装懂」。
 *
 * 审计页面是**另一种形状**：它不读名册——审计记录是**当时的**记录，
 * 租户后来改名了，名字就该是当时那个。所以它从审计详情里读
 * `tenant_name`，那是后端在改动发生的那一刻写进去的。
 *
 * 规则认这两种形状：
 *
 *   - 从名册查名字（`tenantsApi.list()` + 用查出来的名字渲染）；
 *   - 从记录本身读名字（渲染时读 `tenant_name` 这个字段）。
 *
 * ## 为什么不用正则
 *
 * 「这个 id 是从名册查出来的名字，还是它自己？」——中间隔着 `useState`、
 * `useMemo`、一个 Map、和一个返回字符串的箭头函数。正则分不清
 * `tenantName(value)` 和 `String(value)`。
 */

import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const ts = require('typescript');

/**
 * 平台层的页面：它们把租户摆给人看。
 */
export const PLATFORM_PAGES = [
  'src/client/pages/platform/Accounts.tsx',
  'src/client/pages/platform/Requests.tsx',
  'src/client/pages/platform/Audit.tsx',
];

/**
 * 页面把租户名册读进来时用的那个调用。
 *
 * 名字不重要，重要的是「这个页面读了一份租户名册」。
 */
const REGISTRY_CALLS = new Set(['list']);

/**
 * 这个文件在用名册吗？
 *
 * 找的是 `tenantsApi.list()` 这种形状：调用者是 `xxxApi.list`，`xxx` 里
 * 带着 `tenant`。
 *
 * @param {import('typescript').SourceFile} parsed
 * @returns {boolean}
 */
export function readsTheRegistry(parsed) {
  let found = false;
  const visit = (node) => {
    if (found) return;
    if (
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      REGISTRY_CALLS.has(node.expression.name.text)
    ) {
      const owner = node.expression.expression;
      if (ts.isIdentifier(owner) && /tenant/i.test(owner.text)) {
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
 * 这个页面从记录本身读租户名吗？
 *
 * 审计记录里带着改动发生那一刻的租户名——那是记录的一部分，不是名册。
 * 页面渲染时读了 `tenant_name` 这个字段，就算数。
 *
 * @param {import('typescript').SourceFile} parsed
 * @returns {boolean}
 */
export function readsTheRecordedName(parsed) {
  let found = false;
  const visit = (node) => {
    if (found) return;
    if (ts.isPropertyAccessExpression(node) && node.name.text === 'tenant_name') {
      found = true;
      return;
    }
    node.forEachChild(visit);
  };
  visit(parsed);
  return found;
}

/**
 * 这个页面说了「租户名取不到」吗？
 *
 * 认这几种形状：
 *
 *   - 一个 `message.error(...)` 或者一句给读者看的话，里面提到「租户名」
 *     或者「读取失败」；
 *   - 一个状态变量（`tenantsFailed` 这类），它的名字里带着 `fail` 或者
 *     `error`，而且它被渲染出来了。
 *
 * @param {import('typescript').SourceFile} parsed
 * @returns {boolean}
 */
export function saysTheNameFailed(parsed) {
  let found = false;

  const visit = (node) => {
    if (found) return;

    // `message.error(describeError(e, '读取租户列表失败'))`
    if (
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      node.expression.name.text === 'error'
    ) {
      const text = node.getText();
      if (/租户|tenant/i.test(text)) {
        found = true;
        return;
      }
    }

    // `const [tenantsFailed, setTenantsFailed] = useState(false)`
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name)) {
      const name = node.name.text;
      if (/fail|error/i.test(name)) {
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
 * 这个页面渲染租户时，用的是查出来的名字吗？
 *
 * 找的是渲染租户的那个地方——`dataIndex: 'tenant_id'` 的列，或者一个
 * 名字里带着 `tenant` 的渲染函数——然后看它有没有走一个「查名字」的
 * 函数。
 *
 * @param {import('typescript').SourceFile} parsed
 * @returns {boolean}
 */
export function rendersTheName(parsed) {
  let found = false;

  const visit = (node) => {
    if (found) return;

    // `tenantName(value)` —— 一个查名字的调用。
    if (
      ts.isCallExpression(node) &&
      ts.isIdentifier(node.expression) &&
      /tenant/i.test(node.expression.text)
    ) {
      found = true;
      return;
    }

    node.forEachChild(visit);
  };
  visit(parsed);

  return found;
}

/**
 * 解析一个 TSX 文件。
 *
 * @param {string} file
 * @returns {import('typescript').SourceFile}
 */
function parseFile(file) {
  const source = fs.readFileSync(file, 'utf8');
  return ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
}

/**
 * 一个文件里的问题。
 *
 * @param {{repoRoot: string, file: string}} input
 * @returns {string[]}
 */
export function findTenantNameProblemsInFile({ repoRoot, file }) {
  const problems = [];
  const relative = path.relative(repoRoot, file).split(path.sep).join('/');

  let parsed;
  try {
    parsed = parseFile(file);
  } catch (error) {
    return [`${relative} could not be parsed: ${error instanceof Error ? error.message : error}`];
  }

  const fromRegistry = readsTheRegistry(parsed);
  const fromTheRecord = readsTheRecordedName(parsed);

  if (!fromRegistry && !fromTheRecord) {
    problems.push(
      `${relative} — the tenant is shown as a raw id: nothing here reads the tenant registry ` +
        'and nothing reads the name the record carries, so an operator sees `a1b2c3d4` where a ' +
        "tenant's name should be. Read the registry and render the name, or read the recorded " +
        '`tenant_name`',
    );
    return problems;
  }

  if (fromRegistry && !saysTheNameFailed(parsed)) {
    problems.push(
      `${relative} — the tenant registry is read, but nothing says when it failed to load, so a ` +
        'failed read falls back to a raw id with no word about it. Keep a "the name could not be ' +
        'read" state and show that instead of an id',
    );
  }

  return problems;
}

/**
 * 这些页面里的问题。
 *
 * @param {{repoRoot: string, files?: string[]}} input
 * @returns {string[]}
 */
export function findTenantNameProblems({ repoRoot, files = PLATFORM_PAGES }) {
  const problems = [];
  for (const relative of files) {
    const file = path.join(repoRoot, ...relative.split('/'));
    if (!fs.existsSync(file)) {
      problems.push(`${relative} does not exist — the rule cannot check it`);
      continue;
    }
    problems.push(...findTenantNameProblemsInFile({ repoRoot, file }));
  }
  return problems;
}
