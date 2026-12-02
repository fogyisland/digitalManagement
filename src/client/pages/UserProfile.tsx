/**
 * 个人中心（`/user/profile`）。
 *
 * ## 为什么它不在工作区里
 *
 * 工作区（`/app/*`）回答的是「这个租户的资产」：资产库、任务、分类、审计。
 * 个人中心回答的是「我」：我的账号、我的配额、我的凭据、我的工作流。
 *
 * 这两件事的**读者相同，但所属不同**。把个人内容塞进工作区的侧边栏，会让
 * 「我的 API Key」和「租户的 API Key 列表」看起来是同一层的两件事，而它们
 * 一个是我的、一个是我们所有人的。分开之后，位置本身就说明了归属。
 *
 * ## 为什么是子导航
 *
 * 个人设定包含的东西很多：资料、安全、存储用量、API Key、MCP 令牌、工作流、
 * 界面偏好。全部摊在一页上会变成一条很长的滚动条，谁也不记得东西在哪。
 * 这里按**领域**分成几页，左边是领域，右边是内容——和平台控制台一样的壳，
 * 因为读者已经在那边见过这个形状了。
 *
 * ## 路由约定
 *
 *   /user/profile      资料（默认）
 *   /user/security     安全（密码、会话）
 *   /user/storage      我的空间（配额与内容）
 *   /user/api-keys     我的 API Key
 *   /user/mcp          我的 MCP 令牌
 *   /user/workflows    我的工作流库
 *   /user/preferences  界面偏好
 */

import { useEffect, useMemo, useState } from 'react';
import { Layout, Menu, Typography, type MenuProps } from 'antd';
import {
  ApiOutlined,
  ArrowLeftOutlined,
  CodeOutlined,
  DatabaseOutlined,
  FolderOpenOutlined,
  KeyOutlined,
  LockOutlined,
  SettingOutlined,
  UserOutlined,
} from '@ant-design/icons';
import { useLocation, useNavigate } from 'react-router-dom';
import { useTenantStore } from '@/stores/tenantStore';
import { useThemeStore } from '@/stores/themeStore';
import { useAppStore } from '@/stores/appStore';
import { ProductLogo, ThemeToggle } from '@/components/ui';
import { tokens } from '@/theme/tokens';
import ProfileOverview from './user/Overview';
import ProfileFiles from './user/Files';
import ProfileSecurity from './user/Security';
import ProfileStorage from './user/Storage';
import ProfileApiKeys from './user/ApiKeys';
import ProfileMcp from './user/Mcp';
import ProfileWorkflows from './user/Workflows';
import ProfilePreferences from './user/Preferences';

const { Sider, Header, Content } = Layout;
const { Text } = Typography;

/** 个人中心自己的根路径。 */
export const USER_HOME = '/user';

interface UserSection {
  key: string;
  path: string;
  label: string;
  icon: React.ReactNode;
  element: React.ReactNode;
}

const SECTIONS: UserSection[] = [
  {
    key: 'profile',
    path: `${USER_HOME}/profile`,
    label: '资料',
    icon: <UserOutlined />,
    element: <ProfileOverview />,
  },
  {
    key: 'files',
    path: `${USER_HOME}/files`,
    label: '我的文件',
    icon: <FolderOpenOutlined />,
    element: <ProfileFiles />,
  },
  {
    key: 'security',
    path: `${USER_HOME}/security`,
    label: '安全',
    icon: <LockOutlined />,
    element: <ProfileSecurity />,
  },
  {
    key: 'storage',
    path: `${USER_HOME}/storage`,
    label: '我的空间',
    icon: <DatabaseOutlined />,
    element: <ProfileStorage />,
  },
  {
    key: 'api-keys',
    path: `${USER_HOME}/api-keys`,
    label: 'API Key',
    icon: <KeyOutlined />,
    element: <ProfileApiKeys />,
  },
  {
    key: 'mcp',
    path: `${USER_HOME}/mcp`,
    label: 'MCP 令牌',
    icon: <ApiOutlined />,
    element: <ProfileMcp />,
  },
  {
    key: 'workflows',
    path: `${USER_HOME}/workflows`,
    label: '工作流',
    icon: <CodeOutlined />,
    element: <ProfileWorkflows />,
  },
  {
    key: 'preferences',
    path: `${USER_HOME}/preferences`,
    label: '偏好',
    icon: <SettingOutlined />,
    element: <ProfilePreferences />,
  },
];

/** Which section the current URL names. */
function sectionForPath(pathname: string): UserSection {
  const match = SECTIONS.find(
    (entry) => pathname === entry.path || pathname.startsWith(`${entry.path}/`),
  );
  return match ?? SECTIONS[0];
}

export default function UserProfile(): JSX.Element {
  const navigate = useNavigate();
  const location = useLocation();
  const themeMode = useThemeStore((s) => s.mode);
  const active = useMemo(() => sectionForPath(location.pathname), [location.pathname]);

  /**
   * The collapsed state is shared with the workspace on purpose: a reader who
   * collapsed one sidebar expects the other one collapsed too. Two separate
   * preferences would mean the layout jumps every time they switch between
   * "my stuff" and "the tenant's stuff".
   */
  const storedCollapsed = useAppStore((s) => s.sidebarCollapsed);
  const setStoredCollapsed = useAppStore((s) => s.setSidebarCollapsed);
  const [narrow, setNarrow] = useState(false);
  const collapsed = narrow || storedCollapsed;

  // The workspace's tenant choice does not apply here: everything on these
  // pages belongs to one person, and `X-Tenant` would only narrow requests
  // that are already scoped by the token. Leaving the selection alone is
  // safer than clearing it — the reader comes back to the workspace after.
  const tenantId = useTenantStore((s) => s.tenantId);

  useEffect(() => {
    window.scrollTo({ top: 0, behavior: 'auto' });
  }, [location.pathname]);

  const menuItems: MenuProps['items'] = SECTIONS.map((entry) => ({
    key: entry.key,
    icon: entry.icon,
    label: entry.label,
  }));

  const onMenuClick: MenuProps['onClick'] = ({ key }) => {
    const entry = SECTIONS.find((candidate) => candidate.key === key);
    if (entry) navigate(entry.path);
  };

  return (
    <Layout style={{ minHeight: '100vh', background: tokens.color.bg }}>
      <Sider
        width={tokens.layout.sidebarWidth}
        collapsedWidth={0}
        collapsible
        collapsed={collapsed}
        onCollapse={(next) => setNarrow(next)}
        onBreakpoint={(broken) => setNarrow(broken)}
        breakpoint="lg"
        theme={themeMode}
        trigger={null}
        style={{
          background: tokens.color.bgAlt,
          borderRight: `1px solid ${tokens.color.border}`,
          position: 'sticky',
          top: 0,
          height: '100vh',
          overflow: 'auto',
        }}
      >
        <div
          style={{
            padding: `${tokens.space[4]} ${tokens.space[4]}`,
            borderBottom: `1px solid ${tokens.color.border}`,
            display: 'flex',
            alignItems: 'center',
            gap: tokens.space[3],
          }}
        >
          <ProductLogo size={30} />
          <div style={{ display: 'flex', flexDirection: 'column', lineHeight: 1.2, minWidth: 0 }}>
            <span style={{ fontWeight: tokens.fontWeight.semibold, color: tokens.color.text }}>
              个人中心
            </span>
            <Text style={{ color: tokens.color.textMuted, fontSize: tokens.fontSize.xs }}>
              {tenantId ? `租户 ${tenantId}` : '我的账号与凭据'}
            </Text>
          </div>
        </div>

        <Menu
          mode="inline"
          theme={themeMode}
          selectedKeys={[active.key]}
          items={menuItems}
          onClick={onMenuClick}
          style={{ background: 'transparent', borderInlineEnd: 'none', paddingTop: tokens.space[3] }}
        />
      </Sider>

      <Layout style={{ background: tokens.color.bg }}>
        <Header
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: tokens.space[3],
            padding: `0 ${tokens.space[5]}`,
            height: tokens.layout.topbarHeight,
            lineHeight: 'normal',
            background: tokens.color.bgAlt,
            borderBottom: `1px solid ${tokens.color.border}`,
            position: 'sticky',
            top: 0,
            zIndex: 10,
          }}
        >
          <Text style={{ color: tokens.color.text, fontWeight: tokens.fontWeight.semibold }}>
            {active.label}
          </Text>
          <div style={{ flex: 1 }} />
          <ThemeToggle />
          {/* The way back to the workspace. A reader arrives here from the
              account menu, and the menu does not say how to return. */}
          <a
            href="/app"
            onClick={(event) => {
              event.preventDefault();
              navigate('/app');
            }}
            style={{
              color: tokens.color.textMuted,
              fontSize: tokens.fontSize.sm,
              display: 'inline-flex',
              alignItems: 'center',
              gap: 4,
            }}
          >
            <ArrowLeftOutlined />
            返回工作区
          </a>
        </Header>

        <Content style={{ padding: tokens.space[5] }}>
          <div style={{ maxWidth: tokens.layout.contentMaxWidth, margin: '0 auto', width: '100%' }}>
            {active.element}
          </div>
        </Content>
      </Layout>
    </Layout>
  );
}
