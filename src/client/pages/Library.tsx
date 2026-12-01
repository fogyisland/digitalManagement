import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  App,
  Button,
  Pagination,
  Segmented,
  Space,
  Typography,
} from 'antd';
import {
  ApartmentOutlined,
  AppstoreOutlined,
  BarsOutlined,
  DeleteOutlined,
  UndoOutlined,
} from '@ant-design/icons';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { apiClient } from '@/api/client';
import { assetsApi } from '@/api/assets';
import { useApi } from '@/api/hooks';
import LibraryCard from '@/components/library/LibraryCard';
import LibraryFilters, {
  type LibraryFiltersHandlers,
  type LibraryFiltersState,
} from '@/components/library/LibraryFilters';
import LibraryRow from '@/components/library/LibraryRow';
import LibraryTree from '@/components/library/LibraryTree';
import { Hint, PageHeader, Panel, StateBlock } from '@/components/ui';
import { useRoleWrite } from '@/hooks/useRoleWrite';
import type {
  Asset,
  AssetType,
  Category,
  PageResponse,
} from '@/types';
import { assetPreviewUrl } from '@/utils/assetUrls';
import { describeError, toError } from '@/utils/errors';
import { clampPage } from '@/utils/pagination';
import { tokens } from '@/theme/tokens';

const { Text } = Typography;

type ViewMode = 'grid' | 'list' | 'tree';

interface CategoryNode extends Category {
  children?: CategoryNode[];
}

/**
 * Flatten a possibly-nested category tree into a select-friendly list.
 * Backend currently returns a flat array (no `tree` route exists), but we
 * walk defensively so the filter still works when that changes.
 */
function flattenCategories(input: unknown): Category[] {
  const out: Category[] = [];
  const walk = (nodes: unknown) => {
    if (!Array.isArray(nodes)) return;
    for (const n of nodes) {
      if (n && typeof n === 'object') {
        out.push(n as Category);
        const children = (n as CategoryNode).children;
        if (children && children.length) walk(children);
      }
    }
  };
  walk(input);
  return out;
}

// Filter option lists (ASSET_TYPE_FILTERS, SOURCE_TOOL_OPTIONS) and the
// `<LibraryFilters>` JSX live in `frontend/src/components/library/LibraryFilters.tsx`
// to keep this page under the CLAUDE.md 500-LOC cap.

function buildQuery(params: {
  q?: string;
  assetType?: AssetType;
  categoryId?: string;
  sourceTool?: string;
  libraryKind?: 'personal' | 'company';
  page: number;
  pageSize: number;
  /** The recycle bin — the one view where deleted assets show up. */
  trash?: boolean;
}): string {
  const search = new URLSearchParams();
  if (params.q) search.set('q', params.q);
  if (params.assetType) search.set('asset_type', params.assetType);
  if (params.categoryId) search.set('category_id', params.categoryId);
  if (params.sourceTool) search.set('source_tool', params.sourceTool);
  if (params.libraryKind) search.set('library_kind', params.libraryKind);
  // The recycle bin is the *only* place soft-deleted assets show up:
  // `status=deleted` filters them in, while the default view hides them.
  // `include_deleted=true` would mix both views together.
  if (params.trash) search.set('status', 'deleted');
  search.set('page', String(params.page));
  search.set('page_size', String(params.pageSize));
  return `/assets?${search.toString()}`;
}

// `LibraryCard` and `LibraryRow` (plus their `statusBadgeColor`,
// `statusLabel` helpers) live in
// `frontend/src/components/library/{LibraryCard,LibraryRow}.tsx` to keep
// this page under the CLAUDE.md 500-LOC cap. Preview URLs come from the
// shared `@/utils/assetUrls` helper, not from a local copy.

export default function Library(): JSX.Element {
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const { modal, message } = App.useApp();

  /**
   * What this account may do here.
   *
   * The backend refuses the request either way — `role-gate.js` asks the
   * same question — but a button that is greyed out with a reason beats a
   * button that fails after the click.
   *
   * The trash is the administrator's: moving an asset into it, restoring one
   * and emptying it are all admin work, and an editor never touches it.
   */
  // Role and tenant together: a superadmin viewing "全部租户" has the role
  // but no destination for a write, and a viewer has neither.
  const { canWrite, canDelete } = useRoleWrite();

  /**
   * The keyword lives in the URL, so the global header search and the
   * filter bar agree on one source of truth. It used to be a separate
   * state initialised from the URL — which meant the header search did
   * nothing while the user was already sitting on this page, because the
   * component never remounted to pick the new query up.
   */
  const appliedQ = searchParams.get('q') ?? '';
  const appliedLibraryKindParam = searchParams.get('library_kind');
  const appliedLibraryKind: 'personal' | 'company' | undefined =
    appliedLibraryKindParam === 'personal' || appliedLibraryKindParam === 'company'
      ? appliedLibraryKindParam
      : undefined;

  const [keywordInput, setKeywordInput] = useState<string>(appliedQ);
  const [assetType, setAssetType] = useState<AssetType | undefined>(undefined);
  const [categoryId, setCategoryId] = useState<string | undefined>(undefined);
  const [sourceTool, setSourceTool] = useState<string | undefined>(undefined);
  const [view, setView] = useState<ViewMode>('grid');
  /**
   * The full result set, fetched on demand for the tree view.
   *
   * A tree groups the *whole* library; grouping one page of 24 would show a
   * different shape on every page. The page therefore loads every matching
   * asset (in windows of 200) before it can draw the tree.
   */
  const [treeAssets, setTreeAssets] = useState<Asset[] | null>(null);
  const [treeLoading, setTreeLoading] = useState(false);
  const [treeError, setTreeError] = useState<Error | undefined>();
  const [trash, setTrash] = useState<boolean>(false);
  const [page, setPage] = useState<number>(1);
  const [pageSize, setPageSize] = useState<number>(24);
  const [selected, setSelected] = useState<Set<string>>(new Set());

  // Keep the visible input in step with the applied keyword — this is what
  // makes the header search update the box as well as the result set.
  useEffect(() => {
    setKeywordInput(appliedQ);
  }, [appliedQ]);

  // A keyword can arrive from the global header while this page is already
  // open on page N. The library's own search box resets the page, but a URL
  // change that bypasses it must do the same — otherwise the new query is
  // fetched at the old page and silently shows "page N of the new results".
  useEffect(() => {
    setPage(1);
  }, [appliedQ]);

  const categoriesState = useApi<Category[] | CategoryNode[]>(
    '/categories',
  );
  const categories = useMemo(
    () => flattenCategories(categoriesState.data),
    [categoriesState.data],
  );

  const assetsState = useApi<PageResponse<Asset>>(
    buildQuery({
      q: appliedQ,
      assetType,
      categoryId,
      sourceTool,
      libraryKind: appliedLibraryKind,
      page,
      pageSize,
      trash,
    }),
  );

  // Reset selection whenever the result set changes underneath us.
  useEffect(() => {
    setSelected(new Set());
  }, [assetsState.data]);

  /**
   * Fetch every asset matching the current filters, 200 at a time, and merge
   * the windows into one list. Only the tree view needs this.
   */
  const loadAllForTree = useCallback(async (): Promise<void> => {
    setTreeLoading(true);
    setTreeError(undefined);
    try {
      const collected: Asset[] = [];
      let nextPage = 1;
      // A hard ceiling: a library with tens of thousands of rows would make
      // the tree unreadable anyway, and the paginated views still reach them.
      const MAX_PAGES = 25;
      for (; nextPage <= MAX_PAGES; nextPage += 1) {
        const response = await assetsApi.list({
          keyword: appliedQ || undefined,
          asset_type: assetType,
          category_id: categoryId,
          source_tool: sourceTool,
          library_kind: appliedLibraryKind,
          status: trash ? 'deleted' : undefined,
          page: nextPage,
          page_size: 200,
        });
        collected.push(...response.items);
        if (collected.length >= response.total) break;
      }
      setTreeAssets(collected);
    } catch (e: unknown) {
      setTreeError(toError(e, '加载树状目录失败'));
      setTreeAssets(null);
    } finally {
      setTreeLoading(false);
    }
  }, [appliedQ, assetType, categoryId, sourceTool, appliedLibraryKind, trash]);

  // Entering the tree view loads the full set; changing a filter starts over.
  useEffect(() => {
    if (view !== 'tree') {
      setTreeAssets(null);
      return;
    }
    void loadAllForTree();
  }, [view, loadAllForTree]);

  const onSearch = (value: string) => {
    const trimmed = value.trim();
    setKeywordInput(trimmed);
    setPage(1);
    const next = new URLSearchParams(searchParams);
    if (trimmed) next.set('q', trimmed);
    else next.delete('q');
    setSearchParams(next, { replace: true });
  };

  const onFilterChange = (): void => {
    setPage(1);
  };

  const onToggle = (id: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const onOpen = (id: string) => {
    navigate(`/app/library/${id}`);
  };

  const onDownload = async (asset: Asset) => {
    try {
      const r = await apiClient.post<{ download_url?: string }>(
        `/assets/${asset.id}/download`,
      );
      const url = r.data?.download_url;
      if (url) {
        window.open(url, '_blank', 'noopener');
      } else {
        const fallback = assetPreviewUrl(asset);
        if (fallback) window.open(fallback, '_blank', 'noopener');
      }
    } catch (e: unknown) {
      message.error(describeError(e, '下载失败'));
    }
  };

  const performDelete = async (ids: string[]) => {
    if (ids.length === 0) return;
    // The backend has no `/assets/batch` route, so the delete goes out one
    // asset at a time. `Promise.allSettled` tolerates partial failures so a
    // single bad id does not abort the rest.
    //
    // `permanent` is left off: the backend soft-deletes by default, which
    // moves the asset to the recycle bin and keeps the file on disk.
    const results = await Promise.allSettled(
      ids.map((id) => assetsApi.remove(id)),
    );
    const ok = results.filter((r) => r.status === 'fulfilled').length;
    const failed = ids.length - ok;
    if (ok > 0) message.success(`已移入回收站 ${ok} 项`);
    if (failed > 0) message.warning(`${failed} 项删除失败`);
    await assetsState.reload();
  };

  /**
   * Bring assets back out of the recycle bin.
   *
   * One asset at a time, like the delete above — the backend has no batch
   * route. `Promise.allSettled` so a single refusal does not abort the rest,
   * and the count is reported either way.
   *
   * When there is only one asset, the *reason* is reported instead of the
   * count: "1 项恢复失败" tells a reader who restored one asset nothing at
   * all about why it failed.
   */
  const performRestore = async (ids: string[]) => {
    if (ids.length === 0) return;
    const results = await Promise.allSettled(
      ids.map((id) => assetsApi.restore(id)),
    );
    const ok = results.filter((r) => r.status === 'fulfilled').length;
    const failed = ids.length - ok;
    if (ok > 0) message.success(`已恢复 ${ok} 项`);
    if (failed > 0) {
      if (ids.length === 1) {
        const reason = results.find((r) => r.status === 'rejected');
        message.error(
          describeError(
            reason && reason.status === 'rejected' ? reason.reason : undefined,
            '恢复失败',
          ),
        );
      } else {
        message.warning(`${failed} 项恢复失败`);
      }
    }
    await assetsState.reload();
  };

  /**
   * Erase an asset for good.
   *
   * Only the recycle bin offers this. Outside the bin the asset can still be
   * moved there, so erasing it would throw away exactly what the bin exists
   * to keep. The file goes with it — this is the one delete that is not
   * reversible.
   */
  const performPurge = async (ids: string[]) => {
    if (ids.length === 0) return;
    const results = await Promise.allSettled(
      ids.map((id) => assetsApi.remove(id, true)),
    );
    const ok = results.filter((r) => r.status === 'fulfilled').length;
    const failed = ids.length - ok;
    if (ok > 0) message.success(`已彻底删除 ${ok} 项`);
    if (failed > 0) {
      if (ids.length === 1) {
        const reason = results.find((r) => r.status === 'rejected');
        message.error(
          describeError(
            reason && reason.status === 'rejected' ? reason.reason : undefined,
            '彻底删除失败',
          ),
        );
      } else {
        message.warning(`${failed} 项彻底删除失败`);
      }
    }
    await assetsState.reload();
  };

  const onPurgeOne = (asset: Asset) => {
    modal.confirm({
      title: '彻底删除该资产？',
      content: (
        <span>
          <Text>「{asset.title || asset.original_name}」将被永久删除。</Text>
          <div style={{ marginTop: 6, color: tokens.color.textMuted }}>
            文件会从磁盘上删除，这一步无法恢复。
          </div>
        </span>
      ),
      okText: '彻底删除',
      cancelText: '取消',
      okButtonProps: { danger: true },
      onOk: () => performPurge([asset.id]),
    });
  };

  const onPurgeSelected = () => {
    if (selected.size === 0) return;
    modal.confirm({
      title: `彻底删除 ${selected.size} 项资产？`,
      content: '所选资产将被永久删除，文件会从磁盘上删除，这一步无法恢复。',
      okText: '全部彻底删除',
      cancelText: '取消',
      okButtonProps: { danger: true },
      onOk: () => performPurge(Array.from(selected)),
    });
  };

  const onRestoreOne = (asset: Asset) => {
    modal.confirm({
      title: '恢复该资产？',
      content: (
        <span>
          <Text>「{asset.title || asset.original_name}」将回到资产库。</Text>
          <div style={{ marginTop: 6, color: tokens.color.textMuted }}>
            文件本来就没有被删除，恢复只是把状态改回来。
          </div>
        </span>
      ),
      okText: '恢复',
      cancelText: '取消',
      onOk: () => performRestore([asset.id]),
    });
  };

  const onRestoreSelected = () => {
    if (selected.size === 0) return;
    modal.confirm({
      title: `恢复 ${selected.size} 项资产？`,
      content: '所选资产将回到资产库。',
      okText: '全部恢复',
      cancelText: '取消',
      onOk: () => performRestore(Array.from(selected)),
    });
  };

  const onDeleteOne = (asset: Asset) => {
    modal.confirm({
      title: '删除该资产？',
      content: (
        <span>
          <Text>「{asset.title}」将移入回收站。</Text>
          <div style={{ marginTop: 6, color: tokens.color.textMuted }}>
            文件仍然保留，可随时从回收站恢复。
          </div>
        </span>
      ),
      okText: '移入回收站',
      cancelText: '取消',
      okButtonProps: { danger: true },
      onOk: () => performDelete([asset.id]),
    });
  };

  const onDeleteSelected = () => {
    if (selected.size === 0) return;
    modal.confirm({
      title: `批量删除 ${selected.size} 项资产？`,
      content: '所选资产将移入回收站，文件仍然保留，可随时从回收站恢复。',
      okText: '全部移入回收站',
      cancelText: '取消',
      okButtonProps: { danger: true },
      onOk: () => performDelete(Array.from(selected)),
    });
  };

  const onReset = () => {
    setKeywordInput('');
    setAssetType(undefined);
    setCategoryId(undefined);
    setSourceTool(undefined);
    setPage(1);
    const next = new URLSearchParams(searchParams);
    next.delete('q');
    next.delete('library_kind');
    setSearchParams(next, { replace: true });
  };

  // Bundle filter state + handlers for `<LibraryFilters>` (extracted from
  // this page to keep the file under the CLAUDE.md 500-LOC cap).
  const filterState: LibraryFiltersState = {
    keywordInput,
    assetType,
    categoryId,
    sourceTool,
    libraryKind: appliedLibraryKind,
  };

  const filterHandlers: LibraryFiltersHandlers = {
    onKeywordInputChange: (v) => setKeywordInput(v),
    onSearch: (v) => onSearch(v),
    onAssetTypeChange: (v) => {
      setAssetType(v);
      onFilterChange();
    },
    onCategoryIdChange: (v) => {
      setCategoryId(v);
      onFilterChange();
    },
    onSourceToolChange: (v) => {
      setSourceTool(v);
      onFilterChange();
    },
    onLibraryKindChange: (v) => {
      const next = new URLSearchParams(searchParams);
      if (v) next.set('library_kind', v);
      else next.delete('library_kind');
      setSearchParams(next, { replace: true });
      onFilterChange();
    },
    onReset: () => onReset(),
  };

  const total = assetsState.data?.total ?? 0;
  const items = assetsState.data?.items ?? [];

  // Deleting or purging the last row of a page must not strand the reader on
  // an empty page. `clampPage` pulls an out-of-range page back to the last one
  // that can still hold rows.
  useEffect(() => {
    const settled = clampPage(page, total, pageSize);
    if (settled !== page) setPage(settled);
  }, [page, total, pageSize]);

  // Hover affordance for cards: reveal the action bar without forcing every
  // card to carry a permanent focus ring.
  const gridStyle: React.CSSProperties = {
    display: 'grid',
    gridTemplateColumns: 'repeat(auto-fill, minmax(220px, 1fr))',
    gap: tokens.space[4],
  };

  /**
   * Exactly one of the three result states is rendered. Before, the empty
   * state and the error banner could appear together, so a failed request
   * read as "no results" with a red strip under it.
   */
  const resultStatus: 'loading' | 'empty' | 'error' | 'ready' =
    assetsState.error
      ? 'error'
      : assetsState.loading && !assetsState.data
        ? 'loading'
        : items.length === 0
          ? 'empty'
          : 'ready';

  return (
    <div className="library-root" style={{ display: 'flex', flexDirection: 'column', gap: tokens.space[5] }}>
      <PageHeader
        title="资产库"
        subtitle={
          <>
            共 {total.toLocaleString()} 项{trash ? '（回收站）' : '资产'}
            {selected.size > 0 && (
              <span style={{ color: tokens.color.accent, marginLeft: 8 }}>
                · 已选 {selected.size}
              </span>
            )}
          </>
        }
        extra={
          <Space size="middle" wrap>
            {/* The recycle bin. The delete dialog promises "可随时从回收站恢复",
                so the path has to exist — otherwise the promise is a lie. */}
            <Segmented
              value={trash ? 'trash' : 'active'}
              onChange={(v) => {
                setTrash(v === 'trash');
                setPage(1);
                setSelected(new Set());
              }}
              options={[
                { value: 'active', label: '活跃' },
                { value: 'trash', label: '回收站' },
              ]}
            />
            {selected.size > 0 && (
              <Space size="small" wrap>
                {/* Both bulk actions are the administrator's. Outside the bin
                    the button moves the assets to the trash; inside it, it
                    brings them back. */}
                <Hint title={canDelete ? null : '回收站由租户管理员操作'}>
                  <Button
                    danger={!trash}
                    icon={trash ? <UndoOutlined /> : <DeleteOutlined />}
                    disabled={!canDelete}
                    onClick={trash ? onRestoreSelected : onDeleteSelected}
                  >
                    {trash ? `恢复选中 (${selected.size})` : `删除选中 (${selected.size})`}
                  </Button>
                </Hint>
                {/* In the recycle bin, erasing for good is the other half of
                    restoring — a trash that can only be emptied by leaving
                    the app is a trash nobody can empty. */}
                {trash && (
                  <Hint title={canDelete ? null : '彻底删除需要租户管理员权限'}>
                    <Button
                      danger
                      icon={<DeleteOutlined />}
                      disabled={!canDelete}
                      onClick={onPurgeSelected}
                    >
                      彻底删除选中 ({selected.size})
                    </Button>
                  </Hint>
                )}
              </Space>
            )}
            <Segmented
              value={view}
              onChange={(v) => setView(v as ViewMode)}
              options={[
                { value: 'grid', label: '网格', icon: <AppstoreOutlined /> },
                { value: 'list', label: '列表', icon: <BarsOutlined /> },
                { value: 'tree', label: '树状', icon: <ApartmentOutlined /> },
              ]}
            />
          </Space>
        }
      />

      {/* The recycle bin's whole vocabulary is admin work. An account that
          cannot delete finds an empty action area here, so the page says why
          rather than letting it read as a page that failed to load. */}
      {trash && !canDelete && (
        <Text type="secondary" style={{ fontSize: tokens.fontSize.sm }}>
          回收站由租户管理员操作：恢复与彻底删除都需要管理员权限，你可以查看这里的资产。
        </Text>
      )}

      <LibraryFilters
        state={filterState}
        handlers={filterHandlers}
        categories={categories}
        categoriesLoading={categoriesState.loading}
        categoriesError={categoriesState.error}
        onCategoriesRetry={() => void categoriesState.reload()}
      />

      <section className="dam-results" data-busy={assetsState.loading && !!assetsState.data}>
        {resultStatus === 'loading' && (
          <StateBlock status="loading" rows={view === 'grid' ? 6 : 4} />
        )}

        {resultStatus === 'error' && (
          <StateBlock
            status="error"
            title="资产列表加载失败"
            error={assetsState.error}
            errorFallback="无法加载资产列表"
            onRetry={() => void assetsState.reload()}
          />
        )}

        {resultStatus === 'empty' && (
          <Panel>
            <StateBlock
              status="empty"
              title={trash ? '回收站是空的' : '没有匹配的资产'}
              description={
                trash
                  ? '删除的资产会先落在这里，文件不会被删掉。'
                  : '调整筛选条件或清空搜索关键字后再试。'
              }
              action={
                trash ? (
                  <Button onClick={() => setTrash(false)}>回到资产库</Button>
                ) : (
                  <Button onClick={onReset}>重置筛选</Button>
                )
              }
            />
          </Panel>
        )}
        {resultStatus === 'ready' && view === 'tree' && (
          <>
            {treeError ? (
              <StateBlock
                status="error"
                title="树状目录加载失败"
                error={treeError}
                errorFallback="无法加载完整列表"
                onRetry={() => void loadAllForTree()}
              />
            ) : (
              <LibraryTree
                categories={categories}
                assets={treeAssets ?? []}
                onOpen={onOpen}
                onLoadAll={() => void loadAllForTree()}
                loadingAll={treeLoading}
              />
            )}
          </>
        )}

        {resultStatus === 'ready' && view === 'grid' ? (
            <div style={gridStyle}>
              {items.map((asset) => (
                <LibraryCard
                  key={asset.id}
                  asset={asset}
                  isSelected={selected.has(asset.id)}
                  canWrite={canWrite}
                  canDelete={canDelete}
                  onToggle={onToggle}
                  onOpen={onOpen}
                  onDownload={onDownload}
                  onDelete={onDeleteOne}
                  onRestore={trash ? onRestoreOne : undefined}
                  onPurge={trash ? onPurgeOne : undefined}
                />
              ))}
            </div>
          ) : null}

        {resultStatus === 'ready' && view === 'list' && (
          <Space direction="vertical" size="small" style={{ width: '100%' }}>
            {items.map((asset) => (
              <LibraryRow
                key={asset.id}
                asset={asset}
                isSelected={selected.has(asset.id)}
                canWrite={canWrite}
                canDelete={canDelete}
                onToggle={onToggle}
                onOpen={onOpen}
                onDownload={onDownload}
                onDelete={onDeleteOne}
                onRestore={trash ? onRestoreOne : undefined}
                onPurge={trash ? onPurgeOne : undefined}
              />
            ))}
          </Space>
        )}

        {/* The tree shows the whole set, so paging it would be misleading. */}
        {view !== 'tree' && total > 0 && resultStatus !== 'error' && (
          <div
            style={{
              marginTop: tokens.space[5],
              display: 'flex',
              justifyContent: 'flex-end',
            }}
          >
            <Pagination
              current={page}
              pageSize={pageSize}
              total={total}
              showSizeChanger
              showTotal={(t) => `共 ${t} 项`}
              pageSizeOptions={[12, 24, 48, 96]}
              onChange={(p, ps) => {
                setPage(p);
                setPageSize(ps);
              }}
            />
          </div>
        )}
      </section>
    </div>
  );
}
