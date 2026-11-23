/**
 * 「是不是管理员」只有一种问法。
 *
 * ## 为什么这条规则存在
 *
 * 这套系统里有两种管理员，而且它们不是一回事：
 *
 *   - **租户管理员**（`role === 'admin'`）——管自己租户里的东西；
 *   - **平台管理员**（`role === 'superadmin'`）——管所有租户，在平台层。
 *
 * 后端的 `adminRequired` 放两种都过（平台管理员至少也是个管理员），
 * 路由层的 `AdminOnly` 也是两种都放。所以页面里那层「以防万一」的守卫
 * 如果只认 `'admin'`，就会比后端和路由都严——平台管理员通过了路由，
 * 却被页面自己拦下来，看见的是「当前账号没有访问用户管理的权限」。
 *
 * 这不是理论上的：`Users.tsx` 就是这么写的。
 *
 * ## 这条规则怎么判
 *
 * 它读前端源码里所有**拿 role 跟管理员比**的地方，找出那些**只认一种
 * 管理员**的判断。
 *
 * 「拿 role 跟管理员比」有两种写法：
 *
 *   - `role === 'admin'` / `role !== 'admin'`；
 *   - `role === 'superadmin'` / `role !== 'superadmin'`。
 *
 * 规则要区分两件事：
 *
 *   - **判断管理员身份**（"这个人是不是管理员"）——必须两种都认；
 *   - **判断平台管理员专属**（"这是不是平台层的事"）——只认 superadmin
 *     是对的，`Tenants.tsx` 和 `Settings.tsx` 正是这么写的。
 *
 * 所以规则盯的是 `=== 'admin'` 和 `!== 'admin'` 这一支：当一个判断拿
 * `'admin'` 单独去比，而它并不在同一个表达式里同时提到 `'superadmin'`，
 * 这个人就把平台管理员排除在外了。
 *
 * ## 为什么用源码而不是渲染
 *
 * 这个判断分散在七八个页面里，各自有各自的写法；渲染每一个页面来断言
 * 「平台管理员看得见用户列表」要搭起整套路由与 store 的架子。规则读的
 * 是那个具体的比较式——`role !== 'admin'` 这一支——它就是错的地方。
 */

import fs from 'node:fs';
import path from 'node:path';

/**
 * 页面组件里那些**以防万一**的守卫。
 *
 * 它们的共同点是：页面已经渲染了，所以路由的守卫已经放行了人；这一层
 * 存在的意义是「万一 role 没带上，别默默显示空白」。一个只认 `'admin'`
 * 的守卫在这里是纯粹的伤害——它把一个路由层认定有权限的人挡在门外。
 */
const GUARDED_PAGES = [
  'pages/Users.tsx',
  'pages/Tenants.tsx',
];

/**
 * 这个文件里的管理员守卫有没有问题。
 *
 * @param {{file: string, source: string}} input
 * @returns {string[]} one line per problem, empty when the guards agree
 */
export function findAdminGuardProblemsInFile({ file, source }) {
  const problems = [];
  const lines = source.split('\n');

  lines.forEach((line, index) => {
    // Only the administrator half of the question is in scope here: a
    // check that asks about `superadmin` alone is the platform layer's
    // business and is correct as it stands.
    const match = line.match(/role\s*(!==|===)\s*'admin'/);
    if (!match) return;

    // The same expression naming the other role means the check already
    // knows about both.
    if (line.includes("'superadmin'")) return;

    problems.push(
      `${file}:${index + 1} — the guard asks "${match[0]}" on its own: it admits a ` +
        "tenant administrator but turns the platform administrator away. The backend's " +
        "`adminRequired` and the router's `AdminOnly` both let the platform administrator " +
        'through, so this page is stricter than the server it talks to — write the check ' +
        "as `role !== 'admin' && role !== 'superadmin'`",
    );
  });

  return problems;
}

/**
 * 找出这些页面里的问题。
 *
 * @param {{srcDir: string, pages: string[]}} input
 * @returns {string[]} one line per problem, empty when the guards agree
 */
export function findAdminGuardProblems({ srcDir, pages = GUARDED_PAGES }) {
  const problems = [];

  for (const page of pages) {
    const file = path.join(srcDir, page);
    if (!fs.existsSync(file)) {
      problems.push(`${page} does not exist — the guard rule cannot check it`);
      continue;
    }
    problems.push(
      ...findAdminGuardProblemsInFile({ file: page, source: fs.readFileSync(file, 'utf8') }),
    );
  }

  return problems;
}
