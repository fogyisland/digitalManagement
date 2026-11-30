/**
 * 系统级接口。
 *
 * 关闭实例的路由是 `POST /api/health/shutdown`，它不在 `/api/v1` 命名空间下，
 * 所以不能走共享的 `apiClient`（baseURL 是 `/api/v1`）——否则请求会被发到
 * `/api/v1/api/health/shutdown` 而 404。这里单独建一个 baseURL 为 `/api`
 * 的轻量 axios 实例。
 *
 * 这个实例只做一件事：把当前会话的 access token 放进 `Authorization` 头。
 * 它刻意不带租户头、不接 token 刷新与 401 跳转——关闭实例是超级管理员的
 * 专属操作，失败要保持原始的 axios 错误，让调用方能用 `describeError`
 * 统一翻译成用户能读懂的中文。
 */
import axios from 'axios';
import { getToken } from '@/api/client';

/** 只服务 `/api` 下系统级路由的实例，与 `/api/v1` 的业务接口分开。 */
const systemClient = axios.create({ baseURL: '/api', timeout: 30000 });

systemClient.interceptors.request.use((cfg) => {
  const token = getToken();
  if (token) cfg.headers.Authorization = `Bearer ${token}`;
  return cfg;
});

export const systemApi = {
  /**
   * `POST /api/health/shutdown` —— 关闭整个实例（仅超级管理员）。
   *
   * 服务端先回 `{ status: 'stopping' }`，再释放监听端口。错误不加包装地
   * 向外抛出，保持为普通 axios 错误。
   */
  shutdown: async (): Promise<{ status: string }> => {
    const response = await systemClient.post<{ status: string }>('/health/shutdown');
    return response.data;
  },
};
