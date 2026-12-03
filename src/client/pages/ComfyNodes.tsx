/**
 * ComfyUI 节点 — 本平台上的 ComfyUI 安装清单。
 *
 * 一台 ComfyUI 装了 DAM 节点包之后，会带着自己的 API Key 敲
 * `/api/ingest/v1/nodes/register`，把自己登记在这里。平台不发放节点，
 * 也不撤销节点 —— 它只是被节点认领的一行记录，所以这一页是只读的。
 *
 * 每一次登记都会刷新「最后一次开口」，于是「在线」不是一个写死的标记，
 * 而是「多久没说话」算出来的结果：超过 15 分钟没开口就算离线。
 *
 * 页面上只说平台知道的事：名字、版本、最后心跳、状态。平台不知道节点在
 * 跑什么工作流，也不替节点保管它的密钥。
 */

import {
  Button,
  Space,
  Typography,
} from 'antd';
import { ReloadOutlined } from '@ant-design/icons';
import { useApi } from '@/api/hooks';
import {
  PageHeader,
  Panel,
  Pill,
  StateBlock,
  resolveDataStatus,
} from '@/components/ui';
import type { ComfyNode, ComfyNodePushSummary } from '@/types';
import { tokens } from '@/theme/tokens';
import { formatBytes, formatDate, relativeTime } from '@/utils/format';

const { Text } = Typography;

// 这两个样式读的是**色板**，所以必须是函数而不是常量：模块体只在首次
// import 时求值一次，之后 `applyTheme()` 原地改写 `tokens.color` 时，常量里
// 抄下来的字符串不会跟着变。切了主题不刷新，徽章就停在旧色板上。
// 同一条规则写在 `components/library/labels.ts:36-37`，`7434d50` 也修过一遍。
const nodeBadgeStyle = (): React.CSSProperties => ({
  width: 36,
  height: 36,
  flexShrink: 0,
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  background: tokens.color.comfyui,
  color: tokens.color.onAccent,
  fontFamily: tokens.font.mono,
  fontSize: 10,
  fontWeight: 600,
  letterSpacing: '0.05em',
  borderRadius: tokens.radius.sm,
});

const rowStyle = (): React.CSSProperties => ({
  display: 'flex',
  alignItems: 'center',
  gap: tokens.space[4],
  padding: `${tokens.space[3]}px ${tokens.space[4]}px`,
  background: tokens.color.panel,
  border: `1px solid ${tokens.color.border}`,
  borderRadius: tokens.radius.md,
  minHeight: 60,
});

/**
 * One node, one row.
 *
 * The facts are laid out so that the answer to "is it alive?" can be read
 * without reading anything else: the pill on the right says it, and the
 * heartbeat under the name says why.
 */
function NodeRow({
  node,
  pushed,
}: {
  node: ComfyNode;
  pushed?: ComfyNodePushSummary;
}): JSX.Element {
  const online = node.status === 'online';
  return (
    <div style={rowStyle()}>
      <div aria-hidden style={nodeBadgeStyle()}>NODE</div>

      <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 4 }}>
        <Space size={6} align="center" wrap>
          <Text strong style={{ color: tokens.color.text, fontSize: 14 }}>
            {node.name}
          </Text>
          <span
            style={{
              fontFamily: tokens.font.mono,
              fontSize: 12,
              color: tokens.color.textMuted,
              background: tokens.color.bgAlt,
              border: `1px solid ${tokens.color.border}`,
              padding: '1px 6px',
              borderRadius: tokens.radius.sm,
              maxWidth: 280,
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              whiteSpace: 'nowrap',
            }}
            title={node.node_key}
          >
            {node.node_key}
          </span>
        </Space>
        {/*
          连接时间单独一行并给出两件事：多久以前（判断"还在不在"）、
          确切时刻（判断"什么时候来过"）。只给相对时间，读者没法报障；
          只给绝对时间，读者得自己算差。
        */}
        <Text style={{ color: tokens.color.textMuted, fontSize: 12 }}>
          {node.last_seen_at
            ? `连接时间 ${formatDate(node.last_seen_at)} · ${relativeTime(node.last_seen_at)}`
            : '尚未连接过'}
        </Text>
        <Text style={{ color: tokens.color.textDisabled, fontSize: 12 }}>
          {node.version ? `节点包 ${node.version}` : '节点包版本未知'}
          {node.comfyui_version ? ` · ComfyUI ${node.comfyui_version}` : ''}
          {node.platform ? ` · ${node.platform}` : ''}
          {pushed ? ` · 已推送 ${pushed.pushed_count} 条（${formatBytes(pushed.pushed_bytes)}）` : ''}
          {pushed && pushed.last_pushed_at
            ? ` · 最近推送 ${relativeTime(pushed.last_pushed_at)}`
            : ''}
        </Text>
      </div>

      <Space size="small" align="center">
        <Pill value={online ? '在线' : '离线'} tone={online ? 'success' : 'neutral'} />
      </Space>
    </div>
  );
}

export default function ComfyNodes(): JSX.Element {
  const nodesState = useApi<ComfyNode[]>('/comfy-nodes');
  const summaryState = useApi<ComfyNodePushSummary[]>('/comfy-nodes/pushes');
  const nodes = nodesState.data ?? [];
  const summary = summaryState.data ?? [];

  /**
   * 每台节点推了什么，按 node_key 索引。
   *
   * 取不到就不显示这一段 —— 推送统计失败不该让「机器还在不在」也看不见：
   * 那是两个问题，一个查不出来时另一个仍然有答案。但失败要在页面上说明，
   * 否则「统计查不出来」和「还没有推送」长得一模一样。
   */
  const pushedByKey = new Map<string, ComfyNodePushSummary>();
  for (const row of summary) {
    if (row.node_key) pushedByKey.set(row.node_key, row);
  }

  /**
   * Exactly one of the four result states is rendered — the error first, so a
   * failed request never leaves the skeleton on screen.
   */
  const listStatus = resolveDataStatus({
    loading: nodesState.loading,
    error: nodesState.error,
    hasData: nodesState.data !== undefined,
    isEmpty: nodes.length === 0,
  });

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: tokens.space[5] }}>
      <PageHeader
        title="ComfyUI 节点"
        subtitle={
          nodesState.loading || nodesState.error
            ? '正在读取已接入的 ComfyUI 安装'
            : `已接入本租户的 ComfyUI 安装 · 共 ${nodes.length} 台`
        }
        extra={
          <Button
            icon={<ReloadOutlined />}
            loading={nodesState.loading}
            onClick={() => void nodesState.reload()}
          >
            刷新
          </Button>
        }
      />

      <Panel tone="sunken">
        <Text style={{ color: tokens.color.textMuted, fontSize: 12, lineHeight: 1.7 }}>
          节点自己登记：把 DAM 节点包装进 ComfyUI 的 <code>custom_nodes/</code>，
          在「DAM 接入」节点里填上本平台地址和一个带 upload 权限的 API Key，
          节点就会把自己登记到这里。平台不发放节点，也不保存节点的密钥 ——
          这一页只显示节点报上来的名字、版本和心跳。
        </Text>
      </Panel>

      <section>
        {listStatus === 'loading' && (
          <Panel>
            <StateBlock status="loading" rows={4} />
          </Panel>
        )}

        {listStatus === 'error' && (
          <StateBlock
            status="error"
            title="节点列表加载失败"
            error={nodesState.error}
            errorFallback="无法加载 ComfyUI 节点"
            onRetry={() => void nodesState.reload()}
          />
        )}

        {listStatus === 'empty' && (
          <Panel>
            <StateBlock
              status="empty"
              title="还没有 ComfyUI 接入"
              description="节点自己来登记：装好节点包，跑一次「DAM 接入」，它就会出现在这里。"
            />
          </Panel>
        )}

        {listStatus === 'ready' && (
          <Space direction="vertical" size="small" style={{ width: '100%' }}>
            {/*
              推送统计是这一段旁边的第二个问题，它失败时要说出来 —— 否则
              「每台节点的推送量读不到」看起来和「每台节点都还没推送」一样。
            */}
            {summaryState.error && (
              <Panel>
                <StateBlock
                  status="error"
                  title="推送量读取失败"
                  error={summaryState.error}
                  errorFallback="无法读取每台节点的推送量（节点是否在线不受影响）"
                  onRetry={() => void summaryState.reload()}
                />
              </Panel>
            )}
            {nodes.map((node) => (
              <NodeRow key={node.id} node={node} pushed={pushedByKey.get(node.node_key)} />
            ))}
          </Space>
        )}
      </section>
    </div>
  );
}
