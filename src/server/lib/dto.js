'use strict';

/**
 * Canonical DTO serializers — the single source of truth for the shapes the
 * HTTP API returns.
 *
 * Every route that returns a database row MUST pass it through one of these
 * functions. The shapes produced here are mirrored 1:1 by
 * `frontend/src/types/index.ts`; the front↔back contract test
 * (`frontend/tests/contract.test.js`) fails the build if the two drift.
 */

const { signedStorageUrl } = require('./storage-url');
const { absoluteUrl, currentSettings } = require('./platform-settings');
const { SUPERADMIN_ROLE } = require('./tenant');

/**
 * Build a browser-reachable URL for a file stored under STORAGE_DIR.
 *
 * The URL is **signed**: it carries an expiry and an HMAC over the asset's
 * tenant and its path, so the storage route can tell that the server issued
 * it. The signature is what lets a browser's `<img src>` reach the file at
 * all — an image request cannot carry an `Authorization` header — and it is
 * also what stops the URL from working for another tenant's file.
 *
 * It is absolute when the platform says what address this instance answers
 * at: a link handed to an MCP client or copied into another system has to
 * work there, not only in the browser that asked for it.
 *
 * @param {string|null|undefined} relativePath e.g. "thumbnails/abc.webp"
 * @param {string|null|undefined} tenantId the tenant that owns the file
 * @returns {string|null}
 */
function storageUrl(relativePath, tenantId) {
  if (!relativePath) return null;
  const normalized = String(relativePath).split(/[\\/]+/).filter(Boolean).join('/');
  if (!normalized) return null;
  return absoluteUrl(signedStorageUrl(normalized, tenantId), currentSettings());
}

/**
 * Split the `GROUP_CONCAT` tag list produced by the asset queries.
 *
 * @param {string|null|undefined} csv
 * @returns {string[]}
 */
function parseTagNames(csv) {
  if (!csv) return [];
  return String(csv)
    .split(',')
    .map((name) => name.trim())
    .filter((name) => name.length > 0);
}

/**
 * Serialize an `assets` row (plus the `tag_names_csv` alias) into the
 * canonical asset shape.
 *
 * @param {Record<string, any>|null|undefined} row
 * @returns {import('../../frontend/src/types/index').Asset|null}
 */
function toAsset(row) {
  if (!row) return null;
  // The signature is computed over the asset's own tenant, so the URL only
  // ever opens the file it was issued for.
  const thumbnailUrl = storageUrl(row.thumbnail_path, row.tenant_id);
  const originalUrl = storageUrl(row.storage_path, row.tenant_id);
  return {
    id: row.id,
    title: row.title,
    description: row.description ?? null,
    filename: row.filename,
    original_name: row.original_name,
    mime_type: row.mime_type,
    file_size: row.file_size,
    file_hash: row.file_hash,
    asset_type: row.asset_type,
    category_id: row.category_id ?? null,
    width: row.width ?? null,
    height: row.height ?? null,
    duration: row.duration ?? null,
    storage_path: row.storage_path,
    thumbnail_path: row.thumbnail_path ?? null,
    thumbnail_url: thumbnailUrl,
    preview_url: thumbnailUrl || originalUrl,
    original_url: originalUrl,
    status: row.status,
    deleted_at: row.deleted_at ?? null,
    uploaded_by: row.uploaded_by ?? null,
    owner_user_id: row.owner_user_id ?? null,
    library_kind: row.library_kind || 'personal',
    expires_at: row.expires_at ?? null,
    storage_backend: row.storage_backend || 'local',
    source: row.source,
    source_tool: row.source_tool ?? null,
    prompt: row.prompt ?? null,
    seed: row.seed ?? null,
    model_name: row.model_name ?? null,
    job_id: row.job_id ?? null,
    // Which ComfyUI node pushed this. `null` means the row is not attributed:
    // it predates the column, or the node package does not send `node_key`.
    node_key: row.node_key ?? null,
    metadata_json: row.metadata_json ?? null,
    // Whether a ComfyUI workflow came with the asset. The workflow itself is
    // fetched on demand — it is a document, not a field of the asset.
    has_workflow: Boolean(row.has_workflow),
    tag_names: parseTagNames(row.tag_names_csv),
    tenant_id: row.tenant_id ?? null,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

/**
 * Serialize a `users` row into the canonical user shape.
 *
 * `status` and the two administrator flags are derived, not stored: the
 * database only knows `is_active` and `role`, and the UI needs a single
 * vocabulary.
 *
 * The two flags say different things, and saying them apart is the point:
 *
 *   - `is_tenant_admin` — the account administers *its own* tenant. The
 *     tenant's last active administrator cannot be deleted, and the user
 *     list disables that button for them.
 *   - `is_platform_admin` — the account administers *every* tenant. It
 *     lives above the tenants, so it never appears in one tenant's user
 *     list, and the tenant rule does not apply to it.
 *
 * The field used to be called `is_superuser` and carried the *first* of
 * the two, which is the opposite of what the name says: a caller that read
 * it as "platform administrator" got the answer exactly backwards. It is
 * kept as an alias for one release so an external consumer does not break
 * overnight, but it means the same thing as `is_tenant_admin` and will go.
 *
 * @param {Record<string, any>|null|undefined} row
 * @returns {import('../../frontend/src/types/index').User|null}
 */
function toUser(row) {
  if (!row) return null;
  const isTenantAdmin = row.role === 'admin';
  const isPlatformAdmin = row.role === SUPERADMIN_ROLE;
  return {
    id: row.id,
    username: row.username,
    email: row.email ?? null,
    display_name: row.display_name ?? null,
    role: row.role,
    status: row.is_active ? 'active' : 'disabled',
    is_tenant_admin: isTenantAdmin,
    is_platform_admin: isPlatformAdmin,
    // Deprecated alias of `is_tenant_admin` — see the note above.
    is_superuser: isTenantAdmin,
    tenant_id: row.tenant_id ?? null,
    // NULL means "use the tenant's default allowance".
    quota_bytes: row.quota_bytes ?? null,
    last_login_at: row.last_login_at ?? null,
    created_at: row.created_at,
  };
}

/**
 * Serialize an `api_keys` row into the canonical shape.
 *
 * `scopes` is stored as a CSV string in the database but exposed as an array
 * so the frontend never has to re-parse it.
 *
 * @param {Record<string, any>|null|undefined} row
 * @returns {import('../../frontend/src/types/index').ApiKey|null}
 */
function toApiKey(row) {
  if (!row) return null;
  return {
    id: row.id,
    name: row.name,
    key_prefix: row.key_prefix,
    key_masked: `${row.key_prefix}************************`,
    // The account this credential speaks for — the access layer is personal.
    user_id: row.user_id ?? null,
    // Who that account is, so an administrator reading the tenant's keys can
    // tell whose key they are looking at instead of a bare id.
    owner_username: row.owner_username ?? null,
    scopes: String(row.scopes || '')
      .split(',')
      .map((scope) => scope.trim())
      .filter((scope) => scope.length > 0),
    // What the key is for — the human note that tells two keys apart.
    description: row.description ?? null,
    is_active: !!row.is_active,
    /**
     * `active` works, `pending` is an application waiting for a decision,
     * `rejected` was turned down. A key that is not `active` cannot
     * authenticate, whatever `is_active` says.
     */
    status: row.status ?? 'active',
    /** When a request was decided, and by whom — for the audit trail. */
    decided_at: row.decided_at ?? null,
    /** The approver's note on a rejection, shown to the applicant. */
    decision_note: row.decision_note ?? null,
    last_used_at: row.last_used_at ?? null,
    expires_at: row.expires_at ?? null,
    created_at: row.created_at,
  };
}

/**
 * Serialize an `mcp_tokens` row into the canonical shape.
 *
 * The token itself is never in this shape: the row holds only its hash and
 * the prefix the interface shows. The clear token travels once, in the
 * response that issues it.
 *
 * @param {Record<string, any>|null|undefined} row
 * @returns {import('../../frontend/src/types/index').McpToken|null}
 */
function toMcpToken(row) {
  if (!row) return null;
  return {
    id: row.id,
    name: row.name,
    token_prefix: row.token_prefix,
    token_masked: `${row.token_prefix}********************`,
    scopes: String(row.scopes || '')
      .split(',')
      .map((scope) => scope.trim())
      .filter((scope) => scope.length > 0),
    is_active: !!row.is_active,
    // Rows written before the approval step are already usable.
    status: row.status || 'approved',
    approved_by: row.approved_by ?? null,
    approved_at: row.approved_at ?? null,
    reject_reason: row.reject_reason ?? null,
    user_name: row.user_name ?? null,
    user_role: row.user_role ?? null,
    last_used_at: row.last_used_at ?? null,
    created_at: row.created_at,
    user_id: row.user_id ?? null,
    tenant_id: row.tenant_id ?? null,
  };
}

/**
 * @param {Record<string, any>|null|undefined} row
 * @returns {import('../../frontend/src/types/index').Tag|null}
 */
function toTag(row) {
  if (!row) return null;
  return {
    id: row.id,
    name: row.name,
    slug: row.slug,
    // Which tenant owns this tag. A platform administrator reading across
    // every tenant sees several tags with the same name; this tells them
    // apart.
    tenant_id: row.tenant_id ?? null,
    color: row.color ?? null,
    description: row.description ?? null,
    usage_count: row.usage_count ?? 0,
    created_at: row.created_at,
  };
}

/**
 * @param {Record<string, any>|null|undefined} row
 * @returns {import('../../frontend/src/types/index').Category|null}
 */
function toCategory(row) {
  if (!row) return null;
  return {
    id: row.id,
    name: row.name,
    slug: row.slug,
    // Which tenant owns this category. A platform administrator reading across
    // every tenant sees several categories with the same name; this is what
    // tells them apart.
    tenant_id: row.tenant_id ?? null,
    parent_id: row.parent_id ?? null,
    description: row.description ?? null,
    sort_order: row.sort_order ?? 0,
    created_at: row.created_at,
  };
}

/**
 * Serialize a `tenants` row into the canonical shape.
 *
 * The tenant is the thing that holds the others apart, so its shape is the
 * one the platform administrator picks from: the id (what a request names),
 * the slug and the name (what a human reads).
 *
 * @param {Record<string, any>|null|undefined} row
 * @returns {import('../../frontend/src/types/index').Tenant|null}
 */
function toTenant(row) {
  if (!row) return null;
  return {
    id: row.id,
    name: row.name,
    slug: row.slug,
    status: row.status,
    quota_bytes: row.quota_bytes ?? null,
    default_user_quota_bytes: row.default_user_quota_bytes ?? null,
    created_at: row.created_at,
    // How much the tenant holds — what the platform administrator looks at
    // before they suspend or remove it.
    asset_count: Number(row.asset_count || 0),
    user_count: Number(row.user_count || 0),
    // How much the tenant holds and how it is organised — the numbers the
    // platform administrator looks at before suspending or removing one.
    storage_bytes: Number(row.storage_bytes || 0),
    category_count: Number(row.category_count || 0),
    tag_count: Number(row.tag_count || 0),
    // Who runs the tenant — the console shows the names, not only a count.
    admins: Array.isArray(row.admins) ? row.admins : [],
    // One entry per storage backend: whether it is usable, and which one writes
    // today. The console draws a dot per entry.
    storage_backends: Array.isArray(row.storage_backends) ? row.storage_backends : [],
  };
}

/**
 * Split the CSV stored in `webhook_endpoints.events`.
 *
 * An empty result means "subscribed to every event" — see
 * `emitAssetEvent` in `backend/src/lib/assets.js`.
 *
 * @param {string|null|undefined} csv
 * @returns {string[]}
 */
function parseWebhookEvents(csv) {
  if (!csv) return [];
  return String(csv)
    .split(',')
    .map((name) => name.trim())
    .filter((name) => name.length > 0);
}

/**
 * Serialize a `webhook_endpoints` row into the canonical shape.
 *
 * `events` is stored as a CSV string in the database but exposed as an
 * array so the frontend never has to re-parse it. An empty array means
 * "subscribed to every event" — see `emitAssetEvent` in
 * `backend/src/lib/assets.js`.
 *
 * @param {Record<string, any>|null|undefined} row
 * @returns {import('../../frontend/src/types/index').WebhookEndpoint|null}
 */
function toWebhook(row) {
  if (!row) return null;
  return {
    id: row.id,
    name: row.name,
    url: row.url,
    user_id: row.user_id ?? null,
    is_active: !!row.is_active,
    events: parseWebhookEvents(row.events),
    created_at: row.created_at,
  };
}

/**
 * Wrap a page of rows in the canonical pagination envelope.
 *
 * @template T
 * @param {T[]} items
 * @param {number} total
 * @param {number} page
 * @param {number} pageSize
 * @returns {{items: T[], total: number, page: number, page_size: number, total_pages: number}}
 */
function toPage(items, total, page, pageSize) {
  const size = pageSize > 0 ? pageSize : 1;
  return {
    items,
    total,
    page,
    page_size: pageSize,
    total_pages: Math.ceil(total / size),
  };
}

/**
 * Serialize a personal workflow row. The file itself is reached through a
 * signed URL so the browser can download it without an Authorization header.
 *
 * @param {Record<string, any>|null|undefined} row
 * @returns {{id: string, tenant_id: string|null, user_id: number|null,
 *            job_id: string, name: string, file_size: number,
 *            file_url: string, created_at: string, is_public: boolean,
 *            published_at: string|null, model_name: string|null,
 *            source_workflow_id: string|null}|null}
 */
function toWorkflow(row) {
  if (!row) return null;
  return {
    id: row.id,
    tenant_id: row.tenant_id ?? null,
    user_id: row.user_id ?? null,
    job_id: row.job_id,
    name: row.name,
    file_size: Number(row.file_size || 0),
    storage_backend: row.storage_backend || 'local',
    file_url: storageUrl(row.file_path, row.tenant_id),
    created_at: row.created_at,
    // The plaza's three facts. `is_public` is a MySQL TINYINT, so it is
    // turned into a real boolean here rather than handed over as 0/1.
    is_public: Boolean(row.is_public),
    published_at: row.published_at ?? null,
    model_name: row.model_name ?? null,
    source_workflow_id: row.source_workflow_id ?? null,
  };
}

module.exports = {
  storageUrl,
  toWorkflow,
  parseTagNames,
  parseWebhookEvents,
  toAsset,
  toUser,
  toApiKey,
  toTag,
  toCategory,
  toTenant,
  toMcpToken,
  toWebhook,
  toPage,
};
