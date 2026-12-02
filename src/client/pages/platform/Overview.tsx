import { useCallback, useEffect, useState } from 'react';
import { Button, Table, Typography } from 'antd';
import { ReloadOutlined } from '@ant-design/icons';
import { platformApi } from '@/api/platform';
import { PageHeader, Panel, StateBlock } from '@/components/ui';
import { tokens } from '@/theme/tokens';
import { formatBytes } from '@/utils/format';
import { toError } from '@/utils/errors';
import type { PlatformStats } from '@/types';

const { Text } = Typography;

/** One number on the platform's ledger. */
function Stat({
  label,
  value,
  hint,
}: {
  label: string;
  value: string;
  hint?: string;
}): JSX.Element {
  return (
    <div
      style={{
        padding: tokens.space[4],
        borderRadius: tokens.radius.md,
        border: `1px solid ${tokens.color.border}`,
        background: tokens.color.surfaceSunken,
      }}
    >
      <Text
        style={{
          display: 'block',
          color: tokens.color.textMuted,
          fontSize: tokens.fontSize.sm,
          marginBottom: tokens.space[2],
        }}
      >
        {label}
      </Text>
      <div
        style={{
          color: tokens.color.text,
          fontSize: tokens.fontSize['3xl'],
          fontWeight: tokens.fontWeight.bold,
          lineHeight: 1.1,
        }}
      >
        {value}
      </div>
      {hint ? (
        <Text
          style={{
            display: 'block',
            marginTop: tokens.space[2],
            color: tokens.color.textMuted,
            fontSize: tokens.fontSize.xs,
          }}
        >
          {hint}
        </Text>
      ) : null}
    </div>
  );
}

/** A titled row of stats. Keeps the three groups visually separate. */
function StatGroup({
  title,
  note,
  children,
}: {
  title: string;
  note?: string;
  children: React.ReactNode;
}): JSX.Element {
  return (
    <section style={{ display: 'flex', flexDirection: 'column', gap: tokens.space[3] }}>
      <div style={{ display: 'flex', alignItems: 'baseline', gap: tokens.space[2], flexWrap: 'wrap' }}>
        <Text style={{ color: tokens.color.text, fontWeight: tokens.fontWeight.semibold }}>
          {title}
        </Text>
        {note ? (
          <Text style={{ color: tokens.color.textMuted, fontSize: tokens.fontSize.xs }}>{note}</Text>
        ) : null}
      </div>
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))',
          gap: tokens.space[3],
        }}
      >
        {children}
      </div>
    </section>
  );
}

const BACKEND_LABELS: Record<string, string> = {
  local: '平台存储',
  s3: 'S3 / OSS',
  azure: 'Azure Blob',
  baidu: '百度网盘',
};

/**
 * The platform's overview.
 *
 * One screen that answers "how big is this platform, what is flowing through
 * it, and where does it keep its files" — the questions a platform
 * administrator has before touching any tenant. Every figure counts across
 * every tenant; none of them is one tenant's.
 */
export default function Overview(): JSX.Element {
  const [stats, setStats] = useState<PlatformStats | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<Error | undefined>();

  const load = useCallback(async (): Promise<void> => {
    setLoading(true);
    try {
      setStats(await platformApi.stats());
      setError(undefined);
    } catch (e: unknown) {
      setError(toError(e, '加载平台总览失败'));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const n = (value: number | undefined): string => (value === undefined ? '—' : String(value));
  const size = (value: number | undefined): string => (value === undefined ? '—' : formatBytes(value));

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: tokens.space[5] }}>
      <PageHeader
        title="平台总览"
        subtitle="平台层在所有租户之上：这里的每一个数字都是整个平台的"
        extra={
          <Button icon={<ReloadOutlined />} onClick={() => void load()} loading={loading}>
            刷新
          </Button>
        }
      />

      {error && !loading ? (
        <StateBlock
          status="error"
          title="平台总览加载失败"
          error={error}
          errorFallback="无法加载平台总览"
          onRetry={() => void load()}
        />
      ) : (
        <>
          <StatGroup title="规模" note="整个平台">
            <Stat
              label="租户"
              value={n(stats?.tenants)}
              hint={stats ? `${stats.active_tenants} 个还开着` : undefined}
            />
            <Stat
              label="账号"
              value={n(stats?.accounts)}
              hint={stats ? `${stats.active_accounts_24h} 个 24 小时内登录过` : undefined}
            />
            <Stat
              label="API Key"
              value={n(stats?.api_keys_active)}
              hint="仍可用的接入凭据"
            />
            <Stat
              label="资产"
              value={n(stats?.assets)}
              hint={stats ? `回收站里 ${n(stats.trashed_assets)} 个` : undefined}
            />
            <Stat
              label="存储占用"
              value={size(stats?.storage_bytes)}
              hint={stats ? `${n(stats.categories)} 个分类 · ${n(stats.tags)} 个标签` : undefined}
            />
          </StatGroup>

          <StatGroup title="最近 24 小时" note="流量与导入">
            <Stat label="请求" value={n(stats?.requests_24h)} hint="整个平台的 API 调用次数" />
            <Stat
              label="导入"
              value={n(stats?.imports_24h)}
              hint={stats ? `接入通道带入 ${size(stats.import_bytes_24h)}` : 'Ingest / 投递通道'}
            />
            <Stat
              label="新入库资产"
              value={n(stats?.uploads_24h)}
              hint="24 小时内新增的资产"
            />
            <Stat
              label="流量"
              value={size(stats?.bytes_out_24h)}
              hint={stats ? `进来 ${size(stats.bytes_in_24h)} · 错误 ${n(stats.errors_24h)} 次` : undefined}
            />
          </StatGroup>

          <StatGroup title="接入层" note="凭证与节点">
            <Stat
              label="API Key"
              value={n(stats?.api_keys_active)}
              hint="启用中的密钥"
            />
            <Stat
              label="MCP 令牌"
              value={n(stats?.mcp_tokens_active)}
              hint={stats ? `共 ${n(stats.mcp_tokens)} 个 · 待审 ${n(stats.mcp_tokens_pending)} 个` : undefined}
            />
            <Stat
              label="Webhook"
              value={n(stats?.webhooks_active)}
              hint="启用中的推送端点"
            />
            <Stat
              label="ComfyUI 节点"
              value={n(stats?.comfy_nodes_online)}
              hint={stats ? `共注册 ${n(stats.comfy_nodes)} 个 · 15 分钟内在线` : undefined}
            />
          </StatGroup>

          <StatGroup title="存储分布" note="每个租户选择一个后端">
            {(['local', 's3', 'azure', 'baidu'] as const).map((backend) => (
              <Stat
                key={backend}
                label={BACKEND_LABELS[backend]}
                value={n(stats?.storage_backends?.[backend])}
                hint="个租户"
              />
            ))}
          </StatGroup>

          <Panel title="占用空间最多的租户">
            <Table
              rowKey="id"
              size="small"
              loading={loading}
              dataSource={stats?.top_tenants ?? []}
              pagination={false}
              locale={{ emptyText: '还没有租户' }}
              columns={[
                {
                  title: '租户',
                  dataIndex: 'name',
                  render: (value: string, row) => (
                    <div style={{ display: 'flex', flexDirection: 'column' }}>
                      <Text style={{ color: tokens.color.text }}>{value}</Text>
                      <Text
                        style={{
                          color: tokens.color.textMuted,
                          fontFamily: tokens.font.mono,
                          fontSize: tokens.fontSize.xs,
                        }}
                      >
                        {row.id}
                      </Text>
                    </div>
                  ),
                },
                {
                  title: '存储后端',
                  dataIndex: 'storage_backend',
                  width: 140,
                  render: (value: string) => (
                    <Text style={{ color: tokens.color.textMuted }}>
                      {BACKEND_LABELS[value] ?? value}
                    </Text>
                  ),
                },
                {
                  title: '资产',
                  dataIndex: 'assets',
                  width: 100,
                  render: (value: number) => (
                    <Text style={{ fontFamily: tokens.font.mono }}>{value}</Text>
                  ),
                },
                {
                  title: '占用',
                  dataIndex: 'storage_bytes',
                  width: 140,
                  render: (value: number) => (
                    <Text style={{ fontFamily: tokens.font.mono }}>{formatBytes(value)}</Text>
                  ),
                },
              ]}
            />
          </Panel>

          <Panel title="租户规模">
            <Table
              rowKey="id"
              size="small"
              loading={loading}
              dataSource={stats?.tenant_scale ?? []}
              pagination={false}
              locale={{ emptyText: '还没有租户' }}
              columns={[
                {
                  title: '租户',
                  dataIndex: 'name',
                  render: (value: string, row) => (
                    <div style={{ display: 'flex', flexDirection: 'column' }}>
                      <Text style={{ color: tokens.color.text }}>{value}</Text>
                      <Text
                        style={{
                          color: tokens.color.textMuted,
                          fontFamily: tokens.font.mono,
                          fontSize: tokens.fontSize.xs,
                        }}
                      >
                        {row.slug}
                      </Text>
                    </div>
                  ),
                },
                {
                  title: '状态',
                  dataIndex: 'status',
                  width: 90,
                  render: (value: string) => (
                    <Text style={{ color: tokens.color.textMuted }}>{value}</Text>
                  ),
                },
                {
                  // Both numbers matter: a tenant with 3 accounts where 2 are
                  // disabled is not the same as one with 3 live accounts.
                  title: '用户',
                  dataIndex: 'users',
                  width: 110,
                  render: (value: number, row) => (
                    <Text style={{ fontFamily: tokens.font.mono }}>
                      {value}
                      {row.users !== row.users_active ? (
                        <Text
                          style={{ color: tokens.color.textMuted, fontSize: tokens.fontSize.xs }}
                        >
                          {' '}
                          (启用 {row.users_active})
                        </Text>
                      ) : null}
                    </Text>
                  ),
                },
                {
                  title: 'API Key',
                  dataIndex: 'api_keys',
                  width: 130,
                  render: (value: number, row) => (
                    <Text style={{ fontFamily: tokens.font.mono }}>
                      {value}
                      {row.api_keys !== row.api_keys_active ? (
                        <Text
                          style={{ color: tokens.color.textMuted, fontSize: tokens.fontSize.xs }}
                        >
                          {' '}
                          (可用 {row.api_keys_active})
                        </Text>
                      ) : null}
                    </Text>
                  ),
                },
              ]}
            />
          </Panel>

          <Panel title="工作流库">
            <Text style={{ color: tokens.color.textMuted, fontSize: tokens.fontSize.sm }}>
              个人工作流 JSON 共 <strong style={{ color: tokens.color.text }}>{n(stats?.workflows)}</strong> 份，
              占用 <strong style={{ color: tokens.color.text }}>{size(stats?.workflow_bytes)}</strong>。
              这些文件与照片一起由 ComfyUI 节点写入，按个人归属，不计入上面的资产数。
            </Text>
          </Panel>
        </>
      )}
    </div>
  );
}
