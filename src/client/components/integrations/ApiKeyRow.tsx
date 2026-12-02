import { Button, Popconfirm, Space, Switch } from 'antd';
import {
  CopyOutlined,
  DeleteOutlined,
  EditOutlined,
  KeyOutlined,
  UserOutlined,
} from '@ant-design/icons';
import { API_KEY_SCOPE_LABELS } from '@/api/apikeys';
import { Hint, Pill, type PillTone } from '@/components/ui';
import type { ApiKey, ApiKeyScope } from '@/types';
import { formatDate } from '@/utils/format';
import { tokens } from '@/theme/tokens';

export interface ApiKeyRowProps {
  apiKey: ApiKey;
  /** The switch is mid-flight for this key. */
  toggling: boolean;
  /** The revoke is mid-flight for this key. */
  revoking: boolean;
  /** 现在能不能写——平台管理员没选租户时不能写。 */
  canWrite: boolean;
  /** 不能写的时候，怎么才能写。 */
  hint: string | null;
  /** 现在能不能撤销——撤销是租户管理员的事。 */
  canDelete: boolean;
  /** 不能撤销的时候，怎么才能撤销。 */
  deleteHint: string | null;
  onEdit: (key: ApiKey) => void;
  onCopy: (text: string, label: string) => void;
  onToggleActive: (key: ApiKey, nextActive: boolean) => void;
  onRevoke: (key: ApiKey) => void;
}

/**
 * Scope → pill tone. The vocabulary is the backend's — `read`, `upload`,
 * `write`, `delete`, `*` — so the privileged scopes are the ones coloured as
 * dangerous, not a scope no key can ever carry.
 */
const SCOPE_TONES: Record<string, PillTone> = {
  read: 'accent',
  upload: 'success',
  write: 'accent',
  delete: 'danger',
  '*': 'danger',
};

function scopeTone(scope: ApiKeyScope): PillTone {
  return SCOPE_TONES[scope] ?? 'neutral';
}

/**
 * One API key in the integrations list.
 *
 * Lives in its own file so `pages/IntegrationsApiKeys.tsx` stays under the
 * 500-line cap the project keeps every source file under.
 */
export default function ApiKeyRow({
  apiKey,
  toggling,
  revoking,
  canWrite,
  hint,
  canDelete,
  deleteHint,
  onEdit,
  onCopy,
  onToggleActive,
  onRevoke,
}: ApiKeyRowProps): JSX.Element {
  const scopes = Array.isArray(apiKey.scopes) ? apiKey.scopes : [];

  return (
    <div
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: tokens.space[3],
        padding: tokens.space[3],
        background: tokens.color.panelAlt,
        border: `1px solid ${tokens.color.border}`,
        borderRadius: tokens.radius.md,
      }}
    >
      <KeyOutlined
        style={{ color: tokens.color.accent, fontSize: 16 }}
        aria-hidden
      />
      <div
        style={{
          display: 'flex',
          flexDirection: 'column',
          minWidth: 0,
          flex: 1,
        }}
      >
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: tokens.space[2],
          }}
        >
          <span
            style={{
              color: tokens.color.text,
              fontWeight: tokens.fontWeight.medium,
            }}
          >
            {apiKey.name}
          </span>
          <Hint title={canWrite ? '编辑名称与权限' : hint}>
            <Button
              size="small"
              type="text"
              icon={<EditOutlined />}
              disabled={!canWrite}
              onClick={() => onEdit(apiKey)}
              aria-label={`编辑 ${apiKey.name}`}
            />
          </Hint>
          <Hint title="复制 Key 摘要">
            <Button
              size="small"
              type="text"
              icon={<CopyOutlined />}
              onClick={() => onCopy(apiKey.key_masked, 'Key')}
              aria-label={`复制 ${apiKey.name} 的 Key 摘要`}
            />
          </Hint>
        </div>
        {apiKey.description ? (
          <span
            style={{
              color: tokens.color.textMuted,
              fontSize: tokens.fontSize.sm,
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              whiteSpace: 'nowrap',
            }}
            title={apiKey.description}
          >
            {apiKey.description}
          </span>
        ) : null}
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: tokens.space[2],
            flexWrap: 'wrap',
          }}
        >
          {/* Whose key this is. A tenant administrator sees every key in the
              tenant, so a row without an owner is a row they cannot act on. */}
          {apiKey.owner_username ? (
            <span
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 4,
                color: tokens.color.textMuted,
                fontSize: tokens.fontSize.sm,
              }}
              title={`属于账号 ${apiKey.owner_username}`}
            >
              <UserOutlined aria-hidden />
              {apiKey.owner_username}
            </span>
          ) : null}
          <span
            style={{
              fontFamily: tokens.font.mono,
              fontSize: tokens.fontSize.sm,
              color: tokens.color.textMuted,
              background: tokens.color.bgAlt,
              border: `1px solid ${tokens.color.border}`,
              padding: '0 6px',
              borderRadius: tokens.radius.sm,
            }}
            title={`prefix: ${apiKey.key_prefix}`}
          >
            {apiKey.key_prefix}
          </span>
          <span
            style={{
              fontFamily: tokens.font.mono,
              fontSize: tokens.fontSize.sm,
              color: tokens.color.text,
            }}
            title="已脱敏的完整 Key 摘要"
          >
            {apiKey.key_masked}
          </span>
        </div>
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: tokens.space[2],
            flexWrap: 'wrap',
            marginTop: 4,
          }}
        >
          <Space size={4} wrap>
            {scopes.length === 0 ? (
              <Pill value="无权限" tone="neutral" />
            ) : (
              scopes.map((scope) => (
                <Pill
                  key={scope}
                  value={`${API_KEY_SCOPE_LABELS[scope] ?? scope}(${scope})`}
                  tone={scopeTone(scope)}
                />
              ))
            )}
          </Space>
          <span
            style={{
              color: tokens.color.textMuted,
              fontSize: tokens.fontSize.xs,
            }}
          >
            {apiKey.expires_at ? `过期：${formatDate(apiKey.expires_at)}` : '永不过期'}
          </span>
        </div>
      </div>
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: tokens.space[2],
        }}
      >
        <Hint title={canWrite ? (apiKey.is_active ? '点击停用' : '点击启用') : hint}>
          <Switch
            checked={apiKey.is_active}
            loading={toggling}
            disabled={!canWrite}
            onChange={(checked) => onToggleActive(apiKey, checked)}
            aria-label={`切换 ${apiKey.name} 的启用状态`}
          />
        </Hint>
        {/* 撤销按钮住在 Popconfirm 里面，而 Popconfirm 要一个 DOM 节点挂
            载——所以提示包的是外面那层 span，而不是插在两者中间。 */}
        <Hint title={canDelete ? null : deleteHint}>
          <Popconfirm
            title="确认删除？"
            description="删除后这把 Key 立即失效，并从列表中消失。"
            okText="删除"
            cancelText="取消"
            okButtonProps={{ danger: true }}
            onConfirm={() => onRevoke(apiKey)}
          >
            <Button
              size="small"
              type="text"
              danger
              icon={<DeleteOutlined />}
              loading={revoking}
              disabled={!canDelete}
              aria-label={`撤销 ${apiKey.name}`}
            />
          </Popconfirm>
        </Hint>
      </div>
    </div>
  );
}
