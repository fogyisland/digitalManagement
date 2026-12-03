import { apiGet, apiPost, apiPut } from './client'
import type {
  LoginResponse,
  ProfileUpdatePayload,
  TenantDirectoryResponse,
  TenantRegisterPayload,
  TenantRegisterResponse,
  TenantRegistrationStatusView,
  TokenPair,
  User,
  UserProfile,
} from '@/types'

/**
 * Authentication API surface.
 *
 * Contract (mirrored by `backend/src/routes/auth.js`):
 *   POST /auth/login            {username, password, tenant?} -> LoginResponse
 *   POST /auth/platform-login   {username, password}          -> LoginResponse
 *   GET  /auth/tenants          (public)                      -> TenantDirectoryResponse
 *   POST /auth/refresh          {refresh_token}               -> TokenPair
 *   POST /auth/logout           (Bearer)                      -> 204
 *   GET  /auth/me               (Bearer)                      -> User
 *   GET  /auth/profile          (Bearer)                      -> UserProfile
 *   PUT  /auth/profile          {display_name?, email?}       -> User
 *   POST /auth/change-password  {old_password, new_password}  -> 204
 *   POST /auth/tenant-register  (public)                      -> TenantRegisterResponse
 *   POST /auth/tenant-registration/status (public, token)     -> TenantRegistrationStatusView
 *
 * ## Two doors
 *
 * `login` is the **tenant** door — it names the tenant the account is signing
 * into. `platformLogin` is one layer up: only a platform administrator comes
 * through it, and the session it opens is not narrowed to a tenant.
 */
export const authApi = {
  /**
   * `POST /auth/login` — answers the token pair plus the user profile.
   *
   * `tenant` is the tenant the door names. It is optional, because an account
   * whose name is unique across the platform may sign in without naming one.
   */
  login: (username: string, password: string, tenant?: string) =>
    apiPost<LoginResponse>(
      '/auth/login',
      tenant ? { username, password, tenant } : { username, password },
    ),

  /**
   * `POST /auth/platform-login` — the platform administrator's own door.
   *
   * A tenant administrator who tries it is refused with 403: the layer above
   * their tenant is not theirs to enter.
   */
  platformLogin: (username: string, password: string) =>
    apiPost<LoginResponse>('/auth/platform-login', { username, password }),

  /**
   * `GET /auth/tenants` — the tenant directory the login page offers.
   *
   * It is public: the page has to name a tenant before there is a session.
   */
  tenants: () => apiGet<TenantDirectoryResponse>('/auth/tenants'),

  /**
   * `POST /auth/refresh` — rotates the pair.
   *
   * The refresh token that is presented is **burned** by the backend; the
   * response carries a new pair that must replace both stored tokens.
   */
  refresh: (refresh_token: string) =>
    apiPost<TokenPair>('/auth/refresh', { refresh_token }),

  /**
   * `POST /auth/logout` — revokes the access token and its session's refresh
   * token. The bearer is passed explicitly because the caller clears its
   * local copy of the token at the same time: axios request interceptors run
   * in a later microtask, so a header read from storage there would already
   * be gone and the request would be answered 401 without revoking anything.
   */
  logout: (token?: string) =>
    apiPost<void>('/auth/logout', undefined,
      token ? { headers: { Authorization: `Bearer ${token}` } } : undefined),

  /** `GET /auth/me` */
  me: () => apiGet<User>('/auth/me'),

  /**
   * `GET /auth/profile` — the caller's **own** account, content and quota.
   *
   * Not an admin route: a tenant administrator is a person too, and everybody
   * else needs a way to see their own usage.
   */
  profile: () => apiGet<UserProfile>('/auth/profile'),

  /**
   * `PUT /auth/profile` — the caller edits their own display name and address.
   *
   * Only the fields that changed are sent: an address an administrator set to
   * something this door would refuse must not stop a person from saving their
   * display name. The answer is the updated account, so the caller can write
   * it straight into the session.
   */
  updateProfile: (payload: ProfileUpdatePayload) => apiPut<User>('/auth/profile', payload),

  /** `POST /auth/change-password` — the new password must be ≥ 6 characters. */
  changePassword: (old_password: string, new_password: string) =>
    apiPost<void>('/auth/change-password', { old_password, new_password }),

  /**
   * `POST /auth/tenant-register` — a **public** application for a new tenant.
   *
   * No token comes back: the request only files an application in `pending`
   * for the platform administrator to review. The `message` in the response
   * is all the caller has to show; there is no session to store and nowhere
   * to navigate until the tenant is approved.
   */
  registerTenant: (payload: TenantRegisterPayload) =>
    apiPost<TenantRegisterResponse>('/auth/tenant-register', payload),

  /** Check an application's progress with the private token from submission. */
  tenantRegistrationStatus: (id: string, statusToken: string) =>
    apiPost<TenantRegistrationStatusView>('/auth/tenant-registration/status', {
      id,
      status_token: statusToken,
    }),
}
