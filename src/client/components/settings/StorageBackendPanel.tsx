import { useCallback, useEffect, useState } from 'react';
import { App, Button, Form, Input, Segmented, Space, Switch, Typography } from 'antd';
import { CloudServerOutlined, DatabaseOutlined } from '@ant-design/icons';
import { storageSettingsApi } from '@/api/storageSettings';
import { Panel } from '@/components/ui';
import { tokens } from '@/theme/tokens';
import type { StorageSettings } from '@/types';
import { describeError } from '@/utils/errors';

const { Text } = Typography;

interface S3FormValues {
  s3_endpoint: string;
  s3_bucket: string;
  s3_region: string;
  s3_prefix: string;
  s3_access_key: string;
  s3_secret_key: string;
  s3_path_style: boolean;
}

const LABEL = { color: tokens.color.textMuted, fontSize: tokens.fontSize.sm } as const;

/**
 * Tenant storage backend: platform filesystem or an S3-compatible store.
 * A tenant uses one or the other for new writes; switching does not move
 * existing files, so the operator is told that explicitly.
 */
export default function StorageBackendPanel(): JSX.Element {
  const { message } = App.useApp();
  const [settings, setSettings] = useState<StorageSettings | null>(null);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [form] = Form.useForm<S3FormValues>();

  const load = useCallback(async (): Promise<void> => {
    setLoading(true);
    try {
      const value = await storageSettingsApi.get();
      setSettings(value);
      form.setFieldsValue({
        s3_endpoint: value.s3_endpoint ?? '',
        s3_bucket: value.s3_bucket ?? '',
        s3_region: value.s3_region || 'us-east-1',
        s3_prefix: value.s3_prefix ?? '',
        s3_access_key: '',
        s3_secret_key: '',
        s3_path_style: value.s3_path_style,
      });
    } catch (e: unknown) {
      message.error(describeError(e, '读取存储配置失败'));
    } finally {
      setLoading(false);
    }
  }, [form, message]);

  useEffect(() => {
    void load();
  }, [load]);

  const saveBackend = async (backend: 'local' | 's3'): Promise<void> => {
    setSaving(true);
    try {
      const values = await form.validateFields();
      const change: Record<string, unknown> = { storage_backend: backend };
      if (backend === 's3') {
        Object.assign(change, {
          s3_endpoint: values.s3_endpoint,
          s3_bucket: values.s3_bucket,
          s3_region: values.s3_region,
          s3_prefix: values.s3_prefix,
          s3_path_style: values.s3_path_style,
        });
        if (values.s3_access_key) change.s3_access_key = values.s3_access_key;
        if (values.s3_secret_key) change.s3_secret_key = values.s3_secret_key;
      }
      setSettings(await storageSettingsApi.save(change as Partial<StorageSettings>));
      message.success(backend === 's3' ? '已切换到 S3 兼容存储' : '已切换回平台存储');
    } catch (e: unknown) {
      message.error(describeError(e, '保存存储配置失败'));
    } finally {
      setSaving(false);
    }
  };

  const onTest = async (): Promise<void> => {
    setTesting(true);
    try {
      const result = await storageSettingsApi.test();
      if (result.ok) message.success('S3 连接正常，bucket 可访问');
      else message.error(result.reason || 'S3 连接失败');
    } catch (e: unknown) {
      message.error(describeError(e, 'S3 连接测试失败'));
    } finally {
      setTesting(false);
    }
  };

  return (
    <Panel
      title={
        <Space size="small" align="center">
          <CloudServerOutlined style={{ color: tokens.color.accent }} />
          <span style={{ color: tokens.color.text }}>存储后端</span>
        </Space>
      }
    >
      <Text style={LABEL}>新写入的文件存在哪里；两者二选一，切换不会搬运已有文件。</Text>
      <div style={{ marginTop: tokens.space[3] }}>
        <Segmented<StorageSettings['storage_backend']>
          value={settings?.storage_backend ?? 'local'}
          disabled={loading || saving}
          onChange={(value) => void saveBackend(value)}
          options={[
            { label: '平台存储', value: 'local', icon: <DatabaseOutlined /> },
            { label: 'S3 兼容对象存储', value: 's3', icon: <CloudServerOutlined /> },
          ]}
        />
      </div>
      {settings?.storage_backend === 's3' ? (
        <Form form={form} layout="vertical" style={{ marginTop: tokens.space[4] }}>
          <Form.Item name="s3_endpoint" label={<span style={LABEL}>服务端地址</span>}>
            <Input placeholder="https://oss-cn-hangzhou.aliyuncs.com" />
          </Form.Item>
          <Form.Item name="s3_bucket" label={<span style={LABEL}>Bucket</span>}>
            <Input placeholder="my-dam-assets" />
          </Form.Item>
          <Form.Item name="s3_region" label={<span style={LABEL}>Region</span>}>
            <Input placeholder="us-east-1" />
          </Form.Item>
          <Form.Item name="s3_prefix" label={<span style={LABEL}>对象键前缀</span>}>
            <Input placeholder="dam" />
          </Form.Item>
          <Form.Item name="s3_access_key" label={<span style={LABEL}>Access Key</span>}>
            <Input placeholder={settings.s3_access_key_set ? '已配置，留空表示不改' : '输入 Access Key'} />
          </Form.Item>
          <Form.Item name="s3_secret_key" label={<span style={LABEL}>Secret Key</span>}>
            <Input.Password
              placeholder={settings.s3_secret_key_set ? '已配置，留空表示不改' : '输入 Secret Key'}
              autoComplete="new-password"
            />
          </Form.Item>
          <Form.Item name="s3_path_style" label={<span style={LABEL}>路径风格</span>} valuePropName="checked">
            <Switch />
          </Form.Item>
          <Space>
            <Button type="primary" loading={saving} onClick={() => void saveBackend('s3')}>
              保存 S3 配置
            </Button>
            <Button loading={testing} onClick={() => void onTest()}>
              测试连接
            </Button>
          </Space>
        </Form>
      ) : null}
    </Panel>
  );
}
