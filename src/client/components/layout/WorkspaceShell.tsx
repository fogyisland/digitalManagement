/**
 * 工作区外壳：左侧导航 + 顶部栏 + 内容容器。
 *
 * ## 为什么抽出来
 *
 * 个人工作区（`/user/*`）和工作区（`/app/*`）是**同一个东西的两个范围**：
 * 一个装「这个租户的资产」，一个装「我自己的东西」。它们该长得一样——同样
 * 的侧边栏宽度、同样的顶部栏、同样的搜索与账号菜单、同样的内容留白。
 *
 * 之前个人中心自己写了一份简化外壳，结果两边的间距、头部高度、账号菜单都
 * 不一样，从工作区走过去像是换了一个产品。把外壳抽出来之后，差别只剩
 * 「哪一组导航」这一件事，而那正是它们真正不同的地方。
 *
 * ## 它管什么，不管什么
 *
 *   - 管：布局、侧边栏折叠（与工作区共用偏好）、顶部栏、账号菜单、面包屑；
 *   - 不管：导航项——由调用方传入，因为「有哪些页」是范围的知识。
 */

import { useEffect, useMemo, useState, type ReactNode } from 'react';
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
  LogoutOutlined,
  MenuFoldOutlined,
  MenuUnfoldOutlined,
  ProfileOutlined,
  SearchOutlined,
  SettingOutlined,
  UserOutlined,
} from '@ant-design/icons';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { useAuthStore } from '@/stores/authStore';
import { useAppStore } from '@/stores/appStore';
import { useThemeStore } from '@/stores/themeStore';
import { ProductLogo, ThemeToggle } from '@/components/ui';
import { tokens } from '@/theme/tokens';

const { Sider, Header, Content } = Layout;
const { Text } = Typography;

const SIDEBAR_WIDTH = tokens.layout.sidebarWidth;
const TOPBAR_HEIGHT = tokens.layout.topbarHeight;

export interface ShellNavEntry {
  key: string;
  path: string;
  label: string;
  icon: ReactNode;
}

export interface ShellNavGroup {
  key: string;
  label: string;
  entries: ShellNavEntry[];
}

export interface WorkspaceShellProps {
  /** 侧边栏顶部：产品名下面的那一行（「数字资产平台」/「我的账号与凭据」）。 */
  scopeLabel: string;
  /** 导航分组。 */
  groups: ShellNavGroup[];
  /** 额外的导航项（管理员专属入口等），渲染在最后。 */
  extraEntries?: ShellNavEntry[];
  /** extraEntries 的分组标题。 */
  extraGroupLabel?: string;
  /** 选中项与面包屑的依据：当前路径。 */
  children: ReactNode;
  /** 顶部栏左侧可放一个租户选择器（工作区需要，个人区不需要）。 */
  headerExtra?: ReactNode;
  /** 面包屑前缀（「首页」指向哪里）。 */
  homePath: string;
  homeLabel?: string;
  /** 搜索框的落点。不传就不显示搜索框。 */
  onSearch?: (keyword: string) => void;
  /** 当前范围里的额外面包屑段。 */
  breadcrumbRoot?: { label: string; path: string };
}

/**
 * Match the current path to the nav entry that owns it.
 *
 * A nested route (`/app/library/:id`) should highlight `资产库`, not fall
 * through to "no selection".
 */
function matchEntry(
  groups: ShellNavGroup[],
  extraEntries: ShellNavEntry[],
  pathname: string,
): { entry: ShellNavEntry | null; group: ShellNavGroup | null } {
  for (const group of groups) {
    for (const entry of group.entries) {
      if (pathname === entry.path || pathname.startsWith(`${entry.path}/`)) {
        return { entry, group };
      }
    }
  }
  for (const entry of extraEntries) {
    if (pathname === entry.path || pathname.startsWith(`${entry.path}/`)) {
      return { entry, group: null };
    }
  }
  return { entry: null, group: null };
}

export default function WorkspaceShell({
  scopeLabel,
  groups,
  extraEntries = [],
  extraGroupLabel,
  children,
  headerExtra,
  homePath,
  homeLabel = '首页',
  onSearch,
  breadcrumbRoot,
}: WorkspaceShellProps): JSX.Element {
  const navigate = useNavigate();
  const location = useLocation();
  const user = useAuthStore((s) => s.user);
  const logout = useAuthStore((s) => s.logout);
  const themeMode = useThemeStore((s) => s.mode);

  const isAdmin = user?.role === 'admin' || user?.role === 'superadmin';

  /**
   * The collapsed state is a preference shared by both scopes: a reader who
   * collapsed one sidebar expects the other one collapsed too.
   */
  const storedCollapsed = useAppStore((s) => s.sidebarCollapsed);
  const setStoredCollapsed = useAppStore((s) => s.setSidebarCollapsed);
  const [narrow, setNarrow] = useState(false);
  const collapsed = narrow || storedCollapsed;

  const [openKeys, setOpenKeys] = useState<string[]>(groups.map((g) => g.key));

  const { entry: activeEntry, group: activeGroup } = useMemo(
    () => matchEntry(groups, extraEntries, location.pathname),
    [groups, extraEntries, location.pathname],
  );

  const menuItems = useMemo<MenuProps['items']>(() => {
    const items: NonNullable<MenuProps['items']> = [];
    groups.forEach((group, index) => {
      if (index > 0) items.push({ type: 'divider' });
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
    if (extraEntries.length > 0) {
      items.push({ type: 'divider' });
      items.push({
        type: 'group',
        key: 'extra',
        label: extraGroupLabel ?? '系统',
        children: extraEntries.map((entry) => ({
          key: entry.key,
          icon: entry.icon,
          label: entry.label,
        })),
      });
    }
    return items;
  }, [groups, extraEntries, extraGroupLabel]);

  const onMenuClick: MenuProps['onClick'] = ({ key }) => {
    const all = [...groups.flatMap((g) => g.entries), ...extraEntries];
    const target = all.find((candidate) => candidate.key === key);
    if (target) navigate(target.path);
  };

  // Keep the group that owns the active entry open.
  useEffect(() => {
    if (!activeGroup) return;
    setOpenKeys((prev) => (prev.includes(activeGroup.key) ? prev : [...prev, activeGroup.key]));
  }, [activeGroup]);

  useEffect(() => {
    window.scrollTo({ top: 0, behavior: 'auto' });
  }, [location.pathname]);

  const toggleCollapsed = (): void => setStoredCollapsed(!collapsed);

  const onLogout = (): void => {
    logout();
    navigate('/login');
  };

  const displayName = user?.display_name || user?.username || '未登录';

  const userMenuItems: MenuProps['items'] = [
    { key: 'identity', icon: <UserOutlined />, label: displayName, disabled: true },
    { type: 'divider' },
    // 个人工作区：每个人的第一入口。租户管理员也是用户，所以不分角色。
    {
      key: 'profile',
      icon: <ProfileOutlined />,
      label: '个人工作区',
      onClick: () => navigate('/user/files'),
    },
    // 工作区：租户级的东西。没有租户身份的平台管理员也有它——他要进某个
    // 租户去配置，只是进去之后先要选一个租户。
    {
      key: 'workspace',
      icon: <SettingOutlined />,
      label: '工作区',
      onClick: () => navigate('/app'),
    },
    ...(isAdmin
      ? [
          {
            key: 'settings',
            icon: <SettingOutlined />,
            label: '租户设置',
            onClick: () => navigate('/app/settings'),
          },
        ]
      : []),
    {
      key: 'mcp',
      icon: <ApiOutlined />,
      label: 'MCP 接入',
      onClick: () => navigate('/user/mcp'),
    },
    { type: 'divider' },
    { key: 'logout', icon: <LogoutOutlined />, label: '退出登录', danger: true, onClick: onLogout },
  ];

  const breadcrumbItems = useMemo(() => {
    const trail: { label: string; path: string }[] = [
      { label: homeLabel, path: homePath },
    ];
    if (location.pathname === homePath) return trail;
    if (breadcrumbRoot && breadcrumbRoot.path !== homePath) {
      trail.push(breadcrumbRoot);
    }
    if (activeEntry) {
      trail.push({ label: activeEntry.label, path: activeEntry.path });
    } else if (location.pathname !== homePath) {
      trail.push({ label: '页面不存在', path: location.pathname });
    }
    return trail;
  }, [homePath, homeLabel, breadcrumbRoot, activeEntry, location.pathname]);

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
            <div style={{ display: 'flex', flexDirection: 'column', lineHeight: 1.2, minWidth: 0 }}>
              <span style={{ fontSize: 14, fontWeight: tokens.fontWeight.semibold }}>DAM</span>
              <span
                style={{
                  fontSize: 11,
                  color: tokens.color.textMuted,
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                  whiteSpace: 'nowrap',
                }}
              >
                {scopeLabel}
              </span>
            </div>
          </div>
          {headerExtra}
        </div>
        <Menu
          mode="inline"
          theme={themeMode}
          items={menuItems}
          selectedKeys={activeEntry ? [activeEntry.key] : []}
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
            <Breadcrumb
              items={breadcrumbItems.map((item, index) => {
                const isLast = index === breadcrumbItems.length - 1;
                return {
                  key: `${index}-${item.path}`,
                  title: isLast ? (
                    <Text style={{ color: tokens.color.text }}>{item.label}</Text>
                  ) : (
                    <Link to={item.path} style={{ color: tokens.color.textMuted }}>
                      {item.label}
                    </Link>
                  ),
                };
              })}
              style={{
                lineHeight: `${TOPBAR_HEIGHT}px`,
                minWidth: 0,
                overflow: 'hidden',
                whiteSpace: 'nowrap',
              }}
            />
          </div>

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
            {onSearch ? (
              <Input.Search
                placeholder="搜索资产、标签…"
                allowClear
                enterButton={false}
                prefix={<SearchOutlined />}
                onSearch={onSearch}
                style={{
                  width: 240,
                  minWidth: 0,
                  flexShrink: 1,
                  background: tokens.color.bgAlt,
                  borderColor: tokens.color.border,
                }}
              />
            ) : null}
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
          {children}
        </Content>
      </Layout>
    </Layout>
  );
}
