/**
 * Design tokens for the DAM site — one source of truth for both palettes.
 *
 * `tokens` is the live object components read at render time. `applyTheme()`
 * swaps its colour/shadow entries between the dark and light palettes; the
 * theme store calls it before the React tree re-renders, so every inline
 * style sees the current palette. CSS-only styles read the mirrored custom
 * properties in global.css, which the same store sets on <html>.
 *
 * Rules:
 *   - No raw hex/rgba outside this module.
 *   - The shared scale (type, radius, spacing, motion, layout) is identical
 *     in both palettes — only colour and elevation change.
 */

export type ThemeMode = 'dark' | 'light';

type ColorPalette = {
  bg: string;
  bgAlt: string;
  panel: string;
  panelAlt: string;
  border: string;
  borderStrong: string;
  text: string;
  textMuted: string;
  accent: string;
  accentHover: string;
  /** Foreground to put on top of the accent colour. */
  onAccent: string;
  /** Deliberately light backdrop for the supplied artwork, in both palettes. */
  logoBackdrop: string;
  success: string;
  danger: string;
  comfyui: string;
  jobBadge: string;
  surface: string;
  surfaceSunken: string;
  overlay: string;
  overlaySoft: string;
  overlayChip: string;
  accentSoft: string;
  accentFaint: string;
  dangerSoft: string;
  dangerFaint: string;
  successSoft: string;
  accentWash: string;
  dangerWash: string;
  focusRing: string;
  /**
   * Text and icons of a control that cannot be used right now.
   *
   * It has to stay **readable**: a greyed-out button that says "新增子分类"
   * still has to show the plus, or the operator reads an empty cell. AntD's
   * default is `rgba(0,0,0,0.25)`, which on a white panel is about 1.9:1 —
   * below the 3:1 an icon needs, which is exactly how the plus disappeared.
   */
  textDisabled: string;
};

type ShadowPalette = {
  card: string;
  raised: string;
};

const DARK_COLOR: ColorPalette = {
  bg: '#0d1117',
  bgAlt: '#10131a',
  panel: '#161b22',
  panelAlt: '#1c2230',
  border: '#30363d',
  borderStrong: '#484f58',
  text: '#f0f6fc',
  textMuted: '#8b949e',
  accent: '#f5a524',
  accentHover: '#f7b94a',
  onAccent: '#0d1117',
  logoBackdrop: '#f3f6fa',
  success: '#3fb950',
  danger: '#f85149',
  comfyui: '#f78166',
  jobBadge: '#db61a8',
  surface: '#161b22',
  surfaceSunken: '#0d1117',
  overlay: 'rgba(13, 17, 23, 0.78)',
  overlaySoft: 'rgba(13, 17, 23, 0.92)',
  overlayChip: 'rgba(13, 17, 23, 0.72)',
  accentSoft: 'rgba(245, 165, 36, 0.12)',
  accentFaint: 'rgba(245, 165, 36, 0.06)',
  dangerSoft: 'rgba(248, 81, 73, 0.10)',
  dangerFaint: 'rgba(248, 81, 73, 0.08)',
  successSoft: 'rgba(63, 185, 80, 0.12)',
  accentWash: 'rgba(245, 165, 36, 0.14)',
  dangerWash: 'rgba(248, 81, 73, 0.14)',
  focusRing: '#f5a524',
  // `#7a828e` is at least 4.1:1 on every dark surface — dimmer than live
  // text, still legible as a disabled icon or label.
  textDisabled: '#7a828e',
};

const LIGHT_COLOR: ColorPalette = {
  bg: '#f6f8fa',
  bgAlt: '#eaeef3',
  panel: '#ffffff',
  panelAlt: '#f6f8fa',
  border: '#d8dee4',
  borderStrong: '#afb8c1',
  text: '#1f2328',
  textMuted: '#59636e',
  accent: '#a84700',
  accentHover: '#c05600',
  onAccent: '#ffffff',
  logoBackdrop: '#f3f6fa',
  success: '#1a7f37',
  danger: '#cf222e',
  comfyui: '#bc4c2e',
  jobBadge: '#a3407f',
  surface: '#ffffff',
  surfaceSunken: '#f6f8fa',
  overlay: 'rgba(255, 255, 255, 0.86)',
  overlaySoft: 'rgba(255, 255, 255, 0.94)',
  overlayChip: 'rgba(255, 255, 255, 0.78)',
  accentSoft: 'rgba(168, 71, 0, 0.10)',
  accentFaint: 'rgba(168, 71, 0, 0.05)',
  dangerSoft: 'rgba(207, 34, 46, 0.09)',
  dangerFaint: 'rgba(207, 34, 46, 0.06)',
  successSoft: 'rgba(26, 127, 55, 0.10)',
  accentWash: 'rgba(168, 71, 0, 0.12)',
  dangerWash: 'rgba(207, 34, 46, 0.12)',
  focusRing: '#a84700',
  // A disabled control has to stay readable on both palettes: `#646b76` is at
  // least 4.6:1 on every light surface the app uses — including the raised
  // `#eaeef3` that disabled buttons sit on, where the lighter `#6e7781` fell
  // to 3.9:1.
  textDisabled: '#646b76',
};

const DARK_SHADOW: ShadowPalette = {
  card: '0 1px 2px rgba(1, 4, 9, 0.40)',
  raised: '0 8px 24px rgba(1, 4, 9, 0.55)',
};

const LIGHT_SHADOW: ShadowPalette = {
  card: '0 1px 2px rgba(31, 35, 40, 0.08)',
  raised: '0 8px 24px rgba(31, 35, 40, 0.12)',
};

/** The theme palettes. Both are complete — switching never leaves a gap. */
export const THEMES: Record<ThemeMode, { color: ColorPalette; shadow: ShadowPalette }> = {
  dark: { color: DARK_COLOR, shadow: DARK_SHADOW },
  light: { color: LIGHT_COLOR, shadow: LIGHT_SHADOW },
};

export const tokens = {
  color: { ...DARK_COLOR },
  font: {
    base: '"Inter", -apple-system, "Segoe UI", Roboto, "PingFang SC", "Microsoft YaHei", sans-serif',
    mono: '"JetBrains Mono", "SF Mono", "Cascadia Mono", Consolas, monospace',
  },
  fontSize: {
    xs: 11,
    sm: 12,
    base: 13,
    md: 14,
    lg: 16,
    xl: 20,
    '2xl': 26,
    '3xl': 32,
  },
  fontWeight: {
    regular: 400,
    medium: 500,
    semibold: 600,
    bold: 700,
  },
  radius: {
    sm: 4,
    md: 6,
    lg: 8,
  },
  space: {
    1: 4,
    2: 8,
    3: 12,
    4: 16,
    5: 24,
    6: 32,
  },
  shadow: { ...DARK_SHADOW },
  motion: {
    fast: '120ms',
    base: '140ms',
  },
  layout: {
    sidebarWidth: 240,
    topbarHeight: 56,
    contentMaxWidth: 1600,
  },
};

/** Swap the live palette. Called by the theme store before React re-renders. */
export function applyTheme(mode: ThemeMode): void {
  Object.assign(tokens.color, THEMES[mode].color);
  Object.assign(tokens.shadow, THEMES[mode].shadow);
}

export type DesignTokens = typeof tokens;
export type ColorTokens = ColorPalette;
export type FontTokens = typeof tokens.font;
export type FontSizeTokens = typeof tokens.fontSize;
export type FontWeightTokens = typeof tokens.fontWeight;
export type RadiusTokens = typeof tokens.radius;
export type SpaceTokens = typeof tokens.space;
export type ShadowTokens = ShadowPalette;
export type MotionTokens = typeof tokens.motion;
export type LayoutTokens = typeof tokens.layout;
