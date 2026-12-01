'use strict';

/**
 * Where a file that names no folder lands, and which backend really takes it.
 *
 * Two rules that used to be spread across the doors, and that are easy to
 * break without noticing:
 *
 *   - a file with no category is filed under **its media type and the day it
 *     arrived** — `图片 / 2026 / 2026-12 / 2026-12-01` — and the date is part
 *     of the storage path, not a row in `categories`. Rows would violate the
 *     per-tenant name constraint (`图片/2026` and `视频/2026` cannot both
 *     exist) and bury the real categories under a folder per day;
 *   - a backend selected in the settings page but not finished writes to
 *     platform storage, and the **row records where the bytes went**. A row
 *     that kept saying `baidu` while the file sat on the platform disk sent
 *     every later read to a store that never received it — a 400 on the
 *     thumbnail of a file that uploaded fine.
 *
 * Neither needs a database or a cloud account, so both run here.
 */

const assert = require('node:assert/strict');

const { dayFolders, dayFoldersFor, dayParts } = require('../../src/server/lib/day-folder');
const {
  backendAvailability,
  effectiveBackend,
  credentialsComplete,
} = require('../../src/server/lib/storage-backend');
const { segment, storagePath } = require('../../src/server/lib/category-path');

/** The whole suite, so the one async check can be awaited. */
async function main() {
  // --- the day folder ------------------------------------------------------

  {
    const folders = dayFolders('image', new Date(2026, 11, 1, 9, 30));
    assert.deepEqual(
      folders,
      ['图片', '2026', '2026-12', '2026-12-01'],
      'an image lands under its media root, then year / month / day',
    );
    assert.deepEqual(
      dayFolders('video', new Date(2026, 11, 1)),
      ['影片', '2026', '2026-12', '2026-12-01'],
      'a video lands under its own root, not under 图片',
    );
    assert.deepEqual(
      dayFolders('audio', new Date(2026, 11, 1)),
      ['音频', '2026', '2026-12', '2026-12-01'],
      'audio is a media type of its own',
    );
    assert.deepEqual(
      dayFolders(null, new Date(2026, 11, 1)),
      ['其他', '2026', '2026-12', '2026-12-01'],
      'anything unrecognised is filed under 其他 rather than dropped',
    );
    console.log('a file with no category lands under its media type and the day');
  }

  {
    // The date is the operator's calendar, not UTC. A file saved at 08:00 on
    // the 2nd in UTC+8 is filed under the 2nd; `toISOString` would call it the
    // 1st.
    const local = new Date(2026, 0, 2, 8, 0);
    const parts = dayParts(local);
    assert.equal(parts.iso, '2026-01-02', 'the day folder follows the local calendar');
    assert.equal(parts.year, '2026');
    assert.equal(parts.month, '01');
    console.log("the day folder follows the operator's calendar, not UTC");
  }

  {
    // One folder per day per media type: two files on the same day must
    // produce the identical chain, or the store grows a folder per file.
    const first = dayFolders('image', new Date(2026, 11, 1, 1, 0));
    const second = dayFolders('image', new Date(2026, 11, 1, 23, 0));
    assert.deepEqual(first, second, 'one day is one folder');
    console.log('one day is one folder');
  }

  // --- the chain follows the tenant's own root name -------------------------

  {
    // The storage folder must be the folder the library shows. A tenant seeded
    // before the tree was finalised calls the video root `视频`; naming the
    // directory `影片` would make the bucket and the tree disagree.
    const fakeDb = {
      prepare() {
        return {
          async get(tenantId, slug) {
            assert.equal(tenantId, 't1');
            if (slug === 'video') return { name: '视频' };
            if (slug === 'image') return { name: '图片' };
            return null;
          },
        };
      },
    };
    const withRoot = await dayFoldersFor(fakeDb, 't1', 'video', new Date(2026, 11, 1));
    assert.deepEqual(
      withRoot,
      ['视频', '2026', '2026-12', '2026-12-01'],
      "the folder is named the way the tenant's own tree names it",
    );
    // A tenant that has no matching root yet still gets a usable chain.
    const withoutRoot = await dayFoldersFor(fakeDb, 't1', 'other', new Date(2026, 11, 1));
    assert.deepEqual(
      withoutRoot,
      ['其他', '2026', '2026-12', '2026-12-01'],
      'a missing root falls back to the built-in name',
    );
    console.log("the folder is named the way the tenant's own tree names it");
  }

  // --- the storage path ----------------------------------------------------

  {
    const objectKey = storagePath('originals', ['图片', '2026', '2026-12-01'], 'abc.png');
    assert.equal(
      objectKey,
      'originals/图片/2026/2026-12-01/abc.png',
      'the object key mirrors the library tree',
    );
    assert.equal(
      storagePath('thumbnails', [], 'abc.webp'),
      'thumbnails/abc.webp',
      'an uncategorised file keeps the flat layout',
    );
    console.log('the object key mirrors the library tree');
  }

  {
    // A name is one path segment. A slash inside it would silently become two
    // folders, and the file would be findable under neither.
    assert.equal(segment('产品 图/2026'), '产品-图-2026', 'a slash in a name is not a folder');
    assert.equal(segment('   '), 'untitled', 'a blank name still names something');
    assert.equal(segment('a:b*c?d'), 'a-b-c-d', 'characters a key cannot hold are replaced');
    console.log('a folder name is exactly one path segment');
  }

  // --- which backend really takes the file ---------------------------------

  const COMPLETE_BAIDU = {
    storage_backend: 'baidu',
    s3: {},
    azure: {},
    baidu: { appName: 'dam', appKey: 'k', appSecret: 's', refreshToken: 'r' },
  };

  {
    assert.equal(
      effectiveBackend(COMPLETE_BAIDU, 'baidu'),
      'baidu',
      'a finished backend is the one used',
    );
    assert.equal(
      effectiveBackend({ ...COMPLETE_BAIDU, baidu: { appName: 'dam' } }, 'baidu'),
      'local',
      'a half-filled backend writes to platform storage instead of failing',
    );
    assert.equal(effectiveBackend({ storage_backend: 'local' }, 'local'), 'local');
    console.log('a half-filled backend falls back to platform storage');
  }

  {
    // The dots in the console and the write path must agree, or the console is
    // describing a different system than the one running.
    const entries = backendAvailability({ ...COMPLETE_BAIDU, baidu: {} });
    const active = entries.filter((entry) => entry.active);
    assert.equal(active.length, 1, 'exactly one backend is in use');
    assert.equal(active[0].backend, 'local', 'an unfinished Baidu writes to platform storage');

    const requested = entries.filter((entry) => entry.requested);
    assert.equal(requested.length, 1, 'exactly one backend is selected');
    assert.equal(requested[0].backend, 'baidu', 'the selection is still reported');
    assert.equal(requested[0].enabled, false, 'an unfinished backend is not enabled');
    console.log('the console dot follows the backend that really writes');
  }

  {
    assert.equal(credentialsComplete(COMPLETE_BAIDU, 'baidu'), true);
    assert.equal(credentialsComplete({ baidu: {} }, 'baidu'), false);
    assert.equal(credentialsComplete({}, 'local'), true, 'platform storage needs no credentials');
    assert.equal(
      credentialsComplete({ s3: { endpoint: 'e', bucket: 'b', accessKey: 'a' } }, 's3'),
      false,
      'an S3 without a secret is not configured',
    );
    console.log('a backend is configured only when every credential is there');
  }

  console.log('day folders and effective storage OK');
}

main().catch((error) => {
  console.error(error && error.message ? error.message : error);
  process.exit(1);
});