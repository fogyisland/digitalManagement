import { useRef, useState, useEffect } from 'react'
import { Button, Input, Select, Space, message } from 'antd'
import { CloudUploadOutlined, InboxOutlined } from '@ant-design/icons'
import type { Asset, Category } from '@/types'
import { categoriesApi } from '@/api/categories'
import { tagsApi } from '@/api/tags'
import { describeError } from '@/utils/errors'
import { useUpload } from '@/hooks/useChunkedUpload'

interface Props {
  onUploaded?: (asset: Asset) => void
}

/** One flattened row of the category tree, ready for an antd `Select`. */
interface CategoryOption {
  value: string
  label: string
}

/**
 * Flatten the category tree into a depth-prefixed option list.
 *
 * The backend serves a flat list with a `parent_id` column; the tree is
 * built on the frontend, so the indent marker is ours to choose.
 */
function flattenCategories(nodes: Category[], prefix = ''): CategoryOption[] {
  const out: CategoryOption[] = []
  for (const node of nodes) {
    out.push({ value: String(node.id), label: `${prefix}${node.name}` })
    if (node.children?.length) {
      out.push(...flattenCategories(node.children, `${prefix}— `))
    }
  }
  return out
}

export default function AssetUploader({ onUploaded }: Props) {
  const inputRef = useRef<HTMLInputElement>(null)
  const [file, setFile] = useState<File | null>(null)
  const [title, setTitle] = useState('')
  const [description, setDescription] = useState('')
  const [categoryId, setCategoryId] = useState<string | undefined>(undefined)
  const [tagInput, setTagInput] = useState('')
  const { uploading, progress, error: uploadError, upload, clearError } = useUpload()
  const [categories, setCategories] = useState<Category[]>([])
  const [allTags, setAllTags] = useState<string[]>([])
  // The two lists that fill the dropdowns below. A failure has to be said
  // out loud: an empty dropdown looks exactly like a tenant that has no
  // categories and no tags, and the reader would upload the file untagged
  // without knowing why.
  //
  // Two separate slots, not one: the two requests are independent, so one
  // of them succeeding must not wipe the other's failure.
  const [categoriesError, setCategoriesError] = useState<string | null>(null)
  const [tagsError, setTagsError] = useState<string | null>(null)

  useEffect(() => {
    categoriesApi
      .tree()
      .then((tree) => {
        setCategories(tree)
        setCategoriesError(null)
      })
      .catch((error: unknown) => {
        setCategoriesError(`分类列表没加载出来：${describeError(error, '请检查网络后重试')}`)
      })
    tagsApi
      .all()
      .then((tags) => {
        setAllTags(tags.map((tag) => tag.name))
        setTagsError(null)
      })
      .catch((error: unknown) => {
        setTagsError(`标签列表没加载出来：${describeError(error, '请检查网络后重试')}`)
      })
  }, [])

  const flatCategories = flattenCategories(categories)

  const onPick = (f: File) => {
    setFile(f)
    if (!title) setTitle(f.name.replace(/\.[^.]+$/, ''))
  }

  const onUpload = async () => {
    if (!file) {
      message.warning('请先选择文件')
      return
    }
    clearError()
    try {
      // 够大的文件走分片：整份文件不必在浏览器内存里待着。后端在磁盘上
      // 把碎片按序号拼起来。
      const asset = await upload(file, {
        title: title || undefined,
        description: description || undefined,
        categoryId: categoryId ?? null,
        tagNames: tagInput || undefined,
      })
      message.success(`上传成功: ${asset.title}`)
      setFile(null)
      setTitle('')
      setDescription('')
      setTagInput('')
      onUploaded?.(asset)
    } catch (e: unknown) {
      // The interceptor does **not** toast — it only rotates a token or
      // sends the user to the login page. Without this catch the refusal
      // would reach the event loop and the reader would see nothing at all.
      message.error(describeError(e, '上传失败'))
    }
  }

  return (
    <div>
      <div
        className="upload-zone"
        onClick={() => inputRef.current?.click()}
        onDragOver={(e) => { e.preventDefault(); e.currentTarget.classList.add('is-drag-over') }}
        onDragLeave={(e) => e.currentTarget.classList.remove('is-drag-over')}
        onDrop={(e) => {
          e.preventDefault()
          e.currentTarget.classList.remove('is-drag-over')
          const f = e.dataTransfer.files?.[0]
          if (f) onPick(f)
        }}
      >
        <CloudUploadOutlined className="upload-icon" />
        <div style={{ fontSize: 16, fontWeight: 500, marginBottom: 4 }}>
          {file ? file.name : '点击或拖拽文件到此处上传'}
        </div>
        <div className="text-muted" style={{ fontSize: 12 }}>
          支持图片（JPG / PNG / WebP / GIF / SVG）和视频（MP4 / MOV / WebM）
        </div>
        {file && (
          <div className="text-muted" style={{ fontSize: 12, marginTop: 8 }}>
            {(file.size / 1024 / 1024).toFixed(2)} MB
          </div>
        )}
        <input
          ref={inputRef}
          type="file"
          accept="image/*,video/*"
          style={{ display: 'none' }}
          onChange={(e) => {
            const f = e.target.files?.[0]
            if (f) onPick(f)
          }}
        />
      </div>

      <div className="dam-card dam-card-padded" style={{ marginTop: 16 }}>
        <Space direction="vertical" size="middle" style={{ width: '100%' }}>
          <div>
            <label style={{ display: 'block', marginBottom: 6, fontSize: 13 }}>资产标题</label>
            <Input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="留空将使用文件名" />
          </div>
          <div>
            <label style={{ display: 'block', marginBottom: 6, fontSize: 13 }}>描述</label>
            <Input.TextArea value={description} onChange={(e) => setDescription(e.target.value)} rows={2} />
          </div>
          <div style={{ display: 'flex', gap: 12 }}>
            <div style={{ flex: 1 }}>
              <label style={{ display: 'block', marginBottom: 6, fontSize: 13 }}>分类</label>
              <Select
                value={categoryId}
                onChange={setCategoryId}
                options={flatCategories}
                placeholder="选择分类"
                allowClear
                style={{ width: '100%' }}
              />
              {/*
                  The list did not load. Without this the dropdown would
                  simply be empty, and an empty dropdown reads as "this
                  tenant has no categories" — so the reader would pick a
                  file, upload it, and never know the category was missing.
              */}
              {categoriesError ? (
                <div
                  role="alert"
                  style={{ fontSize: 12, color: '#cf1322', marginTop: 6 }}
                >
                  {categoriesError}
                </div>
              ) : null}
            </div>
            <div style={{ flex: 1 }}>
              <label style={{ display: 'block', marginBottom: 6, fontSize: 13 }}>标签</label>
              <Select
                mode="tags"
                value={tagInput ? tagInput.split(',').filter(Boolean) : []}
                onChange={(v) => setTagInput(v.join(','))}
                options={allTags.map((t) => ({ value: t, label: t }))}
                placeholder="输入后回车"
                style={{ width: '100%' }}
              />
              {tagsError ? (
                <div
                  role="alert"
                  style={{ fontSize: 12, color: '#cf1322', marginTop: 6 }}
                >
                  {tagsError}
                </div>
              ) : null}
            </div>
          </div>
          <Button
            type="primary"
            icon={<InboxOutlined />}
            loading={uploading}
            onClick={onUpload}
            block
            size="large"
          >
            {uploading ? `上传中... ${progress}%` : '开始上传'}
          </Button>
          {uploading && progress > 0 && (
            <div style={{
              height: 6, background: '#f0f0f0', borderRadius: 3, overflow: 'hidden',
            }}>
              <div style={{
                width: `${progress}%`,
                height: '100%',
                background: 'linear-gradient(90deg, #1677ff, #722ed1)',
                transition: 'width 0.2s',
              }} />
            </div>
          )}
          {/*
            The upload failed. The toast said it, but the toast is gone by
            now — and the failure may be "片 3/12 没有传上去", which is
            worth reading a second time.
          */}
          {uploadError ? (
            <div
              role="alert"
              style={{
                fontSize: 12,
                color: '#cf1322',
                background: '#fff1f0',
                border: '1px solid #ffa39e',
                borderRadius: 6,
                padding: '8px 10px',
              }}
            >
              {uploadError}
            </div>
          ) : null}
        </Space>
      </div>
    </div>
  )
}
