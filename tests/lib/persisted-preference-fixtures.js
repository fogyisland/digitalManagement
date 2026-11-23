/**
 * 夹具：存下来的偏好，得有人去读那条规则。
 *
 * 这条规则要是在「什么形状都放行」，那它就只是一句提醒。所以下面几个
 * 夹具把几个方向都钉住：
 *
 *   - `read` —— 偏好被存了，也有人读：没有问题；
 *   - `never-read` —— 偏好被存了，没人读：一条问题；
 *   - `half-read` —— 存了两个偏好，只读了一个：一条问题；
 *   - `unrelated` —— 这个文件跟 store 无关：没有问题。
 *
 * 最后两个是这条规则存在的理由：一份写下来的、从来没人读的偏好，看起来
 * 跟一份好着的偏好在代码里一模一样。
 *
 * `unrelated` 守的是反面：一个压根没用这个 store 的文件，不该替这个偏好
 * 背锅。「没读」和「没用过」是两回事。
 *
 * 而且夹具逐条点名**该说的是哪一句**。只数条数的话，一条把所有问题都
 * 说成同一句话的规则也能蒙混过关。
 */

import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { findPersistedPreferenceProblemsInFile } from './persisted-preference.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const FIXTURE_ROOT = path.join(__dirname, '..', 'fixtures', 'persisted-preference');
const REPO_ROOT = path.join(__dirname, '..', '..');

/**
 * 一个夹具一个条目：它应该报几条问题，每一条该说的是哪句话，以及为什么。
 */
export const PERSISTED_PREFERENCE_CASES = [
  {
    name: 'read',
    expected: [],
    why: 'the preference is stored and something reads it back',
  },
  {
    name: 'never-read',
    expected: ['is stored but never read'],
    why: 'the preference is written down and nobody ever looks at it',
  },
  {
    name: 'half-read',
    expected: ['"theme" is stored but never read'],
    why: 'one of the two preferences is dead',
  },
  {
    name: 'unrelated',
    expected: [],
    why: 'the file never touches the store, so it cannot be a reader of it',
  },
];

/**
 * 跑一遍夹具，把行为不对的那些说出来。
 *
 * @returns {string[]} one line per mismatch, empty when the rule holds
 */
export function findPersistedPreferenceFixtureProblems() {
  const problems = [];
  for (const testCase of PERSISTED_PREFERENCE_CASES) {
    const file = path.join(FIXTURE_ROOT, testCase.name, 'Reader.tsx');
    const found = findPersistedPreferenceProblemsInFile({
      repoRoot: REPO_ROOT,
      file,
      storeName: 'useAppStore',
      persisted: testCase.name === 'half-read' ? ['sidebarCollapsed', 'theme'] : ['sidebarCollapsed'],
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
  }
  return problems;
}
