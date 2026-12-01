import { Button, Input, Select, Space } from 'antd';
import { SearchOutlined } from '@ant-design/icons';
import type { AssetType, Category } from '@/types';
import { Panel, StateBlock } from '@/components/ui';
import { tokens } from '@/theme/tokens';

const ASSET_TYPE_FILTERS: { value: AssetType; label: string }[] = [
  { value: 'image', label: '图片' },
  { value: 'video', label: '影片' },
  { value: 'audio', label: '音频' },
  { value: 'other', label: '其他' },
];

// `/api/v1/assets/source-tools` does not exist in this milestone; the
// reasonable hardcoded set covers every value `processUpload` writes.
const SOURCE_TOOL_OPTIONS = [
  { value: 'comfyui', label: 'ComfyUI' },
  { value: 'manual', label: '手动上传' },
  { value: 'admin', label: '管理后台' },
];

const LIBRARY_KIND_OPTIONS: { value: 'personal' | 'company'; label: string }[] = [
  { value: 'personal', label: '个人库' },
  { value: 'company', label: '公司资产库' },
];

export interface LibraryFiltersState {
  keywordInput: string;
  assetType: AssetType | undefined;
  categoryId: string | undefined;
  sourceTool: string | undefined;
  libraryKind: 'personal' | 'company' | undefined;
}

export interface LibraryFiltersHandlers {
  onKeywordInputChange: (v: string) => void;
  onSearch: (v: string) => void;
  onAssetTypeChange: (v: AssetType | undefined) => void;
  onCategoryIdChange: (v: string | undefined) => void;
  onSourceToolChange: (v: string | undefined) => void;
  onLibraryKindChange: (v: 'personal' | 'company' | undefined) => void;
  onReset: () => void;
}

export interface LibraryFiltersProps {
  state: LibraryFiltersState;
  handlers: LibraryFiltersHandlers;
  categories: Category[];
  categoriesLoading: boolean;
  /**
   * The categories request failed.
   *
   * It used to be dropped: the list is empty either way, so a failed
   * `GET /categories` rendered as a dropdown with no options — the same
   * picture as "this tenant has no categories yet". The reader could not
   * tell the two apart, and had no way to try again.
   */
  categoriesError?: Error;
  /** Retries the categories request. */
  onCategoriesRetry?: () => void;
}

/**
 * Pure presentational filter surface for the Library page. The parent owns
 * all state and URL-syncing; this component just renders the inputs and
 * forwards user intent via the handlers object.
 */
export default function LibraryFilters({
  state,
  handlers,
  categories,
  categoriesLoading,
  categoriesError,
  onCategoriesRetry,
}: LibraryFiltersProps): JSX.Element {
  return (
    <Panel>
      <Space
        size={[tokens.space[3], tokens.space[3]]}
        wrap
        style={{ width: '100%' }}
      >
        <Input.Search
          allowClear
          aria-label="按标题、文件名、描述搜索资产"
          placeholder="按标题、文件名、描述搜索"
          value={state.keywordInput}
          onChange={(e) => handlers.onKeywordInputChange(e.target.value)}
          onSearch={(v) => handlers.onSearch(v)}
          enterButton={<SearchOutlined />}
          style={{ width: 280 }}
        />
        <Select
          placeholder="类型"
          aria-label="按资产类型筛选"
          allowClear
          value={state.assetType}
          onChange={(v: AssetType | undefined) => handlers.onAssetTypeChange(v)}
          style={{ width: 130 }}
          options={ASSET_TYPE_FILTERS}
        />
        <Select
          placeholder="分类"
          aria-label="按分类筛选"
          allowClear
          showSearch
          value={state.categoryId}
          onChange={(v: string | undefined) => handlers.onCategoryIdChange(v)}
          optionFilterProp="label"
          style={{ width: 180 }}
          loading={categoriesLoading}
          options={categories.map((c) => ({ value: c.id, label: c.name }))}
        />
        <Select
          placeholder="来源"
          aria-label="按来源工具筛选"
          allowClear
          value={state.sourceTool}
          onChange={(v: string | undefined) => handlers.onSourceToolChange(v)}
          style={{ width: 150 }}
          options={SOURCE_TOOL_OPTIONS}
        />
        <Select
          placeholder="个人库 / 公司库"
          aria-label="按所属库筛选"
          allowClear
          value={state.libraryKind}
          onChange={(v: 'personal' | 'company' | undefined) => handlers.onLibraryKindChange(v)}
          style={{ width: 160 }}
          options={LIBRARY_KIND_OPTIONS}
        />
        <Button onClick={handlers.onReset}>重置</Button>
      </Space>

      {/*
        The categories failed to load. Without this the dropdown above is
        simply empty, and "the request failed" is indistinguishable from
        "there are no categories".
      */}
      {categoriesError ? (
        <div style={{ marginTop: tokens.space[3] }}>
          <StateBlock
            status="error"
            title="分类加载失败"
            error={categoriesError}
            errorFallback="无法加载分类列表"
            bare
            onRetry={onCategoriesRetry}
          />
        </div>
      ) : null}
    </Panel>
  );
}
