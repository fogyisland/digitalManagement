'use strict';

/**
 * 账号属于哪个租户，是**事实**，不是"选择"。
 *
 * ## 这条规则为什么存在
 *
 * `tenantId` 原来只由平台管理员在下拉框里选，存进 localStorage。普通账号
 * 登录时走的是 `clearTenantSelection()`——把选择清成 `null`，而从不把它设
 * 成自己所属的那个租户。
 *
 * 结果：所有读 `tenantId` 的地方对普通账号都失效。最明显的是个人工作区的
 * API Key 页：它看到 `null`，就渲染「请先选一个租户」——而那个人根本没有
 * 可选的租户，他属于且只属于一个。页面于是长期显示成一个空壳。
 *
 * 正确的规矩：
 *
 *   - 平台管理员（`superadmin`）不属于任何租户，他选；上一次的选择保留；
 *   - 其他账号只属于一个租户，登录时直接写入，不需要也不允许选择。
 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..', '..');
const SOURCE = fs.readFileSync(path.join(ROOT, 'src/client/stores/authStore.ts'), 'utf8');

// --- 1. 登录时把账号的租户写进去 -----------------------------------------

{
  const start = SOURCE.indexOf('setAuth: (user, access, refresh)');
  const end = SOURCE.indexOf('setUser:', start);
  assert.ok(start !== -1 && end > start, 'setAuth implementation must exist');
  const setAuth = SOURCE.slice(start, end);
  assert.ok(
    /user\.role === 'superadmin'/.test(setAuth),
    'setAuth must tell a platform administrator apart: only they choose a tenant',
  );
  assert.ok(
    /setTenantId\(user\.tenant_id/.test(setAuth),
    "setAuth must write the account's own tenant for everybody else — " +
      'without it every tenant-scoped page reads `null` and shows "pick a tenant"',
  );
  assert.ok(
    !/clearTenantSelection\(\)/.test(setAuth),
    'setAuth must not clear the tenant for an ordinary account: clearing it is ' +
      'what made a member of one tenant look like somebody with none',
  );
  console.log('signing in writes the tenant the account belongs to');
}

// --- 2. 刷新后也要重新确立 -------------------------------------------------

{
  const bootstrap = SOURCE.slice(SOURCE.indexOf('export async function bootstrapAuth'));
  assert.ok(
    /fresh\.role !== 'superadmin'/.test(bootstrap) && /setTenantId\(fresh\.tenant_id/.test(bootstrap),
    'a reload restores the session without going through setAuth, so bootstrap ' +
      'has to re-establish the tenant too — otherwise every refresh empties it',
  );
  console.log('a reload keeps the tenant');
}

// --- 3. 登录返回的账号必须带着租户 ---------------------------------------

{
  // The store reads `user.tenant_id`; if the wire did not carry it, the fix
  // above would write `null` and look identical to the bug.
  const dto = fs.readFileSync(path.join(ROOT, 'src/server/lib/dto.js'), 'utf8');
  const toUser = dto.slice(dto.indexOf('function toUser'), dto.indexOf('function toApiKey'));
  assert.ok(
    /tenant_id:/.test(toUser),
    'toUser must include tenant_id: the console now reads it to know which ' +
      'tenant the account belongs to',
  );
  console.log('the account payload carries its tenant');
}

console.log('tenant membership OK — one account, one tenant, no choosing');