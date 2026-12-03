'use strict';

/**
 * A small S3-compatible client (AWS Signature V4) built on Node's `fetch`.
 *
 * No SDK dependency: the product only needs three operations — signed GET,
 * PUT and DELETE — and an SDK would add a large tree for calls we do not make.
 * Works with AWS S3, Aliyun OSS, Tencent COS and MinIO in S3 mode.
 */

const crypto = require('node:crypto');
const { assertPublicUrl, privateTargetsAllowed } = require('./net');

const ALGORITHM = 'AWS4-HMAC-SHA256';
const UNSIGNED = 'UNSIGNED-PAYLOAD';

function hmac(key, value) {
  return crypto.createHmac('sha256', key).update(value).digest();
}

function sha256(value) {
  return crypto.createHash('sha256').update(value).digest('hex');
}

function amzDate(now) {
  return now.toISOString().replace(/[:-]|\.\d{3}/g, '');
}

/** Percent-encode a key while keeping `/` separators, as S3 expects. */
function encodeKey(key) {
  return String(key || '')
    .split('/')
    .map((segment) => encodeURIComponent(segment))
    .join('/');
}

function normalizeEndpoint(endpoint) {
  return String(endpoint || '').trim().replace(/\/+$/, '');
}

/**
 * Refuse a storage endpoint that points into this instance's own network.
 *
 * The endpoint is the server's own outbound request, so it gets the same
 * treatment the "import by URL" feature (`lib/net.js`) and the webhook door
 * (`lib/webhook.js`) already get: the host is resolved and every address is
 * checked. Without it a tenant administrator — `POST /storage-settings/test`
 * is guarded by `adminRequired`, which a tenant admin passes — could point the
 * connection test at `169.254.169.254`, `127.0.0.1` or an internal service and
 * read the answer back.
 *
 * An operator who genuinely runs an object store on a private network opts
 * out with the same switch the webhook door uses
 * (`WEBHOOK_ALLOW_PRIVATE_TARGETS=1`).
 *
 * @param {string} endpoint
 * @returns {Promise<void>}
 * @throws {Error & {status: number}}
 */
async function assertPublicEndpoint(endpoint) {
  if (privateTargetsAllowed()) return;
  await assertPublicUrl(normalizeEndpoint(endpoint));
}

/**
 * Build the host and canonical URI for an object.
 *
 * Path-style (`/bucket/key`) is the safe default for custom endpoints such as
 * MinIO. Virtual-host style puts the bucket in the hostname and is used only
 * when the operator explicitly asks for it.
 */
function target(config, key) {
  const endpoint = normalizeEndpoint(config.endpoint);
  const bucket = String(config.bucket || '').trim();
  const url = new URL(endpoint);
  const keyPath = `/${encodeKey(key).replace(/^\/+/, '')}`;
  if (config.pathStyle) {
    return { host: url.host, uri: `/${bucket}${keyPath}`, origin: endpoint };
  }
  url.host = `${bucket}.${url.host}`;
  return { host: url.host, uri: keyPath, origin: url.toString().replace(/\/+$/, '') };
}

function credentialScope(dateStamp, region, service = 's3') {
  return `${dateStamp}/${region}/${service}/aws4_request`;
}

function signingKey(secret, dateStamp, region, service = 's3') {
  return hmac(hmac(hmac(hmac(`AWS4${secret}`, dateStamp), region), service), 'aws4_request');
}

function canonicalQuery(params) {
  return Object.keys(params)
    .sort()
    .map((name) => `${encodeURIComponent(name)}=${encodeURIComponent(params[name])}`)
    .join('&');
}

/**
 * A URL the browser can GET directly. The object stays private; only this
 * short-lived, signed link grants access.
 *
 * @param {object} config {endpoint, bucket, region, accessKey, secretKey, pathStyle}
 * @param {string} key
 * @param {number} [expiresSeconds]
 * @returns {string}
 */
function presignGet(config, key, expiresSeconds = 3600, now = new Date()) {
  const date = amzDate(now);
  const dateStamp = date.slice(0, 8);
  const { host, uri, origin } = target(config, key);
  const params = {
    'X-Amz-Algorithm': ALGORITHM,
    'X-Amz-Credential': `${config.accessKey}/${credentialScope(dateStamp, config.region)}`,
    'X-Amz-Date': date,
    'X-Amz-Expires': String(expiresSeconds),
    'X-Amz-SignedHeaders': 'host',
  };
  const canonicalHeaders = `host:${host}\n`;
  const canonicalRequest = [
    'GET',
    uri,
    canonicalQuery(params),
    canonicalHeaders,
    'host',
    UNSIGNED,
  ].join('\n');
  const stringToSign = [
    ALGORITHM,
    date,
    credentialScope(dateStamp, config.region),
    sha256(canonicalRequest),
  ].join('\n');
  const signature = crypto
    .createHmac('sha256', signingKey(config.secretKey, dateStamp, config.region))
    .update(stringToSign)
    .digest('hex');
  return `${origin}${uri}?${canonicalQuery(params)}&X-Amz-Signature=${signature}`;
}

/** Authorization header for a header-signed request. `query` is canonical. */
function authorization(config, method, uri, host, date, dateStamp, payloadHash, extraHeaders = {}, query = '') {
  const signedNames = Object.keys(extraHeaders).sort().concat('host').sort();
  const headerLines = signedNames
    .map((name) => (name === 'host' ? `host:${host}` : `${name}:${extraHeaders[name]}`))
    .join('\n');
  const canonicalHeaders = `${headerLines}\n`;
  const canonicalRequest = [
    method,
    uri,
    query,
    canonicalHeaders,
    signedNames.join(';'),
    payloadHash,
  ].join('\n');
  const stringToSign = [
    ALGORITHM,
    date,
    credentialScope(dateStamp, config.region),
    sha256(canonicalRequest),
  ].join('\n');
  const signature = crypto
    .createHmac('sha256', signingKey(config.secretKey, dateStamp, config.region))
    .update(stringToSign)
    .digest('hex');
  return `${ALGORITHM} Credential=${config.accessKey}/${credentialScope(dateStamp, config.region)}, SignedHeaders=${signedNames.join(';')}, Signature=${signature}`;
}

/**
 * PUT one object. `body` may be a Buffer or a string.
 */
async function putObject(config, key, body, contentType = 'application/octet-stream') {
  const now = new Date();
  const date = amzDate(now);
  const dateStamp = date.slice(0, 8);
  const { host, uri, origin } = target(config, key);
  const buffer = Buffer.isBuffer(body) ? body : Buffer.from(String(body));
  const payloadHash = sha256(buffer);
  const extra = {
    'x-amz-content-sha256': payloadHash,
    'x-amz-date': date,
  };
  const response = await fetch(`${origin}${uri}`, {
    method: 'PUT',
    headers: {
      host,
      'Content-Type': contentType,
      ...extra,
      Authorization: authorization(config, 'PUT', uri, host, date, dateStamp, payloadHash, extra),
    },
    body: buffer,
  });
  if (!response.ok) {
    throw new Error(`S3 PUT failed (${response.status}): ${(await response.text()).slice(0, 300)}`);
  }
}

async function deleteObject(config, key) {
  const now = new Date();
  const date = amzDate(now);
  const dateStamp = date.slice(0, 8);
  const { host, uri, origin } = target(config, key);
  const extra = { 'x-amz-content-sha256': sha256(''), 'x-amz-date': date };
  const response = await fetch(`${origin}${uri}`, {
    method: 'DELETE',
    headers: {
      host,
      ...extra,
      Authorization: authorization(config, 'DELETE', uri, host, date, dateStamp, sha256(''), extra),
    },
  });
  if (!response.ok && response.status !== 404) {
    throw new Error(`S3 DELETE failed (${response.status})`);
  }
}

/** Verify credentials by listing the bucket (GET ?list-type=2&max-keys=1). */
async function testConnection(config) {
  // The endpoint is caller-supplied configuration, so it is checked before the
  // request leaves the process.
  await assertPublicEndpoint(config.endpoint);
  const now = new Date();
  const date = amzDate(now);
  const dateStamp = date.slice(0, 8);
  const url = new URL(normalizeEndpoint(config.endpoint));
  const uri = config.pathStyle ? `/${config.bucket}/` : '/';
  const query = 'list-type=2&max-keys=1';
  const host = config.pathStyle ? url.host : `${config.bucket}.${url.host}`;
  const payloadHash = sha256('');
  const extra = { 'x-amz-content-sha256': payloadHash, 'x-amz-date': date };
  const auth = authorization(config, 'GET', uri, host, date, dateStamp, payloadHash, extra, query);
  url.host = host;
  url.pathname = uri;
  url.search = query;
  const response = await fetch(url.toString(), {
    headers: { host, ...extra, Authorization: auth },
  });
  if (!response.ok) {
    // The upstream body is deliberately **not** echoed. It is the answer from
    // whatever the endpoint points at, and handing its first 200 bytes back
    // turned this door into a reader for anything the instance can reach — an
    // S3 error document, an internal service's response, a metadata endpoint's
    // token. The status alone tells the operator what they need to know.
    throw new Error(`S3 connection failed (${response.status})`);
  }
  return true;
}

module.exports = {
  presignGet,
  putObject,
  deleteObject,
  testConnection,
  encodeKey,
  // Exposed so the settings route can refuse an inward endpoint before it is
  // ever stored, not only when the connection test runs.
  assertPublicEndpoint,
  // Exposed for the signature test: the canonical string is what AWS and every
  // S3-compatible provider must agree on.
  canonicalQuery,
  signingKey,
  credentialScope,
};
