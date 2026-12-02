/**
 * 个人工作区 · API Key
 *
 * 这些 Key 是**这个账号**的，不是租户的。租户管理员能在工作区的「集成」里
 * 看到全租户的 Key（他需要回答「谁在对接我们」），但一个人自己的 Key 只在
 * 这里管理——两处看的是同一个东西，视角不同。
 *
 * ## 为什么这里要处理「还没选租户」
 *
 * 一个 Key 必须落在某个租户里：凭据是租户内的东西，`POST /api-keys` 需要
 * 知道写进哪一个。平台管理员不属于任何租户，所以在平台层（`X-Tenant` 为空）
 * 他没有可写的地方。
 *
 * 一开始这里只写了一句「请先在工作区选择一个租户」——那等于告诉他**去别处
 * 解决问题**，而这页看起来就像没有功能。现在把选择器直接放在这里：选完就
 * 能用，不用离开这一页。
 */

import { useState } from 'react';
import { Space, Typography } from 'antd';
import { useApi } from '@/api/hooks';
import { PageHeader, Panel, resolveDataStatus } from '@/components/ui';
import TenantSelect from '@/components/layout/TenantSelect';
import { useAuthStore } from '@/stores/authStore';
import { useTenantStore } from '@/stores/tenantStore';
import type { ApiKey } from '@/types';
import { tokens } from '@/theme/tokens';
import IntegrationsApiKeys from '../IntegrationsApiKeys';

const { Text } = Typography;

export default function ProfileApiKeys(): JSX.Element {
  // A key belongs to one tenant, so there is nothing to list before one is
  // chosen. `null` skips the request instead of asking for a list the server
  // would refuse.
  const tenantId = useTenantStore((s) => s.tenantId);
  const hasTenant = Boolean(tenantId);
  // Only a platform administrator has a tenant to pick: everybody else belongs
  // to exactly one and never chooses.
  const isSuperadmin = useAuthStore((s) => s.user?.role === 'superadmin');
  const state = useApi<ApiKey[]>(hasTenant ? '/api-keys' : null);
  const [createOpen, setCreateOpen] = useState(false);

  const apiKeys = state.data ?? [];
  const status = resolveDataStatus({
    loading: state.loading,
    error: state.error,
    hasData: state.data !== undefined,
    isEmpty: apiKeys.length === 0,
  });

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: tokens.space[4] }}>
      <PageHeader
        title="API Key"
        subtitle="这个账号的接入凭据 · 用来让外部程序以你的身份读写资产库"
      />

      {hasTenant ? (
        <IntegrationsApiKeys
          apiKeys={apiKeys}
          status={status}
          error={state.error}
          onReload={() => state.reload()}
          createOpen={createOpen}
          onCreateRequest={() => setCreateOpen(true)}
          onCreateClose={() => setCreateOpen(false)}
        />
      ) : (
        <Panel as="section" title="先选一个租户">
          <Text style={{ color: tokens.color.text, display: 'block', marginBottom: tokens.space[2] }}>
            API Key 属于具体租户，需要知道这把钥匙落在哪里。选好之后，新建和申请都在这一页。
          </Text>
          <Space direction="vertical" size={tokens.space[2]} style={{ width: '100%' }}>
            {isSuperadmin ? (
              <div style={{ width: 320, maxWidth: '100%' }}>
                <TenantSelect />
              </div>
            ) : (
              <Text style={{ color: tokens.color.textMuted, fontSize: tokens.fontSize.sm }}>
                这个账号还没有归属租户，请联系平台管理员。
              </Text>
            )}
            <Text style={{ color: tokens.color.textMuted, fontSize: tokens.fontSize.xs }}>
              选好租户后回到本页即可继续；配额与凭据都按租户分开计算。
            </Text>
          </Space>
        </Panel>
      )}
    </div>
  );
}