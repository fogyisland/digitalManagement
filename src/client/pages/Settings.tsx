/**
 * Settings — password, personal info, system info and the tenant's storage
 * backend. Shared `PageHeader` / `Panel` components own the visual language.
 */
import { useEffect, useState, type ReactNode } from 'react';
import { App, Button, Form, Input, Space, Table, Typography } from 'antd';
import { KeyOutlined, LockOutlined, ApiOutlined, DatabaseOutlined } from '@ant-design/icons';
import { assetsApi } from '@/api/assets';
import { authApi } from '@/api/auth';
import { useApi } from '@/api/hooks';
import { settingsApi } from '@/api/settings';
import { useAuthStore } from '@/stores/authStore';
import { useTenantStore } from '@/stores/tenantStore';
import { PageHeader, Panel, Pill, resolveDataStatus } from '@/components/ui';
import StorageBackendPanel from '@/components/settings/StorageBackendPanel';
import { assetTypeLabel } from '@/components/library/labels';
import IntegrationsWebhooks from './IntegrationsWebhooks';
import type {
  AssetManifestEntry,
  AssetManifestPage,
  WebhookEndpoint,
} from '@/types';
import { tokens } from '@/theme/tokens';
import { describeError } from '@/utils/errors';
import { formatDate } from '@/utils/format';

const { Text } = Typography;

const MANIFEST_PAGE_SIZE = 20;

interface PasswordFormValues {
  old_password: string;
  new_password: string;
  confirm: string;
}

const MONO_CODE_STYLE: React.CSSProperties = {
  fontFamily: tokens.font.mono,
  fontSize: tokens.fontSize.sm,
  color: tokens.color.text,
  background: tokens.color.bgAlt,
  border: `1px solid ${tokens.color.border}`,
  padding: '1px 6px',
  borderRadius: tokens.radius.sm,
};

const LABEL_STYLE: React.CSSProperties = {
  color: tokens.color.textMuted,
  fontSize: tokens.fontSize.sm,
};

/**
 * A labelled read-only value. The page shows a dozen of these; writing the
 * label/value pair out by hand each time is where the spacing drifts.
 */
function Field({
  label,
  children,
  mono = false,
}: {
  label: string;
  children: ReactNode;
  mono?: boolean;
}): JSX.Element {
  return (
    <div style={{ paddingBottom: tokens.space[3] }}>
      <Text style={LABEL_STYLE}>{label}</Text>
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

function roleTone(role: string | undefined): 'danger' | 'accent' | 'neutral' {
  if (role === 'admin') return 'danger';
  if (role === 'editor') return 'accent';
  return 'neutral';
}

export default function Settings(): JSX.Element {
  const { message } = App.useApp();
  const user = useAuthStore((s) => s.user);
  const tenantId = useTenantStore((s) => s.tenantId);
  const tenants = useTenantStore((s) => s.tenants);
  const loadTenants = useTenantStore((s) => s.loadTenants);
  const [pwForm] = Form.useForm<PasswordFormValues>();
  const [loading, setLoading] = useState(false);
  // Webhook endpoints are the tenant's, not a person's: they describe where
  // this tenant's events are delivered. The list is read here, next to the
  // storage backend, because both are tenant configuration. With no tenant
  // chosen there is nothing to read — `null` skips the request instead of
  // asking for a list the server would refuse.
  const hasTenant = Boolean(tenantId);
  const webhooksState = useApi<WebhookEndpoint[]>(hasTenant ? '/webhooks' : null);
  const webhooks = webhooksState.data ?? [];
  const webhooksStatus = resolveDataStatus({
    loading: webhooksState.loading,
    error: webhooksState.error,
    hasData: webhooksState.data !== undefined,
    isEmpty: webhooks.length === 0,
  });
  const [webhookCreateOpen, setWebhookCreateOpen] = useState(false);
  // The address the instance answers at. The platform administrator sets it;
  // everybody else reads it, because the links shown here have to work where
  // they are pasted, not only in the browser that asked for them.
  //
  // The read can fail, and a failure is not the same as "never set": the
  // first means we do not know, the second means we know it is empty. The
  // page says which one it is.
  const [accessDomain, setAccessDomain] = useState<string | null>(null);
  // The manifest index is read on demand: loading a whole library unprompted
  // is expensive, so the reader asks for it and then pages through it.
  const [manifestPage, setManifestPage] = useState<AssetManifestPage | null>(null);
  const [manifestPageNo, setManifestPageNo] = useState<number>(1);
  const [manifestLoading, setManifestLoading] = useState<boolean>(false);
  const [manifestError, setManifestError] = useState<string | null>(null);

  // A platform administrator belongs to no tenant, so the page shows the one
  // they are currently acting in — the name if the registry has been read,
  // the id it was named by otherwise.
  const isSuperadmin = user?.role === 'superadmin';
  const currentTenantName = tenants.find((tenant) => tenant.id === tenantId)?.name;

  useEffect(() => {
    if (!isSuperadmin) return;
    void loadTenants();
  }, [isSuperadmin, loadTenants]);

  useEffect(() => {
    // The address is a setting like any other: it is read from the server, not
    // taken from the browser's location, because the browser may have arrived
    // here through an address that is not the one the instance calls itself.
    let cancelled = false;
    void settingsApi
      .get()
      .then((settings) => {
        if (!cancelled) setAccessDomain(settings.access_domain);
      })
      .catch((e: unknown) => {
        // A failure here says nothing about the address, so the page must not
        // claim it is unset — that reads as "nobody configured one", and the
        // reader would copy a derived address into a client and wonder why
        // it did not resolve. Say the read failed and leave the value unknown.
        if (cancelled) return;
        setAccessDomain(null);
        message.error(describeError(e, '读取访问域名失败'));
      });
    return () => {
      cancelled = true;
    };
  }, [message]);

  /**
   * Load one page of the whole-library manifest index. The request, the
   * state updates and the failure path all live inside this async function,
   * so every await is handled and no rejection escapes the click handler.
   */
  const loadManifest = async (page: number): Promise<void> => {
    if (manifestLoading) return;
    setManifestLoading(true);
    setManifestError(null);
    try {
      const data = await assetsApi.manifestPage({
        page,
        page_size: MANIFEST_PAGE_SIZE,
      });
      setManifestPage(data);
      setManifestPageNo(data.page);
    } catch (e: unknown) {
      const text = describeError(e, '加载资产清单失败');
      setManifestError(text);
      message.error(text);
    } finally {
      setManifestLoading(false);
    }
  };

  const onChangePassword = async (): Promise<void> => {
    let values: PasswordFormValues;
    try {
      values = await pwForm.validateFields();
    } catch {
      // AntD has already marked the offending fields.
      return;
    }
    setLoading(true);
    try {
      await authApi.changePassword(values.old_password, values.new_password);
      message.success('密码已更新');
      pwForm.resetFields();
    } catch (e: unknown) {
      // The interceptor does **not** toast — it only rotates a token or
      // sends the user to the login page. Without this catch the refusal
      // would reach the event loop and the reader would see nothing at all.
      message.error(describeError(e, '修改密码失败'));
    } finally {
      setLoading(false);
    }
  };

  // The instance's own address when one is set, and the address the browser
  // arrived at otherwise.
  const baseUrl = accessDomain || window.location.origin;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: tokens.space[5] }}>
      <PageHeader
        title="设置"
        subtitle="个人账号、密码与系统信息"
      />

      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(360px, 1fr))',
          gap: tokens.space[4],
          alignItems: 'start',
        }}
      >
        {/* 修改密码 */}
        <Panel
          as="section"
          title={
            <Space size="small" align="center">
              <LockOutlined style={{ color: tokens.color.accent }} />
              <span style={{ color: tokens.color.text }}>修改密码</span>
            </Space>
          }
        >
          <Form<PasswordFormValues> form={pwForm} layout="vertical">
            <Form.Item
              name="old_password"
              label={<span style={LABEL_STYLE}>当前密码</span>}
              rules={[{ required: true }]}
            >
              <Input.Password autoComplete="current-password" />
            </Form.Item>
            <Form.Item
              name="new_password"
              label={<span style={LABEL_STYLE}>新密码</span>}
              rules={[{ required: true, min: 6 }]}
            >
              <Input.Password autoComplete="new-password" />
            </Form.Item>
            <Form.Item
              name="confirm"
              label={<span style={LABEL_STYLE}>确认新密码</span>}
              dependencies={['new_password']}
              rules={[
                { required: true },
                ({ getFieldValue }) => ({
                  validator(_, value: string | undefined) {
                    if (!value || getFieldValue('new_password') === value) {
                      return Promise.resolve();
                    }
                    return Promise.reject(new Error('两次密码不一致'));
                  },
                }),
              ]}
            >
              <Input.Password autoComplete="new-password" />
            </Form.Item>
            <Button
              type="primary"
              onClick={() => void onChangePassword()}
              loading={loading}
              block
            >
              更新密码
            </Button>
          </Form>
        </Panel>

        {/* 个人信息 */}
        <Panel
          as="section"
          title={
            <Space size="small" align="center">
              <KeyOutlined style={{ color: tokens.color.accent }} />
              <span style={{ color: tokens.color.text }}>个人信息</span>
            </Space>
          }
        >
          <Field label="用户名" mono>
            {user?.username ?? '—'}
          </Field>
          <Field label="邮箱">{user?.email ?? '—'}</Field>
          <Field label="显示名">{user?.display_name || '—'}</Field>
          <Field label="角色">
            <Pill
              value={user?.role ?? '—'}
              tone={roleTone(user?.role)}
              mono
            />
          </Field>
          {isSuperadmin && (
            <Field label="当前租户" mono={!currentTenantName}>
              {currentTenantName ?? tenantId ?? '全部租户'}
            </Field>
          )}
          <Field label="最近登录" mono>
            {user?.last_login_at || '—'}
          </Field>
          <Field label="注册时间" mono>
            {user?.created_at || '—'}
          </Field>
        </Panel>

        {/* 系统信息 */}
        <Panel
          as="section"
          title={
            <Space size="small" align="center">
              <ApiOutlined style={{ color: tokens.color.accent }} />
              <span style={{ color: tokens.color.text }}>系统信息</span>
            </Space>
          }
        >
          <Field label="系统名称">数字资产管理系统</Field>
          <Field label="版本" mono>
            v1.0.0
          </Field>
          <Field label="访问域名" mono>
            {accessDomain === null ? (
              <Text style={{ color: tokens.color.danger, fontSize: tokens.fontSize.sm }}>
                读取失败（无法确认是否已设置）
              </Text>
            ) : (
              accessDomain || '未设置（按请求推导）'
            )}
          </Field>
          <Field label="API 基础地址">
            <span style={MONO_CODE_STYLE}>{baseUrl}/api</span>
          </Field>
          <Field label="管理 API">
            <span style={MONO_CODE_STYLE}>/api/v1/*</span>
          </Field>
          <Field label="公开投递">
            <span style={MONO_CODE_STYLE}>/api/public/v1/*</span>
          </Field>
          <Field label="接口文档">
            <a href="/docs" target="_blank" rel="noreferrer" style={{ color: tokens.color.accent }}>
              Swagger UI
            </a>
            <span style={{ color: tokens.color.textMuted, margin: '0 6px' }}>·</span>
            <a href="/redoc" target="_blank" rel="noreferrer" style={{ color: tokens.color.accent }}>
              ReDoc
            </a>
            <span style={{ color: tokens.color.textMuted, margin: '0 6px' }}>·</span>
            <a
              href="/openapi.json"
              target="_blank"
              rel="noreferrer"
              style={{ color: tokens.color.accent }}
            >
              规范
            </a>
          </Field>
          <Field label="存储">
            <span style={MONO_CODE_STYLE}>./storage</span>
            <span style={{ color: tokens.color.textMuted, marginLeft: tokens.space[2] }}>
              本地文件系统
            </span>
          </Field>
        </Panel>
      </div>

      {/* 资产清单索引 — GET /manifest, loaded on demand and paged locally. */}
      <Panel
        as="section"
        title={
          <Space size="small" align="center">
            <DatabaseOutlined style={{ color: tokens.color.accent }} />
            <span style={{ color: tokens.color.text }}>资产清单索引</span>
          </Space>
        }
      >
        <Space wrap style={{ marginBottom: tokens.space[3] }}>
          <Button
            type="primary"
            loading={manifestLoading}
            onClick={() => void loadManifest(1)}
          >
            加载清单
          </Button>
          {manifestPage ? (
            <Text style={{ color: tokens.color.textMuted, fontSize: tokens.fontSize.sm }}>
              共 {manifestPage.total.toLocaleString()} 条 · 第 {manifestPageNo} /{' '}
              {Math.max(1, Math.ceil(manifestPage.total / manifestPage.page_size))} 页
            </Text>
          ) : null}
        </Space>

        {manifestError ? (
          <div
            role="alert"
            style={{
              marginBottom: tokens.space[3],
              padding: tokens.space[3],
              color: tokens.color.danger,
              background: tokens.color.dangerFaint,
              border: `1px solid ${tokens.color.danger}`,
              borderRadius: tokens.radius.md,
              fontSize: tokens.fontSize.sm,
            }}
          >
            {manifestError}
          </div>
        ) : null}

        {manifestPage ? (
          <>
            <Table<AssetManifestEntry>
              rowKey="id"
              size="small"
              dataSource={manifestPage.assets}
              loading={manifestLoading}
              scroll={{ x: 720 }}
              pagination={false}
              locale={{ emptyText: '清单为空' }}
              columns={[
                {
                  title: 'ID',
                  dataIndex: 'id',
                  width: 130,
                  render: (value: string) => (
                    <Text
                      style={{
                        color: tokens.color.textMuted,
                        fontFamily: tokens.font.mono,
                        fontSize: tokens.fontSize.xs,
                      }}
                    >
                      {value}
                    </Text>
                  ),
                },
                {
                  title: '标题',
                  dataIndex: 'title',
                  ellipsis: true,
                },
                {
                  title: '类型',
                  dataIndex: 'asset_type',
                  width: 80,
                  render: (value: string) => assetTypeLabel(value),
                },
                {
                  title: '原始文件名',
                  dataIndex: 'original_name',
                  ellipsis: true,
                  render: (value: string) => (
                    <Text style={{ color: tokens.color.textMuted, fontSize: tokens.fontSize.sm }}>
                      {value}
                    </Text>
                  ),
                },
                {
                  title: '创建时间',
                  dataIndex: 'created_at',
                  width: 150,
                  render: (value: string) => (
                    <Text
                      style={{
                        color: tokens.color.textMuted,
                        fontFamily: tokens.font.mono,
                        fontSize: tokens.fontSize.xs,
                      }}
                    >
                      {formatDate(value)}
                    </Text>
                  ),
                },
              ]}
            />
            {manifestPage.total > manifestPage.page_size ? (
              <Space style={{ marginTop: tokens.space[3] }}>
                <Button
                  size="small"
                  disabled={manifestPageNo <= 1 || manifestLoading}
                  onClick={() => void loadManifest(manifestPageNo - 1)}
                >
                  上一页
                </Button>
                <Button
                  size="small"
                  disabled={
                    manifestPageNo * manifestPage.page_size >= manifestPage.total ||
                    manifestLoading
                  }
                  onClick={() => void loadManifest(manifestPageNo + 1)}
                >
                  下一页
                </Button>
              </Space>
            ) : null}
          </>
        ) : null}
      </Panel>

      <StorageBackendPanel />

      {/* Webhook 端点属于租户，不属于某个人：事件一改，全租户的推送都跟着变。
          所以它和存储后端一样放在「偏好」里，而不是「集成」——
          「集成」只放个人用来对接的凭据。 */}
      <IntegrationsWebhooks
        endpoints={webhooks}
        status={webhooksStatus}
        error={webhooksState.error}
        onReload={() => webhooksState.reload()}
        createOpen={webhookCreateOpen}
        onCreateRequest={() => setWebhookCreateOpen(true)}
        onCreateClose={() => setWebhookCreateOpen(false)}
      />
    </div>
  );
}
