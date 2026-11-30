import { useCallback, useEffect, useState } from 'react';
import {
  App,
  Button,
  Form,
  Input,
  InputNumber,
  Modal,
  Popconfirm,
  Select,
  Space,
  Switch,
  Typography,
} from 'antd';
import {
  ExclamationCircleOutlined,
  GlobalOutlined,
  LinkOutlined,
  MailOutlined,
  PoweroffOutlined,
  SaveOutlined,
  SettingOutlined,
} from '@ant-design/icons';
import { platformApi } from '@/api/platform';
import { systemApi } from '@/api/system';
import { PageHeader, Panel, StateBlock } from '@/components/ui';
import { tokens } from '@/theme/tokens';
import type { PlatformSettingsUpdate } from '@/types';
import { describeError } from '@/utils/errors';

/**
 * 平台设置 — 平台名称、邮件通知，以及实例自己的地址与跨域白名单。
 *
 * 访问域名不是装饰：服务端生成的绝对链接（下载链接、MCP 客户端要填的地址）
 * 都从它来，界面上的「API 基础地址」也是它。以前它是环境变量里的
 * `APP_BASE_URL`，改一次要重启一次；现在是这里的一个字段，保存即生效。
 *
 * 跨域白名单同理。它说的是「谁可以调用这个实例」——默认是没有人，界面和
 * 实例自己同源，不需要跨域。访问域名本身永远在允许之列：界面就是从那里
 * 来的，它当然能调用自己。
 *
 * 邮件通知用于给平台管理员发送租户注册审批邮件。SMTP 密码是只写字段：
 * 读取接口只回传 `smtp_password_set` 布尔值，绝不回传明文，所以这里永远
 * 不预填密码——留空表示保持原值，显式点击「清除已保存密码」才发送空串。
 */

const { Text } = Typography;

// Functions so a theme switch is visible without a page reload.
const LABEL_STYLE = () => ({
  color: tokens.color.textMuted,
  fontSize: tokens.fontSize.sm,
});

const HELP_STYLE = () => ({
  color: tokens.color.textMuted,
  fontSize: tokens.fontSize.xs,
});

/** 表单里的值形状。smtp_password 是纯写入字段，读取时始终置空。 */
interface SettingsFormValues {
  platform_name: string;
  access_domain: string;
  cors_origins: string[];
  smtp_host: string;
  smtp_port: number | null;
  smtp_secure: boolean;
  smtp_user: string;
  smtp_password: string;
  smtp_from: string;
  admin_emails: string[];
}

export default function Settings(): JSX.Element {
  const [form] = Form.useForm<SettingsFormValues>();
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<Error | undefined>();
  /** GET 只告诉我们密码是否配置过，不告诉我们密码是什么。 */
  const [smtpPasswordSet, setSmtpPasswordSet] = useState(false);
  /** 用户显式要求清除密码；与「留空表示不改」区分开。 */
  const [clearPassword, setClearPassword] = useState(false);
  /** 关闭实例的请求进行中，防止重复提交。 */
  const [shuttingDown, setShuttingDown] = useState(false);
  /** SMTP 试发对话框：先填收件人，再明确告知测试结果只证明“服务器已接收”。 */
  const [testOpen, setTestOpen] = useState(false);
  const [testTo, setTestTo] = useState('');
  const [testing, setTesting] = useState(false);
  const { message } = App.useApp();

  const load = useCallback(async (): Promise<void> => {
    setLoading(true);
    try {
      const settings = await platformApi.settings();
      form.setFieldsValue({
        platform_name: settings.platform_name ?? '',
        access_domain: settings.access_domain,
        cors_origins: settings.cors_origins,
        smtp_host: settings.smtp_host ?? '',
        smtp_port: settings.smtp_port,
        smtp_secure: settings.smtp_secure ?? false,
        smtp_user: settings.smtp_user ?? '',
        // 永不预填密码：接口只回传是否设置过的标志。
        smtp_password: '',
        smtp_from: settings.smtp_from ?? '',
        admin_emails: settings.admin_emails ?? [],
      });
      setSmtpPasswordSet(settings.smtp_password_set === true);
      setClearPassword(false);
      setError(undefined);
    } catch (e: unknown) {
      setError(new Error(describeError(e, '读取平台设置失败')));
    } finally {
      setLoading(false);
    }
  }, [form]);

  useEffect(() => {
    void load();
  }, [load]);

  /** Prefill from the form for convenience; the server always uses saved values. */
  const openTestDialog = (): void => {
    const emails = form.getFieldValue('admin_emails') as string[] | undefined;
    setTestTo(emails?.[0] ?? (form.getFieldValue('smtp_user') as string | undefined) ?? '');
    setTestOpen(true);
  };

  const onTestEmail = async (): Promise<void> => {
    setTesting(true);
    try {
      const result = await platformApi.testEmail(testTo);
      if (!result.ok) {
        message.error(result.reason || '测试邮件发送失败');
        return;
      }
      setTestOpen(false);
      const rejected = result.rejected ?? [];
      if (rejected.length > 0) {
        message.warning(`服务器拒绝了这些收件人：${rejected.join('、')}`);
        return;
      }
      message.success('测试邮件已被 SMTP 服务器接收；请到收件箱确认（可能落在垃圾邮件）');
    } catch (e: unknown) {
      message.error(describeError(e, '测试邮件发送失败'));
    } finally {
      setTesting(false);
    }
  };

  const onFinish = async (values: SettingsFormValues): Promise<void> => {
    setSaving(true);
    try {
      const change: PlatformSettingsUpdate = {
        platform_name: (values.platform_name ?? '').trim(),
        access_domain: (values.access_domain ?? '').trim(),
        cors_origins: values.cors_origins ?? [],
        smtp_host: (values.smtp_host ?? '').trim(),
        smtp_secure: values.smtp_secure ?? false,
        smtp_user: (values.smtp_user ?? '').trim(),
        smtp_from: (values.smtp_from ?? '').trim(),
        admin_emails: values.admin_emails ?? [],
      };
      if (values.smtp_port != null) {
        change.smtp_port = values.smtp_port;
      }

      const password = values.smtp_password ?? '';
      if (password) {
        // 填了新密码才覆盖；空串只在显式要求清除时发送。
        change.smtp_password = password;
      } else if (clearPassword) {
        change.smtp_password = '';
      }

      const saved = await platformApi.saveSettings(change);
      form.setFieldsValue({
        platform_name: saved.platform_name ?? '',
        access_domain: saved.access_domain,
        cors_origins: saved.cors_origins,
        smtp_host: saved.smtp_host ?? '',
        smtp_port: saved.smtp_port,
        smtp_secure: saved.smtp_secure ?? false,
        smtp_user: saved.smtp_user ?? '',
        // 保存成功后立刻清空密码输入框，明文只存在于这一次请求里。
        smtp_password: '',
        smtp_from: saved.smtp_from ?? '',
        admin_emails: saved.admin_emails ?? [],
      });
      setSmtpPasswordSet(saved.smtp_password_set === true);
      setClearPassword(false);
      message.success('已保存，立即生效');
    } catch (e: unknown) {
      message.error(describeError(e, '保存平台设置失败'));
    } finally {
      setSaving(false);
    }
  };

  /**
   * 危险操作：关闭整个实例。成功后只提示，不跳转——服务已停止，跳转也加载不出页面。
   */
  const onShutdown = async (): Promise<void> => {
    setShuttingDown(true);
    try {
      await systemApi.shutdown();
      message.success('实例正在停止…');
    } catch (e: unknown) {
      message.error(describeError(e, '关闭实例失败'));
    } finally {
      setShuttingDown(false);
    }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: tokens.space[5] }}>
      <PageHeader
        title="设置"
        subtitle="平台名称、邮件通知，以及这个实例对外的地址与跨域白名单。改完立即生效，不用重启"
        extra={
          <Button icon={<SaveOutlined />} loading={saving} onClick={() => void form.submit()}>
            保存
          </Button>
        }
      />

      {error && !loading ? (
        <StateBlock
          status="error"
          title="平台设置加载失败"
          error={error}
          errorFallback="无法读取平台设置"
          onRetry={() => void load()}
        />
      ) : (
        <Form
          form={form}
          layout="vertical"
          onFinish={(v) => void onFinish(v)}
          disabled={loading}
        >
          <Panel
            title={
              <Space size="small" align="center">
                <SettingOutlined style={{ color: tokens.color.accent }} />
                <span style={{ color: tokens.color.text }}>常规</span>
              </Space>
            }
          >
            <Form.Item
              name="platform_name"
              label={<span style={LABEL_STYLE()}>平台名称</span>}
              extra={
                <span style={HELP_STYLE()}>
                  显示在界面与通知邮件标题里的名字，例如「数字资产管理平台」。
                </span>
              }
            >
              <Input placeholder="数字资产管理平台" aria-label="平台名称" allowClear />
            </Form.Item>
          </Panel>

          <div style={{ height: tokens.space[5] }} />

          <Panel
            title={
              <div style={{ display: 'flex', alignItems: 'center', gap: tokens.space[2] }}>
                <Space size="small" align="center">
                  <MailOutlined style={{ color: tokens.color.accent }} />
                  <span style={{ color: tokens.color.text }}>邮件通知</span>
                </Space>
                <div style={{ flex: 1 }} />
                <Button size="small" icon={<MailOutlined />} onClick={openTestDialog}>
                  发送测试邮件
                </Button>
              </div>
            }
          >
            <Form.Item
              name="smtp_host"
              label={<span style={LABEL_STYLE()}>SMTP 服务器</span>}
              extra={<span style={HELP_STYLE()}>发件邮件服务器的主机名，例如 smtp.example.com。</span>}
            >
              <Input placeholder="smtp.example.com" aria-label="SMTP 服务器" allowClear />
            </Form.Item>

            <Form.Item
              name="smtp_port"
              label={<span style={LABEL_STYLE()}>端口</span>}
              extra={<span style={HELP_STYLE()}>常用端口：587（STARTTLS）或 465（SSL）。</span>}
            >
              <InputNumber
                min={1}
                max={65535}
                style={{ width: '100%' }}
                placeholder="587"
                aria-label="SMTP 端口"
              />
            </Form.Item>

            <Form.Item
              name="smtp_secure"
              label={<span style={LABEL_STYLE()}>使用 SSL/TLS</span>}
              valuePropName="checked"
              extra={
                <span style={HELP_STYLE()}>
                  开启表示连接时直接使用 SSL/TLS（通常配合 465 端口）；关闭则由服务器协商加密。
                </span>
              }
            >
              <Switch aria-label="使用 SSL/TLS" />
            </Form.Item>

            <Form.Item
              name="smtp_user"
              label={<span style={LABEL_STYLE()}>用户名</span>}
              extra={<span style={HELP_STYLE()}>登录 SMTP 服务器的用户名，一般是邮箱地址。</span>}
            >
              <Input placeholder="noreply@example.com" aria-label="SMTP 用户名" allowClear />
            </Form.Item>

            <Form.Item
              name="smtp_password"
              label={<span style={LABEL_STYLE()}>密码</span>}
              extra={
                <div style={{ display: 'flex', flexDirection: 'column', gap: tokens.space[1] }}>
                  <span style={HELP_STYLE()}>
                    {smtpPasswordSet
                      ? clearPassword
                        ? '保存后将清除已保存的密码。'
                        : '已配置密码。留空表示保持原值；填写新密码才会覆盖。'
                      : '留空表示不设置密码。明文不会在读取时回传。'}
                  </span>
                  {smtpPasswordSet && !clearPassword && (
                    <Button
                      type="link"
                      danger
                      size="small"
                      style={{ alignSelf: 'flex-start', padding: 0, height: 'auto' }}
                      onClick={() => setClearPassword(true)}
                    >
                      清除已保存密码
                    </Button>
                  )}
                  {clearPassword && (
                    <Button
                      type="link"
                      size="small"
                      style={{ alignSelf: 'flex-start', padding: 0, height: 'auto' }}
                      onClick={() => setClearPassword(false)}
                    >
                      撤销清除
                    </Button>
                  )}
                </div>
              }
            >
              <Input.Password
                placeholder={smtpPasswordSet ? '已配置，留空表示不改' : '输入 SMTP 密码'}
                autoComplete="new-password"
                aria-label="SMTP 密码"
              />
            </Form.Item>

            <Form.Item
              name="smtp_from"
              label={<span style={LABEL_STYLE()}>发件人地址</span>}
              extra={<span style={HELP_STYLE()}>通知邮件显示的发件人，例如「平台 &lt;noreply@example.com&gt;」。</span>}
            >
              <Input placeholder="noreply@example.com" aria-label="发件人地址" allowClear />
            </Form.Item>

            <Form.Item
              name="admin_emails"
              label={<span style={LABEL_STYLE()}>管理员邮箱</span>}
              extra={
                <span style={HELP_STYLE()}>
                  这些邮箱会收到租户注册审批通知。输入邮箱后回车即可添加，可填多个。
                </span>
              }
            >
              <Select
                mode="tags"
                allowClear
                placeholder="输入邮箱后回车，例如 admin@example.com"
                aria-label="管理员邮箱"
                tokenSeparators={[',', '，', ' ']}
                open={false}
                suffixIcon={null}
                style={{ width: '100%' }}
              />
            </Form.Item>
          </Panel>

          <div style={{ height: tokens.space[5] }} />

          <Panel
            title={
              <Space size="small" align="center">
                <GlobalOutlined style={{ color: tokens.color.accent }} />
                <span style={{ color: tokens.color.text }}>访问域名</span>
              </Space>
            }
          >
            <Form.Item
              name="access_domain"
              label={<span style={LABEL_STYLE()}>对外地址</span>}
              extra={
                <span style={{ color: tokens.color.textMuted, fontSize: tokens.fontSize.xs }}>
                  这个实例被访问的地址。下载链接、MCP 客户端要填的地址、界面上的「API
                  基础地址」都从它来。留空则按当前请求推导 —— 链接只在发起请求的浏览器里能用
                </span>
              }
            >
              <Input
                prefix={<LinkOutlined style={{ color: tokens.color.textMuted }} />}
                placeholder="https://dam.example.com"
                aria-label="对外地址"
                allowClear
              />
            </Form.Item>
          </Panel>

          <div style={{ height: tokens.space[5] }} />

          <Panel
            title={
              <Space size="small" align="center">
                <LinkOutlined style={{ color: tokens.color.accent }} />
                <span style={{ color: tokens.color.text }}>允许的跨域来源</span>
              </Space>
            }
          >
            <Form.Item
              name="cors_origins"
              label={<span style={LABEL_STYLE()}>来源</span>}
              extra={
                <span style={{ color: tokens.color.textMuted, fontSize: tokens.fontSize.xs }}>
                  这些来源的页面可以用浏览器直接调用这个实例的接口。访问域名本身永远在允许之列。
                  留空表示只有同源能调用 —— 这是默认，也是最安全的
                </span>
              }
            >
              <Select
                mode="tags"
                allowClear
                placeholder="输入来源后回车，例如 https://console.example.com"
                aria-label="允许的跨域来源"
                tokenSeparators={[',', '，', ' ']}
                open={false}
                suffixIcon={null}
                style={{ width: '100%' }}
              />
            </Form.Item>
          </Panel>

          <div style={{ height: tokens.space[5] }} />

          <Panel>
            <Text style={{ color: tokens.color.textMuted, fontSize: tokens.fontSize.sm }}>
              访问域名与跨域白名单以前在环境变量里（APP_BASE_URL / CORS_ORIGINS），改一次要重启一次。
              现在它们在这里，改完立即生效。
            </Text>
          </Panel>
        </Form>
      )}

      <Panel
        as="aside"
        title={
          <Space size="small" align="center">
            <ExclamationCircleOutlined style={{ color: tokens.color.danger }} />
            <span style={{ color: tokens.color.danger }}>关闭实例</span>
          </Space>
        }
        style={{ borderColor: tokens.color.danger, background: tokens.color.dangerFaint }}
      >
        <div style={{ display: 'flex', flexDirection: 'column', gap: tokens.space[3] }}>
          <Text style={{ color: tokens.color.textMuted, fontSize: tokens.fontSize.sm }}>
            关闭后整个服务会立即停止，所有用户都会失去访问，直到有人重新启动这个实例为止。
            执行前请确认没有正在进行的任务。
          </Text>
          <div>
            <Popconfirm
              title="确定关闭整个实例？"
              description="所有用户都会失去访问，需要有人重新启动才能恢复。"
              okText="关闭"
              cancelText="取消"
              okButtonProps={{ danger: true, loading: shuttingDown }}
              onConfirm={() => void onShutdown()}
            >
              <Button danger icon={<PoweroffOutlined />} loading={shuttingDown}>
                关闭实例
              </Button>
            </Popconfirm>
          </div>
        </div>
      </Panel>

      <Modal
        open={testOpen}
        title="发送 SMTP 测试邮件"
        okText="发送"
        cancelText="取消"
        confirmLoading={testing}
        onCancel={() => setTestOpen(false)}
        onOk={() => void onTestEmail()}
      >
        <div style={{ display: 'flex', flexDirection: 'column', gap: tokens.space[3] }}>
          <Text style={{ color: tokens.color.textMuted, fontSize: tokens.fontSize.sm }}>
            使用当前<strong>已保存</strong>的 SMTP 配置发送；若刚改动了表单，请先保存再测试。
            “已被服务器接收”不代表一定送达收件箱，请检查收件箱与垃圾邮件。
          </Text>
          <Input
            value={testTo}
            onChange={(e) => setTestTo(e.target.value)}
            placeholder="admin@example.com"
            aria-label="测试收件邮箱"
            type="email"
          />
        </div>
      </Modal>
    </div>
  );
}
