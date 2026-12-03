/**
 * ComfyUI 推送记录 — 本租户的 ComfyUI 都送来了什么。
 *
 * ## 这一页回答什么问题
 *
 * 「ComfyUI 节点」回答「机器还在不在」（心跳）；这一页回答「它送来了什么」。
 * 两个问题是两次不同的查询：前者是对机器表的遍历，后者是对资产表的聚合。
 * 所以它们是两个菜单项，而不是一页里的两段。
 *
 * ## 归属从哪来
 *
 * 资产行上有一个 `node_key`，由推送它的节点在请求里带上，服务端确认这个
 * key 属于**本租户**之后才写进去。不是本租户的节点名会被丢弃 —— 一条内容
 * 不能挂到别人的机器名下。
 *
 * 老版本的节点包不发这个字段，那些内容就落在「未标注节点」里。这不是错误：
 * 它仍然是一条正常的推送，只是不知道自己来自哪台机器。
 */

import { useMemo, useState } from 'react';
import {
  Button,
  Input,
  Pagination,
  Select,
  Space,
  Table,
  Typography,
} from 'antd';
import type { ColumnsType } from 'antd/es/table';
import { ReloadOutlined, SearchOutlined } from '@ant-design/icons';
import { useNavigate } from 'react-router-dom';
import { useApi } from '@/api/hooks';
import {
  PageHeader,
  Panel,
  Pill,
  StateBlock,
  resolveDataStatus,
} from '@/components/ui';
import type { Asset, ComfyNode, ComfyNodePushSummary, PageResponse } from '@/types';
import { tokens } from '@/theme/tokens';
import { assetPreviewUrl } from '@/utils/assetUrls';
import { formatBytes, formatDate, relativeTime } from '@/utils/format';

const { Text } = Typography;

const PAGE_SIZE_OPTIONS = [12, 24, 48, 96];
const PAGE_SIZE = 24;

/** 未标注节点的条目在筛选器里用的值，与后端约定的字面量。 */
const UNATTRIBUTED = 'unattributed';

/**
 * 一行的路径参数。
 *
 * 只把非空的条件写进 URL：`node_key=` 会被后端读成「不要过滤」，
 * 于是「选了未标注」和「没选」会变成同一个请求。
 */
function buildListPath(params: {
  nodeKey: string | null;
  page: number;
  pageSize: number;
}): string {
  const search = new URLSearchParams();
  search.set('source_tool', 'comfyui');
  search.set('page', String(params.page));
  search.set('page_size', String(params.pageSize));
  if (params.nodeKey) search.set('node_key', params.nodeKey);
  return `/assets?${search.toString()}`;
}

/** 一条推送：缩略图、标题、时间、大小。 */
function PushRow({
  asset,
  onOpen,
}: {
  asset: Asset;
  onOpen: (asset: Asset) => void;
}): JSX.Element {
  const preview = assetPreviewUrl(asset);
  return (
    <button
      type="button"
      onClick={() => onOpen(asset)}
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: tokens.space[3],
        width: '100%',
        padding: tokens.space[3],
        background: tokens.color.panel,
        border: `1px solid ${tokens.color.border}`,
        borderRadius: tokens.radius.md,
        cursor: 'pointer',
        textAlign: 'left',
      }}
    >
      <div
        style={{
          width: 44,
          height: 44,
          flexShrink: 0,
          borderRadius: tokens.radius.sm,
          overflow: 'hidden',
          background: tokens.color.bgAlt,
          border: `1px solid ${tokens.color.border}`,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
        }}
      >
        {preview ? (
          <img
            src={preview}
            alt=""
            style={{ width: '100%', height: '100%', objectFit: 'cover' }}
          />
        ) : (
          <Text style={{ color: tokens.color.textDisabled, fontSize: 10 }}>无预览</Text>
        )}
      </div>

      <div style={{ flex: 1, minWidth: 0 }}>
        <Text
          strong
          style={{
            display: 'block',
            color: tokens.color.text,
            fontSize: 13,
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            whiteSpace: 'nowrap',
          }}
          title={asset.title}
        >
          {asset.title}
        </Text>
        <Text style={{ color: tokens.color.textMuted, fontSize: 12 }}>
          {formatDate(asset.created_at)} · {relativeTime(asset.created_at)}
          {asset.job_id ? ` · 任务 ${asset.job_id}` : ''}
        </Text>
      </div>

      <Text style={{ color: tokens.color.textMuted, fontSize: 12, flexShrink: 0 }}>
        {formatBytes(asset.file_size)}
      </Text>
    </button>
  );
}

export default function ComfyPushes(): JSX.Element {
  const navigate = useNavigate();
  const [nodeKey, setNodeKey] = useState<string | null>(null);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(PAGE_SIZE);
  const [keyword, setKeyword] = useState('');

  const nodesState = useApi<ComfyNode[]>('/comfy-nodes');
  const summaryState = useApi<ComfyNodePushSummary[]>('/comfy-nodes/pushes');

  const listPath = buildListPath({ nodeKey, page, pageSize });
  const assetsState = useApi<PageResponse<Asset>>(listPath);

  const nodes = nodesState.data ?? [];
  const summary = summaryState.data ?? [];
  const items = assetsState.data?.items ?? [];
  const total = assetsState.data?.total ?? 0;

  /** 节点 key → 名字，用来把 key 显示成人能读的名字。 */
  const nameByKey = useMemo(() => {
    const map = new Map<string, string>();
    for (const node of nodes) map.set(node.node_key, node.name);
    return map;
  }, [nodes]);

  /**
   * 节点列表读不到时，筛选器只能用「未标注」，而列表里的 key 显示成裸 key。
   * 那仍然可用（key 本身就是身份），所以不挡住页面；但要在页面上说清楚，
   * 否则读者会以为「没有名字」是这里本来的样子。
   */
  const nodesUnavailable = Boolean(nodesState.error);

  const totalPushed = summary.reduce((sum, row) => sum + row.pushed_count, 0);

  /** 筛选器：已注册的节点 + 「未标注」一项（仅当确有未标注内容时出现）。 */
  const nodeOptions = useMemo(() => {
    const options = nodes.map((node) => ({
      value: node.node_key,
      label: `${node.name}（${node.node_key}）`,
    }));
    if (summary.some((row) => row.node_key === null)) {
      options.push({ value: UNATTRIBUTED, label: '未标注节点' });
    }
    return options;
  }, [nodes, summary]);

  // 搜索只在本地过滤当前页：真正的关键字搜索在资产页，那里有 `q`。
  // 在这里做远程搜索会造出第二个「搜索」，两个的语义会慢慢分叉。
  const visible = useMemo(() => {
    const q = keyword.trim().toLowerCase();
    if (!q) return items;
    return items.filter(
      (asset) =>
        asset.title.toLowerCase().includes(q) ||
        (asset.job_id ?? '').toLowerCase().includes(q),
    );
  }, [items, keyword]);

  const columns: ColumnsType<ComfyNodePushSummary> = [
    {
      title: '节点',
      dataIndex: 'node_key',
      render: (key: string | null) =>
        key ? (
          <Space size={6}>
            <Text style={{ color: tokens.color.text }}>{nameByKey.get(key) ?? key}</Text>
            <Pill value={key} mono />
          </Space>
        ) : (
          <Pill value="未标注" tone="neutral" />
        ),
    },
    {
      title: '推送条数',
      dataIndex: 'pushed_count',
      width: 110,
      align: 'right',
      render: (count: number) => (
        <Text style={{ fontFamily: tokens.font.mono }}>{count}</Text>
      ),
    },
    {
      title: '总大小',
      dataIndex: 'pushed_bytes',
      width: 120,
      align: 'right',
      render: (bytes: number) => (
        <Text style={{ color: tokens.color.textMuted, fontFamily: tokens.font.mono }}>
          {formatBytes(bytes)}
        </Text>
      ),
    },
    {
      title: '最近推送',
      dataIndex: 'last_pushed_at',
      width: 200,
      render: (value: string | null) =>
        value ? (
          <Text style={{ color: tokens.color.textMuted, fontSize: 12 }}>
            {relativeTime(value)}（{formatDate(value)}）
          </Text>
        ) : (
          <Text style={{ color: tokens.color.textDisabled, fontSize: 12 }}>—</Text>
        ),
    },
    {
      title: '',
      width: 90,
      render: (_: unknown, row: ComfyNodePushSummary) => (
        <Button
          size="small"
          type="text"
          onClick={() => {
            setNodeKey(row.node_key ?? UNATTRIBUTED);
            setPage(1);
          }}
        >
          只看这台
        </Button>
      ),
    },
  ];

  const listStatus = resolveDataStatus({
    loading: assetsState.loading,
    error: assetsState.error,
    hasData: assetsState.data !== undefined,
    isEmpty: items.length === 0,
  });

  const refresh = (): void => {
    void nodesState.reload();
    void summaryState.reload();
    void assetsState.reload();
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: tokens.space[5] }}>
      <PageHeader
        title="ComfyUI 推送记录"
        subtitle={
          assetsState.loading
            ? '正在读取推送记录'
            : `本租户共收到 ${totalPushed} 条 ComfyUI 推送 · 当前 ${
                nodeKey
                  ? nodeKey === UNATTRIBUTED
                    ? '只看未标注节点'
                    : `只看 ${nameByKey.get(nodeKey) ?? nodeKey}`
                  : '全部节点'
              }`
        }
        extra={
          <Space>
            {nodeKey && (
              <Button
                onClick={() => {
                  setNodeKey(null);
                  setPage(1);
                }}
              >
                显示全部
              </Button>
            )}
            <Button icon={<ReloadOutlined />} loading={assetsState.loading} onClick={refresh}>
              刷新
            </Button>
          </Space>
        }
      />

      <Panel tone="sunken">
        <Text style={{ color: tokens.color.textMuted, fontSize: 12, lineHeight: 1.7 }}>
          这里列出 ComfyUI 推送进来的内容，按推送时间倒序。一件内容属于哪台节点，
          由推送它的节点在请求里报上自己的 <code>node_key</code>，
          服务端确认这个 key 属于本租户之后才记录 —— 一条内容不会挂到别人的机器名下。
          更早的节点包不发这个字段，它们的内容归在「未标注节点」里。
        </Text>
        {nodesUnavailable && (
          <StateBlock
            status="error"
            title="节点名单读取失败"
            error={nodesState.error}
            errorFallback="无法读取节点名单；列表照常可用，只是节点显示为 key"
            onRetry={() => void nodesState.reload()}
          />
        )}
      </Panel>

      <section>
        <Text strong style={{ color: tokens.color.text, fontSize: 14 }}>
          各节点推送量
        </Text>
        <div style={{ marginTop: tokens.space[3] }}>
          {summaryState.loading && <StateBlock status="loading" rows={2} />}
          {summaryState.error && (
            <StateBlock
              status="error"
              title="推送统计加载失败"
              error={summaryState.error}
              errorFallback="无法加载推送统计"
              onRetry={() => void summaryState.reload()}
            />
          )}
          {!summaryState.loading && !summaryState.error && summary.length === 0 && (
            <Panel>
              <Text style={{ color: tokens.color.textMuted, fontSize: 12 }}>
                还没有推送记录。ComfyUI 装上节点包、跑一次工作流就会出现在这里。
              </Text>
            </Panel>
          )}
          {!summaryState.loading && !summaryState.error && summary.length > 0 && (
            <Table<ComfyNodePushSummary>
              rowKey={(row) => row.node_key ?? UNATTRIBUTED}
              size="small"
              columns={columns}
              dataSource={summary}
              pagination={false}
            />
          )}
        </div>
      </section>

      <section>
        <Space
          size="small"
          style={{ marginBottom: tokens.space[3], flexWrap: 'wrap' }}
          align="center"
        >
          <Text strong style={{ color: tokens.color.text, fontSize: 14 }}>
            推送内容
          </Text>
          <Select
            allowClear
            placeholder="全部节点"
            style={{ minWidth: 240 }}
            value={nodeKey ?? undefined}
            options={nodeOptions}
            onChange={(value) => {
              setNodeKey(value ?? null);
              setPage(1);
            }}
          />
          <Input
            allowClear
            prefix={<SearchOutlined />}
            placeholder="在本页里找标题或任务 id"
            style={{ width: 240 }}
            value={keyword}
            onChange={(event) => setKeyword(event.target.value)}
          />
        </Space>

        {listStatus === 'loading' && (
          <Panel>
            <StateBlock status="loading" rows={4} />
          </Panel>
        )}

        {listStatus === 'error' && (
          <StateBlock
            status="error"
            title="推送内容加载失败"
            error={assetsState.error}
            errorFallback="无法加载推送内容"
            onRetry={() => void assetsState.reload()}
          />
        )}

        {listStatus === 'empty' && (
          <Panel>
            <StateBlock
              status="empty"
              title="没有符合条件的推送"
              description={
                nodeKey
                  ? '这台节点还没有推送过内容，或者内容已经进了回收站。'
                  : 'ComfyUI 推送进来的内容会出现在这里。'
              }
            />
          </Panel>
        )}

        {listStatus === 'ready' && (
          <>
            <Space direction="vertical" size="small" style={{ width: '100%' }}>
              {visible.length === 0 ? (
                <Panel>
                  <Text style={{ color: tokens.color.textMuted, fontSize: 12 }}>
                    本页没有匹配「{keyword}」的内容。清空关键字，或到资产页按关键字搜索全部。
                  </Text>
                </Panel>
              ) : (
                visible.map((asset) => (
                  <PushRow
                    key={asset.id}
                    asset={asset}
                    onOpen={(target) => navigate(`/app/library/${target.id}`)}
                  />
                ))
              )}
            </Space>

            <div
              style={{
                marginTop: tokens.space[5],
                display: 'flex',
                justifyContent: 'flex-end',
              }}
            >
              <Pagination
                current={page}
                pageSize={pageSize}
                total={total}
                showSizeChanger
                pageSizeOptions={PAGE_SIZE_OPTIONS}
                showTotal={(count) => `共 ${count} 条`}
                onChange={(nextPage, nextSize) => {
                  setPage(nextPage);
                  setPageSize(nextSize);
                }}
              />
            </div>
          </>
        )}
      </section>
    </div>
  );
}
