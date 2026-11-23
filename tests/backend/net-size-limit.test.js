'use strict';

/**
 * The size limit has to bound the download, not the result.
 *
 * The old code read the whole body into memory and *then* asked whether it
 * was too big:
 *
 * ```js
 * const buffer = Buffer.from(await response.arrayBuffer());
 * if (buffer.length > maxBytes) { … }
 * ```
 *
 * So the limit only ever rejected a file that had already been held whole in
 * the process. A server that streams without a `content-length` — or one
 * that lies about it — could put as many bytes in memory as it liked, and
 * the check afterwards would report "too large" about a body that was already
 * resident.
 *
 * The limit exists for one reason: not to hold a file the instance was never
 * going to accept. So it has to act **while the body is arriving** — a
 * check after the fact bounds nothing.
 *
 * The body reader is exercised on its own rather than through a whole
 * download: the SSRF guard refuses a loopback address, and weakening it to
 * reach a local test server would trade a real protection for a test.
 *
 * The body is a `ReadableStream` — the same shape `fetch` hands back — so
 * the reader sees exactly what it sees in production.
 */

const assert = require('assert');

const { readBoundedBody } = require('../../src/server/lib/net');

/**
 * A response whose body streams in chunks.
 *
 * @param {number} totalBytes
 * @param {number} chunkBytes
 * @param {{contentLength?: number|null}} options
 * @returns {{response: object, produced: () => number}}
 */
function makeStreamingResponse(totalBytes, chunkBytes, options = {}) {
  let produced = 0;
  let cancelled = false;

  const body = new ReadableStream({
    pull(controller) {
      if (cancelled) return;
      if (produced >= totalBytes) {
        controller.close();
        return;
      }
      const size = Math.min(chunkBytes, totalBytes - produced);
      produced += size;
      controller.enqueue(new Uint8Array(Buffer.alloc(size, 1)));
    },
    cancel() {
      cancelled = true;
    },
  });

  const headers = new Headers();
  const contentLength = options.contentLength === undefined ? null : options.contentLength;
  if (contentLength !== null) headers.set('content-length', String(contentLength));

  return {
    response: { headers, body, arrayBuffer: async () => new ArrayBuffer(0) },
    // A getter, so the caller reads the current count rather than a
    // snapshot taken before the stream ran.
    get produced() {
      return produced;
    },
    get cancelled() {
      return cancelled;
    },
  };
}

(async () => {
  const limit = 1024 * 1024; // 1 MiB
  const huge = 64 * 1024 * 1024; // 64 MiB

  // 1. A chunked body with no declared length: the reader must refuse it
  //    once it passes the limit, not after the whole 64 MiB was produced.
  {
    const stream = makeStreamingResponse(huge, 256 * 1024);
    const { response } = stream;
    const produced = () => stream.produced;
    const cancelled = () => stream.cancelled;
    await assert.rejects(
      () => readBoundedBody(response, limit),
      (error) => {
        assert.strictEqual(error.status, 413, 'an oversized file must be refused with 413');
        return true;
      },
      'a file over the limit must be refused',
    );
    assert.ok(
      produced() <= limit + 1024 * 1024,
      `the download must stop at the limit, but ${produced()} byte(s) were produced`,
    );
    assert.ok(cancelled(), 'the stream must be cancelled — the transfer has to stop');
    console.log(`a chunked download stops at the limit (${produced()} bytes produced)`);
  }

  // 2. A server that declares a small length and sends more: the
  //    declaration cannot be trusted, so the running total is what counts.
  {
    const stream = makeStreamingResponse(huge, 256 * 1024, {
      contentLength: 1024,
    });
    const { response } = stream;
    const produced = () => stream.produced;
    await assert.rejects(
      () => readBoundedBody(response, limit),
      (error) => {
        assert.strictEqual(error.status, 413, 'a lying length must not get past the limit');
        return true;
      },
      'a file that lies about its length must be refused',
    );
    assert.ok(
      produced() <= limit + 1024 * 1024,
      `the download must stop at the limit, but ${produced()} byte(s) were produced`,
    );
    console.log(`a download that lies about its length stops at the limit (${produced()} bytes produced)`);
  }

  // 3. A file under the limit still comes down whole.
  {
    const { response } = makeStreamingResponse(64 * 1024, 16 * 1024);
    const buffer = await readBoundedBody(response, limit);
    assert.strictEqual(buffer.length, 64 * 1024, 'a small file comes down whole');
    console.log('a file under the limit still comes down whole');
  }

  // 4. A declared length over the limit is refused before a byte is read.
  {
    const stream = makeStreamingResponse(huge, 256 * 1024, {
      contentLength: huge,
    });
    const { response } = stream;
    // The stream fills its own queue on creation — that is the runtime's
    // buffer, not the download. What matters is how many bytes the *reader*
    // took, so the body is wrapped to count the reads.
    let read = 0;
    const counted = {
      ...response,
      body: response.body.pipeThrough(
        new TransformStream({
          transform(chunk, controller) {
            read += chunk.length;
            controller.enqueue(chunk);
          },
        }),
      ),
    };
    await assert.rejects(
      () => readBoundedBody(counted, limit),
      (error) => {
        assert.strictEqual(error.status, 413, 'a declared oversize must be refused');
        return true;
      },
      'a declared oversize must be refused',
    );
    assert.strictEqual(read, 0, 'a declared oversize must be refused before any byte is read');
    console.log('a declared oversize is refused before a single byte is read');
  }

  // 5. Exactly at the limit is not over the limit.
  {
    const { response } = makeStreamingResponse(limit, 64 * 1024);
    const buffer = await readBoundedBody(response, limit);
    assert.strictEqual(buffer.length, limit, 'a file exactly at the limit is accepted');
    console.log('a file exactly at the limit is accepted');
  }

  console.log('net size limit OK — the limit bounds the download, not the result');
})().catch((error) => {
  console.error('TEST FAILED:', error && error.stack ? error.stack : error);
  process.exitCode = 1;
});
