import { useCallback, useEffect, useState } from 'react';
import { App, Button, Form, Input, Segmented, Space, Switch, Typography } from 'antd';
import { CloudServerOutlined, DatabaseOutlined, CloudOutlined } from '@ant-design/icons';
import { storageSettingsApi } from '@/api/storageSettings';
import { Panel } from '@/components/ui';
import { tokens } from '@/theme/tokens';
import type { StorageSettings } from '@/types';
import { describeError } from '@/utils/errors';

const { Text } = Typography;

interface ProviderValues {
  s3_endpoint: string;
  s3_bucket: string;
  s3_region: string;
  s3_prefix: string;
  s3_access_key: string;
  s3_secret_key: string;
  s3_path_style: boolean;
  azure_account: string;
  azure_container: string;
  azure_key: string;
  azure_suffix: string;
  azure_prefix: string;
  baidu_app_name: string;
  baidu_app_key: string;
  baidu_app_secret: string;
  baidu_refresh_token: string;
  baidu_prefix: string;
}

// The label style is read inside the component, not cached here: a module-level
// constant keeps whatever palette was live when the module first loaded, so in
// light mode every field label would still be the dark theme's colour.
function labelStyle(): React.CSSProperties {
  return { color: tokens.color.textMuted, fontSize: tokens.fontSize.sm };
}

/** The name an operator reads for a backend. */
const BACKEND_LABELS: Record<StorageSettings['storage_backend'], string> = {
  local: '平台存储',
  s3: 'S3 / OSS',
  azure: 'Azure Blob',
  baidu: '百度网盘',
};

function labelOf(backend: StorageSettings['storage_backend']): string {
  return BACKEND_LABELS[backend] ?? backend;
}

/**
 * Tenant storage backend: platform filesystem, S3-compatible, Azure Blob or
 * Baidu Netdisk. Exactly one is active for new writes; switching does not move
 * existing files, and the operator is told that explicitly.
 */
export default function StorageBackendPanel(): JSX.Element {
  const { message } = App.useApp();
  const [settings, setSettings] = useState<StorageSettings | null>(null);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [form] = Form.useForm<ProviderValues>();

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
        azure_account: value.azure_account ?? '',
        azure_container: value.azure_container ?? '',
        azure_key: '',
        azure_suffix: value.azure_suffix || 'blob.core.windows.net',
        azure_prefix: value.azure_prefix ?? '',
        baidu_app_name: value.baidu_app_name ?? '',
        baidu_app_key: value.baidu_app_key ?? '',
        baidu_app_secret: '',
        baidu_refresh_token: '',
        baidu_prefix: value.baidu_prefix ?? '',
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

  const saveBackend = async (backend: StorageSettings['storage_backend']): Promise<void> => {
    setSaving(true);
    try {
      const values = await form.validateFields();
      const change: Record<string, unknown> = { storage_backend: backend };
      const copy = (names: string[]) => {
        for (const name of names) {
          const value = (values as unknown as Record<string, unknown>)[name];
          if (value !== undefined && value !== '' && value !== false) change[name] = value;
        }
      };
      if (backend === 's3') {
        copy(['s3_endpoint', 's3_bucket', 's3_region', 's3_prefix', 's3_access_key', 's3_secret_key', 's3_path_style']);
      }
      if (backend === 'azure') {
        copy(['azure_account', 'azure_container', 'azure_key', 'azure_suffix', 'azure_prefix']);
      }
      if (backend === 'baidu') {
        copy(['baidu_app_name', 'baidu_app_key', 'baidu_app_secret', 'baidu_refresh_token', 'baidu_prefix']);
      }
      setSettings(await storageSettingsApi.save(change as Partial<StorageSettings>));
      message.success('存储后端已切换');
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
      if (result.ok) message.success('连接正常');
      else message.error(result.reason || '连接失败');
    } catch (e: unknown) {
      message.error(describeError(e, '连接测试失败'));
    } finally {
      setTesting(false);
    }
  };

  const backend = settings?.storage_backend ?? 'local';

  return (
    <Panel
      title={
        <Space size="small" align="center">
          <CloudServerOutlined style={{ color: tokens.color.accent }} />
          <span style={{ color: tokens.color.text }}>存储后端</span>
        </Space>
      }
    >
      <Text style={labelStyle()}>新写入的文件存在哪里；四选一，切换不会搬运已有文件。</Text>
      {backend !== 'local' && settings && !settings.backend_configured ? (
        <div style={{ marginTop: tokens.space[2] }}>
          <Text style={{ color: tokens.color.comfyui, fontSize: tokens.fontSize.sm }}>
            凭据还没填全，新文件暂时写入平台存储；填完并保存后才会真正写入 {labelOf(backend)}。
          </Text>
        </div>
      ) : null}
      <div style={{ marginTop: tokens.space[3] }}>
        <Segmented<StorageSettings['storage_backend']>
          value={backend}
          disabled={loading || saving}
          onChange={(value) => void saveBackend(value)}
          options={[
            { label: '平台存储', value: 'local', icon: <DatabaseOutlined /> },
            { label: 'S3 / OSS', value: 's3', icon: <CloudServerOutlined /> },
            { label: 'Azure Blob', value: 'azure', icon: <CloudOutlined /> },
            { label: '百度网盘', value: 'baidu', icon: <CloudOutlined /> },
          ]}
        />
      </div>

      <Form form={form} layout="vertical" style={{ marginTop: tokens.space[4] }}>
        {/* 这些是存储凭据，不是登录表单：每个普通输入框都写明 autoComplete="off"，
            免得浏览器把保存过的账号密码填进来 —— Chrome 也会为缺这个属性的框报警告。
            密码框用 new-password，理由相同。 */}
        {backend === 's3' ? (
          <>
            <Form.Item name="s3_endpoint" label={<span style={labelStyle()}>服务端地址</span>}>
              <Input placeholder="https://oss-cn-hangzhou.aliyuncs.com" autoComplete="off" />
            </Form.Item>
            <Form.Item name="s3_bucket" label={<span style={labelStyle()}>Bucket</span>}>
              <Input placeholder="my-dam-assets" autoComplete="off" />
            </Form.Item>
            <Form.Item name="s3_region" label={<span style={labelStyle()}>Region</span>}>
              <Input placeholder="us-east-1" autoComplete="off" />
            </Form.Item>
            <Form.Item name="s3_prefix" label={<span style={labelStyle()}>对象键前缀</span>}>
              <Input placeholder="dam" autoComplete="off" />
            </Form.Item>
            <Form.Item name="s3_access_key" label={<span style={labelStyle()}>Access Key</span>}>
              <Input
                placeholder={settings?.s3_access_key_set ? '已配置，留空表示不改' : '输入 Access Key'}
                autoComplete="off"
              />
            </Form.Item>
            <Form.Item name="s3_secret_key" label={<span style={labelStyle()}>Secret Key</span>}>
              <Input.Password
                placeholder={settings?.s3_secret_key_set ? '已配置，留空表示不改' : '输入 Secret Key'}
                autoComplete="new-password"
              />
            </Form.Item>
            <Form.Item name="s3_path_style" label={<span style={labelStyle()}>路径风格（MinIO 开启）</span>} valuePropName="checked">
              <Switch />
            </Form.Item>
          </>
        ) : null}

        {backend === 'azure' ? (
          <>
            <Form.Item name="azure_account" label={<span style={labelStyle()}>存储账户</span>}>
              <Input placeholder="mydamstorage" autoComplete="off" />
            </Form.Item>
            <Form.Item name="azure_container" label={<span style={labelStyle()}>Container</span>}>
              <Input placeholder="assets" autoComplete="off" />
            </Form.Item>
            <Form.Item name="azure_key" label={<span style={labelStyle()}>账户密钥</span>}>
              <Input.Password
                placeholder={settings?.azure_key_set ? '已配置，留空表示不改' : '输入 Shared Key'}
                autoComplete="new-password"
              />
            </Form.Item>
            <Form.Item name="azure_suffix" label={<span style={labelStyle()}>服务后缀</span>}>
              <Input placeholder="blob.core.windows.net" autoComplete="off" />
            </Form.Item>
            <Form.Item name="azure_prefix" label={<span style={labelStyle()}>Blob 前缀</span>}>
              <Input placeholder="dam" autoComplete="off" />
            </Form.Item>
          </>
        ) : null}

        {backend === 'baidu' ? (
          <>
            <Form.Item name="baidu_app_name" label={<span style={labelStyle()}>应用名称（/apps 下的目录名）</span>}>
              <Input placeholder="数字资产管理" autoComplete="off" />
            </Form.Item>
            <Form.Item name="baidu_app_key" label={<span style={labelStyle()}>AppKey</span>}>
              <Input placeholder="开放平台应用的 AppKey" autoComplete="off" />
            </Form.Item>
            <Form.Item name="baidu_app_secret" label={<span style={labelStyle()}>SecretKey</span>}>
              <Input.Password
                placeholder={settings?.baidu_app_secret_set ? '已配置，留空表示不改' : '输入 SecretKey'}
                autoComplete="new-password"
              />
            </Form.Item>
            <Form.Item name="baidu_refresh_token" label={<span style={labelStyle()}>Refresh Token</span>}>
              <Input.Password
                placeholder={settings?.baidu_refresh_token_set ? '已配置，留空表示不改' : 'OAuth 授权后得到的 refresh_token'}
                autoComplete="new-password"
              />
            </Form.Item>
            <Form.Item name="baidu_prefix" label={<span style={labelStyle()}>应用内目录前缀</span>}>
              <Input placeholder="tenant-a" autoComplete="off" />
            </Form.Item>
            <Text style={labelStyle()}>
              百度网盘只能写入 /apps/应用名 下的目录；下载由服务端换取短期链接后代理，不会把令牌交给浏览器。
            </Text>
          </>
        ) : null}
      </Form>

      {backend !== 'local' ? (
        <Space style={{ marginTop: tokens.space[3] }}>
          <Button type="primary" loading={saving} onClick={() => void saveBackend(backend)}>
            保存配置
          </Button>
          <Button loading={testing} onClick={() => void onTest()}>
            测试连接
          </Button>
        </Space>
      ) : null}
    </Panel>
  );
}