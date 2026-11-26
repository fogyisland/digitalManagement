/**
 * 夹具：文档写的字段和处理器认的字段得对得上——这条规则要真的咬人。
 *
 * 一条再也不报错的规则，看起来和一条正常的规则一模一样。所以下面几个夹具把
 * 两个方向都钉住：
 *
 *   - `good` —— 文档和处理器说的一致：没有问题；
 *   - `promises-a-field` —— 文档写了一个处理器不认的字段：一条问题；
 *   - `hides-a-field` —— 处理器认了一个文档没写的字段：一条问题；
 *   - `alias` —— `tags` 和 `tag_names` 是同一个意思：没有问题；
 *   - `not-an-update` —— 别的接口有出入：没有问题（这条规则只查改资产的
 *     那几个）。
 *
 * 而且夹具逐条点名**该说的是哪一句**。
 *
 * `promises-a-field` 那个夹具用的正是真事：摄取那扇门的文档写着请求体可以
 * 带一个 `metadata`，处理器压根没读它。调用方发过去，答一个 `200`，资产上
 * 什么都没有。
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as yaml from 'js-yaml';

import { findDocumentedFieldProblems } from './documented-field.js';

/**
 * 一个夹具一个条目：它应该报几条问题，每一条该说的是哪一句话，以及为什么。
 */
export const DOCUMENTED_FIELD_CASES = [
  {
    name: 'good',
    expected: [],
    why: 'the document and the handler name the same fields',
  },
  {
    name: 'promises-a-field',
    expected: ['the document promises a `metadata` field'],
    why: 'the document promised a field the handler does not read',
  },
  {
    name: 'hides-a-field',
    expected: ['the handler accepts a `status` field'],
    why: 'the handler reads a field the document never mentions',
  },
  {
    name: 'alias',
    expected: [],
    why: '`tags` and `tag_names` are the same field under two names',
  },
  {
    name: 'not-an-update',
    expected: [],
    why: 'an interface that is not about changing an asset is not this rule’s business',
  },
  {
    name: 'similar-path',
    expected: [],
    why: 'two routes whose paths share a prefix are two different routes',
  },
];

/**
 * 管理员那扇门的文档。
 *
 * 每个夹具里它都是**对的**：文档和处理器写的是同一批字段。测的那条毛病在
 * 摄取那扇门上，所以这一半保持干净——它出了岔子，那是夹具的错，不是规则的错。
 *
 * @returns {string}
 */
function adminPath() {
  return `  /api/v1/assets/{id}:
    put:
      summary: change an asset
      requestBody:
        required: true
        content:
          application/json:
            schema:
              type: object
              properties:
                title: { type: string }
                description: { type: string }
                category_id: { type: string }
                tag_names: { type: string }
                status: { type: string }
                metadata: { type: object, additionalProperties: true }
      responses:
        '200':
          description: done
`;
}

/**
 * 摄取那扇门的文档。
 *
 * @param {string} name
 * @returns {string}
 */
function ingestPath(name) {
  if (name === 'promises-a-field') {
    // The document promises `metadata`; the handler does not read it.
    return `  /api/ingest/v1/assets/{id}/metadata:
    post:
      summary: fill in what the producer knows
      requestBody:
        required: true
        content:
          application/json:
            schema:
              type: object
              properties:
                title: { type: string }
                description: { type: string }
                tags:
                  oneOf:
                    - { type: array, items: { type: string } }
                    - { type: string }
                tag_names: { type: string }
                category_id: { type: string }
                status: { type: string }
                metadata: { type: object, additionalProperties: true }
      responses:
        '200':
          description: done
`;
  }
  if (name === 'hides-a-field') {
    // The handler reads `status`; the document never says so.
    return `  /api/ingest/v1/assets/{id}/metadata:
    post:
      summary: fill in what the producer knows
      requestBody:
        required: true
        content:
          application/json:
            schema:
              type: object
              properties:
                title: { type: string }
                description: { type: string }
                tags:
                  oneOf:
                    - { type: array, items: { type: string } }
                    - { type: string }
                tag_names: { type: string }
                category_id: { type: string }
      responses:
        '200':
          description: done
`;
  }
  if (name === 'alias') {
    // Both names are written down and both are read: the same field.
    return `  /api/ingest/v1/assets/{id}/metadata:
    post:
      summary: fill in what the producer knows
      requestBody:
        required: true
        content:
          application/json:
            schema:
              type: object
              properties:
                title: { type: string }
                description: { type: string }
                tags:
                  oneOf:
                    - { type: array, items: { type: string } }
                    - { type: string }
                tag_names: { type: string }
      responses:
        '200':
          description: done
`;
  }
  if (name === 'not-an-update') {
    // A route that is not about changing an asset. The rule is not its
    // business.
    return `  /api/ingest/v1/events:
    post:
      summary: report an event
      requestBody:
        required: true
        content:
          application/json:
            schema:
              type: object
              properties:
                event: { type: string }
                something_else: { type: string }
      responses:
        '202':
          description: taken
`;
  }
  if (name === 'similar-path') {
    // Two routes whose paths share a prefix: `/assets/:id` and
    // `/assets/:id/metadata`. They are two different routes with two
    // different sets of fields, and the rule must not read one as the
    // other.
    return `  /api/ingest/v1/assets/{id}:
    post:
      summary: change an asset
      requestBody:
        required: true
        content:
          application/json:
            schema:
              type: object
              properties:
                title: { type: string }
      responses:
        '200':
          description: done
  /api/ingest/v1/assets/{id}/metadata:
    post:
      summary: fill in what the producer knows
      requestBody:
        required: true
        content:
          application/json:
            schema:
              type: object
              properties:
                title: { type: string }
                metadata: { type: object, additionalProperties: true }
      responses:
        '200':
          description: done
`;
  }
  return `  /api/ingest/v1/assets/{id}/metadata:
    post:
      summary: fill in what the producer knows
      requestBody:
        required: true
        content:
          application/json:
            schema:
              type: object
              properties:
                title: { type: string }
                description: { type: string }
                tags:
                  oneOf:
                    - { type: array, items: { type: string } }
                    - { type: string }
                tag_names: { type: string }
                category_id: { type: string }
                status: { type: string }
      responses:
        '200':
          description: done
`;
}

/**
 * 规格文件那一半。
 *
 * @param {string} name
 * @returns {string}
 */
function specSource(name) {
  return `openapi: 3.0.3
info:
  title: Fixture
  version: '1.0'
paths:
${ingestPath(name)}${adminPath()}`;
}

/**
 * 处理代码那一半。
 *
 * 每个处理器文件各写各的：规则是按**文件**读的，所以一个文件里塞两个接口
 * 的字段，测的就不是规则而是文件了。
 *
 * @param {string} name
 * @param {string} which 'ingest' or 'assets'
 * @returns {string}
 */
function handlerSource(name, which) {
  const isIngest = which === 'ingest';

  const admin = `'use strict';

const express = require('express');

function createAssetsRouter({ db }) {
  const router = express.Router();

  router.put('/assets/:id', asyncHandler(async (req, res) => {
    const body = req.body || {};
    const { title, description, category_id, tag_names, status, metadata } = body;
    db.prepare('UPDATE assets SET title = ? WHERE id = ?').run(title, req.params.id);
    return res.json({ id: req.params.id });
  }));

  return router;
}

module.exports = createAssetsRouter;
`;

  if (!isIngest) return admin;

  if (name === 'promises-a-field') {
    // The document promises `metadata`; the handler does not read it.
    return `'use strict';

const express = require('express');

function createIngestRouter({ db }) {
  const router = express.Router();

  router.post('/assets/:id/metadata', asyncHandler(async (req, res) => {
    const body = req.body || {};
    const { title, description, tags, tag_names, category_id, status } = body;
    db.prepare('UPDATE assets SET title = ? WHERE id = ?').run(title, req.params.id);
    return res.json({ id: req.params.id });
  }));

  return router;
}

module.exports = createIngestRouter;
`;
  }

  if (name === 'hides-a-field') {
    // The handler reads `status`; the document never says so.
    return `'use strict';

const express = require('express');

function createIngestRouter({ db }) {
  const router = express.Router();

  router.post('/assets/:id/metadata', asyncHandler(async (req, res) => {
    const body = req.body || {};
    const { title, description, tags, tag_names, category_id, status } = body;
    db.prepare('UPDATE assets SET title = ? WHERE id = ?').run(title, req.params.id);
    return res.json({ id: req.params.id });
  }));

  return router;
}

module.exports = createIngestRouter;
`;
  }

  if (name === 'alias') {
    // Both names are read: the same field under two names.
    return `'use strict';

const express = require('express');

function createIngestRouter({ db }) {
  const router = express.Router();

  router.post('/assets/:id/metadata', asyncHandler(async (req, res) => {
    const body = req.body || {};
    const { title, description, tags, tag_names } = body;
    db.prepare('UPDATE assets SET title = ? WHERE id = ?').run(title, req.params.id);
    return res.json({ id: req.params.id });
  }));

  return router;
}

module.exports = createIngestRouter;
`;
  }

  if (name === 'not-an-update') {
    // A route that is not about changing an asset. The rule is not its
    // business — but the ingest router file has to exist and hold the
    // route, because the rule reads the file, not the route.
    return `'use strict';

const express = require('express');

function createIngestRouter({ db }) {
  const router = express.Router();

  router.post('/events', asyncHandler(async (req, res) => {
    const body = req.body || {};
    const { event, something_else } = body;
    db.prepare('INSERT INTO events (name) VALUES (?)').run(event);
    return res.status(202).json({ taken: true });
  }));

  return router;
}

module.exports = createIngestRouter;
`;
  }

  if (name === 'similar-path') {
    // Two routes whose paths share a prefix, in the same file, with two
    // different sets of fields. The rule must read each one as itself.
    return `'use strict';

const express = require('express');

function createIngestRouter({ db }) {
  const router = express.Router();

  router.post('/assets/:id', asyncHandler(async (req, res) => {
    const body = req.body || {};
    const { title } = body;
    db.prepare('UPDATE assets SET title = ? WHERE id = ?').run(title, req.params.id);
    return res.json({ id: req.params.id });
  }));

  router.post('/assets/:id/metadata', asyncHandler(async (req, res) => {
    const body = req.body || {};
    const { title, metadata } = body;
    db.prepare('UPDATE assets SET title = ? WHERE id = ?').run(title, req.params.id);
    return res.json({ id: req.params.id });
  }));

  return router;
}

module.exports = createIngestRouter;
`;
  }

  return `'use strict';

const express = require('express');

function createIngestRouter({ db }) {
  const router = express.Router();

  router.post('/assets/:id/metadata', asyncHandler(async (req, res) => {
    const body = req.body || {};
    const { title, description, tags, tag_names, category_id, status } = body;
    db.prepare('UPDATE assets SET title = ? WHERE id = ?').run(title, req.params.id);
    return res.json({ id: req.params.id });
  }));

  return router;
}

module.exports = createIngestRouter;
`;
}
/**
 * 把一个夹具搭成一个小仓库。
 *
 * 规则是按**仓库里的路径**找处理器的，所以夹具得把那两个文件放在它们真正的
 * 位置——否则测的就不是规则，而是路径了。
 *
 * @param {string} name
 * @returns {string} the root of the throw-away tree
 */
function buildFixture(name) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), `dam-documented-field-${name}-`));
  const routeDir = path.join(root, 'src', 'server', 'routes');
  fs.mkdirSync(routeDir, { recursive: true });
  fs.writeFileSync(path.join(routeDir, 'ingest.js'), handlerSource(name, 'ingest'), 'utf8');
  fs.writeFileSync(path.join(routeDir, 'assets.js'), handlerSource(name, 'assets'), 'utf8');
  return root;
}

/**
 * 跑一遍夹具，把行为不对的那些说出来。
 *
 * @returns {string[]} one line per mismatch, empty when the rule holds
 */
export function findDocumentedFieldFixtureProblems() {
  const problems = [];
  for (const testCase of DOCUMENTED_FIELD_CASES) {
    const root = buildFixture(testCase.name);
    try {
      // The specification is parsed here rather than read from disk: the
      // rule takes a parsed specification, and a fixture that had to be a
      // file to be tested would be testing the reader, not the rule.
      const spec = yaml.load(specSource(testCase.name));
      const found = findDocumentedFieldProblems({ spec, repoRoot: root });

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
