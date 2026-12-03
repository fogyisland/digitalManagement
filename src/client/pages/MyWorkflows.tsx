/**
 * MyWorkflows — the personal workflow library.
 *
 * Every ComfyUI node writes its workflow JSON together with the photos it
 * produced. This page lists those JSON records: a person sees their own, a
 * tenant administrator sees everyone in the tenant and may promote a job's
 * photos into the shared company asset library.
 *
 * It is also where a person **publishes** one of their own workflows to the
 * tenant's plaza. Publishing is the owner's decision — no administrator is
 * asked — and taking it back is the same button.
 */
import { useCallback, useEffect, useState } from 'react';
import { App, Button, Space, Table, Typography } from 'antd';
import {
  CloudDownloadOutlined,
  GlobalOutlined,
  ReloadOutlined,
  StarOutlined,
} from '@ant-design/icons';
import { workflowsApi } from '@/api/workflows';
import { assetsApi } from '@/api/assets';
import { useAuthStore } from '@/stores/authStore';
import { PageHeader, Panel, StateBlock } from '@/components/ui';
import { tokens } from '@/theme/tokens';
import type { Asset, Workflow } from '@/types';
import { describeError } from '@/utils/errors';
import { formatBytes, formatDate } from '@/utils/format';

const { Text } = Typography;

export default function MyWorkflows({ embedded = false }: { embedded?: boolean } = {}): JSX.Element {
  const { message } = App.useApp();
  const user = useAuthStore((s) => s.user);
  const isAdmin = user?.role === 'admin' || user?.role === 'superadmin';
  const [items, setItems] = useState<Workflow[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<Error | undefined>();
  const [promoting, setPromoting] = useState<string | null>(null);
  const [publishing, setPublishing] = useState<string | null>(null);
  /** The personal photos each workflow produced, keyed by job id. */
  const [photosByJob, setPhotosByJob] = useState<Record<string, Asset[]>>({});

  const load = useCallback(async (): Promise<void> => {
    setLoading(true);
    try {
      const response = await workflowsApi.list();
      const workflows = response.items ?? [];
      setItems(workflows);
      // The workflow library and the personal photo library are the same
      // content seen two ways: show the output next to its JSON document.
      const pairs = await Promise.all(
        workflows.map(async (workflow) => {
          try {
            const photos = await assetsApi.list({
              job_id: workflow.job_id,
              library_kind: 'personal',
              page_size: 6,
            });
            return [workflow.job_id, photos.items] as const;
          } catch {
            return [workflow.job_id, []] as const;
          }
        }),
      );
      setPhotosByJob(Object.fromEntries(pairs));
      setError(undefined);
    } catch (e: unknown) {
      setItems([]);
      setError(new Error(describeError(e, '加载工作流库失败')));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const onPromote = async (workflow: Workflow): Promise<void> => {
    setPromoting(workflow.id);
    try {
      const result = await workflowsApi.promote(workflow.id);
      message.success(`已将 ${result.promoted} 条产出照片移入公司资产库`);
      await load();
    } catch (e: unknown) {
      message.error(describeError(e, '晋升工作流产出失败'));
    } finally {
      setPromoting(null);
    }
  };

  const onTogglePublic = async (workflow: Workflow): Promise<void> => {
    setPublishing(workflow.id);
    try {
      const updated = await workflowsApi.setPublic(workflow.id, !workflow.is_public);
      message.success(
        updated.is_public
          ? `「${workflow.name}」已公开到工作流广场`
          : `「${workflow.name}」已从工作流广场撤下`,
      );
      await load();
    } catch (e: unknown) {
      message.error(describeError(e, '修改公开状态失败'));
    } finally {
      setPublishing(null);
    }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: tokens.space[4] }}>
      {embedded ? null : (
        <PageHeader
          title="我的工作流库"
          subtitle="ComfyUI 节点随照片一起提交的 workflow JSON，按任务保存在个人名下"
          extra={
            <Button icon={<ReloadOutlined />} loading={loading} onClick={() => void load()}>
              刷新
            </Button>
          }
        />
      )}

      <Panel>
        {error ? (
          <StateBlock
            status="error"
            title="工作流库加载失败"
            error={error}
            errorFallback="无法读取工作流记录"
            onRetry={() => void load()}
          />
        ) : (
          <Table<Workflow>
            rowKey="id"
            loading={loading}
            dataSource={items}
            locale={{ emptyText: <Text style={{ color: tokens.color.textMuted }}>暂无工作流记录</Text> }}
            pagination={{ pageSize: 20, showSizeChanger: false }}
            columns={[
              {
                title: '任务 / 工作流',
                dataIndex: 'name',
                render: (name: string, row) => (
                  <div style={{ display: 'flex', flexDirection: 'column' }}>
                    <Text style={{ color: tokens.color.text, fontWeight: tokens.fontWeight.medium }}>
                      {name}
                    </Text>
                    <Text
                      style={{
                        color: tokens.color.textMuted,
                        fontFamily: tokens.font.mono,
                        fontSize: tokens.fontSize.xs,
                      }}
                    >
                      {row.job_id}
                    </Text>
                  </div>
                ),
              },
              {
                title: '提交人',
                dataIndex: 'user_id',
                width: 100,
                render: (id: number | null) => (
                  <Text style={{ color: tokens.color.textMuted }}>{id ?? '—'}</Text>
                ),
              },
              {
                title: 'JSON 大小',
                dataIndex: 'file_size',
                width: 110,
                render: (size: number) => (
                  <Text style={{ color: tokens.color.textMuted }}>{formatBytes(size)}</Text>
                ),
              },
              {
                title: '广场',
                dataIndex: 'is_public',
                width: 90,
                render: (value: boolean) => (
                  <Text style={{ color: value ? tokens.color.accent : tokens.color.textMuted }}>
                    {value ? '已公开' : '未公开'}
                  </Text>
                ),
              },
              {
                title: '提交时间',
                dataIndex: 'created_at',
                width: 160,
                render: (value: string) => (
                  <Text style={{ color: tokens.color.textMuted }}>{formatDate(value)}</Text>
                ),
              },
              {
                title: '个人库照片',
                key: 'photos',
                render: (_value, row) => {
                  const photos = photosByJob[row.job_id] ?? [];
                  if (photos.length === 0) {
                    return <Text style={{ color: tokens.color.textMuted }}>暂无产出</Text>;
                  }
                  return (
                    <Space size={4} wrap>
                      {photos.map((photo) => (
                        <a
                          key={photo.id}
                          href={`/app/library/${photo.id}`}
                          title={photo.title || photo.original_name}
                        >
                          <img
                            src={photo.preview_url ?? undefined}
                            alt={photo.title || photo.original_name}
                            style={{
                              width: 46,
                              height: 46,
                              objectFit: 'cover',
                              borderRadius: tokens.radius.sm,
                              border: `1px solid ${tokens.color.border}`,
                            }}
                          />
                        </a>
                      ))}
                    </Space>
                  );
                },
              },
              {
                title: '操作',
                key: 'actions',
                width: 300,
                render: (_value, row) => (
                  <Space size="small">
                    <a href={row.file_url} target="_blank" rel="noreferrer">
                      <CloudDownloadOutlined /> 下载 JSON
                    </a>
                    {/* 只有自己的那条能公开：别人的记录出现在这里是因为
                        管理员在看本租户，那不是他能替别人做的决定。 */}
                    {row.user_id != null && String(row.user_id) === String(user?.id) ? (
                      <Button
                        size="small"
                        icon={<GlobalOutlined />}
                        loading={publishing === row.id}
                        onClick={() => void onTogglePublic(row)}
                      >
                        {row.is_public ? '取消公开' : '公开'}
                      </Button>
                    ) : null}
                    {isAdmin ? (
                      <Button
                        size="small"
                        icon={<StarOutlined />}
                        loading={promoting === row.id}
                        onClick={() => void onPromote(row)}
                      >
                        产出晋升公司库
                      </Button>
                    ) : null}
                  </Space>
                ),
              },
            ]}
          />
        )}
      </Panel>
    </div>
  );
}
