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
import { PlusOutlined, SendOutlined } from '@ant-design/icons';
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
 * 每个角色能勾哪些权限，和服务端 `lib/api-key-scopes.js` 的 `API_KEY_SCOPES`
 * 逐档对齐：read=viewer，upload/write=editor，delete=admin，`*`=superadmin。
 *
 * 原来这里只禁掉了 `*`，于是 viewer 和 editor 都能勾 upload / write / delete。
 * 提交之后服务端在申请期就把够不着的钳掉了（`api-key-requests.js` 的
 * `clampScopes`），界面却一声不吭——用户申请了一个他拿不到的东西，还在
 * 「我的申请」里看到权限被悄悄改小，没有任何解释。
 *
 * 选择器只给能拿到的，和 MCP 页的 `ROLE_SCOPES` 是同一个做法。
 */
const ROLE_SCOPES: Record<string, ApiKeyScope[]> = {
  viewer: ['read'],
  editor: ['read', 'upload', 'write'],
  admin: ['read', 'upload', 'write', 'delete'],
  superadmin: ['read', 'upload', 'write', 'delete', '*'],
};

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
  /**
   * 个人工作区的用法：只有「申请」，没有「新建」。
   *
   * 凭据归个人，但**发放是管理员的事**。同一个组件放两个入口，会让
   * 「申请」和「发放」看起来是同一个人做的决定；换个页面放，职责就写在
   * 位置上了。
   */
  requestOnly?: boolean;
}

export default function IntegrationsApiKeys(props: IntegrationsApiKeysProps): JSX.Element {
  const {
    apiKeys,
    status,
    error,
    onReload,
    createOpen,
    onCreateRequest,
    onCreateClose,
    requestOnly = false,
  } = props;
  const { message } = App.useApp();

  // 写入要过两道门：角色够不够格（写要 editor 及以上），以及平台管理员
  // 没选租户时密钥没有落点——后端会拒（`TENANT_REQUIRED`）。撤销密钥是
  // 租户管理员的事。
  const { canWrite, canDelete, hint } = useRoleWrite();
  const { canWrite: tenantReady, hint: tenantHint } = useTenantWrite();
  const currentUser = useAuthStore((s) => s.user);

  /**
   * 这个页面放哪种入口，由**它属于谁**决定，不由角色决定。
   *
   *   - 工作区的「集成」= 这个租户的管理界面：**发放**凭据。只有「新建」。
   *     管理员在这里批准待审申请，也可以直接给某人建一把。
   *   - 个人工作区 = 我的东西：**请求**凭据。只有「申请」。
   *
   * 一开始两个按钮都摆着，结果是两种身份看起来在做同一件事。分开之后，
   * 「申请」和「发放」是两个地方、两个决定，页面本身就在说明职责。
   */
  const showCreate = !requestOnly;
  const showRequest = requestOnly;

  /** 新建要 editor；申请只要租户就位。 */
  const canCreate = canWrite;
  const canRequest = tenantReady;

  /**
   * 谁能删这一把 Key。
   *
   * 规则与服务端一致：
   *
   *   - **本人**随时可以删自己造的 Key——它本来就是他的凭据；
   *   - **租户管理员**可以删本租户任何人的（他负责这个租户的接入）；
   *   - 其他人不行。
   *
   * 原来这里用的是 `canDelete`（admin 及以上），于是普通成员看不到自己
   * Key 的删除按钮，只能「停用」——他自己的东西反而删不掉。
   */
  const canDeleteKey = (key: ApiKey): boolean => {
    if (canDelete) return true;
    return Boolean(currentUser && key.user_id === currentUser.id);
  };

  /**
   * 只给这个角色真的拿得到的权限；够不着的置灰，而不是让人勾完再被服务端
   * 静默丢掉。一个不认识的角色按最少的给——和 `roleLevel` 的兜底一致。
   */
  const allowedScopes = ROLE_SCOPES[currentUser?.role ?? 'viewer'] ?? ROLE_SCOPES.viewer;
  const scopeOptions = SCOPE_OPTIONS.map((option) =>
    allowedScopes.includes(option.value) ? option : { ...option, disabled: true },
  );

  const [createdPayload, setCreatedPayload] = useState<ApiKeyCreated | null>(null);
  const [revokingId, setRevokingId] = useState<string | null>(null);
  const [togglingId, setTogglingId] = useState<string | null>(null);
  const [editing, setEditing] = useState<ApiKey | null>(null);
  const [editOpen, setEditOpen] = useState<boolean>(false);
  /**
   * 弹窗这一次是用来**创建**还是**申请**。
   *
   * 两个按钮共用同一个表单和同一个弹窗，只有提交方式和文案不同。用状态
   * 记住「这一次是哪种」，比开两个弹窗省一份重复的表单，也让两边的字段
   * 不可能漂移。
   */
  const [createMode, setCreateMode] = useState<'create' | 'request'>('create');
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
    const isRequest = createMode === 'request';
    try {
      const payload = await apiKeysApi.create({
        name: values.name.trim(),
        scopes: values.scopes,
        description: (values.description ?? '').trim(),
        expires_at: values.expires_at ? values.expires_at.toISOString() : undefined,
        // 明确告诉服务端走哪条路：申请由审批决定，创建立刻生效。
        mode: isRequest ? 'request' : 'create',
      });
      closeCreate();
      // 两种结果，两种说法：拿到的是**现在就能用**的 Key，还是一个**申请**。
      // 把后者也弹「密钥生成成功」，会让人以为手里有东西可填。
      if (payload.status === 'pending') {
        message.success('申请已提交，等待租户管理员审批；批准后会显示一次明文 Key。');
      } else {
        setCreatedPayload(payload);
      }
      void onReload();
    } catch (e: unknown) {
      message.error(describeError(e, isRequest ? '申请 API Key 失败' : '新建 API Key 失败'));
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
      // 删除是终态：Key 立刻失效，并从列表里消失（行留在库里供审计）。
      message.success('已删除');
      await onReload();
    } catch (e: unknown) {
      message.error(describeError(e, '删除失败'));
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
      title={createMode === 'request' ? '申请 API Key' : '新建 API Key'}
      form={createForm}
      onCancel={closeCreate}
      onSubmit={onCreateSubmit}
      onValidationError={(e: unknown) => console.warn('[api-keys] create validation failed:', e)}
      okText={createMode === 'request' ? '提交申请' : '创建'}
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
            {/* 这个页面只放一种入口：
                租户管理界面发放（新建），个人工作区请求（申请）。 */}
            <Space>
              {showCreate ? (
                <Hint title={hint}>
                  <Button
                    type="primary"
                    icon={<PlusOutlined />}
                    disabled={!canCreate}
                    onClick={() => {
                      setCreateMode('create');
                      onCreateRequest();
                    }}
                    aria-label="新建 API Key"
                  >
                    新建 API Key
                  </Button>
                </Hint>
              ) : null}
              {showRequest ? (
                <Hint title={tenantReady ? '提交后由租户管理员在工作区的「集成」页审批' : tenantHint}>
                  <Button
                    type="primary"
                    icon={<SendOutlined />}
                    disabled={!canRequest}
                    onClick={() => {
                      setCreateMode('request');
                      onCreateRequest();
                    }}
                    aria-label="申请 API Key"
                  >
                    申请 API Key
                  </Button>
                </Hint>
              ) : null}
            </Space>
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
                showRequest
                  ? '提交申请，租户管理员批准后会显示一次明文 Key。'
                  : '新建一把，立刻可用。'
              }
              action={
                <Space>
                  {showCreate ? (
                    <Hint title={hint}>
                      <Button
                        type="primary"
                        icon={<PlusOutlined />}
                        disabled={!canCreate}
                        onClick={() => {
                          setCreateMode('create');
                          onCreateRequest();
                        }}
                        aria-label="新建 API Key"
                      >
                        新建 API Key
                      </Button>
                    </Hint>
                  ) : null}
                  {showRequest ? (
                    <Hint
                      title={
                        tenantReady ? '提交后由租户管理员在工作区的「集成」页审批' : tenantHint
                      }
                    >
                      <Button
                        type="primary"
                        icon={<SendOutlined />}
                        disabled={!canRequest}
                        onClick={() => {
                          setCreateMode('request');
                          onCreateRequest();
                        }}
                        aria-label="申请 API Key"
                      >
                        申请 API Key
                      </Button>
                    </Hint>
                  ) : null}
                </Space>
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
                  canDelete={canDeleteKey(k)}
                  deleteHint={canDeleteKey(k) ? null : '只能删除自己的 Key'}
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
      {/* 申请列表在凭据列表之后：先给能用的钥匙，再给还没批的申请。
          个人工作区里只看自己的申请，且没有审批按钮——审批在租户一侧。 */}
      <ApiKeyRequests onChanged={() => void onReload()} ownOnly={requestOnly} />
    </>
  );
}

/** A muted inline note; kept local so the file has no extra imports. */
function TextMuted({ children }: { children: React.ReactNode }): JSX.Element {
  return (
    <span style={{ color: tokens.color.textMuted, fontSize: tokens.fontSize.sm }}>{children}</span>
  );
}
