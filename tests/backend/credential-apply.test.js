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

// --- 4. 列表只显示可用的 Key ---------------------------------------------

{
  const route = fs.readFileSync(path.join(ROOT, 'src/server/routes/apikeys.js'), 'utf8');
  // The list route is the first `router.get` in the file; slice from there.
  const getStart = route.indexOf('router.get(');
  assert.ok(getStart !== -1, 'the key list route must exist');
  const getBlock = route.slice(getStart, getStart + 1600);
  assert.ok(
    getBlock.includes("status = 'active'"),
    'the key list must show active keys only: pending and rejected rows are ' +
      'applications, and listing them as keys reads as "you have a credential"',
  );
  console.log('the key list shows usable keys only');
}

// --- 5. 前端按结果说不同的话 ---------------------------------------------

{
  const page = fs.readFileSync(path.join(ROOT, 'src/client/pages/IntegrationsApiKeys.tsx'), 'utf8');
  assert.ok(
    /payload\.status === 'pending'/.test(page),
    'the create handler must tell a filed application apart from a working key, ' +
      'or the applicant will look for a key they were never given',
  );
  // 两个入口都常驻：按角色只留一个，会让另一半用户看不到另一条路。
  assert.ok(
    /'新建 API Key'/.test(page) && /'申请 API Key'/.test(page),
    'both doors must be rendered: showing only one per role hid "apply" from ' +
      'administrators entirely',
  );
  assert.ok(
    /mayCreateNow/.test(page) && /canRequest/.test(page),
    'each door keeps its own enablement: create needs editor, apply needs a tenant',
  );
  console.log('both doors are always on the page');
}

console.log('credential doors OK — both can be applied for, by anyone who may ask');