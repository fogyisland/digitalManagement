/**
 * Runtime contract checks — the outbound integrations.
 *
 * Part of the front↔back guard's runtime half; `tests/lib/runtime-checks.js`
 * owns the runner and the ordering rules.
 *
 * These checks cover everything the system talks *out* to: the API keys
 * that authenticate a third party, the delivery API they unlock, the chunked
 * upload, the import-by-URL guard, the ComfyUI registration, and the
 * webhook endpoints.
 *
 * Two notes on how these are written:
 *
 *   - The webhook endpoint points at an address that refuses connections
 *     (`127.0.0.1:9`). The endpoint is created, exercised and disabled
 *     again within this file, so no real call leaves the machine — and it
 *     runs after every check that produces an asset event, so a delivery
 *     would never fire anyway.
 *   - The uploads use distinct byte sequences. The backend de-duplicates by
 *     file hash, so two "different" files with identical bytes would come
 *     back as one asset.
 */

import assert from 'node:assert/strict';
import {
  expectStatus,
  queryTestDb,
  rawRequest,
  sha256,
  sleep,
  TINY_PNG,
  uniqueBytes,
} from './runtime.js';

/** The backend's smallest accepted chunk size (256 KiB). */
const CHUNK_SIZE = 256 * 1024;

/** A URL that resolves but refuses connections — used for webhook targets. */
const UNREACHABLE_URL = 'http://127.0.0.1:9/unreachable';

/**
 * The endpoints a delivery was made to, once the log says so.
 *
 * The delivery is dispatched **after** the answer has been flushed, on
 * purpose: a receiver that hangs must not hold the caller's request open.
 * So the log row lands a moment after the response, and a check that reads
 * the table the instant it gets its answer reads a table that is not
 * finished yet.
 *
 * So the check polls. The same reasoning as the request-log check on the
 * platform layer: the row is written after the response is flushed, and the
 * check waits for it rather than assuming it is there.
 *
 * @param {object} ctx
 * @param {string} event the event name
 * @param {number} attempts how many times to look
 * @returns {Promise<string[]>} the endpoint ids the event was delivered to
 */
async function waitForDelivery(ctx, event, attempts = 30) {
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    const rows = await queryTestDb(
      ctx.dbName,
      'SELECT endpoint_id FROM webhook_logs WHERE event = ?',
      [event],
    );
    if (rows.length > 0) return rows.map((row) => row.endpoint_id);
    await sleep(100);
  }
  return [];
}

/**
 * @typedef {import('./runtime-checks.js').RuntimeCheck} RuntimeCheck
 */

/** @type {RuntimeCheck[]} */
export const integrationChecks = [
  {
    name: 'an ingest push leaves a row in the audit trail',
    async run(ctx) {
      // The admin paths write an audit row for every change they make. The
      // ingest doors wrote none — so an asset that arrived through an API
      // key, or a title that was changed through one, left no trace at all
      // in the tenant's trail. The trail answered "what changed here?" and
      // the answer was "nothing happened", which is a lie.
      const key = await ctx.apiKeysApi.create({
        name: 'contract-audit-key',
        scopes: ['read', 'write', 'upload'],
      });

      const file = new File([uniqueBytes('contract-audit-asset', 256)], 'audit.png', {
        type: 'image/png',
      });
      const form = new FormData();
      form.append('files', file);
      const uploaded = await fetch(`${ctx.origin}/api/ingest/v1/assets`, {
        method: 'POST',
        headers: { 'x-api-key': key.key },
        body: form,
      });
      assert.equal(uploaded.status, 201, `the ingest must answer 201, got ${uploaded.status}`);
      const asset = (await uploaded.json()).items[0];

      const pushed = await fetch(`${ctx.origin}/api/ingest/v1/assets/${asset.id}/metadata`, {
        method: 'POST',
        headers: { 'x-api-key': key.key, 'content-type': 'application/json' },
        body: JSON.stringify({ title: 'renamed by ingest' }),
      });
      assert.equal(pushed.status, 200, `the metadata push must answer 200, got ${pushed.status}`);

      // The trail must show the change, and it must name the key that made
      // it — an API key is the caller here, not a person.
      const rows = await queryTestDb(
        ctx.dbName,
        'SELECT action, resource_type, resource_id, details FROM audit_logs WHERE resource_id = ?',
        [asset.id],
      );
      assert.ok(rows.length > 0, 'an ingest push must leave a row in the audit trail');

      const updated = rows.find((row) => row.action === 'asset.updated');
      assert.ok(
        updated,
        `the trail must record the metadata change as asset.updated — got ${rows
          .map((row) => row.action)
          .join(', ')}`,
      );
      assert.equal(updated.resource_type, 'asset', 'the row must name what was changed');

      const details = JSON.parse(updated.details || '{}');
      assert.equal(
        details.source,
        'ingest',
        'the row must say the change came through an ingest door',
      );
    },
  },

  {
    name: 'an ingest event reaches only the endpoints that subscribed to it',
    async run(ctx) {
      // An endpoint that subscribed to `asset.created` must not be handed
      // `asset.updated` — the subscription is the whole point of the list.
      // The `/events` door delivered to every active endpoint of the tenant,
      // whatever the endpoint had asked for.
      const key = await ctx.apiKeysApi.create({
        name: 'contract-events-key',
        scopes: ['read', 'write', 'upload'],
      });

      const created = await ctx.webhooksApi.create({
        name: 'Contract Created Only',
        url: UNREACHABLE_URL,
        events: ['asset.created'],
      });
      const other = await ctx.webhooksApi.create({
        name: 'Contract Updated Only',
        url: UNREACHABLE_URL,
        events: ['asset.updated'],
      });

      const response = await fetch(`${ctx.origin}/api/ingest/v1/events`, {
        method: 'POST',
        headers: { 'x-api-key': key.key, 'content-type': 'application/json' },
        body: JSON.stringify({ event: 'asset.updated', payload: { contract: true } }),
      });
      assert.equal(response.status, 202, `the event push must answer 202, got ${response.status}`);
      const body = await response.json();
      assert.equal(
        body.webhooks,
        1,
        `only the endpoint that subscribed to asset.updated may be delivered to — got ${body.webhooks}`,
      );

      // And the delivery log must agree: the subscribed endpoint got the
      // event, the other one did not.
      //
      // The row lands **after** the answer: the dispatch is asynchronous on
      // purpose — a receiver that hangs must not hold the request open — so
      // the log row appears a moment after the 202. The check polls for it
      // rather than assuming it is already there, which is the difference
      // between a check that is right and a check that is right most of the
      // time.
      const endpointIds = await waitForDelivery(ctx, 'asset.updated', 30);

      assert.equal(
        endpointIds.includes(created.id),
        false,
        'an endpoint subscribed to asset.created must not be delivered asset.updated',
      );
      assert.equal(
        endpointIds.includes(other.id),
        true,
        'the endpoint that subscribed to asset.updated must be delivered it',
      );

      await ctx.webhooksApi.remove(created.id);
      await ctx.webhooksApi.remove(other.id);
    },
  },

  {
    name: 'an ingest metadata push cannot borrow another tenant\'s category',
    async run(ctx) {
      // The admin paths check the category against the tenant the asset
      // belongs to — `resolveCategoryId`. The ingest path wrote the id
      // straight from the body, so a key could point an asset at a category
      // its own tenant cannot even see: a dangling reference the other
      // tenant's delete would not clean up, and a shape the tenant boundary
      // is supposed to make impossible.
      const key = await ctx.apiKeysApi.create({
        name: 'contract-category-key',
        scopes: ['read', 'write', 'upload'],
      });

      // A category of another tenant — the seeded tenant's own category is
      // not enough; the point is a category the key's tenant cannot see.
      const otherTenant = 'contract-other-tenant';
      await queryTestDb(
        ctx.dbName,
        'INSERT INTO tenants (id, name, slug, status) VALUES (?, ?, ?, ?)',
        [otherTenant, 'Contract Other Tenant', 'contract-other-tenant', 'active'],
      );
      await queryTestDb(
        ctx.dbName,
        'INSERT INTO categories (id, tenant_id, name, slug) VALUES (?, ?, ?, ?)',
        ['contract-foreign-category', otherTenant, 'Foreign Category', 'foreign-category'],
      );

      // An asset of the key's own tenant, to point at the foreign category.
      const file = new File([uniqueBytes('contract-category-asset', 256)], 'cat.png', {
        type: 'image/png',
      });
      const form = new FormData();
      form.append('files', file);
      const uploaded = await fetch(`${ctx.origin}/api/ingest/v1/assets`, {
        method: 'POST',
        headers: { 'x-api-key': key.key },
        body: form,
      });
      assert.equal(uploaded.status, 201, `the ingest must answer 201, got ${uploaded.status}`);
      const asset = (await uploaded.json()).items[0];

      const response = await fetch(`${ctx.origin}/api/ingest/v1/assets/${asset.id}/metadata`, {
        method: 'POST',
        headers: { 'x-api-key': key.key, 'content-type': 'application/json' },
        body: JSON.stringify({ category_id: 'contract-foreign-category' }),
      });
      assert.equal(response.status, 200, `the metadata push must answer 200, got ${response.status}`);
      const updated = await response.json();
      assert.notEqual(
        updated.category_id,
        'contract-foreign-category',
        'an asset must not be filed under another tenant\'s category',
      );

      // And the row itself must not carry the foreign id.
      const rows = await queryTestDb(
        ctx.dbName,
        'SELECT category_id FROM assets WHERE id = ?',
        [asset.id],
      );
      assert.notEqual(
        rows[0].category_id,
        'contract-foreign-category',
        'the row must not point at another tenant\'s category',
      );
    },
  },

  {
    name: 'an ingest metadata push replaces the tags — the ones that were dropped go away',
    async run(ctx) {
      // The same replacement the admin update makes: the list that comes in
      // is the list the asset carries. Attaching only left every tag the
      // asset had ever been given still on it.
      const key = await ctx.apiKeysApi.create({
        name: 'contract-tag-key',
        scopes: ['read', 'write', 'upload'],
      });

      const file = new File([uniqueBytes('contract-ingest-tag-asset', 256)], 'tag.png', {
        type: 'image/png',
      });
      const form = new FormData();
      form.append('files', file);
      form.append('tag_names', 'contract-ingest-old');
      const uploaded = await fetch(`${ctx.origin}/api/ingest/v1/assets`, {
        method: 'POST',
        headers: { 'x-api-key': key.key },
        body: form,
      });
      assert.equal(uploaded.status, 201, `the ingest must answer 201, got ${uploaded.status}`);
      const asset = (await uploaded.json()).items[0];
      assert.deepEqual(
        [...asset.tag_names],
        ['contract-ingest-old'],
        'the ingest must attach the tags it was given',
      );

      const response = await fetch(`${ctx.origin}/api/ingest/v1/assets/${asset.id}/metadata`, {
        method: 'POST',
        headers: { 'x-api-key': key.key, 'content-type': 'application/json' },
        body: JSON.stringify({ tags: ['contract-ingest-new'] }),
      });
      assert.equal(response.status, 200, `the metadata push must answer 200, got ${response.status}`);
      const updated = await response.json();
      assert.deepEqual(
        [...updated.tag_names],
        ['contract-ingest-new'],
        `the push must replace the tags, not pile onto them — got ${updated.tag_names.join(', ')}`,
      );

      const tags = await ctx.tagsApi.all();
      const dropped = tags.find((tag) => tag.name === 'contract-ingest-old');
      assert.ok(dropped, 'the dropped tag must still exist — only the link goes');
      assert.equal(
        dropped.usage_count,
        0,
        `a tag nobody carries must count nobody — it counts ${dropped.usage_count}`,
      );
    },
  },

  {
    name: 'the API key endpoints hand out the raw key once and mask it afterwards',
    async run(ctx) {
      const created = await ctx.apiKeysApi.create({
        name: 'contract-key',
        scopes: ['read', 'upload'],
        description: 'the render farm\'s key',
      });
      assert.equal(created.name, 'contract-key');
      assert.ok(String(created.key).startsWith('dam_'), 'the raw key must carry the dam_ prefix');
      assert.equal(created.key_prefix, String(created.key).slice(0, 12));
      assert.deepEqual(created.scopes, ['read', 'upload']);
      assert.equal(created.key_masked, undefined, 'the create response must not carry a masked key');
      // A key is a credential somebody has to recognise later — "the render
      // farm's" and "the CI pipeline's" say which one to revoke. The route
      // destructured a description and dropped it: the table had no column
      // for it and the insert never named it.
      assert.equal(
        created.description,
        'the render farm\'s key',
        'an API key must keep the description it was created with',
      );

      const listed = (await ctx.apiKeysApi.list()).find((key) => key.id === created.id);
      assert.ok(listed, 'the new key must show up in the list');
      assert.equal(listed.key_masked, `${created.key_prefix}************************`);
      assert.equal(listed.is_active, true);
      assert.equal(
        listed.description,
        'the render farm\'s key',
        'the list must carry the description too',
      );

      const updated = await ctx.apiKeysApi.update(created.id, {
        name: 'contract-key-renamed',
        description: 'changed by the contract guard',
      });
      assert.equal(updated.name, 'contract-key-renamed');
      assert.equal(
        updated.description,
        'changed by the contract guard',
        'an API key must keep the description it was changed to',
      );

      // A second key, used only to prove that DELETE takes a key out of
      // circulation — the first one stays active for the delivery check below.
      //
      // The list deliberately shows only **usable** credentials
      // (`apikeys.js`: `status = 'active' AND is_active = 1`), so a revoked key
      // leaves it rather than appearing disabled: listing it would tell the
      // reader they still hold a credential they no longer have. The row itself
      // survives, because the audit trail has to be able to answer "this key
      // existed, and who took it back when".
      //
      // This used to expect the opposite — a revoked key still in the list with
      // `is_active === false`, which is what the route did before the list was
      // narrowed. Both halves are checked: gone from the list, still in the
      // table. Checking only the first would not tell a soft disable apart from
      // a hard delete.
      const disposable = await ctx.apiKeysApi.create({ name: 'contract-key-disposable' });
      await ctx.apiKeysApi.revoke(disposable.id);
      const revoked = (await ctx.apiKeysApi.list()).find((key) => key.id === disposable.id);
      assert.equal(revoked, undefined, 'a revoked key must leave the list of usable credentials');
      const revokedRow = await queryTestDb(
        ctx.dbName,
        'SELECT is_active FROM api_keys WHERE id = ?',
        [disposable.id],
      );
      assert.equal(revokedRow.length, 1, 'DELETE must disable the key, not erase it');
      assert.equal(Number(revokedRow[0].is_active), 0, 'the row must stay, disabled, for the audit trail');

      ctx.state.apiKey = created;
    },
  },

  {
    name: 'the delivery API accepts the API key and enforces the scopes',
    async run(ctx) {
      const key = ctx.state.apiKey.key;

      const read = await rawRequest(ctx.origin, 'GET', '/api/public/v1/delivery/assets', {
        headers: { 'x-api-key': key },
      });
      assert.equal(read.status, 200);
      assert.ok(Array.isArray(read.body.items));

      const missing = await rawRequest(ctx.origin, 'GET', '/api/public/v1/delivery/assets');
      assert.equal(missing.status, 401, 'a delivery call without a key must be rejected');

      const readOnly = await ctx.apiKeysApi.create({ name: 'contract-read-only', scopes: ['read'] });
      const forbidden = await rawRequest(ctx.origin, 'POST', '/api/public/v1/delivery/upload', {
        headers: { 'x-api-key': readOnly.key },
      });
      assert.equal(forbidden.status, 403, 'a key without the upload scope must be rejected');
      assert.match(String(forbidden.body.detail), /Missing scope/);

      // The file has to be a type the library accepts — the check is about
      // the **scope**, not about the file type, and a `.bin` is not a type
      // this library takes.
      //
      // The bytes are unique on purpose: the library recognises a file it
      // has already seen by its hash, and a repeated upload answers with
      // the **earlier** asset rather than a new one. Two checks that push
      // the same bytes would therefore see the first check's asset, not
      // their own.
      const bytes = uniqueBytes('contract-delivery', 256);
      const form = new FormData();
      form.append('files', new File([bytes], 'contract-delivery.png', {
        type: 'image/png',
      }));
      form.append('title', 'contract-delivery');
      const upload = await fetch(`${ctx.origin}/api/public/v1/delivery/upload`, {
        method: 'POST',
        headers: { 'x-api-key': key },
        body: form,
      });
      assert.equal(upload.status, 201);
      const payload = await upload.json();
      assert.equal(payload.count, 1);
      assert.equal(payload.items[0].source, 'public');
    },
  },

  {
    name: 'the manifest answers an API key — it is the external system\'s contract',
    async run(ctx) {
      // The manifest is the library's own listing, and the spec says it is
      // there for the outside: "全部资产的清单索引，给外部系统用". An
      // external system holds an API key — a user JWT is not something a
      // script can carry.
      //
      // The route asked for a user token, so the one credential an external
      // system can actually hold was turned away: 401. The listing was
      // there and the reader had no way in.
      const key = await ctx.apiKeysApi.create({
        name: 'contract-manifest-key',
        scopes: ['read'],
      });

      const read = await rawRequest(ctx.origin, 'GET', '/api/v1/manifest', {
        headers: { 'x-api-key': key.key },
      });
      assert.equal(
        read.status,
        200,
        `the manifest must answer an API key — got ${read.status}: ${JSON.stringify(read.body)}`,
      );
      assert.ok(Array.isArray(read.body.assets), 'the manifest must carry its assets');
      assert.ok(typeof read.body.total === 'number', 'the manifest must carry a total');

      // A key that may only write has no business reading a listing.
      const writeOnly = await ctx.apiKeysApi.create({
        name: 'contract-manifest-write-only',
        scopes: ['write'],
      });
      const refused = await rawRequest(ctx.origin, 'GET', '/api/v1/manifest', {
        headers: { 'x-api-key': writeOnly.key },
      });
      assert.equal(
        refused.status,
        403,
        `a key without the read scope must be refused — got ${refused.status}`,
      );

      // And no credential at all is still no credential.
      const anonymous = await rawRequest(ctx.origin, 'GET', '/api/v1/manifest');
      assert.equal(
        anonymous.status,
        401,
        `the manifest must refuse an anonymous call — got ${anonymous.status}`,
      );

      // And it stays a scoped listing: the key speaks for one tenant, so
      // the manifest is that tenant's assets.
      const rows = await queryTestDb(
        ctx.dbName,
        'SELECT DISTINCT tenant_id FROM assets WHERE status != \'deleted\'',
      );
      const keyTenant = await queryTestDb(
        ctx.dbName,
        'SELECT tenant_id FROM api_keys WHERE name = ?',
        ['contract-manifest-key'],
      );
      assert.equal(keyTenant.length, 1, 'the key must be in the table');
      const scope = await queryTestDb(
        ctx.dbName,
        'SELECT tenant_id FROM assets WHERE tenant_id = ? AND status != \'deleted\'',
        [keyTenant[0].tenant_id],
      );
      const foreign = rows.filter((row) => row.tenant_id !== keyTenant[0].tenant_id);
      for (const asset of read.body.assets) {
        assert.equal(
          asset.tenant_id,
          keyTenant[0].tenant_id,
          'the manifest must carry only the key\'s own tenant',
        );
      }
      // Nothing of another tenant may leak through the listing.
      if (foreign.length > 0) {
        const foreignIds = await queryTestDb(
          ctx.dbName,
          'SELECT id FROM assets WHERE tenant_id != ? AND status != \'deleted\'',
          [keyTenant[0].tenant_id],
        );
        const listed = new Set(read.body.assets.map((asset) => asset.id));
        for (const foreign of foreignIds) {
          assert.equal(
            listed.has(foreign.id),
            false,
            'the manifest must not carry another tenant\'s asset',
          );
        }
      }
    },
  },

  {
    name: 'the tool catalogue tells the reader what the token unlocks',
    async run(ctx) {
      // The person configuring an AI client needs to know what the token
      // gives it. The MCP page explained *how* to configure a client, but
      // never said *which tools* it would get — so the reader had to ask
      // the client and hope.
      //
      // The catalogue answers for the account that asks: a viewer's token
      // gets the reads, an editor's gets the writes as well.
      const catalogue = await ctx.client.apiGet('/mcp/tools');
      assert.ok(Array.isArray(catalogue.tools), 'the catalogue must carry its tools');
      assert.ok(catalogue.tools.length > 0, 'the catalogue must not be empty');

      const names = catalogue.tools.map((tool) => tool.name);
      for (const wanted of ['list_assets', 'get_asset', 'list_categories', 'list_tags']) {
        assert.ok(
          names.includes(wanted),
          `the catalogue must name the read tool "${wanted}" — it has ${names.join(', ')}`,
        );
      }

      // Every tool has to say what it is — a name alone tells the reader
      // nothing about what the client will be able to do.
      for (const tool of catalogue.tools) {
        assert.ok(typeof tool.name === 'string' && tool.name, 'a tool must be named');
        assert.ok(
          typeof tool.description === 'string' && tool.description.length > 0,
          `the tool "${tool.name}" must say what it does`,
        );
        assert.ok(
          typeof tool.title === 'string' && tool.title.length > 0,
          `the tool "${tool.name}" must carry a title`,
        );
      }
    },
  },

  {
    name: 'the chunked upload assembles the parts in index order',
    async run(ctx) {
      const payload = uniqueBytes('contract-chunked', CHUNK_SIZE + 17);
      const session = await ctx.assetsApi.initUpload({
        filename: 'contract-chunked.png',
        file_size: payload.length,
        mime_type: 'image/png',
        chunk_size: CHUNK_SIZE,
        title: 'contract-chunked',
      });
      assert.equal(session.chunk_size, CHUNK_SIZE);
      assert.equal(session.total_chunks, 2);
      assert.deepEqual(session.received_chunks, []);

      // Deliberately out of order — the backend must sort the parts by index.
      const second = await ctx.assetsApi.uploadChunk(
        session.session_id,
        1,
        new Blob([payload.subarray(CHUNK_SIZE)]),
      );
      assert.deepEqual(second.received_chunks, [1]);

      const first = await ctx.assetsApi.uploadChunk(
        session.session_id,
        0,
        new Blob([payload.subarray(0, CHUNK_SIZE)]),
      );
      assert.deepEqual(first.received_chunks, [0, 1]);

      const asset = await ctx.assetsApi.completeUpload({ session_id: session.session_id });
      assert.equal(asset.file_hash, sha256(payload), 'the assembled file must hash to the source');
      assert.equal(asset.file_size, payload.length);
      assert.equal(asset.original_name, 'contract-chunked.png');
      assert.equal(asset.title, 'contract-chunked');
      assert.equal(asset.source, 'chunked-upload');
    },
  },

  {
    name: 'the chunked upload carries the same metadata as the one-shot upload',
    async run(ctx) {
      // The two upload doors have to write the same fields.
      //
      // The one-shot door (`POST /assets/upload`) takes `prompt`, `seed`,
      // `model_name`, `job_id`, `source_tool` and `metadata_json` and puts
      // them on the asset row. The chunked door used to write four fields
      // and drop the rest — so an AI image uploaded through the chunked
      // path arrived with no prompt, no seed and no model, and the row was
      // quietly a worse record than the same file uploaded the other way.
      //
      // The metadata is not the session's business: the session is a
      // *transport* — it carries the file and the fields that have to be
      // known before the bytes move (the file name, the size). Everything
      // else is a property of the asset, and it arrives with the request
      // that closes the upload.
      const payload = uniqueBytes('contract-chunked-meta', CHUNK_SIZE + 3);
      const session = await ctx.assetsApi.initUpload({
        filename: 'contract-chunked-meta.png',
        file_size: payload.length,
        mime_type: 'image/png',
        chunk_size: CHUNK_SIZE,
      });
      assert.equal(session.total_chunks, 2);

      await ctx.assetsApi.uploadChunk(
        session.session_id,
        0,
        new Blob([payload.subarray(0, CHUNK_SIZE)]),
      );
      await ctx.assetsApi.uploadChunk(
        session.session_id,
        1,
        new Blob([payload.subarray(CHUNK_SIZE)]),
      );

      const asset = await ctx.assetsApi.completeUpload({
        session_id: session.session_id,
        title: 'contract-chunked-meta',
        prompt: 'a contract prompt',
        seed: 4242,
        model_name: 'contract-model',
        job_id: 'contract-chunked-job',
        source_tool: 'comfyui',
        metadata_json: JSON.stringify({ steps: 30, sampler: 'euler_a' }),
      });

      assert.equal(asset.title, 'contract-chunked-meta', 'the title must survive the walk');
      assert.equal(asset.prompt, 'a contract prompt', 'the prompt must survive the walk');
      assert.equal(asset.seed, 4242, 'the seed must survive the walk');
      assert.equal(asset.model_name, 'contract-model', 'the model must survive the walk');
      assert.equal(asset.job_id, 'contract-chunked-job', 'the job id must survive the walk');
      assert.equal(asset.source_tool, 'comfyui', 'the source tool must survive the walk');
      // The DTO hands the metadata back as the text it was stored as — the
      // same shape the one-shot door returns.
      assert.deepEqual(
        JSON.parse(asset.metadata_json ?? 'null'),
        { steps: 30, sampler: 'euler_a' },
        `the metadata must survive the walk — it says ${asset.metadata_json}`,
      );
    },
  },

  {
    name: 'the upload interface slices the file and walks the whole chunked path',
    async run(ctx) {
      // The interface drives the chunked protocol through
      // `useChunkedUpload` — the hook that decides the threshold, slices
      // the file and sends the parts. This check drives that hook's own
      // functions against the real backend, so a mistake in the slicing or
      // in the walk shows up here and not in a browser.
      const payload = uniqueBytes('contract-interface-chunked', CHUNK_SIZE * 2 + 11);
      const file = new File([payload], 'contract-interface-chunked.png', {
        type: 'image/png',
      });

      // The threshold decides the road: below it one request, above it the
      // chunks. A file of this size must take the chunked one when the
      // threshold is lowered.
      assert.equal(
        ctx.chunkedUpload.shouldChunk(file.size, ctx.chunkedUpload.thresholdBytes),
        false,
        `a ${file.size} byte file must stay on the single-request road at the default threshold`,
      );
      assert.equal(
        ctx.chunkedUpload.shouldChunk(file.size, 1024),
        true,
        'a file over a small threshold must take the chunked road',
      );

      // The slices must add up to the whole file, in order.
      const slices = ctx.chunkedUpload.sliceFile(file, CHUNK_SIZE);
      assert.equal(slices.length, 3, `a ${file.size} byte file must be 3 slices of ${CHUNK_SIZE}`);
      const rejoined = Buffer.concat(
        await Promise.all(slices.map(async (slice) => Buffer.from(await slice.arrayBuffer()))),
      );
      assert.equal(rejoined.length, payload.length, 'the slices must add up to the whole file');
      assert.ok(rejoined.equals(payload), 'the slices must be the file, in order');

      // And the whole walk: the hook sends the parts and closes the
      // upload, and the assembled file must be the file that went in.
      //
      // The chunk size is the **backend's** to pick — the hook asks for a
      // session and slices by the `chunk_size` the session answers with.
      // So the number of chunks here is the backend's arithmetic on the
      // file size, not this check's.
      const result = await ctx.chunkedUpload.uploadFile(file, {
        thresholdBytes: 1024,
        title: 'contract-interface-chunked',
      });
      assert.equal(result.chunked, true, 'the upload must have taken the chunked road');
      assert.equal(result.asset.file_hash, sha256(payload), 'the assembled file must hash to the source');
      assert.equal(result.asset.file_size, payload.length);
      assert.equal(result.asset.source, 'chunked-upload');
      assert.equal(result.asset.title, 'contract-interface-chunked');
    },
  },

  {
    name: 'POST /assets/import-url validates the URL and refuses a private address',
    async run(ctx) {
      await expectStatus(ctx.importUrlByUrl({ url: '' }), 400, 'import-url without a url');

      const error = await expectStatus(
        ctx.importUrlByUrl({ url: 'http://127.0.0.1:9/private.png' }),
        400,
        'import-url against a loopback address',
      );
      assert.match(String(error.response.data.detail), /private or loopback/);
    },
  },

  {
    name: 'the ComfyUI registration registers a placeholder and finds it again',
    async run(ctx) {
      const jobId = 'contract-job-1';
      const placeholder = await ctx.registerAssetByComfyJob(jobId, { title: 'Contract Job' });
      assert.equal(placeholder.job_id, jobId);
      assert.equal(placeholder.status, 'processing');
      assert.equal(placeholder.asset_type, 'other');
      assert.equal(placeholder.title, 'Contract Job');

      const found = await ctx.lookupComfyUiJob(jobId);
      assert.ok(found, 'the registered job must be found again');
      assert.equal(found.id, placeholder.id);

      const missing = await ctx.lookupComfyUiJob('contract-job-unknown');
      assert.equal(missing, null, 'an unknown job must resolve to null, not to an exception');
    },
  },

  {
    name: 'GET /assets?job_id= finds the job, and the free-text search does not',
    async run(ctx) {
      // The job id is a column of its own, and the backend has a filter for
      // it: `buildAssetWhere` answers `job_id` with `a.job_id = ?`.
      //
      // The free-text search `q` looks at the title, the description and the
      // original file name — **not** at the job id. So the two filters find
      // different things, and the Jobs page needs the one that matches.
      //
      // The asset here is a **real upload** carrying a job id — the shape a
      // ComfyUI run produces. Its original file name is a picture's name, so
      // the two searches cannot accidentally agree.
      //
      // (The placeholder path stores the job id as the original name, which
      // makes the free-text search find it by accident. That is a property
      // of the placeholder, not of the search.)
      const jobId = 'contract-job-9f2c4a7b';
      const file = new File([TINY_PNG], 'contract-job-output.png', { type: 'image/png' });
      const uploaded = await ctx.assetsApi.upload(file, {
        title: 'Contract Job Nine',
        job_id: jobId,
        source_tool: 'comfyui',
      });
      const asset = uploaded.items[0];
      assert.equal(asset.job_id, jobId, 'the upload must carry the job id');

      const byJobId = await ctx.assetsApi.list({ job_id: jobId });
      assert.equal(
        byJobId.items.some((row) => row.id === asset.id),
        true,
        `the job_id filter must find the job — got ${JSON.stringify(byJobId.items.map((a) => a.id))}`,
      );

      const byText = await ctx.assetsApi.list({ keyword: jobId });
      assert.equal(
        byText.items.some((row) => row.id === asset.id),
        false,
        'the free-text search does not look at the job id — that is why the Jobs ' +
          'page has to send the job_id filter instead of stuffing the id into q',
      );
    },
  },

  {
    name: 'the ingest API accepts a key of the right scope and refuses one without it',
    async run(ctx) {
      // The key created by the first check carries `read,upload`; a second
      // one is created with `read` only, so the scope rule is what separates
      // the two calls rather than the credential being invalid.
      const key = ctx.state.apiKey.key;
      const uploaderKey = await ctx.apiKeysApi.create({
        name: 'contract-ingest-uploader',
        scopes: ['read', 'upload'],
      });
      const readOnlyKey = await ctx.apiKeysApi.create({
        name: 'contract-ingest-reader',
        scopes: ['read'],
      });
      assert.ok(key, 'the earlier API key must still be available');

      const bytes = uniqueBytes('contract-ingest', 512);
      const form = new FormData();
      form.append('files', new File([bytes], 'contract-ingest.png', {
        type: 'image/png',
      }));
      form.append('title', 'contract-ingest');
      const accepted = await fetch(`${ctx.origin}/api/ingest/v1/assets`, {
        method: 'POST',
        headers: { 'x-api-key': uploaderKey.key },
        body: form,
      });
      assert.equal(accepted.status, 201, `an ingest upload must answer 201, got ${accepted.status}`);
      const payload = await accepted.json();
      assert.equal(payload.count, 1, 'the ingest endpoint must return one asset per file');
      const ingested = payload.items[0];
      assert.equal(ingested.title, 'contract-ingest');
      assert.equal(ingested.source, 'ingest', 'an ingested asset must record its entry point');
      assert.ok(ingested.tenant_id, 'an ingested asset must report the tenant of its key');
      assert.equal(
        ingested.tenant_id,
        ctx.state.login.user.tenant_id,
        'an ingested asset must belong to the tenant the key was created in',
      );

      // The same file again is a duplicate within the tenant, not a new asset.
      const formAgain = new FormData();
      formAgain.append('files', new File([bytes], 'contract-ingest.png', {
        type: 'image/png',
      }));
      const duplicate = await fetch(`${ctx.origin}/api/ingest/v1/assets`, {
        method: 'POST',
        headers: { 'x-api-key': uploaderKey.key },
        body: formAgain,
      });
      assert.equal(duplicate.status, 200, 'a duplicate ingest must answer 200, not create a row');
      assert.equal((await duplicate.json()).items[0].id, ingested.id);

      // A key without `upload` cannot push an asset.
      const formDenied = new FormData();
      formDenied.append('files', new File([uniqueBytes('contract-ingest-denied', 64)], 'x.png', {
        type: 'image/png',
      }));
      const denied = await fetch(`${ctx.origin}/api/ingest/v1/assets`, {
        method: 'POST',
        headers: { 'x-api-key': readOnlyKey.key },
        body: formDenied,
      });
      assert.equal(denied.status, 403, 'a key without the upload scope must be refused');
      assert.match(String((await denied.json()).detail), /Missing scope/);

      const anonymous = await rawRequest(ctx.origin, 'POST', '/api/ingest/v1/assets');
      assert.equal(anonymous.status, 401, 'the ingest API must require a key');

      ctx.state.ingested = ingested;
    },
  },

  {
    name: 'the ComfyUI ingest endpoint uploads the artifact and registers the job in one call',
    async run(ctx) {
      const uploaderKey = await ctx.apiKeysApi.create({
        name: 'contract-comfyui-uploader',
        scopes: ['read', 'upload'],
      });
      const readOnlyKey = await ctx.apiKeysApi.create({
        name: 'contract-comfyui-reader',
        scopes: ['read'],
      });

      const jobId = 'contract-comfyui-job-1';
      const bytes = uniqueBytes('contract-comfyui', 512);
      const form = new FormData();
      form.append('files', new File([bytes], 'contract-comfyui.png', {
        type: 'image/png',
      }));
      form.append('title', 'Contract ComfyUI');
      form.append('tag_names', 'comfyui,contract');
      form.append('prompt', 'a quiet harbour at dawn');
      form.append('seed', '12345');
      const uploaded = await fetch(`${ctx.origin}/api/ingest/v1/comfyui/${jobId}`, {
        method: 'POST',
        headers: { 'x-api-key': uploaderKey.key },
        body: form,
      });
      assert.equal(uploaded.status, 201, `the ComfyUI ingest must answer 201, got ${uploaded.status}`);
      const payload = await uploaded.json();
      assert.equal(payload.count, 1, 'the ComfyUI ingest must return one asset per file');
      const asset = payload.items[0];

      // The correlation the endpoint exists for: the asset carries the job id
      // that was in the path, and the admin lookup finds it by that id.
      assert.equal(asset.job_id, jobId, 'the asset must carry the job id from the path');
      assert.equal(asset.source_tool, 'comfyui', 'the asset must record the tool it came from');
      assert.equal(asset.title, 'Contract ComfyUI');
      assert.equal(asset.prompt, 'a quiet harbour at dawn');
      assert.equal(asset.seed, 12345);
      assert.equal(
        asset.tenant_id,
        ctx.state.login.user.tenant_id,
        'the asset must belong to the tenant the key was created in',
      );

      const found = await ctx.lookupComfyUiJob(jobId);
      assert.ok(found, 'the uploaded asset must be found again by its job id');
      assert.equal(found.id, asset.id, 'the lookup must return the asset the ingest created');

      // A key without the `upload` scope cannot push an artifact.
      const deniedForm = new FormData();
      deniedForm.append('files', new File([uniqueBytes('contract-comfyui-denied', 64)], 'x.png', {
        type: 'image/png',
      }));
      const denied = await fetch(`${ctx.origin}/api/ingest/v1/comfyui/contract-comfyui-denied`, {
        method: 'POST',
        headers: { 'x-api-key': readOnlyKey.key },
        body: deniedForm,
      });
      assert.equal(denied.status, 403, 'a key without the upload scope must be refused');
      assert.match(String((await denied.json()).detail), /Missing scope/);

      const anonymous = await rawRequest(ctx.origin, 'POST', `/api/ingest/v1/comfyui/${jobId}`);
      assert.equal(anonymous.status, 401, 'the ComfyUI ingest must require a key');
    },
  },

  {
    name: 'the placeholder registration keeps a seed that was sent as a string',
    async run(ctx) {
      // The ComfyUI node sends the seed as a string — `str(int(seed))` — so
      // the placeholder route has to read a string as the number it spells.
      // It used to guard the seed with `Number.isFinite`, which does not
      // coerce: `Number.isFinite("12345")` is false, so the seed was
      // dropped and the asset could not be reproduced.
      const jobId = 'contract-placeholder-seed-job';
      const created = await ctx.client.apiPost('/assets/from-comfyui/' + jobId, {
        title: 'Contract Placeholder Seed',
        prompt: 'a quiet harbour at dawn',
        seed: '987654',
      });
      assert.equal(created.status, 'processing', 'a placeholder is still waiting for its output');
      assert.equal(
        created.seed,
        987654,
        'a seed sent as a string must be stored as the number it spells',
      );

      // And the same seed as a number must land in the same place.
      const numeric = await ctx.client.apiPost('/assets/from-comfyui/contract-placeholder-seed-job-2', {
        title: 'Contract Placeholder Seed Number',
        seed: 987654,
      });
      assert.equal(numeric.seed, 987654, 'a numeric seed must be stored as it is');
    },
  },

  {
    name: 'a node announces itself, and the platform answers with the address it lives at',
    async run(ctx) {
      const uploaderKey = await ctx.apiKeysApi.create({
        name: 'contract-node-uploader',
        scopes: ['read', 'upload'],
      });
      const nodeKey = 'contract-node-1';
      const body = {
        node_key: nodeKey,
        name: 'Contract Node',
        version: '2.0.0',
        comfyui_version: '0.3.40',
        platform: 'Windows 11 AMD64',
      };

      const first = await fetch(`${ctx.origin}/api/ingest/v1/nodes/register`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-api-key': uploaderKey.key },
        body: JSON.stringify(body),
      });
      assert.equal(first.status, 200, `the node registration must answer 200, got ${first.status}`);
      const payload = await first.json();
      assert.ok(payload.node_id, 'the registration must answer the row it wrote');
      assert.equal(payload.node_key, nodeKey);
      assert.ok(payload.platform_url, 'the registration must answer the address the platform lives at');
      assert.equal(payload.status, 'online', 'a node that just spoke is online');

      // The registration is idempotent: the same node announcing itself again
      // refreshes its row rather than adding a second one.
      const again = await fetch(`${ctx.origin}/api/ingest/v1/nodes/register`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-api-key': uploaderKey.key },
        body: JSON.stringify(body),
      });
      assert.equal(again.status, 200);
      assert.equal(
        (await again.json()).node_id,
        payload.node_id,
        'the same node must land on the same row',
      );

      const anonymous = await rawRequest(ctx.origin, 'POST', '/api/ingest/v1/nodes/register', {
        body: body,
      });
      assert.equal(anonymous.status, 401, 'the registration must require a key');

      const nameless = await rawRequest(ctx.origin, 'POST', '/api/ingest/v1/nodes/register', {
        headers: { 'x-api-key': uploaderKey.key },
        body: { name: 'no key of its own' },
      });
      assert.equal(nameless.status, 400, 'a node without a node_key must be refused');

      ctx.state.comfyNode = payload;
    },
  },

  {
    name: 'the tenant sees the nodes that push into it, and only those',
    async run(ctx) {
      const nodes = await ctx.comfyNodesApi.list();
      const mine = nodes.find((node) => node.node_key === ctx.state.comfyNode.node_key);
      assert.ok(mine, 'the node that just announced itself must show up in the list');
      assert.equal(mine.name, 'Contract Node');
      assert.equal(mine.version, '2.0.0');
      assert.equal(mine.comfyui_version, '0.3.40');
      assert.equal(mine.status, 'online');
      assert.ok(mine.last_seen_at, 'the list must say when the node last spoke');
    },
  },

  {
    name: 'the workflow travels with the asset and comes back as a file',
    async run(ctx) {
      const uploaderKey = await ctx.apiKeysApi.create({
        name: 'contract-workflow-uploader',
        scopes: ['read', 'upload'],
      });
      const workflow = JSON.stringify(
        { '1': { class_type: 'KSampler', inputs: { seed: 42 } } },
        null,
        2,
      );
      const jobId = 'contract-workflow-job-1';
      const form = new FormData();
      form.append('files', new File([uniqueBytes('contract-workflow', 512)], 'contract.png', {
        type: 'image/png',
      }));
      form.append('title', 'Contract Workflow');
      form.append('workflow_json', workflow);
      const uploaded = await fetch(`${ctx.origin}/api/ingest/v1/comfyui/${jobId}`, {
        method: 'POST',
        headers: { 'x-api-key': uploaderKey.key },
        body: form,
      });
      assert.equal(uploaded.status, 201, `the ComfyUI ingest must answer 201, got ${uploaded.status}`);
      const asset = (await uploaded.json()).items[0];
      assert.equal(asset.has_workflow, true, 'the asset must say that it carries a workflow');

      // The asset the interface reads must say the same.
      const detail = await ctx.assetsApi.get(asset.id);
      assert.equal(detail.has_workflow, true);

      // The workflow itself is handed over as the body of the response: it is
      // a document that came with the asset, not a file on disk.
      const download = await rawRequest(ctx.origin, 'GET', `/api/v1/assets/${asset.id}/workflow`, {
        headers: { Authorization: `Bearer ${ctx.client.getToken()}` },
      });
      assert.equal(download.status, 200, `the workflow download must answer 200, got ${download.status}`);
      const received = typeof download.body === 'string' ? JSON.parse(download.body) : download.body;
      assert.deepEqual(
        received,
        JSON.parse(workflow),
        'the workflow must come back as it went in',
      );
      assert.match(
        String(download.headers['content-disposition'] || ''),
        /attachment/,
        'the workflow must be handed over as a file',
      );
    },
  },

  {
    name: 'an asset without a workflow says so, and there is nothing to download',
    async run(ctx) {
      const uploaderKey = await ctx.apiKeysApi.create({
        name: 'contract-no-workflow-uploader',
        scopes: ['read', 'upload'],
      });
      const form = new FormData();
      form.append('files', new File([uniqueBytes('contract-no-workflow', 512)], 'plain.png', {
        type: 'image/png',
      }));
      const uploaded = await fetch(`${ctx.origin}/api/ingest/v1/comfyui/contract-no-workflow-job`, {
        method: 'POST',
        headers: { 'x-api-key': uploaderKey.key },
        body: form,
      });
      assert.equal(uploaded.status, 201);
      const asset = (await uploaded.json()).items[0];
      assert.equal(asset.has_workflow, false, 'an asset without a workflow must say so');

      const download = await rawRequest(ctx.origin, 'GET', `/api/v1/assets/${asset.id}/workflow`, {
        headers: { Authorization: `Bearer ${ctx.client.getToken()}` },
      });
      assert.equal(download.status, 404, 'there is no workflow to download');
    },
  },

  {
    name: 'the webhook endpoints validate the events and the URL, and disable on delete',
    async run(ctx) {
      const created = await ctx.webhooksApi.create({
        name: 'Contract Webhook',
        url: UNREACHABLE_URL,
        events: ['asset.created'],
      });
      assert.equal(created.name, 'Contract Webhook');
      assert.deepEqual(created.events, ['asset.created']);
      assert.ok(typeof created.secret === 'string' && created.secret.length > 0);

      const listed = (await ctx.webhooksApi.list()).find((item) => item.id === created.id);
      assert.ok(listed, 'the new endpoint must show up in the list');
      assert.deepEqual(listed.events, ['asset.created']);
      assert.equal(listed.is_active, true);
      assert.equal(listed.secret, undefined, 'the secret must not be readable after creation');

      const updated = await ctx.webhooksApi.update(created.id, {
        name: 'Contract Webhook 2',
        events: ['asset.created', 'asset.updated'],
      });
      assert.equal(updated.name, 'Contract Webhook 2');
      assert.deepEqual(updated.events, ['asset.created', 'asset.updated']);

      await expectStatus(
        ctx.webhooksApi.create({
          name: 'Bad Events',
          url: UNREACHABLE_URL,
          events: ['asset.exploded'],
        }),
        400,
        'a webhook subscribed to an unknown event',
      );
      await expectStatus(
        ctx.webhooksApi.create({ name: 'Bad Url', url: 'not-a-url' }),
        400,
        'a webhook with a non-http url',
      );

      await ctx.webhooksApi.remove(created.id);
      const after = (await ctx.webhooksApi.list()).find((item) => item.id === created.id);
      assert.equal(after.is_active, false, 'DELETE must disable the endpoint, not erase it');
    },
  },
];
