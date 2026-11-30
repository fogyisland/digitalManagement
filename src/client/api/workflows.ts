import { apiGet, apiPost } from './client'
import type { Workflow } from '@/types'

/**
 * The personal workflow library — JSON documents submitted by ComfyUI nodes.
 *
 * Contract (mirrored by `src/server/routes/workflows.js`):
 *   GET  /workflows              -> {items: Workflow[]}
 *   GET  /workflows/:id          -> Workflow
 *   GET  /workflows/:id/file     -> {url: string}
 *   POST /workflows/:id/promote  -> {promoted: number}  (tenant administrator)
 */
export const workflowsApi = {
  list: () => apiGet<{ items: Workflow[] }>('/workflows'),

  get: (id: string) => apiGet<Workflow>(`/workflows/${id}`),

  /** A signed URL for the JSON file; no Authorization header is needed in <a>. */
  fileUrl: (id: string) => apiGet<{ url: string }>(`/workflows/${id}/file`),

  /** Promote the workflow's photos into the shared company asset library. */
  promote: (id: string) => apiPost<{ promoted: number }>(`/workflows/${id}/promote`),
}
