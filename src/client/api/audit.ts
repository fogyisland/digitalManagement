import { apiGet } from './client'
import type { AuditListResponse } from '@/types'

/**
 * The audit trail — the tenant's own record of what its people changed.
 *
 * Contract (mirrored by `backend/src/routes/audit.js`):
 *   GET /audit -> {items: AuditEntry[], total: number}
 *
 * The trail follows the scope of the request: an administrator reads their
 * tenant's trail, everybody else reads their own actions. The platform layer's
 * own actions are recorded against the wildcard tenant and are read in the
 * platform console.
 *
 * The trail is paged: `limit` says how many rows this window holds and
 * `offset` says where the window starts. The backend answers with the total
 * too, so a reader can see how much there is and reach it.
 */
export const auditApi = {
  /**
   * `GET /audit` — the trail of the tenant this request speaks for.
   *
   * @param limit how many rows this window holds
   * @param offset where the window starts
   */
  list: (limit?: number, offset?: number) => apiGet<AuditListResponse>('/audit', { limit, offset }),
}
