import { tokens } from '@/theme/tokens';

/**
 * The product mark, rendered from the optimised artwork in `public/`.
 *
 * The artwork has a deliberately light backdrop in both palettes: the mark
 * itself is dark blue, so putting it straight on a dark panel would hide it.
 * WebP is the default (about 36 KB for the mark); the PNG files stay in the
 * bundle for clients without WebP support.
 */
export interface ProductLogoProps {
  /** Height of the mark in pixels. */
  size?: number;
  /** Render the full wordmark instead of the standalone mark. */
  wordmark?: boolean;
}

export default function ProductLogo({ size = 36, wordmark = false }: ProductLogoProps): JSX.Element {
  if (wordmark) {
    return (
      <img
        src="/logo-full.webp"
        alt="数字资产管理系统"
        style={{ height: size, maxWidth: '100%', objectFit: 'contain', flexShrink: 0 }}
      />
    );
  }

  return (
    <span
      style={{
        width: size,
        height: size,
        flexShrink: 0,
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        overflow: 'hidden',
        borderRadius: tokens.radius.md,
        border: `1px solid ${tokens.color.border}`,
        background: tokens.color.logoBackdrop,
      }}
    >
      <img
        src="/logo-mark.webp"
        alt="DAM 标志"
        style={{ width: '92%', height: '92%', objectFit: 'contain' }}
      />
    </span>
  );
}
