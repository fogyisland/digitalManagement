/**
 * API Keys section for Integrations (Task 17).
 *
 * Lists API keys and supports create, edit (name / scopes / expiry),
 * activate / deactivate and revoke. The masked key is always visible (the
 * server returns `key_masked`); the raw key surfaces exactly once in the
 * post-create modal.
 *
 * Backend: `GET/POST /api/v1/api-keys`, `PUT /api/v1/api-keys/:id`
 * (name / scopes / expires_at / is_active) and `DELETE /api/v1/api-keys/:id`
 * (deactivates the key but keeps the row for audit).
 *
 * The scope vocabulary is fixed by the backend (`KNOWN_SCOPES` in
 * `backend/src/routes/apikeys.js`) and mirrored by
 * `API_KEY_SCOPES` in `@/api/apikeys` — the UI never invents a scope.
 *
 * The create modal belongs to this section (it owns the form state), but
 * the page owns *whether* it is open: the page passes a controlled
 * `createOpen` flag and this section asks for it through `onCreateRequest`,
 * so no tick counter has to be shared between the two components.
 */

import { useEffect, useState } from 'react';
import { App, Button, Form, Input, Space, Typography } from 'antd';
import { PlusOutlined } from '@ant-design/icons';
import dayjs, { type Dayjs } from 'dayjs';
import { API_KEY_SCOPES, API_KEY_SCOPE_LABELS, apiKeysApi } from '@/api/apikeys';
import ApiKeyRow from '@/components/integrations/ApiKeyRow';
import ApiKeyRequests from '@/components/integrations/ApiKeyRequests';
import ApiKeyForm, { type ApiKeyFormValues } from '@/components/integrations/ApiKeyForm';
import OneTimeKeyModal from '@/components/integrations/OneTimeKeyModal';
import { useRoleWrite } from '@/hooks/useRoleWrite';
import { useTenantWrite } from '@/hooks/useTenantWrite';
import { useAuthStore } from '@/stores/authStore';
import {
  FormModal,
  Hint,
  Panel,
  StateBlock,
  type StateBlockStatus,
} from '@/components/ui';
import type { ApiKey, ApiKeyCreated, ApiKeyScope } from '@/types';
import { describeError } from '@/utils/errors';
import { tokens } from '@/theme/tokens';

const { Title } = Typography;

/**
 * The scope checkboxes are derived from the backend whitelist so the UI
 * can never offer a scope the API would reject with 400.
 */
const SCOPE_OPTIONS: ReadonlyArray<{ value: ApiKeyScope; label: string }> =
  API_KEY_SCOPES.map((scope) => ({
    value: scope,
    label: `${API_KEY_SCOPE_LABELS[scope]} (${scope})`,
  }));

/**
 * 密钥不能比创建它的账号更强大：服务端会把超出角色的权限收紧。
 * 这里只做提示与前端禁用，不改变服务端行为。
 */
/** The create and the edit form carry the same fields — see `ApiKeyForm`. */

/**
 * 服务端把过期时间以 UTC 的 MySQL DATETIME（`YYYY-MM-DD HH:mm:ss`）返回。
 * 显式按 UTC 解析，避免编辑保存时因浏览器时区产生偏移量。
 */
function parseExpiry(raw: string | null | undefined): Dayjs | null {
  if (!raw) return null;
  const normalized = raw.includes('T') ? raw : `${raw.replace(' ', 'T')}Z`;
  const parsed = dayjs(normalized);
  return parsed.isValid() ? parsed : null;
}

interface IntegrationsApiKeysProps {
  apiKeys: ApiKey[];
  /** Result state resolved by the page — see `resolveDataStatus`. */
  status: StateBlockStatus | 'ready';
  error?: Error;
  onReload: () => Promise<void>;
  /** Controlled open state of the create modal. */
  createOpen: boolean;
  /** Asks the page to open the create modal. */
  onCreateRequest: () => void;
  /** The page closed the create modal. */
  onCreateClose: () => void;
}

export default function IntegrationsApiKeys(props: IntegrationsApiKeysProps): JSX.Element {
  const { apiKeys, status, error, onReload, createOpen, onCreateRequest, onCreateClose } = props;
  const { message } = App.useApp();

  // 写入要过两道门：角色够不够格（写要 editor 及以上），以及平台管理员
  // 没选租户时密钥没有落点——后端会拒（`TENANT_REQUIRED`）。撤销密钥是
  // 租户管理员的事。
  const { canWrite, canDelete, hint, deleteHint } = useRoleWrite();
  const { canWrite: tenantReady, hint: tenantHint } = useTenantWrite();
  const currentUser = useAuthStore((s) => s.user);
  const isSuperadmin = currentUser?.role === 'superadmin';

  /**
   * 谁能**立刻**拿到 Key，谁只能**申请**。
   *
   * editor 及以上本来就有写权限，一把 Key 不可能比它的主人更强，所以直接
   * 签发；viewer 没有创建权限，但同样需要接入——他提交的是申请，由租户
   * 管理员批准。后端的判断与这里一致（`roleLevel(role) >= editor`）。
   *
   * 申请**不需要** editor：它要的是「租户已选定」这一道门，因此这里用
   * `tenantReady` 而不是 `canWrite`——否则 viewer 会看到一个灰掉的申请按钮，
   * 而那正是这个功能存在的原因。
   */
  const mayCreateNow = currentUser?.role !== 'viewer';
  const mayApply = !mayCreateNow;
  const actionLabel = mayCreateNow ? '新建 API Key' : '申请 API Key';
  /** 这个按钮什么时候能点：创建要 editor，申请只要租户就位。 */
  const canSubmitAction = mayCreateNow ? canWrite : tenantReady;
  const actionHint = mayCreateNow ? hint : tenantHint;

  /** `*` 只有平台超级管理员能勾选；其余权限对所有角色开放。 */
  const scopeOptions = SCOPE_OPTIONS.map((option) =>
    option.value === '*' ? { ...option, disabled: !isSuperadmin } : option,
  );

  const [createdPayload, setCreatedPayload] = useState<ApiKeyCreated | null>(null);
  const [revokingId, setRevokingId] = useState<string | null>(null);
  const [togglingId, setTogglingId] = useState<string | null>(null);
  const [editing, setEditing] = useState<ApiKey | null>(null);
  const [editOpen, setEditOpen] = useState<boolean>(false);
  const [createForm] = Form.useForm<ApiKeyFormValues>();
  const [editForm] = Form.useForm<ApiKeyFormValues>();

  /**
   * The page owns the open state, so the form has to be reset whenever the
   * modal is (re)opened — otherwise a half-filled draft from the last
   * attempt leaks into the next one.
   */
  useEffect(() => {
    if (!createOpen) return;
    createForm.resetFields();
    createForm.setFieldValue('scopes', ['read', 'upload']);
  }, [createOpen, createForm]);

  /** Cancel / close must clear the draft, expiry included. */
  const closeCreate = (): void => {
    createForm.resetFields();
    onCreateClose();
  };

  const openEdit = (key: ApiKey): void => {
    setEditing(key);
    editForm.setFieldsValue({
      name: key.name,
      scopes: key.scopes ?? [],
      description: key.description ?? '',
      expires_at: parseExpiry(key.expires_at),
    });
    setEditOpen(true);
  };

  const closeEdit = (): void => {
    setEditOpen(false);
    setEditing(null);
    editForm.resetFields();
  };

  const onCreateSubmit = async (values: ApiKeyFormValues): Promise<void> => {
    try {
      const payload = await apiKeysApi.create({
        name: values.name.trim(),
        scopes: values.scopes,
        description: (values.description ?? '').trim(),
        expires_at: values.expires_at ? values.expires_at.toISOString() : undefined,
      });
      closeCreate();
      // 两种结果，两种说法：编辑器拿到的是**现在就能用**的 Key；查看者
      // 拿到的是一个**申请**，还没有凭据。把后者也弹「密钥生成成功」，
      // 会让人以为手里有东西可填。
      if (payload.status === 'pending') {
        message.success('申请已提交，等待租户管理员审批；批准后会显示一次明文 Key。');
      } else {
        setCreatedPayload(payload);
      }
      void onReload();
    } catch (e: unknown) {
      message.error(describeError(e, mayApply ? '申请 API Key 失败' : '新建 API Key 失败'));
    }
  };

  const onEditSubmit = async (values: ApiKeyFormValues): Promise<void> => {
    if (!editing) return;
    try {
      await apiKeysApi.update(editing.id, {
        name: values.name.trim(),
        scopes: values.scopes,
        description: (values.description ?? '').trim(),
        // 服务端把空字符串当作「清除过期时间」。
        expires_at: values.expires_at ? values.expires_at.toISOString() : '',
      });
      message.success('已保存');
      closeEdit();
      await onReload();
    } catch (e: unknown) {
      message.error(describeError(e, '保存 API Key 失败'));
    }
  };

  /**
   * Toggle the key's active state.
   *
   * `PUT /api-keys/:id` accepts `is_active`, so both directions are a
   * real backend operation — deactivating keeps the row (same effect as
   * DELETE) and activating revives a revoked key.
   */
  const onToggleActive = async (key: ApiKey, nextActive: boolean): Promise<void> => {
    setTogglingId(key.id);
    try {
      await apiKeysApi.update(key.id, { is_active: nextActive });
      message.success(nextActive ? '已启用' : '已停用');
      await onReload();
    } catch (e: unknown) {
      message.error(describeError(e, nextActive ? '启用失败' : '停用失败'));
    } finally {
      setTogglingId(null);
    }
  };

  const onRevoke = async (key: ApiKey): Promise<void> => {
    setRevokingId(key.id);
    try {
      await apiKeysApi.revoke(key.id);
      message.success('已撤销');
      await onReload();
    } catch (e: unknown) {
      message.error(describeError(e, '撤销失败'));
    } finally {
      setRevokingId(null);
    }
  };

  const onCopy = async (text: string, label: string): Promise<void> => {
    try {
      await navigator.clipboard.writeText(text);
      message.success(`${label}已复制到剪贴板`);
    } catch (e: unknown) {
      console.warn('[api-keys] clipboard write failed:', e);
      message.error('剪贴板不可用，请手动复制');
    }
  };

  // === Render ===

  const createModal = (
    <FormModal
      open={createOpen}
      title={mayCreateNow ? '新建 API Key' : '申请 API Key'}
      form={createForm}
      onCancel={closeCreate}
      onSubmit={onCreateSubmit}
      onValidationError={(e: unknown) => console.warn('[api-keys] create validation failed:', e)}
      okText={mayCreateNow ? '创建' : '提交申请'}
      width={520}
    >
      <ApiKeyForm form={createForm} scopeOptions={scopeOptions} />
    </FormModal>
  );

  const editModal = (
    <FormModal
      open={editOpen}
      title="编辑 API Key"
      form={editForm}
      onCancel={closeEdit}
      onSubmit={onEditSubmit}
      onValidationError={(e: unknown) => console.warn('[api-keys] edit validation failed:', e)}
      okText="保存"
      width={520}
    >
      <ApiKeyForm form={editForm} scopeOptions={scopeOptions} editing />
    </FormModal>
  );

  const createdModal = createdPayload ? (
    <OneTimeKeyModal
      title="API Key 创建成功"
      value={createdPayload.key ?? ''}
      warning={createdPayload.warning}
      onClose={() => setCreatedPayload(null)}
      onCopy={(text) => void onCopy(text, 'API Key')}
    />
  ) : null;

  return (
    <>
      <Panel>
        <div style={{ display: 'flex', flexDirection: 'column', gap: tokens.space[3] }}>
          <div
            style={{
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
            }}
          >
            <Title
              level={4}
              style={{
                margin: 0,
                color: tokens.color.text,
                fontWeight: tokens.fontWeight.semibold,
              }}
            >
              API Key
            </Title>
            <Hint title={actionHint}>
              <Button
                type="primary"
                icon={<PlusOutlined />}
                // 不再是灰的：viewer 点它是**提交申请**，不是创建。灰掉一个
                // 「申请」按钮等于告诉低权限成员「你没有路可走」。
                disabled={!canSubmitAction}
                onClick={onCreateRequest}
                aria-label={actionLabel}
              >
                {actionLabel}
              </Button>
            </Hint>
          </div>

          {status === 'loading' && <StateBlock status="loading" rows={3} />}

          {status === 'error' && (
            <StateBlock
              status="error"
              title="加载 API Key 失败"
              error={error}
              errorFallback="无法加载 API Key 列表"
              onRetry={() => void onReload()}
            />
          )}

          {status === 'empty' && (
            <StateBlock
              status="empty"
              title="还没有 API Key"
              description={
                mayCreateNow
                  ? '创建一个 API Key，让外部系统可以访问资产。'
                  : '你还不能自己创建 Key。提交申请，租户管理员批准后就能拿到一把。'
              }
              action={
                <Hint title={actionHint}>
                  <Button
                    type="primary"
                    icon={<PlusOutlined />}
                    disabled={!canSubmitAction}
                    onClick={onCreateRequest}
                    aria-label={actionLabel}
                  >
                    {actionLabel}
                  </Button>
                </Hint>
              }
            />
          )}

          {status === 'ready' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: tokens.space[3] }}>
              {apiKeys.map((k) => (
                <ApiKeyRow
                  key={k.id}
                  apiKey={k}
                  toggling={togglingId === k.id}
                  revoking={revokingId === k.id}
                  canWrite={canWrite}
                  hint={hint}
                  canDelete={canDelete}
                  deleteHint={deleteHint}
                  onEdit={openEdit}
                  onCopy={(text, label) => void onCopy(text, label)}
                  onToggleActive={(key, next) => void onToggleActive(key, next)}
                  onRevoke={(key) => void onRevoke(key)}
                />
              ))}
            </div>
          )}
        </div>
      </Panel>
      {createModal}
      {editModal}
      {createdModal}
      {/* 申请列表在凭据列表之后：先给能用的钥匙，再给还没批的申请。 */}
      <ApiKeyRequests onChanged={() => void onReload()} />
    </>
  );
}

/** A muted inline note; kept local so the file has no extra imports. */
function TextMuted({ children }: { children: React.ReactNode }): JSX.Element {
  return (
    <span style={{ color: tokens.color.textMuted, fontSize: tokens.fontSize.sm }}>{children}</span>
  );
}
