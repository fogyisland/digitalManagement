/**
 * 个人工作区 · 工作流广场（`/user/plaza`）。
 *
 * 租户里**公开**的工作流都在这里。广场是只读的：别人公开的是别人的东西，
 * 这里能做的只有两件事——看，以及拉一份到自己的个人库。
 *
 * 「拉取」不是下载：它在平台里把那条工作流复制一份到你的名下，然后你才拿
 * 到自己的那一份。之后你怎么改、怎么再公开，都碰不到原主的那条。
 *
 * 搜索按名称和模型名——工作流行自己只存了名称，模型名是它产出资产时带上
 * 来的，存在同一行里。
 */

import { useCallback, useEffect, useState } from 'react';
import { App, Button, Input, Space, Table, Typography } from 'antd';
import { CloudDownloadOutlined, CopyOutlined, SearchOutlined } from '@ant-design/icons';
import { workflowsApi } from '@/api/workflows';
import { useAuthStore } from '@/stores/authStore';
import { PageHeader, Panel, StateBlock, resolveDataStatus } from '@/components/ui';
import { tokens } from '@/theme/tokens';
import type { Workflow } from '@/types';
import { describeError, toError } from '@/utils/errors';
import { formatBytes, formatDate } from '@/utils/format';

const { Text } = Typography;

/** 一页多少条。广场是租户级的，不能按「我的那几条」来估。 */
const PAGE_SIZE = 20;

export default function WorkflowPlaza(): JSX.Element {
  const { message } = App.useApp();
  const userId = useAuthStore((s) => s.user?.id);

  const [keyword, setKeyword] = useState('');
  const [applied, setApplied] = useState('');
  const [page, setPage] = useState(1);
  const [items, setItems] = useState<Workflow[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<Error | undefined>();
  const [forking, setForking] = useState<string | null>(null);

  const load = useCallback(async (): Promise<void> => {
    setLoading(true);
    try {
      const response = await workflowsApi.plaza({
        q: applied || undefined,
        page,
        page_size: PAGE_SIZE,
      });
      setItems(response.items ?? []);
      setTotal(Number(response.total || 0));
      setError(undefined);
    } catch (e: unknown) {
      setItems([]);
      setTotal(0);
      setError(toError(e, '加载工作流广场失败'));
    } finally {
      setLoading(false);
    }
  }, [applied, page]);

  useEffect(() => {
    void load();
  }, [load]);

  const onFork = async (row: Workflow): Promise<void> => {
    setForking(row.id);
    try {
      const copy = await workflowsApi.fork(row.id);
      message.success(`「${copy.name}」已另存到你的个人库`);
    } catch (e: unknown) {
      message.error(describeError(e, '拉取失败'));
    } finally {
      setForking(null);
    }
  };

  const status = resolveDataStatus({
    loading,
    error,
    hasData: items.length > 0 || total > 0,
    // 只有「这一页没行**而且**总共也没行」才是真的空。停在第 3 页时有人把
    // 工作流收回了公开，这一页会空，但总数还在 —— 那时该留下表格和翻页器，
    // 让人翻回第一页，而不是告诉他「广场上还没有公开的工作流」。
    isEmpty: items.length === 0 && total === 0,
  });

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: tokens.space[4] }}>
      <PageHeader
        title="工作流广场"
        subtitle={
          applied
            ? `搜索「${applied}」· 命中 ${total.toLocaleString()} 条公开工作流`
            : `租户里公开的工作流 · 共 ${total.toLocaleString()} 条 · 拉一份到个人库就能用`
        }
        extra={
          <Input.Search
            allowClear
            enterButton={<SearchOutlined />}
            placeholder="按名称或模型名搜索"
            value={keyword}
            onChange={(event) => setKeyword(event.target.value)}
            onSearch={(value) => {
              // 换了关键词就回到第一页：留在第 5 页的搜索结果通常什么也没有。
              setPage(1);
              setApplied(value.trim());
            }}
            style={{ width: 280 }}
          />
        }
      />

      <Panel>
        {status === 'error' ? (
          <StateBlock
            status="error"
            title="工作流广场加载失败"
            error={error}
            errorFallback="无法读取公开的工作流"
            onRetry={() => void load()}
          />
        ) : status === 'loading' ? (
          <StateBlock status="loading" rows={6} />
        ) : status === 'empty' ? (
          <StateBlock
            status="empty"
            title={applied ? '没有匹配的公开工作流' : '广场上还没有公开的工作流'}
            description={
              applied
                ? '换个关键词试试，或者清空搜索看全部。'
                : '在自己的工作流里点「公开」，它就会出现在这里，租户里的所有人都能用。'
            }
          />
        ) : (
          <Table<Workflow>
            rowKey="id"
            dataSource={items}
            pagination={{
              current: page,
              pageSize: PAGE_SIZE,
              total,
              showSizeChanger: false,
              onChange: (next) => setPage(next),
            }}
            columns={[
              {
                title: '工作流',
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
                title: '模型',
                dataIndex: 'model_name',
                width: 180,
                render: (value: string | null) => (
                  <Text style={{ color: value ? tokens.color.text : tokens.color.textMuted }}>
                    {value || '—'}
                  </Text>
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
                title: '公开时间',
                dataIndex: 'published_at',
                width: 160,
                render: (value: string | null, row) => (
                  <Text style={{ color: tokens.color.textMuted }}>
                    {formatDate(value || row.created_at)}
                  </Text>
                ),
              },
              {
                title: '操作',
                key: 'actions',
                width: 260,
                render: (_value, row) => (
                  <Space size="small">
                    {row.user_id != null && String(row.user_id) === String(userId) ? (
                      // 自己公开的那条不需要「拉取」：它已经在个人库里了。
                      <Text style={{ color: tokens.color.textMuted, fontSize: tokens.fontSize.xs }}>
                        我公开的
                      </Text>
                    ) : (
                      <Button
                        size="small"
                        icon={<CopyOutlined />}
                        loading={forking === row.id}
                        onClick={() => void onFork(row)}
                      >
                        拉取到我的个人库
                      </Button>
                    )}
                    <a href={row.file_url} target="_blank" rel="noreferrer">
                      <CloudDownloadOutlined /> 下载 JSON
                    </a>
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
