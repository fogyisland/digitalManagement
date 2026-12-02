'use strict';

/**
 * 个人库只属于个人。
 *
 * `library_kind = 'personal'` 的每一行都记着一个 `owner_user_id`，它的意思
 * 就是「只有这个人能看」。但资产列表和单条读取都只按**租户**过滤，于是：
 *
 *   - 库页面把同租户每个人的个人文件都列了出来；
 *   - 只要知道一个 asset id，就能读到别人的个人文件。
 *
 * 这不是「权限有点松」，是**把个人库当成了公司盘**。这个套件锁住修好之后
 * 的行为：列表与单条读取必须用同一条可见性规则。
 *
 * 规则（见 `buildAssetWhere` / `findAssetById`）：
 *
 *   - 平台层（tenant `*`）：跨租户，不加限制；
 *   - 租户管理员：整个租户，因为他要审核个人内容、回答「谁传的」；
 *   - 其他人：公司库 + **自己**的个人行。
 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..', '..');
const SOURCE = fs.readFileSync(path.join(ROOT, 'src/server/lib/asset-query.js'), 'utf8');

// --- 1. scope 必须带着「谁在问」 -----------------------------------------

{
  const tenant = fs.readFileSync(path.join(ROOT, 'src/server/lib/tenant.js'), 'utf8');

  // 可见性规则要读 `scope.userId` / `scope.role`，而 `tenantScope` 原来
  // 只给 `tenantId` 和 `isSuperadmin`——少了这两个字段，条件永远不生效。
  assert.ok(
    /userId:\s*user\.id/.test(tenant),
    'tenantScope must carry the caller id: a personal library is decided by who is asking',
  );
  assert.ok(
    /role:\s*user\.role/.test(tenant),
    'tenantScope must carry the role: an administrator sees the whole tenant',
  );
  // 收窄到某个租户之后，这两个字段仍然要在——否则平台管理员一旦选定租户，
  // 就会退化成「只能看公司库」。
  assert.ok(
    /userId:\s*base\.userId/.test(tenant),
    'a narrowed scope must keep the caller id, or a platform administrator loses their own rows',
  );
  console.log('the scope says who is asking, not only how far they reach');
}

// --- 2. 列表：非管理员只看到公司库 + 自己的个人行 ------------------------

{
  assert.ok(
    /library_kind = 'company' OR a\.owner_user_id = \?/.test(SOURCE),
    'a non-administrator must see the company library plus their own personal rows',
  );
  console.log('the list restricts personal rows to their owner');
}

// --- 3. 单条读取用同一条规则 ---------------------------------------------

{
  // 列表修好了、单条没修，是最容易留下的洞：id 是猜不到，但它是会泄漏的
  // （缩略图 URL、日志、分享出去的链接都带着它）。
  const read = SOURCE.slice(SOURCE.indexOf('async function findAssetById'));
  assert.ok(
    /library_kind = 'company' OR a\.owner_user_id = \?/.test(read),
    'the single-row read must apply the same visibility rule as the list — ' +
      'otherwise naming an asset id is enough to open somebody else\'s personal file',
  );
  console.log('the single-row read applies the same rule');
}

// --- 4. 管理员看一眼整个租户 ---------------------------------------------

{
  assert.ok(
    /scope\.role !== 'admin'[\s\S]{0,80}scope\.role !== 'superadmin'/.test(SOURCE),
    'a tenant administrator must not be restricted to their own personal rows: ' +
      'they review personal content for promotion',
  );
  console.log('a tenant administrator still sees the whole tenant');
}

// --- 5. 前端：非管理员默认落在个人空间 -----------------------------------

{
  const login = fs.readFileSync(path.join(ROOT, 'src/client/pages/Login.tsx'), 'utf8');
  assert.ok(
    /landsOnPersonal/.test(login) && /'\/user\/files'/.test(login),
    'a member who is not an administrator must land on their personal files: ' +
      'the workspace shows them an empty company library and reads as "you have nothing"',
  );
  console.log('a member lands on their personal files after signing in');
}

// --- 6. 个人空间能完整浏览 -----------------------------------------------

{
  const files = fs.readFileSync(path.join(ROOT, 'src/client/pages/user/Files.tsx'), 'utf8');

  // 三种视图都要在：列表、网格、目录树。
  for (const mode of ["'grid'", "'list'", "'tree'"]) {
    assert.ok(
      files.includes(mode),
      `the personal file page must offer the ${mode} view — the same three the ` +
        'workspace library offers, because browsing should not depend on the area',
    );
  }
  // 锁定在个人库：这一页不该提供切换。
  assert.ok(
    /library_kind: 'personal'/.test(files),
    "the personal file page must be pinned to library_kind='personal'",
  );
  assert.ok(
    !/library_kind:\s*appliedLibraryKind/.test(files),
    'the personal file page must not offer a personal/company switch',
  );
  console.log('the personal space lists files in all three views');
}

console.log('personal library visibility OK — one person, one library, three views');
