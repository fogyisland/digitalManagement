/**
 * 夹具：后端能改的，前端得能改那条规则。
 *
 * 这条规则要是在「什么形状都放行」，那它就只是一句提醒。所以下面三个夹具
 * 把三个方向都钉住：
 *
 *   - `good` —— 每个字段都有输入，也都发得出去：没有问题；
 *   - `bad` —— 只有标题和描述：两条问题（`category_id`、`tag_names` 没有
 *     输入框）；
 *   - `dropped` —— 输入框有，提交里没有：一条问题（`category_id` 被悄悄
 *     丢掉）。
 *
 * 而且夹具逐条点名**该说的是哪一句**。只数条数的话，一条把所有问题都说成
 * 同一句话的规则也能蒙混过关。
 *
 * 没有 `bad` 和 `dropped` 的话，一条再也不报错的规则看起来和一条正常的规则
 * 一模一样。
 */

import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { findAssetEditProblemsInFile } from './asset-edit-surface.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const FIXTURE_ROOT = path.join(__dirname, '..', 'fixtures', 'asset-edit-surface');
const REPO_ROOT = path.join(__dirname, '..', '..');

/**
 * 夹具用的那份白名单。
 *
 * 它和后端的 `updateAsset` 解构语句一样：`status` 不在其中——那是摄取
 * 状态机自己的字段，不是人手动摆的。`metadata` 在其中：它是一个人能改的
 * 字段（产出这张图时用到的参数），改它不需要碰摄取流程。
 */
const FIXTURE_WHITELIST = [
  'title',
  'description',
  'category_id',
  'tag_names',
  'status',
  'metadata',
];

/**
 * 一个夹具一个条目：它应该报几条问题，每一条该说的是哪句话，以及为什么。
 */
export const ASSET_EDIT_CASES = [
  {
    name: 'good',
    expected: [],
    why: 'the form offers every editable field and sends every one of them',
  },
  {
    name: 'mapped',
    expected: [],
    why: 'the metadata input is named `metadata_text` and the rule still counts it',
  },
  {
    name: 'bad',
    expected: [
      'the edit form has no input for "category_id"',
      'the edit form has no input for "tag_names"',
    ],
    why: 'the reader cannot file an asset under a category at all',
  },
  {
    name: 'dropped',
    expected: ['never sends it'],
    why: 'the reader fills the field in and the change is silently dropped',
  },
];

/**
 * 跑一遍夹具，把行为不对的那些说出来。
 *
 * @returns {string[]} one line per mismatch, empty when the rule holds
 */
export function findAssetEditFixtureProblems() {
  const problems = [];
  for (const testCase of ASSET_EDIT_CASES) {
    const file = path.join(FIXTURE_ROOT, testCase.name, 'page.tsx');
    const found = findAssetEditProblemsInFile({
      repoRoot: REPO_ROOT,
      file,
      whitelist: FIXTURE_WHITELIST,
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
