'use strict';

/**
 * 前端构建产物的静态服务。
 *
 * ## 为什么这一个文件要单来
 *
 * 原来这段逻辑写在 `server.js` 里——十几行，夹在路由装配的中间。它有两个
 * 问题：
 *
 *   - **测不到**。`server.js` 只有数据库连得上才会 `listen`，所以任何关于
 *     静态服务策略的检查都得先造一个数据库出来。而"响应头是什么"这件事
 *     跟数据库一点关系都没有。
 *   - **策略是隐式的**。缓存多久、哪些文件可以永久缓存、哪些必须重新验证，
 *     散在 `setHeaders` 的几行 `if` 里，没有人能一眼看出这份规则。
 *
 * 所以规则搬到这里，代码在这里，内容也在这里。
 *
 * ## 缓存规则
 *
 * 两条规则，一正一反：
 *
 *   - **外壳（`index.html`）不缓存**。它写着本次构建的哈希文件名。一份被
 *     缓存的外壳指向下一次构建删掉的文件，浏览器报的是
 *     "Failed to fetch dynamically imported module"——一个看起来像代码坏了、
 *     实际是缓存坏了的故障。所以外壳走 `no-cache`：可以存，但每次都要问
 *     一次服务器。
 *   - **带哈希的产物永久缓存**。文件名里的哈希就是内容本身（`index-CK2UFpxx.js`
 *     里的 `CK2UFpxx`）。内容变了，名字就变了，所以这个 URL 指向的内容
 *     **永远不会变**。`immutable` 就是浏览器为这种情况准备的那个词：存下来，
 *     不要再来问。
 *
 * 这条规则在小机器上是实打实的省钱：前端一共 1.5 MB，其中 antd 那一个
 * chunk 就占 1049 KB。`max-age=3600` 意味着每个访客每小时都要重新下载
 * 这一兆；`immutable` 意味着每个访客只下一次。
 *
 * ## 为什么必须看文件名
 *
 * `immutable` 是个重诺：浏览器拿到它就**不会**再问服务器，这个 URL 指向的
 * 东西在这一年里不会变。所以它只发给**名字里带内容哈希**的文件。
 *
 * `dist/` 里还有别的东西：`favicon.svg` 没有哈希（改一次就换一个图，但名字
 * 不变），它拿到 `immutable` 就意味着改了图标，浏览器一年都不认。
 *
 * 判断哈希在不在名字里，看 Vite 的命名：`<name>-<hash>.<ext>`。哈希是
 * 8 到 16 位的 base64url 字符（`[A-Za-z0-9_-]`）。所以规则是：文件名去掉
 * 扩展名之后，最后一段形如 `-<8到16位base64url>`，才算带哈希。
 */

/**
 * The file's name, without its directory.
 *
 * `express.static` hands `setHeaders` the **absolute filesystem path**, and
 * on Windows that path uses backslashes: `E:\app\dist\index.html`. Splitting
 * on `/` alone would hand back the whole path as the "name", and the rules
 * below would never match anything. So both separators are handled.
 *
 * @param {string} filePath
 * @returns {string}
 */
function fileNameOf(filePath) {
  const normalized = filePath.replace(/\\/g, '/');
  return normalized.slice(normalized.lastIndexOf('/') + 1);
}

/**
 * The extension Vite gives its content-hashed files.
 *
 * @param {string} filePath
 * @returns {string} the extension, without the dot
 */
function extensionOf(filePath) {
  const name = fileNameOf(filePath);
  const dot = name.lastIndexOf('.');
  return dot === -1 ? '' : name.slice(dot + 1).toLowerCase();
}

/**
 * Whether the file's name carries a content hash.
 *
 * The test is the name Vite gives: `<name>-<hash>.<ext>`, where the hash is
 * 8 to 16 base64url characters. `index-CK2UFpxx.js` has one; `favicon.svg`
 * does not; `Login-D_eAtHVy.js` has one (`D_eAtHVy` is 8 characters).
 *
 * @param {string} filePath
 * @returns {boolean}
 */
function hasContentHash(filePath) {
  const name = fileNameOf(filePath);
  const dot = name.lastIndexOf('.');
  const stem = dot === -1 ? name : name.slice(0, dot);
  // The hash is the last segment after the final dash.
  const dash = stem.lastIndexOf('-');
  if (dash === -1) return false;
  const hash = stem.slice(dash + 1);
  if (hash.length < 8 || hash.length > 16) return false;
  return /^[A-Za-z0-9_-]+$/.test(hash);
}

/**
 * The `Cache-Control` for one file.
 *
 * @param {string} filePath the path of the file being served
 * @returns {string} the header value
 */
function cacheControlFor(filePath) {
  const name = fileNameOf(filePath);

  // The shell names the hashed chunks. A cached copy of it points at files
  // the next build deleted, and the application then breaks with "Failed
  // to fetch dynamically imported module" — so the shell is never cached.
  // `no-cache` still allows storing it; it just requires revalidation, which
  // is one cheap request against one small file.
  if (name === 'index.html') {
    return 'no-cache';
  }

  // A hashed file never changes under its own name.
  if (hasContentHash(filePath)) {
    return 'public, max-age=31536000, immutable';
  }

  // Anything else — `favicon.svg`, and whatever else lands in `dist/` that
  // is not a hashed product — is revalidated each time. It is small, and
  // getting it wrong would pin an old file forever.
  return 'public, max-age=3600, must-revalidate';
}

/**
 * The `express.static` options for the build output.
 *
 * @returns {import('express').ServeStaticOptions}
 */
function staticOptions() {
  return {
    // The fallback value for anything that is not the shell and not a
    // hashed product. `cacheControlFor` overrides it per file.
    maxAge: '1h',
    setHeaders(res, filePath) {
      res.setHeader('Cache-Control', cacheControlFor(filePath));
    },
  };
}

module.exports = {
  cacheControlFor,
  extensionOf,
  hasContentHash,
  staticOptions,
};
