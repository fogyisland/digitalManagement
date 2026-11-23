/**
 * 夹具：按任务 id 反查必须查得到那条规则。
 *
 * 这条规则要是在「什么形状都放行」，那它就只是一句提醒。所以下面几个夹具
 * 把两个方向都钉住：
 *
 *   - `good` —— 页面把任务 id 当成任务 id 发出去：没有问题；
 *   - `text-search` —— 页面只把任务 id 当成自由文本：两条问题；
 *   - `no-filter` —— 页面压根不发任务 id：至少一条问题。
 *
 * 而且夹具逐条点名**该说的是哪一句**。只数条数的话，一条把所有问题都说成
 * 同一句话的规则也能蒙混过关。
 *
 * 没有 `text-search` 的话，一条再也不报错的规则看起来和一条正常的规则一模一样。
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { findJobIdSearchProblems } from './job-id-search.js';

/**
 * 一个夹具一个条目：它应该报几条问题，每一条该说的是哪一句话，以及为什么。
 */
export const JOB_ID_SEARCH_CASES = [
  {
    name: 'good',
    expected: [],
    why: 'the page sends the job id as a job id',
  },
  {
    name: 'text-search',
    expected: [
      'never sends a `job_id` filter',
      'deep link\'s job id does not reach the `job_id` filter',
    ],
    why: 'the page stuffs the job id into the free-text search, which does not look at it',
  },
  {
    name: 'no-filter',
    expected: ['never sends a `job_id` filter'],
    why: 'the page has no way to filter by job id at all',
  },
];

/**
 * 后端认不认 `job_id` 这个过滤参数——两个方向都要有。
 *
 * @param {boolean} supported
 * @returns {string}
 */
function backendSource(supported) {
  return `
const { parsePositiveInt } = require('./util');

function buildAssetWhere(scope, query) {
  const where = [];
  const params = [];
  if (scope.tenantId !== '*') {
    where.push('a.tenant_id = ?');
    params.push(scope.tenantId);
  }
${supported ? "  where.push('a.job_id = ?');\n  params.push(String(query.job_id));" : ''}
  return { whereSql: where.length ? 'WHERE ' + where.join(' AND ') : '', params };
}

module.exports = { buildAssetWhere };
`;
}

/**
 * 页面的三种形状。
 *
 * @param {string} name
 * @returns {string}
 */
function pageSource(name) {
  if (name === 'good') {
    return `
import { useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';

function buildPath(params: { q: string; jobId?: string }) {
  const search = new URLSearchParams();
  if (params.jobId) {
    search.set('job_id', params.jobId);
  } else if (params.q) {
    search.set('q', params.q);
  }
  return '/assets?' + search.toString();
}

export default function Jobs() {
  const [searchParams] = useSearchParams();
  const deepLinkJobId = searchParams.get('job_id') ?? '';
  const [q, setQ] = useState('');
  const path = useMemo(
    () => buildPath({ q, jobId: deepLinkJobId }),
    [q, deepLinkJobId],
  );
  return <div>{path}</div>;
}
`;
  }
  if (name === 'text-search') {
    return `
import { useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';

function buildPath(params: { q: string }) {
  const search = new URLSearchParams();
  if (params.q) search.set('q', params.q);
  return '/assets?' + search.toString();
}

export default function Jobs() {
  const [searchParams] = useSearchParams();
  const deepLinkJobId = searchParams.get('job_id') ?? '';
  const path = useMemo(() => buildPath({ q: deepLinkJobId }), [deepLinkJobId]);
  return <div>{path}</div>;
}
`;
  }
  return `
import { useEffect, useMemo, useState } from 'react';

function buildPath(params: { q: string }) {
  const search = new URLSearchParams();
  if (params.q) search.set('q', params.q);
  return '/assets?' + search.toString();
}

export default function Jobs() {
  const path = useMemo(() => buildPath({ q: '' }), []);
  return <div>{path}</div>;
}
`;
}

/**
 * 把一个夹具搭成一个小仓库。
 *
 * @param {string} name
 * @param {boolean} backendSupported
 * @returns {string} the root of the throw-away tree
 */
function buildFixture(name, backendSupported) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), `dam-job-id-${name}-`));
  const serverDir = path.join(root, 'src', 'server', 'lib');
  const clientDir = path.join(root, 'src', 'client', 'pages');
  fs.mkdirSync(serverDir, { recursive: true });
  fs.mkdirSync(clientDir, { recursive: true });
  fs.writeFileSync(path.join(serverDir, 'asset-query.js'), backendSource(backendSupported), 'utf8');
  fs.writeFileSync(path.join(clientDir, 'Jobs.tsx'), pageSource(name), 'utf8');
  return root;
}

/**
 * 跑一遍夹具，把行为不对的那些说出来。
 *
 * @returns {string[]} one line per mismatch, empty when the rule holds
 */
export function findJobIdSearchFixtureProblems() {
  const problems = [];
  for (const testCase of JOB_ID_SEARCH_CASES) {
    const root = buildFixture(testCase.name, true);
    try {
      const found = findJobIdSearchProblems({ repoRoot: root });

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
