import React from 'react'
import ReactDOM from 'react-dom/client'
import { ConfigProvider, App as AntdApp } from 'antd'
import zhCN from 'antd/locale/zh_CN'
import { RouterProvider } from 'react-router-dom'

import { router, prefetchRoute } from './router'
import { buildDamTheme } from './theme/antd-theme'
import { bootstrapAuth, useAuthStore } from './stores/authStore'
import { syncTheme, useThemeStore } from './stores/themeStore'
import { initApi } from './pages/init/initApi'
import './styles/global.css'

/**
 * Send the *application* to the wizard when the instance is not set up yet.
 *
 * The public pages own `/`, `/about`, the two login doors and the registration
 * form: they must be viewable before any account exists, including the
 * landing page an operator reads to decide whether to deploy this thing. Only
 * `/app` needs a configured backend, so that is the only subtree this check
 * may redirect. A failure of the status probe leaves the current route alone
 * rather than bouncing to a wizard that cannot reach anything either.
 *
 * @returns {Promise<void>}
 */
async function redirectToWizardIfNeeded(): Promise<void> {
  // The server already refuses these routes before setup (see
  // `lib/setup-gate.js`). This is the browser-side half of the same rule: it
  // also covers a page that was already open when the schema was reset.
  try {
    const status = await initApi.status()
    if (!status.initialized && !window.location.pathname.startsWith('/init')) {
      window.location.replace('/init')
    }
  } catch {
    // Leave the route as it is; the login page explains the rest.
  }
}

// Apply the persisted palette before the first paint so the light theme never
// flashes dark while React boots.
syncTheme(useThemeStore.getState().mode)

function AppRoot(): React.JSX.Element {
  const mode = useThemeStore((s) => s.mode)
  return (
    <ConfigProvider locale={zhCN} theme={buildDamTheme(mode)}>
      <AntdApp>
        {/* 这里以前有一个 `key={mode}`，用整棵路由树重挂载来让内联样式跟上
            主题。改由 `router.tsx` 的主题订阅壳承担——它让页面重渲染而不是
            重挂载，所以切主题不再丢页面状态、滚动位置和展开的弹窗。 */}
        <RouterProvider router={router} />
      </AntdApp>
    </ConfigProvider>
  )
}

/**
 * 登录之后、浏览器空闲时，把最可能被点开的几个页面的 chunk 先拉下来。
 *
 * 读者进来第一件事几乎总是去资产库；资产详情和导入是资产库里的下一步。
 * 这四个页面是「点下去之前就已经在内存里」的那一批，跳转时 `Suspense`
 * 拿到的是已解析的模块，不再闪骨架屏。
 *
 * 放在 `requestIdleCallback` 里是为了不和首屏抢带宽——浏览器有更紧急的活
 * 时它不会跑。`timeout: 2000` 是兜底：页面一直忙的话两秒后照样预取，否则
 * 读者可能永远等不到。没有空闲回调的浏览器直接跳过，预取只是锦上添花。
 *
 * 没登录就不预取：落地页和登录页的读者要的是 `Landing` / `Login`，而那两
 * 个此时已经在内存里了。
 */
function prefetchCoreRoutes(): void {
  if (!useAuthStore.getState().user) return;
  if (typeof requestIdleCallback !== 'function') return;
  requestIdleCallback(
    () => {
      (['Dashboard', 'Library', 'AssetDetail', 'Import'] as const).forEach(prefetchRoute);
    },
    { timeout: 2000 },
  );
}

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <AppRoot />
  </React.StrictMode>,
)

// The wizard check runs first: bootstrapping a session against an
// uninitialized installation would only produce a 401 and a redirect to a
// login page nobody can use.
void redirectToWizardIfNeeded()

// Restore the session from the token kept in `localStorage`. This runs after
// the first paint on purpose: `/auth/me` is a network round-trip and must not
// delay the first render. The store is reactive, so the router re-renders as
// soon as the session state settles.
void bootstrapAuth().then(prefetchCoreRoutes)
