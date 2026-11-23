/**
 * 夹具：回收站够得着那条规则。
 *
 * 这条规则要是在「什么形状都放行」，那它就只是一句提醒。所以下面两个夹具
 * 把两个方向都钉住：
 *
 *   - `good` —— 页面既问得到回收站，也恢复得了：没有问题；
 *   - `bad`  —— 两样都缺：两条问题。
 *
 * 而且夹具逐条点名**该说的是哪一句**。只数条数的话，一条把所有问题都说成
 * 同一句话的规则也能蒙混过关。
 *
 * 没有 `bad` 的话，一条再也不报错的规则看起来和一条正常的规则一模一样。
 */

import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { findRecycleBinProblemsInFile } from './recycle-bin.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const FIXTURE_ROOT = path.join(__dirname, '..', 'fixtures', 'recycle-bin');
const REPO_ROOT = path.join(__dirname, '..', '..');

/**
 * 一个夹具一个条目：它应该报几条问题，每一条该说的是哪句话，以及为什么。
 */
export const RECYCLE_BIN_CASES = [
  {
    name: 'good',
    expected: [],
    why: 'the page can reach the recycle bin, can restore an asset and can empty the bin',
  },
  {
    name: 'bad',
    expected: [
      'cannot reach the recycle bin',
      'cannot bring an asset back',
      'cannot empty the recycle bin',
    ],
    why: 'the page promises a restore it cannot perform',
  },
];

/**
 * 跑一遍夹具，把行为不对的那些说出来。
 *
 * @returns {string[]} one line per mismatch, empty when the rule holds
 */
export function findRecycleBinFixtureProblems() {
  const problems = [];
  for (const testCase of RECYCLE_BIN_CASES) {
    const file = path.join(FIXTURE_ROOT, testCase.name, 'page.tsx');
    const found = findRecycleBinProblemsInFile({ repoRoot: REPO_ROOT, file });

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
  }
  return problems;
}
