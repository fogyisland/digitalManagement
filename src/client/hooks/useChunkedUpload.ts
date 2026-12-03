/**
 * 分片上传——把一份放不进内存的文件送进服务器。
 *
 * ## 为什么有这条路
 *
 * 后端有两套上传协议：
 *
 *   - `POST /assets/upload` —— 一次请求，整份文件。多文件，字段名 `files`。
 *   - 分片那套（`POST /upload/init` → `PUT /upload/chunk/:id` →
 *     `POST /upload/complete`）—— 后端在**磁盘上**把碎片按序号拼起来，
 *     所以整份文件不必在任何一处的内存里待着。
 *
 * 第二套是为「文件比内存大」这个场景写的。前端也得有入口，否则这条协议
 * 就只有后端一半能用。
 *
 * ## 这个 hook 做什么
 *
 * 它按后端给的 `chunk_size` 把文件切片，一片一片送上去，每片送完更新
 * 进度，最后收尾。整个过程在浏览器里的内存占用是**一片**，不是一整份
 * 文件——`File.slice()` 返回的是视图，不是拷贝。
 *
 * ## 为什么小于阈值时还走一次请求
 *
 * 分片不是免费的：一片就是一次请求，一次会话就是两额外请求。对一份
 * 小文件来说，「一次请求」明显更省，也少一堆出错的可能。
 *
 * 所以有一道阈值（`CHUNK_THRESHOLD_BYTES`）：小文件照旧一次走完，大文件
 * 才切片。阈值是**这个 hook 的判断**，不是后端的规矩。
 */

import { useCallback, useEffect, useRef, useState } from 'react';

import { assetsApi } from '@/api/assets';
import type { Asset } from '@/types';
import { describeError } from '@/utils/errors';

/**
 * 超过这个大小就走分片。
 *
 * 8 MiB 是后端默认的 `chunk_size`（`DEFAULT_CHUNK_SIZE`）——小到这个体量
 * 的一次请求不会久到让人看着进度条发呆，大到足以避开「整份文件在内存
 * 里」这件事。
 */
export const CHUNK_THRESHOLD_BYTES = 8 * 1024 * 1024;

/**
 * 想让某份文件一定走分片时，把阈值调到 0；想让它一定走一次请求时，调到
 * `Number.MAX_SAFE_INTEGER`。
 */
export interface ChunkedUploadOptions {
  /** 阈值。 */
  thresholdBytes?: number;
  /** 送给后端的时候用的标题。 */
  title?: string;
  /** 送给后端的时候用的描述。 */
  description?: string;
  /** 送给后端的时候用的分类。 */
  categoryId?: string | null;
  /** 送给后端的时候用的标签名，逗号分隔。 */
  tagNames?: string;
  /** 送给后端的时候用的 prompt。 */
  prompt?: string;
  /** 送给后端的时候用的 seed。 */
  seed?: number | null;
  /** 送给后端的时候用的模型名。 */
  modelName?: string;
  /** 送给后端的时候用的 ComfyUI job id。 */
  jobId?: string;
  /** 送给后端的时候用的来源工具。 */
  sourceTool?: string;
  /** 送给后端的时候用的原始元数据 JSON 字符串。 */
  metadataJson?: string;
  /** 每一片的进度回调（0–100）。 */
  onProgress?: (percent: number) => void;
}

export interface ChunkedUploadResult {
  /** 存好的资产。 */
  asset: Asset;
  /** 走的是不是分片那条路。 */
  chunked: boolean;
  /** 分片的话，一共几片。 */
  totalChunks?: number;
}

/**
 * 这份文件该不该走分片。
 *
 * 纯函数，不依赖 React——护栏可以直接验它。
 *
 * @param fileSize 文件的字节数
 * @param thresholdBytes 阈值
 * @returns true 表示走分片
 */
export function shouldChunk(fileSize: number, thresholdBytes: number): boolean {
  return fileSize > thresholdBytes;
}

/**
 * 把文件切成一片一片。
 *
 * `File.slice()` 不复制数据——它给的是原文件的一个视图。所以这一步几乎
 * 不花内存。
 *
 * @param file
 * @param chunkSize
 * @returns the slices, in order
 */
export function sliceFile(file: File, chunkSize: number): Blob[] {
  const slices: Blob[] = [];
  for (let offset = 0; offset < file.size; offset += chunkSize) {
    slices.push(file.slice(offset, Math.min(offset + chunkSize, file.size)));
  }
  return slices;
}

/**
 * 走一遍分片协议。
 *
 * 失败就往上抛——**不**在这里吞掉：这个 hook 的调用方要能说出是哪一步
 * 坏的（领会话 / 传某一片 / 收尾），所以错误带着那一步的信息出去。
 *
 * @param file
 * @param options
 * @returns 存好的资产
 */
export async function uploadChunked(
  file: File,
  options: ChunkedUploadOptions = {},
): Promise<ChunkedUploadResult> {
  const { title, description, categoryId, tagNames, onProgress } = options;

  const session = await assetsApi.initUpload({
    filename: file.name,
    file_size: file.size,
    mime_type: file.type || 'application/octet-stream',
    title,
    description,
    category_id: categoryId ?? undefined,
    tag_names: tagNames,
  });

  const chunkSize = session.chunk_size;
  const total = session.total_chunks;
  const slices = sliceFile(file, chunkSize);

  for (let index = 0; index < slices.length; index += 1) {
    try {
      await assetsApi.uploadChunk(session.session_id, index, slices[index], (event) => {
        // The chunk's own progress is reported by axios. Without this the bar
        // only moves once per whole chunk — minutes on a slow link.
        const fraction = event.total ? Math.min(1, event.loaded / event.total) : 0;
        onProgress?.(Math.round(((index + fraction) / total) * 100));
      });
    } catch (error: unknown) {
      // 说清楚是第几片坏了——不然用户只知道「上传失败了」。
      //
      // 原因必须走 `describeError`：axios 错误**是** `Error` 实例，而它的
      // `.message` 是「Request failed with status code 500」——后端说的真实
      // 原因（配额超限、存储不可写、鉴权失败）在 `response.data.detail` 里，
      // 读 `.message` 会把它整个丢掉，用户只看到一个没有信息量的状态码。
      throw Object.assign(
        new Error(`第 ${index + 1}/${total} 片没有传上去：${describeError(error, '未知错误')}`),
        { cause: error },
      );
    }
    onProgress?.(Math.round(((index + 1) / total) * 100));
  }

  try {
    /**
     * 收尾的时候把元数据一起交上去。
     *
     * 会话只存得下四个字段——文件名字、标题、分类、标签，这几个在字节动
     * 之前就得知道。剩下的字段说的是**资产本身**，所以它们跟着收尾的
     * 那个请求走。
     *
     * 不交的话，同一份文件走分片和走一次请求会落成两条不一样的记录：走
     * 分片的那条没有 prompt、没有 seed、没有 model——偏偏是给大文件准备
     * 的那条路，把记录写得更差。
     */
    const asset = await assetsApi.completeUpload({
      session_id: session.session_id,
      title: options.title,
      description: options.description,
      category_id: options.categoryId ?? undefined,
      tag_names: options.tagNames,
      prompt: options.prompt,
      seed: options.seed,
      model_name: options.modelName,
      job_id: options.jobId,
      source_tool: options.sourceTool,
      metadata_json: options.metadataJson,
    });
    return { asset, chunked: true, totalChunks: total };
  } catch (error: unknown) {
    // 同上：收尾失败的真实原因在 `response.data.detail` 里，不在 `.message`。
    throw Object.assign(
      new Error(`碎片都传上去了，但收尾失败：${describeError(error, '未知错误')}`),
      { cause: error },
    );
  }
}

/**
 * 上传一份文件——够大就走分片，不然一次请求。
 *
 * @param file
 * @param options
 * @returns 存好的资产
 */
export async function uploadFile(
  file: File,
  options: ChunkedUploadOptions = {},
): Promise<ChunkedUploadResult> {
  const threshold = options.thresholdBytes ?? CHUNK_THRESHOLD_BYTES;

  if (shouldChunk(file.size, threshold)) {
    return uploadChunked(file, options);
  }

  const result = await assetsApi.upload(file, {
    title: options.title,
    description: options.description,
    category_id: options.categoryId ?? undefined,
    tag_names: options.tagNames,
    prompt: options.prompt,
    seed: options.seed,
    model_name: options.modelName,
    job_id: options.jobId,
    source_tool: options.sourceTool,
    metadata_json: options.metadataJson,
    onProgress: (event) => {
      if (event.total) {
        options.onProgress?.(Math.round((event.loaded / event.total) * 100));
      }
    },
  });

  const asset = result.items[0];
  if (!asset) {
    throw new Error('上传完成但未返回资产记录');
  }
  options.onProgress?.(100);
  return { asset, chunked: false };
}

/**
 * React 那一层：上传的状态。
 */
export interface UseUploadState {
  /** 正在上传。 */
  uploading: boolean;
  /** 进度，0–100。 */
  progress: number;
  /** 上一次失败的说明。 */
  error: string | null;
  /** 上传一份文件。 */
  upload: (file: File, options?: ChunkedUploadOptions) => Promise<Asset>;
  /** 清掉失败说明。 */
  clearError: () => void;
}

/**
 * 一个上传的状态机。
 *
 * @returns 上传的状态
 */
export function useUpload(): UseUploadState {
  const [uploading, setUploading] = useState(false);
  const [progress, setProgress] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const alive = useRef(true);

  // The guard only works if somebody flips it on unmount. Without this the
  // state updates below could still run after the component went away.
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const upload = useCallback(
    async (file: File, options: ChunkedUploadOptions = {}): Promise<Asset> => {
      setUploading(true);
      setProgress(0);
      setError(null);
      try {
        const result = await uploadFile(file, {
          ...options,
          onProgress: (percent) => {
            if (alive.current) setProgress(percent);
          },
        });
        return result.asset;
      } catch (e: unknown) {
        const message = e instanceof Error ? e.message : String(e);
        if (alive.current) setError(message);
        throw e;
      } finally {
        if (alive.current) setUploading(false);
      }
    },
    [],
  );

  const clearError = useCallback((): void => {
    setError(null);
  }, []);

  return { uploading, progress, error, upload, clearError };
}
