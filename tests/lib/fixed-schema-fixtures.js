/**
 * 夹具：一个测试套件的库，得是只有它自己用的库——这条规则要真的咬人。
 *
 * 一条再也不报错的规则，看起来和一条正常的规则一模一样。所以下面几个夹具把
 * 两个方向都钉住：
 *
 *   - `good` —— 名字随进程变化：没有问题；
 *   - `fixed` —— 名字写死：一条问题；
 *   - `pid-in-name` —— 名字写出来了，但带着进程号：没有问题；
 *   - `not-a-suite` —— 那个 helper 自己：没有问题。
 *
 * 而且夹具逐条点名**该说的是哪一句话**。
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { findFixedSchemaProblemsInSource } from './fixed-schema.js';

/**
 * 一个夹具一个条目：它应该报几条问题，每一条该说的是哪一句话，以及为什么。
 */
export const FIXED_SCHEMA_CASES = [
  {
    name: 'good',
    expected: [],
    why: 'the name carries the run, so two runs never share the tables',
  },
  {
    name: 'fixed',
    expected: ['is the same for every run'],
    why: 'a name written out is the same in every process',
  },
  {
    name: 'pid-in-name',
    expected: [],
    why: 'a name that carries the process id is different in every process',
  },
  {
    name: 'not-a-suite',
    expected: [],
    why: 'the helper is where the unique names come from; it declares no schema',
  },
];

/**
 * 处理代码那一半。
 *
 * @param {string} name
 * @returns {string}
 */
function suiteSource(name) {
  if (name === 'fixed') {
    // The defect: the same name in every process.
    return `'use strict';

const SCHEMA = 'dam_contract_door_audit';

module.exports = { SCHEMA };
`;
  }
  if (name === 'pid-in-name') {
    // A name written out, but carrying the process id — different in every
    // process, so two runs do not share the tables.
    return `'use strict';

const SCHEMA = \`dam_contract_door_audit_\${process.pid}\`;

module.exports = { SCHEMA };
`;
  }
  if (name === 'not-a-suite') {
    // A file that is not a suite at all — the helper. It is where the unique
    // names come from, and it declares no schema of its own. The rule reads
    // one file at a time, so what matters here is that a file without a
    // schema declaration is not reported.
    return `'use strict';

function fixtureSchema(label) {
  return \`dam_contract_\${label}_\${process.pid}\`;
}

module.exports = { fixtureSchema };
`;
  }
  return `'use strict';

const { fixtureSchema } = require('./fixture-schema');

const SCHEMA = fixtureSchema('door_audit');

module.exports = { SCHEMA };
`;
}

/**
 * 跑一遍夹具，把行为不对的那些说出来。
 *
 * @returns {string[]} one line per mismatch, empty when the rule holds
 */
export function findFixedSchemaFixtureProblems() {
  const problems = [];
  for (const testCase of FIXED_SCHEMA_CASES) {
    const source = suiteSource(testCase.name);
    const found = findFixedSchemaProblemsInSource(source, `${testCase.name}.js`);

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
