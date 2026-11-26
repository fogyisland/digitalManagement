/**
 * 一个测试套件用的库，得是**只有它自己**用的库。
 *
 * ## 为什么这条规则存在
 *
 * 每个跟数据库打交道的测试套件都要一个自己的库：建表、写行、最后把它删
 * 掉。两个套件共用一个名字，就是**共用同一批表**——于是它们互相覆盖对方
 * 的行，在对方写到一半的时候把对方的表删掉。
 *
 * 这不是理论上的担心。跑两遍套件就够了：
 *
 * ```
 * node tests/backend/door-audit.test.js & node tests/backend/door-audit.test.js
 * ```
 *
 * 用固定名字的时候，其中一个跑着跑着就死了，死在
 * `Duplicate key name 'idx_assets_hash'` 上——**它建表的时候，另一半正在
 * 往同一张表里塞索引**。开发者看到的是一个像产品缺陷的报错，其实是两
 * 个测试在打架。
 *
 * 一次开发者和一次 CI 同时跑，就够踩中。两个工作树（同一份仓库的两份副
 * 本）同时跑，也够踩中——这正是它被发现的方式。
 *
 * ## 这条规则问什么
 *
 * 它读 `tests/backend/` 下每个套件，找**写死的库名**：
 *
 * ```js
 * const SCHEMA = 'dam_contract_door_audit';   // ← 问题
 * const SCHEMA = fixtureSchema('door_audit');  // ← 没问题
 * ```
 *
 * 写死的名字对每一个跑这套件的进程都是**同一个**。唯一的名字不是——
 * 它带着进程号和时间戳，所以两个进程拿到的是两个不同的库。
 *
 * ## 为什么不是「每个套件的名字必须不同」
 *
 * 那样查不出来：两个套件可以各写一个名字，而两个**进程**跑**同一个**套件
 * 照样打架。真正要保证的是**每一次运行**拿到一个自己的库——所以规则查的
 * 是「这个名字是不是随进程变化的」。
 */

import fs from 'node:fs';
import path from 'node:path';

/**
 * 库名的两种写法。
 *
 * 写死的：一个字符串字面量。
 * 唯一的：一次函数调用。
 */
const DECLARATION = /const\s+SCHEMA\s*=\s*(.*);/;

/**
 * 一次调用是不是「每次运行都不一样」的那种。
 *
 * `fixtureSchema('door_audit')` 和 `testSchema('route_table')` 都是——
 * 它们把进程号拼进了名字里。
 *
 * @param {string} expression the text after `const SCHEMA =`
 * @returns {boolean}
 */
function isUniqueName(expression) {
  return /\b(?:fixtureSchema|testSchema)\s*\(/.test(expression);
}

/**
 * 一个文件里的问题。
 *
 * @param {string} source the suite's source
 * @param {string} relative the file's name, for the message
 * @returns {string[]}
 */
export function findFixedSchemaProblemsInSource(source, relative) {
  const problems = [];
  const lines = source.split(/\r?\n/);

  lines.forEach((line, index) => {
    const match = DECLARATION.exec(line);
    if (!match) return;

    const expression = match[1].trim();

    // A name that is not a string literal is not a fixed name — it may be
    // computed, and a computed name is not what this rule is about.
    const literal = /^(['"])(.*)\1$/.exec(expression);
    if (!literal) return;

    // A name that is unique per run is fine, even when it is written out:
    // `dam_contract_x_${process.pid}` says what it is.
    if (/process\.pid/.test(literal[2])) return;

    problems.push(
      `${relative}:${index + 1} — the schema name "${literal[2]}" is the same for every run, ` +
        'so two runs of this suite work in the same tables and pull the ground out from under ' +
        'each other. Name it after the run instead: `fixtureSchema(\'' +
        literal[2].replace(/^dam_(?:contract|test)_/, '') +
        "')`",
    );
  });

  return problems;
}

/**
 * 一个目录里的问题。
 *
 * @param {{dir: string}} input the directory holding the suites
 * @returns {string[]} one line per problem, empty when the suites agree
 */
export function findFixedSchemaProblems({ dir }) {
  const problems = [];

  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return [`the test directory ${dir} could not be read`];
  }

  for (const entry of entries) {
    if (!entry.isFile()) continue;
    if (!entry.name.endsWith('.js')) continue;
    // The helper itself is where the unique names come from — it is not a
    // suite, and it does not declare a schema.
    if (entry.name === 'fixture-schema.js') continue;

    const file = path.join(dir, entry.name);
    const source = fs.readFileSync(file, 'utf8');
    problems.push(...findFixedSchemaProblemsInSource(source, entry.name));
  }

  return problems;
}
