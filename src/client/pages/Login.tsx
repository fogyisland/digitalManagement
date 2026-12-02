/**
 * Login — the tenant door.
 *
 * The login page belongs to a tenant: you name the tenant you are signing
 * into, and the credentials have to belong to it. The tenant list is the
 * public directory (`GET /auth/tenants`) — there is no session yet, so the
 * directory carries nothing but names.
 *
 * The platform sits one layer above every tenant, and it has its own door:
 * the link at the bottom of this page. A platform administrator signs in
 * there, and lands on the platform console rather than inside a tenant.
 *
 * ## The empty directory
 *
 * A fresh installation has **no tenant**. That is not an error and it is not
 * a form with every field disabled: it is a state of its own. The card
 * becomes a short onboarding surface that says "当前没有租户", explains the
 * three steps, and offers the two ways forward — apply for a tenant, or
 * enter the platform console to create one. A failed directory read is a
 * different state with a retry, so a network error is never mistaken for an
 * empty platform.
 *
 * Design tokens only — no legacy classes, no raw colours.
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import type { ReactNode } from 'react';
import { App, Button, Form, Input, Select, Spin, Typography } from 'antd';
import {
  ArrowRightOutlined,
  BankOutlined,
  CheckOutlined,
  LockOutlined,
  PlusOutlined,
  ReloadOutlined,
  SafetyCertificateOutlined,
  UserOutlined,
} from '@ant-design/icons';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { authApi } from '@/api/auth';
import { useAuthStore } from '@/stores/authStore';
import { ProductLogo } from '@/components/ui';
import { tokens } from '@/theme/tokens';
import { describeError } from '@/utils/errors';
import type { TenantDirectoryEntry } from '@/types';

const { Text, Title } = Typography;

interface LoginValues {
  tenant: string;
  username: string;
  password: string;
}

export default function Login(): JSX.Element {
  const [loading, setLoading] = useState(false);
  const [directory, setDirectory] = useState<TenantDirectoryEntry[]>([]);
  const [directoryError, setDirectoryError] = useState<string | null>(null);
  const [directoryLoading, setDirectoryLoading] = useState(true);
  const [form] = Form.useForm<LoginValues>();
  const navigate = useNavigate();
  const location = useLocation();
  const setAuth = useAuthStore((s) => s.setAuth);
  const { message } = App.useApp();

  const loadDirectory = useCallback(async (): Promise<void> => {
    setDirectoryLoading(true);
    try {
      const response = await authApi.tenants();
      setDirectory(response.items);
      setDirectoryError(null);
    } catch (e: unknown) {
      setDirectory([]);
      setDirectoryError(describeError(e, '无法读取租户列表'));
    } finally {
      setDirectoryLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadDirectory();
  }, [loadDirectory]);

  const tenantOptions = useMemo(
    () =>
      directory.map((tenant) => ({
        value: tenant.id,
        label: tenant.name,
        disabled: tenant.status !== 'active',
        tenant,
      })),
    [directory],
  );

  /**
   * The tenant directory is not a menu.
   *
   * Listing every tenant on the login page shows the platform's customer
   * list to anyone who opens it. The list therefore stays closed until the
   * reader types at least two characters of a tenant's id or name, and the
   * options are filtered here rather than by AntD: AntD only calls
   * `filterOption` once there is a query, so "no query" would still render
   * every option.
   */
  const MIN_TENANT_QUERY = 2;
  const [tenantSearch, setTenantSearch] = useState('');
  const tenantQuery = tenantSearch.trim().toLowerCase();
  const tenantQueryLongEnough = tenantQuery.length >= MIN_TENANT_QUERY;
  const visibleTenantOptions = useMemo(() => {
    if (!tenantQueryLongEnough) return [];
    return tenantOptions.filter(
      (option) =>
        option.label.toLowerCase().includes(tenantQuery) ||
        option.value.toLowerCase().includes(tenantQuery),
    );
  }, [tenantOptions, tenantQuery, tenantQueryLongEnough]);

  /** A fresh instance: the directory was read successfully and is empty. */
  const directoryIsEmpty =
    !directoryLoading && directoryError === null && directory.length === 0;
  /** A normal, usable directory — the login form belongs to this state. */
  const hasTenants =
    !directoryLoading && directoryError === null && directory.length > 0;

  const onFinish = async (values: LoginValues): Promise<void> => {
    setLoading(true);
    try {
      const resp = await authApi.login(values.username, values.password, values.tenant);
      setAuth(resp.user, resp.access_token, resp.refresh_token);
      // A tenant account belongs to exactly one tenant, and the session the
      // server opened is already scoped to it. A platform administrator has its
      // own door one layer up — the server refuses this one for them — so
      // there is no tenant to narrow here.
      message.success(`欢迎回来，${resp.user.display_name || resp.user.username}`);
      const state = location.state as { from?: string } | null;
      // 默认落点按角色分：
      //
      //   - 管理员进工作区（他要管这个租户的资产、分类、成员）；
      //   - 普通成员进**个人空间**——个人库才是他真正拥有、也只有他能看到
      //     的东西。把他丢进一个「公司库为空」的工作区，等于让他以为自己
      //     什么都没有。
      //
      // 明确想跳某个页面时（`from`）仍然按 `from` 走。
      const landsOnPersonal = resp.user.role !== 'admin' && resp.user.role !== 'superadmin';
      const from = state?.from || (landsOnPersonal ? '/user/files' : '/app');
      navigate(from, { replace: true });
    } catch (e) {
      // The shared response interceptor only rotates tokens and redirects on a
      // 401 — it never raises a toast — so the failure has to be reported here
      // or the operator sees nothing at all.
      const status = (e as { response?: { status?: number } } | null)?.response?.status;
      message.error(
        status === 403
          ? '这个账号是平台管理员，请用页面底部的「平台管理登录」进入'
          : describeError(e, '登录失败'),
      );
    } finally {
      setLoading(false);
    }
  };

  const steps: Array<{ icon: ReactNode; title: string; detail: string }> = [
    {
      icon: <PlusOutlined />,
      title: '提交申请',
      detail: '填写租户名称与首任管理员信息，等待平台管理员审批。',
    },
    {
      icon: <SafetyCertificateOutlined />,
      title: '平台审批',
      detail: '平台管理员批准后，租户与管理员账号会一起创建好。',
    },
    {
      icon: <CheckOutlined />,
      title: '回来登录',
      detail: '用申请时填写的账号密码，选择这个租户即可进入系统。',
    },
  ];

  const subtleLabel = {
    color: tokens.color.textMuted,
    fontSize: tokens.fontSize.sm,
  } as const;

  return (
    <div
      style={{
        minHeight: '100vh',
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        justifyContent: 'center',
        gap: tokens.space[5],
        background: tokens.color.bg,
        padding: tokens.space[5],
        boxSizing: 'border-box',
      }}
    >
      <div
        aria-hidden
        style={{
          position: 'fixed',
          inset: 0,
          pointerEvents: 'none',
          background: `radial-gradient(58% 42% at 50% 0%, ${tokens.color.accentSoft}, transparent 72%)`,
        }}
      />

      <div
        style={{
          position: 'relative',
          width: 460,
          maxWidth: '100%',
          background: tokens.color.panel,
          border: `1px solid ${tokens.color.border}`,
          borderTop: `2px solid ${tokens.color.accent}`,
          borderRadius: tokens.radius.lg,
          padding: tokens.space[6],
          boxShadow: tokens.shadow.raised,
        }}
      >
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: tokens.space[3],
            marginBottom: tokens.space[5],
          }}
        >
          <ProductLogo size={40} />
          <div style={{ display: 'flex', flexDirection: 'column', lineHeight: 1.2 }}>
            <Title
              level={3}
              style={{
                margin: 0,
                color: tokens.color.text,
                fontWeight: 600,
                letterSpacing: '-0.01em',
              }}
            >
              数字资产管理系统
            </Title>
            <Text style={{ color: tokens.color.textMuted, fontSize: tokens.fontSize.sm }}>
              Digital Asset Management
            </Text>
          </div>
        </div>

        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: tokens.space[2],
            marginBottom: tokens.space[4],
            color: tokens.color.textMuted,
            fontSize: tokens.fontSize.xs,
            letterSpacing: '0.08em',
            textTransform: 'uppercase',
          }}
        >
          <BankOutlined style={{ color: tokens.color.accent }} />
          租户登录
        </div>

        {directoryLoading ? (
          <div
            style={{
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              gap: tokens.space[3],
              padding: `${tokens.space[6]} 0`,
            }}
          >
            <Spin size="large" />
            <Text style={subtleLabel}>正在读取租户列表…</Text>
          </div>
        ) : null}

        {directoryError !== null ? (
          <div
            role="alert"
            style={{
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              gap: tokens.space[3],
              padding: `${tokens.space[6]} 0`,
              textAlign: 'center',
            }}
          >
            <div
              aria-hidden
              style={{
                width: 52,
                height: 52,
                borderRadius: '50%',
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                background: tokens.color.dangerSoft,
                color: tokens.color.danger,
                fontSize: 22,
              }}
            >
              <ReloadOutlined />
            </div>
            <Title level={4} style={{ margin: 0, color: tokens.color.text }}>
              租户列表没有取到
            </Title>
            <Text style={{ ...subtleLabel, lineHeight: 1.7, maxWidth: 320 }}>
              {directoryError}
            </Text>
            <div style={{ display: 'flex', alignItems: 'center', gap: tokens.space[2] }}>
              <Button type="primary" icon={<ReloadOutlined />} onClick={() => void loadDirectory()}>
                重新加载
              </Button>
              <Button type="link" onClick={() => navigate('/platform/login')}>
                平台管理登录
              </Button>
            </div>
          </div>
        ) : null}

        {directoryIsEmpty ? (
          <div role="status" style={{ display: 'flex', flexDirection: 'column', gap: tokens.space[4] }}>
            <div style={{ textAlign: 'center' }}>
              <div
                aria-hidden
                style={{
                  width: 64,
                  height: 64,
                  margin: `0 auto ${tokens.space[3]}`,
                  borderRadius: '50%',
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  background: tokens.color.accentSoft,
                  border: `1px solid ${tokens.color.border}`,
                  color: tokens.color.accent,
                  fontSize: 26,
                }}
              >
                <BankOutlined />
              </div>
              <Title level={4} style={{ margin: 0, color: tokens.color.text }}>
                当前没有租户
              </Title>
              <Text style={{ ...subtleLabel, lineHeight: 1.7 }}>
                这个实例还没有创建任何租户，暂时无法使用租户登录。按下面的步骤开通后，再回来登录即可。
              </Text>
            </div>

            <div
              style={{
                display: 'flex',
                flexDirection: 'column',
                gap: tokens.space[3],
                padding: tokens.space[4],
                borderRadius: tokens.radius.md,
                border: `1px solid ${tokens.color.border}`,
                background: tokens.color.surfaceSunken,
              }}
            >
              {steps.map((step, index) => (
                <div key={step.title} style={{ display: 'flex', alignItems: 'flex-start', gap: tokens.space[3] }}>
                  <div
                    aria-hidden
                    style={{
                      flex: '0 0 auto',
                      width: 28,
                      height: 28,
                      borderRadius: '50%',
                      display: 'inline-flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      background: tokens.color.accentSoft,
                      color: tokens.color.accent,
                      fontSize: tokens.fontSize.sm,
                      fontWeight: tokens.fontWeight.semibold,
                    }}
                  >
                    {index + 1}
                  </div>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 2, minWidth: 0 }}>
                    <Text style={{ color: tokens.color.text, fontSize: tokens.fontSize.base, fontWeight: tokens.fontWeight.medium }}>
                      {step.title}
                    </Text>
                    <Text style={{ ...subtleLabel, lineHeight: 1.6 }}>{step.detail}</Text>
                  </div>
                  <span aria-hidden style={{ color: tokens.color.textMuted, marginLeft: 'auto' }}>
                    {step.icon}
                  </span>
                </div>
              ))}
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: tokens.space[2] }}>
              <Button
                type="primary"
                size="large"
                block
                icon={<PlusOutlined />}
                onClick={() => navigate('/register')}
              >
                申请创建租户
              </Button>
              <Button size="large" block onClick={() => navigate('/platform/login')}>
                平台管理登录 <ArrowRightOutlined />
              </Button>
              <Button type="link" size="small" icon={<ReloadOutlined />} onClick={() => void loadDirectory()}>
                我刚开通了租户，刷新列表
              </Button>
            </div>
          </div>
        ) : null}

        {hasTenants ? (
          <>
            <Form<LoginValues>
              form={form}
              layout="vertical"
              onFinish={(v) => void onFinish(v)}
              size="large"
            >
              <Form.Item
                name="tenant"
                label={<span style={subtleLabel}>租户</span>}
                extra={
                  <span style={{ color: tokens.color.textMuted, fontSize: tokens.fontSize.xs }}>
                    输入租户标识或名称的前两个字符即可检索 · 默认不显示租户清单 ·
                    平台管理员请用页面底部的「平台管理登录」
                  </span>
                }
                rules={[{ required: true, message: '请选择要登录的租户' }]}
              >
                <Select
                  // The tenant list is **hidden until the reader types**: a
                  // login page that lists every tenant on the platform hands
                  // the tenant directory to anybody who opens it. Two
                  // characters are enough to narrow it down.
                  placeholder="输入租户标识或名称的前两个字符开始检索"
                  showSearch
                  // The options are filtered in the component (see
                  // `visibleTenantOptions`); AntD must not filter again.
                  filterOption={false}
                  searchValue={tenantSearch}
                  onSearch={setTenantSearch}
                  onClear={() => setTenantSearch('')}
                  autoClearSearchValue={false}
                  notFoundContent={
                    tenantQueryLongEnough
                      ? '没有匹配的租户，请更换名称或标识'
                      : `输入至少 ${MIN_TENANT_QUERY} 个字符以检索租户`
                  }
                  loading={directoryLoading}
                  options={visibleTenantOptions}
                  suffixIcon={<BankOutlined style={{ color: tokens.color.textMuted }} />}
                  optionRender={(option) => (
                    <div
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: tokens.space[3],
                      }}
                    >
                      <span>{option.data.tenant.name}{option.data.disabled ? '（已停用）' : ''}</span>
                      <span
                        style={{
                          fontFamily: tokens.font.mono,
                          fontSize: tokens.fontSize.xs,
                          color: tokens.color.textMuted,
                        }}
                      >
                        {option.data.tenant.id}
                      </span>
                    </div>
                  )}
                />
              </Form.Item>

              <Form.Item
                name="username"
                label={<span style={subtleLabel}>用户名</span>}
                rules={[{ required: true, message: '请输入用户名' }]}
              >
                <Input
                  prefix={<UserOutlined style={{ color: tokens.color.textMuted }} />}
                  placeholder="用户名"
                  aria-label="用户名"
                  autoComplete="username"
                />
              </Form.Item>
              <Form.Item
                name="password"
                label={<span style={subtleLabel}>密码</span>}
                rules={[{ required: true, message: '请输入密码' }]}
              >
                <Input.Password
                  prefix={<LockOutlined style={{ color: tokens.color.textMuted }} />}
                  placeholder="密码"
                  aria-label="密码"
                  autoComplete="current-password"
                />
              </Form.Item>
              <Form.Item style={{ marginBottom: tokens.space[3] }}>
                <Button type="primary" htmlType="submit" loading={loading} block size="large">
                  登录
                </Button>
              </Form.Item>
            </Form>

            <div
              style={{
                paddingTop: tokens.space[4],
                borderTop: `1px solid ${tokens.color.border}`,
                textAlign: 'center',
                color: tokens.color.textMuted,
                fontSize: tokens.fontSize.sm,
                fontFamily: tokens.font.mono,
              }}
            >
              <div>账号由管理员创建 · 没有默认账号</div>
              <div style={{ marginTop: tokens.space[1] }}>首次使用请先走一遍初始化向导</div>
            </div>
          </>
        ) : null}
      </div>

      <div style={{ position: 'relative', textAlign: 'center' }}>
        <Link
          to="/platform/login"
          style={{
            color: tokens.color.accent,
            fontSize: tokens.fontSize.base,
            fontWeight: tokens.fontWeight.medium,
          }}
        >
          平台管理登录 <ArrowRightOutlined />
        </Link>
        <div
          style={{
            marginTop: tokens.space[1],
            color: tokens.color.textMuted,
            fontSize: tokens.fontSize.xs,
          }}
        >
          平台管理员从这里进入平台层
        </div>
      </div>

      {hasTenants ? (
        <div style={{ position: 'relative', textAlign: 'center' }}>
          <Link
            to="/register"
            style={{
              color: tokens.color.accent,
              fontSize: tokens.fontSize.base,
              fontWeight: tokens.fontWeight.medium,
            }}
          >
            还没有租户？申请创建 <ArrowRightOutlined />
          </Link>
          <div
            style={{
              marginTop: tokens.space[1],
              color: tokens.color.textMuted,
              fontSize: tokens.fontSize.xs,
            }}
          >
            提交申请后由平台管理员审核，通过之后才能登录使用
          </div>
        </div>
      ) : null}
    </div>
  );
}
