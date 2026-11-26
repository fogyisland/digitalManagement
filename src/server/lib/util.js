'use strict';

/**
 * Small helpers shared by the route modules.
 */

/**
 * Turn a human name into a URL-safe slug. CJK characters are preserved —
 * the product is Chinese-first and the slugs are only used as opaque
 * identifiers, never as filesystem paths.
 *
 * @param {string} value
 * @returns {string}
 */
function slugify(value) {
  return String(value || '')
    .toLowerCase()
    .replace(/[^a-z0-9一-龥]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80);
}

/**
 * Parse a JSON string, returning null instead of throwing.
 *
 * @param {string|unknown} value
 * @returns {unknown|null}
 */
function safeParse(value) {
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
}

/**
 * The metadata payload, as the text that goes into the column.
 *
 * ## Why the text is kept
 *
 * The column is `metadata_json` — a **text** column. It holds whatever the
 * caller sent, and the reader of the asset parses it when they want a
 * structure.
 *
 * So a payload that is not valid JSON is not an error to be swallowed: it
 * is text that does not parse, and text is what this column holds. It used
 * to be run through `safeParse`, which answers `null` for anything it
 * cannot read — and `null` was what got written. The reader's metadata was
 * **thrown away**, silently, while the interface had told them "数据库会保留
 * 原始文本" (the database keeps the original text).
 *
 * ## What is stored
 *
 *   - valid JSON      → the text exactly as it arrived, byte for byte. It is
 *                       stored as text anyway, so re-serializing it would only
 *                       change the formatting and lose the key order the
 *                       caller chose;
 *   - invalid JSON    → the text exactly as it arrived, too. It does not
 *                       parse, but it is still the reader's text, and it can
 *                       be patched later — which is exactly what the
 *                       interface promises when it warns and lets the
 *                       submission through.
 *
 * The only thing that is *not* stored is the absence of metadata: an empty
 * payload is `null`, because there is nothing there to keep.
 *
 * @param {unknown} value the payload as the caller sent it
 * @returns {string|null} the text to store, or null when there is none
 */
function metadataText(value) {
  if (value === null || value === undefined) return null;

  // The multipart and JSON doors hand the metadata over in two shapes: the
  // canonical `metadata` field and the DTO's `metadata_json`. Both may
  // already carry a structure rather than a string — a JSON caller that
  // sends `{"metadata": {"steps": 30}}` sends an object. That is a
  // structure, and it is stored as JSON text.
  if (typeof value === 'object') {
    try {
      return JSON.stringify(value);
    } catch {
      // A structure that cannot be serialized (a circular object) has no
      // text form. There is nothing to keep, so nothing is kept — and the
      // caller is not left with a column holding the word "undefined".
      return null;
    }
  }

  const text = String(value);
  if (text.trim() === '') return null;

  return text;
}

/**
 * Parse a positive integer query-string parameter.
 *
 * @param {unknown} value
 * @param {number} fallback
 * @param {number} max
 * @returns {number}
 */
function parsePositiveInt(value, fallback, max) {
  const parsed = parseInt(String(value ?? ''), 10);
  if (!Number.isFinite(parsed) || parsed <= 0) return fallback;
  return Math.min(parsed, max);
}

/**
 * Parse a non-negative integer query-string parameter.
 *
 * `parsePositiveInt` rejects 0, which is exactly what a chunk index needs:
 * the first chunk of an upload is index 0.
 *
 * @param {unknown} value
 * @param {number} fallback
 * @param {number} max
 * @returns {number}
 */
function parseNonNegativeInt(value, fallback, max) {
  const parsed = Number.parseInt(String(value ?? ''), 10);
  if (!Number.isFinite(parsed) || parsed < 0) return fallback;
  return Math.min(parsed, max);
}

/**
 * Read a generator seed out of whatever the caller sent.
 *
 * The seed is the number that reproduces a picture, so it has to survive
 * every way a client can spell it. It arrives as a JSON number from the
 * frontend, as a string from a multipart form field, and as a string from
 * the ComfyUI node — which sends `str(int(seed))`.
 *
 * `Number.isFinite` is the wrong tool here: it does **not** coerce, so
 * `Number.isFinite("12345")` is `false` and a seed sent as a string was
 * silently dropped. That is a number this helper reads instead.
 *
 * A seed that spells no number is no seed — `null`, not a zero and not a
 * guess.
 *
 * @param {unknown} value
 * @returns {number|null}
 */
function parseSeed(value) {
  if (value === undefined || value === null) return null;
  if (typeof value === 'boolean') return null;

  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : null;
  }

  if (typeof value !== 'string') return null;

  const text = value.trim();
  if (text === '') return null;

  // An integer spelling is the common case, and `parseInt` reads it exactly.
  if (/^[+-]?\d+$/.test(text)) {
    const parsed = Number.parseInt(text, 10);
    return Number.isSafeInteger(parsed) ? parsed : null;
  }

  // Anything else that spells a number is read as a number — but only if it
  // really is one, so `"12abc"` is junk rather than 12.
  const parsed = Number(text);
  return Number.isFinite(parsed) ? parsed : null;
}

/**
 * Interpret a query-string boolean. `true`, `1`, `yes` and `on` are true.
 *
 * @param {unknown} value
 * @returns {boolean}
 */
function parseBoolean(value) {
  if (value === true) return true;
  if (value === undefined || value === null) return false;
  const normalized = String(value).trim().toLowerCase();
  return normalized === 'true' || normalized === '1' || normalized === 'yes' || normalized === 'on';
}

/**
 * Normalize a timestamp for a MySQL DATETIME column.
 *
 * The API speaks ISO-8601 (`2027-01-01T10:00:00Z`), but MySQL only
 * understands `YYYY-MM-DD HH:MM:SS` — binding the ISO form raises
 * `ER_TRUNCATED_WRONG_VALUE`. The database stores UTC (every connection
 * sets `time_zone = '+00:00'`), so the value is converted to UTC here as
 * well.
 *
 * @param {unknown} value
 * @returns {string|null} the MySQL form, or null when there is no usable value
 */
function toMysqlDateTime(value) {
  if (value === undefined || value === null || value === '') return null;
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) return null;
    return value.toISOString().slice(0, 19).replace('T', ' ');
  }

  const text = String(value).trim();
  // Already in MySQL's own format — pass it through, completing the time.
  if (/^\d{4}-\d{2}-\d{2}$/.test(text)) return `${text} 00:00:00`;
  if (/^\d{4}-\d{2}-\d{2}[ ]\d{2}:\d{2}(:\d{2})?$/.test(text)) {
    return text.length === 16 ? `${text}:00` : text;
  }

  const parsed = new Date(text);
  if (Number.isNaN(parsed.getTime())) return null;
  return parsed.toISOString().slice(0, 19).replace('T', ' ');
}

module.exports = {
  slugify,
  safeParse,
  metadataText,
  parsePositiveInt,
  parseNonNegativeInt,
  parseBoolean,
  parseSeed,
  toMysqlDateTime,
};
