/**
 * 夹具：筛选条件要真的送到后端去——这条规则要真的咬人。
 *
 * 一条再也不报错的规则，看起来和一条正常的规则一模一样。所以下面几个夹具把
 * 两个方向都钉住：
 *
 *   - `good` —— 页面把两个筛选条件都发出去了：没有问题；
 *   - `no-role` —— 少了一个筛选条件：一条问题；
 *   - `no-status` —— 少了一个筛选条件：一条问题；
 *   - `backend-blind` —— 后端不认这个条件：一条问题。
 *
 * 而且夹具逐条点名**该说的是哪一句**。
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { findUserFilterProblems } from './user-filter.js';

/**
 * 一个夹具一个条目：它应该报几条问题，每一条该说的是哪一句话，以及为什么。
 */
export const USER_FILTER_CASES = [
  {
    name: 'good',
    expected: [],
    why: 'the page sends both filters the backend accepts',
  },
  {
    name: 'no-role',
    expected: ['never sends the `role` filter'],
    why: 'the role filter is one the page never sends',
  },
  {
    name: 'no-status',
    expected: ['never sends the `status` filter'],
    why: 'the status filter is one the page never sends',
  },
  {
    name: 'backend-blind',
    expected: ['the backend does not filter by `status`'],
    why: 'the backend accepts a filter it never applies',
  },
];

/**
 * 后端那一半。
 *
 * @param {string} name
 * @returns {string}
 */
function backendSource(name) {
  if (name === 'backend-blind') {
    return `
router.get('/users', requireAdmin, asyncHandler(async (req, res) => {
  const where = [];
  const keyword = String(req.query.keyword || '').trim();
  if (keyword) {
    where.push('(username LIKE ?)');
  }
  if (req.query.role) {
    where.push('role = ?');
  }
  const status = String(req.query.status || '');
  if (status === 'active') {
    // The status is read but never applied — the filter is dead.
  }
  return res.json({ items: [] });
}));
`;
  }
  return `
router.get('/users', requireAdmin, asyncHandler(async (req, res) => {
  const where = [];
  const keyword = String(req.query.keyword || '').trim();
  if (keyword) {
    where.push('(username LIKE ?)');
  }
  if (req.query.role) {
    where.push('role = ?');
  }
  const status = String(req.query.status || '');
  if (status === 'active') {
    where.push('is_active = 1');
  }
  return res.json({ items: [] });
}));
`;
}

/**
 * 页面那一半。
 *
 * @param {string} name
 * @returns {string}
 */
function pageSource(name) {
  if (name === 'no-role') {
    return `
export default function Users(): JSX.Element {
  const load = async (kw: string): Promise<void> => {
    const r = await usersApi.list({
      keyword: kw || undefined,
      status: 'active',
      page: 1,
    });
    void r;
  };
  return <div />;
}
`;
  }
  if (name === 'no-status') {
    return `
export default function Users(): JSX.Element {
  const load = async (kw: string): Promise<void> => {
    const r = await usersApi.list({
      keyword: kw || undefined,
      role: 'editor',
      page: 1,
    });
    void r;
  };
  return <div />;
}
`;
  }
  return `
export default function Users(): JSX.Element {
  const load = async (kw: string): Promise<void> => {
    const r = await usersApi.list({
      keyword: kw || undefined,
      role: 'editor',
      status: 'active',
      page: 1,
    });
    void r;
  };
  return <div />;
}
`;
}

/**
 * 把一个夹具搭成一个小仓库。
 *
 * @param {string} name
 * @returns {string} the root of the throw-away tree
 */
function buildFixture(name) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), `dam-user-filter-${name}-`));
  const routeDir = path.join(root, 'src', 'server', 'routes');
  const pageDir = path.join(root, 'src', 'client', 'pages');
  fs.mkdirSync(routeDir, { recursive: true });
  fs.mkdirSync(pageDir, { recursive: true });
  fs.writeFileSync(path.join(routeDir, 'users.js'), backendSource(name), 'utf8');
  fs.writeFileSync(path.join(pageDir, 'Users.tsx'), pageSource(name), 'utf8');
  return root;
}

/**
 * 跑一遍夹具，把行为不对的那些说出来。
 *
 * @returns {string[]} one line per mismatch, empty when the rule holds
 */
export function findUserFilterFixtureProblems() {
  const problems = [];
  for (const testCase of USER_FILTER_CASES) {
    const root = buildFixture(testCase.name);
    try {
      const found = findUserFilterProblems({ repoRoot: root });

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
