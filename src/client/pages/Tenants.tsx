/**
 * Tenants — the platform administrator's tenant list.
 *
 * The tenant is the boundary every row of the library belongs to. A tenant
 * administrator manages the contents of their own tenant; this page is the
 * other half: how many tenants there are, what they are called, whether they
 * are open, and — when a tenant is emptied out and gone for good — how to
 * remove it.
 *
 * Visual language:
 *   - the shared `PageHeader` / `Panel` / `Pill` / `FormModal` components
 *   - tokens.font.mono for ids, slugs and dates
 *   - the same table shape as the user management page
 *
 * ## The two ways to close a tenant
 *
 * Suspending is the switch: the tenant's accounts are locked out at once and
 * its rows stay. Removing is the other one — the tenant and everything inside
 * it go, and nothing comes back. So removing asks the operator to type the
 * tenant's id first: a mis-click must not take a library with it.
 */
import { useCallback, useEffect, useState } from 'react';
import {
  App,
  Button,
  Form,
  Input,
  InputNumber,
  Modal,
  Popconfirm,
  Select,
  Space,
  Table,
  Typography,
} from 'antd';
import {
  CheckOutlined,
  CloseOutlined,
  DeleteOutlined,
  EditOutlined,
  PauseCircleOutlined,
  PlayCircleOutlined,
  PlusOutlined,
} from '@ant-design/icons';
import { useNavigate } from 'react-router-dom';
import { platformApi } from '@/api/platform';
import { tenantsApi } from '@/api/tenants';
import { useAuthStore } from '@/stores/authStore';
import type {
  CreatedTenantAdmin,
  Tenant,
  TenantInput,
  TenantRegistration,
  TenantRegistrationStatus,
} from '@/types';
import { FormModal, PageHeader, Panel, Pill, StateBlock } from '@/components/ui';
import { tokens } from '@/theme/tokens';
import { formatBytes, formatDate } from '@/utils/format';
import { toError, describeError } from '@/utils/errors';

const { Text } = Typography;

const GB = 1024 * 1024 * 1024;
const toBytes = (gb: number | null | undefined): number | null =>
  gb === null || gb === undefined || gb === 0 ? null : Math.round(gb * GB);
const toGb = (bytes: number | null | undefined): number | null =>
  bytes === null || bytes === undefined ? null : Math.round((bytes / GB) * 100) / 100;

interface CreateTenantValues {
  name: string;
  slug?: string;
  id?: string;
  quota_gb?: number | null;
  default_user_quota_gb?: number | null;
  admin_username?: string;
  admin_email?: string;
  admin_password?: string;
  /** Internal marker: the username this form derived, not one the operator typed. */
  __derived_from?: string;
}

interface EditTenantValues {
  name?: string;
  slug?: string;
  status?: 'active' | 'suspended';
  quota_gb?: number | null;
  default_user_quota_gb?: number | null;
}

const STATUS_OPTIONS: { value: 'active' | 'suspended'; label: string }[] = [
  { value: 'active', label: '启用' },
  { value: 'suspended', label: '停用' },
];

/** Which applications the review queue shows. */
const REGISTRATION_STATUS_OPTIONS: { value: TenantRegistrationStatus | ''; label: string }[] = [
  { value: '', label: '全部' },
  { value: 'pending', label: '待审批' },
  { value: 'approved', label: '已批准' },
  { value: 'rejected', label: '已拒绝' },
];

export default function Tenants(): JSX.Element {
  const { message } = App.useApp();
  const navigate = useNavigate();
  const currentUser = useAuthStore((s) => s.user);

  const [tenants, setTenants] = useState<Tenant[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<Error | undefined>();

  const [registrations, setRegistrations] = useState<TenantRegistration[]>([]);
  const [registrationStatus, setRegistrationStatus] = useState<TenantRegistrationStatus | ''>('');
  const [registrationLoading, setRegistrationLoading] = useState(false);
  const [registrationError, setRegistrationError] = useState<Error | undefined>();
  const [rejecting, setRejecting] = useState<TenantRegistration | null>(null);
  const [rejectReason, setRejectReason] = useState('');
  /** A pending application whose applicant account is being corrected. */
  const [editingApplicant, setEditingApplicant] = useState<TenantRegistration | null>(null);
  const [applicantForm] = Form.useForm<{ admin_username: string; admin_email: string }>();

  const [createOpen, setCreateOpen] = useState(false);
  const [editOpen, setEditOpen] = useState(false);
  const [editing, setEditing] = useState<Tenant | null>(null);
  const [removing, setRemoving] = useState<Tenant | null>(null);
  const [removeInput, setRemoveInput] = useState('');

  const [createForm] = Form.useForm<CreateTenantValues>();
  const [editForm] = Form.useForm<EditTenantValues>();

  const load = useCallback(async (): Promise<void> => {
    setLoading(true);
    try {
      const response = await tenantsApi.list();
      setTenants(response.items);
      setError(undefined);
    } catch (e: unknown) {
      setError(toError(e, '加载租户列表失败'));
      setTenants([]);
    } finally {
      setLoading(false);
    }
  }, []);

  const loadRegistrations = useCallback(async (): Promise<void> => {
    setRegistrationLoading(true);
    try {
      const response = await platformApi.tenantRegistrations(registrationStatus || undefined);
      setRegistrations(response.items);
      setRegistrationError(undefined);
    } catch (e: unknown) {
      setRegistrationError(toError(e, '加载注册申请失败'));
      setRegistrations([]);
    } finally {
      setRegistrationLoading(false);
    }
  }, [registrationStatus]);

  useEffect(() => {
    void load();
    void loadRegistrations();
  }, [load, loadRegistrations]);

  /** A decision changes both lists: the application leaves the queue and a
   *  new tenant may have appeared on the platform. */
  const reloadAfterDecision = useCallback(async (): Promise<void> => {
    try {
      await Promise.all([loadRegistrations(), load()]);
    } catch (e: unknown) {
      message.error(describeError(e, '刷新列表失败'));
    }
  }, [loadRegistrations, load, message]);

  const onApproveRegistration = async (registration: TenantRegistration): Promise<void> => {
    try {
      await platformApi.approveTenantRegistration(registration.id);
    } catch (e: unknown) {
      // Approval can stop halfway: the tenant exists, the administrator did
      // not. The message says what blocked it and the row stays pending, so
      // "改申请人" plus another 批准 is the way out.
      message.error(describeError(e, '批准注册申请失败'));
      void reloadAfterDecision();
      return;
    }
    message.success(`已批准「${registration.name}」的注册申请，租户已创建`);
    void reloadAfterDecision();
  };

  /** The applicant's account is what blocks approval; let the operator fix it. */
  const openEditApplicant = (registration: TenantRegistration): void => {
    setEditingApplicant(registration);
    applicantForm.setFieldsValue({
      admin_username: registration.admin_username,
      admin_email: registration.admin_email,
    });
  };

  const onSaveApplicant = async (values: {
    admin_username: string;
    admin_email: string;
  }): Promise<void> => {
    if (!editingApplicant) return;
    try {
      await platformApi.updateTenantRegistration(editingApplicant.id, values);
    } catch (e: unknown) {
      message.error(describeError(e, '保存申请人失败'));
      return;
    }
    message.success('已更新申请人，可以再试一次批准');
    setEditingApplicant(null);
    void reloadAfterDecision();
  };

  const openReject = (registration: TenantRegistration): void => {
    setRejecting(registration);
    setRejectReason('');
  };

  const onRejectRegistration = async (): Promise<void> => {
    if (!rejecting) return;
    try {
      await platformApi.rejectTenantRegistration(rejecting.id, rejectReason.trim() || undefined);
    } catch (e: unknown) {
      message.error(describeError(e, '拒绝注册申请失败'));
      return;
    }
    message.success(`已拒绝「${rejecting.name}」的注册申请`);
    setRejecting(null);
    setRejectReason('');
    void reloadAfterDecision();
  };

  const onCreate = async (values: CreateTenantValues): Promise<void> => {
    let created: Tenant & { admin?: CreatedTenantAdmin | null };
    try {
      const { __derived_from: _derived, ...payload } = values;
      created = await tenantsApi.create({
        ...payload,
        admin_username: values.admin_username?.trim(),
        quota_bytes: toBytes(values.quota_gb),
        default_user_quota_bytes: toBytes(values.default_user_quota_gb),
      } as TenantInput);
    } catch (e: unknown) {
      message.error(describeError(e, '创建租户失败'));
      return;
    }
    message.success(`租户「${created.name}」已创建`);
    setCreateOpen(false);
    createForm.resetFields();

    // A generated password is shown exactly once. If mail was configured and
    // sent, the administrator already has it; either way this is the moment
    // the operator can copy it.
    const createdAdmin = created.admin;
    if (createdAdmin && createdAdmin.generated && createdAdmin.password) {
      Modal.info({
        title: '租户管理员已创建',
        width: 520,
        content: (
          <div style={{ lineHeight: 1.8 }}>
            <div>租户：{created.name}（{created.id}）</div>
            <div>用户名：<Text code copyable>{createdAdmin.username}</Text></div>
            <div>初始密码：<Text code copyable>{createdAdmin.password}</Text></div>
            <div style={{ marginTop: tokens.space[2], color: tokens.color.textMuted }}>
              密码只显示这一次。
              {createdAdmin.notification === 'sent'
                ? '已发送到管理员邮箱。'
                : createdAdmin.email
                  ? '邮件发送失败，请用上面的密码线下告知。'
                  : '未填写邮箱，请用上面的密码线下告知。'}
            </div>
          </div>
        ),
      });
    } else if (createdAdmin && createdAdmin.notification === 'sent') {
      message.success(`登录信息已发送到 ${createdAdmin.email}`);
    }
    await load();
  };

  const generatePassword = (): void => {
    const bytes = new Uint8Array(12);
    crypto.getRandomValues(bytes);
    const password = Array.from(bytes, (b) => (b % 36).toString(36)).join('');
    createForm.setFieldValue('admin_password', `${password.slice(0, 8)}A1`);
  };

  const onEdit = (tenant: Tenant): void => {
    setEditing(tenant);
    editForm.setFieldsValue({
      name: tenant.name,
      slug: tenant.slug,
      status: tenant.status === 'suspended' ? 'suspended' : 'active',
      quota_gb: toGb(tenant.quota_bytes),
      default_user_quota_gb: toGb(tenant.default_user_quota_bytes),
    });
    setEditOpen(true);
  };

  const onSave = async (values: EditTenantValues): Promise<void> => {
    if (!editing) return;
    try {
      await tenantsApi.update(editing.id, {
        ...values,
        quota_bytes: toBytes(values.quota_gb),
        default_user_quota_bytes: toBytes(values.default_user_quota_gb),
      });
    } catch (e: unknown) {
      message.error(describeError(e, '保存租户失败'));
      return;
    }
    message.success('已更新');
    setEditOpen(false);
    await load();
  };

  const onToggleStatus = async (tenant: Tenant): Promise<void> => {
    const next = tenant.status === 'suspended' ? 'active' : 'suspended';
    try {
      await tenantsApi.update(tenant.id, { status: next });
    } catch (e: unknown) {
      message.error(describeError(e, next === 'suspended' ? '停用租户失败' : '启用租户失败'));
      return;
    }
    message.success(next === 'suspended' ? '租户已停用，账号即刻无法登录' : '租户已启用');
    await load();
  };

  const onRemove = async (): Promise<void> => {
    if (!removing) return;
    if (removeInput.trim() !== removing.id) {
      message.error('请输入租户 id 以确认删除');
      return;
    }
    try {
      await tenantsApi.remove(removing.id);
    } catch (e: unknown) {
      message.error(describeError(e, '删除租户失败'));
      return;
    }
    message.success(`租户「${removing.name}」及其中的内容已删除`);
    setRemoving(null);
    setRemoveInput('');
    await load();
  };

  // Defensive layer: the router already sends a non-superadmin away, but a
  // component that renders without the role says so instead of failing quietly.
  if (currentUser && currentUser.role !== 'superadmin') {
    return (
      <Panel>
        <Text style={{ color: tokens.color.text }}>当前账号没有管理租户的权限。</Text>
        <div style={{ marginTop: tokens.space[3] }}>
          <Button onClick={() => navigate('/app')}>返回首页</Button>
        </div>
      </Panel>
    );
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: tokens.space[5] }}>
      <PageHeader
        title="租户管理"
        subtitle={`共 ${tenants.length} 个租户 · 租户里的内容由租户管理员自己管理`}
        extra={
          <Button type="primary" icon={<PlusOutlined />} onClick={() => setCreateOpen(true)}>
            新建租户
          </Button>
        }
      />

      <Panel title="注册申请">
        <div
          style={{
            display: 'flex',
            justifyContent: 'flex-end',
            marginBottom: tokens.space[3],
          }}
        >
          <Select<TenantRegistrationStatus | ''>
            value={registrationStatus}
            onChange={(value) => setRegistrationStatus(value)}
            style={{ width: 140 }}
            options={REGISTRATION_STATUS_OPTIONS}
            aria-label="注册申请状态"
          />
        </div>
        {registrationError && !registrationLoading ? (
          <StateBlock
            status="error"
            title="注册申请加载失败"
            error={registrationError}
            errorFallback="无法加载注册申请"
            onRetry={() => void loadRegistrations()}
          />
        ) : (
          <Table<TenantRegistration>
            rowKey="id"
            dataSource={registrations}
            loading={registrationLoading}
            scroll={{ x: 860 }}
            locale={{ emptyText: '没有符合条件的注册申请' }}
            columns={[
              {
                title: '名称',
                dataIndex: 'name',
                render: (value: string) => (
                  <span style={{ color: tokens.color.text, fontWeight: tokens.fontWeight.medium }}>
                    {value}
                  </span>
                ),
              },
              {
                title: 'slug',
                dataIndex: 'slug',
                width: 140,
                render: (value: string) => (
                  <span style={{ fontFamily: tokens.font.mono, fontSize: tokens.fontSize.sm }}>
                    {value}
                  </span>
                ),
              },
              {
                title: '申请人',
                dataIndex: 'admin_username',
                width: 220,
                render: (value: string, item: TenantRegistration) => (
                  <div style={{ display: 'flex', flexDirection: 'column' }}>
                    <span style={{ color: tokens.color.text }}>{value}</span>
                    <span
                      style={{ fontFamily: tokens.font.mono, fontSize: tokens.fontSize.sm, color: tokens.color.textMuted }}
                    >
                      {item.admin_email}
                    </span>
                  </div>
                ),
              },
              {
                title: '提交时间',
                dataIndex: 'created_at',
                width: 160,
                render: (value: string) => (
                  <span style={{ fontFamily: tokens.font.mono, fontSize: tokens.fontSize.sm, color: tokens.color.text }}>
                    {formatDate(value)}
                  </span>
                ),
              },
              {
                title: '状态',
                dataIndex: 'status',
                width: 170,
                render: (_: TenantRegistrationStatus, item: TenantRegistration) => (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                    <Pill
                      value={
                        item.status === 'approved'
                          ? '已批准'
                          : item.status === 'rejected'
                            ? '已拒绝'
                            : '待审批'
                      }
                      tone={
                        item.status === 'approved'
                          ? 'success'
                          : item.status === 'rejected'
                            ? 'danger'
                            : 'info'
                      }
                    />
                    {item.status === 'rejected' && item.reject_reason ? (
                      <Text
                        style={{ color: tokens.color.textMuted, fontSize: tokens.fontSize.xs }}
                        title={item.reject_reason}
                      >
                        {item.reject_reason}
                      </Text>
                    ) : null}
                    {item.status === 'approved' && item.tenant_id ? (
                      <Text
                        style={{
                          color: tokens.color.textMuted,
                          fontSize: tokens.fontSize.xs,
                          fontFamily: tokens.font.mono,
                        }}
                      >
                        {`租户 ${item.tenant_id}`}
                      </Text>
                    ) : null}
                  </div>
                ),
              },
              {
                title: '操作',
                width: 160,
                render: (_: unknown, registration: TenantRegistration) =>
                  registration.status === 'pending' ? (
                    <Space size={4}>
                      <Button
                        size="small"
                        type="primary"
                        icon={<CheckOutlined />}
                        aria-label={`批准注册申请 ${registration.name}`}
                        onClick={() => void onApproveRegistration(registration)}
                      >
                        批准
                      </Button>
                      <Button
                        size="small"
                        icon={<EditOutlined />}
                        aria-label={`修改注册申请 ${registration.name} 的申请人`}
                        onClick={() => openEditApplicant(registration)}
                      >
                        改申请人
                      </Button>
                      <Button
                        size="small"
                        danger
                        icon={<CloseOutlined />}
                        aria-label={`拒绝注册申请 ${registration.name}`}
                        onClick={() => openReject(registration)}
                      >
                        拒绝
                      </Button>
                    </Space>
                  ) : (
                    <Text style={{ color: tokens.color.textMuted, fontSize: tokens.fontSize.sm }}>
                      {registration.reviewed_at ? formatDate(registration.reviewed_at) : '—'}
                    </Text>
                  ),
              },
            ]}
          />
        )}
      </Panel>

      <Panel flush>
        {error && !loading ? (
          <StateBlock
            status="error"
            title="租户列表加载失败"
            error={error}
            errorFallback="无法加载租户列表"
            onRetry={() => void load()}
          />
        ) : (
          <Table<Tenant>
            rowKey="id"
            dataSource={tenants}
            loading={loading}
            scroll={{ x: 1320 }}
            locale={{ emptyText: '还没有租户' }}
            columns={[
              {
                title: '租户',
                dataIndex: 'name',
                width: 220,
                render: (value: string, tenant: Tenant) => (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                    <span style={{ color: tokens.color.text, fontWeight: tokens.fontWeight.medium }}>
                      {value}
                    </span>
                    <span
                      style={{
                        fontFamily: tokens.font.mono,
                        fontSize: tokens.fontSize.xs,
                        color: tokens.color.textMuted,
                      }}
                      title={`${tenant.id} · ${tenant.slug}`}
                    >
                      {tenant.id} · {tenant.slug}
                    </span>
                  </div>
                ),
              },
              {
                title: '管理员',
                key: 'admins',
                width: 240,
                render: (_: unknown, tenant: Tenant) => {
                  if (!tenant.admins || tenant.admins.length === 0) {
                    return (
                      <Text style={{ color: tokens.color.textMuted, fontSize: tokens.fontSize.sm }}>
                        没有管理员
                      </Text>
                    );
                  }
                  return (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                      {tenant.admins.map((admin) => (
                        <span
                          key={admin.username}
                          style={{ color: tokens.color.text, fontSize: tokens.fontSize.sm }}
                          title={admin.email || '未填写邮箱'}
                        >
                          {admin.username}
                          {admin.is_active ? '' : '（已停用）'}
                          {admin.email ? (
                            <Text style={{ color: tokens.color.textMuted, fontSize: tokens.fontSize.xs }}>
                              {' '}· {admin.email}
                            </Text>
                          ) : null}
                        </span>
                      ))}
                    </div>
                  );
                },
              },
              {
                title: '状态',
                dataIndex: 'status',
                width: 90,
                render: (value: string) => (
                  <Pill value={value === 'suspended' ? 'suspended' : 'active'} tone={value === 'suspended' ? 'danger' : 'success'} mono />
                ),
              },
              {
                title: '内容',
                key: 'content',
                width: 170,
                render: (_: unknown, tenant: Tenant) => (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                    <span style={{ fontFamily: tokens.font.mono, fontSize: tokens.fontSize.sm }}>
                      {tenant.asset_count} 资产 · {tenant.category_count} 分类
                    </span>
                    <span style={{ color: tokens.color.textMuted, fontSize: tokens.fontSize.xs }}>
                      {tenant.tag_count} 个标签
                    </span>
                  </div>
                ),
              },
              {
                title: '存储',
                key: 'storage-backends',
                width: 200,
                render: (_: unknown, tenant: Tenant) => {
                  const backends = tenant.storage_backends ?? [];
                  if (backends.length === 0) {
                    return (
                      <Text style={{ color: tokens.color.textMuted, fontSize: tokens.fontSize.sm }}>
                        —
                      </Text>
                    );
                  }
                  return (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                      {backends.map((entry) => (
                        <div
                          key={entry.backend}
                          style={{
                            display: 'flex',
                            alignItems: 'center',
                            gap: tokens.space[2],
                            fontSize: tokens.fontSize.sm,
                          }}
                          title={
                            entry.active
                              ? `${entry.label}：正在写入`
                              : entry.requested
                                ? `${entry.label}：已选为写入目标，但凭据未填全，暂用平台存储`
                                : entry.enabled
                                  ? `${entry.label}：已配置，可切换`
                                  : `${entry.label}：未配置`
                          }
                        >
                          <span
                            aria-hidden
                            style={{
                              width: 8,
                              height: 8,
                              flexShrink: 0,
                              borderRadius: '50%',
                              background: entry.enabled
                                ? tokens.color.success
                                : tokens.color.border,
                              // The active backend gets a ring so "enabled" and
                              // "enabled and in use" are not the same dot.
                              boxShadow: entry.active
                                ? `0 0 0 3px ${tokens.color.accentSoft}`
                                : undefined,
                            }}
                          />
                          <span
                            style={{
                              color: entry.enabled ? tokens.color.text : tokens.color.textMuted,
                            }}
                          >
                            {entry.label}
                          </span>
                          {entry.active ? (
                            <Text
                              style={{ color: tokens.color.textMuted, fontSize: tokens.fontSize.xs }}
                            >
                              使用中
                            </Text>
                          ) : entry.requested ? (
                            <Text
                              style={{ color: tokens.color.comfyui, fontSize: tokens.fontSize.xs }}
                            >
                              未配完
                            </Text>
                          ) : null}
                        </div>
                      ))}
                    </div>
                  );
                },
              },
              {
                title: '已用 / 配额',
                key: 'storage',
                width: 200,
                render: (_: unknown, tenant: Tenant) => {
                  const used = tenant.storage_bytes;
                  const quota = tenant.quota_bytes;
                  const percent = quota && quota > 0 ? Math.min(100, Math.round((used / quota) * 100)) : null;
                  const over = percent !== null && percent >= 90;
                  return (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                      <span style={{ fontFamily: tokens.font.mono, fontSize: tokens.fontSize.sm }}>
                        {formatBytes(used)} / {quota ? formatBytes(quota) : '不限'}
                      </span>
                      {percent !== null ? (
                        <div
                          style={{
                            height: 4,
                            borderRadius: 2,
                            background: tokens.color.bgAlt,
                            overflow: 'hidden',
                          }}
                          role="progressbar"
                          aria-valuenow={percent}
                          aria-valuemin={0}
                          aria-valuemax={100}
                          aria-label={`${tenant.name} 空间使用率`}
                        >
                          <div
                            style={{
                              width: `${percent}%`,
                              height: '100%',
                              background: over ? tokens.color.danger : tokens.color.accent,
                            }}
                          />
                        </div>
                      ) : null}
                    </div>
                  );
                },
              },
              {
                title: '创建时间',
                dataIndex: 'created_at',
                width: 160,
                render: (value: string) => (
                  <span style={{ fontFamily: tokens.font.mono, fontSize: tokens.fontSize.sm, color: tokens.color.text }}>
                    {formatDate(value)}
                  </span>
                ),
              },
              {
                title: '操作',
                width: 180,
                render: (_: unknown, tenant: Tenant) => (
                  <Space size={4}>
                    <Button
                      size="small"
                      type="text"
                      icon={<EditOutlined />}
                      aria-label={`编辑租户 ${tenant.name}`}
                      onClick={() => onEdit(tenant)}
                    />
                    <Popconfirm
                      title={tenant.status === 'suspended' ? '启用这个租户？' : '停用这个租户？'}
                      description={
                        tenant.status === 'suspended'
                          ? '启用后该租户的账号可以重新登录。'
                          : '停用后该租户的所有账号立即无法登录，数据保留。'
                      }
                      okText={tenant.status === 'suspended' ? '启用' : '停用'}
                      cancelText="取消"
                      onConfirm={() => void onToggleStatus(tenant)}
                    >
                      <Button
                        size="small"
                        type="text"
                        icon={tenant.status === 'suspended' ? <PlayCircleOutlined /> : <PauseCircleOutlined />}
                        aria-label={tenant.status === 'suspended' ? `启用租户 ${tenant.name}` : `停用租户 ${tenant.name}`}
                      />
                    </Popconfirm>
                    <Button
                      size="small"
                      type="text"
                      danger
                      icon={<DeleteOutlined />}
                      aria-label={`删除租户 ${tenant.name}`}
                      onClick={() => {
                        setRemoving(tenant);
                        setRemoveInput('');
                      }}
                    />
                  </Space>
                ),
              },
            ]}
          />
        )}
      </Panel>

      <FormModal<CreateTenantValues>
        open={createOpen}
        title="新建租户"
        form={createForm}
        onCancel={() => setCreateOpen(false)}
        onSubmit={onCreate}
        okText="创建"
        width={900}
      >
        {/*
          A wide three-column dialog: identity, quota, administrator. Nine
          stacked fields in a 480px column made the dialog tall and narrow;
          the split keeps it at roughly 16:9 and shows that one action creates
          three related things.
        */}
        <Form<CreateTenantValues>
          form={createForm}
          layout="vertical"
          onValuesChange={(changed, all) => {
            // A username is only unique *inside* a tenant, so a bare `admin`
            // in every tenant is legal but impossible to tell apart. Derive a
            // prefixed name from the tenant slug/name unless the operator has
            // typed one of their own.
            if (!('slug' in changed) && !('name' in changed)) return;
            const current = String(all.admin_username || '').trim();
            const derivedFrom = String(createForm.getFieldValue('__derived_from') || '');
            if (current && current !== derivedFrom) return;
            const source = String(all.slug || all.name || '')
              .trim()
              .toLowerCase()
              .replace(/[^a-z0-9]+/g, '-')
              .replace(/^-+|-+$/g, '');
            const next = source ? `${source}-admin` : '';
            createForm.setFieldsValue({ admin_username: next });
            createForm.setFieldValue('__derived_from', next);
          }}
        >
          <Text style={{ color: tokens.color.textMuted, fontSize: tokens.fontSize.sm }}>
            一个请求会同时创建租户与它的管理员；管理员收到邮件后即可登录。
          </Text>
          <div style={{ height: tokens.space[4] }} />
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit, minmax(250px, 1fr))',
              gap: tokens.space[5],
              alignItems: 'start',
            }}
          >
            <section>
              <Text style={{ fontWeight: tokens.fontWeight.semibold, color: tokens.color.text }}>
                租户
              </Text>
              <div style={{ height: tokens.space[3] }} />
              <Form.Item name="name" label="名称" rules={[{ required: true, max: 191 }]}>
                <Input placeholder="例如：Acme Corp" />
              </Form.Item>
              <Form.Item
                name="slug"
                label="slug"
                extra="请求头 X-Tenant 可以用 id、slug 或名称指认租户。"
              >
                <Input placeholder="留空则由名称生成" />
              </Form.Item>
              <Form.Item name="id" label="id" extra="留空则跟随 slug，只能用 ASCII。">
                <Input placeholder="留空则自动生成" />
              </Form.Item>
            </section>

            <section>
              <Text style={{ fontWeight: tokens.fontWeight.semibold, color: tokens.color.text }}>
                空间配额
              </Text>
              <div style={{ height: tokens.space[3] }} />
              <Form.Item
                name="quota_gb"
                label="租户总空间（GB）"
                extra="留空用默认值；0 表示不限。"
              >
                <InputNumber min={0} step={1} style={{ width: '100%' }} placeholder="默认 1 GB" />
              </Form.Item>
              <Form.Item
                name="default_user_quota_gb"
                label="成员默认空间（GB）"
                extra="租户管理员可再为个人调整。"
              >
                <InputNumber min={0} step={0.5} style={{ width: '100%' }} placeholder="默认 0.25 GB" />
              </Form.Item>
            </section>

            <section>
              <Text style={{ fontWeight: tokens.fontWeight.semibold, color: tokens.color.text }}>
                租户管理员
              </Text>
              <div style={{ height: tokens.space[3] }} />
              <Form.Item
                name="admin_username"
                label="用户名"
                rules={[{ required: true, message: '请填写租户管理员用户名' }]}
                extra="建议带租户前缀，避免与其它租户的管理员同名。"
              >
                <Input placeholder="例如：acme-admin" autoComplete="off" />
              </Form.Item>
              <Form.Item
                name="admin_email"
                label="邮箱"
                rules={[{ type: 'email', message: '邮箱格式不正确' }]}
                extra="填写后，账号与初始密码会邮件发送。"
              >
                <Input placeholder="admin@acme.com" autoComplete="off" />
              </Form.Item>
              <Form.Item label="初始密码" extra="留空则随机生成；密码只显示一次。">
                <Space.Compact style={{ width: '100%' }}>
                  <Form.Item name="admin_password" noStyle>
                    <Input placeholder="留空则自动生成" autoComplete="new-password" />
                  </Form.Item>
                  <Button onClick={generatePassword}>随机生成</Button>
                </Space.Compact>
              </Form.Item>
            </section>
          </div>
        </Form>
      </FormModal>

      <FormModal<EditTenantValues>
        open={editOpen}
        title={editing ? `编辑租户 · ${editing.name}` : '编辑租户'}
        form={editForm}
        onCancel={() => setEditOpen(false)}
        onSubmit={onSave}
        okText="保存"
        width={480}
      >
        <Form<EditTenantValues> form={editForm} layout="vertical">
          <Form.Item name="name" label="名称" rules={[{ max: 191 }]}>
            <Input />
          </Form.Item>
          <Form.Item name="slug" label="slug" rules={[{ pattern: /^[A-Za-z0-9][A-Za-z0-9._-]*$/, message: '只能用字母、数字、点和横线' }]}>
            <Input />
          </Form.Item>
          <Form.Item name="status" label="状态">
            <Select options={STATUS_OPTIONS} />
          </Form.Item>
          <Form.Item name="quota_gb" label="租户总空间（GB）" extra="填 0 表示不限。">
            <InputNumber min={0} step={1} style={{ width: '100%' }} />
          </Form.Item>
          <Form.Item name="default_user_quota_gb" label="成员默认空间（GB）">
            <InputNumber min={0} step={0.5} style={{ width: '100%' }} />
          </Form.Item>
        </Form>
      </FormModal>

      <Modal
        title="删除租户"
        open={Boolean(removing)}
        okText="永久删除"
        cancelText="取消"
        okButtonProps={{ danger: true, disabled: removeInput.trim() !== (removing?.id ?? '') }}
        onCancel={() => {
          setRemoving(null);
          setRemoveInput('');
        }}
        onOk={() => void onRemove()}
      >
        <div style={{ display: 'flex', flexDirection: 'column', gap: tokens.space[3] }}>
          <Text style={{ color: tokens.color.text }}>
            租户「{removing?.name}」里的 {removing?.asset_count} 个资产、{removing?.user_count}
            个账号以及它们的分类、标签、密钥和文件会一起消失，无法恢复。
          </Text>
          <Text style={{ color: tokens.color.textMuted, fontSize: tokens.fontSize.sm }}>
            如果只是想先让这个租户用不了，请改用「停用」——数据会留着，随时可以启用。
          </Text>
          <Input
            aria-label="输入租户 id 以确认"
            placeholder={`输入 ${removing?.id ?? ''} 以确认`}
            value={removeInput}
            onChange={(event) => setRemoveInput(event.target.value)}
          />
        </div>
      </Modal>

      <Modal
        title={rejecting ? `拒绝注册申请 · ${rejecting.name}` : '拒绝注册申请'}
        open={Boolean(rejecting)}
        okText="确认拒绝"
        cancelText="取消"
        okButtonProps={{ danger: true }}
        onCancel={() => {
          setRejecting(null);
          setRejectReason('');
        }}
        onOk={() => void onRejectRegistration()}
      >
        <div style={{ display: 'flex', flexDirection: 'column', gap: tokens.space[3] }}>
          <Text style={{ color: tokens.color.textMuted, fontSize: tokens.fontSize.sm }}>
            可以填写拒绝原因，申请人会在审批结果里看到。留空也可以拒绝。
          </Text>
          <Input.TextArea
            aria-label="拒绝原因"
            placeholder="例如：请补充企业邮箱后重新提交"
            autoSize={{ minRows: 3, maxRows: 6 }}
            maxLength={500}
            value={rejectReason}
            onChange={(event) => setRejectReason(event.target.value)}
          />
        </div>
      </Modal>

      <Modal
        title={editingApplicant ? `修改申请人 · ${editingApplicant.name}` : '修改申请人'}
        open={Boolean(editingApplicant)}
        okText="保存"
        cancelText="取消"
        onCancel={() => setEditingApplicant(null)}
        onOk={() => applicantForm.submit()}
      >
        <Form
          form={applicantForm}
          layout="vertical"
          onFinish={(values) => void onSaveApplicant(values)}
        >
          <Text style={{ color: tokens.color.textMuted, fontSize: tokens.fontSize.sm }}>
            批准时用的是这两个值。如果批准失败并提示邮箱或用户名冲突，就在这里改掉，再点一次「批准」。
          </Text>
          <div style={{ height: tokens.space[3] }} />
          <Form.Item
            name="admin_username"
            label="管理员用户名"
            rules={[{ required: true, max: 191 }]}
          >
            <Input autoComplete="off" />
          </Form.Item>
          <Form.Item
            name="admin_email"
            label="管理员邮箱"
            rules={[{ required: true, type: 'email', message: '邮箱格式不正确' }]}
          >
            <Input autoComplete="off" />
          </Form.Item>
        </Form>
      </Modal>
    </div>
  );
}
