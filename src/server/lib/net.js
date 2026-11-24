'use strict';

/**
 * Network helpers for the "import by URL" feature.
 *
 * The server fetches an attacker-supplied URL on behalf of an authenticated
 * user, which is a textbook SSRF hole unless the target is pinned to a
 * public address. Every redirect hop is re-validated, because a public URL
 * can redirect to `http://169.254.169.254/` just as easily as it can
 * redirect to a CDN.
 *
 * And "pinned" is the operative word: the address the guard checked has to
 * be **the address the socket connects to**. Checking an address and then
 * letting the resolver answer again is a check and a hope — the DNS server
 * the attacker controls answers the first query with a public address and
 * the second with the loopback, and the server walks straight into it.
 * So the resolution is done once, and the socket is pinned to it.
 */

const dns = require('dns').promises;
const http = require('http');
const https = require('https');
const net = require('net');
const path = require('path');
const { Readable } = require('stream');

const MAX_REDIRECTS = 3;
const FETCH_TIMEOUT_MS = 30000;

/**
 * @param {string} address
 * @returns {boolean} true when the IPv4 address is not globally routable
 */
function isPrivateIPv4(address) {
  const parts = address.split('.').map((part) => Number(part));
  if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) {
    // An address we cannot parse is not an address we are willing to fetch.
    return true;
  }
  const [a, b] = parts;
  if (a === 0) return true; // "this network"
  if (a === 10) return true; // 10.0.0.0/8
  if (a === 127) return true; // loopback
  if (a === 169 && b === 254) return true; // link-local (incl. cloud metadata)
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12
  if (a === 192 && b === 168) return true; // 192.168.0.0/16
  if (a === 192 && b === 0) return true; // 192.0.0.0/24 (IETF protocol assignments)
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 CGNAT
  if (a >= 224) return true; // multicast + reserved
  return false;
}

/**
 * @param {string} address
 * @returns {boolean} true when the IPv6 address is not globally routable
 */
function isPrivateIPv6(address) {
  const normalized = String(address).toLowerCase().split('%')[0];
  if (normalized === '::' || normalized === '::1') return true;
  if (normalized.startsWith('fe80')) return true; // link-local
  if (normalized.startsWith('fc') || normalized.startsWith('fd')) return true; // unique local
  if (normalized.startsWith('::ffff:')) {
    const mapped = normalized.slice(7);
    return net.isIPv4(mapped) ? isPrivateIPv4(mapped) : true;
  }
  // The translation prefixes. They carry an IPv4 address inside an IPv6 one,
  // and the gateway on the other end turns it back into IPv4 — so
  // `64:ff9b::7f00:1` arrives at `127.0.0.1` and `2002:7f00:1::` arrives at
  // `127.0.0.1` too. Neither is globally routable; both end up inside the
  // local network, which is the one thing this guard exists to prevent.
  if (normalized.startsWith('64:ff9b:')) return true; // NAT64 well-known prefix
  if (normalized.startsWith('2002:')) return true; // 6to4
  return false;
}

/**
 * Whether the private-address guard applies.
 *
 * The guard exists to stop the server being talked into reaching an address
 * only it can see — the cloud metadata service, a database, a host on the
 * local network. The test suite points its webhook receivers at the loopback
 * interface, which the guard refuses, so it needs a way out.
 *
 * The switch is opt-in and off by default: a deployment that never sets it
 * can never be talked into reaching a private address.
 *
 * @returns {boolean}
 */
function privateTargetsAllowed() {
  return process.env.WEBHOOK_ALLOW_PRIVATE_TARGETS === '1';
}

/**
 * A hostname, without the brackets an IPv6 literal carries.
 *
 * `new URL('http://[::1]/').hostname` is `'[::1]'`, which no resolver
 * understands.
 *
 * @param {string} hostname
 * @returns {string}
 */
function bareHost(hostname) {
  const raw = String(hostname || '');
  return raw.startsWith('[') && raw.endsWith(']') ? raw.slice(1, -1) : raw;
}

/**
 * Is this host an address the server must not reach?
 *
 * An address literal is judged directly. A *name* is not resolved here —
 * resolving it at registration time would reject a host that simply has not
 * been deployed yet, and the check that matters is the one made where the
 * request is actually sent.
 *
 * @param {string} hostname
 * @returns {boolean}
 */
function isPrivateHost(hostname) {
  const host = bareHost(hostname);
  if (net.isIPv4(host)) return isPrivateIPv4(host);
  if (net.isIPv6(host)) return isPrivateIPv6(host);
  return false;
}

/**
 * The public addresses a hostname resolves to.
 *
 * A host that resolves to a private, loopback or link-local address is
 * refused: that is the whole point of the check — the server must not be
 * talked into reaching something only it can see.
 *
 * @param {string} hostname
 * @param {(hostname: string) => Promise<Array<{address: string, family: number}>>} [resolve]
 *   the resolver to use. The default is the system one; the tests hand in
 *   their own so the check and the connection can be watched apart.
 * @returns {Promise<Array<{address: string, family: number}>>}
 * @throws {Error & {status: number}}
 */
async function resolvePublicAddresses(hostname, resolve) {
  const host = bareHost(hostname);
  // An address literal does not need a resolver — and some of them (the
  // IPv6 ones) a resolver cannot even be asked about.
  if (net.isIP(host)) {
    if (isPrivateHost(host)) {
      throw Object.assign(new Error('Refusing to fetch a private or loopback address'), { status: 400 });
    }
    return [{ address: host, family: net.isIPv4(host) ? 4 : 6 }];
  }
  const lookup = resolve || ((name) => dns.lookup(name, { all: true }));
  let addresses;
  try {
    addresses = await lookup(host);
  } catch (e) {
    throw Object.assign(new Error(`Host could not be resolved: ${host}`), { status: 400 });
  }
  if (!addresses || !addresses.length) {
    throw Object.assign(new Error(`Host could not be resolved: ${host}`), { status: 400 });
  }
  for (const entry of addresses) {
    const isPrivate = net.isIPv4(entry.address)
      ? isPrivateIPv4(entry.address)
      : isPrivateIPv6(entry.address);
    if (isPrivate) {
      throw Object.assign(new Error('Refusing to fetch a private or loopback address'), { status: 400 });
    }
  }
  return addresses;
}

/**
 * Validate a URL and resolve it to public IP addresses.
 *
 * The addresses come back **with** the URL, because the connection has to be
 * pinned to them: a guard that checks an address and then lets the socket
 * resolve the name a second time has not checked anything — the resolver
 * simply answers differently the second time.
 *
 * @param {string} rawUrl
 * @param {(hostname: string) => Promise<Array<{address: string, family: number}>>} [resolve]
 * @returns {Promise<{url: URL, addresses: Array<{address: string, family: number}>}>}
 * @throws {Error & {status: number}}
 */
async function assertPublicUrl(rawUrl, resolve) {
  let parsed;
  try {
    parsed = new URL(String(rawUrl));
  } catch (e) {
    throw Object.assign(new Error('url is not a valid URL'), { status: 400 });
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw Object.assign(new Error('url must be http(s)'), { status: 400 });
  }
  const addresses = await resolvePublicAddresses(parsed.hostname, resolve);
  return { url: parsed, addresses };
}

/**
 * Read a response body, refusing it the moment it outgrows the limit.
 *
 * The limit exists for one reason: not to hold a file the instance was never
 * going to accept. So it has to act **while the body is arriving** — a
 * check after `arrayBuffer()` has already put the whole thing in memory
 * bounds nothing, and a server that streams without a `content-length`
 * could put as many bytes in the process as it liked.
 *
 * The body is read in chunks and the running total is checked after each
 * one. The moment it passes the limit the transfer is stopped, so the
 * download stops there.
 *
 * @param {Response} response
 * @param {number} maxBytes
 * @param {AbortController} [controller] the controller that owns the fetch
 * @returns {Promise<Buffer>}
 * @throws {Error & {status: number}}
 */
async function readBoundedBody(response, maxBytes, controller) {
  const declaredLength = Number(response.headers.get('content-length') || '0');
  if (declaredLength && declaredLength > maxBytes) {
    throw Object.assign(new Error('Remote file is too large'), { status: 413 });
  }

  if (!response.body) {
    const buffer = Buffer.from(await response.arrayBuffer());
    if (buffer.length > maxBytes) {
      throw Object.assign(new Error('Remote file is too large'), { status: 413 });
    }
    return buffer;
  }

  const reader = response.body.getReader();
  const chunks = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.length;
      if (total > maxBytes) {
        throw Object.assign(new Error('Remote file is too large'), { status: 413 });
      }
      chunks.push(Buffer.from(value));
    }
  } finally {
    // Stop the transfer — the body is refused, so there is nothing to
    // finish reading. Cancelling the reader alone can leave the socket
    // open (the client may already have buffered ahead), so the whole
    // request is aborted as well.
    try {
      await reader.cancel();
    } catch {
      // The stream is already gone; nothing left to release.
    }
    if (controller) {
      try {
        controller.abort();
      } catch {
        // The request is already finished; nothing left to abort.
      }
    }
  }
  return Buffer.concat(chunks, total);
}

/**
 * A resolver that answers only with an address that was already checked.
 *
 * The socket is pinned to the address the guard approved, so a name that
 * answers with a public address the first time and a private one the second
 * cannot get in: the socket never asks the resolver again.
 *
 * @param {Array<{address: string, family: number}>} addresses
 * @returns {(hostname: string, options: any, callback: Function) => void}
 */
function pinnedLookup(addresses) {
  return (hostname, options, callback) => {
    if (options && options.all) return callback(null, addresses);
    const entry = addresses[0];
    return callback(null, entry.address, entry.family);
  };
}

/**
 * Wrap a Node response in the shape the body reader expects.
 *
 * The reader was written against the `fetch` response (a `headers.get` and a
 * `body.getReader`), and it is a good shape: the size check happens while
 * the body arrives. The connection underneath is Node's own `http`/`https`
 * — because that is the one that can be pinned to an address — so this is
 * where the two meet.
 *
 * @param {import('http').IncomingMessage} message
 * @returns {{status: number, ok: boolean, headers: {get: (name: string) => string|null}, body: ReadableStream|null, arrayBuffer: () => Promise<ArrayBuffer>}}
 */
function asFetchResponse(message) {
  const status = message.statusCode || 0;
  const headers = {
    get(name) {
      const value = message.headers[String(name).toLowerCase()];
      if (value === undefined) return null;
      return Array.isArray(value) ? value.join(', ') : String(value);
    },
  };
  const body = new ReadableStream({
    start(controller) {
      message.on('data', (chunk) => controller.enqueue(new Uint8Array(chunk)));
      message.on('end', () => {
        try {
          controller.close();
        } catch {
          // The stream was already closed — nothing left to close.
        }
      });
      message.on('error', (error) => {
        try {
          controller.error(error);
        } catch {
          // The stream was already errored — nothing left to report to.
        }
      });
    },
    cancel() {
      message.destroy();
    },
  });
  return {
    status,
    ok: status >= 200 && status < 300,
    headers,
    body,
    arrayBuffer: async () => {
      const chunks = [];
      for await (const chunk of message) chunks.push(Buffer.from(chunk));
      const joined = Buffer.concat(chunks);
      return joined.buffer.slice(joined.byteOffset, joined.byteOffset + joined.byteLength);
    },
  };
}

/**
 * Open a connection to `url`, pinned to `addresses`.
 *
 * The pinning is the whole point: the socket is told to use the address the
 * guard checked, so the resolver is never asked a second time and a name
 * that changes its answer between the check and the connection cannot get
 * in.
 *
 * @param {URL} url
 * @param {Array<{address: string, family: number}>} addresses
 * @param {{path: string, headers: object, timeoutMs: number}} options
 * @returns {Promise<import('http').IncomingMessage>}
 */
function openPinnedRequest(url, addresses, options) {
  const isHttps = url.protocol === 'https:';
  const lib = isHttps ? https : http;
  const port = url.port ? parseInt(url.port, 10) : isHttps ? 443 : 80;

  return new Promise((resolve, reject) => {
    const request = lib.request(
      {
        method: 'GET',
        hostname: bareHost(url.hostname),
        port,
        path: options.path,
        headers: options.headers,
        timeout: options.timeoutMs,
        // The pin. `lookup` replaces the resolver for this socket, so the
        // address that was checked is the address that is connected.
        lookup: pinnedLookup(addresses),
      },
      (response) => resolve(response),
    );
    request.on('error', reject);
    request.on('timeout', () => {
      request.destroy(new Error(`remote fetch timed out after ${options.timeoutMs}ms`));
    });
    request.end();
  });
}

/**
 * Download a remote file, validating every redirect hop against the SSRF
 * rules above.
 *
 * @param {string} rawUrl
 * @param {number} maxBytes
 * @param {{connect?: Function, resolve?: Function}} [options]
 *   `connect` replaces the connection layer and `resolve` replaces the
 *   resolver — the tests hand in their own so the check and the connection
 *   can be watched apart. In production neither is given: the connection is
 *   pinned to the address the guard checked.
 * @returns {Promise<{buffer: Buffer, mimetype: string, originalname: string}>}
 */
async function fetchRemoteFile(rawUrl, maxBytes, options = {}) {
  const resolve = options.resolve;
  const connect = options.connect;
  let current = String(rawUrl);
  for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
    const { url: parsed, addresses } = await assertPublicUrl(current, resolve);
    // The controller owns this request's lifetime, so the body reader can
    // stop the whole transfer when the file outgrows the limit.
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
    let response;
    try {
      const requestPath = `${parsed.pathname || '/'}${parsed.search || ''}`;
      const raw = connect
        ? await connect({
            url: parsed,
            host: bareHost(parsed.hostname),
            port: parsed.port ? parseInt(parsed.port, 10) : parsed.protocol === 'https:' ? 443 : 80,
            path: requestPath,
            addresses,
            headers: { accept: '*/*' },
          })
        : await openPinnedRequest(parsed, addresses, {
            path: requestPath,
            headers: { accept: '*/*' },
            timeoutMs: FETCH_TIMEOUT_MS,
          });
      response = asFetchResponse(raw);
    } catch (error) {
      clearTimeout(timeout);
      throw error;
    }

    const location = response.headers.get('location');
    if (response.status >= 300 && response.status < 400 && location) {
      clearTimeout(timeout);
      current = new URL(location, parsed).toString();
      continue;
    }
    if (response.status < 200 || response.status >= 300) {
      clearTimeout(timeout);
      throw Object.assign(new Error(`Upstream responded ${response.status}`), { status: 502 });
    }
    let buffer;
    try {
      buffer = await readBoundedBody(response, maxBytes, controller);
    } finally {
      clearTimeout(timeout);
    }
    if (!buffer.length) {
      throw Object.assign(new Error('Remote file is empty'), { status: 400 });
    }
    const contentType = (response.headers.get('content-type') || 'application/octet-stream')
      .split(';')[0]
      .trim();
    let originalname = 'imported-asset';
    try {
      originalname = decodeURIComponent(path.basename(parsed.pathname)) || originalname;
    } catch (e) {
      originalname = path.basename(parsed.pathname) || originalname;
    }
    return { buffer, mimetype: contentType, originalname };
  }
  throw Object.assign(new Error('Too many redirects'), { status: 502 });
}

module.exports = {
  isPrivateIPv4,
  isPrivateIPv6,
  isPrivateHost,
  bareHost,
  privateTargetsAllowed,
  resolvePublicAddresses,
  assertPublicUrl,
  fetchRemoteFile,
  readBoundedBody,
  pinnedLookup,
};
