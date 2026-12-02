/**
 * 个人中心 · 我的空间
 *
 * 配额与内容统计。这里要回答的两个问题，管理员和普通成员都会问：
 *
 *   1. 我还能存多少？（个人配额，以及它后面那个租户总配额）
 *   2. 我的空间被什么占着？（个人库、公司库、回收站）
 *
 * 个人配额和租户配额是两个数：前者是租户管理员分给这个人的，后者是整租户
 * 共用的。只显示其中一个，人就无法解释「为什么我还有空间但传不上去」。
 */

import { Progress, Space, Typography } from 'antd';
import { DatabaseOutlined } from '@ant-design/icons';
import { PageHeader, Panel, StateBlock } from '@/components/ui';
import { tokens } from '@/theme/tokens';
import { formatBytes } from '@/utils/format';
import { useProfile } from './profileStore';
import { Note, Stat } from './bits';

const { Text } = Typography;

/** A used/limit pair with a bar. `null` limit means unlimited. */
function QuotaBar({
  used,
  limit,
  label,
}: {
  used: number;
  limit: number | null;
  label: string;
}): JSX.Element {
  if (limit === null) {
    return (
      <div style={{ paddingBottom: tokens.space[3] }}>
        <Text style={{ color: tokens.color.textMuted, fontSize: tokens.fontSize.sm }}>{label}</Text>
        <div style={{ marginTop: tokens.space[1], fontFamily: tokens.font.mono }}>
          {formatBytes(used)} <Text style={{ color: tokens.color.textMuted }}>· 不限</Text>
        </div>
      </div>
    );
  }
  const percent = limit > 0 ? Math.min(100, Math.round((used / limit) * 100)) : 0;
  return (
    <div style={{ paddingBottom: tokens.space[3] }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', gap: tokens.space[2] }}>
        <Text style={{ color: tokens.color.textMuted, fontSize: tokens.fontSize.sm }}>{label}</Text>
        <Text style={{ color: tokens.color.textMuted, fontSize: tokens.fontSize.sm }}>
          {percent}%
        </Text>
      </div>
      <div style={{ marginTop: tokens.space[1], fontFamily: tokens.font.mono }}>
        {formatBytes(used)} / {formatBytes(limit)}
      </div>
      <Progress
        percent={percent}
        showInfo={false}
        size="small"
        strokeColor={percent >= 90 ? tokens.color.danger : tokens.color.accent}
        style={{ marginTop: tokens.space[1] }}
      />
    </div>
  );
}

export default function ProfileStorage(): JSX.Element {
  const { data: profile, error, loading, reload } = useProfile();

  if (error && !profile) {
    return (
      <StateBlock
        status="error"
        title="加载用量失败"
        error={error}
        errorFallback="无法读取你的空间用量"
        onRetry={reload}
      />
    );
  }

  const content = profile?.content;
  const quota = profile?.quota;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: tokens.space[5] }}>
      <PageHeader
        title="我的空间"
        subtitle={loading ? '读取中…' : '个人配额与内容占用 · 回收站不计入占用'}
      />

      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(340px, 1fr))',
          gap: tokens.space[4],
          alignItems: 'start',
        }}
      >
        <Panel
          as="section"
          title={
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: tokens.space[2] }}>
              <DatabaseOutlined style={{ color: tokens.color.accent }} />
              <span>配额</span>
            </span>
          }
        >
          <QuotaBar
            label="我的配额"
            used={quota?.user_used_bytes ?? 0}
            limit={quota?.user_quota_bytes ?? null}
          />
          <QuotaBar
            label="租户总配额（所有人合计）"
            used={quota?.tenant_used_bytes ?? 0}
            limit={quota?.tenant_quota_bytes ?? null}
          />
          <Note>
            个人配额由租户管理员分配；两个人各自的配额加起来可能超过租户总量，
            所以真正能传多少，取决于<strong>两者中先到的那个上限</strong>。
          </Note>
        </Panel>

        <Panel as="section" title="我的内容">
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit, minmax(130px, 1fr))',
              gap: tokens.space[3],
            }}
          >
            <Stat
              label="我的资产"
              value={content ? String(content.assets) : '—'}
              hint={content ? `回收站 ${content.trashed_assets} 个` : undefined}
            />
            <Stat
              label="个人库"
              value={content ? String(content.personal_assets) : '—'}
              hint="仅自己可见"
            />
            <Stat
              label="公司库"
              value={content ? String(content.company_assets) : '—'}
              hint="已由管理员收录"
            />
            <Stat
              label="占用空间"
              value={content ? formatBytes(content.storage_bytes) : '—'}
              hint="不含回收站"
            />
          </div>

          <div style={{ marginTop: tokens.space[4] }}>
            <Space wrap>
              <a
                href="/app/library"
                style={{ color: tokens.color.accent, fontSize: tokens.fontSize.sm }}
              >
                打开资产库
              </a>
              <span style={{ color: tokens.color.border }}>·</span>
              <a
                href="/app/library?trash=1"
                style={{ color: tokens.color.accent, fontSize: tokens.fontSize.sm }}
              >
                查看回收站
              </a>
            </Space>
          </div>

          <div style={{ marginTop: tokens.space[3] }}>
            <Note>
              回收站里的内容仍占着磁盘，只是不计入你自己的占用数字——它随时可以
              恢复，所以服务器还替你留着。
            </Note>
          </div>
        </Panel>
      </div>
    </div>
  );
}
