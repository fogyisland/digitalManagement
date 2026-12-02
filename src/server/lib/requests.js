'use strict';

/**
 * 「谁看谁的申请」这一条规则。
 *
 * 单独成文件，是因为它是一条**可见性规则**，不是某个路由的细节：
 *
 *   - `scope=own`  只看调用者自己的申请（个人工作区用）；
 *   - 默认          按角色——租户管理员看全租户，其他人只看自己。
 *
 * 为什么个人工作区要能强制只自己的：租户管理员本人也有个人页面，那一页讲的
 * 是「我的申请」。如果同一页给他看全租户，等于把租户管理搬进了「我的东西」。
 */

/** 这个请求要求只看自己的吗？ */
const OWN_SCOPE = 'own';

/**
 * @param {Record<string, unknown>} query 请求的查询参数
 * @returns {boolean} true 表示**只**返回调用者自己的行
 */
function wantOwnOnly(query) {
  return String((query && query.scope) || '').trim() === OWN_SCOPE;
}

/**
 * 谁可以看全租户的申请。
 *
 * @param {string|null|undefined} role 调用者的角色
 * @param {Record<string, unknown>} query 请求的查询参数
 * @returns {boolean} true 表示返回本租户全部申请
 */
function maySeeWholeTenant(role, query) {
  if (wantOwnOnly(query)) return false;
  return role === 'admin' || role === 'superadmin';
}

module.exports = { OWN_SCOPE, wantOwnOnly, maySeeWholeTenant };
