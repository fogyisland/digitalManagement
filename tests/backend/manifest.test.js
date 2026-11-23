'use strict';

/**
 * Manifest library test.
 *
 * The manifest writer reads the asset table and mirrors it into
 * `storage/manifests/index.json`. The test gives it a throw-away MySQL
 * schema with one asset in it and checks the JSON that comes out.
 */

const fs = require('fs');
const path = require('path');
const os = require('os');
const assert = require('assert');
const mysql = require('mysql2/promise');
const dotenv = require('dotenv');

const { createDb, createPool } = require('../../src/server/lib/db');
const { getConfig } = require('../../src/server/config');
const { toMysqlDateTime } = require('../../src/server/lib/util');

// The configuration lives in the repository's `.env`; `getConfig` reads the
// process environment, so the file has to be loaded here — the same the
// server itself does on boot.
dotenv.config({ path: path.resolve(__dirname, '..', '..', '.env') });

const ASSETS_TABLE = `CREATE TABLE assets (
  id VARCHAR(64) NOT NULL PRIMARY KEY,
  tenant_id VARCHAR(64) NOT NULL DEFAULT 'default',
  title VARCHAR(191),
  asset_type VARCHAR(32),
  file_size BIGINT,
  original_name VARCHAR(255),
  mime_type VARCHAR(191),
  width INT,
  height INT,
  duration DOUBLE,
  source_tool VARCHAR(191),
  prompt TEXT,
  seed BIGINT,
  model_name VARCHAR(191),
  job_id VARCHAR(64),
  metadata_json TEXT,
  created_at DATETIME,
  updated_at DATETIME,
  status VARCHAR(32) NOT NULL DEFAULT 'ready',
  thumbnail_path VARCHAR(255),
  storage_path VARCHAR(255)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`;

const MANIFEST_TABLE = `CREATE TABLE manifest_writes (
  id VARCHAR(64) NOT NULL PRIMARY KEY,
  tenant_id VARCHAR(64) NOT NULL DEFAULT 'default',
  asset_id VARCHAR(64),
  op VARCHAR(32),
  status VARCHAR(32),
  attempts INT DEFAULT 0,
  last_error TEXT,
  created_at DATETIME
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`;

/**
 * Drop the throw-away schema.
 *
 * @param {object} config
 * @param {string} dbName
 * @returns {Promise<void>}
 */
async function dropSchema(config, dbName) {
  const connection = await mysql.createConnection({
    host: config.dbHost,
    port: config.dbPort,
    user: config.dbUser,
    password: config.dbPassword,
    charset: 'utf8mb4_unicode_ci',
  });
  try {
    await connection.query(`DROP DATABASE IF EXISTS \`${dbName}\``);
  } finally {
    await connection.end();
  }
}

async function main() {
  const config = getConfig();
  const dbName = `dam_test_manifest_${process.pid}`;

  await dropSchema(config, dbName);
  const connection = await mysql.createConnection({
    host: config.dbHost,
    port: config.dbPort,
    user: config.dbUser,
    password: config.dbPassword,
    charset: 'utf8mb4_unicode_ci',
  });
  try {
    await connection.query(
      `CREATE DATABASE \`${dbName}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`,
    );
  } finally {
    await connection.end();
  }

  const db = createDb(createPool({ ...config, dbName }));

  try {
    await db.exec(ASSETS_TABLE);
    await db.exec(MANIFEST_TABLE);

    const manifest = require('../../src/server/lib/manifest');
    assert.strictEqual(typeof manifest.writeManifestIndex, 'function');
    console.log('manifest lib OK');

    // MySQL's DATETIME only understands `YYYY-MM-DD HH:MM:SS`; the ISO form
// with the trailing `Z` and the milliseconds is rejected by 5.7.
const now = toMysqlDateTime(new Date().toISOString());
    await db
      .prepare(
        `INSERT INTO assets (id, title, asset_type, file_size, original_name, mime_type,
           width, height, duration, source_tool, prompt, seed, model_name, job_id,
           metadata_json, created_at, updated_at, status, thumbnail_path, storage_path)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      )
      .run([
        'a1',
        'Test',
        'image',
        1024,
        'a1.png',
        'image/png',
        1024,
        1024,
        null,
        'comfyui',
        'a cat',
        42,
        'sdxl',
        'job-1',
        null,
        now,
        now,
        'ready',
        null,
        'originals/a1.png',
      ]);

    // A second asset, one that really has a thumbnail.
    //
    // The first asset has none, so the manifest's answer about the thumbnail
    // is `null` either way — a missing column and a missing thumbnail look
    // identical from the outside. The second one is what tells them apart.
    await db
      .prepare(
        `INSERT INTO assets (id, title, asset_type, file_size, original_name, mime_type,
           width, height, duration, source_tool, prompt, seed, model_name, job_id,
           metadata_json, created_at, updated_at, status, thumbnail_path, storage_path)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      )
      .run([
        'a2',
        'With a thumbnail',
        'image',
        2048,
        'a2.jpg',
        'image/jpeg',
        800,
        600,
        null,
        null,
        null,
        null,
        null,
        null,
        null,
        now,
        now,
        'ready',
        'thumbnails/a2.webp',
        'originals/a2.jpg',
      ]);

    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mf2-'));
    const result = await manifest.writeManifestIndex(db, dir);
    assert.strictEqual(result.count, 2);

    const out = JSON.parse(fs.readFileSync(path.join(dir, 'manifests', 'index.json'), 'utf8'));
    assert.strictEqual(out.assets[0].id, 'a1');
    assert.strictEqual(out.assets[0].source_tool, 'comfyui');
    assert.strictEqual(out.assets[0].seed, 42);
    console.log('manifest write OK');

    // The manifest has to say where the thumbnail is.
    //
    // It is the index of the storage directory — the thing a consumer reads
    // to find the picture next to the original — so a thumbnail that is
    // there on disk but missing from the index is a picture the index does
    // not know about. The HTTP manifest says where it is; the file manifest
    // has to say the same thing, or a consumer that reads the file gets a
    // different answer than one that reads the API.
    const thumbed = out.assets.find((asset) => asset.id === 'a2');
    assert.ok(thumbed, 'the asset with a thumbnail must be in the manifest');
    assert.strictEqual(
      thumbed.thumbnail_path,
      'thumbnails/a2.webp',
      `the manifest must say where the thumbnail is — it says ${thumbed.thumbnail_path}`,
    );

    // And the original is where the row says it is, not where a guess from
    // the file name puts it.
    assert.strictEqual(
      thumbed.original_path,
      'originals/a2.jpg',
      `the manifest must report the original's real path — it says ${thumbed.original_path}`,
    );
    console.log('the manifest points at the files on disk OK');

    fs.rmSync(dir, { recursive: true, force: true });
  } finally {
    await db.pool.end();
    await dropSchema(config, dbName);
  }
}

main().catch((error) => {
  console.error('TEST FAILED:', error && error.stack ? error.stack : error);
  process.exit(1);
});
