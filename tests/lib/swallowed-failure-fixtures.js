/**
 * 夹具：失败只写进控制台那条规则。
 *
 * 这条规则要是在「什么形状都放行」，那它就只是一句提醒。所以下面三个夹具
 * 把三个方向都钉住：
 *
 *   - `good` —— 失败被 `message.error` 说出来：没有问题；
 *   - `said` —— 失败被存下来、交给 `StateBlock` 渲染：没有问题；
 *   - `bad` —— 失败只写进控制台：一条问题。
 *
 * 而且夹具逐条点名**该说的是哪一句**。只数条数的话，一条把所有问题都说成
 * 同一句话的规则也能蒙混过关。
 */

import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { findSwallowedFailureProblemsInFile } from './swallowed-failure.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const FIXTURE_ROOT = path.join(__dirname, '..', 'fixtures', 'swallowed-failure');
const REPO_ROOT = path.join(__dirname, '..', '..');

/**
 * 一个夹具一个条目：它应该报几条问题，每一条该说的是哪句话，以及为什么。
 */
export const SWALLOWED_FAILURE_CASES = [
  {
    name: 'good',
    expected: [],
    why: 'the failure is said out loud with message.error, so the reader is told',
  },
  {
    name: 'said',
    expected: [],
    why: 'the failure is kept and rendered by a StateBlock',
  },
  {
    name: 'exempt',
    expected: [],
    why: 'the failure is deliberately not said, and the exemption names the reason',
  },
  {
    name: 'bare-exempt',
    expected: ['swallowed into the console'],
    why: 'an exemption that names no reason is not an exemption — it is the problem, hidden',
  },
  {
    name: 'bad',
    expected: ['swallowed into the console'],
    why: 'the failed request looks exactly like an empty one',
  },
  {
    name: 'silent',
    expected: ['swallowed into nothing'],
    why: 'the catch does nothing at all — not even the console gets the failure',
  },
  {
    name: 'silent-exempt',
    expected: [],
    why: 'the failure is deliberately dropped, and the exemption names the reason',
  },
];

/**
 * 跑一遍夹具，把行为不对的那些说出来。
 *
 * @returns {string[]} one line per mismatch, empty when the rule holds
 */
export function findSwallowedFailureFixtureProblems() {
  const problems = [];
  for (const testCase of SWALLOWED_FAILURE_CASES) {
    const file = path.join(FIXTURE_ROOT, testCase.name, 'page.tsx');
    const found = findSwallowedFailureProblemsInFile({ repoRoot: REPO_ROOT, file });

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
