/**
 * Shared HTTP client.
 *
 * ## URL contract
 *
 * `apiClient` owns the API base URL (`/api/v1`). Every path handed to it MUST
 * be relative to that base (`/auth/login`), never the fully qualified
 * `/api/v1/auth/login`. Axios concatenates baseURL and url, so a path that
 * already carries the prefix resolves to `/api/v1/api/v1/auth/login` and
 * answers 404. `tests/contract.test.js` enforces this rule across the whole
 * `src/` tree, so a regression fails the test run instead of the browser.
 *
 * ## Token contract
 *
 * The backend issues a **rotating token pair**:
 *
 *   - `access_token`  — short-lived (1 h), sent as `Authorization: Bearer …`
 *   - `refresh_token` — long-lived (30 d), exchanged for a new pair
 *
 * `POST /auth/refresh` **burns** the refresh token it is given and returns a
 * brand-new pair. The old refresh token is dead afterwards, so a successful
 * rotation must write *both* halves back to storage — keeping the old
 * refresh token would lock the user out on the next expiry.
 *
 * Tokens live in `localStorage` under `dam_access_token` / `dam_refresh_token`.
 * `stores/authStore.ts` is the only writer of the *session*; this module is
 * the reader the request interceptor uses, plus the writer of the *rotated*
 * pair (which happens below the store, inside the interceptor).
 *
 * ## Tenant contract
 *
 * A platform administrator acts in one tenant at a time. The tenant it picked
 * lives in `localStorage` under `dam_tenant_id` and travels with every
 * request as the `X-Tenant` header. The backend reads that header once, when
 * it resolves the request's scope, and both the reads and the writes are
 * narrowed to the tenant it names — so one header means one thing.
 *
 * A caller who is not a platform administrator has a tenant of its own; the
 * header is ignored for it, and the tenant selection is cleared when such an
 * account signs in.
 */
import axios from 'axios';
import type { AxiosError, AxiosRequestConfig, AxiosResponse } from 'axios';
import type { TokenPair } from '@/types';

const ACCESS_TOKEN_KEY = 'dam_access_token';
const REFRESH_TOKEN_KEY = 'dam_refresh_token';
const TENANT_KEY = 'dam_tenant_id';

export function getToken(): string | null {
  return localStorage.getItem(ACCESS_TOKEN_KEY);
}

export function setToken(token: string | null): void {
  if (token) {
    localStorage.setItem(ACCESS_TOKEN_KEY, token);
  } else {
    localStorage.removeItem(ACCESS_TOKEN_KEY);
  }
}

export function getRefreshToken(): string | null {
  return localStorage.getItem(REFRESH_TOKEN_KEY);
}

export function setRefreshToken(token: string | null): void {
  if (token) {
    localStorage.setItem(REFRESH_TOKEN_KEY, token);
  } else {
    localStorage.removeItem(REFRESH_TOKEN_KEY);
  }
}

/**
 * The tenant the request speaks for.
 *
 * `null` means "no tenant was picked" — for a platform administrator that is
 * the whole platform, for everybody else it never happens.
 */
export function getTenantId(): string | null {
  return localStorage.getItem(TENANT_KEY);
}

export function setTenantId(tenantId: string | null): void {
  if (tenantId) {
    localStorage.setItem(TENANT_KEY, tenantId);
  } else {
    localStorage.removeItem(TENANT_KEY);
  }
}

/**
 * Announced when a tenant selection was dropped because it named a tenant
 * that does not exist.
 *
 * This module owns the stored selection, and the store that mirrors it in
 * memory listens for this event — so the two cannot drift apart.
 */
export const TENANT_CLEARED_EVENT = 'dam:tenant-cleared';

/**
 * True when the failure was an authentication rejection (HTTP 401).
 *
 * Used to tell "your session ended" apart from "the network is down" — only
 * the former may sign the user out.
 */
export function isUnauthorized(error: unknown): boolean {
  if (typeof error !== 'object' || error === null || !('response' in error)) return false;
  const response = (error as { response?: { status?: number } }).response;
  return response?.status === 401;
}

/**
 * True when the failure is a "no such resource" rejection (HTTP 404).
 *
 * Several backend routes use 404 as a *normal* answer rather than an
 * error — `GET /jobs/by-comfyui/:job_id` answers 404 when the job has
 * no asset registered yet. Callers use this to turn that into a `null`
 * result instead of an exception.
 */
export function isNotFound(error: unknown): boolean {
  if (typeof error !== 'object' || error === null || !('response' in error)) return false;
  const response = (error as { response?: { status?: number } }).response;
  return response?.status === 404;
}

export const apiClient = axios.create({ baseURL: '/api/v1', timeout: 30000 });

apiClient.interceptors.request.use((cfg) => {
  const token = getToken();
  if (token) cfg.headers.Authorization = `Bearer ${token}`;
  // The tenant a platform administrator picked. It travels with the request
  // rather than with the URL, so every route narrows to it the same way.
  //
  // The header is written from the current selection every time — and taken
  // off again when there is no selection — so a replayed request never
  // carries a tenant that was cleared in the meantime.
  const tenantId = getTenantId();
  if (tenantId) cfg.headers['X-Tenant'] = tenantId;
  else delete cfg.headers['X-Tenant'];
  return cfg;
});

/** A request config that has already been through the refresh dance. */
interface RetriableConfig extends AxiosRequestConfig {
  _hasRetried?: boolean;
  /** A request that already survived a stale tenant. */
  _hasRetriedTenant?: boolean;
}

/**
 * Did the backend refuse because the named tenant does not exist?
 *
 * Only that one code means "the tenant you named is gone": the server
 * refuses the request before it reaches the handler, so nothing was written.
 *
 * @param error the axios error
 * @returns whether the tenant in the header is stale
 */
function isStaleTenant(error: AxiosError): boolean {
  const data = (error.response?.data ?? null) as { code?: unknown } | null;
  return data?.code === 'NO_SUCH_TENANT';
}

/**
 * The renewal that is already under way, if there is one.
 *
 * `POST /auth/refresh` **burns** the refresh token it is given. So when two
 * requests are refused at the same moment — a page that reads three things
 * in parallel — and both of them ask for a renewal, the first one presents
 * the token and the second one is told "Refresh token revoked". The client
 * reads that as "the session is over", throws the tokens away and sends the
 * user to the sign-in page — while the session had just been renewed.
 *
 * So there is one renewal at a time, and everybody who needs it waits for
 * it. The second caller gets the pair the first one got, and the burned
 * token is never presented twice.
 */
let pendingRotation: Promise<TokenPair | null> | null = null;

/**
 * Exchange the stored refresh token for a fresh token pair.
 *
 * The call deliberately uses a **bare axios instance** instead of
 * `apiClient`: routing it through `apiClient` would re-enter this module's
 * response interceptor and recurse (a failed refresh is itself a 401).
 *
 * @returns the new pair, or `null` when the session cannot be renewed.
 */
async function rotateTokens(): Promise<TokenPair | null> {
  // A renewal is already under way — wait for it rather than starting a
  // second one. The refresh token is single use, so two renewals cannot
  // both succeed.
  if (pendingRotation) return pendingRotation;

  const refreshToken = getRefreshToken();
  if (!refreshToken) return null;

  const baseURL = apiClient.defaults.baseURL ?? '';
  pendingRotation = (async (): Promise<TokenPair | null> => {
    try {
      const response = await axios.post<TokenPair>(
        `${baseURL}/auth/refresh`,
        { refresh_token: refreshToken },
        { timeout: 15000 },
      );
      const pair = response.data;
      if (!pair || !pair.access_token || !pair.refresh_token) return null;
      // The backend burned the old refresh token — store the new pair in full.
      setToken(pair.access_token);
      setRefreshToken(pair.refresh_token);
      return pair;
    } catch (error) {
      console.warn('[auth] token refresh failed:', error);
      return null;
    } finally {
      // The renewal is over — whether it worked or not. A caller that comes
      // after this one starts a renewal of its own, which is right: the
      // stored refresh token may have been replaced by the one just issued.
      pendingRotation = null;
    }
  })();

  return pendingRotation;
}

/**
 * Endpoints that must never trigger a refresh attempt of their own.
 *
 * The platform door is in the list for the same reason the tenant door is: a
 * rejected sign-in answers 401, and there is no session to renew — the caller
 * has not got one yet.
 */
// A logout must never be retried with a fresh token: it is the one request
// whose whole purpose is to invalidate the token it carries.
const NON_REFRESHABLE_PATHS = ['/auth/login', '/auth/platform-login', '/auth/refresh', '/auth/logout'];

/**
 * The pages a sign-in is typed on.
 *
 * A 401 on one of these is the *answer* to the sign-in, not an expired
 * session: the page shows the refusal itself. Redirecting away from it would
 * throw the message away before anybody could read it — and would send a
 * platform administrator who mistyped their password to the tenant door.
 */
const SIGN_IN_PATHS = ['/login', '/platform/login'];

function onSignInPage(pathname: string): boolean {
  return SIGN_IN_PATHS.some((prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`));
}

/**
 * The door a reader whose session just ended belongs at.
 *
 * This instance has two doors, and the server refuses a platform
 * administrator at the tenant one. Sending every expired session to
 * `/login` dropped a platform administrator at a door that turned them
 * away: they read "this account is a platform administrator, use the
 * platform sign-in below" and had to find the other door themselves. The
 * interceptor already knows which layer they were standing on.
 */
function signInDoorFor(pathname: string): string {
  if (pathname.startsWith('/platform')) return '/platform/login';
  return '/login';
}

function isRefreshable(url: string | undefined): boolean {
  if (!url) return false;
  const path = url.split('?')[0];
  return !NON_REFRESHABLE_PATHS.some((prefix) => path === prefix || path.startsWith(`${prefix}/`));
}

apiClient.interceptors.response.use(
  (response) => response,
  async (error: AxiosError) => {
    const status = error.response?.status;
    const original = error.config as RetriableConfig | undefined;

    // The tenant the request named no longer exists — the tenant was
    // removed, or the browser kept a selection from another installation.
    // The selection is dropped and the request is replayed without it: the
    // platform-wide answer is always valid, and a stale pointer should not
    // turn every page into an error. The replay is flagged, so a second
    // refusal cannot loop.
    if (status === 400 && original && !original._hasRetriedTenant && isStaleTenant(error)) {
      original._hasRetriedTenant = true;
      setTenantId(null);
      // The store that mirrors the selection listens for this. The guard is
      // for the environments without a DOM — the test harness runs this
      // module in Node.
      if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
        window.dispatchEvent(new CustomEvent(TENANT_CLEARED_EVENT));
      }
      return apiClient.request(original);
    }

    // A 401 on an authenticated call usually means the access token expired.
    // Rotate the pair once and replay the request; the retry is flagged so a
    // second 401 cannot loop.
    if (status === 401 && original && !original._hasRetried && isRefreshable(original.url)) {
      original._hasRetried = true;
      const pair = await rotateTokens();
      if (pair) {
        original.headers = {
          ...(original.headers as Record<string, unknown> | undefined),
          Authorization: `Bearer ${pair.access_token}`,
        } as AxiosRequestConfig['headers'];
        return apiClient.request(original);
      }
    }

    if (status === 401 && !onSignInPage(location.pathname)) {
      setToken(null);
      setRefreshToken(null);
      location.href = signInDoorFor(location.pathname);
    }
    return Promise.reject(error);
  },
);

/**
 * Wrapper surface used by the `apikeys/assets/auth/categories/tags/users`
 * sub-modules. Forwarded to `apiClient` with a small adapter so legacy call
 * sites keep working. New code should import `apiClient` directly.
 *
 * Paths passed to these helpers are relative to `apiClient`'s baseURL
 * (`/api/v1`) — see the URL contract above.
 *
 * `http` is an axios instance with the same baseURL so callers using
 * `http.put/post` (e.g. chunked upload in assets.ts) continue to compile.
 * `unwrap(resp)` returns `resp.data` for callers that previously consumed a
 * bare payload.
 */
export const http = apiClient;

export async function apiGet<T>(url: string, params?: unknown): Promise<T> {
  const resp: AxiosResponse<T> = await apiClient.get<T>(url, {
    params: params as Record<string, unknown> | undefined,
  });
  return resp.data;
}

export async function apiPost<T>(url: string, body?: unknown, config?: AxiosRequestConfig): Promise<T> {
  const resp: AxiosResponse<T> = await apiClient.post<T>(url, body, config);
  return resp.data;
}

/**
 * The backend exposes every update as `PUT` (see `backend/src/routes/*.js`).
 * There is deliberately no `apiPatch` helper: a PATCH request to those
 * routes matches no handler and answers 404.
 */
export async function apiPut<T>(url: string, body?: unknown, config?: AxiosRequestConfig): Promise<T> {
  const resp: AxiosResponse<T> = await apiClient.put<T>(url, body, config);
  return resp.data;
}

export async function apiDelete<T = unknown>(url: string, config?: AxiosRequestConfig): Promise<T> {
  const resp: AxiosResponse<T> = await apiClient.delete<T>(url, config);
  return resp.data;
}

export function unwrap<T>(resp: AxiosResponse<T>): T {
  return resp.data;
}
