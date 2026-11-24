/**
 * 夹具：写接口要挂角色门禁——这条规则要真的咬人。
 *
 * 一条再也不报错的规则，看起来和一条正常的规则一模一样。所以下面几个夹具把
 * 两个方向都钉住：
 *
 *   - `good` —— 每条写路由都挂了正确的门禁：没有问题；
 *   - `no-gate` —— 一条写路由什么都没挂：一条问题；
 *   - `wrong-level` —— 挂的是写级别，但清单要的是删级别：一条问题；
 *   - `aliased` —— 门禁藏在局部变量后面：没有问题（规则得追一层）。
 *
 * 而且夹具逐条点名**该说的是哪一句**。
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  findWriteRoleGateProblems,
  WRITE_ROUTE_INVENTORY,
} from './write-role-gate.js';

/**
 * 一个夹具一个条目：它应该报几条问题，每一条该说的是哪一句话，以及为什么。
 */
export const WRITE_ROLE_GATE_CASES = [
  {
    name: 'good',
    expected: [],
    why: 'every write route carries the gate its level calls for',
  },
  {
    name: 'no-gate',
    expected: ['must carry `writeRequired`'],
    why: 'a write route that carries no role gate answers to any signed-in account',
  },
  {
    name: 'wrong-level',
    expected: ['must carry `deleteRequired`'],
    why: 'a delete route behind the write gate lets an editor throw things away',
  },
  {
    name: 'aliased',
    expected: [],
    why: 'the gate is behind a local variable, and the rule follows it there',
  },
  {
    name: 'unlisted',
    expected: ['is a write route that is in no list'],
    why: 'a write route the inventory forgot is a write route nobody checks',
  },
  {
    name: 'unlisted-but-gated',
    expected: [],
    why: 'a write route that carries a role gate is gated wherever it lives',
  },
  {
    name: 'shadowed',
    expected: ['declares its own `writeRequired`', 'declares its own `writeRequired`'],
    why: 'a local that borrows the gate name is not the gate, and the route is not gated',
  },
];

/**
 * 夹具里那一份路由源码。
 *
 * @param {string} name
 * @returns {string}
 */
function routeSource(name) {
  if (name === 'no-gate') {
    return `
const { authRequired } = require('../lib/auth');

function createRouter({ db }) {
  const router = express.Router();
  router.post('/tags', asyncHandler(async (req, res) => {
    return res.status(201).json({});
  }));
  router.put('/tags/:id', writeRequired(db), asyncHandler(async (req, res) => {
    return res.json({});
  }));
  router.delete('/tags/:id', deleteRequired(db), asyncHandler(async (req, res) => {
    return res.status(204).end();
  }));
  return router;
}
`;
  }
  if (name === 'wrong-level') {
    return `
const { authRequired } = require('../lib/auth');

function createRouter({ db }) {
  const router = express.Router();
  router.post('/tags', writeRequired(db), asyncHandler(async (req, res) => {
    return res.status(201).json({});
  }));
  router.put('/tags/:id', writeRequired(db), asyncHandler(async (req, res) => {
    return res.json({});
  }));
  router.delete('/tags/:id', writeRequired(db), asyncHandler(async (req, res) => {
    return res.status(204).end();
  }));
  return router;
}
`;
  }
  if (name === 'aliased') {
    return `
const { authRequired } = require('../lib/auth');
const { writeRequired, deleteRequired } = require('../lib/role-gate');

function createRouter({ db }) {
  const router = express.Router();
  const gate = writeRequired(db);
  const trash = deleteRequired(db);
  router.post('/tags', gate, asyncHandler(async (req, res) => {
    return res.status(201).json({});
  }));
  router.put('/tags/:id', gate, asyncHandler(async (req, res) => {
    return res.json({});
  }));
  router.delete('/tags/:id', trash, asyncHandler(async (req, res) => {
    return res.status(204).end();
  }));
  return router;
}
`;
  }
  if (name === 'unlisted') {
    return `
const { authRequired } = require('../lib/auth');
const { writeRequired, deleteRequired } = require('../lib/role-gate');

function createRouter({ db }) {
  const router = express.Router();
  router.post('/tags', writeRequired(db), asyncHandler(async (req, res) => {
    return res.status(201).json({});
  }));
  router.put('/tags/:id', writeRequired(db), asyncHandler(async (req, res) => {
    return res.json({});
  }));
  router.delete('/tags/:id', deleteRequired(db), asyncHandler(async (req, res) => {
    return res.status(204).end();
  }));
  // A write route nobody wrote down. The inventory does not know it, so
  // nothing checks it — unless the rule asks the other way round.
  router.post('/tags/bulk-archive', authRequired(db), asyncHandler(async (req, res) => {
    return res.json({});
  }));
  return router;
}
`;
  }
  if (name === 'unlisted-but-gated') {
    return `
const { authRequired } = require('../lib/auth');
const { writeRequired, deleteRequired } = require('../lib/role-gate');

function createRouter({ db }) {
  const router = express.Router();
  router.post('/tags', writeRequired(db), asyncHandler(async (req, res) => {
    return res.status(201).json({});
  }));
  router.put('/tags/:id', writeRequired(db), asyncHandler(async (req, res) => {
    return res.json({});
  }));
  router.delete('/tags/:id', deleteRequired(db), asyncHandler(async (req, res) => {
    return res.status(204).end();
  }));
  // Not in the inventory — but it carries the gate itself, so it is gated
  // wherever it lives. The inventory is bookkeeping, not the gate.
  router.post('/tags/bulk-archive', writeRequired(db), asyncHandler(async (req, res) => {
    return res.json({});
  }));
  return router;
}
`;
  }
  if (name === 'shadowed') {
    return `
const { authRequired } = require('../lib/auth');
const { writeRequired, deleteRequired } = require('../lib/role-gate');

function createRouter({ db }) {
  const router = express.Router();
  // A local that borrows the gate's name. The route below calls THIS, not
  // the gate — so nothing asks what the role may do.
  const writeRequired = (middleware) => middleware;
  router.post('/tags', writeRequired(db), asyncHandler(async (req, res) => {
    return res.status(201).json({});
  }));
  router.put('/tags/:id', writeRequired(db), asyncHandler(async (req, res) => {
    return res.json({});
  }));
  router.delete('/tags/:id', deleteRequired(db), asyncHandler(async (req, res) => {
    return res.status(204).end();
  }));
  return router;
}
`;
  }
  return `
const { authRequired } = require('../lib/auth');
const { writeRequired, deleteRequired } = require('../lib/role-gate');

function createRouter({ db }) {
  const router = express.Router();
  router.post('/tags', writeRequired(db), asyncHandler(async (req, res) => {
    return res.status(201).json({});
  }));
  router.put('/tags/:id', writeRequired(db), asyncHandler(async (req, res) => {
    return res.json({});
  }));
  router.delete('/tags/:id', deleteRequired(db), asyncHandler(async (req, res) => {
    return res.status(204).end();
  }));
  return router;
}
`;
}

/**
 * 把一个夹具搭成一个小仓库。
 *
 * 夹具只写 `tags.js` 一个文件，清单里的其他路由**不存在**——所以每条不
 * 在夹具里的路由都会报「not in the source」。为了让夹具只讲它要讲的那件
 * 事，规则跑在夹具上时用的是一份**只含 tags 那三条**的清单。
 *
 * @param {string} name
 * @returns {string} the root of the throw-away tree
 */
function buildFixture(name) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), `dam-write-role-gate-${name}-`));
  const routeDir = path.join(root, 'src', 'server', 'routes');
  fs.mkdirSync(routeDir, { recursive: true });
  fs.writeFileSync(path.join(routeDir, 'tags.js'), routeSource(name), 'utf8');
  return root;
}

/**
 * 跑一遍夹具，把行为不对的那些说出来。
 *
 * @returns {string[]} one line per mismatch, empty when the rule holds
 */
export function findWriteRoleGateFixtureProblems() {
  const problems = [];

  // The fixture only carries the three tag routes, so the rule runs against
  // a shortened inventory — the inventory itself is checked against the real
  // repository by the rule's own run.
  const tagRoutes = WRITE_ROUTE_INVENTORY.filter((entry) => entry.path.startsWith('/tags'));

  // The exemption tables describe the real repository. The fixture tree has
  // only `tags.js`, so those entries would all read as stale. The fixture
  // has no exemption of its own — every route it declares is either in the
  // inventory or deliberately outside it.
  const noExemptions = [];
  const noOtherwiseGated = [];

  for (const testCase of WRITE_ROLE_GATE_CASES) {
    const root = buildFixture(testCase.name);
    try {
      const found = findWriteRoleGateProblems({
        repoRoot: root,
        inventory: tagRoutes,
        exemptions: noExemptions,
        otherwiseGated: noOtherwiseGated,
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
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  }

  return problems;
}
