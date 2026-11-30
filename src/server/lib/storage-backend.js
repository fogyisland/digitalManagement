'use strict';

/**
 * Storage backend selection, per tenant.
 *
 * Four choices, one active at a time for new writes:
 *   - `local`  the platform's own storage directory
 *   - `s3`     an S3-compatible object store (AWS, Aliyun OSS, Tencent COS, MinIO)
 *   - `azure`  Azure Blob Storage (its own REST API, not S3)
 *   - `baidu`  Baidu Netdisk, through the open-platform OAuth API
 *
 * S3 and local files keep the existing `/storage/...` signed URL. Azure and
 * Baidu are read through this server and streamed to the browser, so the URL
 * shape stays the same for every tenant and no cloud credential reaches the
 * client.
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { getConfig } = require('../config');
const s3 = require('./s3');
const azure = require('./azure');
const baidu = require('./baidu');

const STORAGE_COLUMNS = [
  'storage_backend',
  's3_endpoint', 's3_bucket', 's3_region', 's3_prefix', 's3_access_key', 's3_secret_key', 's3_path_style',
  'azure_account', 'azure_container', 'azure_key', 'azure_suffix', 'azure_prefix',
  'baidu_app_name', 'baidu_app_key', 'baidu_app_secret', 'baidu_refresh_token', 'baidu_prefix',
].join(', ');

function trim(value) {
  return String(value || '').trim();
}

/**
 * @param {object} db
 * @param {string} tenantId
 * @returns {Promise<object>} backend config (never logged)
 */
async function configFor(db, tenantId) {
  // tenant-lint: allow the backend is read for the tenant it serves
  const row = await db.prepare(`SELECT ${STORAGE_COLUMNS} FROM tenants WHERE id = ?`).get(tenantId);
  if (!row) return { storage_backend: 'local' };
  const backend = ['s3', 'azure', 'baidu'].includes(row.storage_backend) ? row.storage_backend : 'local';
  return {
    storage_backend: backend,
    s3: {
      endpoint: trim(row.s3_endpoint),
      bucket: trim(row.s3_bucket),
      region: trim(row.s3_region) || 'us-east-1',
      prefix: trim(row.s3_prefix).replace(/^\/+|\/+$/g, ''),
      accessKey: trim(row.s3_access_key),
      secretKey: trim(row.s3_secret_key),
      pathStyle: Boolean(row.s3_path_style),
    },
    azure: {
      account: azure.normalizeAccount(row.azure_account),
      container: trim(row.azure_container),
      key: trim(row.azure_key),
      suffix: trim(row.azure_suffix) || 'blob.core.windows.net',
      prefix: trim(row.azure_prefix).replace(/^\/+|\/+$/g, ''),
    },
    baidu: {
      appName: trim(row.baidu_app_name),
      appKey: trim(row.baidu_app_key),
      appSecret: trim(row.baidu_app_secret),
      refreshToken: trim(row.baidu_refresh_token),
      prefix: trim(row.baidu_prefix).replace(/^\/+|\/+$/g, ''),
    },
  };
}

function withPrefix(prefix, relativePath) {
  const clean = String(relativePath || '').split(path.sep).join('/').replace(/^\/+/, '');
  return prefix ? `${prefix}/${clean}` : clean;
}

/**
 * Write bytes to the tenant's chosen backend.
 *
 * `forcedBackend` pins the write to the backend that was active when the row
 * was created; it exists so a later switch does not change where an existing
 * file is looked for.
 */
async function put(db, tenantId, relativePath, body, contentType = 'application/octet-stream', forcedBackend) {
  const config = await configFor(db, tenantId);
  const active = forcedBackend || config.storage_backend;
  if (active === 's3') {
    return s3.putObject(config.s3, withPrefix(config.s3.prefix, relativePath), body, contentType);
  }
  if (active === 'azure') {
    return azure.putObject(config.azure, withPrefix(config.azure.prefix, relativePath), body, contentType);
  }
  if (active === 'baidu') {
    return baidu.putObject(config.baidu, withPrefix(config.baidu.prefix, relativePath), body, contentType);
  }
  const absolute = path.join(getConfig().storageDir, relativePath);
  fs.mkdirSync(path.dirname(absolute), { recursive: true });
  if (Buffer.isBuffer(body) || typeof body === 'string') {
    fs.writeFileSync(absolute, body);
  } else if (body && typeof body === 'object' && typeof body.path === 'string') {
    fs.copyFileSync(body.path, absolute);
  } else {
    throw new Error('Unsupported file body for local storage');
  }
}

async function remove(db, tenantId, relativePath, forcedBackend) {
  const config = await configFor(db, tenantId);
  const active = forcedBackend || config.storage_backend;
  if (active === 's3') {
    return s3.deleteObject(config.s3, withPrefix(config.s3.prefix, relativePath));
  }
  if (active === 'azure') {
    return azure.deleteObject(config.azure, withPrefix(config.azure.prefix, relativePath));
  }
  if (active === 'baidu') {
    return baidu.deleteObject(config.baidu, withPrefix(config.baidu.prefix, relativePath));
  }
  const absolute = path.join(getConfig().storageDir, relativePath);
  if (fs.existsSync(absolute)) fs.unlinkSync(absolute);
}

/**
 * A direct URL for the object. Only S3 can hand the browser a short-lived
 * signed object URL; the other backends are streamed by this server.
 */
async function presign(db, tenantId, relativePath, expiresSeconds = 3600, forcedBackend) {
  const config = await configFor(db, tenantId);
  if ((forcedBackend || config.storage_backend) !== 's3') return null;
  return s3.presignGet(config.s3, withPrefix(config.s3.prefix, relativePath), expiresSeconds);
}

/** Read an object from a backend that cannot be reached by redirect. */
async function read(db, tenantId, relativePath, forcedBackend) {
  const config = await configFor(db, tenantId);
  const active = forcedBackend || config.storage_backend;
  if (active === 'azure') {
    return azure.getObject(config.azure, withPrefix(config.azure.prefix, relativePath));
  }
  if (active === 'baidu') {
    return baidu.getObject(config.baidu, withPrefix(config.baidu.prefix, relativePath));
  }
  return null;
}

async function test(db, tenantId) {
  const config = await configFor(db, tenantId);
  if (config.storage_backend === 's3') return s3.testConnection(config.s3);
  if (config.storage_backend === 'azure') return azure.testConnection(config.azure);
  if (config.storage_backend === 'baidu') return baidu.testConnection(config.baidu);
  return true;
}

/** A fingerprint so two configurations can be told apart without secrets. */
function fingerprint(config) {
  return crypto
    .createHash('sha256')
    .update(JSON.stringify([
      config.storage_backend,
      config.s3.bucket,
      config.azure.container,
      config.baidu.appName,
    ]))
    .digest('hex')
    .slice(0, 12);
}

module.exports = { configFor, put, remove, presign, read, test, fingerprint, withPrefix };
