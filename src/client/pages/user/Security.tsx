/**
 * 个人中心 · 安全
 *
 * 改密码，以及解释改完之后会发生什么。这一段以前在「偏好设置」里，和存储
 * 后端、Webhook 混在一起；它们是租户的，密码是个人的，混在一起会让人以为
 * 密码是租户的。
 */

import { useState } from 'react';
import { App, Button, Form, Input, Typography } from 'antd';
import { LockOutlined } from '@ant-design/icons';
import { authApi } from '@/api/auth';
import { useAuthStore } from '@/stores/authStore';
import { PageHeader, Panel } from '@/components/ui';
import { tokens } from '@/theme/tokens';
import { describeError } from '@/utils/errors';
import { Note } from './bits';

const { Text } = Typography;

interface PasswordFormValues {
  old_password: string;
  new_password: string;
  confirm: string;
}

export default function ProfileSecurity(): JSX.Element {
  const { message } = App.useApp();
  const [form] = Form.useForm<PasswordFormValues>();
  const [saving, setSaving] = useState(false);
  const user = useAuthStore((s) => s.user);

  const onSubmit = async (): Promise<void> => {
    const values = await form.validateFields().catch(() => null);
    if (!values) return;
    setSaving(true);
    try {
      await authApi.changePassword(values.old_password, values.new_password);
      message.success('密码已更新，其他设备上的登录已失效');
      form.resetFields();
    } catch (e: unknown) {
      message.error(describeError(e, '修改密码失败'));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: tokens.space[5] }}>
      <PageHeader title="安全" subtitle="密码" />

      <Panel
        as="section"
        title={
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: tokens.space[2] }}>
            <LockOutlined style={{ color: tokens.color.accent }} />
            <span>修改密码</span>
          </span>
        }
      >
        <Form<PasswordFormValues> form={form} layout="vertical" style={{ maxWidth: 420 }}>
          {/* Chrome 要求含密码框的表单里有一个用户名字段，密码管理器才能把新密码
              记到这个账号上；没有它，存下来的密码不知道属于谁，登录框也就填不回去。
              账号就是当前登录的人，名字已经知道了，所以这个字段对人和键盘都不可见。
              必须是 type="text"：type="hidden" 在 Chrome 眼里不算用户名字段。 */}
          <input
            type="text"
            name="username"
            autoComplete="username"
            value={user?.username ?? ''}
            readOnly
            hidden
          />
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
          <Button type="primary" loading={saving} onClick={() => void onSubmit()}>
            更新密码
          </Button>
        </Form>

        <div style={{ marginTop: tokens.space[4], maxWidth: 520 }}>
          <Note>
            改完密码后，<strong>其他设备</strong>上的登录会立即失效——那是旧密码换来的会话。
            当前这个会话保持登录，不会把你踢出去。
          </Note>
        </div>
      </Panel>

      <Panel as="section" title="账号被停用或删除时">
        <Note>
          账号一旦被停用，这个账号签发的 API Key 和 MCP 令牌会一起失效——
          凭据说的是「这个人」，人不在了，凭据也就不该还能用。
        </Note>
        <div style={{ marginTop: tokens.space[2] }}>
          <Note>
            如果需要重新启用，请联系你的租户管理员。恢复账号不会恢复它以前的
            凭据：那些 Key 已经作废，需要重新申请。
          </Note>
        </div>
      </Panel>
    </div>
  );
}