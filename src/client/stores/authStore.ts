import { create } from 'zustand'
import { persist } from 'zustand/middleware'
import type { User } from '@/types'
import { authApi } from '@/api/auth'
import { clearApiCache } from '@/api/hooks'
import { getToken, getRefreshToken, setToken, setRefreshToken, isUnauthorized } from '@/api/client'
import { clearTenantSelection, useTenantStore } from './tenantStore'

interface AuthState {
  user: User | null
  setAuth: (user: User, access: string, refresh?: string | null) => void
  setUser: (user: User | null) => void
  logout: () => void
  hasRole: (...roles: string[]) => boolean
  canWrite: () => boolean
  canDelete: () => boolean
}

/**
 * Session store.
 *
 * ## Single source of truth for tokens
 *
 * The tokens live in `localStorage` under `dam_access_token` /
 * `dam_refresh_token`, and `api/client.ts` owns them: it writes them on
 * login, writes the **rotated** pair after a refresh, and reads them in the
 * request interceptor. This store deliberately keeps **no copy** of the
 * tokens — a duplicated token rots the moment the two drift, and the
 * interceptor cannot see a token written under a different key.
 *
 * `partialize` therefore persists the user profile only. On reload the
 * tokens are read straight back from `localStorage`, which is why
 * `bootstrapAuth()` below can restore a session without a re-login.
 */
export const useAuthStore = create<AuthState>()(
  persist(
    (set, get) => ({
      user: null,
      setAuth: (user, access, refresh) => {
        // 换了一个会话：读缓存里留下的数据属于上一个人，整份丢掉。
        clearApiCache()
        setToken(access)
        setRefreshToken(refresh ?? null)
        /**
         * 谁选租户，谁不选。
         *
         * - **平台管理员**没有自己的租户，他的请求默认覆盖整个平台，写之前
         *   必须先选一个。上一段会话留下的选择保留着，让他接着用。
         * - **其他账号属于且只属于一个租户**。这个归属不是"选择"，是事实，
         *   所以直接写进去——否则所有读 `tenantId` 的地方（个人工作区的
         *   API Key、配额、当前租户名）都会拿到 `null`，页面于是显示
         *   「请先选租户」，而那个人根本没有可选的租户。
         */
        if (user.role === 'superadmin') {
          // Keep whatever they picked; they choose, we do not decide for them.
        } else {
          // Not a choice — a fact about the account. Written through the store
          // so the in-memory copy and the stored one move together.
          useTenantStore.getState().setTenantId(user.tenant_id ?? null)
        }
        set({ user })
      },
      setUser: (user) => set({ user }),
      /**
       * End the session.
       *
       * The tokens are revoked on the server first (the backend keeps a
       * `revoked_tokens` table, so the access token dies immediately instead
       * of lingering until its expiry). The local copy is cleared
       * unconditionally — a failed revocation must never leave a usable
       * token behind. The tenant selection goes with them: it belongs to the
       * session, not to the browser.
       */
      logout: () => {
        // Read before clearing: the interceptor runs in a later microtask,
        // so relying on it here would send an unauthenticated logout request
        // and leave the server-side session alive after "退出登录".
        const token = getToken();
        void authApi.logout(token ?? undefined).catch((error: unknown) => {
          // swallowed-failure: allow the session is cleared either way, so
          // there is no reader left to tell — the reader asked to be logged
          // out, and a toast saying "the logout failed" would only confuse
          // them. The token dies locally whatever the server says.
          console.warn('[auth] server-side logout failed, clearing local session anyway:', error)
        })
        setToken(null)
        setRefreshToken(null)
        clearTenantSelection()
        clearApiCache()
        set({ user: null })
      },
      hasRole: (...roles) => {
        const u = get().user
        return !!u && roles.includes(u.role)
      },
      canWrite: () => {
        const u = get().user
        // A platform administrator writes too — inside the tenant they picked.
        return !!u && (u.role === 'admin' || u.role === 'editor' || u.role === 'superadmin')
      },
      /**
       * Whether the account may throw things away.
       *
       * The trash is the tenant administrator's — moving an asset into it,
       * emptying it and bringing an asset back out are all admin work. An
       * editor writes, but does not delete: the MCP door says the same, so
       * the two doors answer alike.
       *
       * The backend enforces this too (`role-gate.js`); this is the button
       * that says so before the request is made.
       */
      canDelete: () => {
        const u = get().user
        return !!u && (u.role === 'admin' || u.role === 'superadmin')
      },
    }),
    {
      name: 'dam-auth',
      partialize: (s) => ({ user: s.user }),
    },
  ),
)

/**
 * Restore the session on boot.
 *
 * Called once from `main.tsx` before the first render finishes. It has three
 * jobs:
 *
 * 1. Drop a persisted user profile that has no token behind it. The profile
 *    survives a logout only if something wrote `dam-auth` without clearing
 *    the token; keeping it would render a "logged in" shell that fails every
 *    request.
 * 2. Confirm the stored token is still valid by calling `GET /auth/me`.
 *    The backend answers with the canonical user shape; the fresh fields are
 *    merged over the persisted profile so a role change made while the tab
 *    was closed is picked up.
 * 3. Sign the user out **only** when the server explicitly rejected the
 *    token (HTTP 401). A network failure or a 5xx must not end the
 *    session — that is a server problem, not an authentication problem.
 */
export async function bootstrapAuth(): Promise<void> {
  const state = useAuthStore.getState()
  const token = getToken()

  if (!token) {
    if (state.user) state.logout()
    return
  }

  try {
    const fresh = await authApi.me()
    const current = useAuthStore.getState().user
    useAuthStore.getState().setUser(current ? { ...current, ...fresh } : fresh)
    // A reload restores the session from a stored token, and that path never
    // went through `setAuth` — so the tenant a member belongs to has to be
    // re-established here too. Without it, everything that reads `tenantId`
    // (the personal API-key page, quota, the tenant name) comes back empty
    // after every refresh.
    if (fresh.role !== 'superadmin' && fresh.tenant_id) {
      useTenantStore.getState().setTenantId(fresh.tenant_id)
    }
  } catch (error: unknown) {
    if (isUnauthorized(error)) {
      useAuthStore.getState().logout()
      return
    }
    console.warn('[auth] session check failed, keeping the stored session:', error)
  }
}

/** The refresh token, read from the single source of truth. */
export function currentRefreshToken(): string | null {
  return getRefreshToken()
}
