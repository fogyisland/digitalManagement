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
import { tokens } from '@/theme/tokens';
import { describeError } from '@/utils/errors';
import type { TenantRegisterPayload } from '@/types';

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
  const [form] = Form.useForm<TenantRegisterPayload>();

  const onFinish = async (values: TenantRegisterPayload): Promise<void> => {
    setLoading(true);
    setError(null);
    setSuccessMessage(null);
    try {
      const response = await authApi.registerTenant(values);
      setSuccessMessage(response.message || '租户申请已经登记，请等待平台管理员审核。');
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
          <div
            aria-hidden
            style={{
              width: 40,
              height: 40,
              borderRadius: tokens.radius.md,
              background: `linear-gradient(135deg, ${tokens.color.accent} 0%, ${tokens.color.comfyui} 100%)`,
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              fontWeight: tokens.fontWeight.bold,
              color: tokens.color.onAccent,
              fontSize: 18,
            }}
          >
            D
          </div>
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
