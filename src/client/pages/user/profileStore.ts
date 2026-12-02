/**
 * 个人中心各页共用的数据。
 *
 * 每个子页都要「我的资料」这一份数据（账号、内容统计、配额），而它只该被
 * 取一次：切页时重复请求同一份资料，会在每次切换时闪一下加载状态，也会让
 * 服务端多算几遍同样的统计。
 *
 * 这里用一个很小的缓存：第一个订阅者发请求，后面的读者直接拿结果；失败时
 * 大家共享同一个错误，并可以一起重试。缓存不设过期时间——个人资料的数字
 * 只在**发生写入**后变化，而写入都发生在这些页面自己的操作里，它们会在成功
 * 后主动 `invalidate()`。
 */

import { useSyncExternalStore } from 'react';
import { authApi } from '@/api/auth';
import type { UserProfile } from '@/types';

interface Snapshot {
  data: UserProfile | null;
  error: Error | null;
  loading: boolean;
}

const EMPTY: Snapshot = { data: null, error: null, loading: false };

let snapshot: Snapshot = EMPTY;
let inFlight: Promise<void> | null = null;
const listeners = new Set<() => void>();

function emit(next: Snapshot): void {
  snapshot = next;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function getSnapshot(): Snapshot {
  return snapshot;
}

/**
 * Read the profile, sharing one request among every caller.
 *
 * @param force re-read even when a value is already cached
 * @returns the promise that settles when the read finishes
 */
function load(force = false): Promise<void> {
  if (inFlight) return inFlight;
  if (!force && snapshot.data) return Promise.resolve();
  emit({ ...snapshot, loading: true, error: null });
  inFlight = authApi
    .profile()
    .then((data) => {
      emit({ data, error: null, loading: false });
    })
    .catch((error: unknown) => {
      emit({
        data: snapshot.data,
        error: error instanceof Error ? error : new Error(String(error)),
        loading: false,
      });
    })
    .finally(() => {
      inFlight = null;
    });
  return inFlight;
}

/** Drop the cached copy and read it again — call after a write that changes it. */
export function invalidateProfile(): void {
  emit(EMPTY);
  void load(true);
}

/**
 * Subscribe to the shared profile.
 *
 * The first caller triggers the read; a page that mounts later gets the value
 * that is already there without a round trip.
 */
export function useProfile(): Snapshot & { reload: () => void } {
  const current = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
  if (!current.data && !current.loading && !current.error) {
    // Not during render of the first subscriber? It is safe here: `load`
    // only touches module state and kicks off a promise. The emit that
    // follows re-renders through `useSyncExternalStore`.
    void load();
  }
  return { ...current, reload: () => void load(true) };
}
