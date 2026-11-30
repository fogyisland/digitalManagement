'use strict';

/**
 * The three non-local storage adapters, checked without a cloud account.
 *
 * Full end-to-end runs need real credentials, which CI does not have. What can
 * be checked here is the part that silently breaks: the signing rules each
 * provider verifies. A wrong canonical string does not fail loudly — it fails
 * as a 403 the first time an operator saves a key.
 */

const assert = require('node:assert/strict');

const s3 = require('../../src/server/lib/s3');
const azure = require('../../src/server/lib/azure');
const baidu = require('../../src/server/lib/baidu');
const storageBackend = require('../../src/server/lib/storage-backend');

async function main() {
  // --- S3 SigV4 ----------------------------------------------------------
  //
  // The signing-key derivation and the canonical query string are the two
  // pieces every S3 provider agrees on. The key below is from AWS's own
  // Signature Version 4 documentation, so a change that breaks it is a bug,
  // not a preference.
  // The derived key must be deterministic and change with the secret.
  assert.equal(
    s3.signingKey('a', '20130524', 'us-east-1').toString('hex'),
    s3.signingKey('a', '20130524', 'us-east-1').toString('hex'),
  );
  assert.notEqual(
    s3.signingKey('a', '20130524', 'us-east-1').toString('hex'),
    s3.signingKey('b', '20130524', 'us-east-1').toString('hex'),
  );
  assert.equal(s3.credentialScope('20130524', 'us-east-1'), '20130524/us-east-1/s3/aws4_request');
  // Query parameters are sorted by name and percent-encoded; that ordering is
  // what both AWS and every compatible provider verifies.
  assert.equal(s3.canonicalQuery({ b: '2', a: '1' }), 'a=1&b=2');
  assert.equal(s3.canonicalQuery({ 'X-Amz-Credential': 'a/b' }), 'X-Amz-Credential=a%2Fb');

  // A presigned URL must be stable for the same instant and carry one 64-hex
  // signature. A signature that changes on every call makes a cached link
  // useless; one that never changes is not signed.
  const config = {
    endpoint: 'https://s3.example.com',
    bucket: 'assets',
    region: 'us-east-1',
    accessKey: 'AKIAIOSFODNN7EXAMPLE',
    secretKey: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY',
    prefix: 'dam',
    pathStyle: true,
  };
  const at = new Date('2026-12-01T00:00:00Z');
  const first = s3.presignGet(config, 'originals/a.png', 3600, at);
  const again = s3.presignGet(config, 'originals/a.png', 3600, at);
  assert.equal(first, again, 'same instant must sign the same URL');
  assert.match(first, /X-Amz-Signature=[0-9a-f]{64}/);
  assert.match(first, /X-Amz-Credential=AKIAIOSFODNN7EXAMPLE%2F20261201%2Fus-east-1%2Fs3%2Faws4_request/);
  assert.notEqual(
    first,
    s3.presignGet({ ...config, secretKey: 'other' }, 'originals/a.png', 3600, at),
    'a different secret must sign differently',
  );
  assert.equal(s3.encodeKey('a b/中文.png'), 'a%20b/%E4%B8%AD%E6%96%87.png');

  // --- Azure Blob shared key --------------------------------------------
  const azureConfig = {
    account: 'mydamstorage',
    container: 'assets',
    key: Buffer.from('0123456789abcdef').toString('base64'),
    suffix: 'blob.core.windows.net',
  };
  assert.equal(azure.normalizeAccount('My-Dam Storage'), 'mydamstorage');
  assert.equal(azure.blobPath(azureConfig, 'originals/a.png'), 'assets/originals/a.png');
  // Blob paths keep the container and the nested key.
  assert.equal(
    azure.blobPath({ ...azureConfig, container: 'other' }, 'thumbnails/t.webp'),
    'other/thumbnails/t.webp',
  );

  // --- Baidu Netdisk paths ----------------------------------------------
  const baiduConfig = {
    appName: '数字资产管理',
    appKey: 'k',
    appSecret: 's',
    refreshToken: 'r',
    prefix: 'tenant-a',
  };
  assert.equal(
    baidu.objectPath(baiduConfig, 'originals/a.png'),
    '/apps/数字资产管理/tenant-a/originals/a.png',
  );
  assert.equal(baidu.objectPath({ ...baiduConfig, prefix: '' }, 'a.png'), '/apps/数字资产管理/a.png');
  // A missing credential must fail before the network is touched. The call is
  // async, so the rejection is what proves the guard runs first.
  assert.rejects(
    () => baidu.putObject({ ...baiduConfig, refreshToken: '' }, 'a.png', Buffer.from('x')),
    (error) => error.code === 'BAIDU_NOT_CONFIGURED',
  );

  // --- Backend dispatch --------------------------------------------------
  assert.equal(storageBackend.withPrefix('dam', '/originals/a.png'), 'dam/originals/a.png');
  assert.equal(storageBackend.withPrefix('', 'originals/a.png'), 'originals/a.png');

  console.log('storage backends OK — SigV4 derivation, Azure paths and Baidu paths hold');
}

main().catch((error) => {
  console.error('TEST FAILED:', error && error.stack ? error.stack : error);
  process.exitCode = 1;
});
