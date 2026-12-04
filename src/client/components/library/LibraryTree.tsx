import { useEffect, useMemo, useRef, useState } from 'react';
import { Button, Segmented, Typography } from 'antd';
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
  /** Stable key and human label for date nodes that have no category row. */
  keyOverride?: string;
  labelOverride?: string;
  /** A hint under the label (used by the date grouping). */
  note?: string;
}

const UNCATEGORISED = '__none__';

/**
 * 「全部展开」每批打开多少个节点。
 *
 * 太小就慢得看出来，太大又变回一个长任务：按日期分组时一个节点是一天，
 * 一天挂载十几二十行，一批十二个节点大约三百行，正好落在长任务线以下。
 */
const EXPAND_BATCH = 12;

/** The two ways the same assets can be walked. */
type GroupMode = 'category' | 'date';

/**
 * The local calendar day an asset was created on.
 *
 * `created_at` arrives as `YYYY-MM-DD HH:MM:SS` **in UTC** — the server sets
 * `time_zone = '+00:00'` so `NOW()` and the code agree. Slicing the first ten
 * characters therefore gives the UTC day, and a file uploaded at 00:34 local
 * (UTC+8) would be grouped under the previous day while the storage folder it
 * was written into says today.
 *
 * The operator's own calendar is what "今天" means, so the string is read as
 * UTC and the local parts are taken. The folder the server created and the
 * row this view groups then name the same day.
 *
 * @param {string} createdAt
 * @returns {string} `YYYY-MM-DD`, or empty when the value is unreadable
 */
function localDay(createdAt: string): string {
  const text = String(createdAt || '').trim();
  if (!text) return '';
  // `text` is `YYYY-MM-DD HH:MM:SS` in UTC. The `T` makes it ISO, the `Z`
  // says which zone it is in; without either, the browser would read it as
  // local time and the conversion would be a no-op.
  const parsed = new Date(text.includes('T') ? text : `${text.replace(' ', 'T')}Z`);
  if (Number.isNaN(parsed.getTime())) return text.slice(0, 10);
  const year = String(parsed.getFullYear());
  const month = String(parsed.getMonth() + 1).padStart(2, '0');
  const day = String(parsed.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

/**
 * Group assets by `created_at` — year → month → day.
 *
 * The date is not written into a category: it is an attribute of the asset, so
 * grouping it at render time keeps the two views consistent and leaves the
 * category tree as the thing a person organises.
 */
function buildDateTree(assets: Asset[]): TreeNode[] {
  const years = new Map<string, Map<string, Map<string, Asset[]>>>();

  for (const asset of assets) {
    const day = localDay(asset.created_at);
    if (!day) continue;
    const [year, month] = day.split('-');
    const months = years.get(year) ?? new Map<string, Map<string, Asset[]>>();
    const days = months.get(month) ?? new Map<string, Asset[]>();
    const list = days.get(day) ?? [];
    list.push(asset);
    days.set(day, list);
    months.set(month, months.get(month) ?? days);
    years.set(year, months);
  }

  // These maps are only ever read for how many assets they hold, so nothing is
  // flattened or sorted here: a library of several thousand rows used to pay a
  // full sort per year node just to learn its own size.
  const countAssets = (map: Map<string, Asset[]>): number =>
    [...map.values()].reduce((sum, list) => sum + list.length, 0);

  return [...years.entries()]
    .sort((a, b) => b[0].localeCompare(a[0]))
    .map(([year, months]) => ({
      category: null,
      keyOverride: `y:${year}`,
      labelOverride: year,
      note: `${[...months.values()].reduce((sum, days) => sum + countAssets(days), 0)} 个资产`,
      assets: [],
      children: [...months.entries()]
        .sort((a, b) => b[0].localeCompare(a[0]))
        .map(([month, days]) => ({
          category: null,
          keyOverride: `m:${year}-${month}`,
          labelOverride: `${year}-${month}`,
          note: `${countAssets(days)} 个资产`,
          assets: [],
          children: [...days.entries()]
            .sort((a, b) => b[0].localeCompare(a[0]))
            .map(([day, list]) => ({
              category: null,
              keyOverride: `d:${day}`,
              labelOverride: day,
              note: `${list.length} 个资产`,
              assets: list.sort((a, b) =>
                String(b.created_at).localeCompare(String(a.created_at)),
              ),
              children: [],
            })),
        })),
    }));
}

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
      // `sort_order` is the order an operator chose for their own tree; the
      // name is only the tie-break, so a fresh tree (`图片 / 影片 / 音频 / 其他`)
      // reads in media order rather than by Unicode.
      .sort((a, b) => (a.sort_order ?? 0) - (b.sort_order ?? 0) || a.name.localeCompare(b.name))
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
          <img
            src={preview}
            alt=""
            // 展开的分支一次能画出几百行；不懒加载就是几百个图片请求同时发出去。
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
  const key = node.keyOverride ?? node.category?.id ?? UNCATEGORISED;
  const isOpen = open.has(key);
  // A platform administrator reading across every tenant sees one `图片` per
  // tenant. The row keeps the name readable and adds the tenant behind it,
  // rather than pretending the two are one folder.
  const baseLabel = node.labelOverride ?? (node.category ? node.category.name : '未分类');
  const label =
    node.category?.tenant_id
      ? `${baseLabel} · ${node.category.tenant_id}`
      : baseLabel;
  const total = countOf(node);
  const hasChildren = node.children.length > 0 || node.assets.length > 0;
  const note = node.note ?? `${total} 个资产`;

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
        <Text style={{ color: tokens.color.textMuted, fontSize: tokens.fontSize.xs }}>{note}</Text>
      </button>

      {isOpen ? (
        <div>
          {node.assets.map((asset) => (
            <AssetLine key={asset.id} asset={asset} onOpen={onOpen} />
          ))}
          {node.children.map((child) => (
            <TreeBranch
              key={child.keyOverride ?? child.category?.id ?? UNCATEGORISED}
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
  const [mode, setMode] = useState<GroupMode>('category');

  const tree = useMemo(
    () => (mode === 'category' ? buildTree(categories, assets) : buildDateTree(assets)),
    [mode, categories, assets],
  );

  const toggle = (key: string): void => {
    setOpen((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  /** 「全部展开」还没跑完的批次；收起、切分组、卸载都要把它停掉。 */
  const expandTimer = useRef<number | null>(null);

  const stopExpanding = (): void => {
    if (expandTimer.current !== null) {
      window.clearTimeout(expandTimer.current);
      expandTimer.current = null;
    }
  };

  useEffect(() => stopExpanding, []);

  /**
   * 「全部展开」把整棵树打开。
   *
   * 一次性打开时，几千行会在同一个任务里挂载，主线程被占住几百毫秒，Chrome
   * 因此报一条长任务。这里按批逐帧打开：每批只多渲染一批新展开的分支，工作
   * 总量不变，但被切成很多个短任务，按钮和滚动都不会卡住。
   */
  const expandAll = (): void => {
    stopExpanding();
    const keys: string[] = [];
    const walk = (nodes: TreeNode[]): void => {
      for (const node of nodes) {
        keys.push(node.keyOverride ?? node.category?.id ?? UNCATEGORISED);
        walk(node.children);
      }
    };
    walk(tree);

    let done = 0;
    const step = (): void => {
      expandTimer.current = null;
      const batch = keys.slice(done, done + EXPAND_BATCH);
      if (batch.length === 0) return;
      done += batch.length;
      setOpen((prev) => {
        const next = new Set(prev);
        for (const key of batch) next.add(key);
        return next;
      });
      if (done < keys.length) expandTimer.current = window.setTimeout(step, 0);
    };
    step();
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
        <Segmented<GroupMode>
          size="small"
          value={mode}
          onChange={(value) => {
            stopExpanding();
            setMode(value);
            setOpen(new Set());
          }}
          options={[
            { value: 'category', label: '按分类' },
            { value: 'date', label: '按日期' },
          ]}
        />
        <Text style={{ color: tokens.color.textMuted, fontSize: tokens.fontSize.sm, flex: 1 }}>
          共 {assets.length} 个资产
        </Text>
        {onLoadAll && !loadingAll ? (
          <Button size="small" icon={<ReloadOutlined />} onClick={onLoadAll}>
            加载全部
          </Button>
        ) : null}
        <Button size="small" type="text" onClick={expandAll}>
          全部展开
        </Button>
        <Button
          size="small"
          type="text"
          onClick={() => {
            stopExpanding();
            setOpen(new Set());
          }}
        >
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
              key={node.keyOverride ?? node.category?.id ?? UNCATEGORISED}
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
