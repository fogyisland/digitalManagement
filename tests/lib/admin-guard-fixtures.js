/**
 * 夹具：管理员守卫那一条规则。
 *
 * 这条规则要是在「什么形状都放行」，那它就只是一句提醒。所以下面三个夹具
 * 把三个方向都钉住：
 *
 *   - `both-roles` —— 两种管理员都认：没有问题；
 *   - `platform-only` —— 只问平台管理员：没有问题——平台层的事归平台层管；
 *   - `tenant-admin-only` —— 只认租户管理员：一条问题。
 *
 * 而且夹具逐条点名**该说的是哪一句**。只数条数的话，一条把所有问题都说成
 * 同一句话的规则也能蒙混过关。
 *
 * 没有 `tenant-admin-only` 的话，一条再也不报错的规则看起来和一条正常的规则
 * 一模一样。
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { findAdminGuardProblemsInFile } from './admin-guard.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const FIXTURE_ROOT = path.join(__dirname, '..', 'fixtures', 'admin-guard');

/**
 * 一个夹具一个条目：它应该报几条问题，每一条该说的是哪句话，以及为什么。
 */
export const ADMIN_GUARD_CASES = [
  {
    name: 'both-roles',
    expected: [],
    why: 'the guard admits the tenant administrator and the platform administrator alike',
  },
  {
    name: 'platform-only',
    expected: [],
    why: 'the page belongs to the platform layer, so asking about superadmin alone is right',
  },
  {
    name: 'tenant-admin-only',
    expected: ['turns the platform administrator away'],
    why: 'the guard admits the tenant administrator but turns the platform administrator away',
  },
];

/**
 * 跑一遍夹具，把行为不对的那些说出来。
 *
 * @returns {string[]} one line per mismatch, empty when the rule holds
 */
export function findAdminGuardFixtureProblems() {
  const problems = [];
  for (const testCase of ADMIN_GUARD_CASES) {
    const file = path.join(FIXTURE_ROOT, testCase.name, 'page.tsx');
    const found = findAdminGuardProblemsInFile({ file, source: readFile(file) });

    if (found.length !== testCase.expected.length) {
      problems.push(
        `${testCase.name} — expected ${testCase.expected.length} problem(s) because ${testCase.why}, ` +
          `got ${found.length}`,
      );
      continue;
    }

    for (const expected of testCase.expected) {
      if (!found.some((line) => line.includes(expected))) {
        problems.push(
          `${testCase.name} — expected a problem saying "${expected}", got: ` +
            found.join(' | '),
        );
      }
    }
  }
  return problems;
}

/**
 * Read a fixture file.
 *
 * @param {string} file
 * @returns {string}
 */
function readFile(file) {
  return fs.readFileSync(file, 'utf8');
}
