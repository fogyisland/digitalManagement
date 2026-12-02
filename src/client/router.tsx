import { lazy, Suspense } from 'react';
import { Navigate, createBrowserRouter, Outlet, useLocation } from 'react-router-dom';
import { Spin } from 'antd';
import MainLayout from '@/components/layout/MainLayout';
import { useAuthStore } from '@/stores/authStore';

const Landing = lazy(() => import('@/pages/Landing'));
const About = lazy(() => import('@/pages/About'));
const Login = lazy(() => import('@/pages/Login'));
const TenantRegister = lazy(() => import('@/pages/TenantRegister'));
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
const MyWorkflows = lazy(() => import('@/pages/MyWorkflows'));
const Settings = lazy(() => import('@/pages/Settings'));
const Profile = lazy(() => import('@/pages/Profile'));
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
  if (user.role !== 'admin' && user.role !== 'superadmin') return <Navigate to="/app" replace />;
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
  if (user.role !== 'superadmin') return <Navigate to="/app" replace />;
  return <Outlet />;
}

function PageLoader() {
  return <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', minHeight: 320 }}><Spin size="large" tip="加载中…" /></div>;
}
const lazyPage = (C: React.LazyExoticComponent<React.ComponentType>) => <Suspense fallback={<PageLoader />}><C /></Suspense>;

export const router = createBrowserRouter([
  // The public front door: project information and business enquiries. It is
  // deliberately outside every guard — nobody has a session here yet.
  { path: '/', element: lazyPage(Landing) },
  { path: '/about', element: lazyPage(About) },
  // The setup wizard lives outside the auth guard on purpose: it is what
  // creates the first credential, so there is nobody to authenticate yet.
  { path: '/init', element: lazyPage(InitWizard) },
  // The tenant door — the login page names the tenant it signs into.
  { path: '/login', element: lazyPage(Login) },
  // The application door — public, like the login page: there is no tenant
  // and no session yet, so it must not sit behind the auth guard.
  { path: '/register', element: lazyPage(TenantRegister) },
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
    // Everything inside the application now lives under /app, leaving / for
    // the public landing page.
    { path: 'app', element: <MainLayout />, children: [
      { index: true, element: lazyPage(Dashboard) },
      { path: '/app/library', element: lazyPage(Library) },
      { path: '/app/library/:id', element: lazyPage(AssetDetail) },
      { path: '/app/import', element: lazyPage(Import) },
      // Back-compat: the legacy /assets/upload route now lands on /import.
      { path: '/app/assets/upload', element: <Navigate to="/app/import" replace /> },
      { path: '/app/jobs', element: lazyPage(Jobs) },
      { path: '/app/organize', element: lazyPage(Organize) },
      // The tenant's own trail: what its people changed. The platform layer's
      // own actions live one layer up, in the platform console.
      { path: '/app/audit', element: lazyPage(Audit) },
      { path: '/app/integrations', element: lazyPage(Integrations) },
      // The ComfyUI installations that push assets into this tenant. They
      // register themselves; this page is the read side of that.
      { path: '/app/comfy-nodes', element: lazyPage(ComfyNodes) },
      { path: '/app/my-workflows', element: lazyPage(MyWorkflows) },
      { path: '/app/settings', element: lazyPage(Settings) },
      // 我的资料：任何登录账号都有。租户管理员本身也是用户，
      // 所以它不能放在管理员专属的路由里。
      { path: '/app/profile', element: lazyPage(Profile) },
      { element: <AdminOnly />, children: [{ path: '/app/users', element: lazyPage(Users) }] },
      // The tenant list belongs to the platform administrator alone, and it
      // lives on the platform layer — so an old link to it lands there.
      { element: <SuperadminOnly />, children: [
        { path: 'tenants', element: <Navigate to="/platform" replace /> },
      ] },
      // The MCP tokens belong to the account itself — every account has one.
      //
      // The page lives at `/app/mcp-access`, not at `/mcp`: the MCP protocol's
      // own endpoint is mounted at `/mcp` and answers every request under that
      // prefix, so a page there would be a 405 on reload. The machine endpoint
      // keeps the short path — that is the URL an AI client is configured with.
      { path: '/app/mcp-access', element: lazyPage(Mcp) },
      { path: '*', element: lazyPage(NotFound) },
    ] },
    // Deep links from before the landing page existed still reach the app.
    { path: 'library/*', element: <Navigate to="/app/library" replace /> },
    { path: 'import', element: <Navigate to="/app/import" replace /> },
    { path: 'jobs', element: <Navigate to="/app/jobs" replace /> },
    { path: 'organize', element: <Navigate to="/app/organize" replace /> },
    { path: 'audit', element: <Navigate to="/app/audit" replace /> },
    { path: 'integrations', element: <Navigate to="/app/integrations" replace /> },
    { path: 'comfy-nodes', element: <Navigate to="/app/comfy-nodes" replace /> },
    { path: 'my-workflows', element: <Navigate to="/app/my-workflows" replace /> },
    { path: 'settings', element: <Navigate to="/app/settings" replace /> },
    { path: 'profile', element: <Navigate to="/app/profile" replace /> },
    { path: 'users', element: <Navigate to="/app/users" replace /> },
    { path: 'mcp-access', element: <Navigate to="/app/mcp-access" replace /> },
    { path: 'tenants', element: <Navigate to="/platform" replace /> },
  ] },
  { path: '*', element: lazyPage(NotFound) },
]);
