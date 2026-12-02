/**
 * 个人中心的共用小件。
 *
 * 这些不是「组件库」，而是这一片页面反复要用到的三种排版：一行标签/值、
 * 一块数字、一段说明。放在这里是因为它们在七个页面里出现，各自复制一遍
 * 就会长出七种字号。
 */

import type { ReactNode } from 'react';
import { Typography } from 'antd';
import { tokens } from '@/theme/tokens';

const { Text } = Typography;

/** 一行「标签 + 值」。 */
export function Field({
  label,
  children,
  mono = false,
}: {
  label: string;
  children: ReactNode;
  mono?: boolean;
}): JSX.Element {
  return (
    <div style={{ paddingBottom: tokens.space[3] }}>
      <Text style={{ color: tokens.color.textMuted, fontSize: tokens.fontSize.sm }}>{label}</Text>
      <div
        style={{
          marginTop: tokens.space[1],
          color: tokens.color.text,
          fontSize: tokens.fontSize.base,
          fontFamily: mono ? tokens.font.mono : tokens.font.base,
          wordBreak: 'break-word',
        }}
      >
        {children}
      </div>
    </div>
  );
}

/** 一块数字：标题、大字、一行注。 */
export function Stat({
  label,
  value,
  hint,
}: {
  label: string;
  value: string;
  hint?: string;
}): JSX.Element {
  return (
    <div
      style={{
        padding: tokens.space[3],
        background: tokens.color.panelAlt,
        border: `1px solid ${tokens.color.border}`,
        borderRadius: tokens.radius.md,
      }}
    >
      <Text style={{ color: tokens.color.textMuted, fontSize: tokens.fontSize.sm }}>{label}</Text>
      <div
        style={{
          marginTop: tokens.space[1],
          color: tokens.color.text,
          fontSize: tokens.fontSize.xl,
          fontFamily: tokens.font.mono,
          fontWeight: tokens.fontWeight.semibold,
        }}
      >
        {value}
      </div>
      {hint ? (
        <Text style={{ color: tokens.color.textMuted, fontSize: tokens.fontSize.xs }}>{hint}</Text>
      ) : null}
    </div>
  );
}

/** 一段浅色说明，放在面板底部。 */
export function Note({ children }: { children: ReactNode }): JSX.Element {
  return (
    <Text
      style={{
        display: 'block',
        color: tokens.color.textMuted,
        fontSize: tokens.fontSize.xs,
        lineHeight: 1.6,
      }}
    >
      {children}
    </Text>
  );
}

/** 角色 → 药丸色调。管理员是危险色，因为它的权限是危险的那一端。 */
export function roleTone(role: string | undefined): 'danger' | 'accent' | 'neutral' {
  if (role === 'superadmin' || role === 'admin') return 'danger';
  if (role === 'editor') return 'accent';
  return 'neutral';
}
