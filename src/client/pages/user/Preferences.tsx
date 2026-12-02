/**
 * 个人工作区 · 偏好
 *
 * 界面层面的选择，跟着**这个人**走，不跟着租户——换个租户不该把白天模式
 * 变回夜间模式。
 *
 * 这一页只有一项，是有意为之：偏好每一项都要在每次渲染时被读到，而且
 * 两个人看同一个页面时看到的应当是同一个页面，截图和问题描述才对得上。
 *
 * 之前这里还有一块「界面上的其他设置放在哪」，正文写的是「没有其他设置」。
 * 用一个标题去解释某处没有东西，等于让读者读完一段话才知道自己白读了。
 */

import { Typography } from 'antd';
import { BgColorsOutlined } from '@ant-design/icons';
import { PageHeader, Panel, ThemeToggle } from '@/components/ui';
import { useThemeStore } from '@/stores/themeStore';
import { tokens } from '@/theme/tokens';
import { Note } from './bits';

const { Text } = Typography;

export default function ProfilePreferences(): JSX.Element {
  const mode = useThemeStore((s) => s.mode);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: tokens.space[5] }}>
      <PageHeader title="偏好" subtitle="界面层面的选择 · 跟着这个账号走" />

      <Panel
        as="section"
        title={
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: tokens.space[2] }}>
            <BgColorsOutlined style={{ color: tokens.color.accent }} />
            <span>主题</span>
          </span>
        }
      >
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: tokens.space[4],
            flexWrap: 'wrap',
          }}
        >
          <div style={{ minWidth: 0 }}>
            <Text style={{ color: tokens.color.text }}>
              当前：{mode === 'dark' ? '深色' : '浅色'}
            </Text>
            <div style={{ marginTop: tokens.space[1] }}>
              <Note>保存在这个浏览器里，换设备需要重新选一次。</Note>
            </div>
          </div>
          <ThemeToggle />
        </div>
      </Panel>
    </div>
  );
}