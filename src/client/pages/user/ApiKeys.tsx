/**
 * 个人中心 · API Key
 *
 * 这些 Key 是**这个账号**的，不是租户的。租户管理员能在工作区的「集成」里
 * 看到全租户的 Key（他需要回答「谁在对接我们」），但一个人自己的 Key 只在
 * 这里管理——两处看的是同一个东西，视角不同。
 */

import { useState } from 'react';
import { Empty } from 'antd';
import { useApi } from '@/api/hooks';
import { PageHeader, resolveDataStatus } from '@/components/ui';
import { useTenantStore } from '@/stores/tenantStore';
import type { ApiKey } from '@/types';
import { tokens } from '@/theme/tokens';
import IntegrationsApiKeys from '../IntegrationsApiKeys';

export default function ProfileApiKeys(): JSX.Element {
  // A key belongs to one tenant, so there is nothing to list before one is
  // chosen. `null` skips the request instead of asking for a list the server
  // would refuse.
  const tenantId = useTenantStore((s) => s.tenantId);
  const hasTenant = Boolean(tenantId);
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
        <Empty
          description="请先在工作区选择一个租户 · API Key 属于具体租户"
          style={{ padding: tokens.space[6] }}
        />
      )}
    </div>
  );
}
