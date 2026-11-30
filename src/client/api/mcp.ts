import { apiDelete, apiGet, apiPost } from './client'
import type {
  McpScope,
  McpToken,
  McpTokenBinding,
  McpTokenCreated,
  McpTokenListResponse,
  McpTokenRevealed,
  McpTokenStatus,
  McpToolCatalogue,
} from '@/types'

/**
 * The MCP tokens — one per account per client.
 *
 * Contract (mirrored by `backend/src/routes/mcp-tokens.js`):
 *   GET    /mcp/tokens            -> {items: McpToken[]}
 *   POST   /mcp/tokens            {name?, scopes?} -> a pending application (201)
 *   GET    /mcp/tokens/requests   -> applications awaiting review (platform admin)
 *   POST   /mcp/tokens/resolve    {token} -> the account bound to the token
 *   POST   /mcp/tokens/:id/approve {scopes?} -> approve (platform admin)
 *   POST   /mcp/tokens/:id/reject  {reason?} -> reject (platform admin)
 *   POST   /mcp/tokens/:id/reveal -> {token}, once, to the owner
 *   DELETE /mcp/tokens/:id        -> 204
 *   GET    /mcp/tools             -> {tools, scopes, role}
 *
 * Issuing a credential is two steps: an account applies, a platform
 * administrator approves. The clear token is never shown to the approver; the
 * owner reveals it once after approval. Afterwards only its hash is stored.
 */
export const mcpApi = {
  /** `GET /mcp/tokens` — the account's own tokens; an administrator sees their tenant's. */
  list: () => apiGet<McpTokenListResponse>('/mcp/tokens'),
  /** `POST /mcp/tokens` — submit an application; no clear token comes back. */
  create: (input: { name?: string; scopes?: McpScope[] }) =>
    apiPost<McpTokenCreated>('/mcp/tokens', input),
  /** `GET /mcp/tokens/requests` — the platform administrator's review queue. */
  requests: (status?: McpTokenStatus) =>
    apiGet<McpTokenListResponse>('/mcp/tokens/requests', status ? { status } : undefined),
  /** `POST /mcp/tokens/:id/approve` — optionally narrow the approved scopes. */
  approve: (id: string, scopes?: McpScope[]) =>
    apiPost<McpToken>(`/mcp/tokens/${id}/approve`, scopes ? { scopes } : {}),
  /** `POST /mcp/tokens/:id/reject` */
  reject: (id: string, reason?: string) =>
    apiPost<McpToken>(`/mcp/tokens/${id}/reject`, { reason }),
  /** `POST /mcp/tokens/:id/reveal` — the clear token, once, to its owner. */
  reveal: (id: string) => apiPost<McpTokenRevealed>(`/mcp/tokens/${id}/reveal`),
  /** `POST /mcp/tokens/resolve` — which account a token is bound to. */
  resolve: (token: string) => apiPost<McpTokenBinding>('/mcp/tokens/resolve', { token }),
  /** `DELETE /mcp/tokens/:id` — the row is kept, switched off. */
  remove: (id: string) => apiDelete<void>(`/mcp/tokens/${id}`),
  /** `GET /mcp/tools` — the tools a token of this account unlocks. */
  tools: () => apiGet<McpToolCatalogue>('/mcp/tools'),
}
