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
import {
  App,
  Alert,
  Button,
  Checkbox,
  DatePicker,
  Form,
  Input,
  Modal,
  Space,
  Typography,
} from 'antd';
import {
  CheckCircleOutlined,
  CopyOutlined,
  PlusOutlined,
} from '@ant-design/icons';
import dayjs, { type Dayjs } from 'dayjs';
import { API_KEY_SCOPES, API_KEY_SCOPE_LABELS, apiKeysApi } from '@/api/apikeys';
import ApiKeyRow from '@/components/integrations/ApiKeyRow';
import { useRoleWrite } from '@/hooks/useRoleWrite';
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
const SCOPE_ROLE_HINT =
  '提交后服务端会按当前账号角色自动收紧权限：普通成员仅可授予「读取」；' +
  '编辑可授予「读取 / 上传 / 写入」；租户管理员还可授予「删除」；' +
  '只有平台超级管理员可授予「全部权限（*）」。超出角色的权限不会生效。';

/** The create and the edit form carry exactly the same fields. */
interface ApiKeyFormValues {
  name: string;
  scopes: ApiKeyScope[];
  /** 这个 Key 是干什么用的——「渲染农场用的」「CI 流水线用的」。 */
  description?: string;
  /** 表单里是 Dayjs 对象；提交时转成 ISO-8601 字符串，留空表示永不过期。 */
  expires_at?: Dayjs | null;
}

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
  const currentUser = useAuthStore((s) => s.user);
  const isSuperadmin = currentUser?.role === 'superadmin';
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
      setCreatedPayload(payload);
      closeCreate();
      void onReload();
    } catch (e: unknown) {
      message.error(describeError(e, '新建 API Key 失败'));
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
      title="新建 API Key"
      form={createForm}
      onCancel={closeCreate}
      onSubmit={onCreateSubmit}
      onValidationError={(e: unknown) => console.warn('[api-keys] create validation failed:', e)}
      okText="创建"
      width={520}
    >
      <Form
        form={createForm}
        layout="vertical"
        preserve={false}
        initialValues={{ scopes: ['read', 'upload'] }}
      >
        <Form.Item
          name="name"
          label="名称"
          rules={[{ required: true, message: '请输入 API Key 名称' }]}
        >
          <Input placeholder="例如：AI 内容生成系统" autoFocus />
        </Form.Item>
        <Form.Item
          name="description"
          label="说明"
          extra="写清楚这个 Key 是谁在用——「渲染农场」「CI 流水线」。"
        >
          <Input.TextArea
            rows={2}
            maxLength={500}
            showCount
            placeholder="例如：给渲染农场投递素材用"
          />
        </Form.Item>
        <Alert
          type="info"
          showIcon
          message="权限范围说明"
          description={SCOPE_ROLE_HINT}
          style={{ marginBottom: tokens.space[3] }}
        />
        <Form.Item
          name="scopes"
          label="权限范围"
          extra="「全部权限（*）」仅平台超级管理员可选。"
          rules={[{ required: true, type: 'array', min: 1, message: '至少选择一项权限' }]}
        >
          <Checkbox.Group options={scopeOptions} />
        </Form.Item>
        <Form.Item name="expires_at" label="过期时间" extra="留空表示永不过期。">
          <DatePicker
            showTime
            aria-label="过期时间"
            format="YYYY-MM-DD HH:mm:ss"
            placeholder="选择过期时间（留空表示永不过期）"
            style={{ width: '100%' }}
          />
        </Form.Item>
      </Form>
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
      <Form form={editForm} layout="vertical" preserve={false}>
        <Form.Item
          name="name"
          label="名称"
          rules={[{ required: true, message: '请输入 API Key 名称' }]}
        >
          <Input autoFocus />
        </Form.Item>
        <Form.Item
          name="description"
          label="说明"
          extra="写清楚这个 Key 是谁在用——「渲染农场」「CI 流水线」。"
        >
          <Input.TextArea rows={2} maxLength={500} showCount />
        </Form.Item>
        <Alert
          type="info"
          showIcon
          message="权限范围说明"
          description={SCOPE_ROLE_HINT}
          style={{ marginBottom: tokens.space[3] }}
        />
        <Form.Item
          name="scopes"
          label="权限范围"
          extra="「全部权限（*）」仅平台超级管理员可选。"
          rules={[{ required: true, type: 'array', min: 1, message: '至少选择一项权限' }]}
        >
          <Checkbox.Group options={scopeOptions} />
        </Form.Item>
        <Form.Item name="expires_at" label="过期时间" extra="留空表示永不过期。">
          <DatePicker
            showTime
            aria-label="过期时间"
            format="YYYY-MM-DD HH:mm:ss"
            placeholder="选择过期时间（留空表示永不过期）"
            style={{ width: '100%' }}
          />
        </Form.Item>
        <TextMuted>修改权限范围或过期时间会立即影响该 Key 的调用；密钥本身不可更改。</TextMuted>
      </Form>
    </FormModal>
  );

  const createdModal = createdPayload ? (
    <Modal
      title="API Key 创建成功"
      open
      onCancel={() => setCreatedPayload(null)}
      footer={[
        <Button
          key="copy"
          type="primary"
          icon={<CopyOutlined />}
          onClick={() => void onCopy(createdPayload.key, 'API Key')}
        >
          复制完整 Key
        </Button>,
        <Button
          key="close"
          icon={<CheckCircleOutlined />}
          onClick={() => setCreatedPayload(null)}
        >
          我已保存，关闭
        </Button>,
      ]}
      width={560}
    >
      <Alert
        type="warning"
        showIcon
        message="请立即保存完整 Key"
        description={createdPayload.warning ?? '出于安全考虑，关闭此弹窗后将无法再次查看完整 Key，只能重新创建。'}
        style={{ marginBottom: tokens.space[3] }}
      />
      {/* Read-only input: the plain key must not be autofilled, spell-checked
          or picked up as a form field by the browser. */}
      <Input
        readOnly
        spellCheck={false}
        autoComplete="off"
        aria-label="完整 API Key，仅在此处显示一次"
        value={createdPayload.key}
        style={{
          fontFamily: tokens.font.mono,
          fontSize: tokens.fontSize.base,
          color: tokens.color.text,
          background: tokens.color.bgAlt,
          border: `1px solid ${tokens.color.border}`,
          borderRadius: tokens.radius.md,
          padding: tokens.space[3],
        }}
      />
    </Modal>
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
            <Hint title={hint}>
              <Button
                type="primary"
                icon={<PlusOutlined />}
                disabled={!canWrite}
                onClick={onCreateRequest}
                aria-label="新建 API Key"
              >
                新建 API Key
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
              description="创建一个 API Key，让外部系统可以访问资产。"
              action={
                <Hint title={hint}>
                  <Button
                    type="primary"
                    icon={<PlusOutlined />}
                    disabled={!canWrite}
                    onClick={onCreateRequest}
                    aria-label="新建 API Key"
                  >
                    新建 API Key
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
    </>
  );
}

/** A muted inline note; kept local so the file has no extra imports. */
function TextMuted({ children }: { children: React.ReactNode }): JSX.Element {
  return (
    <span style={{ color: tokens.color.textMuted, fontSize: tokens.fontSize.sm }}>{children}</span>
  );
}
