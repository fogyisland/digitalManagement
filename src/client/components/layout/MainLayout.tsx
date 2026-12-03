import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Breadcrumb,
  Button,
  Dropdown,
  Input,
  Layout,
  Menu,
  Space,
  Typography,
  type MenuProps,
} from 'antd';
import {
  ApiOutlined,
  AppstoreOutlined,
  BankOutlined,
  CloudServerOutlined,
  InboxOutlined,
  ClusterOutlined,
  DashboardOutlined,
  HistoryOutlined,
  ImportOutlined,
  KeyOutlined,
  LogoutOutlined,
  MenuFoldOutlined,
  MenuUnfoldOutlined,
  ProfileOutlined,
  SearchOutlined,
  SettingOutlined,
  TeamOutlined,
  UserOutlined,
  VideoCameraOutlined,
} from '@ant-design/icons';
import { Link, Outlet, useLocation, useNavigate } from 'react-router-dom';
import { useAuthStore } from '@/stores/authStore';
import { useAppStore } from '@/stores/appStore';
import { useThemeStore } from '@/stores/themeStore';
import TenantSelect from '@/components/layout/TenantSelect';
import { ProductLogo, ThemeToggle } from '@/components/ui';
import { tokens } from '@/theme/tokens';

const { Sider, Header, Content } = Layout;
const { Text } = Typography;

const SIDEBAR_WIDTH = tokens.layout.sidebarWidth;
const TOPBAR_HEIGHT = tokens.layout.topbarHeight;

interface NavEntry {
  key: string;
  path: string;
  label: string;
  icon: React.ReactNode;
}

interface NavGroup {
  key: string;
  label: string;
  entries: NavEntry[];
}

/** The application lives under /app; / is the public landing page. */
const APP_HOME = '/app';

const NAV_GROUPS: NavGroup[] = [
  {
    key: 'create',
    label: '创作',
    entries: [
      { key: 'dashboard', path: APP_HOME, label: '仪表盘', icon: <DashboardOutlined /> },
      { key: 'library', path: `${APP_HOME}/library`, label: '资产库', icon: <AppstoreOutlined /> },
      { key: 'import', path: `${APP_HOME}/import`, label: '导入', icon: <ImportOutlined /> },
      { key: 'jobs', path: `${APP_HOME}/jobs`, label: '任务', icon: <VideoCameraOutlined /> },
      // 「我的工作流库」搬到了个人中心（/user/workflows）：它是这个人的东西，
      // 不是这个租户的资产，放在「创作」组里会读成「全租户的工作流」。
    ],
  },
  {
    key: 'manage',
    label: '管理',
    entries: [
      { key: 'organize', path: `${APP_HOME}/organize`, label: '分类与标签', icon: <ClusterOutlined /> },
      { key: 'audit', path: `${APP_HOME}/audit`, label: '操作日志', icon: <HistoryOutlined /> },
      { key: 'integrations', path: `${APP_HOME}/integrations`, label: '集成', icon: <KeyOutlined /> },
      { key: 'comfy-nodes', path: `${APP_HOME}/comfy-nodes`, label: 'ComfyUI 节点', icon: <CloudServerOutlined /> },
      // 机器还在不在（上一项）与它送来了什么（这一项）是两个问题，
      // 也是两次不同的查询，所以是两项菜单而不是一页里的两段。
      { key: 'comfy-pushes', path: `${APP_HOME}/comfy-pushes`, label: 'ComfyUI 推送', icon: <InboxOutlined /> },
    ],
  },
  {
    key: 'settings',
    label: '设置',
    entries: [
      { key: 'settings', path: `${APP_HOME}/settings`, label: '租户设置', icon: <SettingOutlined /> },
    ],
  },
];

const ADMIN_ENTRY: NavEntry = {
  key: 'users',
  path: `${APP_HOME}/users`,
  label: '用户管理',
  icon: <TeamOutlined />,
};

/**
 * The tenant list is the platform administrator's: it decides how many
 * tenants there are and what they are called.
 *
 * It lives on the platform layer — one level above the tenants — so the entry
 * leaves the app and opens the platform console. That is the point of the
 * layer: the platform administrator acts *on* the tenants, not inside one.
 */
const TENANT_ENTRY: NavEntry = {
  key: 'tenants',
  path: '/platform',
  label: '租户管理',
  icon: <BankOutlined />,
};

/**
 * Match the current pathname against nav entries. Library detail
 * (`/library/:id`) should highlight the Library entry, not fall through.
 */
function matchNavPath(pathname: string): { selectedKey: string; parentKey: string | null } {
  for (const group of NAV_GROUPS) {
    for (const entry of group.entries) {
      if (entry.path === APP_HOME && pathname === APP_HOME) {
        return { selectedKey: entry.key, parentKey: group.key };
      }
      if (entry.path !== APP_HOME && (pathname === entry.path || pathname.startsWith(`${entry.path}/`))) {
        return { selectedKey: entry.key, parentKey: group.key };
      }
    }
  }
  if (pathname === ADMIN_ENTRY.path || pathname.startsWith(`${ADMIN_ENTRY.path}/`)) {
    return { selectedKey: ADMIN_ENTRY.key, parentKey: 'admin' };
  }
  if (pathname === TENANT_ENTRY.path || pathname.startsWith(`${TENANT_ENTRY.path}/`)) {
    return { selectedKey: TENANT_ENTRY.key, parentKey: 'admin' };
  }
  return { selectedKey: '', parentKey: null };
}

function buildMenuItems(isAdmin: boolean, isSuperadmin: boolean): MenuProps['items'] {
  const items: NonNullable<MenuProps['items']> = [];
  NAV_GROUPS.forEach((group, index) => {
    // 设置组放的是**租户**配置（存储后端、Webhook），只有管理员能改。
    // 普通成员没有这一组——他们需要的东西都在「我的资料」里，从账号菜单进。
    if (group.key === 'settings' && !isAdmin) return;
    if (index > 0) {
      items.push({ type: 'divider' });
    }
    items.push({
      type: 'group',
      key: group.key,
      label: group.label,
      children: group.entries.map((entry) => ({
        key: entry.key,
        icon: entry.icon,
        label: entry.label,
      })),
    });
  });
  if (isAdmin) {
    items.push({ type: 'divider' });
    items.push({
      type: 'group',
      key: 'admin',
      label: '系统',
      children: [
        { key: ADMIN_ENTRY.key, icon: ADMIN_ENTRY.icon, label: ADMIN_ENTRY.label },
        // Only the platform administrator manages the tenants themselves.
        ...(isSuperadmin
          ? [{ key: TENANT_ENTRY.key, icon: TENANT_ENTRY.icon, label: TENANT_ENTRY.label }]
          : []),
      ],
    });
  }
  return items;
}

function findEntryByKey(key: string): { path: string; label: string } | null {
  for (const group of NAV_GROUPS) {
    for (const entry of group.entries) {
      if (entry.key === key) return { path: entry.path, label: entry.label };
    }
  }
  if (key === ADMIN_ENTRY.key) return { path: ADMIN_ENTRY.path, label: ADMIN_ENTRY.label };
  if (key === TENANT_ENTRY.key) return { path: TENANT_ENTRY.path, label: TENANT_ENTRY.label };
  return null;
}

/**
 * Build the breadcrumb trail for a pathname.
 *
 * The previous implementation split the path into segments and tried to map
 * each one back onto a nav entry, which produced raw path segments as
 * labels ("/organize/categories" rendered a crumb literally reading
 * "categories"). This walks the known routes instead and falls back to a
 * readable label for anything unknown.
 */
function buildBreadcrumb(pathname: string): { label: string; path: string }[] {
  const trail: { label: string; path: string }[] = [{ label: '首页', path: APP_HOME }];
  if (pathname === APP_HOME) return trail;
  if (!pathname.startsWith(`${APP_HOME}/`)) {
    trail.push({ label: '页面不存在', path: pathname });
    return trail;
  }

  const segments = pathname.slice(APP_HOME.length).split('/').filter(Boolean);
  const root = `${APP_HOME}/${segments[0]}`;

  // Asset detail is the only nested route: 资产库 / 资产详情.
  if (root === `${APP_HOME}/library` && segments.length > 1) {
    trail.push({ label: '资产库', path: `${APP_HOME}/library` });
    trail.push({ label: '资产详情', path: pathname });
    return trail;
  }

  // 我的资料搬到了独立的个人中心（/user/*），不再走这里。

  const entry = findEntryByKey(
    NAV_GROUPS.flatMap((g) => g.entries).find((e) => e.path === root)?.key ?? '',
  );
  if (entry) {
    trail.push({ label: entry.label, path: entry.path });
    return trail;
  }
  if (root === ADMIN_ENTRY.path) {
    trail.push({ label: ADMIN_ENTRY.label, path: ADMIN_ENTRY.path });
    return trail;
  }
  if (root === TENANT_ENTRY.path) {
    trail.push({ label: TENANT_ENTRY.label, path: TENANT_ENTRY.path });
    return trail;
  }

  // Unknown route (the 404 catch-all) — say so instead of echoing the path.
  trail.push({ label: '页面不存在', path: pathname });
  return trail;
}

export default function MainLayout(): JSX.Element {
  const navigate = useNavigate();
  const location = useLocation();
  const user = useAuthStore((s) => s.user);
  const logout = useAuthStore((s) => s.logout);
  const themeMode = useThemeStore((s) => s.mode);
  // A platform administrator is at least an administrator: they may manage
  // every tenant, so they may manage the users of every tenant. Hiding the
  // entry from them would leave the role with an API it cannot reach.
  const isAdmin = user?.role === 'admin' || user?.role === 'superadmin';
  // Only a platform administrator has a tenant to pick: everybody else
  // belongs to exactly one tenant and never chooses.
  const isSuperadmin = user?.role === 'superadmin';

  /**
   * 侧边栏收起的状态住在 store 里，不住在这里。
   *
   * 以前这里是自己的 `useState`：读者收起侧边栏，刷新一下页面，它又展开
   * 了——因为收起的这件事只活在那一次渲染里。而 `stores/appStore.ts` 早
   * 就把这个偏好写进 localStorage 了，只是**没有人读它**：写下来的东西
   * 没人看，等于没写。
   *
   * 现在读的就是那份写下来的东西，所以读者收起侧边栏，刷新一下，它还
   * 收着。
   */
  const storedCollapsed = useAppStore((s) => s.sidebarCollapsed);
  const setStoredCollapsed = useAppStore((s) => s.setSidebarCollapsed);

  /**
   * 窄窗口里侧边栏自己收起——那是**窗口**的事，不是读者的偏好。
   *
   * 所以它不写进 store：读者在宽窗口里特意收起侧边栏，然后不小心把
   * 窗口拖窄了一点，偏好就被覆盖了——下次在宽窗口里打开，它又展开了。
   * 窄屏的收起只活在这一次会话里。
   */
  const [narrow, setNarrow] = useState(false);
  const collapsed = narrow || storedCollapsed;
  // Every group starts open: the sidebar only holds seven entries, and
  // making the user click a group to discover "资产库" is pure friction.
  const [openKeys, setOpenKeys] = useState<string[]>(
    NAV_GROUPS.map((g) => g.key).concat(isAdmin ? ['admin'] : []),
  );

  const { selectedKey, parentKey } = useMemo(
    () => matchNavPath(location.pathname),
    [location.pathname],
  );

  const menuItems = useMemo(() => buildMenuItems(isAdmin, isSuperadmin), [isAdmin, isSuperadmin]);
  const breadcrumbItems = useMemo(
    () => buildBreadcrumb(location.pathname),
    [location.pathname],
  );

  // Keep the group that owns the active entry open, even if the user
  // collapsed every group by hand.
  useEffect(() => {
    if (!parentKey) return;
    setOpenKeys((prev) => (prev.includes(parentKey) ? prev : [...prev, parentKey]));
  }, [parentKey]);

  // A new route starts at the top of the page.
  useEffect(() => {
    window.scrollTo({ top: 0, behavior: 'auto' });
  }, [location.pathname]);

  const onMenuClick: MenuProps['onClick'] = ({ key }) => {
    const entry = findEntryByKey(key);
    if (entry) navigate(entry.path);
  };

  const onLogout = () => {
    logout();
    navigate('/login');
  };

  const onSearch = (value: string) => {
    const trimmed = value.trim();
    // An empty search is a cancelled search.
    //
    // The library page's own search box says it this way (`else
    // next.delete('q')`), and it is the same box the reader is looking at
    // when they clear it with the × and press Enter. Doing nothing here left
    // the reader on the old results with no word about it — the one side of
    // "is there a keyword" that had no answer.
    if (trimmed) navigate(`${APP_HOME}/library?q=${encodeURIComponent(trimmed)}`);
    else navigate(`${APP_HOME}/library`);
  };

  const displayName = user?.display_name || user?.username || '未登录';

  const userMenuItems: MenuProps['items'] = [
    {
      key: 'identity',
      icon: <UserOutlined />,
      label: displayName,
      disabled: true,
    },
    { type: 'divider' },
    // 个人工作区是**独立区域**（`/user/*`），不是工作区里的一页：它讲的是
    // 「我」，工作区讲的是「这个租户」。所以它离开 /app 的布局，落点是
    // 我的文件——那里才是真正的「我的东西」。
    {
      key: 'personal-workspace',
      icon: <ProfileOutlined />,
      label: '个人工作区',
      onClick: () => navigate('/user/files'),
    },
    // 偏好设置讲的是**租户**配置（存储后端、Webhook），只有管理员能改，
    // 所以只对管理员显示。个人相关的东西不在这页。
    ...(isAdmin
      ? [
          {
            key: 'settings',
            icon: <SettingOutlined />,
            label: '租户设置',
            onClick: () => navigate(`${APP_HOME}/settings`),
          },
        ]
      : []),
    // The MCP tokens belong to the account itself, so every account gets the
    // entry — it is the account's own credential to manage.
    {
      key: 'mcp',
      icon: <ApiOutlined />,
      label: 'MCP 接入',
      onClick: () => navigate('/user/mcp'),
    },
    // The user table is admin-only — offering the entry to a regular user
    // sent them to a route that bounced straight back to the dashboard.
    ...(isAdmin
      ? [
          {
            // A distinct key: the entry above already uses `profile`, and two
            // menu items sharing a key make AntD select both at once.
            key: 'users',
            icon: <TeamOutlined />,
            label: '用户管理',
            onClick: () => navigate(`${APP_HOME}/users`),
          },
        ]
      : []),
    { type: 'divider' },
    { key: 'logout', icon: <LogoutOutlined />, label: '退出登录', danger: true, onClick: onLogout },
  ];

  /**
   * 读者自己收起或展开——这是**偏好**，所以要写下来。
   */
  const toggleCollapsed = useCallback(() => {
    // Flip what the reader can actually see, not just the stored preference.
    // When the window had collapsed the sidebar, `storedCollapsed` was still
    // false — flipping it alone left `collapsed` true and the first click
    // appeared to do nothing.
    setStoredCollapsed(!collapsed);
    setNarrow(false);
  }, [collapsed, setStoredCollapsed]);

  return (
    <Layout style={{ minHeight: '100vh', background: tokens.color.bg }}>
      <Sider
        width={SIDEBAR_WIDTH}
        collapsedWidth={0}
        collapsible
        collapsed={collapsed}
        onCollapse={(next) => {
          // The sider collapses itself when the window narrows. That is the
          // window's doing, so it must not overwrite what the reader chose.
          setNarrow(next);
        }}
        onBreakpoint={(broken) => setNarrow(broken)}
        breakpoint="lg"
        theme={themeMode}
        trigger={null}
        style={{
          background: tokens.color.bgAlt,
          borderRight: `1px solid ${tokens.color.border}`,
          overflow: 'auto',
          height: '100vh',
          position: 'sticky',
          top: 0,
          alignSelf: 'flex-start',
          zIndex: 20,
        }}
      >
        <div
          style={{
            minHeight: TOPBAR_HEIGHT,
            display: 'flex',
            flexDirection: 'column',
            gap: tokens.space[2],
            padding: `${tokens.space[2]}px ${tokens.space[4]}px ${tokens.space[3]}px`,
            borderBottom: `1px solid ${tokens.color.border}`,
            color: tokens.color.text,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', minHeight: 32 }}>
            <span style={{ marginRight: tokens.space[3], display: 'inline-flex' }}>
              <ProductLogo size={28} />
            </span>
            <div style={{ display: 'flex', flexDirection: 'column', lineHeight: 1.2 }}>
              <span style={{ fontSize: 14, fontWeight: tokens.fontWeight.semibold }}>DAM</span>
              <span style={{ fontSize: 11, color: tokens.color.textMuted }}>数字资产平台</span>
            </div>
          </div>
          {/* The tenant picker lives here, not in the top bar: the bar has to
              hold the breadcrumb, the search and the account menu as well,
              and in a narrow window it cannot hold all of them. The sider's
              width is fixed, so this one always fits. */}
          {isSuperadmin && <TenantSelect />}
        </div>
        <Menu
          mode="inline"
          theme={themeMode}
          items={menuItems}
          selectedKeys={selectedKey ? [selectedKey] : []}
          openKeys={openKeys}
          onOpenChange={(keys) => setOpenKeys(keys as string[])}
          onClick={onMenuClick}
          style={{
            background: 'transparent',
            borderInlineEnd: 0,
            paddingTop: tokens.space[2],
            paddingBottom: tokens.space[5],
          }}
        />
      </Sider>
      <Layout style={{ background: tokens.color.bg, minWidth: 0 }}>
        <Header
          style={{
            height: TOPBAR_HEIGHT,
            lineHeight: `${TOPBAR_HEIGHT}px`,
            padding: `0 ${tokens.space[5]}px`,
            background: tokens.color.panel,
            borderBottom: `1px solid ${tokens.color.border}`,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: tokens.space[4],
            position: 'sticky',
            top: 0,
            zIndex: 10,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: tokens.space[3], minWidth: 0 }}>
            <Button
              type="text"
              aria-label={collapsed ? '展开侧边栏' : '收起侧边栏'}
              aria-expanded={!collapsed}
              icon={collapsed ? <MenuUnfoldOutlined /> : <MenuFoldOutlined />}
              onClick={toggleCollapsed}
            />
            {/* The sider is zero-width when collapsed, so its picker is gone.
                Keep the one control that unblocks writes in the top bar. */}
            {collapsed && isSuperadmin ? (
              <div style={{ width: 180, flexShrink: 0 }}>
                <TenantSelect compact />
              </div>
            ) : null}
            <Breadcrumb
              items={breadcrumbItems.map((item, index) => {
                const isLast = index === breadcrumbItems.length - 1;
                return {
                  key: `${index}-${item.path}`,
                  title: isLast ? (
                    <Text style={{ color: tokens.color.text }}>{item.label}</Text>
                  ) : (
                    // A router <Link>, not an <a href>: the old markup
                    // triggered a full document reload on every crumb
                    // click, throwing away the in-memory session state.
                    <Link to={item.path} style={{ color: tokens.color.textMuted }}>
                      {item.label}
                    </Link>
                  ),
                };
              })}
              style={{ lineHeight: `${TOPBAR_HEIGHT}px`, minWidth: 0, overflow: 'hidden', whiteSpace: 'nowrap' }}
            />
          </div>
          {/* The right-hand side of the bar is allowed to shrink. In a narrow
              window the search box, the account name and the breadcrumb do
              not fit side by side, and a bar that does not fit makes the
              whole page scroll sideways — which is how a long account name
              ended up broken across two lines. The search gives up its width
              first and the account name truncates; the bar never widens the
              page. */}
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: tokens.space[4],
              minWidth: 0,
              flex: '0 1 auto',
              overflow: 'hidden',
            }}
          >
            <ThemeToggle />
            <Input.Search
              placeholder="搜索资产、标签…"
              allowClear
              enterButton={false}
              onSearch={onSearch}
              style={{
                width: 240,
                minWidth: 0,
                flexShrink: 1,
                background: tokens.color.bgAlt,
                borderColor: tokens.color.border,
              }}
            />
            <Dropdown menu={{ items: userMenuItems }} placement="bottomRight">
              <Space style={{ cursor: 'pointer', minWidth: 0 }}>
                <ProductLogo size={24} />
                <span
                  style={{
                    color: tokens.color.text,
                    whiteSpace: 'nowrap',
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    minWidth: 0,
                    maxWidth: 140,
                  }}
                >
                  {displayName}
                </span>
              </Space>
            </Dropdown>
          </div>
        </Header>
        <Content
          className="dam-content"
          style={{
            margin: tokens.space[5],
            padding: tokens.space[5],
            background: tokens.color.panel,
            borderRadius: tokens.radius.lg,
            border: `1px solid ${tokens.color.border}`,
            maxWidth: tokens.layout.contentMaxWidth,
            width: '100%',
            marginInline: 'auto',
            minHeight: `calc(100vh - ${TOPBAR_HEIGHT}px - ${tokens.space[5] * 2}px)`,
          }}
        >
          <Outlet />
        </Content>
      </Layout>
    </Layout>
  );
}
