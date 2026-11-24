/**
 * 夹具：界面上的那份清单和后端的那份必须一样——这条规则要真的咬人。
 *
 * 一条再也不报错的规则，看起来和一条正常的规则一模一样。所以下面几个夹具
 * 把两个方向都钉住：
 *
 *   - `same` —— 两边一样：没有问题；
 *   - `wider` —— 界面比后端宽（多了一种）：一条问题；
 *   - `narrower` —— 界面比后端窄（少了一种）：一条问题；
 *   - `renamed` —— 两边都有，但叫的名字不一样：一条问题；
 *   - `by-type` —— 界面按 `f.type` 的前缀判断：两条问题。
 *
 * 而且夹具逐条点名**该说的是哪一句**。
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { findUploadTypeParityProblems } from './upload-type-parity.js';

/**
 * 一个夹具一个条目：它应该报几条问题，每一条该说的是哪一句话，以及为什么。
 */
export const UPLOAD_TYPE_PARITY_CASES = [
  {
    name: 'same',
    backend: { '.png': 'image/png', '.jpg': 'image/jpeg' },
    client: { '.png': 'image/png', '.jpg': 'image/jpeg' },
    picker: 'by-extension',
    expected: [],
    why: 'the two lists agree, so the interface and the library answer the same way',
  },
  {
    name: 'wider',
    backend: { '.png': 'image/png' },
    client: { '.png': 'image/png', '.svg': 'image/svg+xml' },
    picker: 'by-extension',
    expected: ['does not accept it'],
    why: 'the interface offers a type the library refuses, so the upload would answer 400',
  },
  {
    name: 'narrower',
    backend: { '.png': 'image/png', '.mp4': 'video/mp4' },
    client: { '.png': 'image/png' },
    picker: 'by-extension',
    expected: ['does not offer'],
    why: 'the interface hides a type the library takes',
  },
  {
    name: 'renamed',
    backend: { '.png': 'image/png' },
    client: { '.png': 'image/jpg' },
    picker: 'by-extension',
    expected: ['must name the same type'],
    why: 'the two call the same type by different names',
  },
  {
    name: 'by-type',
    backend: { '.png': 'image/png' },
    client: { '.png': 'image/png' },
    picker: 'by-type',
    expected: ['does not judge the file by its extension', "judges the file by the browser's content type"],
    why: 'the picker asks the browser instead of the file, and the two may disagree',
  },
];

/**
 * 后端那份清单的源文件。
 *
 * @param {Record<string, string>} types
 * @returns {string}
 */
function backendSource(types) {
  const entries = Object.entries(types)
    .map(([key, value]) => `  '${key}': '${value}',`)
    .join('\n');
  return `'use strict';

const ALLOWED_UPLOAD_TYPES = {
${entries}
};

module.exports = { ALLOWED_UPLOAD_TYPES };
`;
}

/**
 * 界面那份清单的源文件。
 *
 * @param {Record<string, string>} types
 * @returns {string}
 */
function clientSource(types) {
  const entries = Object.entries(types)
    .map(([key, value]) => `  '${key}': '${value}',`)
    .join('\n');
  return `export const ACCEPTED_UPLOAD_TYPES: Record<string, string> = {
${entries}
};
`;
}

/**
 * 那个文件选择框的源文件。
 *
 * @param {'by-extension' | 'by-type'} shape
 * @returns {string}
 */
function pickerSource(shape) {
  if (shape === 'by-type') {
    return `export default function ImportUploadTab(): JSX.Element {
  const accept = (f: File): boolean => {
    if (!f.type) return true;
    return f.type.startsWith('image/') || f.type.startsWith('video/');
  };
  void accept;
  return <div />;
}
`;
  }
  return `import { isAcceptableFile } from '@/constants/uploadTypes';

export default function ImportUploadTab(): JSX.Element {
  const accept = (f: File): boolean => isAcceptableFile(f);
  void accept;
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
  const testCase = UPLOAD_TYPE_PARITY_CASES.find((entry) => entry.name === name);
  const root = fs.mkdtempSync(path.join(os.tmpdir(), `dam-upload-parity-${name}-`));

  const serverDir = path.join(root, 'src', 'server', 'lib');
  const clientDir = path.join(root, 'src', 'client', 'constants');
  const pageDir = path.join(root, 'src', 'client', 'pages');
  fs.mkdirSync(serverDir, { recursive: true });
  fs.mkdirSync(clientDir, { recursive: true });
  fs.mkdirSync(pageDir, { recursive: true });

  fs.writeFileSync(path.join(serverDir, 'upload-types.js'), backendSource(testCase.backend), 'utf8');
  fs.writeFileSync(path.join(clientDir, 'uploadTypes.ts'), clientSource(testCase.client), 'utf8');
  fs.writeFileSync(path.join(pageDir, 'ImportUploadTab.tsx'), pickerSource(testCase.picker), 'utf8');

  return root;
}

/**
 * 跑一遍夹具，把行为不对的那些说出来。
 *
 * @returns {string[]} one line per mismatch, empty when the rule holds
 */
export function findUploadTypeParityFixtureProblems() {
  const problems = [];
  for (const testCase of UPLOAD_TYPE_PARITY_CASES) {
    const root = buildFixture(testCase.name);
    try {
      const found = findUploadTypeParityProblems({ repoRoot: root });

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
