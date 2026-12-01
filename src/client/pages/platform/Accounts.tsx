import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  App,
  Button,
  DatePicker,
  Form,
  Input,
  Modal,
  Popconfirm,
  Select,
  Space,
  Table,
  Typography,
} from 'antd';
import {
  DeleteOutlined,
  EditOutlined,
  KeyOutlined,
  PlusOutlined,
  ReloadOutlined,
  SearchOutlined,
} from '@ant-design/icons';
import dayjs from 'dayjs';
import { platformApi } from '@/api/platform';
import { tenantsApi } from '@/api/tenants';
import { FormModal, PageHeader, Panel, Pill, StateBlock } from '@/components/ui';
import { tokens } from '@/theme/tokens';
import { formatDate } from '@/utils/format';
import { toError, describeError } from '@/utils/errors';
import { DEFAULT_PAGE_SIZE, clampPage, pageToOffset } from '@/utils/pagination';
import type { PlatformAccount, Tenant } from '@/types';

const { Text } = Typography;

/** The role an account may hold, and what it means. */
const ROLE_LABELS: Record<string, string> = {
  superadmin: '平台管理员',
  admin: '租户管理员',
  editor: '编辑',
  viewer: '只读',
};

interface EditValues {
  role: string;
  tenant_id: string;
  status: 'active' | 'disabled';
  expires_at?: dayjs.Dayjs | null;
}

interface CreateValues {
  username: string;
  password: string;
  email?: string;
  display_name?: string;
  role: string;
  tenant_id?: string;
  quota_gb?: number | null;
  expires_at?: dayjs.Dayjs | null;
}

interface PasswordValues {
  password: string;
  confirm: string;
}

const GB = 1024 * 1024 * 1024;

/**
 * The platform's account directory.
 *
 * Every account on the platform, whichever tenant it belongs to. This is
 * where the platform administrator decides what an account may do: which
 * role it holds, which tenant it sits in, and whether it is switched on.
 *
 * A role of `superadmin` is the platform's own — it is granted here, at the
 * layer that owns it, and an account that holds it belongs to no tenant.
 */
export default function Accounts(): JSX.Element {
  const { message } = App.useApp();
  const [accounts, setAccounts] = useState<PlatformAccount[]>([]);
  const [total, setTotal] = useState(0);
  const [tenants, setTenants] = useState<Tenant[]>([]);
  /**
   * The tenant registry could not be read.
   *
   * The tenant names in the directory come from that registry. When it fails
   * to load, the raw id used to stand in for the name — and the reader saw
   * `a1b2c3d4` where a tenant's name should be, with no word about it. An
   * id is an internal handle, not something a person reads; saying the read
   * failed is the honest answer.
   */
  const [tenantsFailed, setTenantsFailed] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<Error | undefined>();
  const [keyword, setKeyword] = useState('');
  const [role, setRole] = useState<string>('');
  const [status, setStatus] = useState<string>('');
  // 目录是分页的——账号不止一页，后端只给一次窗口。
  const [page, setPage] = useState(1);

  const [editing, setEditing] = useState<PlatformAccount | null>(null);
  const [form] = Form.useForm<EditValues>();
  const [creating, setCreating] = useState(false);
  const [createForm] = Form.useForm<CreateValues>();
  const [resetting, setResetting] = useState<PlatformAccount | null>(null);
  const [passwordForm] = Form.useForm<PasswordValues>();
  const [busy, setBusy] = useState(false);

  const load = useCallback(async (): Promise<void> => {
    setLoading(true);
    try {
      const response = await platformApi.accounts({
        keyword,
        role,
        status,
        limit: DEFAULT_PAGE_SIZE,
        offset: pageToOffset(page, DEFAULT_PAGE_SIZE),
      });
      setAccounts(response.items);
      setTotal(response.total);
      setError(undefined);
      /**
       * 读完这一页发现自己在最后一页后面——有人在这个界面上删掉了记录，
       * 而读者正停在那一页。页码要自己拉回来，不然他看的是一个空表格
       * 加一句「没有符合条件的账号」，而真相是「你已经翻过头了」。
       */
      const settled = clampPage(page, response.total, DEFAULT_PAGE_SIZE);
      if (settled !== page) setPage(settled);
    } catch (e: unknown) {
      setError(toError(e, '加载账号列表失败'));
      setAccounts([]);
    } finally {
      setLoading(false);
    }
  }, [keyword, role, status, page]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    void (async () => {
      try {
        const response = await tenantsApi.list();
        setTenants(response.items);
        setTenantsFailed(false);
      } catch (e: unknown) {
        // The directory itself still works without the registry — but the
        // tenant names in it do not, so the reader has to be told rather than
        // shown a raw id.
        setTenantsFailed(true);
        message.error(describeError(e, '读取租户列表失败'));
      }
    })();
  }, [message]);

  const tenantName = useMemo(() => {
    const names = new Map(tenants.map((tenant) => [tenant.id, tenant.name]));
    return (id: string): string => {
      if (id === '*') return '平台（不属于任何租户）';
      const name = names.get(id);
      if (name) return name;
      // The registry was read and this tenant is not in it — the id is the
      // only thing there is to say. But the registry was *not* read, so the
      // id says nothing at all.
      return tenantsFailed ? '租户名读取失败' : id;
    };
  }, [tenants, tenantsFailed]);

  const openEdit = (account: PlatformAccount): void => {
    setEditing(account);
    form.setFieldsValue({
      role: account.role,
      tenant_id: account.tenant_id === '*' ? undefined : account.tenant_id,
      status: account.status,
      expires_at: account.expires_at ? dayjs(account.expires_at) : null,
    });
  };

  const submitEdit = async (values: EditValues): Promise<void> => {
    if (!editing) return;
    const changed: {
      role?: string;
      tenant_id?: string;
      status?: string;
      expires_at?: string | null;
    } = {
      status: values.status,
      // Always sent: `null` clears the expiry, which is how an operator
      // removes one. Omitting it would make "no expiry" impossible to set.
      expires_at: values.expires_at ? values.expires_at.toISOString() : null,
    };
    if (values.role !== editing.role) changed.role = values.role;
    if (values.role !== 'superadmin' && values.tenant_id !== editing.tenant_id) {
      changed.tenant_id = values.tenant_id;
    }
    try {
      await platformApi.updateAccount(editing.id, changed);
    } catch (e: unknown) {
      message.error(describeError(e, '更新账号失败'));
      return;
    }
    message.success(`已更新 ${editing.username}`);
    setEditing(null);
    await load();
  };

  const submitCreate = async (values: CreateValues): Promise<void> => {
    setBusy(true);
    try {
      await platformApi.createAccount({
        username: values.username.trim(),
        password: values.password,
        email: values.email?.trim() || null,
        display_name: values.display_name?.trim() || null,
        role: values.role,
        tenant_id: values.role === 'superadmin' ? undefined : values.tenant_id,
        quota_bytes:
          values.quota_gb === null || values.quota_gb === undefined
            ? null
            : Math.round(values.quota_gb * GB),
        expires_at: values.expires_at ? values.expires_at.toISOString() : null,
      });
    } catch (e: unknown) {
      message.error(describeError(e, '创建账号失败'));
      return;
    } finally {
      setBusy(false);
    }
    message.success(`已创建 ${values.username}`);
    setCreating(false);
    createForm.resetFields();
    await load();
  };

  const submitPassword = async (values: PasswordValues): Promise<void> => {
    if (!resetting) return;
    setBusy(true);
    try {
      await platformApi.resetAccountPassword(resetting.id, values.password);
    } catch (e: unknown) {
      message.error(describeError(e, '重置密码失败'));
      return;
    } finally {
      setBusy(false);
    }
    message.success(`已重置 ${resetting.username} 的密码`);
    setResetting(null);
    passwordForm.resetFields();
  };

  const removeAccount = async (account: PlatformAccount): Promise<void> => {
    setBusy(true);
    try {
      await platformApi.deleteAccount(account.id);
    } catch (e: unknown) {
      message.error(describeError(e, '删除账号失败'));
      return;
    } finally {
      setBusy(false);
    }
    message.success(`已删除 ${account.username}`);
    await load();
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: tokens.space[5] }}>
      <PageHeader
        title="账号"
        subtitle={`全平台 ${total} 个账号 · 平台管理员在这一层授予，它属于平台，不属于某个租户`}
        extra={
          <Space>
            <Button icon={<ReloadOutlined />} onClick={() => void load()} loading={loading}>
              刷新
            </Button>
            <Button
              type="primary"
              icon={<PlusOutlined />}
              onClick={() => {
                createForm.resetFields();
                createForm.setFieldsValue({ role: 'viewer' });
                setCreating(true);
              }}
            >
              新建账号
            </Button>
          </Space>
        }
      />

      <Panel flush>
        <div
          style={{
            display: 'flex',
            gap: tokens.space[3],
            flexWrap: 'wrap',
            padding: tokens.space[4],
            borderBottom: `1px solid ${tokens.color.border}`,
          }}
        >
          <Input
            allowClear
            prefix={<SearchOutlined style={{ color: tokens.color.textMuted }} />}
            placeholder="搜索用户名、邮箱或显示名"
            aria-label="搜索账号"
            value={keyword}
            onChange={(event) => {
              setKeyword(event.target.value);
              // 换了一个筛选条件，第 3 页就不存在了——回到第 1 页。
              setPage(1);
            }}
            style={{ width: 280, maxWidth: '100%' }}
          />
          <Select
            allowClear
            placeholder="角色"
            aria-label="按角色筛选"
            value={role || undefined}
            onChange={(value) => {
              setRole(value ?? '');
              setPage(1);
            }}
            options={Object.entries(ROLE_LABELS).map(([value, label]) => ({ value, label }))}
            style={{ width: 150 }}
          />
          <Select
            allowClear
            placeholder="状态"
            aria-label="按状态筛选"
            value={status || undefined}
            onChange={(value) => {
              setStatus(value ?? '');
              setPage(1);
            }}
            options={[
              { value: 'active', label: '启用' },
              { value: 'disabled', label: '停用' },
            ]}
            style={{ width: 120 }}
          />
        </div>

        {error && !loading ? (
          <StateBlock
            status="error"
            title="账号列表加载失败"
            error={error}
            errorFallback="无法加载账号列表"
            onRetry={() => void load()}
          />
        ) : (
          <Table<PlatformAccount>
            rowKey="id"
            dataSource={accounts}
            loading={loading}
            scroll={{ x: 900 }}
            pagination={{
              current: page,
              total,
              pageSize: DEFAULT_PAGE_SIZE,
              onChange: setPage,
              showSizeChanger: false,
              hideOnSinglePage: false,
            }}
            locale={{ emptyText: '没有符合条件的账号' }}
            columns={[
              {
                title: '账号',
                dataIndex: 'username',
                render: (value: string, row) => (
                  <span style={{ color: tokens.color.text, fontWeight: tokens.fontWeight.medium }}>
                    {value}
                    {/*
                      A username is unique *inside* a tenant, so two tenants
                      can both have `admin`. Showing the tenant on the row is
                      what tells them apart before anybody edits the wrong one.
                    */}
                    <Text
                      style={{
                        marginLeft: tokens.space[2],
                        color: tokens.color.textMuted,
                        fontSize: tokens.fontSize.xs,
                      }}
                    >
                      @{tenantName(row.tenant_id)}
                    </Text>
                    {row.display_name ? (
                      <Text
                        style={{
                          marginLeft: tokens.space[2],
                          color: tokens.color.textMuted,
                          fontSize: tokens.fontSize.sm,
                        }}
                      >
                        {row.display_name}
                      </Text>
                    ) : null}
                  </span>
                ),
              },
              {
                title: '租户',
                dataIndex: 'tenant_id',
                render: (value: string) => (
                  <span
                    style={{
                      fontFamily: tokens.font.mono,
                      fontSize: tokens.fontSize.sm,
                      color: tokens.color.textMuted,
                    }}
                  >
                    {tenantName(value)}
                  </span>
                ),
              },
              {
                title: '角色',
                dataIndex: 'role',
                width: 110,
                render: (value: string) => (
                  <Pill
                    value={ROLE_LABELS[value] ?? value}
                    tone={value === 'superadmin' ? 'accent' : 'neutral'}
                  />
                ),
              },
              {
                title: '状态',
                dataIndex: 'status',
                width: 90,
                render: (value: string) => (
                  <Pill
                    value={value === 'active' ? '启用' : '停用'}
                    tone={value === 'active' ? 'success' : 'neutral'}
                  />
                ),
              },
              {
                title: '最近登录',
                dataIndex: 'last_login_at',
                width: 160,
                render: (value: string | null) => (
                  <Text style={{ color: tokens.color.textMuted, fontSize: tokens.fontSize.sm }}>
                    {value ? formatDate(value) : '从未'}
                  </Text>
                ),
              },
              {
                title: '过期',
                dataIndex: 'expires_at',
                width: 140,
                render: (value: string | null) => (
                  <Text style={{ color: tokens.color.textMuted, fontSize: tokens.fontSize.sm }}>
                    {value ? formatDate(value) : '不过期'}
                  </Text>
                ),
              },
              {
                title: '操作',
                key: 'actions',
                width: 260,
                render: (_value, row) => (
                  <Space size={4} wrap>
                    <Button size="small" icon={<EditOutlined />} onClick={() => openEdit(row)}>
                      编辑
                    </Button>
                    <Button
                      size="small"
                      icon={<KeyOutlined />}
                      onClick={() => {
                        passwordForm.resetFields();
                        setResetting(row);
                      }}
                    >
                      改密
                    </Button>
                    <Popconfirm
                      title={`删除账号 ${row.username}？`}
                      description="账号、会话和个人凭证都会被移除，不能恢复。"
                      okText="删除"
                      cancelText="取消"
                      okButtonProps={{ danger: true }}
                      onConfirm={() => void removeAccount(row)}
                    >
                      <Button size="small" danger icon={<DeleteOutlined />} loading={busy}>
                        删除
                      </Button>
                    </Popconfirm>
                  </Space>
                ),
              },
            ]}
          />
        )}
      </Panel>

      <FormModal<EditValues>
        open={editing !== null}
        title={editing ? `编辑账号 · ${editing.username}` : '编辑账号'}
        form={form}
        onCancel={() => setEditing(null)}
        onSubmit={submitEdit}
        width={900}
        bodyMinHeight={390}
      >
        <Form<EditValues> form={form} layout="vertical">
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
              角色与归属
            </Text>
            <div style={{ height: tokens.space[3] }} />
            <Form.Item
              name="role"
              label="角色"
              rules={[{ required: true, message: '请选择角色' }]}
              extra="平台管理员属于平台，不属于任何租户；其它角色需要落在某个租户里"
            >
              <Select
                options={Object.entries(ROLE_LABELS).map(([value, label]) => ({ value, label }))}
              />
            </Form.Item>
            <Form.Item noStyle shouldUpdate={(prev, next) => prev.role !== next.role}>
              {({ getFieldValue }) => {
                const isPlatform = getFieldValue('role') === 'superadmin';
                if (isPlatform) return null;
                return (
                  <Form.Item
                    name="tenant_id"
                    label="所属租户"
                    rules={[{ required: true, message: '请选择这个账号属于哪个租户' }]}
                  >
                    <Select
                      options={tenants.map((tenant) => ({
                        value: tenant.id,
                        label: tenant.name,
                        disabled: tenant.status !== 'active',
                      }))}
                    />
                  </Form.Item>
                );
              }}
            </Form.Item>
          </section>
          <section>
            <Text style={{ fontWeight: tokens.fontWeight.semibold, color: tokens.color.text }}>
              状态与限制
            </Text>
            <div style={{ height: tokens.space[3] }} />
            <Form.Item name="status" label="状态" rules={[{ required: true }]}>
              <Select
                options={[
                  { value: 'active', label: '启用' },
                  { value: 'disabled', label: '停用' },
                ]}
              />
            </Form.Item>
            <Form.Item
              name="expires_at"
              label="账号过期时间"
              extra="留空表示不过期；到期后该账号无法登录。"
            >
              <DatePicker showTime style={{ width: '100%' }} placeholder="不过期" />
            </Form.Item>
            {editing ? (
              <div style={{ display: 'flex', flexDirection: 'column', gap: tokens.space[2] }}>
                <Text style={{ color: tokens.color.textMuted, fontSize: tokens.fontSize.sm }}>
                  用户名：{editing.username}
                </Text>
                <Text style={{ color: tokens.color.textMuted, fontSize: tokens.fontSize.sm }}>
                  邮箱：{editing.email || '未填写'}
                </Text>
                <Text style={{ color: tokens.color.textMuted, fontSize: tokens.fontSize.sm }}>
                  创建时间：{formatDate(editing.created_at)}
                </Text>
                <Text style={{ color: tokens.color.textMuted, fontSize: tokens.fontSize.sm }}>
                  最近登录：{editing.last_login_at ? formatDate(editing.last_login_at) : '从未'}
                </Text>
              </div>
            ) : null}
          </section>
          </div>
          <Space>
            <Text style={{ color: tokens.color.textMuted, fontSize: tokens.fontSize.sm }}>
              改角色或改归属租户会结束这个账号当前的会话——令牌里带着它被签发时的角色。
            </Text>
          </Space>
        </Form>
      </FormModal>

      <FormModal<CreateValues>
        open={creating}
        title="新建账号"
        form={createForm}
        onCancel={() => setCreating(false)}
        onSubmit={submitCreate}
        okText="创建"
        width={900}
        bodyMinHeight={390}
      >
        {/* Three columns, roughly 16:9: who the account is, what it may do,
            and the two optional limits. */}
        <Form<CreateValues> form={createForm} layout="vertical">
          <Text style={{ color: tokens.color.textMuted, fontSize: tokens.fontSize.sm }}>
            平台可以创建任意租户的账号，也可以创建不属于任何租户的平台管理员。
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
                身份
              </Text>
              <div style={{ height: tokens.space[3] }} />
              <Form.Item name="username" label="用户名" rules={[{ required: true, max: 191 }]}>
                <Input autoComplete="off" placeholder="例如：acme-admin" />
              </Form.Item>
              <Form.Item name="email" label="邮箱" rules={[{ type: 'email' }]}>
                <Input autoComplete="off" placeholder="name@example.com" />
              </Form.Item>
              <Form.Item name="display_name" label="显示名">
                <Input autoComplete="off" />
              </Form.Item>
            </section>

            <section>
              <Text style={{ fontWeight: tokens.fontWeight.semibold, color: tokens.color.text }}>
                角色与归属
              </Text>
              <div style={{ height: tokens.space[3] }} />
              <Form.Item name="role" label="角色" rules={[{ required: true }]}>
                <Select
                  options={Object.entries(ROLE_LABELS).map(([value, label]) => ({ value, label }))}
                />
              </Form.Item>
              <Form.Item noStyle shouldUpdate={(prev, next) => prev.role !== next.role}>
                {({ getFieldValue }) => {
                  if (getFieldValue('role') === 'superadmin') return null;
                  return (
                    <Form.Item
                      name="tenant_id"
                      label="所属租户"
                      rules={[{ required: true, message: '请选择这个账号属于哪个租户' }]}
                    >
                      <Select
                        options={tenants.map((tenant) => ({
                          value: tenant.id,
                          label: tenant.name,
                          disabled: tenant.status !== 'active',
                        }))}
                      />
                    </Form.Item>
                  );
                }}
              </Form.Item>
              <Form.Item name="password" label="初始密码" rules={[{ required: true, min: 8 }]}>
                <Input.Password autoComplete="new-password" />
              </Form.Item>
            </section>

            <section>
              <Text style={{ fontWeight: tokens.fontWeight.semibold, color: tokens.color.text }}>
                限制
              </Text>
              <div style={{ height: tokens.space[3] }} />
              <Form.Item name="quota_gb" label="个人空间（GB）" extra="留空沿用租户默认。">
                <Input type="number" min={0} step={0.5} />
              </Form.Item>
              <Form.Item name="expires_at" label="账号过期时间" extra="留空表示不过期。">
                <DatePicker showTime style={{ width: '100%' }} placeholder="不过期" />
              </Form.Item>
            </section>
          </div>
        </Form>
      </FormModal>

      <Modal
        open={resetting !== null}
        title={resetting ? `重置密码 · ${resetting.username}` : '重置密码'}
        confirmLoading={busy}
        okText="重置"
        cancelText="取消"
        onCancel={() => setResetting(null)}
        onOk={() => passwordForm.submit()}
      >
        <Form<PasswordValues>
          form={passwordForm}
          layout="vertical"
          onFinish={(values) => void submitPassword(values)}
        >
          <Form.Item name="password" label="新密码" rules={[{ required: true, min: 8 }]}>
            <Input.Password autoComplete="new-password" />
          </Form.Item>
          <Form.Item
            name="confirm"
            label="确认新密码"
            dependencies={['password']}
            rules={[
              { required: true },
              ({ getFieldValue }) => ({
                validator(_, value: string | undefined) {
                  if (!value || getFieldValue('password') === value) return Promise.resolve();
                  return Promise.reject(new Error('两次密码不一致'));
                },
              }),
            ]}
          >
            <Input.Password autoComplete="new-password" />
          </Form.Item>
        </Form>
      </Modal>
    </div>
  );
}
