import { useMemo, useState } from 'react';
import {
  App,
  Button,
  Descriptions,
  Form,
  Input,
  Modal,
  Select,
  Space,
} from 'antd';
import {
  ArrowLeftOutlined,
  CopyOutlined,
  EditOutlined,
  FileSearchOutlined,
  FileTextOutlined,
  LinkOutlined,
} from '@ant-design/icons';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { apiClient } from '@/api/client';
import { assetsApi, downloadAssetWorkflow } from '@/api/assets';
import { useApi } from '@/api/hooks';
import {
  FormModal,
  PageHeader,
  Panel,
  StateBlock,
  resolveDataStatus,
} from '@/components/ui';
import AssetSidebar from '@/components/asset/AssetSidebar';
import type { Asset, AssetManifest, Category, Tag } from '@/types';
import { useRoleWrite } from '@/hooks/useRoleWrite';
import { tokens } from '@/theme/tokens';
import { assetOriginalUrl, assetPreviewUrl } from '@/utils/assetUrls';
import { describeError } from '@/utils/errors';
import { formatDate, formatDuration } from '@/utils/format';
import { safeParseJson } from '@/utils/parseMetadata';

/**
 * The metadata text, as the payload the backend stores.
 *
 * ## Why it is not always JSON
 *
 * `metadata_json` is a **text** column. It holds whatever the caller sent,
 * and the reader of the asset parses it when they want a structure. So a
 * payload that is not valid JSON is not an error — it is text that does not
 * parse, and text is what that column holds.
 *
 * The server's `metadataText` keeps it either way: valid JSON is stored as
 * the text exactly as it arrived (byte for byte — re-serializing it would
 * only change the formatting and lose the key order the producer chose),
 * and invalid JSON is stored as the text exactly as it arrived too.
 *
 * The editor mirrors that: text that parses goes as an object, text that
 * does not goes as the string itself. Either way the round trip preserves
 * what the reader typed — which is the whole point of editing the text
 * rather than a re-serialised structure.
 *
 * @param {string} text the text as the reader typed it
 * @returns {unknown} the payload the backend takes
 */
function parseMetadataPayload(text: string): unknown {
  const trimmed = text.trim();
  // An empty box is not a payload — it is the absence of one. The backend
  // answers `null` for that, and `COALESCE` then keeps what is stored.
  if (!trimmed) return null;
  const parsed = safeParseJson(trimmed);
  // A text that parses is sent as the structure it is — that is what the
  // other doors send, and it keeps the round trip honest for a JSON
  // payload. A text that does not parse is sent as itself, so the server
  // keeps it verbatim instead of dropping the reader's data.
  return parsed.ok ? parsed.value : text;
}

/**
 * AssetDetail — single asset page (Task 13).
 *
 * Two-column layout:
 *   left  → image / video preview against the dark panel
 *   right → status/facts, description, category, tag chips and a mono-font
 *           metadata block (ComfyUI fields) — see `components/asset/
 *           AssetSidebar`, which was split out to keep this page under
 *           the repo's 500-line cap.
 *
 * Action bar carries Edit, Copy URL, and — when a job_id is present — a
 * deep-link to the Jobs page filtered by that job id.
 *
 * Bug fix (Task 13): the previous implementation called
 * `assetsApi.get(Number(id))` against a legacy client that expected a
 * numeric id and an API whose PK was an integer; the backend now uses
 * nanoid strings, so the call became `WHERE id = NaN` and every card
 * click 404'd. We now drive the load via `useApi<Asset>('/assets/:id')`
 * (path relative to the apiClient baseURL `/api/v1`), with `null` when
 * no id is present, and never cast through `Number()`.
 *
 * Result states: exactly one of loading / error / empty / ready is rendered,
 * resolved by `resolveDataStatus`. The page used to test `loading` before
 * `error`, so a failed request (which left `loading` set) showed the
 * skeleton forever — the error text and its retry button were unreachable.
 */

/**
 * The fields the edit dialog is allowed to touch.
 *
 * They are exactly the ones `PUT /assets/:id` honours — the backend
 * destructures the request body, and these are the names it reads. The
 * edit form has to reach all of them: a reader who opens an asset and
 * wants to file it under a category needs a box to say so in.
 *
 * `status` is deliberately not here. It is the ingestion state machine's
 * field — `ready` / `processing` / `failed` are what the pipeline produces,
 * not something a person sets.
 */
interface EditFormValues {
  title: string;
  description?: string;
  category_id?: string | null;
  tag_names?: string[];
  // The metadata as the reader sees it: **text**. The column holds the
  // producer's own text, and the sidebar reads it back by parsing it — so
  // the editor edits the same text, not a re-serialised version of it.
  // A payload that is not JSON is kept as it arrived, which is why the
  // field is not a JSON editor that refuses to open.
  metadata_text?: string;
}

export default function AssetDetail(): JSX.Element {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const { message } = App.useApp();
  // Both gates, not just the role: a platform administrator must also have
  // picked a tenant before a write has somewhere to land.
  const { canWrite, canDelete } = useRoleWrite();
  const [editOpen, setEditOpen] = useState<boolean>(false);
  const [downloading, setDownloading] = useState<boolean>(false);
  const [downloadingWorkflow, setDownloadingWorkflow] = useState<boolean>(false);
  const [manifestOpen, setManifestOpen] = useState<boolean>(false);
  const [manifestLoading, setManifestLoading] = useState<boolean>(false);
  const [manifest, setManifest] = useState<AssetManifest | null>(null);
  // The raw throwable is kept so `StateBlock` can render the backend's own
  // wording through `describeError`; the toast below uses the same helper.
  const [manifestError, setManifestError] = useState<unknown>(null);
  const [form] = Form.useForm<EditFormValues>();

  // Path is null until the router hands us an id — useApi treats null
  // as "skip the request" so this also covers the initial render race.
  const detailPath = id ? `/assets/${id}` : null;
  const detailState = useApi<Asset>(detailPath);

  const asset: Asset | null = detailState.data ?? null;
  const isVideo: boolean = asset?.asset_type === 'video';
  const isAudio: boolean = asset?.asset_type === 'audio';
  const heroUrl: string | null = useMemo(
    () => (asset ? assetPreviewUrl(asset) : null),
    [asset],
  );

  /**
   * The asset row only carries `category_id`; the readable name lives in
   * the categories endpoint. A failure there is not fatal — the raw id is
   * shown instead, so the panel never blocks on a second request — but the
   * failure is handed to the sidebar so the reader knows the id is a
   * stand-in and can try again.
   */
  const categoriesState = useApi<Category[]>('/categories');
  const categoryName: string | null = useMemo(() => {
    if (!asset?.category_id) return null;
    const hit = categoriesState.data?.find((c) => c.id === asset.category_id);
    return hit?.name ?? asset.category_id;
  }, [asset?.category_id, categoriesState.data]);

  /**
   * The tag vocabulary — the names the edit dialog offers.
   *
   * The backend's `replaceTags` matches on **names**, not ids: the tag
   * names in the payload are looked up in the tenant and the ones that
   * match are bound. So the names are what the dialog has to send.
   */
  const tagsState = useApi<Tag[]>('/tags');
  const tagOptions = useMemo(
    () => (tagsState.data ?? []).map((t) => ({ value: t.name, label: t.name })),
    [tagsState.data],
  );

  /** The category options — the categories of this tenant. */
  const categoryOptions = useMemo(
    () => (categoriesState.data ?? []).map((c) => ({ value: c.id, label: c.name })),
    [categoriesState.data],
  );

  const onCopy = async (text: string, label: string): Promise<void> => {
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      message.success(`${label}已复制`);
    } catch (e: unknown) {
      message.error(describeError(e, '剪贴板不可用'));
    }
  };

  const onCopyUrl = (): void => {
    void onCopy(window.location.href, '页面地址');
  };

  const onDownload = async (): Promise<void> => {
    if (!asset || downloading) return;
    setDownloading(true);
    try {
      const r = await apiClient.post<{ download_url?: string }>(
        `/assets/${asset.id}/download`,
      );
      const url = r.data?.download_url;
      const fallback: string | null = assetOriginalUrl(asset);
      const target: string | null = url || fallback;
      if (target) window.open(target, '_blank', 'noopener');
    } catch (e: unknown) {
      message.error(describeError(e, '下载失败'));
    } finally {
      setDownloading(false);
    }
  };

  /**
   * Download the ComfyUI workflow that produced this asset.
   *
   * The workflow is a document that came with the asset, not a file on disk,
   * so it is fetched through the session and handed to the browser as a blob.
   */
  const onDownloadWorkflow = async (): Promise<void> => {
    if (!asset || downloadingWorkflow) return;
    setDownloadingWorkflow(true);
    try {
      const filename = await downloadAssetWorkflow(asset.id);
      message.success(`已下载 ${filename}`);
    } catch (e: unknown) {
      message.error(describeError(e, '工作流下载失败'));
    } finally {
      setDownloadingWorkflow(false);
    }
  };

  /**
   * Open the asset manifest (the paged index's single-asset view). Every
   * await lives inside this try/catch, so a rejected request can never
   * escape as an unhandled promise rejection — the modal shows the failure
   * and a retry button, and the toast says the same thing in one line.
   */
  const openManifest = async (): Promise<void> => {
    if (!asset) return;
    setManifest(null);
    setManifestError(null);
    setManifestLoading(true);
    setManifestOpen(true);
    try {
      const data = await assetsApi.manifest(asset.id);
      setManifest(data);
    } catch (e: unknown) {
      setManifestError(e);
      message.error(describeError(e, '读取资产清单失败'));
    } finally {
      setManifestLoading(false);
    }
  };

  const openEdit = (): void => {
    if (!asset) return;
    form.setFieldsValue({
      title: asset.title,
      description: asset.description ?? '',
      category_id: asset.category_id ?? undefined,
      tag_names: asset.tag_names ?? [],
      metadata_text: asset.metadata_json ?? '',
    });
    setEditOpen(true);
  };

  /**
   * `FormModal` validates before it calls this handler, and swallows a
   * validation rejection itself — so a failed rule never escapes as an
   * unhandled promise rejection. The handler also catches its own failure
   * and reports it through `describeError` (which reads the backend's
   * `detail`, not axios' generic "Request failed with status code 500").
   */
  const onSaveEdit = async (v: EditFormValues): Promise<void> => {
    if (!asset) return;

    // The tag payload **replaces** the old bindings. If the vocabulary
    // failed to load, the dropdown is empty — and saving would then detach
    // every tag the asset had, with the reader none the wiser. So the
    // save is refused rather than silently destructive.
    if (tagsState.error && !v.tag_names?.length) {
      message.error('标签列表没加载出来，不能保存——否则现有的标签会被全部摘掉。');
      return;
    }

    // The metadata is sent the way it was read: as text. The column holds
    // the producer's own text, and the sidebar reads it back by parsing
    // it — so sending it back as the same text keeps a payload that is not
    // JSON intact instead of dropping it on the way through a parser.
    //
    // An empty box means "leave it alone" rather than "clear it": the
    // backend's `COALESCE` keeps the field that was not given, and a blank
    // payload is no payload at all (`metadataText` answers `null` for it).
    const metadataText = (v.metadata_text ?? '').trim();

    try {
      await apiClient.put<Asset>(`/assets/${asset.id}`, {
        title: v.title,
        description: v.description ?? null,
        // `null` clears the category; `undefined` would leave it alone.
        // The dialog always sends the field, so clearing it is possible.
        category_id: v.category_id ?? null,
        // The list **replaces** the old bindings: the names that are no
        // longer named get detached. The wire format is one comma
        // separated string — that is what the backend splits.
        tag_names: (v.tag_names ?? []).join(','),
        // An object when the text is JSON, the text itself when it is not.
        // The backend takes either and keeps the caller's own text.
        metadata: parseMetadataPayload(metadataText),
      });
      message.success('已保存');
      setEditOpen(false);
      await detailState.reload();
    } catch (e: unknown) {
      message.error(describeError(e, '保存失败'));
    }
  };

  const onDelete = async (): Promise<void> => {
    if (!asset) return;
    const confirmed = window.confirm(
      `确定删除「${asset.title}」？此操作将软删除资产（可在回收站恢复）。`,
    );
    if (!confirmed) return;
    try {
      await apiClient.delete(`/assets/${asset.id}`);
      message.success('已删除');
      navigate('/app/library', { replace: true });
    } catch (e: unknown) {
      message.error(describeError(e, '删除失败'));
    }
  };

  /**
   * One status for the whole page. `resolveDataStatus` puts the error
   * first, so a failed request always reaches the error branch instead of
   * the skeleton.
   */
  const detailStatus = resolveDataStatus({
    loading: detailState.loading,
    error: detailState.error,
    hasData: !!asset,
    isEmpty: !asset,
  });

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: tokens.space[5] }}>
      {/* Header — title + action group */}
      <PageHeader
        title={asset?.title || asset?.original_name || '资产详情'}
        subtitle={
          asset
            ? `${asset.original_name} · ${asset.mime_type || 'unknown'}`
            : '加载单个资产的详细信息'
        }
        extra={
          detailStatus === 'ready' ? (
            <Space size="small" wrap>
              <Button
                icon={<ArrowLeftOutlined />}
                onClick={() => navigate('/app/library')}
              >
                返回资产库
              </Button>
              <Button loading={downloading} onClick={() => void onDownload()}>
                下载
              </Button>
              <Button
                icon={<FileSearchOutlined />}
                onClick={() => void openManifest()}
              >
                查看资产清单
              </Button>
              {/* The workflow is only there when the asset came with one —
                  a button that always sits there and always fails is worse
                  than no button. */}
              {asset?.has_workflow && (
                <Button
                  icon={<FileTextOutlined />}
                  loading={downloadingWorkflow}
                  onClick={() => void onDownloadWorkflow()}
                >
                  下载 JSON
                </Button>
              )}
              {canWrite && (
                <Button icon={<EditOutlined />} onClick={openEdit}>
                  编辑
                </Button>
              )}
              {canDelete && (
                <Button danger onClick={() => void onDelete()}>
                  删除
                </Button>
              )}
            </Space>
          ) : undefined
        }
      />

      {detailStatus === 'loading' && (
        <Panel>
          <StateBlock status="loading" rows={6} />
        </Panel>
      )}

      {detailStatus === 'error' && (
        <div>
          <StateBlock
            status="error"
            title="资产加载失败"
            error={detailState.error}
            errorFallback="无法加载该资产"
            onRetry={() => void detailState.reload()}
          />
          <div
            style={{
              marginTop: tokens.space[4],
              display: 'flex',
              justifyContent: 'center',
            }}
          >
            <Button icon={<ArrowLeftOutlined />} onClick={() => navigate('/app/library')}>
              返回资产库
            </Button>
          </div>
        </div>
      )}

      {detailStatus === 'empty' && (
        <Panel>
          <StateBlock
            status="empty"
            title="资产不存在或已被删除"
            description="它可能已被软删除，或者链接有误。"
            action={
              <Button
                icon={<ArrowLeftOutlined />}
                onClick={() => navigate('/app/library')}
              >
                返回资产库
              </Button>
            }
          />
        </Panel>
      )}

      {detailStatus === 'ready' && asset && (
        <>
          {/* Two-column body */}
          <section
            style={{
              display: 'grid',
              gridTemplateColumns: 'minmax(0, 2fr) minmax(280px, 1fr)',
              gap: tokens.space[5],
            }}
          >
            {/* Hero — preview pane */}
            <Panel
              as="section"
              flush
              tone="sunken"
              style={{
                minHeight: 360,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                overflow: 'hidden',
              }}
            >
              {heroUrl ? (
                isVideo ? (
                  <video
                    src={heroUrl}
                    controls
                    poster={asset.thumbnail_url || undefined}
                    style={{
                      width: '100%',
                      maxHeight: '70vh',
                      display: 'block',
                      background: tokens.color.bg,
                    }}
                  />
                ) : isAudio ? (
                  // An audio file has no picture: the player is the preview,
                  // and the waveform area stays a calm block behind it.
                  <div
                    style={{
                      width: '100%',
                      padding: `${tokens.space[6]} ${tokens.space[5]}`,
                      background: tokens.color.bg,
                      display: 'flex',
                      justifyContent: 'center',
                    }}
                  >
                    <audio src={heroUrl} controls style={{ width: '100%', maxWidth: 640 }} />
                  </div>
                ) : (
                  <img
                    src={heroUrl}
                    alt={asset.title || asset.original_name}
                    style={{
                      width: '100%',
                      maxHeight: '70vh',
                      objectFit: 'contain',
                      display: 'block',
                      background: tokens.color.bg,
                    }}
                  />
                )
              ) : (
                <div
                  style={{
                    color: tokens.color.textMuted,
                    fontSize: tokens.fontSize.base,
                    padding: tokens.space[6],
                  }}
                >
                  暂无可预览的文件
                </div>
              )}
            </Panel>

            {/* Sidebar — info + metadata */}
            <AssetSidebar
              asset={asset}
              categoryName={categoryName}
              categoryError={categoriesState.error}
              onCategoryRetry={() => void categoriesState.reload()}
              onCopy={onCopy}
            />
          </section>

          {/* Bottom action bar */}
          <Panel as="section">
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: tokens.space[3],
                flexWrap: 'wrap',
              }}
            >
              <div
                style={{
                  color: tokens.color.textMuted,
                  fontFamily: tokens.font.mono,
                  fontSize: tokens.fontSize.xs,
                  wordBreak: 'break-all',
                }}
              >
                id: {asset.id}
              </div>
              <Space size="small" wrap>
                <Button
                  icon={<CopyOutlined />}
                  onClick={onCopyUrl}
                  aria-label="复制页面地址"
                >
                  复制 URL
                </Button>
                {asset.job_id && (
                  <Link
                    to={`/app/jobs?job_id=${encodeURIComponent(asset.job_id)}`}
                    style={{ textDecoration: 'none' }}
                  >
                    <Button icon={<LinkOutlined />}>在 Jobs 中反查</Button>
                  </Link>
                )}
              </Space>
            </div>
          </Panel>
        </>
      )}

      {/* Asset manifest — GET /assets/:id/manifest. Dimensions and duration
          live on the asset row, not on the manifest payload; everything else
          comes from the manifest itself. */}
      <Modal
        open={manifestOpen}
        title="资产清单"
        width={640}
        onCancel={() => setManifestOpen(false)}
        footer={<Button onClick={() => setManifestOpen(false)}>关闭</Button>}
      >
        {manifestLoading && !manifest ? (
          <StateBlock status="loading" rows={6} bare />
        ) : manifestError ? (
          <StateBlock
            status="error"
            title="资产清单加载失败"
            error={manifestError}
            errorFallback="无法读取资产清单"
            bare
            onRetry={() => void openManifest()}
          />
        ) : manifest ? (
          <>
            <Descriptions column={1} size="small" bordered>
              <Descriptions.Item label="标题">{manifest.title}</Descriptions.Item>
              <Descriptions.Item label="原始尺寸">
                {asset?.width != null && asset?.height != null
                  ? `${asset.width} × ${asset.height}`
                  : '—'}
              </Descriptions.Item>
              <Descriptions.Item label="时长">
                {formatDuration(asset?.duration) || '—'}
              </Descriptions.Item>
              <Descriptions.Item label="来源工具">
                {manifest.source_tool ?? '—'}
              </Descriptions.Item>
              <Descriptions.Item label="任务 ID">
                {manifest.job_id ?? '—'}
              </Descriptions.Item>
              <Descriptions.Item label="提示词">
                {manifest.prompt ?? '—'}
              </Descriptions.Item>
              <Descriptions.Item label="种子">
                {manifest.seed ?? '—'}
              </Descriptions.Item>
              <Descriptions.Item label="生成时间">
                {formatDate(manifest.created_at) || manifest.created_at}
              </Descriptions.Item>
            </Descriptions>
            <div style={{ marginTop: tokens.space[4] }}>
              <div
                style={{
                  marginBottom: tokens.space[1],
                  color: tokens.color.textMuted,
                  fontSize: tokens.fontSize.sm,
                }}
              >
                签名下载地址
              </div>
              <div style={{ display: 'flex', alignItems: 'flex-start', gap: tokens.space[2] }}>
                <Input.TextArea
                  readOnly
                  value={manifest.public_url}
                  autoSize={{ minRows: 2, maxRows: 4 }}
                  aria-label="签名下载地址"
                  style={{
                    fontFamily: tokens.font.mono,
                    fontSize: tokens.fontSize.sm,
                  }}
                />
                <Button
                  icon={<CopyOutlined />}
                  onClick={() => void onCopy(manifest.public_url, '签名下载地址')}
                >
                  复制
                </Button>
              </div>
            </div>
          </>
        ) : null}
      </Modal>

      {/* Edit modal — the fields the backend's `updateAsset` honours:
          title, description, category and tags. `status` is not here on
          purpose: it is the ingestion state machine's field, not
          something a person sets. `FormModal` owns the validate → submit
          sequence, so a failed rule never becomes an unhandled promise
          rejection. */}
      <FormModal
        open={editOpen}
        title="编辑资产"
        form={form}
        width={560}
        okText="保存"
        onCancel={() => setEditOpen(false)}
        onSubmit={onSaveEdit}
      >
        <Form form={form} layout="vertical">
          <Form.Item
            name="title"
            label="标题"
            rules={[{ required: true, max: 255 }]}
          >
            <Input placeholder="为这个资产起个标题" maxLength={255} />
          </Form.Item>
          <Form.Item name="description" label="描述">
            <Input.TextArea
              rows={4}
              placeholder="补充一些上下文，方便后续检索"
              maxLength={2000}
              showCount
            />
          </Form.Item>
          <Form.Item
            name="category_id"
            label="分类"
            extra="清空这一项就把资产放回「未分类」。"
          >
            <Select
              allowClear
              showSearch
              optionFilterProp="label"
              placeholder="未分类"
              loading={categoriesState.loading}
              options={categoryOptions}
            />
          </Form.Item>
          <Form.Item
            name="tag_names"
            label="标签"
            extra="保存后这份名单会**替换**原来的标签，没有选中的标签会被摘掉。"
          >
            <Select
              mode="multiple"
              allowClear
              showSearch
              optionFilterProp="label"
              placeholder="没有标签"
              loading={tagsState.loading}
              options={tagOptions}
            />
          </Form.Item>
          <Form.Item
            name="metadata_text"
            label="元数据"
            extra="产出这张图时用到的参数，存的是生产方自己的原文。留空表示不改。"
          >
            <Input.TextArea
              rows={6}
              placeholder={'{\n  "steps": 30,\n  "sampler": "dpmpp_2m"\n}'}
              style={{ fontFamily: tokens.font.mono }}
            />
          </Form.Item>

          {/*
            The tag vocabulary failed to load. Without this the dropdown
            above is simply empty — and saving would then detach every tag
            the asset had, because the payload replaces the list. That is a
            destructive accident dressed up as an ordinary edit.
          */}
          {tagsState.error ? (
            <StateBlock
              status="error"
              title="标签列表加载失败"
              error={tagsState.error}
              errorFallback="无法加载标签列表"
              bare
              onRetry={() => void tagsState.reload()}
            />
          ) : null}
        </Form>
      </FormModal>
    </div>
  );
}
