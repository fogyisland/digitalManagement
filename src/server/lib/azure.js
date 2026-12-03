'use strict';

/**
 * Azure Blob Storage adapter (REST + Shared Key).
 *
 * Azure Blob is not an S3 service, so it cannot use the SigV4 adapter. This
 * module implements just the four operations the product needs: put, read,
 * delete and a connection test. Reads are proxied through this server so the
 * browser keeps using the same signed `/storage/...` links as local files.
 */

const crypto = require('node:crypto');

const API_VERSION = '2021-12-02';

function normalizeAccount(value) {
  return String(value || '').trim().replace(/[^a-z0-9]/gi, '').toLowerCase();
}

function origin(config) {
  const suffix = String(config.suffix || 'blob.core.windows.net').trim().replace(/^https?:\/\//, '').replace(/\/+$/, '');
  return `https://${config.account}.${suffix}`;
}

function blobPath(config, key) {
  const clean = String(key || '').split('\\').join('/').replace(/^\/+/, '');
  return `${config.container}/${clean}`;
}

/**
 * The path as it goes on the wire, percent-encoded per segment.
 *
 * The signature and the request have to name the **same** path: Azure compares
 * the canonicalized resource against the URL it received. The signature signed
 * the raw path while the request asked for the encoded one, so every object
 * under a non-ASCII category name — `图片`, `影片`, the product's own defaults
 * — failed with `AuthenticationFailed` because the two strings disagreed. For
 * an ASCII path the two forms are identical, which is why this went unnoticed.
 */
function encodedResource(resource) {
  return String(resource).split('/').map(encodeURIComponent).join('/');
}

function canonicalizedHeaders(headers) {
  return Object.keys(headers)
    .filter((name) => name.toLowerCase().startsWith('x-ms-'))
    .sort()
    .map((name) => `${name.toLowerCase()}:${String(headers[name]).trim()}\n`)
    .join('');
}

/** Azure Shared Key signature. Content-Length 0 is written as an empty line. */
function signature(config, method, resource, headers, contentLength) {
  const lines = [
    method,
    headers['Content-Encoding'] || '',
    headers['Content-Language'] || '',
    contentLength === 0 ? '' : String(contentLength || ''),
    headers['Content-MD5'] || '',
    headers['Content-Type'] || '',
    '', // Date — empty, x-ms-date is used
    '', // If-Modified-Since
    '', // If-Match
    '', // If-None-Match
    '', // If-Unmodified-Since
    '', // Range
  ];
  const canonicalResource = `/${config.account}/${encodedResource(resource)}`;
  const stringToSign = `${lines.join('\n')}\n${canonicalizedHeaders(headers)}${canonicalResource}`;
  const key = Buffer.from(config.key, 'base64');
  return crypto.createHmac('sha256', key).update(stringToSign).digest('base64');
}

/**
 * The headers to send, and the signature over exactly those headers.
 *
 * Every `x-ms-*` header that goes on the wire has to appear in the canonical
 * string, and the set that is signed has to be the set that is sent — Azure
 * compares the two. `putObject` needs `x-ms-blob-type`, so it passes it in
 * here instead of adding it afterwards: signing a subset and sending a
 * superset is `AuthenticationFailed`, which is what made every real upload
 * 403 while the connection test kept reporting success.
 *
 * @param {object} config
 * @param {string} method
 * @param {string} resource
 * @param {string|null} contentType
 * @param {number} contentLength
 * @param {Record<string,string>} [extraHeaders] additional `x-ms-*` headers
 */
function authHeaders(config, method, resource, contentType, contentLength, extraHeaders = {}) {
  const headers = {
    'x-ms-date': new Date().toUTCString(),
    'x-ms-version': API_VERSION,
    ...extraHeaders,
  };
  if (contentType) headers['Content-Type'] = contentType;
  // 这里原本写成了 `constsig = signature(...)`——少了一个空格，于是给一个
  // 未声明的名字赋值（严格模式下直接 ReferenceError），Azure 后端根本发不出
  // 带签名的请求。静态检查抓到的正是它。
  const sig = signature(config, method, resource, headers, contentLength);
  return { ...headers, Authorization: `SharedKey ${config.account}:${sig}` };
}

function assertConfig(config) {
  if (!config.account || !config.container || !config.key) {
    const error = new Error('Azure Blob 存储未配置完整');
    error.status = 400;
    error.code = 'AZURE_NOT_CONFIGURED';
    throw error;
  }
}

async function putObject(config, key, body, contentType = 'application/octet-stream') {
  assertConfig(config);
  const buffer = Buffer.isBuffer(body) ? body : Buffer.from(String(body));
  const resource = blobPath(config, key);
  const headers = authHeaders(config, 'PUT', resource, contentType, buffer.length, {
    'x-ms-blob-type': 'BlockBlob',
  });
  const url = `${origin(config)}/${encodedResource(resource)}`;
  const response = await fetch(url, {
    method: 'PUT',
    headers: {
      ...headers,
      'Content-Length': String(buffer.length),
    },
    body: buffer,
  });
  if (!response.ok) {
    throw new Error(`Azure PUT failed (${response.status}): ${(await response.text()).slice(0, 300)}`);
  }
}

async function getObject(config, key) {
  assertConfig(config);
  const resource = blobPath(config, key);
  const headers = authHeaders(config, 'GET', resource, null, 0);
  const url = `${origin(config)}/${encodedResource(resource)}`;
  const response = await fetch(url, { headers });
  if (response.status === 404) return null;
  if (!response.ok) {
    throw new Error(`Azure GET failed (${response.status})`);
  }
  return {
    buffer: Buffer.from(await response.arrayBuffer()),
    contentType: response.headers.get('content-type') || 'application/octet-stream',
  };
}

async function deleteObject(config, key) {
  assertConfig(config);
  const resource = blobPath(config, key);
  const headers = authHeaders(config, 'DELETE', resource, null, 0);
  const url = `${origin(config)}/${encodedResource(resource)}`;
  const response = await fetch(url, { method: 'DELETE', headers });
  if (!response.ok && response.status !== 404) {
    throw new Error(`Azure DELETE failed (${response.status})`);
  }
}

/** The blob the connection test writes and removes. */
const PROBE_BLOB = '.dam-connection-probe';

/**
 * Prove the credentials work by doing what an upload does.
 *
 * The test used to list the container (`GET ?comp=list`), which signs a
 * different canonical string and sends a different header set than
 * `putObject`. That is exactly how the connection test reported 「正常」 while
 * every real upload answered 403: the defect was in the blob path's header set
 * (`x-ms-blob-type` was sent but not signed), and a container listing never
 * touched it.
 *
 * So the test now writes a zero-byte probe blob through `putObject` and removes
 * it again. It goes through the same function the uploads go through, so a
 * signature defect cannot hide from it.
 *
 * The upstream error body is deliberately **not** echoed: it is the answer
 * from whatever the endpoint points at, and `POST /storage-settings/test` is
 * reachable by a tenant administrator.
 *
 * @param {object} config
 * @returns {Promise<boolean>}
 */
async function testConnection(config) {
  assertConfig(config);
  try {
    await putObject(config, PROBE_BLOB, Buffer.alloc(0), 'application/octet-stream');
  } catch (error) {
    const status = /failed \((\d+)\)/.exec(String(error && error.message));
    throw new Error(`Azure connection failed (${status ? status[1] : 'no response'})`);
  }
  // Cleaning the probe up is best effort: the credentials demonstrably work by
  // this point, so a failed delete must not turn a passing test into a failure.
  await deleteObject(config, PROBE_BLOB).catch(() => {});
  return true;
}

module.exports = { putObject, getObject, deleteObject, testConnection, normalizeAccount, blobPath };
