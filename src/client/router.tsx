import { lazy, Suspense } from 'react';
import { Navigate, createBrowserRouter, Outlet, useLocation } from 'react-router-dom';
import { Skeleton } from 'antd';
import MainLayout from '@/components/layout/MainLayout';
import { useAuthStore } from '@/stores/authStore';
import { useThemeStore } from '@/stores/themeStore';
import { tokens } from '@/theme/tokens';

/**
 * 每个页面的加载器单独存一份，路由元素和预取共用同一个 `import()`。
 *
 * `React.lazy` 只记下这个函数，真正下载 chunk 发生在第一次渲染时。把
 * 加载器另存一份，预取就能在读者还没点下去之前先把 chunk 拉下来；等真的
 * 点了，`Suspense` 拿到的是已经解析好的模块，不再闪一下骨架屏。
 */
const loaders = {
  Landing: () => import('@/pages/Landing'),
  About: () => import('@/pages/About'),
  Login: () => import('@/pages/Login'),
  TenantRegister: () => import('@/pages/TenantRegister'),
  PlatformLogin: () => import('@/pages/PlatformLogin'),
  Platform: () => import('@/pages/Platform'),
  Dashboard: () => import('@/pages/Dashboard'),
  Library: () => import('@/pages/Library'),
  AssetDetail: () => import('@/pages/AssetDetail'),
  Import: () => import('@/pages/Import'),
  Jobs: () => import('@/pages/Jobs'),
  Organize: () => import('@/pages/Organize'),
  Audit: () => import('@/pages/Audit'),
  Integrations: () => import('@/pages/Integrations'),
  ComfyNodes: () => import('@/pages/ComfyNodes'),
  ComfyPushes: () => import('@/pages/ComfyPushes'),
  Settings: () => import('@/pages/Settings'),
  UserProfile: () => import('@/pages/UserProfile'),
  Users: () => import('@/pages/Users'),
  NotFound: () => import('@/pages/NotFound'),
  InitWizard: () => import('@/pages/init/InitWizard'),
};

export type RouteName = keyof typeof loaders;

const Landing = lazy(loaders.Landing);
const About = lazy(loaders.About);
const Login = lazy(loaders.Login);
const TenantRegister = lazy(loaders.TenantRegister);
const PlatformLogin = lazy(loaders.PlatformLogin);
const Platform = lazy(loaders.Platform);
const Dashboard = lazy(loaders.Dashboard);
const Library = lazy(loaders.Library);
const AssetDetail = lazy(loaders.AssetDetail);
const Import = lazy(loaders.Import);
const Jobs = lazy(loaders.Jobs);
const Organize = lazy(loaders.Organize);
const Audit = lazy(loaders.Audit);
const Integrations = lazy(loaders.Integrations);
const ComfyNodes = lazy(loaders.ComfyNodes);
const ComfyPushes = lazy(loaders.ComfyPushes);
const Settings = lazy(loaders.Settings);
const UserProfile = lazy(loaders.UserProfile);
const Users = lazy(loaders.Users);
const NotFound = lazy(loaders.NotFound);
const InitWizard = lazy(loaders.InitWizard);

/** 已经预取过的加载器。重复触发不会重复下载，浏览器自己也会缓存。 */
const prefetched = new Set<RouteName>();

/**
 * 提前把一个页面的 chunk 拉下来。
 *
 * 失败是静默的：预取只是锦上添花，chunk 拉不到时 `Suspense` 会照常接管，
 * 这里不该因为一次网络抖动弹一个错误出来。失败的那一次从集合里拿掉，
 * 下次悬停还能再试。
 */
export function prefetchRoute(name: RouteName): void {
  if (prefetched.has(name)) return;
  prefetched.add(name);
  void loaders[name]().catch(() => prefetched.delete(name));
}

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

/**
 * 路由切换时的占位骨架。
 *
 * 以前是整页 `Spin`：一个转圈把内容区盖住，读者看不出页面长什么样；而且
 * 它靠 `minHeight: 320` 撑着，chunk 到了之后内容区从 320 撑到真实高度——
 * 一次肉眼可见的布局跳动。骨架屏按页面的实际形状占位，chunk 到了直接填
 * 进去，高度从一开始就是对的。
 *
 * 这里画的是「标题 + 正文」的通用形状。某个页面的骨架如果和它的真实布局
 * 差得远，值得换成那个页面自己的形状——但那要逐页做，先把通用的这一层
 * 铺上，收益就已经覆盖了绝大多数跳转。
 */
function PageSkeleton() {
  return (
    <div aria-busy="true" style={{ padding: tokens.space[5] }}>
      <Skeleton
        active
        title={{ width: '28%' }}
        paragraph={{ rows: 6, width: ['92%', '78%', '86%', '64%', '80%', '52%'] }}
      />
    </div>
  );
}

/**
 * 主题订阅壳。
 *
 * 路由元素在模块加载时就创建好了。React 拿到同一个元素引用会直接跳过
 * 重渲染，于是内联样式里的 `tokens.color.*` 永远停在旧色板上——切了主题
 * 页面不变，得刷新才生效。
 *
 * 以前的绕法是在 `main.tsx` 给 `<RouterProvider>` 加 `key={mode}`，强制整棵
 * 路由树重挂载。代价很重：切主题会丢掉所有页面状态（筛选条件、滚动位置、
 * 展开的弹窗），重跑每一个 effect，懒加载的 chunk 还要重新解析一遍。
 *
 * 这里改成让壳自己订阅主题 store：色板一变壳就重渲染，而 `<C />` 是每次
 * 新建的元素，子树跟着重渲染、读到新色板。**不重挂载，状态全部留着。**
 */
function ThemedPage({ C }: { C: React.ComponentType }) {
  useThemeStore((s) => s.mode);
  return <C />;
}

function ThemedLazyPage({ C }: { C: React.LazyExoticComponent<React.ComponentType> }) {
  useThemeStore((s) => s.mode);
  return (
    <Suspense fallback={<PageSkeleton />}>
      <C />
    </Suspense>
  );
}

const lazyPage = (C: React.LazyExoticComponent<React.ComponentType>) => <ThemedLazyPage C={C} />;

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
    /**
     * 个人中心（`/user/*`）是**独立区域**，不是工作区里的一个页面。
     *
     * 工作区回答「这个租户有什么」，个人中心回答「我有什么」。个人设定
     * 内容很多（资料、安全、配额、API Key、MCP、工作流、偏好），摊进工作区
     * 的侧边栏会让「我的 Key」和「租户的 Key 列表」看起来是同一层的两件事。
     * 它有自己的左侧导航，和工作区共用收起偏好。
     */
    { path: 'user', element: <Protected />, children: [
      { index: true, element: <Navigate to="/user/files" replace /> },
      // 每个领域一条路由。个人中心的外壳按 URL 选内容，所以子路径要在这里
      // 全部列出——一个 `*` 通配虽然也能工作，但路由清单是前端链接检查的
      // 依据，写清楚之后死链才会被发现。
      { path: '/user/profile', element: lazyPage(UserProfile) },
      { path: '/user/files', element: lazyPage(UserProfile) },
      { path: '/user/security', element: lazyPage(UserProfile) },
      { path: '/user/storage', element: lazyPage(UserProfile) },
      { path: '/user/api-keys', element: lazyPage(UserProfile) },
      { path: '/user/mcp', element: lazyPage(UserProfile) },
      { path: '/user/workflows', element: lazyPage(UserProfile) },
      { path: '/user/plaza', element: lazyPage(UserProfile) },
      { path: '/user/preferences', element: lazyPage(UserProfile) },
      { path: '/user/*', element: lazyPage(UserProfile) },
    ] },
    // Everything inside the application now lives under /app, leaving / for
    // the public landing page.
    // 工作区的外壳自己读令牌画内联样式，所以它也要过主题订阅壳——
    // 页面壳是 `lazyPage` 给的，外壳得单独给。
    { path: 'app', element: <ThemedPage C={MainLayout} />, children: [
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
      // What those machines have sent, as opposed to whether they are alive.
      { path: '/app/comfy-pushes', element: lazyPage(ComfyPushes) },
      { path: '/app/settings', element: lazyPage(Settings) },
      // 个人相关的内容都在 `/user/*`：
      //   - 我的资料 → /user/profile
      //   - 我的 API Key → /user/api-keys
      //   - MCP 令牌 → /user/mcp
      //   - 我的工作流 → /user/workflows
      // 旧地址仍然工作，这样别人收藏的链接不会失效。
      { path: '/app/profile', element: <Navigate to="/user/profile" replace /> },
      { path: '/app/my-workflows', element: <Navigate to="/user/workflows" replace /> },
      { path: '/app/mcp-access', element: <Navigate to="/user/mcp" replace /> },
      { element: <AdminOnly />, children: [{ path: '/app/users', element: lazyPage(Users) }] },
      // The tenant list belongs to the platform administrator alone, and it
      // lives on the platform layer — so an old link to it lands there.
      { element: <SuperadminOnly />, children: [
        { path: 'tenants', element: <Navigate to="/platform" replace /> },
      ] },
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
    { path: 'comfy-pushes', element: <Navigate to="/app/comfy-pushes" replace /> },
    { path: 'my-workflows', element: <Navigate to="/app/my-workflows" replace /> },
    { path: 'settings', element: <Navigate to="/app/settings" replace /> },
    { path: 'profile', element: <Navigate to="/user/files" replace /> },
    { path: 'users', element: <Navigate to="/app/users" replace /> },
    { path: 'mcp-access', element: <Navigate to="/app/mcp-access" replace /> },
    { path: 'tenants', element: <Navigate to="/platform" replace /> },
  ] },
  { path: '*', element: lazyPage(NotFound) },
]);
