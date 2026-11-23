/**
 * Runtime contract checks — the asset lifecycle.
 *
 * Part of the front↔back guard's runtime half; `tests/lib/runtime-checks.js`
 * owns the runner and the ordering rules.
 *
 * These checks walk one asset through its whole life: the multipart upload
 * (under the backend's plural `files` field), the detail / manifest /
 * download views, the update, and the three deletion states — soft delete,
 * restore, and permanent delete.
 *
 * The check for the double-prefixed path is here too, because it is the
 * failure this guard exists for: the axios instance already points at
 * `/api/v1`, so a path that carries the prefix again resolves to
 * `/api/v1/api/v1/…` and answers 404.
 */

import assert from 'node:assert/strict';
import { expectStatus, queryTestDb, TINY_PNG } from './runtime.js';

/**
 * @typedef {import('./runtime-checks.js').RuntimeCheck} RuntimeCheck
 */

/**
 * The same picture with its pixels scrambled.
 *
 * The header is left intact, so the decoder can still read the size and the
 * failure lands where a real broken file fails: in the decode, not in the
 * inspection. That is the case worth covering — the file is worth keeping,
 * but the picture cannot be made.
 *
 * @param {Buffer} png
 * @returns {Buffer}
 */
function withScrambledPixels(png) {
  const broken = Buffer.from(png);
  const type = broken.indexOf('IDAT', 0, 'ascii');
  assert.ok(type > 0, 'the picture must carry an image chunk');
  const length = broken.readUInt32BE(type - 4);
  for (let offset = type + 4; offset < type + 4 + length; offset += 1) {
    broken[offset] = 0x5a;
  }
  return broken;
}

/** @type {RuntimeCheck[]} */
export const assetChecks = [
  {
    name: 'POST /assets/upload stores the file under the plural `files` field',
    async run(ctx) {
      const file = new File([TINY_PNG], 'contract-test.png', { type: 'image/png' });
      const uploaded = await ctx.assetsApi.upload(file, {
        title: 'contract-test',
        tag_names: 'contract-tag',
      });
      assert.equal(uploaded.count, 1, 'upload must report one stored file');
      assert.equal(uploaded.items.length, 1, 'upload must echo the stored asset');

      const asset = uploaded.items[0];
      assert.equal(asset.asset_type, 'image', 'upload must detect the asset type');
      assert.equal(asset.title, 'contract-test', 'upload must honour the submitted title');
      assert.equal(asset.original_name, 'contract-test.png');
      assert.equal(asset.file_size, TINY_PNG.length);
      assert.equal(asset.status, 'ready');
      assert.deepEqual(asset.tag_names, ['contract-tag']);
      assert.ok(String(asset.thumbnail_url).startsWith('/storage/'), 'the thumbnail must be reachable');
      ctx.state.asset = asset;
    },
  },

  {
    name: 'the upload really produced a thumbnail',
    async run(ctx) {
      // A thumbnail that could not be written must not leave a link behind
      // that opens nothing. The upload says the file is an image and hands
      // out a picture; the interface puts that picture in an `<img>`, and the
      // reader sees a broken image — and blames the asset for a picture the
      // interface made.
      const asset = ctx.state.asset;
      const response = await fetch(`${ctx.origin}${asset.thumbnail_url}`);
      assert.equal(response.status, 200, 'the thumbnail must be there, not merely named');
      const bytes = Buffer.from(await response.arrayBuffer());
      assert.equal(
        bytes.subarray(0, 4).toString('ascii'),
        'RIFF',
        'the thumbnail must be the webp the pipeline writes',
      );
    },
  },

  {
    name: 'an image that cannot be thumbnailed is kept, and no thumbnail is promised',
    async run(ctx) {
      const file = new File([withScrambledPixels(TINY_PNG)], 'unreadable.png', {
        type: 'image/png',
      });
      const uploaded = await ctx.assetsApi.upload(file, { title: 'unreadable' });
      const asset = uploaded.items[0];

      assert.equal(asset.status, 'ready', 'a picture that cannot be thumbnailed is still worth keeping');
      assert.equal(
        asset.thumbnail_url,
        null,
        'there is no thumbnail, so there must be no link to one',
      );
      assert.equal(
        asset.preview_url,
        asset.original_url,
        'the preview falls back to the original — something is better than nothing',
      );

      const response = await fetch(`${ctx.origin}${asset.original_url}`);
      assert.equal(response.status, 200, 'the file itself must still open');

      await ctx.assetsApi.remove(asset.id, true);
    },
  },

  {
    name: 'a path that still carries /api/v1 answers 404',
    async run(ctx) {
      const error = await expectStatus(
        ctx.client.apiGet('/api/v1/assets'),
        404,
        'the double-prefix guard',
      );
      assert.equal(error.response.data.detail, 'Not found');
    },
  },

  {
    name: 'the asset detail, manifest and download ticket agree with the list',
    async run(ctx) {
      const asset = ctx.state.asset;
      const detail = await ctx.assetsApi.get(asset.id);
      assert.equal(detail.id, asset.id);
      assert.equal(detail.title, 'contract-test');
      assert.equal(detail.file_hash, asset.file_hash);

      const manifest = await ctx.assetsApi.manifest(asset.id);
      assert.equal(manifest.id, asset.id);
      assert.equal(manifest.asset_type, 'image');
      assert.equal(manifest.original_path, `originals/${asset.id}.png`);
      assert.ok(String(manifest.public_url).startsWith('/storage/'));

      const ticket = await ctx.assetsApi.getDownloadUrl(asset.id);
      assert.equal(ticket.filename, 'contract-test.png');
      assert.equal(ticket.size, TINY_PNG.length);
      assert.ok(String(ticket.download_url).startsWith('/storage/'));
    },
  },

  {
    name: 'the signed file URL serves the bytes, and the unsigned path does not',
    async run(ctx) {
      const asset = ctx.state.asset;
      // The frontend puts these URLs straight into an `<img src>`, which
      // cannot carry an `Authorization` header — so the URL itself has to
      // open the file.
      const response = await fetch(`${ctx.origin}${asset.original_url}`);
      assert.equal(response.status, 200, 'the signed URL must open the file');
      const bytes = Buffer.from(await response.arrayBuffer());
      assert.equal(bytes.length, TINY_PNG.length, 'the file must arrive whole');
      assert.equal(
        bytes.subarray(0, 8).toString('hex'),
        '89504e470d0a1a0a',
        'the bytes must be the PNG that was uploaded',
      );

      // The same path without the signature is the attack the static mount
      // allowed: guess an asset id, build the path, read the bytes.
      const unsigned = await fetch(`${ctx.origin}${asset.original_url.split('?')[0]}`);
      assert.notEqual(unsigned.status, 200, 'an unsigned URL must not open the file');
    },
  },

  {
    name: 'PUT /assets/:id updates the title, the description and the tags',
    async run(ctx) {
      const asset = ctx.state.asset;
      const updated = await ctx.assetsApi.update(asset.id, {
        title: 'contract-renamed',
        description: 'updated by the contract guard',
        tag_names: 'contract-tag,contract-second',
      });
      assert.equal(updated.id, asset.id);
      assert.equal(updated.title, 'contract-renamed');
      assert.equal(updated.description, 'updated by the contract guard');
      assert.deepEqual([...updated.tag_names].sort(), ['contract-second', 'contract-tag']);
    },
  },

  {
    name: 'PUT /assets/:id replaces the tags — the ones that were dropped go away',
    async run(ctx) {
      // The update attached the new tags but never detached the old ones, so
      // the asset kept every tag it had ever been given. A reader who took
      // a tag off an asset saw it come back on the next read, and the tag's
      // `usage_count` counted assets that no longer carried it.
      const asset = ctx.state.asset;
      const updated = await ctx.assetsApi.update(asset.id, {
        tag_names: 'contract-only-tag',
      });
      assert.deepEqual(
        [...updated.tag_names],
        ['contract-only-tag'],
        `the update must replace the tags, not pile onto them — got ${updated.tag_names.join(', ')}`,
      );

      // And the tag that was dropped must say it is no longer used.
      const tags = await ctx.tagsApi.all();
      const dropped = tags.find((tag) => tag.name === 'contract-tag');
      assert.ok(dropped, 'the tag that was dropped must still exist — only the link goes');
      assert.equal(
        dropped.usage_count,
        0,
        `a tag nobody carries must count nobody — it counts ${dropped.usage_count}`,
      );
    },
  },

  {
    name: 'PUT /assets/:id files the asset under a category and a set of tags',
    async run(ctx) {
      // The detail page's edit form sends the category and the tags
      // together — a category id, and the tag names as one comma separated
      // string (the shape the backend splits). Both used to be
      // unreachable from the interface: the form had no box for either, so
      // the only way to file an asset under a category was to rebuild the
      // binding on another page.
      const asset = ctx.state.asset;
      // The guard must have a category of its own: the tenant check above
      // creates one and deletes it again, so the list may well be empty.
      const category = await ctx.categoriesApi.create({ name: 'contract-detail-category' });
      try {
        const updated = await ctx.assetsApi.update(asset.id, {
          category_id: category.id,
          tag_names: 'contract-detail-tag,contract-second-detail-tag',
        });

        assert.equal(
          updated.category_id,
          category.id,
          'the update must file the asset under the category it was given',
        );
        assert.deepEqual(
          [...updated.tag_names].sort(),
          ['contract-detail-tag', 'contract-second-detail-tag'],
          `the update must carry both tag names — got ${updated.tag_names.join(', ')}`,
        );

        // And the binding survives the read: a later read of the same asset
        // must show the same category and the same tags.
        const reread = await ctx.assetsApi.get(asset.id);
        assert.equal(reread.category_id, category.id, 'the category must survive a read');
        assert.deepEqual(
          [...reread.tag_names].sort(),
          ['contract-detail-tag', 'contract-second-detail-tag'],
          `the tags must survive a read — got ${reread.tag_names.join(', ')}`,
        );
      } finally {
        // The check's own leftovers must not accumulate. The asset is
        // deleted further down, but that only detaches the tags — the
        // category row is this check's to remove.
        await ctx.categoriesApi.remove(category.id);
      }
    },
  },

  {
    name: 'DELETE /assets/:id is a soft delete — the row moves to the trash',
    async run(ctx) {
      const asset = ctx.state.asset;
      await ctx.assetsApi.remove(asset.id);

      const list = await ctx.client.apiGet('/assets');
      assert.equal(list.items.some((item) => item.id === asset.id), false,
        'a soft-deleted asset must leave the default list');

      const trash = await ctx.client.apiGet('/assets', { status: 'deleted' });
      assert.equal(trash.items.some((item) => item.id === asset.id), true,
        'status=deleted must show the trashed asset');

      const all = await ctx.client.apiGet('/assets', { include_deleted: true });
      assert.equal(all.items.some((item) => item.id === asset.id), true,
        'include_deleted=true must show the trashed asset');

      const detail = await ctx.assetsApi.get(asset.id);
      assert.equal(detail.status, 'deleted');
      assert.ok(detail.deleted_at, 'a trashed asset must carry a deletion timestamp');
    },
  },

  {
    name: 'the asset library can reach the recycle bin — the frontend query finds the trashed asset',
    async run(ctx) {
      // The interface's recycle bin asks the backend for the trashed assets
      // by their status. It used to have no path there at all: the library
      // page never sent `status=deleted`, so the "you can restore it from
      // the recycle bin at any time" was a promise nothing could keep.
      //
      // The check drives the frontend's own API module — the same
      // `assetsApi.list` the page calls — so the query the page builds is
      // the query that is answered here.
      const asset = ctx.state.asset;
      await ctx.assetsApi.remove(asset.id);

      const trash = await ctx.assetsApi.list({ status: 'deleted', page_size: 200 });
      assert.equal(trash.items.some((item) => item.id === asset.id), true,
        'the recycle bin view must show the trashed asset');

      // The active view must not show it — otherwise the two views are the
      // same view, and "the trash is empty" would be a lie.
      const active = await ctx.assetsApi.list({ page_size: 200 });
      assert.equal(active.items.some((item) => item.id === asset.id), false,
        'the active view must hide the trashed asset');

      // The count the empty state reads has to agree too: the trash view
      // counts what it shows.
      assert.ok(trash.total >= 1, 'the recycle bin must count the trashed asset');
    },
  },

  {
    name: 'POST /assets/:id/restore brings the asset back — and only from the trash',
    async run(ctx) {
      const asset = ctx.state.asset;
      const restored = await ctx.assetsApi.restore(asset.id);
      assert.equal(restored.status, 'ready');
      assert.equal(restored.deleted_at, null);

      // The restored asset is back in the active view, and out of the trash.
      const active = await ctx.assetsApi.list({ page_size: 200 });
      assert.equal(active.items.some((item) => item.id === asset.id), true,
        'a restored asset must return to the active view');

      const trash = await ctx.assetsApi.list({ status: 'deleted', page_size: 200 });
      assert.equal(trash.items.some((item) => item.id === asset.id), false,
        'a restored asset must leave the recycle bin');

      const error = await expectStatus(
        ctx.assetsApi.restore(asset.id),
        400,
        'restoring an asset that is not in the trash',
      );
      assert.equal(error.response.data.detail, 'Asset is not in the trash');
    },
  },

  {
    name: 'a trashed asset stops counting toward its tags',
    async run(ctx) {
      // The tag list shows a usage count ("使用次数"), and the tag list is
      // ordered by it. A trashed asset is not in the library any more — the
      // default listing hides it, and the recycle bin is a separate view.
      // But the soft delete left the tag links alone, so the count kept
      // counting an asset nobody can see: a tag that only the trashed asset
      // carried still said "used once", and it sat at the top of the list.
      //
      // The count has to follow the asset into the trash and back out again
      // — a restored asset is in the library again, so it counts again.
      const created = await ctx.assetsApi.update(ctx.state.asset.id, {
        tag_names: 'contract-trash-tag',
      });
      assert.deepEqual([...created.tag_names], ['contract-trash-tag']);

      const before = await ctx.tagsApi.all();
      const beforeTag = before.find((tag) => tag.name === 'contract-trash-tag');
      assert.ok(beforeTag, 'the tag must be in the list');
      assert.equal(
        beforeTag.usage_count,
        1,
        `the tag must count the asset that carries it — it counts ${beforeTag.usage_count}`,
      );

      await ctx.assetsApi.remove(ctx.state.asset.id);

      const trashed = await ctx.tagsApi.all();
      const trashedTag = trashed.find((tag) => tag.name === 'contract-trash-tag');
      assert.ok(trashedTag, 'the tag must survive the trash — only the link goes');
      assert.equal(
        trashedTag.usage_count,
        0,
        `a trashed asset must stop counting toward its tags — it counts ${trashedTag.usage_count}`,
      );

      // And the restore puts it back into the count.
      await ctx.assetsApi.restore(ctx.state.asset.id);
      const restored = await ctx.tagsApi.all();
      const restoredTag = restored.find((tag) => tag.name === 'contract-trash-tag');
      assert.equal(
        restoredTag.usage_count,
        1,
        `a restored asset must count again — it counts ${restoredTag.usage_count}`,
      );

      // Leave the asset as the next check expects it: carrying the tag it
      // had at the start.
      await ctx.assetsApi.update(ctx.state.asset.id, {
        tag_names: 'contract-tag,contract-second',
      });
    },
  },

  {
    name: 'purging a trashed asset leaves the other carriers counted',
    async run(ctx) {
      // A tag carried by two assets. One of them is trashed and then purged —
      // the way a user empties the recycle bin. The other stays in the
      // library.
      //
      // The purge used to *decrement* the count. But the trash had already
      // taken this asset out of the count, so the decrement subtracted one
      // that was never there: the tag ended at 0 while a live asset was
      // still carrying it. The tag list would then show an unused tag, and
      // order the tags that are still in use below the ones that are not.
      //
      // The count has to be *recounted* from the assets that are really
      // carrying the tag — the same rule the trash follows.
      const shared = 'contract-shared-purge-tag';

      // Two assets carry the same tag. One of them is trashed and then
      // purged — the way a user empties the recycle bin. The other stays in
      // the library.
      //
      // The purge used to *decrement* the count. But the trash had already
      // taken this asset out of the count, so the decrement subtracted one
      // that was never there: the tag ended at 0 while a live asset was
      // still carrying it. The tag list would then show an unused tag, and
      // order the tags that are still in use below the ones that are not.
      //
      // The count has to be *recounted* from the assets that are really
      // carrying the tag — the same rule the trash follows.
      //
      // The pictures have to be *different* files: the upload deduplicates by
      // content hash, so the same bytes come back as the asset that is
      // already there and there is only ever one carrier.
      const keeperFile = new File([Buffer.concat([TINY_PNG, Buffer.from('keeper')])], 'contract-purge-keeper.png', {
        type: 'image/png',
      });
      const keeperUpload = await ctx.assetsApi.upload(keeperFile, {
        title: 'contract purge keeper',
        tag_names: shared,
      });
      const keeper = keeperUpload.items[0];
      assert.ok(keeper && keeper.id, 'the keeper asset must be uploaded');

      const otherFile = new File([Buffer.concat([TINY_PNG, Buffer.from('other')])], 'contract-purge-other.png', {
        type: 'image/png',
      });
      const otherUpload = await ctx.assetsApi.upload(otherFile, {
        title: 'contract purge other',
        tag_names: shared,
      });
      const other = otherUpload.items[0];
      assert.ok(other && other.id, 'the other asset must be uploaded');
      assert.notEqual(other.id, keeper.id, 'the two assets must be different assets');

      const before = await ctx.tagsApi.all();
      const beforeTag = before.find((tag) => tag.name === shared);
      assert.ok(beforeTag, 'the shared tag must be in the list');
      assert.equal(
        beforeTag.usage_count,
        2,
        `the shared tag must count both carriers — it counts ${beforeTag.usage_count}`,
      );

      // Trash the keeper, then purge it.
      await ctx.assetsApi.remove(keeper.id);
      await ctx.assetsApi.remove(keeper.id, true);

      const after = await ctx.tagsApi.all();
      const afterTag = after.find((tag) => tag.name === shared);
      assert.ok(afterTag, 'the shared tag must survive the purge — the other asset still carries it');
      assert.equal(
        afterTag.usage_count,
        1,
        `purging one carrier must not stop counting the other — it counts ${afterTag.usage_count}`,
      );

      // Leave the library as the next check expects it: the shared asset is
      // gone, and the asset the other checks share is untouched.
      await ctx.assetsApi.remove(other.id);
    },
  },

  {
    name: "an asset's tags are its own tenant's, not every tenant's",
    async run(ctx) {
      const asset = ctx.state.asset;

      // The tag names on an asset row come from a subquery that joins
      // `asset_tags` to `tags`:
      //
      //   (SELECT GROUP_CONCAT(t.name, ',')
      //      FROM asset_tags at
      //        JOIN tags t ON t.id = at.tag_id
      //      WHERE at.asset_id = a.id) AS tag_names_csv
      //
      // That subquery names no tenant. `asset_tags` is keyed by
      // `(tenant_id, asset_id, tag_id)` — so the *same* asset id may hold
      // link rows under two different tenants, and the subquery would then
      // concatenate **both tenants' tag names** onto one asset.
      //
      // The write path never does that today (`attachTags` links a tag from
      // the same tenant it links the asset into). But the subquery is the
      // one place in the codebase that reads `asset_tags` without a tenant
      // condition, and the rest of the file reads it with one — so the row
      // it depends on is an accident, not a rule.
      //
      // The link row is written directly here, so the check does not depend
      // on a bug in some other door to prove that the read is unscoped.
      const otherTenant = 'contract-other-tenant';
      const foreignTagId = `contract-foreign-tag-${Date.now()}`;
      await queryTestDb(
        ctx.dbName,
        `INSERT INTO tags (id, tenant_id, name, slug) VALUES (?, ?, ?, ?)`,
        [foreignTagId, otherTenant, 'contract-foreign-tag', `contract-foreign-tag-${Date.now()}`],
      );
      await queryTestDb(
        ctx.dbName,
        `INSERT INTO asset_tags (tenant_id, asset_id, tag_id) VALUES (?, ?, ?)`,
        [otherTenant, asset.id, foreignTagId],
      );

      try {
        const read = await ctx.assetsApi.get(asset.id);
        const names = String(read.tag_names || '');
        assert.ok(
          !names.includes('contract-foreign-tag'),
          `another tenant's tag must not appear on this asset — got: ${names}`,
        );
        assert.ok(
          names.includes('contract-tag'),
          `the asset's own tags must still be there — got: ${names}`,
        );
      } finally {
        await queryTestDb(
          ctx.dbName,
          'DELETE FROM asset_tags WHERE asset_id = ? AND tag_id = ?',
          [asset.id, foreignTagId],
        );
        await queryTestDb(ctx.dbName, 'DELETE FROM tags WHERE id = ?', [foreignTagId]);
      }
    },
  },

  {
    name: 'DELETE /assets/:id?permanent=true erases the asset for good',
    async run(ctx) {
      const asset = ctx.state.asset;

      // The recycle bin has to be emptyable: a trashed asset that can be
      // brought back but never erased makes the bin fill up forever. The
      // frontend drives the very same call the interface's purge button
      // makes — `assetsApi.remove(id, true)`.
      await ctx.assetsApi.remove(asset.id);
      const trash = await ctx.assetsApi.list({ status: 'deleted', page_size: 200 });
      assert.equal(trash.items.some((item) => item.id === asset.id), true,
        'the asset must be in the recycle bin before it can be purged');

      await ctx.assetsApi.remove(asset.id, true);
      await expectStatus(ctx.assetsApi.get(asset.id), 404, 'a permanently deleted asset');

      const afterPurge = await ctx.assetsApi.list({ status: 'deleted', page_size: 200 });
      assert.equal(afterPurge.items.some((item) => item.id === asset.id), false,
        'a purged asset must leave the recycle bin for good');
    },
  },
];
