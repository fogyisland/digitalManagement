'use strict';

/**
 * 前端构建产物的缓存策略。
 *
 * ## 为什么这条套件存在
 *
 * 部署的机器不一定宽裕。前端构建产物一共 1.5 MB，其中 antd 那一个 chunk
 * 就占 1049 KB。缓存规则决定这 1.5 MB 每个访客要下载几次。
 *
 * 原来的规则是所有东西都 `max-age=3600`——一小时。那意味着：
 *
 *   - 一个每小时回来一次的访客，每小时重新下载 1.5 MB；
 *   - 一年下来，这个 chunk 被下载了几百次，而它的内容一个字都没变。
 *
 * 而构建产物的文件名里带着**内容哈希**（`index-CK2UFpxx.js` 里的
 * `CK2UFpxx`）。内容变了名字就变了，所以这个 URL 指向的内容永远不变。
 * 这种情况浏览器有专门的词：`immutable`——存下来，不要再来问。
 *
 * ## 为什么不能对所有文件都这么说
 *
 * `immutable` 是个重诺：浏览器拿到它就一年不再问这个 URL。所以它只发给
 * **名字里带哈希**的文件。`dist/` 里还有 `favicon.svg`——它没有哈希，改了
 * 一次图标名字不变，它拿到 `immutable` 就意味着改了图标浏览器一年都不认。
 *
 * 外壳（`index.html`）正好相反：它写着本次构建的哈希文件名，被缓存的
 * 外壳指向下一次构建删掉的文件，浏览器报的是 "Failed to fetch
 * dynamically imported module"——看起来像代码坏了，其实是缓存坏了。
 *
 * ## 这条套件怎么查
 *
 * 两半。第一半直接查规则：哪些文件拿到哪个头。第二半把真实的构建产物
 * 发出去，看真实响应头是什么——规则和接线是两件事，只查一半会漏掉接线
 * 错了的那一半。
 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const express = require('express');

const {
  cacheControlFor,
  hasContentHash,
  staticOptions,
} = require('../../src/server/lib/frontend-static');

const ROOT = path.resolve(__dirname, '..', '..');
const DIST = path.join(ROOT, 'dist');

/**
 * A free port on the loopback.
 *
 * @returns {Promise<number>}
 */
function freePort() {
  const net = require('node:net');
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      server.close(() => resolve(address.port));
    });
  });
}

/**
 * The headers of a response.
 *
 * @param {string} base
 * @param {string} pathname
 * @returns {Promise<Record<string, string>>}
 */
async function headersOf(base, pathname) {
  const response = await fetch(`${base}${pathname}`);
  const headers = {};
  response.headers.forEach((value, key) => {
    headers[key] = value;
  });
  return headers;
}

async function main() {
  // --- 1) the rules, on their own ---------------------------------------
  {
    // The shell is never cached.
    assert.equal(
      cacheControlFor('/somewhere/index.html'),
      'no-cache',
      'the shell must never be cached — a cached shell points at files the next build deleted',
    );

    // A hashed product is cached forever.
    assert.equal(
      cacheControlFor('/somewhere/index-CK2UFpxx.js'),
      'public, max-age=31536000, immutable',
      'a content-hashed file never changes under its own name, so it may be cached forever',
    );
    assert.equal(
      cacheControlFor('/somewhere/antd-vendor-BEG3uiU7.js'),
      'public, max-age=31536000, immutable',
      'the largest chunk must be cached forever too — that is where the bandwidth is',
    );
    assert.equal(
      cacheControlFor('/somewhere/Login-D_eAtHVy.js'),
      'public, max-age=31536000, immutable',
      'a lazy route\'s chunk is hashed too',
    );

    // A file with no hash in its name is not trusted.
    //
    // The exact string matters less than the one property that does: it
    // must not say `immutable`. A file without a hash in its name may change
    // under that name, and `immutable` tells the browser never to ask
    // again — which would pin the old file forever.
    const favicon = cacheControlFor('/somewhere/favicon.svg');
    assert.doesNotMatch(
      favicon,
      /immutable/,
      'a file without a hash in its name may change under that name — it must not be immutable',
    );
    assert.match(
      favicon,
      /max-age=3600/,
      'an unhashed file is revalidated every hour',
    );

    console.log('the rules say what they mean');
  }

  // --- 1b) the paths are the ones the server really hands over -----------
  //
  // `express.static` passes the **absolute filesystem path** to
  // `setHeaders`, and on Windows that path uses backslashes. A rule that
  // splits on `/` alone sees the whole path as the file name, matches
  // nothing, and every file gets the fallback — which is exactly what
  // happened the first time this was written.
  {
    assert.equal(
      cacheControlFor('E:\\app\\dist\\index.html'),
      'no-cache',
      'the shell must be recognised on a Windows path too',
    );
    assert.equal(
      cacheControlFor('E:\\app\\dist\\assets\\index-CK2UFpxx.js'),
      'public, max-age=31536000, immutable',
      'a hashed file must be recognised on a Windows path too',
    );
    assert.doesNotMatch(
      cacheControlFor('E:\\app\\dist\\favicon.svg'),
      /immutable/,
      'a file with no hash must be recognised on a Windows path too',
    );
    assert.equal(
      hasContentHash('E:\\app\\dist\\assets\\Login-D_eAtHVy.js'),
      true,
      'the hash test must read the name, not the path',
    );

    console.log('the rules read a Windows path the same way');
  }

  // --- 2) the hash test itself -------------------------------------------
  {
    assert.equal(hasContentHash('/d/index-CK2UFpxx.js'), true, 'eight base64url characters is a hash');
    assert.equal(hasContentHash('/d/Login-D_eAtHVy.js'), true, 'an underscore is part of the hash');
    assert.equal(hasContentHash('/d/favicon.svg'), false, 'no dash means no hash');
    assert.equal(hasContentHash('/d/some-file-name.js'), false, 'a word is not a hash');
    assert.equal(hasContentHash('/d/x-abc.js'), false, 'three characters are too few');
    assert.equal(
      hasContentHash('/d/index-CK2UFpxx12345678.js'),
      true,
      'sixteen characters is still a hash',
    );
    assert.equal(
      hasContentHash('/d/index-CK2UFpxx123456789.js'),
      false,
      'seventeen characters is not the shape Vite produces',
    );
    assert.equal(
      hasContentHash('/d/index.CK2UFpxx.js'),
      false,
      'the hash is after the dash, not after the dot',
    );
    console.log('the hash test tells a hash from a word');
  }

  // --- 3) the served headers, from the real build output ------------------
  //
  // The rules above and the wiring in `server.js` are two different things.
  // A rule that is right and a server that does not use it still serves the
  // old header, so the served thing is what gets checked.
  if (fs.existsSync(DIST)) {
    const app = express();
    app.use(express.static(DIST, staticOptions()));

    const port = await freePort();
    const server = await new Promise((resolve) => {
      const listener = app.listen(port, '127.0.0.1', () => resolve(listener));
    });
    const base = `http://127.0.0.1:${port}`;

    try {
      const shell = await headersOf(base, '/');
      assert.equal(
        shell['cache-control'],
        'no-cache',
        'the served shell must not be cached',
      );

      // The shell names the hashed chunks — read them out of the real file
      // rather than guessing the names.
      const html = fs.readFileSync(path.join(DIST, 'index.html'), 'utf8');
      const assets = [
        ...new Set([...html.matchAll(/\/assets\/[A-Za-z0-9._-]+/g)].map((m) => m[0])),
      ];
      assert.ok(assets.length > 0, 'the shell must name its assets');

      for (const asset of assets) {
        const headers = await headersOf(base, asset);
        assert.match(
          headers['cache-control'] || '',
          /immutable/,
          `${asset} is content-hashed — the served header must let the browser keep it`,
        );
      }

      // The favicon has no hash in its name, so it must not get `immutable`.
      const favicon = await headersOf(base, '/favicon.svg');
      assert.doesNotMatch(
        favicon['cache-control'] || '',
        /immutable/,
        'the favicon has no hash in its name — it must not be cached forever',
      );

      console.log('the served headers are the ones the rules describe');
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  } else {
    // Reporting OK after skipping the served half would let an unbuilt tree
    // pass the suite while the cache rules the suite exists to protect are
    // never exercised against a real response.
    throw new Error('there is no dist/ — run npm run build before testing');
  }

  console.log('\nfrontend static OK — the browser is told how long to keep each file');
}

main().catch((error) => {
  console.error('TEST FAILED:', error && error.stack ? error.stack : error);
  process.exitCode = 1;
});
