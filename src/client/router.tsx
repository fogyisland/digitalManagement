import { lazy, Suspense } from 'react';
import { Navigate, createBrowserRouter, Outlet, useLocation } from 'react-router-dom';
import { Spin } from 'antd';
import MainLayout from '@/components/layout/MainLayout';
import { useAuthStore } from '@/stores/authStore';

const Login = lazy(() => import('@/pages/Login'));
const PlatformLogin = lazy(() => import('@/pages/PlatformLogin'));
const Platform = lazy(() => import('@/pages/Platform'));
const Dashboard = lazy(() => import('@/pages/Dashboard'));
const Library = lazy(() => import('@/pages/Library'));
const AssetDetail = lazy(() => import('@/pages/AssetDetail'));
const Import = lazy(() => import('@/pages/Import'));
const Jobs = lazy(() => import('@/pages/Jobs'));
const Organize = lazy(() => import('@/pages/Organize'));
const Audit = lazy(() => import('@/pages/Audit'));
const Integrations = lazy(() => import('@/pages/Integrations'));
const ComfyNodes = lazy(() => import('@/pages/ComfyNodes'));
const Settings = lazy(() => import('@/pages/Settings'));
const Users = lazy(() => import('@/pages/Users'));
const Mcp = lazy(() => import('@/pages/Mcp'));
const NotFound = lazy(() => import('@/pages/NotFound'));
const InitWizard = lazy(() => import('@/pages/init/InitWizard'));

/**
 * The address the reader was trying to reach.
 *
 * The login page is already waiting for it — it reads `location.state.from`
 * and sends the reader back there once they are signed in. A guard that
 * does not carry it sends everybody to the home page, and the page they
 * asked for is gone.
 *
 * The query string is part of the address: `/library?q=cat` is a different
 * place from `/library`, and the reader was looking for the first one.
 *
 * @param {import('react-router-dom').Location} location
 * @returns {string}
 */
function returnAddress(location: { pathname: string; search: string }): string {
  return `${location.pathname}${location.search}`;
}

function Protected() {
  const user = useAuthStore((s) => s.user);
  const location = useLocation();
  if (!user) {
    return <Navigate to="/login" replace state={{ from: returnAddress(location) }} />;
  }
  return <Outlet />;
}

function AdminOnly() {
  const user = useAuthStore((s) => s.user);
  const location = useLocation();
  if (!user) {
    return <Navigate to="/login" replace state={{ from: returnAddress(location) }} />;
  }
  // A platform administrator is at least an administrator — the backend's
  // `adminRequired` lets them through as well, and a guard that is stricter
  // than the server hides a page they may actually use.
  if (user.role !== 'admin' && user.role !== 'superadmin') return <Navigate to="/" replace />;
  return <Outlet />;
}

/**
 * The tenant list is the platform administrator's alone.
 *
 * A tenant administrator manages the contents of their own tenant; how many
 * tenants there are and what they are called is the platform's business.
 */
function SuperadminOnly() {
  const user = useAuthStore((s) => s.user);
  const location = useLocation();
  if (!user) {
    return <Navigate to="/login" replace state={{ from: returnAddress(location) }} />;
  }
  if (user.role !== 'superadmin') return <Navigate to="/" replace />;
  return <Outlet />;
}

function PageLoader() {
  return <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', minHeight: 320 }}><Spin size="large" tip="加载中…" /></div>;
}
const lazyPage = (C: React.LazyExoticComponent<React.ComponentType>) => <Suspense fallback={<PageLoader />}><C /></Suspense>;

export const router = createBrowserRouter([
  // The setup wizard lives outside the auth guard on purpose: it is what
  // creates the first credential, so there is nobody to authenticate yet.
  { path: '/init', element: lazyPage(InitWizard) },
  // The tenant door — the login page names the tenant it signs into.
  { path: '/login', element: lazyPage(Login) },
  // The platform door — one layer above every tenant, for platform
  // administrators only. It lives outside the guard for the same reason the
  // wizard does: it is what establishes who the caller is.
  { path: '/platform/login', element: lazyPage(PlatformLogin) },
  { element: <Protected />, children: [
    // The platform console is a layer of its own: it has no tenant of its own,
    // so it does not live under the app's layout.
    { element: <SuperadminOnly />, children: [
      { path: 'platform', element: lazyPage(Platform) },
    ] },
    { element: <MainLayout />, children: [
      { index: true, element: lazyPage(Dashboard) },
      { path: 'library', element: lazyPage(Library) },
      { path: 'library/:id', element: lazyPage(AssetDetail) },
      { path: 'import', element: lazyPage(Import) },
      // Back-compat: the legacy /assets/upload route now lands on /import.
      { path: 'assets/upload', element: <Navigate to="/import" replace /> },
      { path: 'jobs', element: lazyPage(Jobs) },
      { path: 'organize', element: lazyPage(Organize) },
      // The tenant's own trail: what its people changed. The platform layer's
      // own actions live one layer up, in the platform console.
      { path: 'audit', element: lazyPage(Audit) },
      { path: 'integrations', element: lazyPage(Integrations) },
      // The ComfyUI installations that push assets into this tenant. They
      // register themselves; this page is the read side of that.
      { path: 'comfy-nodes', element: lazyPage(ComfyNodes) },
      { path: 'settings', element: lazyPage(Settings) },
      { element: <AdminOnly />, children: [{ path: 'users', element: lazyPage(Users) }] },
      // The tenant list belongs to the platform administrator alone, and it
      // lives on the platform layer — so an old link to it lands there.
      { element: <SuperadminOnly />, children: [
        { path: 'tenants', element: <Navigate to="/platform" replace /> },
      ] },
      // The MCP tokens belong to the account itself — every account has one.
      //
      // The page lives at `/mcp-access`, not at `/mcp`: the MCP protocol's own
      // endpoint is mounted at `/mcp` and answers every request under that
      // prefix, so a page there would be a 405 on reload. The machine endpoint
      // keeps the short path — that is the URL an AI client is configured with.
      { path: 'mcp-access', element: lazyPage(Mcp) },
      { path: '*', element: lazyPage(NotFound) },
    ] },
  ] },
]);
