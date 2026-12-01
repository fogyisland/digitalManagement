/**
 * Platform — the platform console.
 *
 * One layer above the tenants. It answers two questions and nothing else:
 * how many tenants the platform has and what they are called, and what an
 * account standing here may hand to an AI client.
 *
 * The console has no tenant of its own — a session that came through the
 * platform door is not narrowed to one — so there is no tenant picker here.
 *
 * Layout: a fixed left sidebar and the section on the right, the same shape
 * as the tenant workspace. The tabs it used to have put every section on one
 * row, which worked for seven items and hid the structure — the console is a
 * *layer*, and a sidebar says so.
 */
import { useEffect, useState } from 'react';
import { Button, Layout, Menu, Typography, type MenuProps } from 'antd';
import {
  ApartmentOutlined,
  DashboardOutlined,
  ExportOutlined,
  FileTextOutlined,
  GlobalOutlined,
  LineChartOutlined,
  LogoutOutlined,
  MenuFoldOutlined,
  MenuUnfoldOutlined,
  SafetyCertificateOutlined,
  TeamOutlined,
} from '@ant-design/icons';
import { useNavigate } from 'react-router-dom';
import { useAuthStore } from '@/stores/authStore';
import { useAppStore } from '@/stores/appStore';
import { useTenantStore } from '@/stores/tenantStore';
import { useThemeStore } from '@/stores/themeStore';
import { ProductLogo, ThemeToggle } from '@/components/ui';
import { tokens } from '@/theme/tokens';
import Tenants from './Tenants';
import Mcp from './Mcp';
import Overview from './platform/Overview';
import Accounts from './platform/Accounts';
import Audit from './platform/Audit';
import Requests from './platform/Requests';
import Settings from './platform/Settings';

const { Sider, Header, Content } = Layout;
const { Text } = Typography;

const SIDEBAR_WIDTH = tokens.layout.sidebarWidth;

interface PlatformSection {
  key: string;
  label: string;
  icon: React.ReactNode;
  element: React.ReactNode;
}

const SECTIONS: PlatformSection[] = [
  { key: 'overview', label: '总览', icon: <DashboardOutlined />, element: <Overview /> },
  { key: 'tenants', label: '租户', icon: <ApartmentOutlined />, element: <Tenants /> },
  { key: 'accounts', label: '账号', icon: <TeamOutlined />, element: <Accounts /> },
  { key: 'audit', label: '审计', icon: <FileTextOutlined />, element: <Audit /> },
  { key: 'requests', label: '调用日志', icon: <LineChartOutlined />, element: <Requests /> },
  { key: 'mcp', label: 'MCP 令牌', icon: <SafetyCertificateOutlined />, element: <Mcp /> },
  { key: 'settings', label: '设置', icon: <GlobalOutlined />, element: <Settings /> },
];

export default function Platform(): JSX.Element {
  const navigate = useNavigate();
  const user = useAuthStore((s) => s.user);
  const logout = useAuthStore((s) => s.logout);
  const themeMode = useThemeStore((s) => s.mode);
  const [section, setSection] = useState('overview');

  /**
   * The collapsed state is a preference, shared with the tenant workspace:
   * a reader who collapsed one sidebar expects the other one collapsed too.
   */
  const storedCollapsed = useAppStore((s) => s.sidebarCollapsed);
  const setStoredCollapsed = useAppStore((s) => s.setSidebarCollapsed);
  const [narrow, setNarrow] = useState(false);
  const collapsed = narrow || storedCollapsed;

  useEffect(() => {
    // The platform layer sits above the tenants. A session that arrived
    // through the platform door must not carry a tenant selection with it,
    // or every request it makes would be narrowed to a single tenant.
    useTenantStore.getState().setTenantId(null);
  }, []);

  const onLogout = (): void => {
    logout();
    navigate('/platform/login', { replace: true });
  };

  const menuItems: MenuProps['items'] = SECTIONS.map((entry) => ({
    key: entry.key,
    icon: entry.icon,
    label: entry.label,
  }));

  const active = SECTIONS.find((entry) => entry.key === section) ?? SECTIONS[0];

  return (
    <Layout style={{ minHeight: '100vh', background: tokens.color.bg }}>
      <Sider
        width={SIDEBAR_WIDTH}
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
              平台管理
            </span>
            <Text style={{ color: tokens.color.textMuted, fontSize: tokens.fontSize.xs }}>
              全部租户
            </Text>
          </div>
        </div>

        <Menu
          mode="inline"
          theme={themeMode}
          selectedKeys={[section]}
          items={menuItems}
          onClick={({ key }) => setSection(key)}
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
          <Button
            type="text"
            icon={collapsed ? <MenuUnfoldOutlined /> : <MenuFoldOutlined />}
            onClick={() => setStoredCollapsed(!collapsed)}
            aria-label={collapsed ? '展开菜单' : '收起菜单'}
          />
          <Text style={{ color: tokens.color.text, fontWeight: tokens.fontWeight.semibold }}>
            {active.label}
          </Text>
          <div style={{ flex: 1 }} />
          <ThemeToggle />
          <Text style={{ color: tokens.color.textMuted, fontSize: tokens.fontSize.sm }}>
            {user?.display_name || user?.username || '未登录'}
          </Text>
          <Button
            icon={<ExportOutlined />}
            onClick={() => navigate('/app')}
            title="进入某个租户的资产库"
          >
            进入资产库
          </Button>
          <Button icon={<LogoutOutlined />} onClick={onLogout}>
            退出
          </Button>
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
