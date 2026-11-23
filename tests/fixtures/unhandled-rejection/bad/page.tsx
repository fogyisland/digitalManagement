/**
 * 夹具（坏的一面）：每个 await 的失败都有人接住了。
 *
 * 这一份必须正好报六条问题——六种不同的漏法：
 *
 *   1. 组件里的局部函数，`await` 之后什么也不做：拒绝跑到事件循环；
 *   2. `try/finally` 但**没有** `catch`：`finally` 不接住失败；
 *   3. `try/catch` 里的 `await`——接住了，不算问题（所以不在这里）；
 *   4. 嵌套函数里的 `await`，外层函数的 `try/catch` 接不住它；
 *   5. `.then()` 链的尾巴上没有 `.catch()`；
 *   6. `try/catch` 里的 `catch` 块自己又 `await` 了一个会拒绝的东西。
 *
 * 第 4 条和第 6 条最容易看漏：它们的 `try/catch` **确实存在**，只是接的
 * 不是那一个 `await`。
 */

import { describeError } from '@/utils/errors';

export default function BadPage(): JSX.Element {
  async function noCatchAtAll(): Promise<void> {
    await doSave();
  }

  async function finallyButNoCatch(): Promise<void> {
    try {
      await doSave();
    } finally {
      // finally 只做清理，不接住失败。
    }
  }

  async function outerTryInnerAwait(): Promise<void> {
    try {
      await inner();
    } catch (e: unknown) {
      report(describeError(e, '保存失败'));
    }

    async function inner(): Promise<void> {
      // 外层的 try 接不住内层的 await——各自是各自的边界。
      await doSave();
    }
  }

  async function thenWithoutCatch(): Promise<void> {
    await doSave().then((value) => {
      report(String(value));
    });
  }

  async function catchBlockAwaitsAgain(): Promise<void> {
    try {
      await doSave();
    } catch (e: unknown) {
      // catch 接住了第一个 await，可它自己又 await 了一个会拒绝的东西。
      await reportFailure(e);
    }
  }

  return {
    noCatchAtAll,
    finallyButNoCatch,
    outerTryInnerAwait,
    thenWithoutCatch,
    catchBlockAwaitsAgain,
  };
}

function report(text: string): void {
  void text;
}

declare function doSave(): Promise<string>;
declare function reportFailure(error: unknown): Promise<void>;
