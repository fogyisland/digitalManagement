/**
 * TenantRegister — the public door for asking for a new tenant.
 *
 * This is not a sign-up that opens a tenant: it files an *application*. The
 * platform administrator reviews it and notifies the applicant's email; until
 * they approve it the tenant is not usable, and nobody can sign into it. The
 * page says that plainly before the reader spends time on the form.
 *
 * The server answers 201 with `{ ok: true, status: 'pending', message }` and
 * **no token** — there is no session to store and nowhere to navigate on
 * success. The answer is shown in place and the form is cleared.
 *
 * Design tokens only — no legacy classes, no raw colours.
 */
import { useState } from 'react';
import { Alert, Button, Form, Input, Typography } from 'antd';
import {
  ArrowLeftOutlined,
  BankOutlined,
  LockOutlined,
  MailOutlined,
  UserOutlined,
} from '@ant-design/icons';
import { Link } from 'react-router-dom';
import { authApi } from '@/api/auth';
import { ProductLogo } from '@/components/ui';
import { tokens } from '@/theme/tokens';
import { describeError } from '@/utils/errors';
import type { TenantRegisterPayload, TenantRegistrationStatusView } from '@/types';

const { Text, Title } = Typography;

/** The server's password rule, kept in one place so the hint and rule agree. */
const MIN_PASSWORD_LENGTH = 10;

/** Lowercase ASCII letters, digits and inner hyphens — the server's slug rule. */
const SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/**
 * The two refusals the server words in English. Everything else already
 * arrives in Chinese and goes straight through `describeError`.
 */
const CONFLICT_MESSAGES: Record<string, string> = {
  TENANT_EXISTS: '该租户名称或标识已被占用，请换一个再提交',
  REGISTRATION_EXISTS: '该租户名称或标识已有待审核的申请，请等待审核结果',
};

export default function TenantRegister(): JSX.Element {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);
  /** 提交后显示一次：编号与查询凭证。两者都要妥善保存。 */
  const [receipt, setReceipt] = useState<{ id: string; token: string } | null>(null);
  /** 进度查询面板的可见性与表单。 */
  const [statusOpen, setStatusOpen] = useState(false);
  const [statusForm] = Form.useForm<{ id: string; status_token: string }>();
  const [statusLoading, setStatusLoading] = useState(false);
  const [statusError, setStatusError] = useState<string | null>(null);
  const [statusResult, setStatusResult] = useState<TenantRegistrationStatusView | null>(null);
  const [form] = Form.useForm<TenantRegisterPayload>();

  const onFinish = async (values: TenantRegisterPayload): Promise<void> => {
    setLoading(true);
    setError(null);
    setSuccessMessage(null);
    setReceipt(null);
    try {
      const response = await authApi.registerTenant(values);
      setSuccessMessage(response.message || '租户申请已经登记，请等待平台管理员审核。');
      setReceipt({ id: response.id, token: response.status_token });
      form.resetFields();
    } catch (e) {
      const code = (e as { response?: { data?: { code?: string } } } | null)?.response?.data?.code;
      setError(
        (code && CONFLICT_MESSAGES[code]) || describeError(e, '提交租户申请失败，请稍后重试'),
      );
    } finally {
      setLoading(false);
    }
  };

  const onCheckStatus = async (values: { id: string; status_token: string }): Promise<void> => {
    setStatusLoading(true);
    setStatusError(null);
    setStatusResult(null);
    try {
      setStatusResult(
        await authApi.tenantRegistrationStatus(values.id.trim(), values.status_token.trim()),
      );
    } catch (e: unknown) {
      setStatusError(describeError(e, '查询失败：请核对申请编号与查询凭证'));
    } finally {
      setStatusLoading(false);
    }
  };

  const statusLabel: Record<TenantRegistrationStatusView['status'], string> = {
    pending: '待审批',
    approved: '已通过',
    rejected: '已驳回',
  };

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
          width: 480,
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
              申请创建租户
            </Title>
            <Text style={{ color: tokens.color.textMuted, fontSize: tokens.fontSize.sm }}>
              Tenant Application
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
          租户申请
        </div>

        <Alert
          type="info"
          showIcon
          style={{ marginBottom: tokens.space[4] }}
          message="提交后是一份申请，不是立即开通"
          description={
            <div style={{ fontSize: tokens.fontSize.sm, lineHeight: 1.6 }}>
              <div>提交后系统会生成一份待审核的租户申请。</div>
              <div>平台管理员会审核，并把结果通知到下面的管理员邮箱。</div>
              <div>在审核通过之前，这个租户不能登录，也无法使用。</div>
            </div>
          }
        />

        {successMessage && (
          <Alert
            type="success"
            showIcon
            style={{ marginBottom: tokens.space[4] }}
            message="申请已提交"
            description={
              <div style={{ fontSize: tokens.fontSize.sm, lineHeight: 1.6 }}>
                <div>{successMessage}</div>
                {receipt && (
                  <div style={{ marginTop: tokens.space[2] }}>
                    <div>
                      申请编号：<Text code copyable>{receipt.id}</Text>
                    </div>
                    <div>
                      查询凭证：<Text code copyable>{receipt.token}</Text>
                    </div>
                    <Text style={{ color: tokens.color.textMuted }}>
                      这两项只显示这一次，请立即保存。邮件收不到时，可用它们在下方查询进度；凭证丢失后无法找回。
                    </Text>
                  </div>
                )}
                <div>审核结果会发到管理员邮箱；批准之前租户仍不可登录使用。</div>
              </div>
            }
          />
        )}

        {error && (
          <Alert
            type="error"
            showIcon
            style={{ marginBottom: tokens.space[4] }}
            message="申请提交失败"
            description={error}
          />
        )}

        <Form<TenantRegisterPayload>
          form={form}
          layout="vertical"
          onFinish={(v) => void onFinish(v)}
          size="large"
        >
          <Form.Item
            name="name"
            label={
              <span style={{ color: tokens.color.textMuted, fontSize: tokens.fontSize.sm }}>
                租户名称
              </span>
            }
            rules={[
              { required: true, message: '请输入租户名称' },
              { min: 2, max: 191, message: '租户名称长度必须在 2 到 191 之间' },
            ]}
          >
            <Input placeholder="例如：研发中心" aria-label="租户名称" autoComplete="off" />
          </Form.Item>

          <Form.Item
            name="slug"
            label={
              <span style={{ color: tokens.color.textMuted, fontSize: tokens.fontSize.sm }}>
                租户标识
              </span>
            }
            extra={
              <span style={{ color: tokens.color.textMuted, fontSize: tokens.fontSize.xs }}>
                小写字母、数字和中间的连字符，例如 rnd-center · 不能以连字符开头或结尾
              </span>
            }
            rules={[
              { required: true, message: '请输入租户标识' },
              {
                pattern: SLUG_PATTERN,
                message: '只能是小写字母、数字和中间的连字符，且不能以连字符开头或结尾',
              },
            ]}
          >
            <Input placeholder="rnd-center" aria-label="租户标识" autoComplete="off" />
          </Form.Item>

          <Form.Item
            name="admin_username"
            label={
              <span style={{ color: tokens.color.textMuted, fontSize: tokens.fontSize.sm }}>
                管理员用户名
              </span>
            }
            rules={[
              { required: true, message: '请输入管理员用户名' },
              { max: 191, message: '管理员用户名不能超过 191 个字符' },
            ]}
          >
            <Input
              prefix={<UserOutlined style={{ color: tokens.color.textMuted }} />}
              placeholder="管理员用户名"
              aria-label="管理员用户名"
              autoComplete="off"
            />
          </Form.Item>

          <Form.Item
            name="admin_email"
            label={
              <span style={{ color: tokens.color.textMuted, fontSize: tokens.fontSize.sm }}>
                管理员邮箱
              </span>
            }
            extra={
              <span style={{ color: tokens.color.textMuted, fontSize: tokens.fontSize.xs }}>
                审核结果会发送到这个邮箱
              </span>
            }
            rules={[
              { required: true, message: '请输入管理员邮箱' },
              { type: 'email', message: '请输入有效的邮箱地址' },
            ]}
          >
            <Input
              prefix={<MailOutlined style={{ color: tokens.color.textMuted }} />}
              placeholder="admin@example.com"
              aria-label="管理员邮箱"
              type="email"
              autoComplete="off"
            />
          </Form.Item>

          <Form.Item
            name="password"
            label={
              <span style={{ color: tokens.color.textMuted, fontSize: tokens.fontSize.sm }}>
                管理员密码
              </span>
            }
            rules={[
              { required: true, message: '请输入管理员密码' },
              { min: MIN_PASSWORD_LENGTH, message: `至少 ${MIN_PASSWORD_LENGTH} 位` },
              {
                validator: (_rule, value: string | undefined) => {
                  const text = value || '';
                  if (!text) return Promise.resolve();
                  if (!/[A-Za-z]/.test(text) || !/\d/.test(text)) {
                    return Promise.reject(new Error('必须同时包含字母和数字'));
                  }
                  return Promise.resolve();
                },
              },
            ]}
          >
            <Input.Password
              prefix={<LockOutlined style={{ color: tokens.color.textMuted }} />}
              placeholder={`至少 ${MIN_PASSWORD_LENGTH} 位，包含字母和数字`}
              aria-label="管理员密码"
              autoComplete="new-password"
            />
          </Form.Item>

          <Form.Item style={{ marginBottom: tokens.space[3] }}>
            <Button type="primary" htmlType="submit" loading={loading} block size="large">
              提交申请
            </Button>
          </Form.Item>
        </Form>

        <div
          style={{
            marginTop: tokens.space[4],
            paddingTop: tokens.space[4],
            borderTop: `1px solid ${tokens.color.border}`,
          }}
        >
          <Button type="link" style={{ padding: 0 }} onClick={() => setStatusOpen((v) => !v)}>
            {statusOpen ? '收起进度查询' : '已提交？查询申请进度'}
          </Button>
          {statusOpen && (
            <div style={{ marginTop: tokens.space[3] }}>
              <Text style={{ color: tokens.color.textMuted, fontSize: tokens.fontSize.sm }}>
                需要提交时返回的申请编号与查询凭证；两者缺一不可，邮箱不能替代凭证。
              </Text>
              <Form
                form={statusForm}
                layout="vertical"
                onFinish={(v) => void onCheckStatus(v)}
                style={{ marginTop: tokens.space[3] }}
              >
                <Form.Item
                  name="id"
                  label="申请编号"
                  rules={[{ required: true, message: '请输入申请编号' }]}
                >
                  <Input placeholder="提交后显示的申请编号" autoComplete="off" />
                </Form.Item>
                <Form.Item
                  name="status_token"
                  label="查询凭证"
                  rules={[{ required: true, message: '请输入查询凭证' }]}
                >
                  <Input.Password placeholder="提交后只显示一次的凭证" autoComplete="off" />
                </Form.Item>
                <Button type="primary" htmlType="submit" loading={statusLoading} block>
                  查询进度
                </Button>
              </Form>
              {statusError && (
                <Alert
                  type="error"
                  showIcon
                  style={{ marginTop: tokens.space[3] }}
                  message={statusError}
                />
              )}
              {statusResult && (
                <Alert
                  type={
                    statusResult.status === 'approved'
                      ? 'success'
                      : statusResult.status === 'rejected'
                        ? 'warning'
                        : 'info'
                  }
                  showIcon
                  style={{ marginTop: tokens.space[3] }}
                  message={`当前状态：${statusLabel[statusResult.status]}`}
                  description={
                    <div style={{ fontSize: tokens.fontSize.sm, lineHeight: 1.6 }}>
                      <div>租户名称：{statusResult.name}</div>
                      {statusResult.status === 'approved' && statusResult.tenant_id && (
                        <div>租户标识：{statusResult.tenant_id} · 现在可以到租户登录页登录</div>
                      )}
                      {statusResult.status === 'rejected' && (
                        <div>驳回原因：{statusResult.reject_reason || '未填写'}</div>
                      )}
                      {statusResult.status === 'pending' && <div>平台管理员正在审核，请稍后再查。</div>}
                    </div>
                  }
                />
              )}
            </div>
          )}
        </div>

        <div
          style={{
            paddingTop: tokens.space[4],
            borderTop: `1px solid ${tokens.color.border}`,
            color: tokens.color.textMuted,
            fontSize: tokens.fontSize.sm,
            lineHeight: 1.6,
          }}
        >
          管理员账号在租户审核通过后才会启用；重复提交同一租户标识的申请不会加快审核。
        </div>
      </div>

      <div style={{ position: 'relative', textAlign: 'center' }}>
        <Link
          to="/login"
          style={{
            color: tokens.color.textMuted,
            fontSize: tokens.fontSize.base,
          }}
        >
          <ArrowLeftOutlined /> 返回租户登录
        </Link>
      </div>
    </div>
  );
}
