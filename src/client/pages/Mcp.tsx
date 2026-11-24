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
import { useEffect, useMemo, useState } from 'react';
import {
  App,
  Alert,
  Button,
  Checkbox,
  Form,
  Input,
  Modal,
  Popconfirm,
  Space,
  Table,
  Typography,
} from 'antd';
import { CopyOutlined, DeleteOutlined, PlusOutlined } from '@ant-design/icons';
import { mcpApi } from '@/api/mcp';
import { useApi } from '@/api/hooks';
import { settingsApi } from '@/api/settings';
import { useAuthStore } from '@/stores/authStore';
import type {
  McpScope,
  McpToken,
  McpTokenCreated,
  McpTokenListResponse,
  McpToolCatalogue,
} from '@/types';
import { FormModal, Hint, PageHeader, Panel, Pill, StateBlock } from '@/components/ui';
import { tokens } from '@/theme/tokens';
import { formatDate } from '@/utils/format';
import { describeError } from '@/utils/errors';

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
  admin: ['read', 'write', 'delete'],
  superadmin: ['read', 'write', 'delete'],
};

const SCOPE_LABELS: Record<McpScope, string> = {
  read: '读取（列表 / 详情 / 统计）',
  write: '写入（上传 / 修改）',
  delete: '删除（进回收站 / 彻底删除）',
};

export default function Mcp(): JSX.Element {
  const { message } = App.useApp();
  const currentUser = useAuthStore((s) => s.user);
  // Signing a credential is a write; revoking one throws it away. The
  // backend grades them the same way (see `role-gate.js`).
  const canWrite = useAuthStore((s) => s.canWrite());
  const canDelete = useAuthStore((s) => s.canDelete());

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
    let created: McpTokenCreated;
    try {
      created = await mcpApi.create({ name: values.name, scopes: values.scopes });
    } catch (e: unknown) {
      message.error(describeError(e, '创建令牌失败'));
      return;
    }
    setCreateOpen(false);
    createForm.resetFields();
    await tokenState.reload();
    // The clear token is in this one answer and nowhere else.
    setIssued({ token: created.token, name: created.name });
  };

  const onRevoke = async (id: string): Promise<void> => {
    try {
      await mcpApi.remove(id);
    } catch (e: unknown) {
      message.error(describeError(e, '吊销令牌失败'));
      return;
    }
    message.success('令牌已吊销');
    await tokenState.reload();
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
      <PageHeader
        title="MCP 接入"
        subtitle="让 AI 客户端用这个账户的身份读写资产库"
        extra={
          <Hint title={canWrite ? null : '新建令牌需要 editor 及以上的角色'}>
            <Button
              type="primary"
              icon={<PlusOutlined />}
              onClick={() => setCreateOpen(true)}
              disabled={!canWrite}
            >
              新建令牌
            </Button>
          </Hint>
        }
      />

      <Panel title="它是怎么工作的">
        <Paragraph style={{ color: tokens.color.textMuted, marginBottom: tokens.space[2] }}>
          令牌是这个账户的另一种身份：它继承账户的租户与角色，所以它能做的事不会超过你在界面里能做的事。
          把它填进 MCP 客户端（Claude Desktop、Claude Code、Cursor 等），客户端就能列出、检索并按权限修改资产库。
        </Paragraph>
        <Paragraph style={{ color: tokens.color.textMuted, marginBottom: 0 }}>
          明文令牌只在签发时出现一次。之后数据库里只剩它的哈希——丢了就重建一个，旧的那个吊销掉即可。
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
                dataIndex: 'is_active',
                width: 90,
                render: (active: boolean) => (
                  <Pill value={active ? 'active' : 'revoked'} tone={active ? 'success' : 'danger'} mono />
                ),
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
                  <Popconfirm
                    title="吊销这个令牌？"
                    description="使用它的客户端会立刻失去访问权限。"
                    okText="吊销"
                    cancelText="取消"
                    onConfirm={() => void onRevoke(token.id)}
                    disabled={!token.is_active || !canDelete}
                  >
                    <Button
                      size="small"
                      type="text"
                      danger
                      icon={<DeleteOutlined />}
                      disabled={!token.is_active || !canDelete}
                      aria-label={`吊销令牌 ${token.name}`}
                    />
                  </Popconfirm>
                ),
              },
            ]}
          />
        )}
      </Panel>

      <FormModal<CreateTokenValues>
        open={createOpen}
        title="新建 MCP 令牌"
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
        okText="创建"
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
        title="令牌已创建 —— 复制下来"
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
