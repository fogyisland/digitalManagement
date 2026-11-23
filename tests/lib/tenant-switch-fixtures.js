/**
 * 夹具：换租户就要换数据——这条规则要真的咬人。
 *
 * 一条再也不报错的规则，看起来和一条正常的规则一模一样。所以下面几个夹具把
 * 两个方向都钉住：
 *
 *   - `good` —— 取数跟着租户走：没有问题；
 *   - `no-dep` —— 取数不跟租户走：一条问题；
 *   - `use-api` —— 用 `useApi` 取数：没有问题（它自己带着租户依赖）。
 *
 * 而且夹具逐条点名**该说的是哪一句**。
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { findTenantSwitchProblems } from './tenant-switch.js';

/**
 * 一个夹具一个条目：它应该报几条问题，每一条该说的是哪一句话，以及为什么。
 */
export const TENANT_SWITCH_CASES = [
  {
    name: 'good',
    expected: [],
    why: 'the fetch follows the tenant',
  },
  {
    name: 'no-dep',
    // Two pages, one problem each: the fixture builds both.
    expected: ['does not follow the tenant', 'does not follow the tenant'],
    why: 'the page keeps the previous tenant rows after a switch',
  },
  {
    name: 'use-api',
    expected: [],
    why: '`useApi` already depends on the tenant',
  },
];

/**
 * 页面的三种形状。
 *
 * @param {string} name
 * @returns {string}
 */
function pageSource(name) {
  if (name === 'good') {
    return `
import { useCallback, useEffect } from 'react';
import { useTenantStore } from '@/stores/tenantStore';
import { auditApi } from '@/api/audit';

export default function Audit() {
  const tenantId = useTenantStore((s) => s.tenantId);
  const load = useCallback(async () => {
    const response = await auditApi.list(200);
    void response;
  }, [tenantId]);

  useEffect(() => {
    void load();
  }, [load]);
  return <div />;
}
`;
  }
  if (name === 'no-dep') {
    return `
import { useCallback, useEffect } from 'react';
import { auditApi } from '@/api/audit';

export default function Audit() {
  const load = useCallback(async () => {
    const response = await auditApi.list(200);
    void response;
  }, []);

  useEffect(() => {
    void load();
  }, [load]);
  return <div />;
}
`;
  }
  return `
import { useEffect } from 'react';
import { useApi } from '@/api/hooks';

export default function Audit() {
  const state = useApi('/audit');
  useEffect(() => {
    void state.reload();
  }, [state.reload]);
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
  const root = fs.mkdtempSync(path.join(os.tmpdir(), `dam-tenant-switch-${name}-`));
  const clientDir = path.join(root, 'src', 'client', 'pages');
  fs.mkdirSync(clientDir, { recursive: true });
  fs.writeFileSync(path.join(clientDir, 'Audit.tsx'), pageSource(name), 'utf8');
  fs.writeFileSync(path.join(clientDir, 'Mcp.tsx'), pageSource(name), 'utf8');
  return root;
}

/**
 * 跑一遍夹具，把行为不对的那些说出来。
 *
 * @returns {string[]} one line per mismatch, empty when the rule holds
 */
export function findTenantSwitchFixtureProblems() {
  const problems = [];
  for (const testCase of TENANT_SWITCH_CASES) {
    const root = buildFixture(testCase.name);
    try {
      const found = findTenantSwitchProblems({ repoRoot: root });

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
