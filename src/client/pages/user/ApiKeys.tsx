/**
 * 个人工作区 · API Key
 *
 * ## 这里只有一个动作：申请
 *
 * 凭据归个人，但**发放凭据是管理员的事**。个人工作区是「我的东西」，
 * 管理员的工作区才是「我对这个租户负责」——把两个动作放在同一页，会让
 * 「申请」和「发放」看起来是同一个人做的决定。
 *
 * 所以这里：
 *
 *   - 列出自己已有的 Key（只读，能停用／撤销自己的）；
 *   - 提交申请，等待租户管理员批准。
 *
 * 批准在工作区的「集成」页——那里是这个租户的管理界面，管理员能看到
 * 本租户所有人的申请。
 *
 * ## 为什么不再需要「先选一个租户」
 *
 * 账号属于哪个租户是**事实**，登录时就写进了会话（见 `authStore` 的
 * `setAuth`）。只有平台管理员没有自己的租户，而凭据是成员的东西，平台层
 * 不签发——那是一种刻意的不支持，不是缺一步操作。
 */

import { useState } from 'react';
import { Typography } from 'antd';
import { useApi } from '@/api/hooks';
import { PageHeader, Panel, resolveDataStatus } from '@/components/ui';
import { useAuthStore } from '@/stores/authStore';
import { useTenantStore } from '@/stores/tenantStore';
import type { ApiKey } from '@/types';
import { tokens } from '@/theme/tokens';
import IntegrationsApiKeys from '../IntegrationsApiKeys';

const { Text } = Typography;

export default function ProfileApiKeys(): JSX.Element {
  const tenantId = useTenantStore((s) => s.tenantId);
  const role = useAuthStore((s) => s.user?.role);
  const isPlatformAdmin = role === 'superadmin';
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
        subtitle="这个账号的接入凭据 · 申请后由租户管理员在工作区的「集成」页审批"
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
          // 个人工作区只申请：新建与审批在租户一侧。
          requestOnly
        />
      ) : (
        <Panel as="section" title="这个账号还没有归属租户">
          <Text style={{ color: tokens.color.textMuted, fontSize: tokens.fontSize.sm }}>
            {isPlatformAdmin
              ? '平台管理员不属于任何租户，因此不持有 API Key。请以租户成员的账号登录，或在租户内由成员申请。'
              : '账号没有关联到租户，请联系平台管理员。'}
          </Text>
        </Panel>
      )}
    </div>
  );
}