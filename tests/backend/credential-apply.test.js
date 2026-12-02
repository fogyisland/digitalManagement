'use strict';

/**
 * 凭据的申请入口必须存在，而且低权限的人也能走。
 *
 * ## 这条规则为什么存在
 *
 * 两个凭据页面都曾经**看起来**没有开发：
 *
 *   - MCP 页嵌进个人工作区时，为了不重复标题，把整个 `PageHeader` 隐藏了，
 *     而「申请令牌」按钮就在那个头部里——功能还在，入口没了；
 *   - API Key 的创建路由要求 `editor`，viewer 提交会 403，界面上按钮也是灰的。
 *
 * 两处都不是「没写」，是「写了但够不到」。这个套件锁住入口与权限：
 * 入口必须渲染，权限必须允许最低角色提交申请。
 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..', '..');

if (!path.join) throw new Error('unreachable');

// --- 1. MCP：嵌入模式下仍然有「申请令牌」 ---------------------------------

{
  const mcp = fs.readFileSync(path.join(ROOT, 'src/client/pages/Mcp.tsx'), 'utf8');

  // 嵌入模式不能只是「不渲染头部」——那样按钮也没了。
  const embeddedBranch = mcp.slice(
    mcp.indexOf('{embedded ?'),
    mcp.indexOf('{embedded ?') + 700,
  );
  assert.ok(
    embeddedBranch.includes('申请令牌'),
    'the embedded MCP view must still render the 申请令牌 button: hiding the ' +
      'whole header removed the only way to apply',
  );
  // 申请本身对任何角色开放，审批才是门禁。
  assert.ok(
    /router\.post\(\s*'\/mcp\/tokens',\s*\/\/[^\n]*\n\s*\/\/[^\n]*\n\s*authRequired/.test(
      fs.readFileSync(path.join(ROOT, 'src/server/routes/mcp-tokens.js'), 'utf8'),
    ) ||
      /'\/mcp\/tokens',[\s\S]{0,200}authRequired\(db\)/.test(
        fs.readFileSync(path.join(ROOT, 'src/server/routes/mcp-tokens.js'), 'utf8'),
      ),
    'applying for an MCP token must be open to every signed-in account',
  );
  console.log('MCP keeps its apply button in the embedded view');
}

// --- 2. API Key：viewer 能提交申请，editor 仍可自建 ----------------------

{
  const route = fs.readFileSync(path.join(ROOT, 'src/server/routes/apikeys.js'), 'utf8');

  // 路由门禁必须是 authRequired：挂 writeRequired 会把 viewer 挡在申请之外。
  assert.ok(
    /router\.post\(\s*'\/api-keys',\s*authRequired\(db\)/.test(route),
    'POST /api-keys must require only a signed-in account: a viewer files an ' +
      'application there, and writeRequired would close that door',
  );
  // 分流存在：明确要申请就申请，否则够格的立刻签发。
  assert.ok(
    /String\(body\.mode \|\| ''\) === 'request'/.test(route),
    'the create door must honour an explicit `mode: request`: an administrator ' +
      'may also want a key to go through review',
  );
  assert.ok(
    /roleLevel\(req\.user\.role\)\s*>=\s*ROLE_LEVELS\.editor/.test(route),
    'the decision must still consider the role: a viewer cannot create directly',
  );
  assert.ok(
    /createKeyRequest\(/.test(route),
    'the viewer branch must file a request, not mint a key',
  );
  // 审批是管理员的事。
  for (const [suffix, level] of [
    ['approve', 'deleteRequired'],
    ['reject', 'deleteRequired'],
  ]) {
    const re = new RegExp(
      `'/api-keys/:id/${suffix}',\\s*${level}\\(db\\)`,
    );
    assert.ok(re.test(route), `${suffix} must be gated by ${level} — the decision is an administrator's`);
  }
  console.log('API keys: viewer applies, editor creates, admin decides');
}

// --- 3. 待审批的行不能通过认证 -------------------------------------------

{
  const auth = fs.readFileSync(path.join(ROOT, 'src/server/lib/auth.js'), 'utf8');
  assert.ok(
    /key\.status\s*&&\s*key\.status\s*!==\s*'active'/.test(auth),
    "authentication must refuse a key whose status is not 'active': a pending " +
      'application has no usable credential and must never authenticate',
  );
  console.log('a pending application cannot authenticate');
}

// --- 2b. 租户管理员能管本租户成员的凭据 ---------------------------------

{
  const route = fs.readFileSync(path.join(ROOT, 'src/server/routes/apikeys.js'), 'utf8');

  // 撤销与编辑都要放过租户管理员。原来只放过平台管理员和 Key 本人，
  // 于是租户管理员点删除会收到「这个 Key 属于另一个账号」——他明明在
  // 管理自己的租户，那把 Key 也明明在本租户里。
  for (const [verb, fn] of [['撤销', 'delete'], ['编辑', 'put']]) {
    const start = route.indexOf(`router.${fn}(`);
    assert.ok(start !== -1, `${verb} route must exist`);
    const block = route.slice(start, start + 1400);
    assert.ok(
      /req\.user\.role === SUPERADMIN_ROLE \|\| req\.user\.role === 'admin'/.test(block),
      `${verb} must let a tenant administrator manage a member's key: they are ` +
        'the one who answers "who is automating against us?"',
    );
    assert.ok(
      /!may(?:Revoke|Manage)Others[^\n]*key\.user_id !== req\.user\.id/.test(block),
      `${verb} must still refuse a plain member deleting somebody else's key`,
    );
  }
  console.log('a tenant administrator manages the credentials of their tenant');
}

// --- 4. 列表只显示可用的 Key ---------------------------------------------

{
  const route = fs.readFileSync(path.join(ROOT, 'src/server/routes/apikeys.js'), 'utf8');
  // The list route is the first `router.get` in the file; slice from there.
  const getStart = route.indexOf('router.get(');
  assert.ok(getStart !== -1, 'the key list route must exist');
  const getBlock = route.slice(getStart, getStart + 3000);
  assert.ok(
    getBlock.includes("status = 'active'"),
    'the key list must show active keys only: pending and rejected rows are ' +
      'applications, and listing them as keys reads as "you have a credential"',
  );
  // 撤销是软删（`is_active = 0`，行留着给审计），所以列表还得再按
  // `is_active` 过滤一次——否则删掉的 Key 依旧挂在列表里，用户会以为
  // 自己名下还有这么多凭据。
  assert.ok(
    /status = 'active' AND is_active = 1/.test(getBlock),
    'a revoked key must disappear from the list: revoking sets `is_active = 0` ' +
      'and leaves `status` alone, so filtering on status alone keeps showing it',
  );
  console.log('the key list shows usable keys only');
}

// --- 4b. MCP 令牌删除后也不再出现 ----------------------------------------

{
  const store = fs.readFileSync(path.join(ROOT, 'src/server/lib/mcp-tokens.js'), 'utf8');
  const start = store.indexOf('async function listMcpTokens');
  assert.ok(start !== -1, 'listMcpTokens must exist');
  const block = store.slice(start, start + 1400);

  const selects = block.match(/SELECT[^`]*FROM mcp_tokens[^`]*/g) || [];
  assert.ok(selects.length >= 3, 'every scope of the token list must be readable');
  for (const query of selects) {
    assert.ok(
      /is_active = 1/.test(query),
      `a deleted MCP token must not be listed — this query forgets to filter ` +
        `is_active:\n      ${query.replace(/\s+/g, ' ').trim()}`,
    );
  }
  console.log('a deleted MCP token disappears from the list');
}

// --- 5. 两个范围，两种动作 -----------------------------------------------

{
  const page = fs.readFileSync(path.join(ROOT, 'src/client/pages/IntegrationsApiKeys.tsx'), 'utf8');

  // 个人工作区只申请；租户管理界面只发放。同一个组件，两个入口由 `requestOnly`
  // 决定——按角色决定会让两种身份看起来在做同一件事。
  assert.ok(
    /requestOnly/.test(page),
    'the section must take a `requestOnly` flag: the personal area only asks, ' +
      'the tenant area only issues',
  );
  assert.ok(
    /const showCreate = !requestOnly/.test(page) && /const showRequest = requestOnly/.test(page),
    'exactly one door per scope: 新建 belongs to the tenant area, 申请 to the personal one',
  );
  console.log('one door per scope');

  // 审批只能出现在租户一侧：个人页即使由管理员打开也不给他批准按钮。
  const requests = fs.readFileSync(
    path.join(ROOT, 'src/client/components/integrations/ApiKeyRequests.tsx'),
    'utf8',
  );
  assert.ok(
    /ownOnly/.test(requests) && /!ownOnly/.test(requests),
    'the application panel must know when it is on a personal page: approving ' +
      'from "my own things" is tenant management in the wrong place',
  );
  console.log('approval never appears on the personal page');

  // 删除按钮不能只给管理员。曾用 `canDelete`（admin 及以上）当渲染条件，
  // 于是普通成员看不到自己 Key 的删除按钮，只能「停用」——他自己的东西
  // 反而删不掉。
  assert.ok(
    /const canDeleteKey = \(key: ApiKey\): boolean => \{/.test(page) &&
      /key\.user_id === currentUser\.id/.test(page),
    'the delete button must belong to the owner too: `canDelete` is the role ' +
      'gate, and using it alone hid every member\'s own key',
  );
  console.log('a member can delete their own key');
}

console.log('credential doors OK — both can be applied for, by anyone who may ask');