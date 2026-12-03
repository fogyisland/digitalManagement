/**
 * 个人中心 · 我的文件（`/user/files`）。
 *
 * ## 为什么单独一页
 *
 * 个人库属于一个人，整个库的形状——有哪些文件、占多少地方、按目录怎么分——
 * 只有在这里才看得完整。工作区的「资产库」是租户视角：管理员看到全租户，
 * 普通成员看到公司库加自己的个人库，两种东西混在一起。
 *
 * 这一页锁定在**个人库**：`library_kind=personal` 是写死的，不提供切换。
 * 三种视图（网格 / 列表 / 目录树）就是工作区那三个组件，因为「怎么浏览」
 * 不该因为「在哪个区域」而不同。
 */

import { useCallback, useEffect, useMemo, useState } from 'react';
import { App, Button, Segmented, Space, Typography } from 'antd';
import {
  AppstoreOutlined,
  BarsOutlined,
  FolderOutlined,
  ReloadOutlined,
  UploadOutlined,
} from '@ant-design/icons';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { assetsApi } from '@/api/assets';
import { categoriesApi } from '@/api/categories';
import { useTenantStore } from '@/stores/tenantStore';
import { PageHeader, Panel, StateBlock } from '@/components/ui';
import LibraryTree from '@/components/library/LibraryTree';
import { PersonalFileCard, PersonalFileRow } from './FileViews';
import type { Asset, Category } from '@/types';

/** 分类接口返回的是树，所以结点比 `Category` 多一层子节点。 */
interface CategoryNode extends Category {
  children?: CategoryNode[];
}
import { tokens } from '@/theme/tokens';
import { describeError, toError } from '@/utils/errors';

const { Text } = Typography;

type ViewMode = 'grid' | 'list' | 'tree';

/** 一页取多少个。个人库通常不大，大页码让「翻页」这件事少出现几次。 */
const PAGE_SIZE = 48;

/** 目录树要整棵树，所以最多取多少个窗口（每窗 200）。 */
const MAX_TREE_PAGES = 25;

/**
 * 分类接口返回的是树，页面要的是扁平表——`parent_id` 才是建树依据。
 */
function flattenCategories(input: unknown): Category[] {
  const out: Category[] = [];
  const walk = (nodes: unknown): void => {
    if (!Array.isArray(nodes)) return;
    for (const node of nodes) {
      if (node && typeof node === 'object') {
        out.push(node as Category);
        const children = (node as CategoryNode).children;
        if (children && children.length) walk(children);
      }
    }
  };
  walk(input);
  return out;
}

export default function ProfileFiles(): JSX.Element {
  const navigate = useNavigate();
  const { message } = App.useApp();
  const [searchParams] = useSearchParams();
  // 顶部栏的搜索框把关键词写进 URL，这里读它——和工作区一个做法。
  const keyword = searchParams.get('q') ?? '';

  const [view, setView] = useState<ViewMode>('grid');
  const [assets, setAssets] = useState<Asset[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<Error | null>(null);
  const [categories, setCategories] = useState<Category[]>([]);

  // The tree needs the whole set; loading it only when that view is chosen
  // keeps the grid cheap for a library that is large.
  const [treeAssets, setTreeAssets] = useState<Asset[] | null>(null);
  const [treeLoading, setTreeLoading] = useState(false);
  const [treeError, setTreeError] = useState<Error | null>(null);

  const load = useCallback(async (): Promise<void> => {
    setLoading(true);
    setError(null);
    try {
      // `library_kind` is fixed: this page is the personal library, always.
      // The backend also restricts a non-administrator to their own rows, so
      // this is the shape of the same rule, not a second one.
      const response = await assetsApi.list({
        library_kind: 'personal',
        keyword: keyword || undefined,
        page,
        page_size: PAGE_SIZE,
      });
      setAssets(response.items);
      setTotal(response.total);
    } catch (e: unknown) {
      // `String(e)` 会把一个非 Error 的抛出物变成 `[object Object]`，再被
      // `StateBlock` 当成消息原样吐给用户。`toError` 认得 axios 的形状。
      setError(toError(e, '加载文件失败'));
      setAssets([]);
      setTotal(0);
    } finally {
      setLoading(false);
    }
  }, [page, keyword]);

  useEffect(() => {
    void load();
  }, [load]);

  // 关键词变了就回到第一页：留在第 5 页的搜索结果通常什么也没有。
  useEffect(() => {
    setPage(1);
  }, [keyword]);

  useEffect(() => {
    let cancelled = false;
    void categoriesApi
      .tree()
      .then((tree) => {
        if (cancelled) return;
        // 个人库只装得下**本租户**的分类：跨租户的分类在这里是噪音，
        // 更糟的是它会把「别人的目录」画成我的目录。
        const tenantId = useTenantStore.getState().tenantId;
        const all = flattenCategories(tree);
        setCategories(tenantId ? all.filter((c) => !c.tenant_id || c.tenant_id === tenantId) : all);
      })
      .catch((e: unknown) => {
        // A missing category list only costs the tree its folder names; the
        // files are still there and still openable.
        if (!cancelled) message.error(describeError(e, '读取分类失败'));
      });
    return () => {
      cancelled = true;
    };
  }, [message]);

  const loadAllForTree = useCallback(async (): Promise<void> => {
    setTreeLoading(true);
    setTreeError(null);
    try {
      const collected: Asset[] = [];
      for (let nextPage = 1; nextPage <= MAX_TREE_PAGES; nextPage += 1) {
        const response = await assetsApi.list({
          library_kind: 'personal',
          keyword: keyword || undefined,
          page: nextPage,
          page_size: 200,
        });
        collected.push(...response.items);
        if (collected.length >= response.total) break;
      }
      setTreeAssets(collected);
    } catch (e: unknown) {
      // 同上：这里的结果也直接进了 `StateBlock`。
      setTreeError(toError(e, '加载目录失败'));
      setTreeAssets(null);
    } finally {
      setTreeLoading(false);
    }
  }, [keyword]);

  useEffect(() => {
    if (view !== 'tree') {
      setTreeAssets(null);
      return;
    }
    void loadAllForTree();
  }, [view, loadAllForTree]);

  const openAsset = useCallback(
    (id: string): void => {
      navigate(`/app/library/${id}`);
    },
    [navigate],
  );

  const pageCount = Math.max(1, Math.ceil(total / PAGE_SIZE));

  const body = useMemo(() => {
    if (view === 'tree') {
      if (treeError) {
        return (
          <StateBlock
            status="error"
            title="加载目录失败"
            error={treeError}
            errorFallback="无法加载完整列表"
            onRetry={() => void loadAllForTree()}
          />
        );
      }
      if (treeLoading || treeAssets === null) {
        return <StateBlock status="loading" rows={6} />;
      }
      if (treeAssets.length === 0) {
        return (
          <StateBlock
            status="empty"
            title="还没有个人文件"
            description="点右上角「上传文件」，或从 ComfyUI 节点推送，文件会先进入你的个人库。"
          />
        );
      }
      return (
        <LibraryTree
          categories={categories}
          assets={treeAssets}
          onOpen={openAsset}
          onLoadAll={() => void loadAllForTree()}
          loadingAll={treeLoading}
        />
      );
    }

    if (loading) return <StateBlock status="loading" rows={6} />;
    if (error) {
      return (
        <StateBlock
          status="error"
          title="加载个人文件失败"
          error={error}
          errorFallback="无法读取你的文件列表"
          onRetry={() => void load()}
        />
      );
    }
    if (assets.length === 0) {
      return (
        <StateBlock
          status="empty"
          title="还没有个人文件"
          description="点右上角「上传文件」，或从 ComfyUI 节点推送，文件会先进入你的个人库。"
        />
      );
    }
    if (view === 'list') {
      return (
        <div style={{ display: 'flex', flexDirection: 'column' }}>
          {assets.map((asset) => (
            <PersonalFileRow key={asset.id} asset={asset} onOpen={openAsset} />
          ))}
        </div>
      );
    }
    return (
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fill, minmax(160px, 1fr))',
          gap: tokens.space[3],
        }}
      >
        {assets.map((asset) => (
          <PersonalFileCard key={asset.id} asset={asset} onOpen={openAsset} />
        ))}
      </div>
    );
  }, [view, treeError, treeLoading, treeAssets, categories, openAsset, loading, error, assets, load, loadAllForTree]);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: tokens.space[4] }}>
      <PageHeader
        title="我的文件"
        subtitle={
          keyword
            ? `搜索「${keyword}」· 命中 ${total.toLocaleString()} 个 · 只在你的个人库里找`
            : `个人库里的全部文件 · 共 ${total.toLocaleString()} 个 · 只有你能看到`
        }
        extra={
          <Space>
            {/* 上传默认就落个人库（`library_kind` 缺省是 `personal`），所以这里
                只需要一个入口，不必再做一遍「选哪个库」的判断。 */}
            <Button
              type="primary"
              icon={<UploadOutlined />}
              onClick={() => navigate('/app/import')}
            >
              上传文件
            </Button>
            <Segmented<ViewMode>
              value={view}
              onChange={(value) => setView(value)}
              options={[
                { value: 'grid', label: '网格', icon: <AppstoreOutlined /> },
                { value: 'list', label: '列表', icon: <BarsOutlined /> },
                { value: 'tree', label: '目录', icon: <FolderOutlined /> },
              ]}
            />
            <Button
              icon={<ReloadOutlined />}
              loading={loading || treeLoading}
              onClick={() => {
                void load();
                if (view === 'tree') void loadAllForTree();
              }}
            >
              刷新
            </Button>
          </Space>
        }
      />

      <Panel flush style={{ padding: tokens.space[4] }}>
        {body}
      </Panel>

      {view !== 'tree' && pageCount > 1 ? (
        <Space>
          <Button size="small" disabled={page <= 1 || loading} onClick={() => setPage(page - 1)}>
            上一页
          </Button>
          <Text style={{ color: tokens.color.textMuted, fontSize: tokens.fontSize.sm }}>
            第 {page} / {pageCount} 页
          </Text>
          <Button
            size="small"
            disabled={page >= pageCount || loading}
            onClick={() => setPage(page + 1)}
          >
            下一页
          </Button>
        </Space>
      ) : null}
    </div>
  );
}