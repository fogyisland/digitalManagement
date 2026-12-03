/**
 * The setup wizard's API surface.
 *
 * The wizard talks to `/api/init`, which is **not** the admin namespace the
 * shared `apiClient` points at (`/api/v1`). It therefore gets its own axios
 * instance rather than borrowing the admin one. There is no boot-time token
 * and no credential to paste: the three pages work straight through, and the
 * backend closes the wizard as soon as the instance is initialized.
 *
 * Contract (mirrored by `src/server/routes/init.js`):
 *   GET  /status       -> InitStatus
 *   POST /database     DatabaseInput -> InitResult
 *   POST /admin        AdminInput    -> InitResult
 *   POST /seed         -> SeedResult
 *   GET  /env-preview  -> { content }
 */
import axios from 'axios';
import type { AxiosInstance } from 'axios';
import { describeError } from '@/utils/errors';

/** The wizard's step state, as the backend reports it. */
export interface InitStatus {
  initialized: boolean;
  steps: {
    database: boolean;
    admin: boolean;
    seed: boolean;
  };
}

/** The database connection values the first page collects. */
export interface DatabaseInput {
  host: string;
  port: number;
  user: string;
  password: string;
  database: string;
}

/** The platform administrator the second page collects. */
export interface AdminInput {
  username: string;
  password: string;
  email?: string;
}

export interface InitResult {
  ok: boolean;
  [key: string]: unknown;
}

export interface SeedResult extends InitResult {
  jwt_secret_written: boolean;
}

/**
 * A wizard request that answers the parsed body.
 *
 * @param method
 * @param url relative to `/api/init`
 * @param body
 * @returns the parsed response body
 */
async function call<T>(method: 'get' | 'post', url: string, body?: unknown): Promise<T> {
  const client: AxiosInstance = axios.create({
    baseURL: '/api/init',
    timeout: 30000,
  });
  const response = method === 'get' ? await client.get<T>(url) : await client.post<T>(url, body);
  return response.data;
}

/**
 * Turn a wizard failure into the message the page shows.
 *
 * @param error
 * @returns the message
 */
export function describeInitError(error: unknown): string {
  // 「连不上」是向导特有的：后端还没起来，axios 连 `response` 都没有。这一句
  // 比 `describeError` 的兜底准，所以留在这里。
  if (axios.isAxiosError(error) && !error.response) {
    return '无法连接到服务端，请确认后端已启动';
  }
  // 其余交给全站统一的 `describeError`。这里原来自己写了一份只认
  // `response.data.detail` 的，所以同一个拒绝在向导和别的页面读起来是两套
  // 措辞；它还认不出 `code`（`TENANT_REQUIRED` 等）、`message`、嵌套的
  // `response.message` 和 FastAPI 的 `detail[0].msg`，非 Error 抛出物会变成
  // `[object Object]`。
  return describeError(error, '请求失败');
}

export const initApi = {
  /** `GET /status` — whether the wizard is still open and where it stopped. */
  status: () => call<InitStatus>('get', '/status'),

  /** `POST /database` — tests the connection, creates the schema, writes `.env`. */
  saveDatabase: (input: DatabaseInput) => call<InitResult>('post', '/database', input),

  /** `POST /admin` — creates the platform administrator. */
  saveAdmin: (input: AdminInput) => call<InitResult>('post', '/admin', input),

  /**
   * `POST /seed` — seeds the catalogue, hot-reloads the running instance
   * onto the configured database, and writes the JWT secret last.
   */
  runSeed: () => call<SeedResult>('post', '/seed'),

  /** `GET /env-preview` — the file that will be written, secrets masked. */
  envPreview: () => call<{ content: string }>('get', '/env-preview'),
};
