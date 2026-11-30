'use strict';

/**
 * The MCP tool catalogue — every tool, what it is called, what it does, and
 * which scope it needs.
 *
 * ## Why this exists
 *
 * The person configuring an AI client needs to know **what the token gives
 * it**. The page explained how to configure a client, but never said which
 * tools the client would get — so the reader had to ask the client and
 * hope.
 *
 * ## Why it cannot drift
 *
 * The catalogue is the **same declaration** the tools are registered from.
 * A tool that exists is in the catalogue; a tool in the catalogue exists.
 * There is no second list to keep in step — the alternative (a hand-written
 * list next to the registrations) is exactly the kind of list that goes
 * stale and starts lying.
 *
 * The scope is what decides whether a tool is registered at all: a tool the
 * account may not use is not in its list and cannot be called. So the
 * catalogue is filtered the same way the registration is.
 */

/**
 * Every tool the MCP server knows.
 *
 * `title` is what the interface shows; `description` is what the model
 * reads, so it is written for the model — what the tool does, not how the
 * interface labels it.
 *
 * @type {Array<{name: string, title: string, scope: string, description: string}>}
 */
const MCP_TOOL_CATALOGUE = [
  {
    name: 'list_assets',
    title: '列出资产',
    scope: 'read',
    description:
      "List the assets of the account's library. Supports a free-text search over " +
      'the title, the description and the original file name, and filters by type, ' +
      'category, tags, uploader, source tool, upstream job and status.',
  },
  {
    name: 'get_asset',
    title: '读取资产详情',
    scope: 'read',
    description: "Read one asset by its id, with its tags and its file URLs.",
  },
  {
    name: 'list_categories',
    title: '列出分类',
    scope: 'read',
    description: "List the categories of the account's library.",
  },
  {
    name: 'list_tags',
    title: '列出标签',
    scope: 'read',
    description:
      "List the tags of the account's library, with how many assets carry each.",
  },
  {
    name: 'get_library_stats',
    title: '资产库概览',
    scope: 'read',
    description:
      'How many assets the library holds, broken down by type and status.',
  },
  {
    name: 'get_asset_workflow',
    title: '读取产出流程',
    scope: 'read',
    description:
      'Read the ComfyUI workflow that produced an asset — the graph of nodes ' +
      'and the parameters it was run with. The asset detail says whether there ' +
      'is one (`has_workflow`); this tool says what it is.',
  },
  {
    name: 'upload_asset',
    title: '上传资产',
    scope: 'write',
    description:
      'Add an asset to the library. Give the file as base64 content, or as a URL ' +
      'the server downloads. The request body limit caps the base64 form at about ' +
      '1.5 MB; use the URL form for anything larger.',
  },
  {
    name: 'update_asset',
    title: '修改资产',
    scope: 'write',
    description:
      "Change an asset's title, description, category, tags, status or metadata. " +
      'The fields that are not given keep their value.',
  },
  {
    name: 'create_category',
    title: '新建分类',
    scope: 'write',
    description:
      'Add a category to the library. The name is what identifies it, so two ' +
      'categories cannot share one. A category may sit under another with ' +
      '`parent_id`.',
  },
  {
    name: 'update_category',
    title: '修改分类',
    scope: 'write',
    description:
      "Change a category's name, parent, description or order. The fields " +
      'that are not given keep their value.',
  },
  {
    name: 'create_tag',
    title: '新建标签',
    scope: 'write',
    description:
      'Add a tag to the library. The name is what identifies it, so two tags ' +
      'cannot share one. A tag may carry a colour and a description.',
  },
  {
    name: 'update_tag',
    title: '修改标签',
    scope: 'write',
    description:
      "Change a tag's name, colour or description. The fields that are not " +
      'given keep their value.',
  },
  {
    name: 'delete_asset',
    title: '删除资产',
    scope: 'delete',
    description:
      'Move an asset to the trash. The default is a soft delete — the row and the ' +
      'file stay and the asset can be restored with `restore_asset`. With permanent ' +
      'the row and the file are erased.',
  },
  {
    name: 'restore_asset',
    title: '恢复资产',
    scope: 'delete',
    description:
      'Bring an asset back out of the trash. The row and the file were kept when ' +
      'the asset was deleted, so restoring it puts it back in the library as it was.',
  },
  {
    name: 'delete_category',
    title: '删除分类',
    scope: 'delete',
    description:
      'Delete a category. The assets that were in it and the categories under ' +
      'it lose the link rather than pointing at something that is gone.',
  },
  {
    name: 'delete_tag',
    title: '删除标签',
    scope: 'delete',
    description:
      'Delete a tag. The assets that carried it lose the tag rather than ' +
      'pointing at something that is gone.',
  },

  // --- Tenant administrator: accounts and token approvals -----------------
  {
    name: 'list_users',
    title: '列出用户',
    scope: 'manage',
    description:
      "List the accounts of the tenant. A platform administrator's token sees " +
      'accounts of every tenant.',
  },
  {
    name: 'create_user',
    title: '新建用户',
    scope: 'manage',
    description:
      'Create an account in the tenant. Give username, password and role ' +
      '(admin, editor or viewer). The platform administrator role cannot be ' +
      'granted through this tool.',
  },
  {
    name: 'update_user',
    title: '修改用户',
    scope: 'manage',
    description:
      "Change an account's role, status, email or display name. The last active " +
      'administrator of a tenant cannot be demoted or disabled.',
  },
  {
    name: 'delete_user',
    title: '删除用户',
    scope: 'manage',
    description: 'Delete an account of the tenant. You cannot delete yourself.',
  },
  {
    name: 'reset_user_password',
    title: '重置密码',
    scope: 'manage',
    description:
      "Reset an account's password and end all of its sessions. The new password " +
      'must be given in the call and is never returned.',
  },
  {
    name: 'list_mcp_requests',
    title: '列出令牌申请',
    scope: 'manage',
    description:
      'List MCP token applications of the tenant, including their applicant and status.',
  },
  {
    name: 'approve_mcp_request',
    title: '批准令牌申请',
    scope: 'manage',
    description:
      'Approve a pending MCP token application. Optionally narrow the scopes ' +
      'below what the applicant asked for.',
  },
  {
    name: 'reject_mcp_request',
    title: '拒绝令牌申请',
    scope: 'manage',
    description: 'Reject a pending MCP token application, with an optional reason.',
  },

  // --- Platform administrator: tenants and platform-wide reads ------------
  {
    name: 'list_tenants',
    title: '列出租户',
    scope: 'platform',
    description: 'List every tenant of the platform with its id, name, slug and status.',
  },
  {
    name: 'create_tenant',
    title: '新建租户',
    scope: 'platform',
    description:
      'Create a tenant. Give name and slug; an ASCII id may be supplied. The ' +
      'starter catalogue is created with it.',
  },
  {
    name: 'update_tenant',
    title: '修改租户',
    scope: 'platform',
    description: "Change a tenant's name, slug or status (active / suspended).",
  },
  {
    name: 'delete_tenant',
    title: '删除租户',
    scope: 'platform',
    description:
      'Delete a tenant and everything inside it — assets, accounts, keys, files ' +
      'and catalogue. This cannot be undone.',
  },
  {
    name: 'list_tenant_registrations',
    title: '列出租户注册申请',
    scope: 'platform',
    description: 'List tenant self-registration applications and their approval status.',
  },
  {
    name: 'approve_tenant_registration',
    title: '批准租户注册',
    scope: 'platform',
    description:
      'Approve a tenant registration. This creates the tenant and its first ' +
      'administrator with the password the applicant submitted.',
  },
  {
    name: 'reject_tenant_registration',
    title: '拒绝租户注册',
    scope: 'platform',
    description: 'Reject a tenant registration with an optional reason.',
  },
  {
    name: 'platform_stats',
    title: '平台统计',
    scope: 'platform',
    description: 'Platform-wide totals: tenants, accounts, assets, storage and catalogue counts.',
  },
  {
    name: 'list_platform_accounts',
    title: '列出平台账号',
    scope: 'platform',
    description: 'List accounts across all tenants, with optional keyword and role filters.',
  },
  {
    name: 'resolve_token_binding',
    title: '反查令牌绑定',
    scope: 'platform',
    description:
      'Resolve a presented MCP token back to the user, tenant and scopes it was ' +
      'approved for. A platform-only capability.',
  },
];

/**
 * The tools an account may use.
 *
 * The same filter the registration uses: a tool whose scope the account does
 * not hold is not in its list — it is not registered, so it cannot be called
 * either. The catalogue and the tool set therefore agree.
 *
 * @param {string[]} scopes the scopes the account holds
 * @returns {Array<{name: string, title: string, description: string, scope: string}>}
 */
function toolsForScopes(scopes) {
  const held = new Set(scopes);
  return MCP_TOOL_CATALOGUE.filter((tool) => held.has(tool.scope)).map((tool) => ({
    name: tool.name,
    title: tool.title,
    description: tool.description,
    scope: tool.scope,
  }));
}

module.exports = {
  MCP_TOOL_CATALOGUE,
  toolsForScopes,
};
