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
 *
 * 第三个问题在第二个之后自然就来了：**被什么占着**。四个总数说完「多少」，
 * 说不清「什么」——一个人看到 4.2 GB，想知道的是哪一类、哪个目录占的，
 * 而不是再等一次上传失败。所以这一页把占用按媒体类型和按顶层目录各拆一次。
 */

import { Progress, Space, Typography } from 'antd';
import { DatabaseOutlined, KeyOutlined } from '@ant-design/icons';
import { PageHeader, Panel, StateBlock } from '@/components/ui';
import { assetTypeLabel } from '@/components/library/labels';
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

/**
 * 占用构成里的一行：名字、文件数、体积，加一根按本组最大值归一的细条。
 *
 * 细条比的是**本组之内**的大小（类型之间比类型，目录之间比目录），不是占
 * 总量的比例——后者会让最大的那一项永远接近满格，其余全部看不见差别。
 */
function UsageRow({
  label,
  files,
  bytes,
  max,
  muted = false,
}: {
  label: string;
  files: number;
  bytes: number;
  max: number;
  muted?: boolean;
}): JSX.Element {
  const percent = max > 0 ? Math.round((bytes / max) * 100) : 0;
  return (
    <div style={{ paddingBottom: tokens.space[3] }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', gap: tokens.space[2] }}>
        <Text
          style={{
            color: muted ? tokens.color.textMuted : tokens.color.text,
            fontSize: tokens.fontSize.sm,
          }}
        >
          {label}
        </Text>
        <Text
          style={{
            color: tokens.color.textMuted,
            fontSize: tokens.fontSize.xs,
            fontFamily: tokens.font.mono,
            flexShrink: 0,
          }}
        >
          {files.toLocaleString()} 个 · {formatBytes(bytes)}
        </Text>
      </div>
      <div
        style={{
          marginTop: tokens.space[1],
          height: 4,
          borderRadius: tokens.radius.sm,
          background: tokens.color.bgAlt,
          overflow: 'hidden',
        }}
      >
        <div
          style={{
            width: `${percent}%`,
            height: '100%',
            background: muted ? tokens.color.textMuted : tokens.color.accent,
          }}
        />
      </div>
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
  const usage = profile?.usage;
  const byType = usage?.by_type ?? [];
  const byFolder = usage?.by_folder ?? [];
  const maxTypeBytes = byType.reduce((max, row) => Math.max(max, row.bytes), 0);
  const maxFolderBytes = byFolder.reduce((max, row) => Math.max(max, row.bytes), 0);
  const nothingToBreakDown = byType.length === 0 && byFolder.length === 0;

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

        {/* 凭据与产出也是「我的东西」，只是不在资产库里。它们各自有页面，
            这里只给个数：一个人要知道手里有几把钥匙，不必先点进三个页面。 */}
        <Panel
          as="section"
          title={
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: tokens.space[2] }}>
              <KeyOutlined style={{ color: tokens.color.accent }} />
              <span>我的凭据与产出</span>
            </span>
          }
        >
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit, minmax(130px, 1fr))',
              gap: tokens.space[3],
            }}
          >
            <Stat
              label="API Key"
              value={content ? String(content.api_keys) : '—'}
              hint="可用的"
            />
            <Stat
              label="MCP 令牌"
              value={content ? String(content.mcp_tokens) : '—'}
              hint="含待审批"
            />
            <Stat
              label="工作流"
              value={content ? String(content.workflows) : '—'}
              hint="个人工作流 JSON"
            />
          </div>
          <div style={{ marginTop: tokens.space[3] }}>
            <Note>
              凭据归你个人，不归租户：换一个账号登录，看到的就是另一个人的钥匙。
              审批与发放由租户管理员决定，所以「待审批」的令牌也在这个数里。
            </Note>
          </div>
        </Panel>

        <Panel as="section" title="占用构成">
          {nothingToBreakDown ? (
            <Note>名下还没有内容，所以这里没有可以拆的数字。</Note>
          ) : (
            <div
              style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))',
                gap: tokens.space[4],
              }}
            >
              <div>
                <Text style={{ color: tokens.color.textMuted, fontSize: tokens.fontSize.sm }}>
                  按媒体类型
                </Text>
                <div style={{ marginTop: tokens.space[2] }}>
                  {byType.map((row) => (
                    <UsageRow
                      key={row.key}
                      label={assetTypeLabel(row.key)}
                      files={row.files}
                      bytes={row.bytes}
                      max={maxTypeBytes}
                    />
                  ))}
                </div>
              </div>
              <div>
                <Text style={{ color: tokens.color.textMuted, fontSize: tokens.fontSize.sm }}>
                  按顶层目录
                </Text>
                <div style={{ marginTop: tokens.space[2] }}>
                  {byFolder.map((row) => (
                    <UsageRow
                      // 「未分类」和折叠出来的「其余」都是 `category_id: null`，
                      // 键必须分开，否则 React 会把两行当成同一行。
                      key={row.is_other ? '__other__' : row.category_id ?? '__unfiled__'}
                      label={row.name}
                      files={row.files}
                      bytes={row.bytes}
                      max={maxFolderBytes}
                      muted={row.is_other}
                    />
                  ))}
                </div>
              </div>
            </div>
          )}
          <div style={{ marginTop: tokens.space[3] }}>
            <Note>
              目录按<strong>最外层</strong>那一级合并：放在「2026 / 11 月 / 人物」里的
              文件算在「2026」名下。回收站不计入，所以这里加起来等于上面的占用空间。
            </Note>
          </div>
        </Panel>
      </div>
    </div>
  );
}
