/**
 * 夹具：一个承诺了正文的响应，得真的带那个正文——这条规则要真的咬人。
 *
 * 一条再也不报错的规则，看起来和一条正常的规则一模一样。所以下面几个夹具把
 * 两个方向都钉住：
 *
 *   - `good` —— 服务器和文档说的一致：没有问题；
 *   - `promises-body` —— 文档说有正文，服务器没有：一条问题；
 *   - `hides-body` —— 服务器有正文，文档说没有：一条问题；
 *   - `not-a-delete` —— POST 也回正文，但这条规则不管它：没有问题。
 *
 * 而且夹具逐条点名**该说的是哪一句**。
 *
 * `promises-body` 那个夹具用的正是真事：七个 DELETE 接口答的是
 * `204 No Content`，文档写的是 `200` 加一个 `{ok: true}`。照文档写的
 * 调用方会等一个永远不会来的正文。
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as yaml from 'js-yaml';

import { findDeleteBodyProblems } from './delete-body.js';

/**
 * 一个夹具一个条目：它应该报几条问题，每一条该说的是哪一句话，以及为什么。
 */
export const DELETE_BODY_CASES = [
  {
    name: 'good',
    expected: [],
    why: 'the document and the server agree about the body',
  },
  {
    name: 'promises-body',
    expected: ['the server answers with no content, but the document promises a body'],
    why: "the document promised a body the server's 204 never sends",
  },
  {
    name: 'hides-body',
    expected: ['the server answers with a body, but the document promises none'],
    why: 'the server sends a body the document told the caller not to expect',
  },
  {
    name: 'not-a-delete',
    expected: [],
    why: 'a POST that answers with a body is not this rule’s business',
  },
];

/**
 * 规格文件那一半。
 *
 * @param {string} name
 * @returns {string}
 */
function specSource(name) {
  if (name === 'hides-body') {
    // The server sends a body; the document says 204 and nothing else.
    return `openapi: 3.0.3
info:
  title: Fixture
  version: '1.0'
paths:
  /api/v1/things/{id}:
    delete:
      summary: remove a thing
      responses:
        '204':
          description: gone
        '404':
          \$ref: '#/components/responses/NotFound'
`;
  }
  if (name === 'not-a-delete') {
    // A POST that answers with a body. The rule is about DELETEs.
    return `openapi: 3.0.3
info:
  title: Fixture
  version: '1.0'
paths:
  /api/v1/things:
    post:
      summary: make a thing
      responses:
        '201':
          description: made
          content:
            application/json:
              schema:
                type: object
                properties:
                  ok: { type: boolean }
`;
  }
  if (name === 'promises-body') {
    // The real defect: the document promises a body the 204 never sends.
    return `openapi: 3.0.3
info:
  title: Fixture
  version: '1.0'
paths:
  /api/v1/things/{id}:
    delete:
      summary: remove a thing
      responses:
        '200':
          description: gone
          content:
            application/json:
              schema:
                type: object
                properties:
                  ok: { type: boolean }
        '404':
          \$ref: '#/components/responses/NotFound'
`;
  }
  return `openapi: 3.0.3
info:
  title: Fixture
  version: '1.0'
paths:
  /api/v1/things/{id}:
    delete:
      summary: remove a thing
      responses:
        '204':
          description: gone
        '404':
          \$ref: '#/components/responses/NotFound'
`;
}

/**
 * 处理代码那一半。
 *
 * @param {string} name
 * @returns {string}
 */
function handlerSource(name) {
  if (name === 'hides-body') {
    // The server sends a body the document said not to expect.
    return `'use strict';

const express = require('express');

function createThingsRouter({ db }) {
  const router = express.Router();

  router.delete('/things/:id', asyncHandler(async (req, res) => {
    if (!req.params.id) return res.status(404).json({ detail: 'Not found' });
    db.prepare('DELETE FROM things WHERE id = ?').run(req.params.id);
    return res.status(200).json({ removed: 1 });
  }));

  return router;
}

module.exports = createThingsRouter;
`;
  }
  if (name === 'not-a-delete') {
    // A POST that answers with a body — not this rule's business.
    return `'use strict';

const express = require('express');

function createThingsRouter({ db }) {
  const router = express.Router();

  router.post('/things', asyncHandler(async (req, res) => {
    if (!req.body) return res.status(400).json({ detail: 'body required' });
    db.prepare('INSERT INTO things (id) VALUES (?)').run(req.body.id);
    return res.status(201).json({ ok: true });
  }));

  return router;
}

module.exports = createThingsRouter;
`;
  }
  return `'use strict';

const express = require('express');

function createThingsRouter({ db }) {
  const router = express.Router();

  router.delete('/things/:id', asyncHandler(async (req, res) => {
    if (!req.params.id) return res.status(404).json({ detail: 'Not found' });
    db.prepare('DELETE FROM things WHERE id = ?').run(req.params.id);
    return res.status(204).end();
  }));

  return router;
}

module.exports = createThingsRouter;
`;
}

/**
 * 把一个夹具搭成一个小仓库。
 *
 * @param {string} name
 * @returns {string} the root of the throw-away tree
 */
function buildFixture(name) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), `dam-delete-body-${name}-`));
  const routeDir = path.join(root, 'src', 'server', 'routes');
  fs.mkdirSync(routeDir, { recursive: true });
  fs.writeFileSync(path.join(routeDir, 'things.js'), handlerSource(name), 'utf8');
  return root;
}

/**
 * 跑一遍夹具，把行为不对的那些说出来。
 *
 * @returns {string[]} one line per mismatch, empty when the rule holds
 */
export function findDeleteBodyFixtureProblems() {
  const problems = [];
  for (const testCase of DELETE_BODY_CASES) {
    const root = buildFixture(testCase.name);
    try {
      // The specification is parsed here rather than read from disk: the
      // rule takes a parsed specification, and a fixture that had to be a
      // file to be tested would be testing the reader, not the rule.
      const spec = yaml.load(specSource(testCase.name));
      const found = findDeleteBodyProblems({ spec, repoRoot: root });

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

