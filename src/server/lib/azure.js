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
  const canonicalResource = `/${config.account}/${resource}`;
  const stringToSign = `${lines.join('\n')}\n${canonicalizedHeaders(headers)}${canonicalResource}`;
  const key = Buffer.from(config.key, 'base64');
  return crypto.createHmac('sha256', key).update(stringToSign).digest('base64');
}

function authHeaders(config, method, resource, contentType, contentLength) {
  const headers = {
    'x-ms-date': new Date().toUTCString(),
    'x-ms-version': API_VERSION,
  };
  if (contentType) headers['Content-Type'] = contentType;
  // Content-Type is part of the canonical string; include it in the header
  // set used for signing but keep the casing Azure expects.
  const signedHeaders = contentType ? { ...headers, 'Content-Type': contentType } : headers;
  // 这里原本写成了 `constsig = signature(...)`——少了一个空格，于是给一个
  // 未声明的名字赋值（严格模式下直接 ReferenceError），Azure 后端根本发不出
  // 带签名的请求。静态检查抓到的正是它。
  const sig = signature(config, method, resource, signedHeaders, contentLength);
  return {
    ...headers,
    ...(contentType ? { 'Content-Type': contentType } : {}),
    Authorization: `SharedKey ${config.account}:${sig}`,
  };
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
  const headers = authHeaders(config, 'PUT', resource, contentType, buffer.length);
  const url = `${origin(config)}/${resource.split('/').map(encodeURIComponent).join('/')}`;
  const response = await fetch(url, {
    method: 'PUT',
    headers: {
      ...headers,
      'x-ms-blob-type': 'BlockBlob',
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
  const url = `${origin(config)}/${resource.split('/').map(encodeURIComponent).join('/')}`;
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
  const url = `${origin(config)}/${resource.split('/').map(encodeURIComponent).join('/')}`;
  const response = await fetch(url, { method: 'DELETE', headers });
  if (!response.ok && response.status !== 404) {
    throw new Error(`Azure DELETE failed (${response.status})`);
  }
}

async function testConnection(config) {
  assertConfig(config);
  const headers = {
    'x-ms-date': new Date().toUTCString(),
    'x-ms-version': API_VERSION,
  };
  const stringToSign = [
    'GET', '', '', '', '', '', '', '', '', '', '', '',
    `x-ms-date:${headers['x-ms-date']}\n`,
    `x-ms-version:${API_VERSION}\n`,
    `/${config.account}/\ncomp:list`,
  ].join('\n');
  const sign = crypto
    .createHmac('sha256', Buffer.from(config.key, 'base64'))
    .update(stringToSign)
    .digest('base64');
  const response = await fetch(`${origin(config)}/?comp=list`, {
    headers: { ...headers, Authorization: `SharedKey ${config.account}:${sign}` },
  });
  if (!response.ok) {
    throw new Error(`Azure connection failed (${response.status}): ${(await response.text()).slice(0, 200)}`);
  }
  return true;
}

module.exports = { putObject, getObject, deleteObject, testConnection, normalizeAccount, blobPath };
