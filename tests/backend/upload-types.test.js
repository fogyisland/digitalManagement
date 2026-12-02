'use strict';

/**
 * 上传的文件类型。
 *
 * ## 这条套件存在的原因
 *
 * 这个实例把用户上传的文件**存下来再发回去**，而且是从**应用自己的源**
 * 上发回去的。存什么类型、发给浏览器时标成什么类型，是同一个问题的两
 * 半。
 *
 * 在有这份清单之前：
 *
 *   - `POST /assets/upload` 收下任何一个文件，只要名字里有扩展名就照收；
 *   - `/storage/originals/<id>.<ext>` 按扩展名把内容类型标回去——`.html`
 *     标成 `text/html`，`.svg` 标成 `image/svg+xml`。
 *
 * 浏览器拿到 `text/html` 的响应，会把它当成**一页文档**渲染。那一页是
 * 用户写的。它可以带着 `<script>`，可以带着 `<form>`，可以带着任何东西。
 *
 * 响应头那一层（`src/server/lib/security-headers.js`）确实挡住了脚本：
 * 存储目录的策略是 `script-src 'none'`、`sandbox`。但那是**第二道**防线。
 * 第一道是压根不收这种文件。
 *
 * ## 这条套件查什么
 *
 * 它查**收的那一道**：`processUpload`。所有门都从这里过——管理界面的
 * 上传、从 URL 导入、ComfyUI 回填、ingest、公开投递、MCP、分片上传——
 * 九个调用点，一个函数。所以门禁落在那里，一处就够。
 *
 * 清单放在 `src/server/lib/upload-types.js`，它同时回答两个问题：
 *
 *   - 这个扩展名收不收？
 *   - 收的话，它的内容类型是什么？
 *
 * 第二问很重要：内容类型不能由扩展名**猜**，必须由清单**给**。否则一个
 * 叫 `.jpg` 的文件会被标成 `image/jpeg`，而它里面是什么，只有它自己知道。
 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { loadTestEnv } = require('./load-env');

// 数据库凭据来自仓库 `.env`。这个套件不启动服务器，只调用上传门禁背后
// 那个函数；它需要真实 schema，所以配额与租户配置都能读到。
loadTestEnv({ keepSecret: true });

const {
  isAllowedUploadType,
  contentTypeForUpload,
  assertAllowedUploadType,
  ALLOWED_UPLOAD_TYPES,
} = require('../../src/server/lib/upload-types');

const PNG_BYTES = Buffer.from(
  '89504e470d0a1a0a0000000d4948445200000001000000010806000000' +
    '1f15c4890000000a49444154789c6300010000050001' +
    '0d0a2db40000000049454e44ae426082',
  'hex',
);

/**
 * The bytes of a file that is accepted.
 *
 * They have to be **different on every run**. The library recognises a file
 * by its hash, and the schema this suite uses outlives the run — so a
 * fixed PNG would be found as a duplicate of the row the previous run left
 * behind, and the suite would fail on its second run.
 *
 * A PNG's tail is free-form: the bytes after `IEND` are ignored by every
 * decoder, so appending a counter keeps the file a valid PNG and gives it
 * a hash nobody else has.
 *
 * @param {string} tag
 * @returns {Buffer}
 */
function uniquePngBytes(tag) {
  return Buffer.concat([PNG_BYTES, Buffer.from(`\n${tag}`, 'utf8')]);
}

/**
 * The checks.
 *
 * @returns {Promise<void>}
 */
async function main() {
  // --- 1) the list says what it means -----------------------------------
  //
  // A list that is empty accepts nothing; a list that holds everything
  // accepts everything. Neither is a whitelist.
  {
    assert.ok(
      Object.keys(ALLOWED_UPLOAD_TYPES).length > 0,
      'the whitelist must hold at least one type — an empty list accepts nothing',
    );
    for (const [extension, mimeType] of Object.entries(ALLOWED_UPLOAD_TYPES)) {
      assert.match(
        extension,
        /^\.[a-z0-9]+$/,
        `the whitelist key ${extension} must be a lower-case extension with a leading dot`,
      );
      assert.match(
        mimeType,
        /^[a-z]+\/[a-z0-9.+-]+(; charset=utf-8)?$/,
        `the whitelist entry for ${extension} must be a bare content type`,
      );
    }
    console.log('the whitelist says what it means');
  }

  // --- 2) the types that can carry a script are not on the list ---------
  //
  // These are the ones the browser treats as a document: it parses them and
  // runs what it finds. A file that is served from this origin as one of
  // these is a page the user wrote.
  {
    const forbidden = ['.html', '.htm', '.xhtml', '.svg', '.xml', '.xsl', '.js', '.mjs'];
    for (const extension of forbidden) {
      assert.equal(
        isAllowedUploadType(extension),
        false,
        `${extension} must not be accepted — the browser parses it as a document, and a document served from this origin is a page the user wrote`,
      );
      assert.equal(
        contentTypeForUpload(extension),
        null,
        `${extension} must not have a content type — the list is what assigns them, and it must not assign this one`,
      );
    }
    console.log('the types that can carry a script are not on the list');
  }

  // --- 3) the ordinary media types are on the list ----------------------
  {
    const allowed = [
      ['.png', 'image/png'],
      ['.jpg', 'image/jpeg'],
      ['.jpeg', 'image/jpeg'],
      ['.gif', 'image/gif'],
      ['.webp', 'image/webp'],
      ['.mp4', 'video/mp4'],
      ['.webm', 'video/webm'],
      ['.mp3', 'audio/mpeg'],
      ['.wav', 'audio/wav'],
      ['.pdf', 'application/pdf'],
      ['.zip', 'application/zip'],
      ['.txt', 'text/plain; charset=utf-8'],
      ['.json', 'application/json'],
    ];
    for (const [extension, mimeType] of allowed) {
      assert.equal(
        isAllowedUploadType(extension),
        true,
        `${extension} is a media type this product deals in and must be accepted`,
      );
      assert.equal(
        contentTypeForUpload(extension),
        mimeType,
        `${extension} must be served as ${mimeType}`,
      );
    }
    console.log('the ordinary media types are on the list');
  }

  // --- 4) the extension is read the same way every time ------------------
  //
  // The name may arrive in any case, and a name may end in something else
  // entirely — `photo.png.exe` is not a PNG.
  {
    assert.equal(isAllowedUploadType('.PNG'), true, 'the case of the extension does not matter');
    assert.equal(isAllowedUploadType('.PnG'), true, 'the case of the extension does not matter');
    assert.equal(isAllowedUploadType('.png.exe'), false, 'only the last extension counts');
    assert.equal(isAllowedUploadType('png'), false, 'the extension carries its dot');
    assert.equal(isAllowedUploadType(''), false, 'no extension is no type');
    assert.equal(isAllowedUploadType('.png '), false, 'the extension is not padded');
    console.log('the extension is read the same way every time');
  }

  // --- 5) the assertion carries the reason ------------------------------
  //
  // The caller that refuses a file has to say *why*, in a way the person
  // uploading it can act on. A bare "invalid file" is not that.
  {
    assert.throws(
      () => assertAllowedUploadType('.html', 'evil.html'),
      (error) => {
        assert.equal(error.status, 400, 'a refused file is the caller\'s mistake, not a server fault');
        assert.match(error.message, /\.html/, 'the message names the type that was refused');
        assert.match(error.message, /evil\.html/, 'the message names the file that was refused');
        return true;
      },
      'a refused file must be refused with a message that says why',
    );

    // And an allowed file passes without throwing.
    assert.doesNotThrow(() => assertAllowedUploadType('.png', 'photo.png'));
    console.log('the assertion carries the reason');
  }

  // --- 6) the doors refuse it -------------------------------------------
  //
  // This is the half that matters: the list is only worth anything if the
  // door that receives the file actually uses it. The test uploads a file
  // with a `.html` extension through the real admin API and asks for one
  // with a `.png` extension, and the two answers have to differ.
  {
    const db = await openDatabase();
    const storageDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dam-upload-types-'));
    // The server creates these at boot; the test brings its own.
    for (const kind of ['originals', 'thumbnails', 'placeholders', 'tmp', 'manifests']) {
      fs.mkdirSync(path.join(storageDir, kind), { recursive: true });
    }
    // The storage layer writes to `getConfig().storageDir`, not to the
    // `storageDir` argument — the argument is carried for the caller's
    // convenience, and the real write path reads the configuration. So the
    // configuration has to point at this fixture's directory, or the file is
    // written into the developer's own storage while the assertion looks in
    // the temp one.
    const previousStorageDir = process.env.STORAGE_DIR;
    process.env.STORAGE_DIR = storageDir;
    try {
      const { processUpload } = require('../../src/server/lib/assets');

      // The refused one: an HTML document, which the browser would render
      // as a page.
      await assert.rejects(
        () =>
          processUpload({
            db,
            storageDir,
            file: {
              buffer: Buffer.from('<html><script>alert(1)</script></html>'),
              originalname: 'evil.html',
              mimetype: 'text/html',
              size: 35,
            },
            ownerId: null,
            source: 'test',
            tenantId: 'default',
          }),
        (error) => {
          assert.equal(error.status, 400);
          assert.match(error.message, /\.html/);
          return true;
        },
        'an HTML file must not be stored — it would be served back as a page',
      );

      // The refused one with a lying content type: the extension is what
      // decides, not the caller's claim about the content.
      await assert.rejects(
        () =>
          processUpload({
            db,
            storageDir,
            file: {
              buffer: PNG_BYTES,
              originalname: 'also-evil.html',
              mimetype: 'image/png',
              size: PNG_BYTES.length,
            },
            ownerId: null,
            source: 'test',
            tenantId: 'default',
          }),
        (error) => {
          assert.equal(error.status, 400);
          return true;
        },
        'a lying content type must not buy a place in the library',
      );

      // The refused one with no extension at all.
      await assert.rejects(
        () =>
          processUpload({
            db,
            storageDir,
            file: {
              buffer: PNG_BYTES,
              originalname: 'mystery',
              mimetype: 'image/png',
              size: PNG_BYTES.length,
            },
            ownerId: null,
            source: 'test',
            tenantId: 'default',
          }),
        (error) => {
          assert.equal(error.status, 400);
          return true;
        },
        'a file with no extension has no type, and no type is not accepted',
      );

      // The accepted one: a PNG goes in, and it is stored under the
      // extension the whitelist names — not under the caller's name.
      const acceptedBytes = uniquePngBytes(`upload-types-${process.pid}-${Date.now()}`);
      const result = await processUpload({
        db,
        storageDir,
        file: {
          buffer: acceptedBytes,
          originalname: 'photo.png',
          mimetype: 'image/png',
          size: acceptedBytes.length,
        },
        ownerId: null,
        source: 'test',
        tenantId: 'default',
      });
      assert.equal(result.duplicate, false, 'a new file is not a duplicate');
      assert.equal(
        result.asset.mime_type,
        'image/png',
        'the stored row carries the content type the whitelist names, not the one the caller claimed',
      );
      assert.ok(
        fs.existsSync(path.join(storageDir, result.asset.storage_path)),
        'the accepted file is really on disk',
      );
      assert.ok(
        result.asset.storage_path.endsWith('.png'),
        `the stored file keeps the allowed extension (got ${result.asset.storage_path})`,
      );

      // A file whose name says `.png` but whose extension is not on the
      // list is refused — the extension is the whole decision.
      await assert.rejects(
        () =>
          processUpload({
            db,
            storageDir,
            file: {
              buffer: PNG_BYTES,
              originalname: 'sneaky.svg',
              mimetype: 'image/png',
              size: PNG_BYTES.length,
            },
            ownerId: null,
            source: 'test',
            tenantId: 'default',
          }),
        (error) => {
          assert.equal(error.status, 400);
          return true;
        },
        'a `.svg` is refused even when the caller claims it is a PNG',
      );

      console.log('the doors refuse it');
    } finally {
      if (previousStorageDir === undefined) delete process.env.STORAGE_DIR;
      else process.env.STORAGE_DIR = previousStorageDir;
      fs.rmSync(storageDir, { recursive: true, force: true });
      // The handle exposes the pool, not a `close()`: closing it is
      // `db.pool.end()`. The call used to be `db.close()`, which the hand-made
      // facsimile happened to provide and the real handle does not.
      await db.pool.end();
    }
  }

  console.log('\nupload types OK — the library holds what it can safely serve');
}

/**
 * A database handle for the test, on the throw-away instance.
 *
 * The suite does not boot the server: it calls the same function the doors
 * call, and the only thing it needs from the database is a place to put the
 * row.
 *
 * @returns {Promise<object>}
 */
async function openDatabase() {
  const mysql = require('mysql2/promise');
  const connection = await mysql.createConnection({
    host: '127.0.0.1',
    port: parseInt(process.env.DB_PORT || '3306', 10),
    user: process.env.DB_USER || 'root',
    password: process.env.DB_PASSWORD || '',
    multipleStatements: true,
  });
  await connection.query('DROP DATABASE IF EXISTS `dam_test_upload_types`');
  await connection.query('CREATE DATABASE IF NOT EXISTS `dam_test_upload_types`');
  await connection.end();

  // The **real** schema, not a hand-written subset.
  //
  // `processUpload` reads more than the `assets` row it writes: the quota gate
  // reads `tenants`, and the storage setting is read from the tenant too. A
  // subset built by hand was fine while the function only inserted a row, and
  // it broke the moment the function grew — with `Table ... doesn't exist`,
  // which says nothing about the suite. Running the same `initSchema` the
  // server runs keeps this fixture honest.
  const { createDb, createPool } = require('../../src/server/lib/db');
  const { initSchema } = require('../../src/server/lib/schema');
  const db = createDb(
    createPool({
      dbHost: '127.0.0.1',
      dbPort: parseInt(process.env.DB_PORT || '3306', 10),
      dbUser: process.env.DB_USER || 'root',
      dbPassword: process.env.DB_PASSWORD || '',
      dbName: 'dam_test_upload_types',
    }),
  );
  await initSchema(db);
  await db
    .prepare('INSERT INTO tenants (id, name, slug, status) VALUES (?, ?, ?, ?)')
    .run('dam_test_upload_types', '上传类型', 'dam-test-upload-types', 'active');
  return db;
}

main().catch((error) => {
  console.error('TEST FAILED:', error && error.stack ? error.stack : error);
  process.exitCode = 1;
});
