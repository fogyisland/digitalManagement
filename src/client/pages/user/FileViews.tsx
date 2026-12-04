/**
 * 个人文件的两个轻量视图：网格与列表。
 *
 * 工作区的 `LibraryCard` / `LibraryRow` 同时承载选择、下载、删除、恢复、
 * 彻底删除——它们属于「资产库」那个带批量操作的工作台。个人空间这一页只做
 * 浏览和打开，把那些按钮一并搬过来，等于在这一页复制一份权限判断，还会让
 * 一个只想看看自己文件的人面对一排危险动作。
 *
 * 所以这里只画「缩略图 + 标题 + 大小/时间」这两件事，点击进入详情页；真正
 * 的删除与整理在资产库里做。
 */

import { Typography } from 'antd';
import { FileImageOutlined, PlayCircleOutlined } from '@ant-design/icons';
import type { Asset } from '@/types';
import { assetPreviewUrl } from '@/utils/assetUrls';
import { formatBytes, formatDate } from '@/utils/format';
import { tokens } from '@/theme/tokens';

const { Text } = Typography;

function assetTitle(asset: Asset): string {
  return asset.title || asset.original_name || '(无标题)';
}

/** 缩略图（没有就退回一个类型图标）。 */
function Thumb({ asset, size }: { asset: Asset; size: number }): JSX.Element {
  const preview = assetPreviewUrl(asset);
  const isVideo = asset.asset_type === 'video';
  return (
    <span
      style={{
        width: size,
        height: size,
        flexShrink: 0,
        borderRadius: tokens.radius.sm,
        overflow: 'hidden',
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        background: tokens.color.bgAlt,
        color: tokens.color.textMuted,
      }}
    >
      {preview ? (
        <img
          src={preview}
          alt=""
          loading="lazy"
          decoding="async"
          style={{ width: '100%', height: '100%', objectFit: 'cover' }}
        />
      ) : isVideo ? (
        <PlayCircleOutlined />
      ) : (
        <FileImageOutlined />
      )}
    </span>
  );
}

export function PersonalFileCard({
  asset,
  onOpen,
}: {
  asset: Asset;
  onOpen: (id: string) => void;
}): JSX.Element {
  const title = assetTitle(asset);
  return (
    <button
      type="button"
      onClick={() => onOpen(asset.id)}
      aria-label={`打开 ${title}`}
      style={{
        display: 'flex',
        flexDirection: 'column',
        gap: tokens.space[2],
        padding: tokens.space[2],
        background: tokens.color.panelAlt,
        border: `1px solid ${tokens.color.border}`,
        borderRadius: tokens.radius.md,
        cursor: 'pointer',
        textAlign: 'left',
        color: tokens.color.text,
      }}
    >
      <Thumb asset={asset} size={132} />
      <span
        style={{
          width: '100%',
          overflow: 'hidden',
          textOverflow: 'ellipsis',
          whiteSpace: 'nowrap',
          fontSize: tokens.fontSize.sm,
        }}
      >
        {title}
      </span>
      <Text style={{ color: tokens.color.textMuted, fontSize: tokens.fontSize.xs }}>
        {formatBytes(asset.file_size)}
      </Text>
    </button>
  );
}

export function PersonalFileRow({
  asset,
  onOpen,
}: {
  asset: Asset;
  onOpen: (id: string) => void;
}): JSX.Element {
  const title = assetTitle(asset);
  return (
    <button
      type="button"
      onClick={() => onOpen(asset.id)}
      aria-label={`打开 ${title}`}
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: tokens.space[3],
        width: '100%',
        padding: tokens.space[2],
        background: 'transparent',
        border: 'none',
        borderBottom: `1px solid ${tokens.color.border}`,
        cursor: 'pointer',
        textAlign: 'left',
        color: tokens.color.text,
      }}
    >
      <Thumb asset={asset} size={32} />
      <span
        style={{
          flex: 1,
          minWidth: 0,
          overflow: 'hidden',
          textOverflow: 'ellipsis',
          whiteSpace: 'nowrap',
        }}
      >
        {title}
      </span>
      <Text
        style={{
          flexShrink: 0,
          color: tokens.color.textMuted,
          fontSize: tokens.fontSize.xs,
          fontFamily: tokens.font.mono,
        }}
      >
        {formatDate(asset.created_at)}
      </Text>
      <Text
        style={{
          flexShrink: 0,
          width: 90,
          textAlign: 'right',
          color: tokens.color.textMuted,
          fontSize: tokens.fontSize.xs,
          fontFamily: tokens.font.mono,
        }}
      >
        {formatBytes(asset.file_size)}
      </Text>
    </button>
  );
}