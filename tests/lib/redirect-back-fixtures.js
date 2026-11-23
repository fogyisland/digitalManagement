/**
 * 夹具：登录之后要回到用户本来要去的地方——这条规则要真的咬人。
 *
 * 一条再也不报错的规则，看起来和一条正常的规则一模一样。所以下面几个夹具把
 * 两个方向都钉住：
 *
 *   - `good` —— 守卫带着 `from`，登录页读它：没有问题；
 *   - `no-state` —— 守卫不带 `state`：一条问题；
 *   - `static-from` —— 守卫带了一个写死的地址：一条问题；
 *   - `login-ignores` —— 守卫带了，登录页不读：一条问题。
 *
 * 而且夹具逐条点名**该说的是哪一句**。只数条数的话，一条把所有问题都说成
 * 同一句话的规则也能蒙混过关。
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { findRedirectBackProblems } from './redirect-back.js';

/**
 * 一个夹具一个条目：它应该报几条问题，每一条该说的是哪一句话，以及为什么。
 */
export const REDIRECT_BACK_CASES = [
  {
    name: 'good',
    expected: [],
    why: 'the guard carries the address and the login page reads it',
  },
  {
    name: 'no-state',
    expected: ['without saying where they came from'],
    why: 'the guard drops the address, so the reader is returned to the home page',
  },
  {
    name: 'static-from',
    expected: ['does not name the address'],
    why: 'the guard sends everybody to the same page, not the one they wanted',
  },
  {
    name: 'login-ignores',
    expected: ['does not read `location.state`'],
    why: 'the guard carries the address and the login page throws it away',
  },
];

/**
 * 路由表的四种形状。
 *
 * @param {string} name
 * @returns {string}
 */
function routerSource(name) {
  if (name === 'good') {
    return `
import { Navigate } from 'react-router-dom';
import { useLocation } from 'react-router-dom';

function Protected() {
  const user = useUser();
  const location = useLocation();
  if (!user) {
    return <Navigate to="/login" replace state={{ from: location.pathname + location.search }} />;
  }
  return <Outlet />;
}
`;
  }
  if (name === 'no-state') {
    return `
import { Navigate } from 'react-router-dom';

function Protected() {
  const user = useUser();
  if (!user) return <Navigate to="/login" replace />;
  return <Outlet />;
}
`;
  }
  if (name === 'static-from') {
    return `
import { Navigate } from 'react-router-dom';

function Protected() {
  const user = useUser();
  if (!user) return <Navigate to="/login" replace state={{ from: '/' }} />;
  return <Outlet />;
}
`;
  }
  return `
import { Navigate } from 'react-router-dom';
import { useLocation } from 'react-router-dom';

function Protected() {
  const user = useUser();
  const location = useLocation();
  if (!user) {
    return <Navigate to="/login" replace state={{ from: location.pathname + location.search }} />;
  }
  return <Outlet />;
}
`;
}

/**
 * 登录页的两种形状。
 *
 * @param {string} name
 * @returns {string}
 */
function loginSource(name) {
  if (name === 'login-ignores') {
    return `
import { useNavigate } from 'react-router-dom';

export default function Login() {
  const navigate = useNavigate();
  const onSubmit = async () => {
    navigate('/', { replace: true });
  };
  return <form onSubmit={onSubmit} />;
}
`;
  }
  return `
import { useLocation, useNavigate } from 'react-router-dom';

export default function Login() {
  const navigate = useNavigate();
  const location = useLocation();
  const onSubmit = async () => {
    const state = (location.state as { from?: string } | null);
    const from = state?.from || '/';
    navigate(from, { replace: true });
  };
  return <form onSubmit={onSubmit} />;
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
  const root = fs.mkdtempSync(path.join(os.tmpdir(), `dam-redirect-back-${name}-`));
  const clientDir = path.join(root, 'src', 'client', 'pages');
  fs.mkdirSync(clientDir, { recursive: true });
  fs.writeFileSync(path.join(root, 'src', 'client', 'router.tsx'), routerSource(name), 'utf8');
  fs.writeFileSync(path.join(clientDir, 'Login.tsx'), loginSource(name), 'utf8');
  return root;
}

/**
 * 跑一遍夹具，把行为不对的那些说出来。
 *
 * @returns {string[]} one line per mismatch, empty when the rule holds
 */
export function findRedirectBackFixtureProblems() {
  const problems = [];
  for (const testCase of REDIRECT_BACK_CASES) {
    const root = buildFixture(testCase.name);
    try {
      const found = findRedirectBackProblems({ repoRoot: root });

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
