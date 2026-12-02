/**
 * 我的资料（`/app/profile`）。
 *
 * ## 为什么要单独一页
 *
 * 租户管理员**本身也是用户**：他有自己的个人库、自己的配额、自己的 API Key
 * 和 MCP 令牌。把「我是谁、我用了多少」放进管理员专用的「偏好设置」里，
 * 会造成两个问题：
 *
 *   - 管理员看不到自己的用量（那一页讲的是租户配置，不是他本人）；
 *   - 其他角色根本没有入口可看——他们是用户，却没有「我的资料」。
 *
 * 所以这一页只讲**一个人**：账号、个人内容、个人配额，以及指向他自己凭据的
 * 入口。租户级配置（存储后端、Webhook）仍在「偏好设置」，且仅管理员可见。
 *
 * 页面本身不区分角色——任何人登录后看到的都是同一个布局，只是数字不同。
 */

import { useCallback, useState } from 'react';
import { App, Button, Form, Input, Progress, Space, Typography } from 'antd';
import {
  KeyOutlined,
  LockOutlined,
  ReloadOutlined,
  UserOutlined,
} from '@ant-design/icons';
import { Link } from 'react-router-dom';
import { authApi } from '@/api/auth';
import { useApi } from '@/api/hooks';
import { PageHeader, Panel, Pill, StateBlock, resolveDataStatus } from '@/components/ui';
import { useAuthStore } from '@/stores/authStore';
import type { UserProfile } from '@/types';
import { tokens } from '@/theme/tokens';
import { describeError } from '@/utils/errors';
import { formatBytes } from '@/utils/format';

const { Text } = Typography;

interface PasswordFormValues {
  old_password: string;
  new_password: string;
  confirm: string;
}

/** A label/value row. */
function Field({
  label,
  children,
  mono = false,
}: {
  label: string;
  children: React.ReactNode;
  mono?: boolean;
}): JSX.Element {
  return (
    <div style={{ paddingBottom: tokens.space[3] }}>
      <Text style={{ color: tokens.color.textMuted, fontSize: tokens.fontSize.sm }}>{label}</Text>
      <div
        style={{
          marginTop: tokens.space[1],
          color: tokens.color.text,
          fontSize: tokens.fontSize.base,
          fontFamily: mono ? tokens.font.mono : tokens.font.base,
          wordBreak: 'break-word',
        }}
      >
        {children}
      </div>
    </div>
  );
}

/** A single number with its unit, for the content summary. */
function Stat({ label, value, hint }: { label: string; value: string; hint?: string }): JSX.Element {
  return (
    <div
      style={{
        padding: tokens.space[3],
        background: tokens.color.panelAlt,
        border: `1px solid ${tokens.color.border}`,
        borderRadius: tokens.radius.md,
      }}
    >
      <Text style={{ color: tokens.color.textMuted, fontSize: tokens.fontSize.sm }}>{label}</Text>
      <div
        style={{
          marginTop: tokens.space[1],
          color: tokens.color.text,
          fontSize: tokens.fontSize.xl,
          fontFamily: tokens.font.mono,
          fontWeight: tokens.fontWeight.semibold,
        }}
      >
        {value}
      </div>
      {hint ? (
        <Text style={{ color: tokens.color.textMuted, fontSize: tokens.fontSize.xs }}>{hint}</Text>
      ) : null}
    </div>
  );
}

function roleTone(role: string | undefined): 'danger' | 'accent' | 'neutral' {
  if (role === 'superadmin' || role === 'admin') return 'danger';
  if (role === 'editor') return 'accent';
  return 'neutral';
}

export default function Profile(): JSX.Element {
  const { message } = App.useApp();
  const session = useAuthStore((s) => s.user);
  const profileState = useApi<UserProfile>('/auth/profile');
  const profile = profileState.data;

  const [pwForm] = Form.useForm<PasswordFormValues>();
  const [saving, setSaving] = useState(false);

  const reload = useCallback((): void => {
    void profileState.reload();
  }, [profileState]);

  const onChangePassword = async (): Promise<void> => {
    const values = await pwForm.validateFields().catch(() => null);
    if (!values) return;
    setSaving(true);
    try {
      await authApi.changePassword(values.old_password, values.new_password);
      message.success('密码已更新，其他设备的登录已失效');
      pwForm.resetFields();
    } catch (e: unknown) {
      message.error(describeError(e, '修改密码失败'));
    } finally {
      setSaving(false);
    }
  };

  // The session already carries the account, so the header can render before
  // the numbers arrive — a page that shows nothing while loading reads as
  // broken on a slow connection.
  const account = profile ?? session;
  const status = resolveDataStatus({
    loading: profileState.loading,
    error: profileState.error,
    hasData: profileState.data !== undefined,
    isEmpty: false,
  });

  const content = profile?.content;
  const quota = profile?.quota;

  // A null quota means unlimited, and a progress bar against "unlimited" is
  // meaningless — say it in words instead.
  const hasUserLimit = quota?.user_quota_bytes !== null && quota?.user_quota_bytes !== undefined;
  const userPercent =
    hasUserLimit && quota.user_quota_bytes
      ? Math.min(100, Math.round((quota.user_used_bytes / quota.user_quota_bytes) * 100))
      : 0;
  const hasTenantLimit =
    quota?.tenant_quota_bytes !== null && quota?.tenant_quota_bytes !== undefined;
  const tenantPercent =
    hasTenantLimit && quota.tenant_quota_bytes
      ? Math.min(100, Math.round((quota.tenant_used_bytes / quota.tenant_quota_bytes) * 100))
      : 0;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: tokens.space[5] }}>
      <PageHeader
        title="我的资料"
        subtitle={`${account?.username ?? ''} 的个人账号、内容与配额 · 与租户配置无关`}
        extra={
          <Button icon={<ReloadOutlined />} loading={profileState.loading} onClick={reload}>
            刷新
          </Button>
        }
      />

      {status === 'error' ? (
        <StateBlock
          status="error"
          title="加载个人资料失败"
          error={profileState.error}
          errorFallback="无法读取你的资料"
          onRetry={reload}
        />
      ) : null}

      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(360px, 1fr))',
          gap: tokens.space[4],
          alignItems: 'start',
        }}
      >
        {/* --- who I am --- */}
        <Panel
          as="section"
          title={
            <Space size="small" align="center">
              <UserOutlined style={{ color: tokens.color.accent }} />
              <span>账号</span>
            </Space>
          }
        >
          <Field label="用户名" mono>
            {account?.username ?? '—'}
          </Field>
          <Field label="邮箱">{account?.email ?? '—'}</Field>
          <Field label="显示名">{account?.display_name || '—'}</Field>
          <Field label="角色">
            <Space size={6} wrap>
              <Pill value={account?.role ?? '—'} tone={roleTone(account?.role)} mono />
              {/* The two admin flags are different things: one runs this
                  tenant, the other sits above every tenant. Saying which is
                  which stops a reader from assuming the wrong one. */}
              {profile?.is_tenant_admin ? <Pill value="租户管理员" tone="accent" /> : null}
              {profile?.is_platform_admin ? <Pill value="平台管理员" tone="danger" /> : null}
            </Space>
          </Field>
          <Field label="最近登录" mono>
            {account?.last_login_at || '—'}
          </Field>
          <Field label="注册时间" mono>
            {account?.created_at || '—'}
          </Field>
        </Panel>

        {/* --- my space --- */}
        <Panel
          as="section"
          title={
            <Space size="small" align="center">
              <KeyOutlined style={{ color: tokens.color.accent }} />
              <span>我的空间</span>
            </Space>
          }
        >
          {content ? (
            <>
              <Field label="个人配额">
                {hasUserLimit ? (
                  <div>
                    <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
                      <span style={{ fontFamily: tokens.font.mono }}>
                        {formatBytes(quota?.user_used_bytes ?? 0)} / {formatBytes(quota?.user_quota_bytes ?? 0)}
                      </span>
                      <Text style={{ color: tokens.color.textMuted, fontSize: tokens.fontSize.sm }}>
                        {userPercent}%
                      </Text>
                    </div>
                    <Progress
                      percent={userPercent}
                      showInfo={false}
                      size="small"
                      strokeColor={userPercent >= 90 ? tokens.color.danger : tokens.color.accent}
                      style={{ marginTop: tokens.space[1] }}
                    />
                  </div>
                ) : (
                  <span>不限</span>
                )}
              </Field>
              <Field label="租户总配额">
                {hasTenantLimit ? (
                  <span style={{ fontFamily: tokens.font.mono }}>
                    {formatBytes(quota?.tenant_used_bytes ?? 0)} / {formatBytes(quota?.tenant_quota_bytes ?? 0)}
                    <Text style={{ color: tokens.color.textMuted, marginLeft: tokens.space[2] }}>
                      全租户合计 {tenantPercent}%
                    </Text>
                  </span>
                ) : (
                  <span>不限</span>
                )}
              </Field>
              <Text style={{ color: tokens.color.textMuted, fontSize: tokens.fontSize.xs }}>
                个人配额由租户管理员分配；回收站里的内容不计入占用，但仍可在库中恢复。
              </Text>
            </>
          ) : (
            <Text style={{ color: tokens.color.textMuted }}>
              {profileState.loading ? '读取中…' : '暂无数据'}
            </Text>
          )}
        </Panel>
      </div>

      {/* --- what I have --- */}
      <Panel as="section" title="我的内容">
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))',
            gap: tokens.space[3],
          }}
        >
          <Stat
            label="我的资产"
            value={content ? String(content.assets) : '—'}
            hint={content ? `回收站 ${content.trashed_assets} 个` : undefined}
          />
          <Stat
            label="个人库"
            value={content ? String(content.personal_assets) : '—'}
            hint="仅自己可见"
          />
          <Stat
            label="公司库"
            value={content ? String(content.company_assets) : '—'}
            hint="已由管理员收录"
          />
          <Stat
            label="占用空间"
            value={content ? formatBytes(content.storage_bytes) : '—'}
            hint="不含回收站"
          />
          <Stat
            label="API Key"
            value={content ? String(content.api_keys) : '—'}
            hint="可用的接入凭据"
          />
          <Stat
            label="MCP 令牌"
            value={content ? String(content.mcp_tokens) : '—'}
            hint="AI 客户端接入"
          />
          <Stat
            label="工作流"
            value={content ? String(content.workflows) : '—'}
            hint="ComfyUI 提交的 JSON"
          />
        </div>

        <Space wrap style={{ marginTop: tokens.space[4] }}>
          <Link to="/app/library">
            <Button>打开我的资产库</Button>
          </Link>
          <Link to="/app/integrations">
            <Button>管理我的 API Key</Button>
          </Link>
          <Link to="/app/mcp-access">
            <Button>MCP 接入</Button>
          </Link>
          <Link to="/app/my-workflows">
            <Button>我的工作流库</Button>
          </Link>
        </Space>
      </Panel>

      {/* --- my password --- */}
      <Panel
        as="section"
        title={
          <Space size="small" align="center">
            <LockOutlined style={{ color: tokens.color.accent }} />
            <span>修改密码</span>
          </Space>
        }
      >
        <Form<PasswordFormValues> form={pwForm} layout="vertical" style={{ maxWidth: 420 }}>
          <Form.Item
            name="old_password"
            label={<Text style={{ color: tokens.color.textMuted }}>当前密码</Text>}
            rules={[{ required: true, message: '请输入当前密码' }]}
          >
            <Input.Password autoComplete="current-password" />
          </Form.Item>
          <Form.Item
            name="new_password"
            label={<Text style={{ color: tokens.color.textMuted }}>新密码</Text>}
            rules={[{ required: true, min: 6, message: '至少 6 个字符' }]}
          >
            <Input.Password autoComplete="new-password" />
          </Form.Item>
          <Form.Item
            name="confirm"
            label={<Text style={{ color: tokens.color.textMuted }}>确认新密码</Text>}
            dependencies={['new_password']}
            rules={[
              { required: true, message: '请再输入一次' },
              ({ getFieldValue }) => ({
                validator(_, value: string | undefined) {
                  if (!value || getFieldValue('new_password') === value) return Promise.resolve();
                  return Promise.reject(new Error('两次密码不一致'));
                },
              }),
            ]}
          >
            <Input.Password autoComplete="new-password" />
          </Form.Item>
          <Button type="primary" loading={saving} onClick={() => void onChangePassword()}>
            更新密码
          </Button>
          <Text
            style={{
              display: 'block',
              marginTop: tokens.space[2],
              color: tokens.color.textMuted,
              fontSize: tokens.fontSize.xs,
            }}
          >
            修改后其他设备上的登录会失效，当前这个会话保持登录。
          </Text>
        </Form>
      </Panel>
    </div>
  );
}
