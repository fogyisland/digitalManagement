import { apiDelete, apiGet, apiPost, apiPut } from './client'
import type {
  PlatformAccount,
  PlatformAccountListResponse,
  PlatformAuditEntry,
  PlatformAuditListResponse,
  PlatformRequest,
  PlatformRequestListResponse,
  PlatformSettings,
  PlatformSettingsUpdate,
  PlatformStats,
  SmtpTestResult,
  PlatformTrafficReport,
  TenantRegistration,
  TenantRegistrationListResponse,
  TenantRegistrationStatus,
} from '@/types'

/**
 * The platform layer's API.
 *
 * Contract (mirrored by `backend/src/routes/platform.js`):
 *   GET  /platform/stats          -> PlatformStats
 *   GET  /platform/accounts       -> PlatformAccountListResponse
 *   PUT  /platform/accounts/:id   {role?, tenant_id?, status?} -> PlatformAccount
 *   GET  /platform/audit          -> PlatformAuditListResponse
 *   GET  /platform/requests       -> PlatformRequestListResponse
 *   GET  /platform/traffic        -> PlatformTrafficReport
 *   GET  /platform/tenant-registrations -> TenantRegistrationListResponse
 *   POST /platform/tenant-registrations/:id/approve -> TenantRegistration
 *   POST /platform/tenant-registrations/:id/reject  {reason?} -> TenantRegistration
 *
 * These routes answer for the platform itself — the layer above the tenants —
 * so the backend reserves them for platform administrators.
 */
export const platformApi = {
  /** `GET /platform/stats` — what the platform holds. */
  stats: () => apiGet<PlatformStats>('/platform/stats'),

  /**
   * `GET /platform/accounts` — every account on the platform.
   *
   * The directory is paged: `limit` says how many rows this window holds and
   * `offset` says where the window starts. The backend defaults to the first
   * 50 rows, so a caller that wants a later window has to say so — otherwise
   * it keeps getting the first 50 and never learns that the other accounts
   * are there.
   */
  accounts: (params?: {
    keyword?: string
    role?: string
    status?: string
    limit?: number
    offset?: number
  }) =>
    apiGet<PlatformAccountListResponse>('/platform/accounts', params),

  /**
   * `PUT /platform/accounts/:id` — move an account.
   *
   * A role of `superadmin` puts the account on the wildcard tenant; any other
   * role needs a tenant to sit in. Changing either ends the account's
   * sessions: a token carries the role it was signed with.
   */
  updateAccount: (
    id: string,
    change: { role?: string; tenant_id?: string; status?: string; expires_at?: string | null },
  ) => apiPut<PlatformAccount>(`/platform/accounts/${id}`, change),

  /** `POST /platform/accounts` — create an account, in any tenant or none. */
  createAccount: (input: {
    username: string
    password: string
    email?: string | null
    display_name?: string | null
    role?: string
    tenant_id?: string
    quota_bytes?: number | null
    expires_at?: string | null
  }) => apiPost<PlatformAccount>('/platform/accounts', input),

  /** `POST /platform/accounts/:id/password` — reset a password (204). */
  resetAccountPassword: (id: string, password: string) =>
    apiPost<void>(`/platform/accounts/${id}/password`, { password }),

  /** `DELETE /platform/accounts/:id` — erase an account and its credentials. */
  deleteAccount: (id: string) => apiDelete<void>(`/platform/accounts/${id}`),

  /**
   * `GET /platform/audit` — what the platform layer did.
   *
   * The trail is paged: `limit` says how many rows this window holds and
   * `offset` says where the window starts. The backend answers with the total
   * too, so a reader can see how much there is and reach it.
   */
  audit: (limit?: number, offset?: number) =>
    apiGet<PlatformAuditListResponse>('/platform/audit', {
      limit,
      offset,
    }),

  /**
   * `GET /platform/requests` — the traffic log, newest first.
   *
   * The log spans every tenant; `tenantId` narrows it to one. `statusClass` is
   * `2xx`, `4xx` or `5xx`, and `hours` says how far back to look.
   */
  requests: (params?: {
    tenantId?: string
    keyword?: string
    method?: string
    statusClass?: string
    hours?: number
    limit?: number
    offset?: number
  }) =>
    apiGet<PlatformRequestListResponse>(
      '/platform/requests',
      params
        ? {
            tenant_id: params.tenantId,
            keyword: params.keyword,
            method: params.method,
            status_class: params.statusClass,
            hours: params.hours,
            limit: params.limit,
            offset: params.offset,
          }
        : undefined,
    ),

  /** `GET /platform/traffic` — the same traffic, counted. */
  traffic: (params?: { tenantId?: string; hours?: number; buckets?: number }) =>
    apiGet<PlatformTrafficReport>(
      '/platform/traffic',
      params
        ? { tenant_id: params.tenantId, hours: params.hours, buckets: params.buckets }
        : undefined,
    ),

  /**
   * `GET /platform/tenant-registrations` — the applications awaiting review.
   *
   * Leave `status` out to read every application; pass one of `pending`,
   * `approved` or `rejected` to narrow the list on the server.
   */
  tenantRegistrations: (status?: TenantRegistrationStatus) =>
    apiGet<TenantRegistrationListResponse>('/platform/tenant-registrations', status ? { status } : undefined),

  /**
   * `POST /platform/tenant-registrations/:id/approve` — create the tenant and
   * its administrator account.
   */
  approveTenantRegistration: (id: string) =>
    apiPost<TenantRegistration>(`/platform/tenant-registrations/${id}/approve`),

  /** `POST /platform/tenant-registrations/:id/reject` — with an optional reason. */
  /** `PUT /platform/tenant-registrations/:id` — fix a pending applicant. */
  updateTenantRegistration: (id: string, change: { admin_username?: string; admin_email?: string }) =>
    apiPut<TenantRegistration>(`/platform/tenant-registrations/${id}`, change),

  rejectTenantRegistration: (id: string, reason?: string) =>
    apiPost<TenantRegistration>(`/platform/tenant-registrations/${id}/reject`, { reason }),

  /** `GET /platform/settings` — the instance's own settings. */
  settings: () => apiGet<PlatformSettings>('/platform/settings'),

  /**
   * `PUT /platform/settings` — change them.
   *
   * The address and the cross-origin list take effect as soon as this returns;
   * neither needs a restart.
   */
  saveSettings: (change: PlatformSettingsUpdate) =>
    apiPut<PlatformSettings>('/platform/settings', change),

  /**
   * `POST /platform/settings/test-email` — send a message to one address using
   * the saved SMTP settings, so an operator can verify them before any real
   * tenant application arrives.
   */
  testEmail: (to: string) =>
    apiPost<SmtpTestResult>('/platform/settings/test-email', { to }),
}
