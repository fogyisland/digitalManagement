'use strict';

/**
 * Baidu Netdisk adapter for the third storage choice.
 *
 * The official open platform allows a third-party app exactly one folder under
 * `/apps/{appname}`. Each tenant maps its files into `prefix/relativePath`
 * inside that folder. Uploads follow the documented three phases (precreate →
 * slice → create); downloads resolve the path to an `fs_id`, obtain a short
 * lived `dlink`, and fetch it here so no access token is ever handed to the
 * browser.
 *
 * An access token lives about a day; the refresh token lives ten years and is
 * kept on the tenant row (write-only). Refreshed access tokens are cached in
 * this process only.
 */

const crypto = require('node:crypto');

const TOKEN_URL = 'https://openapi.baidu.com/oauth/2.0/token';
const PAN = 'https://pan.baidu.com/rest/2.0/xpan';
const PCS = 'https://d.pcs.baidu.com/rest/2.0/pcs';
const SLICE_BYTES = 4 * 1024 * 1024;
const USER_AGENT = 'pan.baidu.com';

const tokenCache = new Map();

function assertConfig(config) {
  if (!config.appKey || !config.appSecret || !config.refreshToken || !config.appName) {
    const error = new Error('百度网盘未配置完整');
    error.status = 400;
    error.code = 'BAIDU_NOT_CONFIGURED';
    throw error;
  }
}

function cacheKey(config) {
  return crypto.createHash('sha256').update(config.refreshToken).digest('hex');
}

async function accessToken(config) {
  assertConfig(config);
  const key = cacheKey(config);
  const cached = tokenCache.get(key);
  if (cached && cached.expiresAt > Date.now() + 5 * 60 * 1000) return cached.value;
  const query = new URLSearchParams({
    grant_type: 'refresh_token',
    refresh_token: config.refreshToken,
    client_id: config.appKey,
    client_secret: config.appSecret,
  });
  const response = await fetch(`${TOKEN_URL}?${query.toString()}`);
  const body = await response.json().catch(() => ({}));
  if (!response.ok || !body.access_token) {
    throw new Error(`百度网盘授权失败：${body.error_description || body.error || response.status}`);
  }
  tokenCache.set(key, {
    value: body.access_token,
    expiresAt: Date.now() + Math.max(60, Number(body.expires_in) || 86400) * 1000,
  });
  return body.access_token;
}

function objectPath(config, key) {
  const clean = String(key || '').split('\\').join('/').replace(/^\/+/, '');
  const prefix = String(config.prefix || '').replace(/^\/+|\/+$/g, '');
  const relative = prefix ? `${prefix}/${clean}` : clean;
  return `/apps/${config.appName}/${relative}`;
}

function parentDir(fullPath) {
  const index = fullPath.lastIndexOf('/');
  return index <= 0 ? '/' : fullPath.slice(0, index);
}

function nameOf(fullPath) {
  return fullPath.slice(fullPath.lastIndexOf('/') + 1);
}

async function jsonPost(url, body) {
  const response = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'User-Agent': USER_AGENT },
    body: JSON.stringify(body),
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok || (payload.err_no !== undefined && payload.err_no !== 0)) {
    throw new Error(`百度网盘接口失败：${payload.err_msg || response.status}`);
  }
  return payload;
}

async function putObject(config, key, body, _contentType) {
  const token = await accessToken(config);
  const buffer = Buffer.isBuffer(body) ? body : Buffer.from(String(body));
  const fullPath = objectPath(config, key);
  const blockList = [];
  for (let offset = 0; offset < buffer.length; offset += SLICE_BYTES) {
    blockList.push(crypto.createHash('md5').update(buffer.subarray(offset, offset + SLICE_BYTES)).digest('hex'));
  }
  if (blockList.length === 0) blockList.push(crypto.createHash('md5').update('').digest('hex'));

  const precreate = await jsonPost(`${PAN}/file?method=precreate&access_token=${encodeURIComponent(token)}`, {
    path: fullPath,
    size: buffer.length,
    isdir: 0,
    block_list: blockList,
    rtype: 3,
  });
  const uploadId = precreate.uploadid;
  if (!uploadId) throw new Error('百度网盘预上传没有返回 uploadid');

  // Every slice must be uploaded with its own `partseq`; the block list built
  // above is exactly the list of slices, and `create` compares them.
  for (let partseq = 0; partseq < blockList.length; partseq += 1) {
    const query = new URLSearchParams({
      method: 'upload',
      access_token: token,
      type: 'tmpfile',
      path: fullPath,
      uploadid: uploadId,
      partseq: String(partseq),
    });
    const start = partseq * SLICE_BYTES;
    const sliceResponse = await fetch(`${PCS}/superfile2?${query.toString()}`, {
      method: 'POST',
      headers: { 'User-Agent': USER_AGENT, 'Content-Type': 'application/octet-stream' },
      body: buffer.subarray(start, start + SLICE_BYTES),
    });
    if (!sliceResponse.ok) {
      throw new Error(`百度网盘第 ${partseq} 片上传失败 (${sliceResponse.status})`);
    }
  }

  await jsonPost(`${PAN}/file?method=create&access_token=${encodeURIComponent(token)}`, {
    path: fullPath,
    size: buffer.length,
    uploadid: uploadId,
    block_list: blockList,
    rtype: 3,
  });
}

async function findFsId(token, fullPath) {
  const query = new URLSearchParams({
    method: 'list',
    access_token: token,
    dir: parentDir(fullPath),
    order: 'name',
    limit: '1000',
    web: '1',
  });
  const response = await fetch(`${PAN}/file?${query.toString()}`, { headers: { 'User-Agent': USER_AGENT } });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok || (payload.err_no !== undefined && payload.err_no !== 0)) {
    throw new Error(`百度网盘列目录失败：${payload.err_msg || response.status}`);
  }
  const target = nameOf(fullPath);
  const found = (payload.list || []).find((entry) => entry.filename === target || entry.path === fullPath);
  return found ? found.fs_id : null;
}

async function getObject(config, key) {
  const token = await accessToken(config);
  const fullPath = objectPath(config, key);
  const fsId = await findFsId(token, fullPath);
  if (!fsId) return null;
  const query = new URLSearchParams({
    method: 'filemetas',
    access_token: token,
    dlink: '1',
    fsids: JSON.stringify([Number(fsId)]),
  });
  const response = await fetch(`${PAN}/multimedia?${query.toString()}`, { headers: { 'User-Agent': USER_AGENT } });
  const payload = await response.json().catch(() => ({}));
  const meta = (payload.list || [])[0];
  if (!meta || !meta.dlink) throw new Error('百度网盘没有返回下载地址');
  const separator = meta.dlink.includes('?') ? '&' : '?';
  const download = await fetch(`${meta.dlink}${separator}access_token=${encodeURIComponent(token)}`, {
    headers: { 'User-Agent': USER_AGENT },
    redirect: 'follow',
  });
  if (!download.ok) throw new Error(`百度网盘下载失败 (${download.status})`);
  return { buffer: Buffer.from(await download.arrayBuffer()) };
}

async function deleteObject(config, key) {
  const token = await accessToken(config);
  const fullPath = objectPath(config, key);
  await jsonPost(`${PAN}/file?method=filemanager&access_token=${encodeURIComponent(token)}`, {
    async: 0,
    filelist: [fullPath],
    opera: 'delete',
  });
}

async function testConnection(config) {
  const token = await accessToken(config);
  const query = new URLSearchParams({ method: 'uinfo', access_token: token });
  const response = await fetch(`${PAN}/nas?${query.toString()}`, { headers: { 'User-Agent': USER_AGENT } });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok || (payload.err_no !== undefined && payload.err_no !== 0)) {
    throw new Error(`百度网盘连接失败：${payload.err_msg || response.status}`);
  }
  return true;
}

module.exports = { putObject, getObject, deleteObject, testConnection, objectPath };
