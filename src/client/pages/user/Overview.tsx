/**
 * 个人中心 · 资料
 *
 * 只回答「我是谁」：账号、角色、加入时间、当前租户。用多少空间、有哪些
 * 凭据都在各自的页里——这一页不该变成总目录。
 */

import { Space, Typography } from 'antd';
import { UserOutlined } from '@ant-design/icons';
import { PageHeader, Pill, StateBlock } from '@/components/ui';
import { useAuthStore } from '@/stores/authStore';
import { useTenantStore } from '@/stores/tenantStore';
import { tokens } from '@/theme/tokens';
import { useProfile } from './profileStore';
import { Field, Note, roleTone } from './bits';

const { Text } = Typography;

export default function ProfileOverview(): JSX.Element {
  const session = useAuthStore((s) => s.user);
  const tenantId = useTenantStore((s) => s.tenantId);
  const tenants = useTenantStore((s) => s.tenants);
  const { data: profile, error, loading, reload } = useProfile();

  // The session already carries the account, so the page renders before the
  // extra numbers arrive — a blank page on a slow connection reads as broken.
  const account = profile ?? session;
  const tenantName = tenants.find((tenant) => tenant.id === tenantId)?.name;

  if (error && !account) {
    return (
      <StateBlock
        status="error"
        title="加载个人资料失败"
        error={error}
        errorFallback="无法读取你的资料"
        onRetry={reload}
      />
    );
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: tokens.space[5] }}>
      <PageHeader
        title="资料"
        subtitle={`${account?.username ?? ''} 的账号信息 · 与租户配置无关`}
      />

      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(340px, 1fr))',
          gap: tokens.space[4],
          alignItems: 'start',
        }}
      >
        <section
          style={{
            background: tokens.color.panel,
            border: `1px solid ${tokens.color.border}`,
            borderRadius: tokens.radius.lg,
            padding: tokens.space[4],
          }}
        >
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: tokens.space[2],
              marginBottom: tokens.space[3],
              paddingBottom: tokens.space[3],
              borderBottom: `1px solid ${tokens.color.border}`,
            }}
          >
            <UserOutlined style={{ color: tokens.color.accent }} />
            <span style={{ color: tokens.color.text, fontWeight: tokens.fontWeight.semibold }}>
              账号
            </span>
            {loading ? (
              <Text style={{ color: tokens.color.textMuted, fontSize: tokens.fontSize.xs }}>
                读取中…
              </Text>
            ) : null}
          </div>

          <Field label="用户名" mono>
            {account?.username ?? '—'}
          </Field>
          <Field label="邮箱">{account?.email ?? '—'}</Field>
          <Field label="显示名">{account?.display_name || '—'}</Field>
          <Field label="角色">
            <Space size={6} wrap>
              <Pill value={account?.role ?? '—'} tone={roleTone(account?.role)} mono />
              {/* 两个管理员是不同层级的两个身份：一个管这个租户，
                  一个管所有租户。分开说，避免读成同一个。 */}
              {profile?.is_tenant_admin ? <Pill value="租户管理员" tone="accent" /> : null}
              {profile?.is_platform_admin ? <Pill value="平台管理员" tone="danger" /> : null}
            </Space>
          </Field>
          {tenantId ? (
            <Field label="当前租户" mono={!tenantName}>
              {tenantName ?? tenantId}
            </Field>
          ) : null}
          <Field label="最近登录" mono>
            {account?.last_login_at || '—'}
          </Field>
          <Field label="注册时间" mono>
            {account?.created_at || '—'}
          </Field>
        </section>

        <section
          style={{
            background: tokens.color.panel,
            border: `1px solid ${tokens.color.border}`,
            borderRadius: tokens.radius.lg,
            padding: tokens.space[4],
          }}
        >
          <div
            style={{
              marginBottom: tokens.space[3],
              paddingBottom: tokens.space[3],
              borderBottom: `1px solid ${tokens.color.border}`,
              color: tokens.color.text,
              fontWeight: tokens.fontWeight.semibold,
            }}
          >
            这个账号意味着什么
          </div>
          <Note>
            你看到的资产、凭据和配额，都属于<strong>你这个人</strong>，不属于租户。
            换一个账号登录，看到的就是另一个人的东西。
          </Note>
          <div style={{ marginTop: tokens.space[3] }}>
            <Note>
              租户级的配置——文件存在哪里、事件推给谁——不在这里，
              它在工作区的「租户设置」里，并且只有租户管理员能改。
            </Note>
          </div>
        </section>
      </div>
    </div>
  );
}
