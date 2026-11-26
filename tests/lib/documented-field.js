/**
 * 文档承诺的字段，处理器得真的用它。
 *
 * ## 为什么这条规则存在
 *
 * `POST /api/ingest/v1/assets/{id}/metadata` 的文档写着请求体可以带一个
 * `metadata` 对象。处理器确实从请求体里把 `metadata` 取了出来——然后**没有
 * 用它**。
 *
 * 于是这扇门做了它唯一该做的事的反面：外部系统跑完图，回头把「这张图是
 * 怎么来的」补回来——工作流、采样器、步数——那是这扇门存在的**全部理由**。
 * 处理器把它接住，扔掉，答一个 `200`。调用方拿不到任何错误提示，因为没有
 * 错；它只知道「补好了」。资产上什么都没有。
 *
 * 一份**说谎的文档**，比一份没有文档更坏：没有文档的调用方会自己去看代码，
 * 说了谎的调用方会相信它。
 *
 * 同一类毛病还有另一半：处理器接受、文档没写的字段。`tags`、`tag_names`、
 * `category_id`、`status` 四个都是这样——代码认，文档不说。于是照文档写的
 * 调用方永远不会用上它们。
 *
 * ## 这条规则问什么
 *
 * 对那几个**改资产的**接口，它拿两边的白名单对齐：
 *
 *   1. 从处理器的解构语句里读出它认的字段
 *      （`const { title, description, tags, tag_names, category_id, status,
 *      metadata } = body`）；
 *   2. 从文档的请求体 `properties` 里读出它写的字段；
 *   3. 两边必须**一样多、一样是谁**。
 *
 * 文档写了而处理器不认 → 文档在撒谎。
 * 处理器认而文档没写 → 文档漏了。
 *
 * ## 为什么是「一样」而不是「文档 ⊇ 处理器」
 *
 * 因为文档多写的那一条正是这个毛病本身。文档里那个 `metadata` 之所以能
 * 写进去，多半正是因为它看着像「这扇门该有的东西」——而那正是它一直没
 * 做的事。少写一条，调用方照样能用；写错一条，调用方会信。
 *
 * ## 为什么查这几个接口
 *
 * 改资产的那几个接口是**同一个动作的几扇门**：管理员的 HTTP 门、MCP 那
 * 扇门、外部接入的门。它们走的是同一套库函数（`updateAsset`），所以它们
 * 该认的字段是同一批——三扇门对不上，就是其中一扇在说谎。
 *
 * 只查这一个动作：多查别的会把这条规则变成一张永远填不满的清单。
 */

import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const yaml = require('js-yaml');

/**
 * 这条规则查的接口：文档里的路径 → 处理器的文件。
 *
 * `handlers` 是**文件**而不是函数名：一个处理器文件里常有好几个路由，
 * 按文件去找解构语句更容易定位到「这个接口的那一段」。
 */
const SURFACES = [
  {
    label: 'POST /api/ingest/v1/assets/{id}/metadata',
    specPath: ['paths', '/api/ingest/v1/assets/{id}/metadata', 'post'],
    handlerFile: ['src', 'server', 'routes', 'ingest.js'],
    // 处理器里那个路由的地址。
    routePath: '/assets/:id/metadata',
    // 这扇门把标签叫 `tags` 也叫 `tag_names`——两个名字说的是一件事，
    // 文档里两个都写着，所以两个都算它认的。
    aliasGroups: [['tags', 'tag_names']],
  },
  {
    label: 'PUT /api/v1/assets/{id}',
    specPath: ['paths', '/api/v1/assets/{id}', 'put'],
    handlerFile: ['src', 'server', 'routes', 'assets.js'],
    routePath: '/assets/:id',
    aliasGroups: [],
  },
];

/**
 * 一个路由的**那一段**源码。
 *
 * 一个处理器文件里常有好几个路由，每一个都从请求体里解构字段。只看整个文
 * 件，就把别的路由的字段算到这个路由头上——于是「事件」那个路由解构的
 * `event` 会算成「改资产」那个路由的字段，规则报出一个不是问题的问题。
 *
 * 所以它先找到路由注册的地方，再往下读到**下一个**路由注册为止。
 *
 * 路由注册有两种写法，两种都得认：
 *
 * ```js
 * router.put('/assets/:id', writeRequired(db), asyncHandler(async (req, res) => {
 * router.post(
 *   '/assets/:id/metadata',
 *   apiKeyRequired(db, 'write'),
 *   asyncHandler(async (req, res) => {
 * ```
 *
 * 前一种路径和 `router.` 在同一行，后一种路径换到了下一行。所以它找的
 * 不是「路径字面量在哪儿」，而是「`router.` 出现在哪儿」——从那一行往下看
 * 几行，找到那个路径为止。
 *
 * @param {string} source the handler file's source
 * @param {string} routePath the route's path, as it is written in the code
 * @returns {string[]} the lines of that route's block
 */
export function routeBlock(source, routePath) {
  const lines = source.split(/\r?\n/);
  // The path, in quotes, and **only** that path — `'/assets/:id'` must not
  // match `'/assets/:id/metadata'`, which is a different route. So after the
  // closing quote there must be nothing that continues the path: no `/`, no
  // word character. What may follow is a comma, a closing parenthesis, the
  // end of the line — anything that ends the path.
  const escaped = routePath.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const quoted = new RegExp(`'${escaped}'(?![\\w/:-])`);
  const registration = /router\.(get|post|put|patch|delete)\s*\(/;

  // Where the route is registered. The path may sit on the same line as the
  // `router.` call or on one of the lines right after it.
  //
  // The search stops at the next route's registration: a path belonging to
  // the *next* route is not this one, and taking it would make this route
  // look like it reads the next route's fields.
  let start = -1;
  for (let index = 0; index < lines.length && start === -1; index += 1) {
    if (!registration.test(lines[index])) continue;
    for (let look = index; look <= index + 3 && look < lines.length; look += 1) {
      if (registration.test(lines[look]) && look !== index) break;
      if (quoted.test(lines[look])) {
        start = index;
        break;
      }
    }
  }
  if (start === -1) return [];

  // The block ends where the next route begins.
  let end = lines.length;
  for (let index = start + 1; index < lines.length; index += 1) {
    if (registration.test(lines[index])) {
      end = index;
      break;
    }
  }

  return lines.slice(start, end);
}

/**
 * 从一行解构语句里读出字段名。
 *
 * 它认的是 `const { a, b, c } = body` 和 `const { a, b } = body || {}`
 * 两种写法——第二个是「请求体可能没有」，意思一样。
 *
 * @param {string} line
 * @returns {string[]}
 */
export function fieldsFromDestructuring(line) {
  const match = /const\s*\{([^}]*)\}\s*=\s*body\b/.exec(line);
  if (!match) return [];
  return match[1]
    .split(',')
    .map((name) => name.trim())
    .filter((name) => /^[a-z_][a-z0-9_]*$/i.test(name));
}

/**
 * 一组别名里的字段，算作**一个**字段。
 *
 * @param {string[]} fields
 * @param {string[][]} aliasGroups
 * @returns {Set<string>} the canonical name of each field
 */
function canonicalize(fields, aliasGroups) {
  const canonical = new Set();
  for (const field of fields) {
    const group = aliasGroups.find((names) => names.includes(field));
    canonical.add(group ? group[0] : field);
  }
  return canonical;
}

/**
 * 处理器认的字段。
 *
 * 它读的是**处理器自己的源码**，不在这里另抄一份——抄一份的话，处理器改
 * 了，这条规则会继续拿着一份过期的清单说「没问题」。
 *
 * 而且它只看**那个路由的那一段**：同一个文件里别的路由解构的字段不算数。
 *
 * @param {string} source the handler file's source
 * @param {string} routePath the route's path, as it is written in the code
 * @returns {string[]}
 */
export function handlerFields(source, routePath) {
  const block = routeBlock(source, routePath);
  const found = [];
  for (const line of block) {
    found.push(...fieldsFromDestructuring(line));
  }
  return Array.from(new Set(found));
}

/**
 * 文档写的字段。
 *
 * @param {object} spec the parsed OpenAPI document
 * @param {string[]} specPath the path into the document
 * @returns {string[]}
 */
export function specFields(spec, specPath) {
  let node = spec;
  for (const key of specPath) {
    if (!node || typeof node !== 'object') return [];
    node = node[key];
  }
  const properties =
    node &&
    node.requestBody &&
    node.requestBody.content &&
    node.requestBody.content['application/json'] &&
    node.requestBody.content['application/json'].schema &&
    node.requestBody.content['application/json'].schema.properties;
  if (!properties || typeof properties !== 'object') return [];
  return Object.keys(properties);
}

/**
 * 一个接口上的问题。
 *
 * @param {{label: string, specPath: string[], handlerFile: string, aliasGroups: string[][]}} surface
 * @param {object} spec
 * @param {string} repoRoot
 * @returns {string[]}
 */
function problemsForSurface(surface, spec, repoRoot) {
  const problems = [];

  const handlerPath = path.join(repoRoot, ...surface.handlerFile);
  let source;
  try {
    source = fs.readFileSync(handlerPath, 'utf8');
  } catch {
    problems.push(
      `${surface.label} — the handler ${surface.handlerFile.join('/')} could not be read, ` +
        'so the rule could not tell what it accepts',
    );
    return problems;
  }

  const handler = canonicalize(handlerFields(source, surface.routePath), surface.aliasGroups);
  const documented = canonicalize(specFields(spec, surface.specPath), surface.aliasGroups);

  // The route is not in this file at all. Then there is nothing to compare:
  // the route may live somewhere else, or not exist at all — and "the
  // document promises a route the server does not have" is another rule's
  // business, not this one's. So this surface says nothing.
  if (handler.size === 0) return problems;

  // 文档写了而处理器不认：文档在撒谎。
  for (const field of documented) {
    if (!handler.has(field)) {
      problems.push(
        `${surface.label} — the document promises a \`${field}\` field, but the handler does ` +
          'not read one. A caller written to the document sends it and it is dropped: the ' +
          'answer is a success and nothing happened. Either read the field or take it out of ' +
          'the document.',
      );
    }
  }

  // 处理器认而文档没写：文档漏了。
  for (const field of handler) {
    if (!documented.has(field)) {
      problems.push(
        `${surface.label} — the handler accepts a \`${field}\` field, but the document does ` +
          'not mention it. A caller written to the document never finds out it exists.',
      );
    }
  }

  return problems;
}

/**
 * 规则本体。
 *
 * @param {{spec: object, repoRoot: string}} input
 * @returns {string[]} one line per problem, empty when the document and the code agree
 */
export function findDocumentedFieldProblems({ spec, repoRoot }) {
  const problems = [];
  for (const surface of SURFACES) {
    problems.push(...problemsForSurface(surface, spec, repoRoot));
  }
  return problems;
}
