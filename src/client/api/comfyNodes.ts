import { apiGet } from './client'
import type { ComfyNode, ComfyNodePushSummary } from '@/types'

/**
 * ComfyUI 节点 API surface.
 *
 * Contract (mirrored by `backend/src/routes/comfy-nodes.js`):
 *   GET /comfy-nodes         -> ComfyNode[]
 *   GET /comfy-nodes/pushes  -> ComfyNodePushSummary[]
 *
 * 节点不是平台发出去的，而是节点自己登记的：它带着自己的 API Key 敲
 * `/api/ingest/v1/nodes/register`，平台据此知道这台 ComfyUI 存在、叫什么、
 * 多久没开口了。这个接口只是读的那一侧。
 */
export const comfyNodesApi = {
  /** 平台不翻页——一台 ComfyUI 就是一行，这个列表不会长到需要翻页。 */
  list: () => apiGet<ComfyNode[]>('/comfy-nodes'),

  /**
   * 每台节点推过什么：条数、字节数、最近一次推送时间。
   *
   * 与列表分开取：列表是一次对机器的遍历，这个是一次对资产的聚合，
   * 两者代价不同，合成一个响应会让每次刷新都为没人看的那半边付钱。
   */
  pushes: () => apiGet<ComfyNodePushSummary[]>('/comfy-nodes/pushes'),
}
