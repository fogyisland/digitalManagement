/**
 * 夹具（好的一面）：每个 await 的失败都有人接住。
 *
 * 这一份必须一条问题都不报。它把合法的写法都摆了一遍：
 *
 *   - `try/catch` 把失败接住并报给人看；
 *   - `try/catch` 接住但只做清理（不报给人看）——照样是接住了；
 *   - `.catch(...)` 挂在链路末尾；
 *   - `Promise.allSettled(...)` —— 它**永远不拒绝**，等它是安全的；
 *   - `useApi(...)` 的 `reload` —— 它在自己的 catch 里收着失败；
 *   - 从 `useApi` 的结果上解构出来的 `reload` —— 同上；
 *   - `useCallback(async () => {…})` 包出来的本地函数 —— 它自己接住了。
 *
 * 导出��函数的拒绝不算问题：那是它对调用方的约定，调用方可以接住。
 */

import { describeError } from '@/utils/errors';
import { useApi } from '@/api/hooks';

export default function GoodPage(): JSX.Element {
  const state = useApi<string>('/things');

  async function save(): Promise<void> {
    try {
      await doSave();
    } catch (e: unknown) {
      report(describeError(e, '保存失败'));
    }
  }

  async function cleanUp(): Promise<void> {
    try {
      await doSave();
    } catch {
      // 只是清理，不报给人看——但失败**有人接住**了。
    }
  }

  async function withCatchOnChain(): Promise<void> {
    await doSave().catch(() => {
      // 链路上有 catch，接住了。
    });
  }

  async function withAllSettled(): Promise<void> {
    // allSettled 永远不拒绝：它把每一项的成败都收进结果数组里。
    const results = await Promise.allSettled([doSave(), doSave()]);
    report(String(results.length));
  }

  async function withUseApiReload(): Promise<void> {
    // useApi 的 reload 在自己的 catch 里收着失败，不往外抛。
    await state.reload();
  }

  async function withDestructuredReload(): Promise<void> {
    const { reload: reloadThings } = state;
    await reloadThings();
  }

  return { save, cleanUp, withCatchOnChain, withAllSettled, withUseApiReload, withDestructuredReload };
}

/**
 * 导出给外面用的函数：它的拒绝是它对调用方的约定。
 */
export async function exportedHelper(): Promise<void> {
  await doSave();
}

function report(text: string): void {
  // 夹具里没有 antd，只关心控制流。
  void text;
}

declare function doSave(): Promise<void>;
