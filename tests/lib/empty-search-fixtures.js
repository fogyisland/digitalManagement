/**
 * 夹具：空搜索也得有反应——这条规则要真的咬人。
 *
 * 一条再也不报错的规则，看起来和一条正常的规则一模一样。所以下面几个夹具把
 * 两个方向都钉住：
 *
 *   - `good` —— 空与非空都有话说：没有问题；
 *   - `no-else` —— 只处理了有词的那一边：一条问题；
 *   - `plain` —— 处理器里根本没有「有没有词」这个问：没有问题。
 *
 * 而且夹具逐条点名**该说的是哪一句**。
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { findEmptySearchProblemsInFile } from './empty-search.js';

/**
 * 一个夹具一个条目：它应该报几条问题，每一条该说的是哪一句话，以及为什么。
 */
export const EMPTY_SEARCH_CASES = [
  {
    name: 'good',
    expected: [],
    why: 'both sides of the question have an answer — an empty search cancels the search',
  },
  {
    name: 'no-else',
    expected: ['an empty search does nothing'],
    why: 'the handler only navigates when there is a keyword, so the empty side is silent',
  },
  {
    name: 'plain',
    expected: [],
    why: 'the handler never asks whether there is a keyword, so there is no empty side to fix',
  },
];

/**
 * 夹具的处理器。
 *
 * @param {string} name
 * @returns {string}
 */
function handlerSource(name) {
  if (name === 'good') {
    return `
import { useNavigate } from 'react-router-dom';

export default function Good(): JSX.Element {
  const navigate = useNavigate();
  const onSearch = (value: string): void => {
    const trimmed = value.trim();
    if (trimmed) {
      navigate(\`/library?q=\${encodeURIComponent(trimmed)}\`);
    } else {
      navigate('/library');
    }
  };
  return <div onClick={() => onSearch('')} />;
}
`;
  }
  if (name === 'no-else') {
    return `
import { useNavigate } from 'react-router-dom';

export default function NoElse(): JSX.Element {
  const navigate = useNavigate();
  const onSearch = (value: string): void => {
    const trimmed = value.trim();
    if (trimmed) {
      navigate(\`/library?q=\${encodeURIComponent(trimmed)}\`);
    }
  };
  return <div onClick={() => onSearch('')} />;
}
`;
  }
  return `
import { useNavigate } from 'react-router-dom';

export default function Plain(): JSX.Element {
  const navigate = useNavigate();
  const onSearch = (value: string): void => {
    navigate(\`/library?q=\${encodeURIComponent(value)}\`);
  };
  return <div onClick={() => onSearch('')} />;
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
  const root = fs.mkdtempSync(path.join(os.tmpdir(), `dam-empty-search-${name}-`));
  const layoutDir = path.join(root, 'src', 'client', 'components', 'layout');
  fs.mkdirSync(layoutDir, { recursive: true });
  fs.writeFileSync(path.join(layoutDir, 'MainLayout.tsx'), handlerSource(name), 'utf8');
  return root;
}

/**
 * 跑一遍夹具，把行为不对的那些说出来。
 *
 * @returns {string[]} one line per mismatch, empty when the rule holds
 */
export function findEmptySearchFixtureProblems() {
  const problems = [];
  for (const testCase of EMPTY_SEARCH_CASES) {
    const root = buildFixture(testCase.name);
    try {
      const file = path.join(root, 'src', 'client', 'components', 'layout', 'MainLayout.tsx');
      const found = findEmptySearchProblemsInFile({ repoRoot: root, file });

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
