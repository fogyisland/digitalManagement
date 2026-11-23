/**
 * 夹具：一个写着总数的列表，得让人翻到最后一页那条规则。
 *
 * 这条规则要是在「什么形状都放行」，那它就只是一句提醒。所以下面几个
 * 夹具把几个方向都钉住：
 *
 *   - `good` —— 偏移量跟着页码走，表格上有翻页器：没有问题；
 *   - `no-offset` —— 列表接口调了，却不带 `offset`：一条问题；
 *   - `pinned-offset` —— `offset` 写死成 0：一条问题（永远停在第一页）；
 *   - `no-pager` —— 偏移量对了，表格上没有翻页器：一条问题；
 *   - `unrelated` —— 页面不列分页列表：没有问题。
 *
 * 最后那一个是这条规则存在的理由：一条对**每一个**页面都报错��规则，
 * 只会在某天被人整个关掉。
 *
 * 而且夹具逐条点名**该说的是哪一句**。只数条数的话，一条把所有问题都
 * 说成同一句话的规则也能蒙混过关。
 */

import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { findPagedListProblemsInFile } from './paged-list.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const FIXTURE_ROOT = path.join(__dirname, '..', 'fixtures', 'paged-list');
const REPO_ROOT = path.join(__dirname, '..', '..');

/**
 * 一个夹具一个条目：它应该报几条问题，每一条该说的是哪句话，以及为什么。
 */
export const PAGED_LIST_CASES = [
  {
    name: 'good',
    expected: [],
    why: 'the offset follows the page and the table has a pager',
  },
  {
    name: 'no-offset',
    expected: ['never says where to start'],
    why: 'the page asks for the first window every time',
  },
  {
    name: 'pinned-offset',
    expected: ['the offset is pinned to 0'],
    why: 'the offset is hard-coded, so there is no second page',
  },
  {
    name: 'no-pager',
    expected: ['there is no pager'],
    why: 'the reader sees the first window and no way to ask for the next',
  },
  {
    name: 'unrelated',
    expected: [],
    why: 'the page does not list a paged collection, so the rule has nothing to say',
  },
  {
    name: 'hook-good',
    expected: [],
    why: 'the page reads the paged trail through the hook, and the offset follows the page',
  },
  {
    name: 'hook-pinned',
    expected: ['the offset is pinned to 0'],
    why: 'the offset in the URL is hard-coded, so there is no second page',
  },
];

/**
 * 跑一遍夹具，把行为不对的那些说出来。
 *
 * @returns {string[]} one line per mismatch, empty when the rule holds
 */
export function findPagedListFixtureProblems() {
  const problems = [];
  for (const testCase of PAGED_LIST_CASES) {
    const file = path.join(FIXTURE_ROOT, testCase.name, 'Page.tsx');
    const found = findPagedListProblemsInFile({ repoRoot: REPO_ROOT, file });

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
