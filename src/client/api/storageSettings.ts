import { apiGet, apiPost, apiPut } from './client'
import type { StorageSettings } from '@/types'

/** Per-tenant storage backend: platform filesystem or S3-compatible object store. */
export const storageSettingsApi = {
  get: () => apiGet<StorageSettings>('/storage-settings'),

  save: (change: Partial<StorageSettings> & { s3_secret_key?: string; clear_s3_secret?: boolean }) =>
    apiPut<StorageSettings>('/storage-settings', change),

  test: () => apiPost<{ ok: boolean; reason?: string }>('/storage-settings/test'),
}
