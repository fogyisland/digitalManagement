/**
 * 租户设置（`/app/settings`）。
 *
 * ## 这一页讲的是**租户**，不是人
 *
 * 这里的每一项都会被同一租户的所有人共享：存储后端决定文件写到哪里，
 * Webhook 端点决定事件推给谁。所以它只有租户管理员能进（平台管理员同样能进，
 * 他要替租户配置）。
 *
 * 属于**个人**的东西——账号、密码、个人配额、个人内容的统计——在
 * 「我的资料」（`/app/profile`）里。把两者混在一起会让人以为密码是租户的，
 * 而配额是整租户的；这两件事都不成立。
 *
 * 资产清单索引是个例外：它读的是这个租户的整个库，所以留在租户侧。
 */

import { useEffect, useState, type ReactNode } from 'react';
import { App, Button, Space, Table, Typography } from 'antd';
import { ApiOutlined, DatabaseOutlined } from '@ant-design/icons';
import { assetsApi } from '@/api/assets';
import { useApi } from '@/api/hooks';
import { settingsApi } from '@/api/settings';
import { useAuthStore } from '@/stores/authStore';
import { useTenantStore } from '@/stores/tenantStore';
import { PageHeader, Panel, resolveDataStatus } from '@/components/ui';
import StorageBackendPanel from '@/components/settings/StorageBackendPanel';
import { assetTypeLabel } from '@/components/library/labels';
import IntegrationsWebhooks from './IntegrationsWebhooks';
import type { AssetManifestEntry, AssetManifestPage, WebhookEndpoint } from '@/types';
import { tokens } from '@/theme/tokens';
import { describeError } from '@/utils/errors';
import { formatDate } from '@/utils/format';

const { Text } = Typography;

/** How many manifest rows one page of the index holds. */
const MANIFEST_PAGE_SIZE = 20;

// 这两个样式读的是**色板**，所以必须是函数而不是常量：模块体只在首次
// import 时求值一次，之后 `applyTheme()` 原地改写 `tokens.color` 时，常量里
// 抄下来的字符串不会跟着变。浅色启动后切深色，`MONO_CODE_STYLE` 会把近黑
// 的字压在近白的底上，基本看不见。
const labelStyle = (): React.CSSProperties => ({
  color: tokens.color.textMuted,
  fontSize: tokens.fontSize.sm,
});

const monoCodeStyle = (): React.CSSProperties => ({
  fontFamily: tokens.font.mono,
  fontSize: tokens.fontSize.sm,
  color: tokens.color.text,
  background: tokens.color.bgAlt,
  border: `1px solid ${tokens.color.border}`,
  borderRadius: tokens.radius.sm,
  padding: '2px 6px',
});

/** A label/value row. */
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
      <Text style={labelStyle()}>{label}</Text>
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

export default function Settings(): JSX.Element {
  const { message } = App.useApp();
  const user = useAuthStore((s) => s.user);
  const tenantId = useTenantStore((s) => s.tenantId);
  const tenants = useTenantStore((s) => s.tenants);
  const loadTenants = useTenantStore((s) => s.loadTenants);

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

  // The instance's own address when one is set, and the address the browser
  // arrived at otherwise.
  const baseUrl = accessDomain || window.location.origin;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: tokens.space[5] }}>
      <PageHeader
        title="租户设置"
        subtitle={
          isSuperadmin && !tenantId
            ? '这是整租户共享的配置 · 先在左上角选择一个租户'
            : `这是整租户共享的配置${currentTenantName ? ` · ${currentTenantName}` : ''} · 个人账号与配额在「我的资料」`
        }
      />

      {/* 存储后端：文件写到哪里，全租户共享 */}
      <StorageBackendPanel />

      {/* Webhook 端点：事件推给谁，全租户共享 */}
      <IntegrationsWebhooks
        endpoints={webhooks}
        status={webhooksStatus}
        error={webhooksState.error}
        onReload={() => webhooksState.reload()}
        createOpen={webhookCreateOpen}
        onCreateRequest={() => setWebhookCreateOpen(true)}
        onCreateClose={() => setWebhookCreateOpen(false)}
      />

      {/* 资产清单索引 — GET /manifest, loaded on demand and paged locally. */}
      <Panel
        as="section"
        title={
          <Space size="small" align="center">
            <DatabaseOutlined style={{ color: tokens.color.accent }} />
            <span style={{ color: tokens.color.text }}>本租户资产清单索引</span>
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

      {/* 实例信息：地址、接口，租户里的每个人都要知道往哪连 */}
      <Panel
        as="section"
        title={
          <Space size="small" align="center">
            <ApiOutlined style={{ color: tokens.color.accent }} />
            <span style={{ color: tokens.color.text }}>实例信息</span>
          </Space>
        }
      >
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
          <span style={monoCodeStyle()}>{baseUrl}/api</span>
        </Field>
        <Field label="管理 API">
          <span style={monoCodeStyle()}>/api/v1/*</span>
        </Field>
        <Field label="公开投递">
          <span style={monoCodeStyle()}>/api/public/v1/*</span>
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
      </Panel>
    </div>
  );
}
