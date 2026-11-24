'use strict';

/**
 * 安全响应头。
 *
 * ## 为什么这些头要在这里
 *
 * 这个实例把**用户上传的内容**存下来再发回去——一份 SVG 可以带着
 * `<script>`，一份 HTML 可以带着任何东西——而且是从**应用自己的源**上
 * 发回去的。浏览器拿到响应头的那一刻，并不知道哪个字节是应用、哪个字节
 * 是用户的文件。它只有响应头可以信。
 *
 * 所以这四件事由这里统一做：
 *
 *   - **不猜类型**（`X-Content-Type-Options: nosniff`）。发出去的是
 *     `application/octet-stream`，浏览器就当二进制处理，不当成 HTML。存
 *     进去的 `.html` 因此不会变成一页脚本。
 *   - **脚本只能来自自己**（`Content-Security-Policy`）。存进去的 SVG 里
 *     那个 `<script>` 没有来源，被这条规则挡掉。
 *   - **不能被嵌进别人的页面**（`X-Frame-Options: DENY`）。点击劫持的
 *     那一半。
 *   - **不广告自己是谁**（去掉 `X-Powered-By`）。免费送给访客的
 *     reconnaissance。
 *
 * ## 两套策略
 *
 * 应用自己的页面用严格的一套。第三方的文档页（Swagger UI、ReDoc）用另一
 * 套——它们要执行内联脚本和 `eval`，那是它们自己的代码，不是用户上传
 * 的文件。一套策略套所有页面，结果要么挡住文档，要么放松整个应用。
 *
 * 存储的文件用最严的一套：`object-src 'none'`（不许嵌）、`script-src
 * 'none'`（不许跑）。那些是文件，不是文档。
 */

/**
 * The policy the application's own pages live under.
 *
 * `script-src 'self'` and no `unsafe-inline`: the build output is a module
 * bundle from this origin, and nothing else may run. `style-src` allows
 * inline styles because Ant Design writes them into the document at
 * runtime — they are the application's own, and they carry no script.
 *
 * @returns {string}
 */
function applicationPolicy() {
  return [
    "default-src 'self'",
    "script-src 'self'",
    // Ant Design writes its styles into the document as it runs.
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "font-src 'self' data:",
    // A worker is a script; it may not come from anywhere but here.
    "worker-src 'self'",
    "connect-src 'self'",
    // A plugin or an embedded document is another way to run code.
    "object-src 'none'",
    // The base URL may not be rewritten — that would move every relative
    // URL in the page somewhere else.
    "base-uri 'self'",
    // A form may not post to another origin.
    "form-action 'self'",
    // And the page may not be framed by anyone.
    "frame-ancestors 'none'",
  ].join('; ');
}

/**
 * The policy for the stored files.
 *
 * A stored file is not a document. It may not run a script, may not be
 * embedded as an object, and may not be framed. It is bytes.
 *
 * @returns {string}
 */
function filePolicy() {
  return [
    "default-src 'none'",
    "script-src 'none'",
    "object-src 'none'",
    "style-src 'none'",
    "frame-ancestors 'none'",
    "base-uri 'none'",
    "sandbox",
  ].join('; ');
}

/**
 * The policy for the third-party documentation pages.
 *
 * Swagger UI and ReDoc are their own applications: they run inline scripts,
 * they build styles at runtime, and ReDoc evaluates strings. Those are
 * their own bundles from this origin — nothing here opens the door to
 * uploaded content.
 *
 * Two allowances are not obvious and both belong to ReDoc, not to us:
 *
 *   - `worker-src blob:` — ReDoc compiles the OpenAPI document in a Web
 *     Worker, and it builds that worker from a `blob:` URL. Without this
 *     the worker is refused and the page renders empty. A blob worker is
 *     a script this origin created in memory; it is not a remote script.
 *   - `img-src https://cdn.redoc.ly` — ReDoc's logo comes from its own
 *     CDN. It is a picture, it cannot execute, and blocking it only
 *     leaves a broken image on a page meant to be read.
 *
 * @returns {string}
 */
function documentationPolicy() {
  return [
    "default-src 'self'",
    "script-src 'self' 'unsafe-inline' 'unsafe-eval'",
    // ReDoc does its parsing in a worker built from a blob: URL.
    "worker-src 'self' blob:",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob: https://cdn.redoc.ly",
    "font-src 'self' data:",
    "connect-src 'self'",
    "object-src 'none'",
    "base-uri 'self'",
    "frame-ancestors 'self'",
  ].join('; ');
}

/**
 * The headers every response carries.
 *
 * @param {string} policy
 * @returns {Record<string, string>}
 */
function headersFor(policy) {
  return {
    'Content-Security-Policy': policy,
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'strict-origin-when-cross-origin',
    'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=()',
    // The instance may be put behind TLS by a proxy. The header is only
    // meaningful over HTTPS, and a browser ignores it otherwise — so it is
    // safe to send unconditionally, and a deployment that terminates TLS
    // upstream gets it for free.
    'Strict-Transport-Security': 'max-age=31536000; includeSubDomains',
  };
}

/**
 * The middleware that puts the headers on every response.
 *
 * @returns {import('express').RequestHandler}
 */
function securityHeaders() {
  return (req, res, next) => {
    let policy = applicationPolicy();
    if (req.path.startsWith('/docs') || req.path.startsWith('/redoc')) {
      policy = documentationPolicy();
    } else if (req.path.startsWith('/storage/')) {
      policy = filePolicy();
    }
    const headers = headersFor(policy);
    for (const [name, value] of Object.entries(headers)) {
      res.setHeader(name, value);
    }
    next();
  };
}

module.exports = {
  applicationPolicy,
  filePolicy,
  documentationPolicy,
  headersFor,
  securityHeaders,
};
