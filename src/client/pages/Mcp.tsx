/**
 * MCP — this account's AI access.
 *
 * An MCP token is the credential an AI client carries. It speaks for the
 * account that issued it, so it inherits that account's tenant and role: a
 * viewer is offered the reads, an editor the writes as well, an administrator
 * the deletes. The tenant picker at the top of the sidebar works here too — a
 * platform administrator's token reaches every tenant until a request narrows
 * it with `X-Tenant`.
 *
 * The clear token is shown once, here, when it is issued. After that it lives
 * only as a hash in the database, so it cannot be shown again — a lost token
 * is a new token.
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  App,
  Alert,
  Button,
  Checkbox,
  Form,
  Input,
  Modal,
  Popconfirm,
  Select,
  Space,
  Table,
  Typography,
} from 'antd';
import { CheckOutlined, CloseOutlined, CopyOutlined, DeleteOutlined, PlusOutlined } from '@ant-design/icons';
import { mcpApi } from '@/api/mcp';
import { useApi } from '@/api/hooks';
import { settingsApi } from '@/api/settings';
import { useAuthStore } from '@/stores/authStore';
import { useTenantStore } from '@/stores/tenantStore';
import type {
  McpScope,
  McpToken,
  McpTokenBinding,
  McpTokenListResponse,
  McpTokenStatus,
  McpToolCatalogue,
} from '@/types';
import { FormModal, Hint, PageHeader, Panel, Pill, StateBlock } from '@/components/ui';
import { tokens } from '@/theme/tokens';
import { formatDate } from '@/utils/format';
import { toError, describeError } from '@/utils/errors';

const { Text, Paragraph } = Typography;

interface CreateTokenValues {
  name: string;
  scopes: McpScope[];
}

/**
 * What each role may ask for.
 *
 * The token never carries more than the account can do — the server narrows
 * it — and the interface offers no more either, so the page says the same
 * thing the server will do.
 */
const ROLE_SCOPES: Record<string, McpScope[]> = {
  viewer: ['read'],
  editor: ['read', 'write'],
  admin: ['read', 'write', 'delete', 'manage'],
  superadmin: ['read', 'write', 'delete', 'manage', 'platform'],
};

const SCOPE_LABELS: Record<McpScope, string> = {
  read: '读取（列表 / 详情 / 统计）',
  write: '写入（上传 / 修改）',
  delete: '删除（进回收站 / 彻底删除）',
  manage: '租户管理（用户管理、令牌审批）',
  platform: '平台管理（租户管理、平台统计）',
};

/** Which applications the review queue shows. */
const REQUEST_STATUS_OPTIONS: { value: McpTokenStatus | ''; label: string }[] = [
  { value: '', label: '全部' },
  { value: 'pending', label: '待审批' },
  { value: 'approved', label: '已批准' },
  { value: 'rejected', label: '已拒绝' },
];

export default function Mcp({ embedded = false }: { embedded?: boolean } = {}): JSX.Element {
  const { message } = App.useApp();
  const currentUser = useAuthStore((s) => s.user);
  // Any signed-in account may apply — approval is the gate. Revoking is not
  // admin-only: an owner may always cut their own token, an administrator may
  // cut any token in the tenant.
  const canDelete = useAuthStore((s) => s.canDelete());
  const isPlatformAdmin = currentUser?.role === 'superadmin';
  const canReview = currentUser?.role === 'admin' || isPlatformAdmin;

  // The tools a token of this account unlocks.
  //
  // The page says *how* to configure a client; without this it never said
  // *which tools* the client would get, so the reader had to ask the client
  // and hope. The catalogue comes from the same declaration the MCP server
  // registers its tools from, so it cannot promise a tool that is not there.
  const catalogue = useApi<McpToolCatalogue>('/mcp/tools');

  const [createOpen, setCreateOpen] = useState(false);
  const [issued, setIssued] = useState<{ token: string; name: string } | null>(null);
  // The address the instance answers at. The snippet an MCP client is given
  // has to work wherever it is pasted, so it uses the platform's own access
  // domain rather than the address this browser happened to arrive at.
  //
  // Three states, because two of them used to look the same on screen:
  // `undefined` — still reading; `null` — the read failed; a string — the
  // address (empty when the instance has none).
  const [accessDomain, setAccessDomain] = useState<string | null | undefined>(undefined);
  const [createForm] = Form.useForm<CreateTokenValues>();

  const allowed = useMemo<McpScope[]>(
    () => ROLE_SCOPES[currentUser?.role ?? 'viewer'] ?? ROLE_SCOPES.viewer,
    [currentUser?.role],
  );

  // The tokens are the tenant's, so the list follows the tenant.
  //
  // `useApi` depends on the selected tenant, so switching tenants re-reads
  // the list — a fetch that did not would keep the previous tenant's tokens
  // on screen under the new tenant's name.
  const tokenState = useApi<McpTokenListResponse>('/mcp/tokens');
  const tokens_ = tokenState.data?.items ?? [];
  const loading = tokenState.loading;
  const error = tokenState.error;
  // The review queue is tenant-scoped, and the server can narrow it by status
  // so a decided application is reachable instead of vanishing from the list.
  const tenantId = useTenantStore((s) => s.tenantId);
  const [requestStatus, setRequestStatus] = useState<McpTokenStatus | ''>('');
  const [requests, setRequests] = useState<McpToken[]>([]);
  const [requestLoading, setRequestLoading] = useState(false);
  const [requestError, setRequestError] = useState<Error | undefined>();

  const loadRequests = useCallback(async (): Promise<void> => {
    setRequestLoading(true);
    try {
      const response = await mcpApi.requests(requestStatus || undefined);
      setRequests(response.items);
      setRequestError(undefined);
    } catch (e: unknown) {
      setRequestError(toError(e, '加载令牌申请失败'));
      setRequests([]);
    } finally {
      setRequestLoading(false);
    }
    // The queue answers differently for the tenant picked in the sidebar.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [requestStatus, tenantId]);

  useEffect(() => {
    if (!canReview) return;
    void loadRequests();
  }, [canReview, loadRequests]);

  const [resolveToken, setResolveToken] = useState<string>('');
  const [binding, setBinding] = useState<McpTokenBinding | null>(null);

  useEffect(() => {
    // The instance's own address, so the snippet below points at where the
    // instance lives rather than at where this browser is.
    let cancelled = false;
    void settingsApi
      .get()
      .then((settings) => {
        if (!cancelled) setAccessDomain(settings.access_domain);
      })
      .catch((e: unknown) => {
        // A failure here costs the snippet its own address: the fallback is
        // this browser's address, which is wrong for a client on another
        // machine. Say the read failed rather than let the reader paste a
        // snippet that cannot resolve.
        if (cancelled) return;
        setAccessDomain(null);
        message.error(describeError(e, '读取访问域名失败'));
      });
    return () => {
      cancelled = true;
    };
  }, [message]);

  const onCreate = async (values: CreateTokenValues): Promise<void> => {
    try {
      await mcpApi.create({ name: values.name, scopes: values.scopes });
    } catch (e: unknown) {
      message.error(describeError(e, '提交申请失败'));
      return;
    }
    setCreateOpen(false);
    createForm.resetFields();
    await tokenState.reload();
    await loadRequests();
    // No clear token yet: an administrator has to approve first — and a
    // **tenant** administrator counts, which is what `canReview` above and
    // the server's `deleteRequired` both say.
    message.success('申请已提交，等待管理员审批');
  };

  const onReveal = async (token: McpToken): Promise<void> => {
    try {
      const revealed = await mcpApi.reveal(token.id);
      setIssued({ token: revealed.token, name: token.name });
    } catch (e: unknown) {
      message.error(describeError(e, '获取明文令牌失败'));
    }
  };

  const onApprove = async (token: McpToken): Promise<void> => {
    try {
      await mcpApi.approve(token.id, token.scopes);
      message.success('已批准，申请人现在可以领取明文令牌');
      await loadRequests();
      await tokenState.reload();
    } catch (e: unknown) {
      message.error(describeError(e, '批准失败'));
    }
  };

  const onReject = async (token: McpToken): Promise<void> => {
    try {
      // The reason is stored and shown to the applicant, so it must not name a
      // role the approver may not have: a **tenant** administrator approves
      // here too (`canReview` above; `deleteRequired` on the server). Naming
      // the platform administrator wrote a false statement into the record —
      // a tenant admin's rejection showed up as "平台管理员拒绝了此申请".
      await mcpApi.reject(token.id, '审批未通过');
      message.success('已拒绝该申请');
      await loadRequests();
      await tokenState.reload();
    } catch (e: unknown) {
      message.error(describeError(e, '拒绝失败'));
    }
  };

  const onResolve = async (): Promise<void> => {
    try {
      const result = await mcpApi.resolve(resolveToken.trim());
      setBinding(result);
    } catch (e: unknown) {
      message.error(describeError(e, '反查绑定账号失败'));
    }
  };

  const onRevoke = async (id: string): Promise<void> => {
    try {
      await mcpApi.remove(id);
    } catch (e: unknown) {
      message.error(describeError(e, '删除令牌失败'));
      return;
    }
    // 删除是终态：令牌不再出现在列表里（行留在库里，审计仍查得到）。
    message.success('令牌已删除');
    await tokenState.reload();
  };

  /**
   * The server lets an owner revoke their own token even when their role has
   * no delete scope; an administrator may revoke any token of the tenant. The
   * button follows that rule instead of hiding the owner's own credential.
   */
  const canRevoke = (token: McpToken): boolean => {
    if (!currentUser) return false;
    if (canDelete) return true;
    return token.user_id !== null && token.user_id === currentUser.id;
  };

  /**
   * The client configuration an MCP client needs.
   *
   * The URL is the address the instance answers at — the platform's own access
   * domain when one is set, and the browser's address otherwise — so the
   * snippet works without being edited, and it keeps working after it is
   * pasted into a client that is not this browser.
   *
   * `/mcp` is the protocol's own endpoint — the path an MCP client is
   * configured with. It is not this page's path: the page is at `/mcp-access`,
   * because the server answers everything under `/mcp` with the MCP transport.
   *
   * The snippet waits for the address to be known. Reading it is still going
   * on, a snippet built now would carry the browser's address and stay wrong
   * for a client on another machine.
   */
  const config = useMemo(() => {
    if (!issued || accessDomain === undefined) return '';
    // The read failed: there is no instance address to use, and the browser's
    // own address is the wrong one for a client on another machine. Say so in
    // the snippet rather than handing out a URL that will not resolve.
    const base = accessDomain === null ? '' : accessDomain || window.location.origin;
    const url = base ? `${base.replace(/\/+$/, '')}/mcp` : '';
    return JSON.stringify(
      {
        mcpServers: {
          'digital-management': {
            url,
            headers: { Authorization: `Bearer ${issued.token}` },
          },
        },
      },
      null,
      2,
    );
  }, [issued, accessDomain]);

  const copy = async (text: string, what: string): Promise<void> => {
    try {
      await navigator.clipboard.writeText(text);
      message.success(`${what}已复制`);
    } catch (error) {
      message.warning('浏览器拒绝了剪贴板访问，请手动选中复制');
    }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: tokens.space[5] }}>
      {/* 嵌在个人工作区里时外层给了页面标题，但**申请入口不能跟着消失**：
          它就在这个头部里，去掉头部等于把「申请令牌」一起藏了。所以嵌入时
          保留一个只有按钮的头部，标题交给外层。 */}
      {embedded ? (
        <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
          <Hint title={null}>
            <Button
              type="primary"
              icon={<PlusOutlined />}
              onClick={() => setCreateOpen(true)}
            >
              申请令牌
            </Button>
          </Hint>
        </div>
      ) : (
        <PageHeader
          title="MCP 接入"
          subtitle="让 AI 客户端用这个账户的身份读写资产库"
          extra={
            <Hint title={null}>
              <Button
                type="primary"
                icon={<PlusOutlined />}
                onClick={() => setCreateOpen(true)}
              >
                申请令牌
              </Button>
            </Hint>
          }
        />
      )}

      <Panel title="它是怎么工作的">
        <Paragraph style={{ color: tokens.color.textMuted, marginBottom: tokens.space[2] }}>
          令牌是这个账户的另一种身份：它继承账户的租户与角色，所以它能做的事不会超过你在界面里能做的事。
          把它填进 MCP 客户端（Claude Desktop、Claude Code、Cursor 等），客户端就能列出、检索并按权限修改资产库。
        </Paragraph>
        <Paragraph style={{ color: tokens.color.textMuted, marginBottom: 0 }}>
          申请提交后处于「待审批」，由租户管理员或平台管理员批准后才能使用。获批后由申请人在这里领取一次明文令牌；领取后数据库里只剩哈希，丢了就重新申请，旧的那个吊销掉。
        </Paragraph>
      </Panel>

      <Panel title="这个令牌能解锁哪些工具">
        {catalogue.error && !catalogue.loading ? (
          <StateBlock
            status="error"
            title="工具清单加载失败"
            error={catalogue.error}
            errorFallback="无法加载 MCP 工具清单"
            onRetry={() => void catalogue.reload()}
          />
        ) : (
          <>
            <Paragraph style={{ color: tokens.color.textMuted, marginBottom: tokens.space[3] }}>
              下面这些就是 AI 客户端能调用的工具——清单和服务器用的是同一份声明，所以它不会承诺一个并不存在的工具。
            </Paragraph>
            <div style={{ display: 'flex', flexDirection: 'column', gap: tokens.space[2] }}>
              {(catalogue.data?.tools ?? []).map((tool) => (
                <div
                  key={tool.name}
                  style={{
                    display: 'flex',
                    gap: tokens.space[3],
                    alignItems: 'flex-start',
                    padding: tokens.space[3],
                    border: `1px solid ${tokens.color.border}`,
                    borderRadius: tokens.radius.md,
                  }}
                >
                  <div style={{ flex: '0 0 auto', display: 'flex', flexDirection: 'column', gap: 4 }}>
                    <span
                      style={{
                        fontFamily: tokens.font.mono,
                        fontSize: tokens.fontSize.sm,
                        color: tokens.color.text,
                        fontWeight: tokens.fontWeight.medium,
                      }}
                    >
                      {tool.name}
                    </span>
                    <Pill value={tool.scope} tone="accent" mono />
                  </div>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ color: tokens.color.text, fontWeight: tokens.fontWeight.medium }}>
                      {tool.title}
                    </div>
                    <div
                      style={{
                        color: tokens.color.textMuted,
                        fontSize: tokens.fontSize.sm,
                        marginTop: 2,
                      }}
                    >
                      {tool.description}
                    </div>
                  </div>
                </div>
              ))}
              {!catalogue.loading && (catalogue.data?.tools.length ?? 0) === 0 ? (
                <Text style={{ color: tokens.color.textMuted }}>这个账户没有可用的工具。</Text>
              ) : null}
            </div>
          </>
        )}
      </Panel>

      <Panel flush>
        {error && !loading ? (
          <StateBlock
            status="error"
            title="MCP 令牌加载失败"
            error={error}
            errorFallback="无法加载 MCP 令牌"
            onRetry={() => void tokenState.reload()}
          />
        ) : (
          <Table<McpToken>
            rowKey="id"
            dataSource={tokens_}
            loading={loading}
            scroll={{ x: 760 }}
            locale={{ emptyText: '还没有令牌' }}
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
                title: '令牌',
                dataIndex: 'token_masked',
                width: 260,
                render: (value: string) => (
                  <span style={{ fontFamily: tokens.font.mono, fontSize: tokens.fontSize.sm, color: tokens.color.textMuted }}>
                    {value}
                  </span>
                ),
              },
              {
                title: '权限',
                dataIndex: 'scopes',
                width: 220,
                render: (scopes: McpScope[]) => (
                  <Space size={4} wrap>
                    {scopes.map((scope) => (
                      <Pill key={scope} value={scope} tone="accent" mono />
                    ))}
                  </Space>
                ),
              },
              {
                title: '状态',
                dataIndex: 'status',
                width: 130,
                // 列表只列可用的令牌（以及还没审完的申请），已删除的不再出现，
                // 所以这里不需要再判断 is_active —— 它一定是 true。
                render: (status: McpToken['status']) => {
                  const label =
                    status === 'pending' ? '待审批' : status === 'rejected' ? '已拒绝' : '可用';
                  const tone = status === 'approved' ? 'success' : 'info';
                  return <Pill value={label} tone={tone} mono />;
                },
              },
              {
                title: '最近使用',
                dataIndex: 'last_used_at',
                width: 160,
                render: (value: string | null) =>
                  value ? (
                    <span style={{ fontFamily: tokens.font.mono, fontSize: tokens.fontSize.sm, color: tokens.color.text }}>
                      {formatDate(value)}
                    </span>
                  ) : (
                    '—'
                  ),
              },
              {
                title: '操作',
                width: 90,
                render: (_: unknown, token: McpToken) => (
                  <Space size={2}>
                    {token.status === 'approved' ? (
                      <Button
                        size="small"
                        type="text"
                        icon={<CopyOutlined />}
                        onClick={() => void onReveal(token)}
                        aria-label={`获取明文令牌 ${token.name}`}
                      >
                        获取明文
                      </Button>
                    ) : null}
                    <Popconfirm
                      title="删除这个令牌？"
                      description="使用它的客户端会立刻失去访问权限，并且它不再出现在列表里。"
                      okText="删除"
                      cancelText="取消"
                      okButtonProps={{ danger: true }}
                      onConfirm={() => void onRevoke(token.id)}
                      disabled={!canRevoke(token)}
                    >
                      <Button
                        size="small"
                        type="text"
                        danger
                        icon={<DeleteOutlined />}
                        disabled={!canRevoke(token)}
                        title={
                          !canRevoke(token)
                            ? '只有令牌本人或租户管理员可以删除'
                            : token.user_id === currentUser?.id
                              ? '删除你自己的令牌'
                              : '删除该租户的令牌'
                        }
                        aria-label={`删除令牌 ${token.name}`}
                      />
                    </Popconfirm>
                  </Space>
                ),
              },
            ]}
          />
        )}
      </Panel>

      {canReview ? (
        <Panel title="令牌申请审批">
          <div
            style={{
              display: 'flex',
              justifyContent: 'flex-end',
              marginBottom: tokens.space[3],
            }}
          >
            <Select<McpTokenStatus | ''>
              value={requestStatus}
              onChange={(value) => setRequestStatus(value)}
              style={{ width: 140 }}
              options={REQUEST_STATUS_OPTIONS}
              aria-label="令牌申请状态"
            />
          </div>
          {requestError && !requestLoading ? (
            <StateBlock
              status="error"
              title="申请列表加载失败"
              error={requestError}
              errorFallback="无法加载令牌申请"
              onRetry={() => void loadRequests()}
            />
          ) : (
            <Table<McpToken>
              rowKey="id"
              dataSource={requests}
              loading={requestLoading}
              locale={{ emptyText: '没有符合条件的申请' }}
              columns={[
                { title: '名称', dataIndex: 'name' },
                {
                  title: '申请人',
                  dataIndex: 'user_name',
                  render: (value: string | null, item: McpToken) =>
                    `${value ?? '未知账号'}（#${item.user_id ?? '—'}）`,
                },
                {
                  title: '申请的权限',
                  dataIndex: 'scopes',
                  render: (scopes: McpScope[]) => (
                    <Space size={4} wrap>
                      {scopes.map((scope) => (
                        <Pill key={scope} value={scope} tone="accent" mono />
                      ))}
                    </Space>
                  ),
                },
                {
                  title: '状态',
                  dataIndex: 'status',
                  width: 150,
                  render: (status: McpTokenStatus, item: McpToken) => (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                      <Pill
                        value={
                          status === 'approved' ? '已批准' : status === 'rejected' ? '已拒绝' : '待审批'
                        }
                        tone={status === 'approved' ? 'success' : status === 'rejected' ? 'danger' : 'info'}
                      />
                      {item.status === 'rejected' && item.reject_reason ? (
                        <Text
                          style={{ color: tokens.color.textMuted, fontSize: tokens.fontSize.xs }}
                          title={item.reject_reason}
                        >
                          {item.reject_reason}
                        </Text>
                      ) : null}
                    </div>
                  ),
                },
                {
                  title: '操作',
                  width: 180,
                  render: (_: unknown, token: McpToken) =>
                    token.status === 'pending' ? (
                      <Space size={4}>
                        <Button
                          size="small"
                          type="primary"
                          icon={<CheckOutlined />}
                          onClick={() => void onApprove(token)}
                          aria-label={`批准 ${token.name}`}
                        >
                          批准
                        </Button>
                        <Button
                          size="small"
                          danger
                          icon={<CloseOutlined />}
                          onClick={() => void onReject(token)}
                          aria-label={`拒绝 ${token.name}`}
                        >
                          拒绝
                        </Button>
                      </Space>
                    ) : (
                      <Text style={{ color: tokens.color.textMuted, fontSize: tokens.fontSize.sm }}>
                        {token.status === 'approved' ? '已批准，无需再审批' : '已拒绝，无需再审批'}
                      </Text>
                    ),
                },
              ]}
            />
          )}
        </Panel>
      ) : null}

      {isPlatformAdmin ? (
        <Panel title="按令牌反查绑定账号">
          <Paragraph style={{ color: tokens.color.textMuted }}>
            外部系统只拿着令牌时，可以在这里查出它绑定的用户编号（users.id，自增整数）、账号与租户。
          </Paragraph>
          <Space.Compact style={{ width: '100%', maxWidth: 640 }}>
            <Input
              value={resolveToken}
              onChange={(event) => setResolveToken(event.target.value)}
              placeholder="dam_mcp_..."
              aria-label="要反查的 MCP 令牌"
            />
            <Button onClick={() => void onResolve()} disabled={!resolveToken.trim()}>
              反查
            </Button>
          </Space.Compact>
          {binding ? (
            <div style={{ marginTop: tokens.space[3], fontFamily: tokens.font.mono, fontSize: tokens.fontSize.sm }}>
              {`用户 #${binding.user_id} · ${binding.username} · ${binding.role} · 租户 ${binding.tenant_id} · 权限 ${binding.scopes.join(',')}`}
            </div>
          ) : null}
        </Panel>
      ) : null}

      <FormModal<CreateTokenValues>
        open={createOpen}
        title="申请 MCP 令牌"
        form={createForm}
        onCancel={() => {
          // Cancelling has to leave the form as it was found.
          //
          // `initialValues` only apply when the form mounts, so a form that
          // was filled once and cancelled kept the previous token's name and
          // scopes — and the reader who opened the dialog next saw somebody
          // else's choices.
          createForm.resetFields();
          setCreateOpen(false);
        }}
        onSubmit={onCreate}
        okText="提交申请"
        width={520}
      >
        <Form<CreateTokenValues>
          form={createForm}
          layout="vertical"
          initialValues={{ name: '', scopes: allowed }}
        >
          <Form.Item name="name" label="名称" rules={[{ required: true, max: 191 }]}>
            <Input placeholder="例如：Claude Desktop" />
          </Form.Item>
          <Form.Item
            name="scopes"
            label="权限"
            rules={[{ required: true, message: '请至少选择一项权限' }]}
            extra={`当前账户（${currentUser?.role ?? 'viewer'}）最多能拿到这些。`}
          >
            <Checkbox.Group options={allowed.map((scope) => ({ value: scope, label: SCOPE_LABELS[scope] }))} />
          </Form.Item>
        </Form>
      </FormModal>

      <Modal
        title="令牌已获批 —— 复制下来"
        open={Boolean(issued)}
        okText="我已保存"
        cancelButtonProps={{ style: { display: 'none' } }}
        onOk={() => {
          setIssued(null);
        }}
        width={640}
      >
        <div style={{ display: 'flex', flexDirection: 'column', gap: tokens.space[3] }}>
          <Text style={{ color: tokens.color.text }}>「{issued?.name}」的令牌：</Text>
          <Input
            aria-label="MCP 令牌"
            readOnly
            value={issued?.token ?? ''}
            addonAfter={
              <Button
                size="small"
                type="text"
                icon={<CopyOutlined />}
                aria-label="复制令牌"
                onClick={() => void copy(issued?.token ?? '', '令牌')}
              />
            }
            style={{ fontFamily: tokens.font.mono }}
          />
          <Text style={{ color: tokens.color.text }}>客户端配置：</Text>
          {accessDomain === null ? (
            <Alert
              type="error"
              showIcon
              message="读取实例地址失败，配置里的地址是空的"
              description="这个地址要改成客户端能连上的那个 MCP 端点（形如 https://your-host/mcp），否则客户端连不上。"
            />
          ) : null}
          <Input.TextArea
            aria-label="MCP 客户端配置"
            readOnly
            autoSize={{ minRows: 6, maxRows: 14 }}
            value={config}
            style={{ fontFamily: tokens.font.mono, fontSize: tokens.fontSize.sm }}
          />
          <Button
            icon={<CopyOutlined />}
            onClick={() => void copy(config, '配置')}
            style={{ alignSelf: 'flex-start' }}
          >
            复制配置
          </Button>
          <Text style={{ color: tokens.color.danger, fontSize: tokens.fontSize.sm }}>
            这个明文只出现这一次。关掉这个窗口之后，只能重建令牌。
          </Text>
        </div>
      </Modal>
    </div>
  );
}
