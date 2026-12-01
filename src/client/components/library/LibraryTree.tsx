import { useMemo, useState } from 'react';
import { Button, Typography } from 'antd';
import {
  CaretDownOutlined,
  CaretRightOutlined,
  FileImageOutlined,
  PlayCircleOutlined,
  ReloadOutlined,
} from '@ant-design/icons';
import type { Asset, Category } from '@/types';
import { tokens } from '@/theme/tokens';
import { formatBytes } from '@/utils/format';
import { assetPreviewUrl } from '@/utils/assetUrls';

const { Text } = Typography;

export interface LibraryTreeProps {
  /** Flat category list; the tree is built from `parent_id`. */
  categories: Category[];
  /** The assets of the current page. */
  assets: Asset[];
  onOpen: (id: string) => void;
  /** Loads the full result set (the tree groups everything, not one page). */
  onLoadAll?: () => void;
  /** True while the full set is being fetched. */
  loadingAll?: boolean;
}

interface TreeNode {
  category: Category | null;
  children: TreeNode[];
  assets: Asset[];
}

const UNCATEGORISED = '__none__';

/**
 * Build the category tree and attach each asset to the category it names.
 *
 * Assets whose category is missing or points at a deleted category go into the
 * "未分类" node at the root, so nothing quietly disappears from the tree.
 */
function buildTree(categories: Category[], assets: Asset[]): TreeNode[] {
  const byParent = new Map<string, Category[]>();
  const known = new Set(categories.map((c) => c.id));
  for (const category of categories) {
    const parent = category.parent_id && known.has(category.parent_id) ? category.parent_id : '';
    const list = byParent.get(parent) ?? [];
    list.push(category);
    byParent.set(parent, list);
  }

  const assetsByCategory = new Map<string, Asset[]>();
  for (const asset of assets) {
    const key = asset.category_id && known.has(asset.category_id) ? asset.category_id : UNCATEGORISED;
    const list = assetsByCategory.get(key) ?? [];
    list.push(asset);
    assetsByCategory.set(key, list);
  }

  const build = (parent: string): TreeNode[] =>
    (byParent.get(parent) ?? [])
      .slice()
      .sort((a, b) => a.name.localeCompare(b.name))
      .map((category) => {
        const children = build(category.id);
        return {
          category,
          children,
          assets: assetsByCategory.get(category.id) ?? [],
        };
      });

  const roots = build('');
  const uncategorised = assetsByCategory.get(UNCATEGORISED) ?? [];
  if (uncategorised.length > 0) {
    roots.push({ category: null, children: [], assets: uncategorised });
  }
  return roots;
}

/** How many assets a subtree holds, including its children. */
function countOf(node: TreeNode): number {
  return node.assets.length + node.children.reduce((sum, child) => sum + countOf(child), 0);
}

function AssetLine({
  asset,
  onOpen,
}: {
  asset: Asset;
  onOpen: (id: string) => void;
}): JSX.Element {
  const preview = assetPreviewUrl(asset);
  const isVideo = asset.asset_type === 'video';
  const title = asset.title || asset.original_name || '(无标题)';
  return (
    <button
      type="button"
      onClick={() => onOpen(asset.id)}
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: tokens.space[3],
        width: '100%',
        padding: `${tokens.space[2]}px ${tokens.space[3]}px`,
        background: 'transparent',
        border: 'none',
        borderTop: `1px solid ${tokens.color.border}`,
        cursor: 'pointer',
        textAlign: 'left',
        color: tokens.color.text,
      }}
      aria-label={`打开 ${title}`}
    >
      <span
        style={{
          width: 28,
          height: 28,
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
          <img src={preview} alt="" style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
        ) : isVideo ? (
          <PlayCircleOutlined />
        ) : (
          <FileImageOutlined />
        )}
      </span>
      <span style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
        {title}
      </span>
      <Text
        style={{
          flexShrink: 0,
          color: tokens.color.textMuted,
          fontFamily: tokens.font.mono,
          fontSize: tokens.fontSize.xs,
        }}
      >
        {formatBytes(asset.file_size)}
      </Text>
    </button>
  );
}

function TreeBranch({
  node,
  depth,
  open,
  toggle,
  onOpen,
}: {
  node: TreeNode;
  depth: number;
  open: Set<string>;
  toggle: (key: string) => void;
  onOpen: (id: string) => void;
}): JSX.Element {
  const key = node.category?.id ?? UNCATEGORISED;
  const isOpen = open.has(key);
  const label = node.category ? node.category.name : '未分类';
  const total = countOf(node);
  const hasChildren = node.children.length > 0 || node.assets.length > 0;

  return (
    <div style={{ marginLeft: depth === 0 ? 0 : tokens.space[4] }}>
      <button
        type="button"
        onClick={() => hasChildren && toggle(key)}
        aria-expanded={isOpen}
        aria-label={`${isOpen ? '收起' : '展开'} ${label}`}
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: tokens.space[2],
          width: '100%',
          padding: `${tokens.space[2]}px ${tokens.space[2]}px`,
          background: 'transparent',
          border: 'none',
          cursor: hasChildren ? 'pointer' : 'default',
          color: tokens.color.text,
          textAlign: 'left',
        }}
      >
        <span style={{ width: 16, color: tokens.color.textMuted, flexShrink: 0 }}>
          {hasChildren ? isOpen ? <CaretDownOutlined /> : <CaretRightOutlined /> : null}
        </span>
        <span style={{ fontWeight: tokens.fontWeight.medium }}>{label}</span>
        <Text style={{ color: tokens.color.textMuted, fontSize: tokens.fontSize.xs }}>
          {total} 个资产
        </Text>
      </button>

      {isOpen ? (
        <div>
          {node.assets.map((asset) => (
            <AssetLine key={asset.id} asset={asset} onOpen={onOpen} />
          ))}
          {node.children.map((child) => (
            <TreeBranch
              key={child.category?.id ?? UNCATEGORISED}
              node={child}
              depth={depth + 1}
              open={open}
              toggle={toggle}
              onOpen={onOpen}
            />
          ))}
        </div>
      ) : null}
    </div>
  );
}

/**
 * The library as a directory tree: categories nest, assets sit under the
 * category they belong to, and everything starts collapsed.
 *
 * A tree needs the whole set to be a tree — grouping one page of 24 into
 * folders would show a different shape on every page. The page therefore asks
 * for every matching asset before it can render this view, and says so while
 * it loads.
 */
export default function LibraryTree({
  categories,
  assets,
  onOpen,
  onLoadAll,
  loadingAll = false,
}: LibraryTreeProps): JSX.Element {
  const [open, setOpen] = useState<Set<string>>(() => new Set());

  const tree = useMemo(() => buildTree(categories, assets), [categories, assets]);

  const toggle = (key: string): void => {
    setOpen((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const expandAll = (): void => {
    const keys: string[] = [];
    const walk = (nodes: TreeNode[]): void => {
      for (const node of nodes) {
        keys.push(node.category?.id ?? UNCATEGORISED);
        walk(node.children);
      }
    };
    walk(tree);
    setOpen(new Set(keys));
  };

  return (
    <div
      style={{
        border: `1px solid ${tokens.color.border}`,
        borderRadius: tokens.radius.md,
        background: tokens.color.panel,
        overflow: 'hidden',
      }}
    >
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: tokens.space[2],
          padding: `${tokens.space[2]}px ${tokens.space[3]}px`,
          borderBottom: `1px solid ${tokens.color.border}`,
          background: tokens.color.surfaceSunken,
        }}
      >
        <Text style={{ color: tokens.color.textMuted, fontSize: tokens.fontSize.sm, flex: 1 }}>
          按分类目录浏览 · 共 {assets.length} 个资产
        </Text>
        {onLoadAll && !loadingAll ? (
          <Button size="small" icon={<ReloadOutlined />} onClick={onLoadAll}>
            加载全部
          </Button>
        ) : null}
        <Button size="small" type="text" onClick={expandAll}>
          全部展开
        </Button>
        <Button size="small" type="text" onClick={() => setOpen(new Set())}>
          全部收起
        </Button>
      </div>

      {tree.length === 0 ? (
        <div style={{ padding: tokens.space[4] }}>
          <Text style={{ color: tokens.color.textMuted }}>没有可浏览的资产</Text>
        </div>
      ) : (
        <div style={{ padding: tokens.space[2] }}>
          {tree.map((node) => (
            <TreeBranch
              key={node.category?.id ?? UNCATEGORISED}
              node={node}
              depth={0}
              open={open}
              toggle={toggle}
              onOpen={onOpen}
            />
          ))}
        </div>
      )}
    </div>
  );
}
