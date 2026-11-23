/**
 * 分页——把「第几页」翻译成后端要的那两个数。
 *
 * ## 为什么要有这一页
 *
 * 后端列表接口说的是同一句话：`limit`（这一页要几行）和 `offset`（从第
 * 几行开始）。前端要说的是另一句话：「第几页」。翻译就在这里。
 *
 * ## 为什么翻译要自己写
 *
 * 翻译只有两种写法，都是错的：
 *
 *   - `offset = page * limit`——第一页会跳过前 `limit` 行。第一页永远是
 *     空的。
 *   - `offset = (page - 1) * limit`——`page` 传 0 的时候 offset 是负数。
 *
 * 所以「第几页」从 1 开始数，而翻译的时候自己把它变成「第几页之后」。
 *
 * ## 越界
 *
 * 删掉一条记录之后，读者可能停在第 5 页，而第 5 页现在只剩 3 行了——或者
 * 一行都没有。`clampPage` 把这样的页码拉回还装得下的最后一页：读者看到的
 * 永远是**有内容**的页，而不是一个空表格加一句「暂无数据」。
 */

import { MAX_PAGE_SIZE } from './paginationLimits'

/**
 * 一页多少行。
 *
 * 50 行够一屏看，也够用最少的请求把常见的清单取完。
 */
export const DEFAULT_PAGE_SIZE = 50

/**
 * 第几页对应后端的哪一个 offset。
 *
 * @param page 第几页，从 1 开始
 * @param pageSize 一页几行
 * @returns 后端要的 offset
 */
export function pageToOffset(page: number, pageSize: number = DEFAULT_PAGE_SIZE): number {
  const size = normalizePageSize(pageSize)
  const current = normalizePage(page)
  return (current - 1) * size
}

/**
 * 最后一页是第几页。
 *
 * 总共 0 行的时候没有页——返回 1，因为「第 1 页」永远是能站住的那一页
 * （哪怕它是空的）。
 *
 * @param total 一共几行
 * @param pageSize 一页几行
 * @returns 最后一页的页码
 */
export function lastPage(total: number, pageSize: number = DEFAULT_PAGE_SIZE): number {
  const size = normalizePageSize(pageSize)
  const count = Number.isFinite(total) && total > 0 ? Math.floor(total) : 0
  return Math.max(1, Math.ceil(count / size))
}

/**
 * 把页码拉回还装得下的那一页。
 *
 * 最后一页删空了（读者停在第 5 页，而第 5 页已经没有了）——这时候第 5 页
 * 变成第 4 页，而不是让读者看一个空表格。
 *
 * @param page 现在在第几页
 * @param total 一共几行
 * @param pageSize 一页几行
 * @returns 能站住的那一页
 */
export function clampPage(
  page: number,
  total: number,
  pageSize: number = DEFAULT_PAGE_SIZE,
): number {
  const current = normalizePage(page)
  return Math.min(current, lastPage(total, pageSize))
}

/**
 * 页码是从 1 开始的整数。
 *
 * @param page
 * @returns 至少 1
 */
export function normalizePage(page: number): number {
  if (!Number.isFinite(page)) return 1
  return Math.max(1, Math.floor(page))
}

/**
 * 一页几行——不能是 0，不能是负数，也不能超过后端的上限。
 *
 * @param pageSize
 * @returns 一个后端肯接受的行数
 */
export function normalizePageSize(pageSize: number): number {
  if (!Number.isFinite(pageSize)) return DEFAULT_PAGE_SIZE
  return Math.min(Math.max(Math.floor(pageSize), 1), MAX_PAGE_SIZE)
}
