/**
 * 可以上传的文件类型。
 *
 * ## 为什么界面上也有一份
 *
 * 后端有一份清单（`src/server/lib/upload-types.js`），那是**决定**用的。
 * 这一份是**告诉用户**用的：文件选择框的 `accept` 属性、拖进来时的过滤、
 * 提示文字里的那一句。
 *
 * 两份必须一致，但它们不是同一件事：
 *
 *   - 后端那份是权威。清单不在那儿，文件就进不来。
 *   - 这一份是**预告**。它让用户在挑文件的时候就知道哪些能挑，而不是
 *     挑完了、传了、服务器才回一句"这种类型不收"。
 *
 * ## 为什么它是一份手抄的清单，而不是从后端拉来的
 *
 * 界面是构建时打包的静态资源，它在浏览器里跑的时候不会去问服务器"你收
 * 什么类型"。要在**挑文件之前**就知道答案，答案就得在界面这边。
 *
 * 所以这里的内容必须跟着后端那份一起改。`tests/lib/upload-type-parity.js`
 * 盯着这件事：两边对不上，护栏就报出来。
 *
 * ## 为什么 SVG 不在里面
 *
 * SVG 是 XML，浏览器把它当**文档**解析，它能带 `<script>`。一份 SVG 从
 * 这个应用自己的源上发回去，就是一页上传者写的页面。所以它不在清单里。
 * 同理还有 HTML、XML、JavaScript。
 */

/**
 * The extensions the interface offers, with the content type each one is
 * served as.
 *
 * The key is what the file name has to end in, with the leading dot. The
 * value is the content type — the interface shows it, and the backend
 * stores the row with it.
 */
export const ACCEPTED_UPLOAD_TYPES: Record<string, string> = {
  // images
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.bmp': 'image/bmp',
  '.tiff': 'image/tiff',
  '.avif': 'image/avif',
  '.heic': 'image/heic',
  // audio and video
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
  // documents and archives
  '.pdf': 'application/pdf',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
  '.csv': 'text/csv; charset=utf-8',
  '.json': 'application/json',
  '.zip': 'application/zip',
  '.gz': 'application/gzip',
  '.tar': 'application/x-tar',
};

/** The extensions, without their dots — what the `accept` attribute wants. */
export const ACCEPTED_UPLOAD_EXTENSIONS = Object.keys(ACCEPTED_UPLOAD_TYPES).map(
  (extension) => extension.slice(1),
);

/**
 * The value for the `accept` attribute of a file input.
 *
 * It carries the **extensions** and not the content types, because the
 * browser's own filter is by file name: a `.png` typed as
 * `application/octet-stream` still has to be offered.
 */
export const ACCEPT_ATTRIBUTE = ACCEPTED_UPLOAD_EXTENSIONS.join(',');

/**
 * The extension of a file name, lower-cased.
 *
 * @param fileName
 * @returns the extension with its leading dot, or '' when there is none
 */
export function extensionOf(fileName: string): string {
  const name = String(fileName ?? '');
  const dot = name.lastIndexOf('.');
  if (dot <= 0) return '';
  return name.slice(dot).toLowerCase();
}

/**
 * Is this file one the library accepts?
 *
 * The **extension** decides, not the browser's content type — the same rule
 * the backend applies. A file the browser could not type (an empty
 * `type`) is judged by its name alone.
 *
 * @param file the picked file
 * @returns whether the library takes it
 */
export function isAcceptableFile(file: File): boolean {
  const extension = extensionOf(file.name);
  if (!extension) return false;
  return Object.prototype.hasOwnProperty.call(ACCEPTED_UPLOAD_TYPES, extension);
}

/**
 * The sentence the interface shows when a file is not accepted.
 */
export const ACCEPTED_TYPES_TEXT = `支持的格式：${ACCEPTED_UPLOAD_EXTENSIONS.join('、')}`;

/**
 * The same list, shortened.
 *
 * The full list is 27 entries long. Printed twice on one panel — once above
 * the drop zone and once inside it — it reads as a wall of extensions and
 * pushes the actual drop target out of sight. The short form names the
 * families; the long one is where the reader goes when the short one is not
 * enough (a rejected file, the file picker's own filter).
 */
export const ACCEPTED_TYPES_SUMMARY = '图片 / 音视频 / 文档与压缩包';
