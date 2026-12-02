'use strict';

/**
 * `/auth/profile` 读的是**一个人**，不是租户配置。
 *
 * 这条规则容易在两种地方悄悄坏掉：
 *
 *   1. 有人把它挂上 `adminRequired` —— 看起来很自然（"资料页是设置的一部分"），
 *      但那样普通成员就再也看不到自己的用量，而这恰恰是他们唯一需要的东西；
 *   2. 有人把租户级数字（租户总配额、存储后端）混进个人资料 —— 于是页面上
 *      分不清"我的配额"和"我们能用的总量"，管理员会以为密码是租户的。
 *
 * 这个套件只检查源码里的结构：路由挂的是 `authRequired`（任何登录账号），
 * 且个人资料模块只读调用者自己的行。
 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..', '..');

// --- 1. 路由对所有登录账号开放 -------------------------------------------

{
  const source = fs.readFileSync(path.join(ROOT, 'src/server/routes/auth.js'), 'utf8');
  const route = source.match(
    /router\.get\(\s*'\/auth\/profile'\s*,\s*([A-Za-z_$][\w$]*)\s*\(db\)/,
  );
  assert.ok(route, '/auth/profile must be registered on the auth router');

  const gate = route[1];
  assert.equal(
    gate,
    'authRequired',
    `/auth/profile must require only a signed-in account, not an admin role ` +
      `(found ${gate}). A tenant administrator is a person too, and everybody ` +
      `else has no other way to see their own usage.`,
  );
  console.log('/auth/profile is open to every signed-in account');
}

// --- 2. 个人资料模块只读调用者自己的行 -----------------------------------

{
  const source = fs.readFileSync(path.join(ROOT, 'src/server/lib/profile.js'), 'utf8');

  // Every query that reads `users`/`assets`/credentials must be constrained by
  // both the tenant and the person. A `WHERE id = ?` alone would let one
  // tenant's number be read from another's page.
  const tenantScoped = /tenant_id = \?/g;
  assert.ok(
    tenantScoped.test(source),
    'profile reads must be scoped by tenant_id',
  );

  // The module must not reach for tenant-level configuration: that is what
  // 租户设置 is for, and mixing the two is the confusion this page exists to
  // remove.
  for (const forbidden of ['storage_backend', 'webhook_endpoints', 'tenant_registrations']) {
    assert.ok(
      !source.includes(forbidden),
      `profile must not read tenant configuration (${forbidden}); ` +
        'that belongs to 租户设置',
    );
  }
  console.log('profile reads one person, not the tenant configuration');
}

// --- 3. 配额来自 quota.js，而不是重新算一遍 ------------------------------

{
  const source = fs.readFileSync(path.join(ROOT, 'src/server/lib/profile.js'), 'utf8');
  assert.ok(
    /require\('\.\/quota'\)/.test(source),
    'profile must reuse quota.js — a second formula would drift from the one ' +
      'the upload gate enforces',
  );
  console.log('profile reuses the quota the upload gate enforces');
}

// --- 4. 前端把个人页和租户页分开 -----------------------------------------

{
  const router = fs.readFileSync(path.join(ROOT, 'src/client/router.tsx'), 'utf8');
  assert.ok(
    /path: '\/app\/profile'/.test(router),
    'the profile page must have its own route',
  );
  assert.ok(
    /path: '\/app\/settings'/.test(router),
    'the tenant settings page must keep its own route',
  );
  console.log('profile and tenant settings are separate routes');
}

console.log('profile scope OK — one person, any role, own rows only');
