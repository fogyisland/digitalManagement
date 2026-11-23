/**
 * 夹具：没人接住的失败那条规则。
 *
 * 这条规则要是在「什么形状都放行」，那它就只是一句提醒，不是护栏。所以下面
 * 两个夹具把两个方向都钉住：
 *
 *   - `good` —— 每个 await 的失败都有人接住：没有问题；
 *   - `bad`  —— 六种漏法，正好六条问题。
 *
 * 而且夹具不只数**条数**，还逐条点名**该说的是哪一句**。只数条数的话，一条
 * 把所有问题都说成同一句话的规则也能蒙混过关。
 *
 * 没有 `bad` 的话，一条再也不报错的规则看起来和一条正常的规则一模一样。
 */

import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { findUnhandledRejectionProblemsInFile } from './unhandled-rejection.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const FIXTURE_ROOT = path.join(__dirname, '..', 'fixtures', 'unhandled-rejection');
const REPO_ROOT = path.join(__dirname, '..', '..');

/**
 * 一个夹具一个条目：它应该报几条问题，每一条该说的是哪句话，以及为什么。
 */
export const UNHANDLED_REJECTION_CASES = [
  {
    name: 'good',
    expected: [],
    why: 'every awaited failure has somebody catching it',
  },
  {
    name: 'bad',
    expected: [
      // 组件里的局部函数，await 之后什么也不做
      'this await has nothing to catch its failure',
      // try/finally 没有 catch
      'this await has nothing to catch its failure',
      // 嵌套函数的 await，外层的 try 接不住
      'this await has nothing to catch its failure',
      // .then() 链尾没有 .catch()
      'this await has nothing to catch its failure',
      // catch 块里又 await 了一个会拒绝的东西
      'this await has nothing to catch its failure',
    ],
    why: 'the rejection reaches the event loop in five different shapes',
  },
];

/**
 * 跑一遍夹具，把行为不对的那些说出来。
 *
 * @returns {string[]} one line per mismatch, empty when the rule holds
 */
export function findUnhandledRejectionFixtureProblems() {
  const problems = [];
  for (const testCase of UNHANDLED_REJECTION_CASES) {
    const file = path.join(FIXTURE_ROOT, testCase.name, 'page.tsx');
    const found = findUnhandledRejectionProblemsInFile({ repoRoot: REPO_ROOT, file });

    if (found.length !== testCase.expected.length) {
      problems.push(
        `${testCase.name} — expected ${testCase.expected.length} problem(s) because ${testCase.why}, ` +
          `got ${found.length}`,
      );
      for (const line of found) problems.push(`  ${testCase.name}: ${line}`);
      continue;
    }

    // 条数对了还不够——每一条都得是**对的那一条**。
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
