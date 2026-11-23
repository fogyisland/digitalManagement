/**
 * 夹具：没人引用的组件，就是死代码那条规则。
 *
 * 这条规则有两条命脉：
 *
 *   - 别把**活着的**代码判成死的（桶文件、动态 import 的页面）；
 *   - 别把**死的**代码放过。
 *
 * 下面五个夹具两头都钉住了。
 *
 * 而且夹具逐条点名**该说的是哪一句**。只数条数的话，一条把所有问题都
 * 说成同一句话的规则也能蒙混过关。
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { findDeadComponentProblems, findReachableFiles } from './dead-component.js';

/**
 * 一个夹具一个条目：它应该报几条问题，每一条该说的是哪句话，以及为什么。
 */
export const DEAD_COMPONENT_CASES = [
  {
    name: 'reachable',
    expected: [],
    why: 'the page is imported by the router, so it is alive',
  },
  {
    name: 'dead-component',
    expected: ['nothing imports it, so it will never run'],
    why: 'no file imports the component, so it can never run',
  },
  {
    name: 'barrel',
    expected: [],
    why: 'the page imports the barrel, and the barrel re-exports the component',
  },
  {
    name: 'lazy-page',
    expected: [],
    why: 'the page is loaded with a dynamic import, so it is alive',
  },
  {
    name: 'dead-in-a-cluster',
    expected: [
      'nothing imports it, so it will never run',
      'nothing imports it, so it will never run',
    ],
    why: 'two components that only import each other are both dead — neither is reachable',
  },
  {
    name: 'test-imported',
    expected: [],
    why: 'the test suite imports the module, so it is alive even though the application never reaches it',
  },
  {
    name: 'test-loaded-by-path',
    expected: [],
    why: 'the test suite loads the module by its path, so it is alive even though the application never reaches it',
  },
];

/**
 * 把夹具搭成一个临时的小工程。
 *
 * 键以 `tests/` 开头的文件放在工程的 `tests/` 目录下，其余放在
 * `src/client/` 下——夹具要能造出「只有测试 import 的模块」这种情形。
 *
 * @param {string} name
 * @param {Record<string, string>} files
 * @returns {string} the root of the built fixture
 */
function buildFixture(name, files) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), `dam-dead-${name}-`));
  for (const [relative, content] of Object.entries(files)) {
    const inTests = relative.startsWith('tests/');
    const full = inTests
      ? path.join(root, relative)
      : path.join(root, 'src', 'client', relative);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, content, 'utf8');
  }
  return root;
}

/**
 * 每个夹具长什么样。
 *
 * `main.tsx` 和 `router.tsx` 是入口——规则从它们出发做可达性分析。
 */
const FIXTURE_FILES = {
  reachable: {
    'main.tsx': "import { router } from './router';\nconsole.log(router);\n",
    'router.tsx': "import Page from './pages/Page';\nexport const router = Page;\n",
    'pages/Page.tsx': "import Panel from '@/components/Panel';\nexport default function Page() { return <Panel />; }\n",
    'components/Panel.tsx': 'export default function Panel() { return <div />; }\n',
  },
  'dead-component': {
    'main.tsx': "import { router } from './router';\nconsole.log(router);\n",
    'router.tsx': "import Page from './pages/Page';\nexport const router = Page;\n",
    'pages/Page.tsx': 'export default function Page() { return <div />; }\n',
    'components/Orphan.tsx': 'export default function Orphan() { return <div />; }\n',
  },
  barrel: {
    'main.tsx': "import { router } from './router';\nconsole.log(router);\n",
    'router.tsx': "import Page from './pages/Page';\nexport const router = Page;\n",
    'pages/Page.tsx': "import { Panel } from '@/components';\nexport default function Page() { return <Panel />; }\n",
    'components/index.ts': "export { default as Panel } from './Panel';\n",
    'components/Panel.tsx': 'export default function Panel() { return <div />; }\n',
  },
  'lazy-page': {
    'main.tsx': "import { router } from './router';\nconsole.log(router);\n",
    'router.tsx': "const Page = lazy(() => import('./pages/Page'));\nexport const router = Page;\n",
    'pages/Page.tsx': 'export default function Page() { return <div />; }\n',
  },
  'dead-in-a-cluster': {
    'main.tsx': "import { router } from './router';\nconsole.log(router);\n",
    'router.tsx': "import Page from './pages/Page';\nexport const router = Page;\n",
    'pages/Page.tsx': 'export default function Page() { return <div />; }\n',
    'components/Card.tsx': "import Grid from './Grid';\nexport default function Card() { return <Grid />; }\n",
    'components/Grid.tsx': "import Card from './Card';\nexport default function Grid() { return <Card />; }\n",
  },
  // The application never reaches this module — but the test suite imports
  // it, which is what makes it alive. Reporting it would break a module
  // the contract suite depends on.
  'test-imported': {
    'main.tsx': "import { router } from './router';\nconsole.log(router);\n",
    'router.tsx': "import Page from './pages/Page';\nexport const router = Page;\n",
    'pages/Page.tsx': 'export default function Page() { return <div />; }\n',
    'api/OnlyTheTests.ts': "export const onlyTheTests = { list: () => ['a'] };\n",
    'tests/harness.ts': "import { onlyTheTests } from '../src/client/api/OnlyTheTests';\nconsole.log(onlyTheTests);\n",
  },
  // The contract suite loads the frontend modules by their *path*, not by an
  // import statement — `importFrontendModule(srcDir, 'api/comfyNodes.ts')`.
  // The module specifier is a string argument, so a static-import-only rule
  // would report it as dead and the deletion would break the suite.
  'test-loaded-by-path': {
    'main.tsx': "import { router } from './router';\nconsole.log(router);\n",
    'router.tsx': "import Page from './pages/Page';\nexport const router = Page;\n",
    'pages/Page.tsx': 'export default function Page() { return <div />; }\n',
    'api/LoadedByPath.ts': "export const loadedByPath = { list: () => ['a'] };\n",
    'tests/harness.ts': "const m = await importFrontendModule(srcDir, 'api/LoadedByPath.ts');\nconsole.log(m);\n",
  },
};

/**
 * 跑一遍夹具，把行为不对的那些说出来。
 *
 * @returns {string[]} one line per mismatch, empty when the rule holds
 */
export function findDeadComponentFixtureProblems() {
  const problems = [];

  for (const testCase of DEAD_COMPONENT_CASES) {
    const root = buildFixture(testCase.name, FIXTURE_FILES[testCase.name]);
    const srcDir = path.join(root, 'src', 'client');
    try {
      const found = findDeadComponentProblems({ repoRoot: root, srcDir });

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

/**
 * 可达性分析的出口：被夹具引用到。
 *
 * @param {{srcDir: string}} input
 * @returns {Set<string>}
 */
export { findReachableFiles };
