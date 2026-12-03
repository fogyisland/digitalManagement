/**
 * 待审批的 API Key 申请。
 *
 * ## 为什么单独一块
 *
 * 一份**申请**还不是凭据：`pending` 的行没有可用的 Key，`rejected` 的被拒了。
 * 把它们混进「我的 API Key」列表，人会以为那里有一把能用的钥匙——所以列表
 * 只显示 `active`，申请在这里单独呈现。
 *
 * ## 谁看到什么
 *
 *   - 租户管理员看到全租户的申请，并且能批准/拒绝；
 *   - 申请人看到**自己**的申请，用来确认「我交上去了，还在排队」——没有
 *     这一块，提交之后就只剩一个一闪而过的 toast，人不知道自己等到哪一步。
 *
 * ## 批准就是生成
 *
 * 明文只在批准那一刻存在，并且只交给批准人一次。所以批准后弹一个只能看
 * 一次的框，和「新建成功」用的是同一种呈现。
 */

import { useCallback, useEffect, useState } from 'react';
import { App, Button, Input, Modal, Popconfirm, Space, Typography } from 'antd';
import {
  CheckCircleOutlined,
  CopyOutlined,
  CloseCircleOutlined,
} from '@ant-design/icons';
import { apiKeysApi } from '@/api/apikeys';
import { Hint, Panel, Pill, StateBlock } from '@/components/ui';
import { useAuthStore } from '@/stores/authStore';
import type { ApiKey, ApiKeyCreated } from '@/types';
import { tokens } from '@/theme/tokens';
import { describeError, toError } from '@/utils/errors';
import { formatDate } from '@/utils/format';

const { Text } = Typography;

export interface ApiKeyRequestsProps {
  /** 申请变化后让父级刷新列表。 */
  onChanged: () => void;
  /**
   * 只在个人工作区：只显示**自己**的申请，不出现审批按钮。
   *
   * 审批属于租户一侧。租户管理员本人也可能有这个页面（他也是用户），
   * 如果这里给他审批权，等于把「租户管理」搬进了「我的东西」。
   */
  ownOnly?: boolean;
}

export default function ApiKeyRequests({
  onChanged,
  ownOnly = false,
}: ApiKeyRequestsProps): JSX.Element {
  const { message } = App.useApp();
  const user = useAuthStore((s) => s.user);
  const isTenantAdmin = !ownOnly && (user?.role === 'admin' || user?.role === 'superadmin');

  const [requests, setRequests] = useState<ApiKey[] | null>(null);
  const [error, setError] = useState<Error | null>(null);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [issued, setIssued] = useState<ApiKeyCreated | null>(null);

  const load = useCallback(async (): Promise<void> => {
    setLoading(true);
    setError(null);
    try {
      setRequests(await apiKeysApi.requests({ ownOnly }));
    } catch (e: unknown) {
      // `String(e)` 会把一个非 Error 的抛出物变成 `[object Object]`，再被
      // `StateBlock` 当成消息原样吐给用户。`toError` 认得 axios 的形状。
      setError(toError(e, '加载申请列表失败'));
      setRequests([]);
    } finally {
      setLoading(false);
    }
  }, [ownOnly]);

  useEffect(() => {
    void load();
  }, [load]);

  const onApprove = async (request: ApiKey): Promise<void> => {
    setBusyId(request.id);
    try {
      const created = await apiKeysApi.approve(request.id);
      // The secret exists only now, and only once.
      setIssued(created);
      await load();
      onChanged();
    } catch (e: unknown) {
      message.error(describeError(e, '批准失败'));
    } finally {
      setBusyId(null);
    }
  };

  const onReject = async (request: ApiKey): Promise<void> => {
    setBusyId(request.id);
    try {
      await apiKeysApi.reject(request.id, '未通过审批');
      message.success('已拒绝该申请');
      await load();
      onChanged();
    } catch (e: unknown) {
      message.error(describeError(e, '拒绝失败'));
    } finally {
      setBusyId(null);
    }
  };

  const onCopy = async (text: string): Promise<void> => {
    try {
      await navigator.clipboard.writeText(text);
      message.success('已复制');
    } catch {
      message.warning('浏览器拒绝了剪贴板访问，请手动选中复制');
    }
  };

  const pending = (requests ?? []).filter((row) => row.status === 'pending');
  const rejected = (requests ?? []).filter((row) => row.status === 'rejected');

  // Nothing to show and nothing went wrong: stay out of the page's way. A
  // member with no application should not see an empty "applications" block.
  if (!loading && !error && pending.length === 0 && rejected.length === 0) {
    return <></>;
  }

  return (
    <>
      <Panel
        as="section"
        title={
          <Space size="small" align="center">
            <span>API Key 申请</span>
            {pending.length > 0 ? (
              <Pill value={`${pending.length} 待审批`} tone="accent" />
            ) : null}
          </Space>
        }
      >
        {loading ? <StateBlock status="loading" rows={2} /> : null}

        {error ? (
          <StateBlock
            status="error"
            title="加载申请列表失败"
            error={error}
            errorFallback="无法加载申请"
            onRetry={() => void load()}
          />
        ) : null}

        {pending.map((row) => (
          <div
            key={row.id}
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: tokens.space[3],
              padding: tokens.space[3],
              marginBottom: tokens.space[2],
              background: tokens.color.panelAlt,
              border: `1px solid ${tokens.color.border}`,
              borderRadius: tokens.radius.md,
              flexWrap: 'wrap',
            }}
          >
            <div style={{ flex: 1, minWidth: 180 }}>
              <div style={{ color: tokens.color.text, fontWeight: tokens.fontWeight.medium }}>
                {row.name}
              </div>
              <Text style={{ color: tokens.color.textMuted, fontSize: tokens.fontSize.xs }}>
                {row.owner_username ? `${row.owner_username} · ` : ''}
                申请于 {formatDate(row.created_at)} · 权限 {row.scopes.join(', ') || '无'}
              </Text>
            </div>

            {isTenantAdmin ? (
              <Space>
                <Popconfirm
                  title="批准这个申请？"
                  description="批准后立即生成一把可用的 Key，明文只显示一次。"
                  okText="批准"
                  cancelText="取消"
                  onConfirm={() => void onApprove(row)}
                >
                  <Button
                    type="primary"
                    size="small"
                    icon={<CheckCircleOutlined />}
                    loading={busyId === row.id}
                  >
                    批准
                  </Button>
                </Popconfirm>
                <Button
                  size="small"
                  danger
                  icon={<CloseCircleOutlined />}
                  loading={busyId === row.id}
                  onClick={() => void onReject(row)}
                >
                  拒绝
                </Button>
              </Space>
            ) : (
              <Hint title={null}>
                <Pill value="等待审批" tone="neutral" />
              </Hint>
            )}
          </div>
        ))}

        {rejected.map((row) => (
          <div
            key={row.id}
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: tokens.space[3],
              padding: tokens.space[3],
              marginBottom: tokens.space[2],
              background: tokens.color.panelAlt,
              border: `1px solid ${tokens.color.border}`,
              borderRadius: tokens.radius.md,
            }}
          >
            <div style={{ flex: 1, minWidth: 180 }}>
              <div style={{ color: tokens.color.textMuted }}>{row.name}</div>
              <Text style={{ color: tokens.color.textMuted, fontSize: tokens.fontSize.xs }}>
                已拒绝
                {row.decision_note ? ` · ${row.decision_note}` : ''}
                {row.decided_at ? ` · ${formatDate(row.decided_at)}` : ''}
              </Text>
            </div>
            <Pill value="已拒绝" tone="danger" />
          </div>
        ))}
      </Panel>

      {issued ? (
        <Modal
          title="已批准，这是明文 Key"
          open
          onCancel={() => setIssued(null)}
          footer={[
            <Button
              key="copy"
              type="primary"
              icon={<CopyOutlined />}
              onClick={() => void onCopy(issued.key ?? '')}
            >
              复制明文 Key
            </Button>,
            <Button key="close" icon={<CheckCircleOutlined />} onClick={() => setIssued(null)}>
              已转交申请人，关闭
            </Button>,
          ]}
        >
          <Text style={{ color: tokens.color.textMuted, display: 'block', marginBottom: tokens.space[3] }}>
            请把它交给申请人一次。关闭后无法再次查看，只能重新申请。
          </Text>
          <Input
            readOnly
            value={issued.key ?? ''}
            style={{ fontFamily: tokens.font.mono }}
            aria-label="明文 API Key"
          />
        </Modal>
      ) : null}
    </>
  );
}