/**
 * 个人工作区（`/user/*`）。
 *
 * ## 它和工作区是什么关系
 *
 * 同一个产品、同样的外壳、同样的操作手感，区别只有范围：
 *
 *   工作区（`/app`）  —— 这个**租户**的资产：库、任务、分类、审计、成员
 *   个人工作区（`/user`）—— 这个**人**的东西：我的文件、我的凭据、我的空间
 *
 * 所以它复用 `WorkspaceShell`，而不是自己搭一个简化版。之前那一版自己写了
 * 外壳，结果两侧的头部高度、留白、账号菜单都不一致，走过去像换了个产品。
 *
 * ## 为什么成员默认进这里
 *
 * 个人库是他真正拥有、也只有他能看到的东西。把他丢进一个「公司库为空」的
 * 工作区，等于让他以为自己什么都没有。
 *
 * ## 导航
 *
 *   /user/files        我的文件（默认落点）
 *   /user/profile      资料
 *   /user/security     安全
 *   /user/storage      我的空间（配额）
 *   /user/api-keys     API Key
 *   /user/mcp          MCP 令牌
 *   /user/workflows    工作流
 *   /user/plaza        工作流广场（租户里公开的工作流）
 *   /user/preferences  偏好
 */

import { useMemo } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import {
  ApiOutlined,
  AppstoreOutlined,
  CodeOutlined,
  DatabaseOutlined,
  GlobalOutlined,
  KeyOutlined,
  LockOutlined,
  SettingOutlined,
  UserOutlined,
} from '@ant-design/icons';
import { useAuthStore } from '@/stores/authStore';
import { useTenantStore } from '@/stores/tenantStore';
import WorkspaceShell, { type ShellNavGroup } from '@/components/layout/WorkspaceShell';
import ProfileOverview from './user/Overview';
import ProfileFiles from './user/Files';
import ProfileSecurity from './user/Security';
import ProfileStorage from './user/Storage';
import ProfileApiKeys from './user/ApiKeys';
import ProfileMcp from './user/Mcp';
import ProfileWorkflows from './user/Workflows';
import WorkflowPlaza from './user/WorkflowPlaza';
import ProfilePreferences from './user/Preferences';

/** 个人工作区自己的根路径。 */
export const USER_HOME = '/user';

/**
 * 导航分组。
 *
 * 分组的名字照抄工作区的心智：「内容」是我产出的东西，「账号」是我这个人，
 * 「设置」是界面与凭据。一个人找东西时先想到的是这三类，不是七个平铺项。
 */
const USER_GROUPS: ShellNavGroup[] = [
  {
    key: 'content',
    label: '内容',
    entries: [
      { key: 'files', path: `${USER_HOME}/files`, label: '我的文件', icon: <AppstoreOutlined /> },
      { key: 'workflows', path: `${USER_HOME}/workflows`, label: '我的工作流', icon: <CodeOutlined /> },
      { key: 'plaza', path: `${USER_HOME}/plaza`, label: '工作流广场', icon: <GlobalOutlined /> },
      { key: 'storage', path: `${USER_HOME}/storage`, label: '我的空间', icon: <DatabaseOutlined /> },
    ],
  },
  {
    key: 'account',
    label: '账号',
    entries: [
      { key: 'profile', path: `${USER_HOME}/profile`, label: '资料', icon: <UserOutlined /> },
      { key: 'security', path: `${USER_HOME}/security`, label: '安全', icon: <LockOutlined /> },
      { key: 'api-keys', path: `${USER_HOME}/api-keys`, label: 'API Key', icon: <KeyOutlined /> },
      { key: 'mcp', path: `${USER_HOME}/mcp`, label: 'MCP 令牌', icon: <ApiOutlined /> },
    ],
  },
  {
    key: 'settings',
    label: '设置',
    entries: [
      {
        key: 'preferences',
        path: `${USER_HOME}/preferences`,
        label: '偏好',
        icon: <SettingOutlined />,
      },
    ],
  },
];

/** 路径 → 页面。`/user/files` 是落点。 */
const PAGES: Record<string, JSX.Element> = {
  [`${USER_HOME}/files`]: <ProfileFiles />,
  [`${USER_HOME}/workflows`]: <ProfileWorkflows />,
  [`${USER_HOME}/plaza`]: <WorkflowPlaza />,
  [`${USER_HOME}/storage`]: <ProfileStorage />,
  [`${USER_HOME}/profile`]: <ProfileOverview />,
  [`${USER_HOME}/security`]: <ProfileSecurity />,
  [`${USER_HOME}/api-keys`]: <ProfileApiKeys />,
  [`${USER_HOME}/mcp`]: <ProfileMcp />,
  [`${USER_HOME}/preferences`]: <ProfilePreferences />,
};

export default function UserProfile(): JSX.Element {
  const location = useLocation();
  const navigate = useNavigate();
  const user = useAuthStore((s) => s.user);
  const tenantId = useTenantStore((s) => s.tenantId);
  const tenants = useTenantStore((s) => s.tenants);

  const tenantName = tenants.find((tenant) => tenant.id === tenantId)?.name;

  const page = useMemo(() => {
    const key = Object.keys(PAGES).find(
      (path) => location.pathname === path || location.pathname.startsWith(`${path}/`),
    );
    return key ? PAGES[key] : PAGES[`${USER_HOME}/files`];
  }, [location.pathname]);

  return (
    <WorkspaceShell
      scopeLabel={tenantName ? `个人 · ${tenantName}` : '个人工作区'}
      groups={USER_GROUPS}
      // 搜索落在自己的文件里：这个范围的「资产」就是我的文件。
      onSearch={(keyword) => {
        const suffix = keyword ? `?q=${encodeURIComponent(keyword)}` : '';
        navigate(`${USER_HOME}/files${suffix}`);
      }}
      homePath={`${USER_HOME}/files`}
      homeLabel="个人"
      breadcrumbRoot={
        user?.username ? { label: user.username, path: `${USER_HOME}/profile` } : undefined
      }
    >
      {page}
    </WorkspaceShell>
  );
}
