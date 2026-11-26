/**
 * 夹具：一个声明了取值范围的过滤器，得把每一个取值都接住——这条规则要真的咬人。
 *
 * 一条再也不报错的规则，看起来和一条正常的规则一模一样。所以下面几个夹具把
 * 两个方向都钉住：
 *
 *   - `good` —— 每一个取值都有分支：没有问题；
 *   - `missing-case` —— 少了一个分支：一条问题；
 *   - `unread` —— 参数根本没人读：一条问题；
 *   - `unknown-filter` —— 文档没说的取值不算问题：没有问题。
 *
 * 而且夹具逐条点名**该说的是哪一句**。
 *
 * `missing-case` 那个夹具用的正是真事：调用日志的 `status_class` 少了
 * `3xx` 分支，于是 `status_class=3xx` 返回了**所有请求**。
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { findFilterEnumProblems } from './filter-enum.js';

/**
 * 一个夹具一个条目：它应该报几条问题，每一条该说的是哪一句话，以及为什么。
 */
export const FILTER_ENUM_CASES = [
  {
    name: 'good',
    expected: [],
    why: 'every value the document promises has a branch in the handler',
  },
  {
    name: 'missing-case',
    expected: ['["3xx"] is never handled'],
    why: "the '3xx' class had no branch, so it fell through to 'no filter'",
  },
  {
    name: 'unread',
    expected: ['nothing reads it'],
    why: 'the parameter is declared but the handler never looks at it',
  },
  {
    name: 'unknown-filter',
    expected: [],
    why: 'a value the backend handles but the document does not offer is not this rule’s business',
  },
  {
    name: 'commented-out',
    expected: ['["3xx"] is never handled'],
    why: 'the branch was deleted but the comment that explained it still names the value',
  },
  {
    name: 'undeclared-value',
    expected: ['["failed"] is unreachable'],
    why: "the server accepts 'failed' but the document never offers it",
  },
  {
    name: 'same-name',
    expected: [],
    why: 'a parameter named `status` on one route is not the `status` of another route',
  },
];

/**
 * 规格文件那一半。
 *
 * @param {string} name
 * @returns {string}
 */
function specSource(name) {
  if (name === 'same-name') {
    // The account directory filters by whether an account is switched off.
    // The asset library filters by how far a job got. Both parameters are
    // called `status` — and they are not the same parameter.
    return `openapi: 3.0.3
info:
  title: Fixture
  version: '1.0'
paths:
  /api/v1/platform/accounts:
    get:
      summary: the account directory
      parameters:
        - name: status
          in: query
          schema:
            type: string
            enum: ['active', 'disabled']
      responses:
        '200':
          description: ok
`;
  }
  if (name === 'undeclared-value') {
    // The server accepts four statuses; the document only offers three.
    // A caller written to the document can never ask for the fourth.
    return `openapi: 3.0.3
info:
  title: Fixture
  version: '1.0'
paths:
  /api/v1/assets:
    get:
      summary: the asset list
      parameters:
        - name: status
          in: query
          schema:
            type: string
            enum: ['ready', 'processing', 'deleted']
      responses:
        '200':
          description: ok
`;
  }
  if (name === 'unread') {
    // The parameter is declared with its values, but the handler below
    // never mentions it — so the declaration is decoration.
    return `openapi: 3.0.3
info:
  title: Fixture
  version: '1.0'
paths:
  /api/v1/platform/requests:
    get:
      summary: the traffic log
      parameters:
        - name: status_class
          in: query
          schema:
            type: string
            enum: ['2xx', '3xx', '4xx', '5xx']
      responses:
        '200':
          description: ok
`;
  }
  return `openapi: 3.0.3
info:
  title: Fixture
  version: '1.0'
paths:
  /api/v1/platform/requests:
    get:
      summary: the traffic log
      parameters:
        - name: status_class
          in: query
          schema:
            type: string
            enum: ['2xx', '3xx', '4xx', '5xx']
      responses:
        '200':
          description: ok
`;
}

/**
 * 处理代码那一半。
 *
 * @param {string} name
 * @returns {string}
 */
function handlerSource(name) {
  if (name === 'same-name') {
    // The account directory's `status`: active or disabled. It is handled
    // inline, with no vocabulary constant — which is the point.
    return `'use strict';

function listAccounts(db, options = {}) {
  const status = String(options.status || '').trim();
  const activeValue = status === 'active' ? 1 : status === 'disabled' ? 0 : -1;
  return db.prepare('SELECT * FROM users WHERE (? = -1 OR is_active = ?)').all(activeValue, activeValue);
}

module.exports = { listAccounts };
`;
  }
  if (name === 'undeclared-value') {
    // The vocabulary the server keeps: four statuses. The document above
    // offers three of them.
    return `'use strict';

const ASSET_STATUSES = ['ready', 'processing', 'failed', 'deleted'];

function listAssets(db, query = {}) {
  if (query.status && !ASSET_STATUSES.includes(String(query.status))) {
    throw new Error('Unsupported status: ' + query.status);
  }
  return db.prepare('SELECT * FROM assets WHERE (? = 0 OR status = ?)').all(query.status ? 1 : 0, query.status);
}

module.exports = { ASSET_STATUSES, listAssets };
`;
  }
  if (name === 'missing-case') {
    // The real defect: '3xx' is missing, so it lands in the default branch,
    // and the default branch means "no filter".
    return `'use strict';

function statusRange(statusClass) {
  switch (String(statusClass || '').trim()) {
    case '2xx':
      return { min: 200, max: 299 };
    case '4xx':
      return { min: 400, max: 499 };
    case '5xx':
      return { min: 500, max: 599 };
    default:
      return { min: 0, max: 0 };
  }
}

function listRequests(db, options = {}) {
  const { min, max } = statusRange(options.statusClass);
  return db.prepare('SELECT * FROM request_logs WHERE (? = 0 OR status >= ? AND status <= ?)').all(min, min, max);
}

module.exports = { statusRange, listRequests };
`;
  }
  if (name === 'unread') {
    return `'use strict';

function listRequests(db, options = {}) {
  return db.prepare('SELECT * FROM request_logs ORDER BY id').all();
}

module.exports = { listRequests };
`;
  }
  if (name === 'commented-out') {
    // The branch was deleted, but the comment that explained why it is
    // missing still names the value. A rule that reads the raw file finds
    // `'3xx'` in that comment and concludes the value is handled.
    //
    // A comment does not handle anything. The one line that explains the
    // missing branch is exactly what makes the file look like the branch is
    // there.
    return `'use strict';

/**
 * The status range a filter names.
 *
 * The '3xx' class was missing, and a missing case fell through to "no
 * filter" — so '3xx' returned every request.
 *
 * @param {string} statusClass
 * @returns {{min: number, max: number}}
 */
function statusRange(statusClass) {
  switch (String(statusClass || '').trim()) {
    case '2xx':
      return { min: 200, max: 299 };
    case '4xx':
      return { min: 400, max: 499 };
    case '5xx':
      return { min: 500, max: 599 };
    default:
      return { min: 0, max: 0 };
  }
}

function listRequests(db, options = {}) {
  const { min, max } = statusRange(options.statusClass);
  return db.prepare('SELECT * FROM request_logs WHERE (? = 0 OR status >= ? AND status <= ?)').all(min, min, max);
}

module.exports = { statusRange, listRequests };
`;
  }
  if (name === 'unknown-filter') {
    // The handler knows one value the document does not offer. That is a
    // documentation gap in the other direction, and it is not this rule's
    // business — the rule asks whether a promised value is handled.
    return `'use strict';

function statusRange(statusClass) {
  switch (String(statusClass || '').trim()) {
    case '2xx':
      return { min: 200, max: 299 };
    case '3xx':
      return { min: 300, max: 399 };
    case '4xx':
      return { min: 400, max: 499 };
    case '5xx':
      return { min: 500, max: 599 };
    case '1xx':
      return { min: 100, max: 199 };
    default:
      return { min: 0, max: 0 };
  }
}

function listRequests(db, options = {}) {
  const { min, max } = statusRange(options.statusClass);
  return db.prepare('SELECT * FROM request_logs WHERE (? = 0 OR status >= ? AND status <= ?)').all(min, min, max);
}

module.exports = { statusRange, listRequests };
`;
  }
  return `'use strict';

function statusRange(statusClass) {
  switch (String(statusClass || '').trim()) {
    case '2xx':
      return { min: 200, max: 299 };
    case '3xx':
      return { min: 300, max: 399 };
    case '4xx':
      return { min: 400, max: 499 };
    case '5xx':
      return { min: 500, max: 599 };
    default:
      return { min: 0, max: 0 };
  }
}

function listRequests(db, options = {}) {
  const { min, max } = statusRange(options.statusClass);
  return db.prepare('SELECT * FROM request_logs WHERE (? = 0 OR status >= ? AND status <= ?)').all(min, min, max);
}

module.exports = { statusRange, listRequests };
`;
}

/**
 * 把一个夹具搭成一个小仓库。
 *
 * @param {string} name
 * @returns {string} the root of the throw-away tree
 */
function buildFixture(name) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), `dam-filter-enum-${name}-`));
  const routeDir = path.join(root, 'src', 'server', 'routes');
  fs.mkdirSync(routeDir, { recursive: true });
  fs.writeFileSync(path.join(root, 'src', 'server', 'openapi.yaml'), specSource(name), 'utf8');
  // The route file is named after the path in the document: the rule finds
  // the handler by the segments of the path.
  const routeFile = name === 'undeclared-value' ? 'assets.js' : 'platform.js';
  fs.writeFileSync(path.join(routeDir, routeFile), handlerSource(name), 'utf8');

  if (name === 'same-name') {
    // The asset library, with a `status` vocabulary of its own. The account
    // directory never touches it — but the rule used to count it anyway,
    // because the parameter's name matched.
    const libDir = path.join(root, 'src', 'server', 'lib');
    fs.mkdirSync(libDir, { recursive: true });
    fs.writeFileSync(
      path.join(libDir, 'asset-query.js'),
      `'use strict';

const ASSET_STATUSES = ['ready', 'processing', 'failed', 'deleted'];

function listAssets(db, query = {}) {
  if (query.status && !ASSET_STATUSES.includes(String(query.status))) {
    throw new Error('Unsupported status: ' + query.status);
  }
  return db.prepare('SELECT * FROM assets WHERE (? = 0 OR status = ?)').all(query.status ? 1 : 0, query.status);
}

module.exports = { ASSET_STATUSES, listAssets };
`,
      'utf8',
    );
  }

  return root;
}

/**
 * 跑一遍夹具，把行为不对的那些说出来。
 *
 * @returns {string[]} one line per mismatch, empty when the rule holds
 */
export function findFilterEnumFixtureProblems() {
  const problems = [];
  for (const testCase of FILTER_ENUM_CASES) {
    const root = buildFixture(testCase.name);
    try {
      const found = findFilterEnumProblems({
        repoRoot: root,
        specFile: path.join(root, 'src', 'server', 'openapi.yaml'),
      });

      if (found.length !== testCase.expected.length) {
        problems.push(
          `${testCase.name} — expected ${testCase.expected.length} problem(s) because ${testCase.why}, ` +
            `got ${found.length}`,
        );
        for (const line of found) problems.push(`  ${testCase.name}: ${line}`);
        continue;
      }

      testCase.expected.forEach((wanted, index) => {
        if (!found[index].includes(wanted)) {
          problems.push(
            `${testCase.name} — problem #${index + 1} should say "${wanted}", but it says: ${found[index]}`,
          );
        }
      });
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  }
  return problems;
}
