/**
 * 后端列表接口一页最多给几行。
 *
 * 账号目录和调用日志都把上限放在 200（`src/server/lib/platform.js` 的
 * `listAccounts`、`src/server/lib/request-log-report.js` 的
 * `listRequests`）。前端要来的行数不能比这个多——多要了后端会悄悄砍掉，
 * 而页码是按没砍过算的，于是最后一页会是个空页。
 *
 * 单独住一个文件，是因为这个数说的是**后端的规矩**：分页的计算（怎么从
 * 页码算出偏移量）和被分页的那个上限，是两件事。
 */
export const MAX_PAGE_SIZE = 200
