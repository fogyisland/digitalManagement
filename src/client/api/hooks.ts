import { useCallback, useEffect, useRef, useState } from 'react';
import { apiClient } from './client';
import { useTenantStore } from '@/stores/tenantStore';
import { toError } from '@/utils/errors';

interface State<T> {
  data?: T;
  error?: Error;
  loading: boolean;
  reload: () => Promise<void>;
}

export interface UseApiInit {
  method?: 'GET' | 'POST' | 'PUT' | 'DELETE';
  body?: unknown;
}

/**
 * 读接口的结果缓存（stale-while-revalidate）。
 *
 * 每个组件各自 fetch 的话，来回切一次页面就把同一份数据再要一遍。这里按
 * 「租户 + 方法 + 请求体 + 地址」记一份，命中且还没过期时先把旧数据立刻显示
 * 出来，再在后台去拿新的：既没有骨架屏的闪烁，也不会一直停在过期数据上。
 *
 * 只缓存 GET：写请求的结果不能被下一次挂载复用。
 */
const CACHE_TTL_MS = 30_000;
const CACHE_MAX_ENTRIES = 200;
const responseCache = new Map<string, { data: unknown; at: number }>();

function remember(key: string, data: unknown): void {
  if (responseCache.size >= CACHE_MAX_ENTRIES) {
    const now = Date.now();
    for (const [k, entry] of responseCache) {
      if (now - entry.at >= CACHE_TTL_MS) responseCache.delete(k);
    }
    // 还是满的：缓存只是锦上添花，整份丢掉比让它一直长下去好。
    if (responseCache.size >= CACHE_MAX_ENTRIES) responseCache.clear();
  }
  responseCache.set(key, { data, at: Date.now() });
}

/**
 * 把缓存整份清掉。
 *
 * 换一个人的时候必须调：缓存的键里没有「谁」，同一个租户、同一个地址下，
 * 后一个登录的人会先看到前一个人留下的数据。
 */
export function clearApiCache(): void {
  responseCache.clear();
}

/**
 * Fetch a JSON endpoint and expose its lifecycle.
 *
 * ## Why this was rewritten
 *
 * The previous version had three defects that made failure states
 * unreachable in the UI:
 *
 *  1. **`loading` never cleared on failure.** `setLoading(false)` sat after
 *     the `await`, so a rejected request left `loading === true` forever.
 *     Every page gates its error banner on `!loading`, so **the error was
 *     never rendered** — the user stared at a permanent skeleton.
 *  2. **`reload()` fired two requests.** It bumped a `tick` (which the
 *     effect watched) *and* called the fetcher directly, so every manual
 *     refresh doubled the traffic and raced its own two responses.
 *  3. **Out-of-order responses could win.** A slow request that resolved
 *     after a newer one overwrote the newer data.
 *
 * The fix: one code path (`run`), `try/catch/finally` around it, a request
 * sequence number so only the newest response is applied, and `reload`
 * simply re-runs it.
 *
 * ## What was added later
 *
 * - **取消**：换了条件或组件卸载时，上一次请求还在路上也照样跑完，只是结果
 *   没人要。这里直接把它 abort 掉，不再占带宽和后端。
 * - **缓存**：见上面的 `responseCache`。`reload()` 永远绕过缓存，所以写完
 *   之后手动刷新拿到的一定是新数据。
 */
export function useApi<T>(path: string | null, init?: UseApiInit): State<T> {
  const [data, setData] = useState<T>();
  const [error, setError] = useState<Error>();
  const [loading, setLoading] = useState(false);

  /**
   * The tenant the request speaks for.
   *
   * It is a dependency of the fetch, not of the request: the same URL
   * answers differently for a different tenant, so a change of tenant has to
   * re-run the query — otherwise the page keeps showing the previous
   * tenant's rows under the new tenant's name.
   */
  const tenantId = useTenantStore((s) => s.tenantId);

  /** Monotonic request id — only the newest response may touch state. */
  const seq = useRef(0);
  /** Guards against `setState` after unmount (React 18 no longer warns). */
  const alive = useRef(true);
  /** The request in flight, so the next one can call it off. */
  const abortRef = useRef<AbortController | null>(null);

  /**
   * The request config is usually an inline object literal, so its identity
   * changes every render. We keep the latest in a ref and derive a stable
   * string key for the effect dependency instead.
   */
  const initRef = useRef<UseApiInit | undefined>(init);
  initRef.current = init;
  const method = init?.method ?? 'GET';
  const bodyKey = init?.body === undefined ? '' : JSON.stringify(init.body);
  const requestKey = `${method}|${bodyKey}`;

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      abortRef.current?.abort();
    };
  }, []);

  const run = useCallback(
    async (force = false): Promise<void> => {
      if (!path) {
        setData(undefined);
        setError(undefined);
        setLoading(false);
        return;
      }

      const current = ++seq.current;
      const config = initRef.current ?? {};
      const verb = config.method ?? 'GET';
      const cacheable = requestKey.startsWith('GET|');
      const cacheKey = `${tenantId}|${requestKey}|${path}`;

      // 上一次请求还没回来就换了条件：它已经没人要了，让它停掉。
      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;

      const cached = cacheable && !force ? responseCache.get(cacheKey) : undefined;
      const servedFromCache = cached !== undefined && Date.now() - cached.at < CACHE_TTL_MS;
      if (servedFromCache) {
        // 有新鲜的缓存：先把它显示出来，不转圈，再在后台去拿新的。
        setData(cached.data as T);
        setError(undefined);
        setLoading(false);
      } else {
        setLoading(true);
        setError(undefined);
      }

      try {
        const res = await apiClient.request<T>({
          url: path,
          method: verb,
          data: config.body,
          signal: controller.signal,
        });
        if (!alive.current || current !== seq.current) return;
        setData(res.data);
        if (cacheable) remember(cacheKey, res.data);
      } catch (e: unknown) {
        // 被我们自己取消掉的请求不是错误：它只是没人要了。
        if (controller.signal.aborted) return;
        if (!alive.current || current !== seq.current) return;
        if (servedFromCache) {
          // 后台刷新失败：屏幕上已经是不到半分钟前的数据，比把它清空再报
          // 一个错好。只在控制台留一行，不打断正在看的人。
          console.warn('[api] background refresh failed, keeping the cached data:', e);
          return;
        }
        // Clear stale rows: a filter change that failed must not keep
        // showing the previous result set next to an error.
        setData(undefined);
        setError(toError(e, '加载失败'));
      } finally {
        if (alive.current && current === seq.current && !controller.signal.aborted) {
          setLoading(false);
        }
      }
      // `requestKey` stands in for the request config; `initRef` carries the
      // current values. `tenantId` is here for the same reason: a different
      // tenant answers the same URL differently.
      // eslint-disable-next-line react-hooks/exhaustive-deps
    },
    [path, requestKey, tenantId],
  );

  /** Kept stable, so a page may put `reload` in an effect's dependencies. */
  const reload = useCallback(() => run(true), [run]);

  useEffect(() => {
    void run();
  }, [run]);

  return { data, error, loading, reload };
}
