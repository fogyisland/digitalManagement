/**
 * 个人中心 · 偏好
 *
 * 界面层面的选择：深浅色。它跟着**这个人**走，不跟着租户——换个租户不该
 * 把白天模式变回夜间模式。
 *
 * 这一页故意很小。偏好里每一项都会在每次渲染时被读到，塞进太多东西会让
 * 一个「改个主题」的动作变得像在填表。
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
              <Note>这一项保存在浏览器里，换设备需要重新选一次。</Note>
            </div>
          </div>
          <ThemeToggle />
        </div>
      </Panel>

      <Panel as="section" title="界面上的其他设置放在哪">
        <Note>
          主题之外，界面不提供更多的个人化选项——这样两个人看到的同一个页面
          才是同一个页面，截图和问题描述才对得上。
        </Note>
        <div style={{ marginTop: tokens.space[2] }}>
          <Note>
            侧边栏的收起状态属于「这一次浏览」：它记在本地，刷新后保持，
            但不会同步到别的设备。
          </Note>
        </div>
      </Panel>
    </div>
  );
}
