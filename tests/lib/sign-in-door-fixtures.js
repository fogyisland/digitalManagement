/**
 * 夹具：会话没了要送回自己那扇门——这条规则要真的咬人。
 *
 * 一条再也不报错的规则，看起来和一条正常的规则一模一样。所以下面几个夹具把
 * 两个方向都钉住：
 *
 *   - `good` —— 按所在的层选门：没有问题；
 *   - `hardcoded` —— 门写死了：两条问题；
 *   - `blind` —— 只知道租户那扇门：一条问题。
 *
 * 而且夹具逐条点名**该说的是哪一句**。
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { findSignInDoorProblemsInFile } from './sign-in-door.js';

/**
 * 一个夹具一个条目：它应该报几条问题，每一条该说的是哪一句话，以及为什么。
 */
export const SIGN_IN_DOOR_CASES = [
  {
    name: 'good',
    expected: [],
    why: 'the door is chosen by the layer the reader is on',
  },
  {
    name: 'hardcoded',
    expected: ['no door that knows which layer', 'hard-coded door'],
    why: 'every expired session is dropped at the tenant door',
  },
  {
    name: 'blind',
    expected: ['no door that knows which layer', 'hard-coded door'],
    why: 'the client knows the platform door but does not choose between them',
  },
];

/**
 * 夹具的客户端模块。
 *
 * @param {string} name
 * @returns {string}
 */
function clientSource(name) {
  if (name === 'good') {
    return `
function signInDoorFor(pathname: string): string {
  if (pathname.startsWith('/platform')) return '/platform/login';
  return '/login';
}

export function install(): void {
  const location = { pathname: '/library', href: '' };
  void Promise.reject().catch(() => {
    location.href = signInDoorFor(location.pathname);
  });
}
`;
  }
  if (name === 'hardcoded') {
    return `
export function install(): void {
  const location = { pathname: '/library', href: '' };
  void Promise.reject().catch(() => {
    location.href = '/login';
  });
}
`;
  }
  return `
const SIGN_IN_PATHS = ['/login', '/platform/login'];

function onSignInPage(pathname: string): boolean {
  return SIGN_IN_PATHS.some((prefix) => pathname === prefix);
}

export function install(): void {
  const location = { pathname: '/library', href: '' };
  void Promise.reject().catch(() => {
    if (!onSignInPage(location.pathname)) location.href = '/login';
  });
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
  const root = fs.mkdtempSync(path.join(os.tmpdir(), `dam-sign-in-door-${name}-`));
  const apiDir = path.join(root, 'src', 'client', 'api');
  fs.mkdirSync(apiDir, { recursive: true });
  fs.writeFileSync(path.join(apiDir, 'client.ts'), clientSource(name), 'utf8');
  return root;
}

/**
 * 跑一遍夹具，把行为不对的那些说出来。
 *
 * @returns {string[]} one line per mismatch, empty when the rule holds
 */
export function findSignInDoorFixtureProblems() {
  const problems = [];
  for (const testCase of SIGN_IN_DOOR_CASES) {
    const root = buildFixture(testCase.name);
    try {
      const file = path.join(root, 'src', 'client', 'api', 'client.ts');
      const found = findSignInDoorProblemsInFile({ repoRoot: root, file });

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
