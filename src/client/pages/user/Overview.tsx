/**
 * 个人中心 · 资料
 *
 * 回答两件事：「我是谁」和「我想被怎么称呼」。
 *
 * 第一件是只读的——账号、角色、加入时间、当前租户都是管理员分配的事实，
 * 人在这里改不了。第二件是个人的：显示名和邮箱跟着**这个人**走，换租户也
 * 不变，所以它们在这里可改，而不在租户设置里。
 *
 * 用多少空间、有哪些凭据都在各自的页里——这一页不该变成总目录。
 */

import { useEffect, useState } from 'react';
import { App, Button, Form, Input, Space, Typography } from 'antd';
import { FormOutlined, UserOutlined } from '@ant-design/icons';
import { PageHeader, Pill, StateBlock } from '@/components/ui';
import { authApi } from '@/api/auth';
import { useAuthStore } from '@/stores/authStore';
import { useTenantStore } from '@/stores/tenantStore';
import { tokens } from '@/theme/tokens';
import { describeError } from '@/utils/errors';
import { invalidateProfile, useProfile } from './profileStore';
import { Field, Note, roleTone } from './bits';

const { Text } = Typography;

interface ProfileFormValues {
  display_name: string;
  email: string;
}

export default function ProfileOverview(): JSX.Element {
  const { message } = App.useApp();
  const [form] = Form.useForm<ProfileFormValues>();
  const [saving, setSaving] = useState(false);

  const session = useAuthStore((s) => s.user);
  const setUser = useAuthStore((s) => s.setUser);
  const tenantId = useTenantStore((s) => s.tenantId);
  const tenants = useTenantStore((s) => s.tenants);
  const { data: profile, error, loading, reload } = useProfile();

  // The session already carries the account, so the page renders before the
  // extra numbers arrive — a blank page on a slow connection reads as broken.
  const account = profile ?? session;
  const tenantName = tenants.find((tenant) => tenant.id === tenantId)?.name;

  // 表单要跟着资料走：会话里那份可能比库里旧，而保存之后库里那份才是新的。
  useEffect(() => {
    if (!account) return;
    form.setFieldsValue({
      display_name: account.display_name ?? '',
      email: account.email ?? '',
    });
  }, [account, form]);

  const onSave = async (): Promise<void> => {
    const values = await form.validateFields().catch(() => null);
    if (!values) return;

    const nextName = values.display_name.trim();
    const nextEmail = values.email.trim();
    // 只带改过的字段。管理员设的邮箱若不合这一道门的格式，不该拦住人改显示名。
    const payload: { display_name?: string; email?: string } = {};
    if (nextName !== (account?.display_name ?? '')) payload.display_name = nextName;
    if (nextEmail !== (account?.email ?? '')) payload.email = nextEmail;
    if (Object.keys(payload).length === 0) {
      message.info('没有需要保存的修改');
      return;
    }

    setSaving(true);
    try {
      const updated = await authApi.updateProfile(payload);
      // 顶栏显示的是会话里的显示名，所以会话也要跟着变，不能只刷新这一页。
      if (session) setUser({ ...session, ...updated });
      invalidateProfile();
      message.success('资料已更新');
    } catch (e: unknown) {
      message.error(describeError(e, '保存资料失败'));
    } finally {
      setSaving(false);
    }
  };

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
              display: 'flex',
              alignItems: 'center',
              gap: tokens.space[2],
              marginBottom: tokens.space[3],
              paddingBottom: tokens.space[3],
              borderBottom: `1px solid ${tokens.color.border}`,
            }}
          >
            <FormOutlined style={{ color: tokens.color.accent }} />
            <span style={{ color: tokens.color.text, fontWeight: tokens.fontWeight.semibold }}>
              修改资料
            </span>
          </div>

          <Form<ProfileFormValues> form={form} layout="vertical" style={{ maxWidth: 420 }}>
            <Form.Item
              name="display_name"
              label={<Text style={{ color: tokens.color.textMuted }}>显示名</Text>}
              rules={[{ max: 100, message: '最多 100 个字符' }]}
            >
              <Input placeholder="留空则不显示名字" autoComplete="nickname" />
            </Form.Item>
            <Form.Item
              name="email"
              label={<Text style={{ color: tokens.color.textMuted }}>邮箱</Text>}
              // 留空是合法的（清除邮箱），所以只校验格式，不要求必填。
              rules={[{ type: 'email', message: '邮箱格式不正确' }]}
            >
              <Input placeholder="留空则不填邮箱" autoComplete="email" />
            </Form.Item>
            <Button type="primary" loading={saving} onClick={() => void onSave()}>
              保存
            </Button>
          </Form>

          <div style={{ marginTop: tokens.space[3] }}>
            <Note>
              这两项跟着<strong>你这个人</strong>走，换租户也不变。用户名、角色和配额
              不能在这里改——它们是管理员分配的。
            </Note>
          </div>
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
