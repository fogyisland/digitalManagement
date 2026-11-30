'use strict';

/**
 * Storage backend selection, per tenant.
 *
 * A tenant uses either the platform's own storage directory or an S3-compatible
 * object store — never both at once for a new write. The choice and the S3
 * credentials live on the tenant row, so a platform administrator sets the
 * default and a tenant administrator may switch their own tenant.
 *
 * Credentials are write-only: `readSettings` never returns them, only a
 * boolean saying they were configured.
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { getConfig } = require('../config');
const s3 = require('./s3');

const STORAGE_COLUMNS =
  'storage_backend, s3_endpoint, s3_bucket, s3_region, s3_prefix, s3_access_key, s3_secret_key, s3_path_style';

/**
 * @param {object} db
 * @param {string} tenantId
 * @returns {Promise<object>} backend config (never logs secrets)
 */
async function configFor(db, tenantId) {
  // tenant-lint: allow the backend is read for the tenant it serves
  const row = await db.prepare(`SELECT ${STORAGE_COLUMNS} FROM tenants WHERE id = ?`).get(tenantId);
  if (!row) return { storage_backend: 'local' };
  return {
    storage_backend: row.storage_backend === 's3' ? 's3' : 'local',
    endpoint: String(row.s3_endpoint || ''),
    bucket: String(row.s3_bucket || ''),
    region: String(row.s3_region || 'us-east-1'),
    prefix: String(row.s3_prefix || '').replace(/^\/+|\/+$/g, ''),
    accessKey: String(row.s3_access_key || ''),
    secretKey: String(row.s3_secret_key || ''),
    pathStyle: Boolean(row.s3_path_style),
  };
}

function objectKey(config, relativePath) {
  const clean = String(relativePath || '').split(path.sep).join('/').replace(/^\/+/, '');
  return config.prefix ? `${config.prefix}/${clean}` : clean;
}

function assertS3(config) {
  if (!config.endpoint || !config.bucket || !config.accessKey || !config.secretKey) {
    const error = new Error('S3 存储未配置完整');
    error.status = 400;
    error.code = 'S3_NOT_CONFIGURED';
    throw error;
  }
}

/** Write bytes to the tenant's chosen backend. */
async function put(db, tenantId, relativePath, body, contentType = 'application/octet-stream') {
  const config = await configFor(db, tenantId);
  if (config.storage_backend === 's3') {
    assertS3(config);
    return s3.putObject(config, objectKey(config, relativePath), body, contentType);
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

async function remove(db, tenantId, relativePath) {
  const config = await configFor(db, tenantId);
  if (config.storage_backend === 's3') {
    assertS3(config);
    return s3.deleteObject(config, objectKey(config, relativePath));
  }
  const absolute = path.join(getConfig().storageDir, relativePath);
  if (fs.existsSync(absolute)) fs.unlinkSync(absolute);
}

/**
 * A direct URL for the object. Returns null for local storage — those files
 * keep using the existing `/storage/...` signed links.
 */
async function presign(db, tenantId, relativePath, expiresSeconds = 3600) {
  const config = await configFor(db, tenantId);
  if (config.storage_backend !== 's3') return null;
  assertS3(config);
  return s3.presignGet(config, objectKey(config, relativePath), expiresSeconds);
}

async function test(db, tenantId) {
  const config = await configFor(db, tenantId);
  assertS3(config);
  return s3.testConnection(config);
}

/** A fingerprint so callers can tell two configurations apart without secrets. */
function fingerprint(config) {
  return crypto
    .createHash('sha256')
    .update([config.endpoint, config.bucket, config.region, config.prefix].join('|'))
    .digest('hex')
    .slice(0, 12);
}

module.exports = { configFor, put, remove, presign, test, fingerprint, objectKey };
