/**
 * 夹具：分片上传这条路上得有一个真的界面那条规则。
 *
 * 这条规则要是在「什么形状都放行」，那它就只是一句提醒。所以下面几个夹具
 * 把几个方向都钉住：
 *
 *   - `good` —— 三个方法都在**同一个文件**里调：没有问题；
 *   - `half` —— 只调了 `initUpload`：三条问题（会话领了，碎片没传，收尾
 *     也没有）；
 *   - `single-request` —— 一个都没调：三条问题；
 *   - `split` —— 三个方法散在三个文件里：一条问题（谁也没走完整条路）；
 *   - `orphaned-hook` —— 三个方法都在一个 hook 里调，但**没有页面引这个
 *     hook**：一条问题（代码是对的，功能还是不存在）。
 *
 * 最后那一个是这条规则存在的理由。只有前四个夹具的话，「有人调」就算数
 * ——而一段没人调的代码照样满足它。真实的缺口就是那个样子：封装是好的，
 * 封装是完整的，就是没有界面够得着它。
 *
 * 而且夹具逐条点名**该说的是哪一句**。只数条数的话，一条把所有问题都说成
 * 同一句话的规则也能蒙混过关。
 *
 * 没有 `half`、`single-request`、`split` 和 `orphaned-hook` 的话，一条再也不
 * 报错的规则看起来和一条正常的规则一模一样。
 */

import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { findChunkedUploadProblemsInDirs } from './chunked-upload-surface.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const FIXTURE_ROOT = path.join(__dirname, '..', 'fixtures', 'chunked-upload-surface');
const REPO_ROOT = path.join(__dirname, '..', '..');

/**
 * 一个夹具一个条目：它应该报几条问题，每一条该说的是哪句话，以及为什么。
 */
export const CHUNKED_UPLOAD_CASES = [
  {
    name: 'good',
    expected: [],
    why: 'the interface asks for a session, sends the parts and closes the upload',
  },
  {
    name: 'half',
    expected: [
      'nothing calls assetsApi.uploadChunk()',
      'nothing calls assetsApi.completeUpload()',
    ],
    why: 'the session is opened and then abandoned',
  },
  {
    name: 'single-request',
    expected: [
      'nothing calls assetsApi.initUpload()',
      'nothing calls assetsApi.uploadChunk()',
      'nothing calls assetsApi.completeUpload()',
    ],
    why: 'the whole file goes up in one request, so a file that does not fit in memory has no way in',
  },
  {
    name: 'split',
    expected: ['is split across files'],
    why: 'the three methods live in three files, so nobody walks the whole path',
  },
  {
    name: 'orphaned-hook',
    expected: ['the chunked upload is unreachable'],
    why: 'the hook walks the whole protocol and no page ever reaches it, so the feature is absent',
  },
];

/**
 * 跑一遍夹具，把行为不对的那些说出来。
 *
 * @returns {string[]} one line per mismatch, empty when the rule holds
 */
export function findChunkedUploadFixtureProblems() {
  const problems = [];
  for (const testCase of CHUNKED_UPLOAD_CASES) {
    const dir = path.join(FIXTURE_ROOT, testCase.name);
    const found = findChunkedUploadProblemsInDirs({ dirs: [dir], repoRoot: REPO_ROOT });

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
