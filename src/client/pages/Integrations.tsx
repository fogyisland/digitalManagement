/**
 * Integrations — the credentials one person uses to reach this instance.
 *
 * API keys only. A key is **personal**: it speaks for the account that made
 * it, and its scopes say what it may do. Webhook endpoints are the opposite —
 * they belong to the tenant and are configured once for everybody — so they
 * moved to 偏好设置 (Settings) with the rest of the tenant configuration.
 *
 * `POST /api-keys` returns the raw key exactly once, so the create modal shows
 * it with copy + acknowledge and never again; the row only keeps the masked
 * form.
 *
 * The section is a pure subcomponent (`IntegrationsApiKeys`) so this
 * orchestrator file stays under the 500-line cap. Data fetching goes through
 * `useApi`; mutations go through `@/api/apikeys`.
 */

import { useState } from 'react';
import { Empty } from 'antd';
import { useApi } from '@/api/hooks';
import { PageHeader, resolveDataStatus } from '@/components/ui';
import { useAuthStore } from '@/stores/authStore';
import { useTenantStore } from '@/stores/tenantStore';
import type { ApiKey } from '@/types';
import { tokens } from '@/theme/tokens';
import IntegrationsApiKeys from './IntegrationsApiKeys';

/**
 * The header shows the row count — while the request is in flight (or failed)
 * the real number is unknown, so it shows a placeholder instead of a
 * misleading `0`.
 */
function countText(status: 'loading' | 'empty' | 'error' | 'ready', count: number): string {
  return status === 'loading' || status === 'error' ? '…' : String(count);
}

export default function Integrations(): JSX.Element {
  const role = useAuthStore((s) => s.user?.role);
  // A key lives inside one tenant, so this list is always one tenant's. In the
  // platform layer with no tenant chosen there is nothing meaningful to fetch:
  // passing `null` skips the request entirely rather than asking for a list
  // the server would refuse.
  const tenantId = useTenantStore((s) => s.tenantId);
  const hasTenant = Boolean(tenantId);
  const apiKeysState = useApi<ApiKey[]>(hasTenant ? '/api-keys' : null);

  /**
   * The section owns its create modal, so the page only decides whether it is
   * open and hands the answer down as a controlled flag.
   */
  const [createOpen, setCreateOpen] = useState(false);

  const apiKeys = apiKeysState.data ?? [];

  const apiKeysStatus = resolveDataStatus({
    loading: apiKeysState.loading,
    error: apiKeysState.error,
    hasData: apiKeysState.data !== undefined,
    isEmpty: apiKeys.length === 0,
  });

  // A tenant administrator sees every key in the tenant; everybody else sees
  // their own. The subtitle says which, because the same list means different
  // things depending on who is reading it.
  const seesEveryone = role === 'admin' || role === 'superadmin';

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: tokens.space[5] }}>
      <PageHeader
        title="集成"
        subtitle={`${
          seesEveryone ? '本租户成员申请的' : '我的'
        } API Key ${countText(apiKeysStatus, apiKeys.length)} 个 · 个人 Key 在「个人中心」管理 · Webhook 在「租户设置」里`}
      />

      {hasTenant ? (
        <IntegrationsApiKeys
          apiKeys={apiKeys}
          status={apiKeysStatus}
          error={apiKeysState.error}
          onReload={() => apiKeysState.reload()}
          createOpen={createOpen}
          onCreateRequest={() => setCreateOpen(true)}
          onCreateClose={() => setCreateOpen(false)}
        />
      ) : (
        <Empty
          description="平台管理员请先在左上角选择一个租户 · API Key 属于具体租户，不跨租户汇总"
          style={{ padding: tokens.space[6] }}
        />
      )}
    </div>
  );
}
