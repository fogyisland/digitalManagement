import { apiGet, apiPost, apiPut } from './client'
import type { Workflow, WorkflowPage } from '@/types'

/**
 * The personal workflow library — JSON documents submitted by ComfyUI nodes.
 *
 * Contract (mirrored by `src/server/routes/workflows.js`):
 *   GET  /workflows                  -> {items: Workflow[]}
 *   GET  /workflows/plaza            -> WorkflowPage   (the tenant's public ones)
 *   GET  /workflows/:id              -> Workflow
 *   GET  /workflows/:id/file         -> {url: string}
 *   POST /workflows/:id/promote      -> {promoted: number}  (tenant administrator)
 *   PUT  /workflows/:id/public       -> Workflow           (the owner)
 *   POST /workflows/:id/fork         -> Workflow           (anybody who may read it)
 */
export const workflowsApi = {
  list: (keyword?: string) =>
    apiGet<{ items: Workflow[] }>('/workflows', keyword ? { q: keyword } : undefined),

  get: (id: string) => apiGet<Workflow>(`/workflows/${id}`),

  /**
   * The tenant's published workflows, searchable by name and model name.
   *
   * The plaza is paged because it is the one listing here that is not bounded
   * by "my own rows": a tenant with a hundred published workflows must still
   * have a page that ends.
   */
  plaza: (params: { q?: string; page?: number; page_size?: number }) =>
    apiGet<WorkflowPage>('/workflows/plaza', params),

  /** A signed URL for the JSON file; no Authorization header is needed in <a>. */
  fileUrl: (id: string) => apiGet<{ url: string }>(`/workflows/${id}/file`),

  /** Promote the workflow's photos into the shared company asset library. */
  promote: (id: string) => apiPost<{ promoted: number }>(`/workflows/${id}/promote`),

  /** Publish one of my own workflows to the tenant's plaza, or take it back. */
  setPublic: (id: string, is_public: boolean) =>
    apiPut<Workflow>(`/workflows/${id}/public`, { is_public }),

  /**
   * Copy somebody else's published workflow into my own library.
   *
   * The copy is mine from then on: I may rename it, publish it again or push
   * new output with it, and nothing I do touches the original.
   */
  fork: (id: string) => apiPost<Workflow>(`/workflows/${id}/fork`),
}
