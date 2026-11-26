/**
 * 一个声明了响应体的响应，得真的带那个响应体。
 *
 * ## 为什么这条规则存在
 *
 * API 文档里的响应是一份**承诺**：这个操作会回这个状态码，这个状态码带
 * 这个形状的正文。服务器不这么回，承诺就成了空话。
 *
 * 而空话最坏的形状是**204**。
 *
 * 七个 DELETE 接口答的是 `204 No Content`——没有正文，一个字都没有。
 * 文档写的是 `200` 加一个 `{ok: true}` 的正文。照文档写的调用方会等一个
 * 永远不会来的正文：`response.json()` 在空正文上抛错，而那个错读起来
 * 像「服务器坏了」，不像「这里本来就没有东西可说」。
 *
 * 八分之一的 DELETE 不是这样：`DELETE /api/v1/tenants/{id}` 答 `200`，
 * 带一个真正文——被拆掉的租户、跟着走掉的东西有多少、还有一句「撤不
 * 回来」。那一个的承诺是对的，所以它留着自己的正文，文档也该把正文
 * 写出来。
 *
 * ## 这条规则问什么
 *
 * 对每一个 DELETE，它去读**处理这段代码的函数体**，看它到底回什么：
 *
 *   - `res.status(204).end()` —— 没有正文；
 *   - `res.json(...)` / `res.status(200).json(...)` —— 有正文。
 *
 * 然后它拿这个答案去对文档：文档说有正文而服务器没有，或者文档说没有
 * 正文而服务器有，两边都算问题。
 *
 * ## 为什么只看 DELETE
 *
 * 因为 DELETE 是**唯一一个「删掉了」本来就没有话可说的操作**。POST 和
 * PUT 常常要回一个 `{ok: true}`，而文档怎么写都得由服务器说了算——
 * 那是另一条规则的事（前端契约那条），不是这里的。
 *
 * 先前的一次尝试把范围放到了「所有写着 `200` 加 `{ok: true}` 的响应
 * 块」，结果改掉了十五个——包括那些**真的**会回正文的 POST 和 PUT。
 * 一次只改该改的：这条规则只碰 DELETE。
 */

import fs from 'node:fs';
import path from 'node:path';

/**
 * 把代码里的注释去掉，只留下真正会跑的东西。
 *
 * 一段解释「这里本来就不回正文」的注释里会有 `'200'`；留着它，这条
 * 规则就会把注释当成代码。
 *
 * @param {string} source
 * @returns {string}
 */
export function stripComments(source) {
  let out = '';
  let index = 0;
  const length = source.length;

  while (index < length) {
    const char = source[index];

    // A string or a template literal: copy it through, so a `//` inside it
    // is not mistaken for a comment.
    if (char === '"' || char === "'" || char === '`') {
      const quote = char;
      out += char;
      index += 1;
      while (index < length) {
        out += source[index];
        if (source[index] === '\\') {
          if (index + 1 < length) {
            out += source[index + 1];
            index += 2;
            continue;
          }
          index += 1;
          break;
        }
        if (source[index] === quote) {
          index += 1;
          break;
        }
        index += 1;
      }
      continue;
    }

    if (char === '/' && source[index + 1] === '/') {
      while (index < length && source[index] !== '\n') index += 1;
      continue;
    }

    if (char === '/' && source[index + 1] === '*') {
      index += 2;
      while (index < length && !(source[index] === '*' && source[index + 1] === '/')) {
        index += 1;
      }
      index += 2;
      continue;
    }

    out += char;
    index += 1;
  }

  return out;
}

/**
 * 这一段代码回不回应正文。
 *
 * 认的是**实际那一句**：`.end()` 是没有正文，`.json()` / `.send()` 是
 * 有正文。中间隔着几个字没关系——`res.status(204).end()` 和
 * `res.status(200).json({ ok: true })` 要分得出来。
 *
 * @param {string} body the handler's source
 * @returns {boolean|null} true when it sends a body, false when it does
 *   not, null when it cannot be told
 */
export function sendsBody(body) {
  const source = stripComments(body);

  // The success answer is the **last** one: the early `return`s are the
  // error branches (`if (!tag) return res.status(404).json(...)`), and the
  // answer that matters is the one the handler reaches when it succeeded.
  //
  // So the rule looks at the answers in order and takes the last one. A
  // handler that ends in `.end()` sent nothing; a handler that ends in
  // `.json(...)` sent a body.
  const answers = source.match(/\bres\s*\.\s*(?:status\s*\(\s*\d{3}\s*\)\s*\.\s*)?(end|json|send)\s*\(/g);
  if (answers && answers.length > 0) {
    const last = answers[answers.length - 1];
    return !/\.\s*end\s*\(/.test(last) && !/^\s*end\s*\(/.test(last)
      ? true
      : false;
  }

  return null;
}

/**
 * The handler that answers a DELETE.
 *
 * The route file is found by the path's segments, the same way the route
 * table is built: `/api/v1/assets/{id}` is answered by `assets.js`.
 *
 * @param {string} routePath the path from the specification
 * @param {string} repoRoot the repository root
 * @returns {string|null} the handler's source, or null when it cannot be found
 */
export function findDeleteHandler(routePath, repoRoot) {
  const segments = routePath.split('/').filter(Boolean);
  for (const segment of segments) {
    const file = path.join(repoRoot, 'src', 'server', 'routes', `${segment}.js`);
    if (!fs.existsSync(file)) continue;
    const source = fs.readFileSync(file, 'utf8');
    const body = extractDeleteHandler(source);
    if (body !== null) return body;
  }
  return null;
}

/**
 * The body of the DELETE handler in a route file.
 *
 * @param {string} source the route file
 * @returns {string|null}
 */
function extractDeleteHandler(source) {
  const masked = stripComments(source);
  const marker = /router\s*\.\s*delete\s*\(/;
  const match = marker.exec(masked);
  if (!match) return null;

  // From the `router.delete(` onwards, take the balanced parentheses.
  let depth = 0;
  let start = masked.indexOf('(', match.index);
  let end = start;
  for (let index = start; index < masked.length; index += 1) {
    const char = masked[index];
    if (char === '(') depth += 1;
    else if (char === ')') {
      depth -= 1;
      if (depth === 0) {
        end = index;
        break;
      }
    }
  }
  return masked.slice(start, end + 1);
}

/**
 * The problems in one specification.
 *
 * @param {{spec: object, repoRoot: string}} input
 * @returns {string[]} the problems, empty when the specification holds
 */
export function findDeleteBodyProblems({ spec, repoRoot }) {
  const problems = [];
  const paths = (spec && spec.paths) || {};

  for (const [routePath, item] of Object.entries(paths)) {
    if (!item || typeof item !== 'object') continue;
    const operation = item.delete;
    if (!operation || typeof operation !== 'object') continue;

    const documented = Object.keys(operation.responses || {});
    const documentsABody = documented.some((code) => responseHasBody(operation, code));

    const handler = findDeleteHandler(routePath, repoRoot);
    if (handler === null) continue;

    const actual = sendsBody(handler);
    if (actual === null) continue;

    if (actual === false && documentsABody) {
      problems.push(
        `DELETE ${routePath} — the server answers with no content, but the document ` +
          `promises a body (${documented.filter((code) => responseHasBody(operation, code)).join(', ')}) — ` +
          `a caller written to the document waits for a body that never comes`,
      );
    }
    if (actual === true && !documentsABody) {
      problems.push(
        `DELETE ${routePath} — the server answers with a body, but the document ` +
          `promises none (${documented.join(', ')}) — a caller written to the document ` +
          `throws on an empty answer it was told to expect`,
      );
    }
  }

  return problems;
}

/**
 * Does this documented response carry a body?
 *
 * @param {object} operation the operation
 * @param {string} code the response code
 * @returns {boolean}
 */
function responseHasBody(operation, code) {
  const response = (operation.responses || {})[code];
  if (!response || typeof response !== 'object') return false;
  if (response.content && typeof response.content === 'object') {
    return Object.keys(response.content).length > 0;
  }
  return false;
}
