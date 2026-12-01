import React from 'react'
import ReactDOM from 'react-dom/client'
import { ConfigProvider, App as AntdApp } from 'antd'
import zhCN from 'antd/locale/zh_CN'
import { RouterProvider } from 'react-router-dom'

import { router } from './router'
import { buildDamTheme } from './theme/antd-theme'
import { bootstrapAuth } from './stores/authStore'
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
        {/* Remount the route tree on a palette change. The router instance is
            stable, so without this key React Router keeps the already-rendered
            elements — whose inline styles were computed from the old tokens. */}
        <RouterProvider key={mode} router={router} />
      </AntdApp>
    </ConfigProvider>
  )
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
void bootstrapAuth()
