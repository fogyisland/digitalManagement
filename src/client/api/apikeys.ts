import { apiGet, apiPost, apiPut, apiDelete } from './client'
import type { ApiKey, ApiKeyCreated, ApiKeyScope, ApiKeyUpdatePayload } from '@/types'

/**
 * The scope vocabulary the backend accepts (`KNOWN_SCOPES`).
 *
 * `*` grants everything; the others are independent capabilities.
 */
export const API_KEY_SCOPES: ApiKeyScope[] = ['read', 'upload', 'delete', 'write', '*'];

/** Human labels for the scope chips. */
export const API_KEY_SCOPE_LABELS: Record<ApiKeyScope, string> = {
  read: '读取',
  upload: '上传',
  delete: '删除',
  write: '写入',
  '*': '全部权限',
};

/**
 * API key API surface.
 *
 * Contract (mirrored by `backend/src/routes/apikeys.js`):
 *   GET    /api-keys     -> ApiKey[]
 *   POST   /api-keys     {name, scopes[], expires_at?, description?} -> ApiKeyCreated
 *   PUT    /api-keys/:id {name?, scopes[]?, expires_at?, is_active?, description?} -> ApiKey
 *   DELETE /api-keys/:id -> 204   (soft disable — the row is kept for audit)
 *
 * The backend accepts scopes as an array *or* a CSV string and always
 * answers with an array, so the frontend never splits anything.
 */
export const apiKeysApi = {
  /** The backend serves the full key list; it is not paginated. */
  list: () => apiGet<ApiKey[]>('/api-keys'),

  /**
   * `POST /api-keys`
   *
   * Two answers, because there are two kinds of caller:
   *
   *   - an `editor` gets a working key back with `status: 'active'`;
   *   - a `viewer` cannot create one, so the submission becomes an
   *     application with `status: 'pending'` and no `key` field. A tenant
   *     administrator decides it.
   *
   * The plain-text key is returned exactly once — the response field is
   * `key`, not `api_key`.
   */
  create: (payload: {
    name: string
    scopes?: ApiKeyScope[]
    expires_at?: string | null
    description?: string | null
    note?: string | null
    /**
     * `request` 表示**走审批**：任何人都能提交，由租户管理员批准。
     * 不传则由服务端按角色决定——editor 直接签发，viewer 变成申请。
     */
    mode?: 'create' | 'request'
  }) => apiPost<ApiKeyCreated>('/api-keys', payload),

  /** The applications waiting for a decision (plus the ones already refused). */
  requests: (options?: { ownOnly?: boolean }) =>
    apiGet<ApiKey[]>(options?.ownOnly ? '/api-keys/requests?scope=own' : '/api-keys/requests'),

  /** Approve an application — the moment the key starts existing. */
  approve: (id: string, payload?: { scopes?: ApiKeyScope[] }) =>
    apiPost<ApiKeyCreated>(`/api-keys/${id}/approve`, payload ?? {}),

  /** Turn an application down. Nothing usable is ever minted. */
  reject: (id: string, note?: string | null) =>
    apiPost<ApiKey>(`/api-keys/${id}/reject`, { note: note ?? null }),

  /** `PUT /api-keys/:id` — `is_active: true` re-enables a revoked key. */
  update: (id: string, payload: ApiKeyUpdatePayload) =>
    apiPut<ApiKey>(`/api-keys/${id}`, payload),

  /** `DELETE /api-keys/:id` — deactivates the key without deleting its row. */
  revoke: (id: string) => apiDelete<void>(`/api-keys/${id}`),
}
