'use strict';

/**
 * 上传文件的类型清单。
 *
 * ## 为什么要有这份清单
 *
 * 这个实例把用户上传的文件**存下来再发回去**，而且是从**应用自己的源**
 * 上发回去的。存什么、发给浏览器时标成什么，是同一个问题的两半。
 *
 * 浏览器拿到 `text/html` 的响应会把它当成**一页文档**渲染；拿到
 * `image/svg+xml` 会把它当成一个可以带 `<script>` 的图片。文档里的脚本
 * 是在这个源上执行的。
 *
 * 响应头那层（`security-headers.js`）确实挡着：存储目录的策略是
 * `script-src 'none'` + `sandbox`。但那是第二道。第一道是压根不收。
 *
 * ## 为什么清单在这里，不在门里
 *
 * 九个地方会把文件送进来：管理界面上传、从 URL 导入、ComfyUI 回填、
 * ingest、公开投递、MCP、分片上传……它们最后都走 `processUpload`。门禁
 * 落在那里，一处就够，而且以后多一个门也不会漏。
 *
 * ## 为什么不靠调用方声明的类型
 *
 * 调用方说的 `mimetype` 是**它说的**，不是**事实**。一份叫 `evil.html`
 * 的文件可以声明自己是 `image/png`；一份真 PNG 也可以声明自己是
 * `text/html`。所以决定权在扩展名，而扩展名要对照清单来读。
 *
 * 清单同时给出内容类型：存下来的文件，发回去时标成**清单里的**类型，
 * 不是调用方声明的那个。
 */

/**
 * The types this library accepts.
 *
 * The key is the file's extension — lower case, with the leading dot — and
 * the value is the content type the file is stored and served as.
 *
 * Three groups:
 *
 *   - **images** — the product is a digital asset manager; these are what it
 *     is for. Every one of them is a raster format the thumbnailer can read.
 *   - **audio and video** — the same, for time-based media.
 *   - **documents and archives** — the things a workflow carries alongside
 *     the media: the brief, the reference, the delivery bundle.
 *
 * What is **not** on the list is the point of the list. No HTML, no SVG, no
 * XML, no JavaScript — a browser parses those as documents, and a document
 * served from this origin is a page the uploader wrote.
 *
 * @type {Record<string, string>}
 */
const ALLOWED_UPLOAD_TYPES = {
  // --- images -----------------------------------------------------------
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.bmp': 'image/bmp',
  '.tiff': 'image/tiff',
  '.avif': 'image/avif',
  '.heic': 'image/heic',
  // --- audio and video --------------------------------------------------
  '.mp4': 'video/mp4',
  '.m4v': 'video/x-m4v',
  '.webm': 'video/webm',
  '.mov': 'video/quicktime',
  '.avi': 'video/x-msvideo',
  '.mkv': 'video/x-matroska',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.flac': 'audio/flac',
  '.aac': 'audio/aac',
  '.ogg': 'audio/ogg',
  // --- documents and archives -------------------------------------------
  '.pdf': 'application/pdf',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
  '.csv': 'text/csv; charset=utf-8',
  '.json': 'application/json',
  '.zip': 'application/zip',
  '.gz': 'application/gzip',
  '.tar': 'application/x-tar',
};

/**
 * The extension of a file name, lower-cased.
 *
 * Only the **last** extension counts: `photo.png.exe` is an `.exe`, and a
 * name with no extension has no type at all.
 *
 * @param {string} fileName
 * @returns {string} the extension, including its dot, or '' when there is none
 */
function extensionOf(fileName) {
  const name = String(fileName || '');
  const dot = name.lastIndexOf('.');
  // A dot at the very start is a hidden file, not an extension: `.bashrc`
  // has no extension.
  if (dot <= 0) return '';
  return name.slice(dot).toLowerCase();
}

/**
 * Is this extension one the library accepts?
 *
 * @param {string} extension lower case, with the leading dot
 * @returns {boolean}
 */
function isAllowedUploadType(extension) {
  const key = String(extension || '').toLowerCase();
  return Object.prototype.hasOwnProperty.call(ALLOWED_UPLOAD_TYPES, key);
}

/**
 * The content type a file of this extension is stored and served as.
 *
 * @param {string} extension lower case, with the leading dot
 * @returns {string|null} the content type, or null when the type is not on the list
 */
function contentTypeForUpload(extension) {
  const key = String(extension || '').toLowerCase();
  if (!Object.prototype.hasOwnProperty.call(ALLOWED_UPLOAD_TYPES, key)) return null;
  return ALLOWED_UPLOAD_TYPES[key];
}

/**
 * Refuse a file whose type is not on the list.
 *
 * The message says which type was refused and which file carried it, because
 * the person who gets this answer is the one uploading the file and has to
 * decide what to do next. "Invalid file" leaves them guessing.
 *
 * @param {string} extension lower case, with the leading dot
 * @param {string} fileName the name the file arrived under
 * @throws {Error & {status: number}} 400 when the type is not accepted
 */
function assertAllowedUploadType(extension, fileName) {
  if (isAllowedUploadType(extension)) return;
  const shown = String(extension || '').toLowerCase() || '(no extension)';
  throw Object.assign(
    new Error(
      `The file type ${shown} is not accepted (${fileName || 'unnamed file'}). ` +
        'Accepted types: ' +
        Object.keys(ALLOWED_UPLOAD_TYPES).join(', '),
    ),
    { status: 400 },
  );
}

module.exports = {
  ALLOWED_UPLOAD_TYPES,
  extensionOf,
  isAllowedUploadType,
  contentTypeForUpload,
  assertAllowedUploadType,
};
