'use strict';

/**
 * The MCP tool set — what an AI client can do with this library.
 *
 * The tools are the library's own operations, not a second implementation of
 * them: an asset is listed by `listAssets`, changed by `updateAsset` and
 * deleted by the same functions the HTTP routes call. A client that speaks
 * MCP and a client that speaks HTTP see the same library, filtered the same
 * way.
 *
 * ## The scope is the account's
 *
 * A tool set is built for one principal — one account and the tenant it
 * belongs to. The tools it gets depend on the account's role:
 *
 *   - `viewer`  — read
 *   - `editor`  — read and write
 *   - `admin`   — read, write and delete
 *
 * A tool the account may not use is not registered at all, so it does not
 * appear in the tool list and cannot be called. A platform administrator's
 * token reaches every tenant until a request narrows it with `X-Tenant`, the
 * same way their session does.
 *
 * ## 这个文件里放的是「看」的那一半
 *
 * 会改东西的工具在 `mcp-write-tools.js`：上传、改字段、删除、复原。它们和
 * 这边分开放，不是因为长，是因为**后果不一样**——改的那一半要问能不能做、
 * 要写审计、要在失败时把理由说给模型听，值得单独看一遍。
 *
 * 两边的结果都从这里再导出，所以调用方一个都不用改。
 */

const { McpServer } = require('@modelcontextprotocol/sdk/server/mcp.js');
const z = require('zod/v4');
const { toAsset, toCategory, toTag } = require('./dto');
const { listAssets, findAssetById } = require('./assets');
const { isAllTenants } = require('./tenant');
const { toolsForScopes } = require('./mcp-tool-catalogue');
const mcpWriteTools = require('./mcp-write-tools');
const { registerWriteTools, jsonResult, errorResult } = mcpWriteTools;
const { registerOrganizeTools } = require('./mcp-organize-tools');
const { registerManagementTools } = require('./mcp-management-tools');

/**
 * The tool set of one account.
 *
 * @param {object} db
 * @param {{scope: object, scopes: string[], user: object, tenant: object}} principal
 * @returns {import('@modelcontextprotocol/sdk/server/mcp.js').McpServer}
 */
function createMcpServer(db, principal) {
  const server = new McpServer(
    { name: 'digital-management', version: '1.0.0' },
    { capabilities: { tools: {} } },
  );

  const scope = principal.scope;

  // The catalogue decides what gets registered — not a second list beside
  // it. `catalogueFor` filters by scope the same way the registration used
  // to filter by hand, so a tool that is not in the catalogue cannot be
  // registered, and a tool that is registered is in the catalogue.
  const catalogue = toolsForScopes(principal.scopes);
  /**
   * Metadata for a tool. A token may carry only `write` (no `read`), so a read
   * tool can be absent from the catalogue. The fallback keeps a missing entry
   * from throwing while the tool is being described; `mayUse` is what decides
   * whether the tool is registered at all.
   */
  const catalogueFor = (name) =>
    catalogue.find((tool) => tool.name === name) || {
      name,
      title: name,
      description: '',
    };

  // The scope a tool needs, read from the catalogue rather than written out
  // here. The gates below ask *for a tool* — "may this account use
  // `upload_asset`?" — instead of naming a scope beside the tool. That way a
  // tool cannot be declared with one scope and registered behind another:
  // the gate and the catalogue read the same declaration.
  //
  // `catalogueFor` answers `undefined` for a tool the account may not use,
  // so `mayUse` is false for exactly the tools that are not in the catalogue.
  const mayUse = (name) => catalogue.some((tool) => tool.name === name);

  /**
   * Register a read tool only when the token's scopes include it. A tool that
   * is not in the catalogue must not appear in `tools/list` at all — not just
   * refuse to run — so the gate lives at registration, where it cannot be
   * forgotten by an individual handler.
   */
  const registerReadTool = (name, config, handler) => {
    if (!mayUse(name)) return;
    server.registerTool(name, config, handler);
  };

  // --- Read -----------------------------------------------------------------

  registerReadTool(
    'list_assets',
    {
      title: catalogueFor('list_assets').title,
      description: catalogueFor('list_assets').description,
      inputSchema: {
        q: z.string().optional().describe('按标题、描述或原始文件名搜索'),
        asset_type: z.enum(['image', 'video', 'other']).optional().describe('资产类型'),
        category_id: z.string().optional().describe('分类 id'),
        tag_names: z.string().optional().describe('标签名，逗号分隔，需全部匹配'),
        uploader_id: z.string().optional().describe('上传者 id'),
        source_tool: z.string().optional().describe('来源工具，比如 comfyui'),
        job_id: z.string().optional().describe('上游任务 id'),
        status: z.enum(['ready', 'processing', 'failed', 'deleted']).optional().describe('资产状态'),
        page: z.number().int().min(1).optional().describe('页码，从 1 开始'),
        page_size: z.number().int().min(1).max(100).optional().describe('每页条数，最多 100'),
      },
    },
    async (args) => {
      try {
        // The same filters the HTTP listing answers — the whole set of them.
        // A client that speaks MCP and a client that speak HTTP see the same
        // library; asking a question one of them can answer and the other
        // cannot is the door disagreeing with itself.
        const result = await listAssets(db, scope, {
          q: args.q,
          asset_type: args.asset_type,
          category_id: args.category_id,
          tag_names: args.tag_names,
          uploader_id: args.uploader_id,
          source_tool: args.source_tool,
          job_id: args.job_id,
          status: args.status,
          page: args.page,
          page_size: args.page_size,
        });
        return jsonResult({
          total: result.total,
          page: result.page,
          page_size: result.page_size,
          items: result.items.map(toAsset),
        });
      } catch (error) {
        return errorResult(error.message);
      }
    },
  );

  registerReadTool(
    'get_asset',
    {
      title: catalogueFor('get_asset').title,
      description: catalogueFor('get_asset').description,
      inputSchema: { id: z.string().describe('资产 id') },
    },
    async (args) => {
      try {
        const asset = await findAssetById(db, scope, args.id);
        if (!asset) return errorResult(`There is no asset '${args.id}'`);
        return jsonResult(toAsset(asset));
      } catch (error) {
        return errorResult(error.message);
      }
    },
  );

  registerReadTool(
    'get_asset_workflow',
    {
      title: catalogueFor('get_asset_workflow').title,
      description: catalogueFor('get_asset_workflow').description,
      inputSchema: { id: z.string().describe('资产 id') },
    },
    async (args) => {
      try {
        const asset = await findAssetById(db, scope, args.id);
        if (!asset) return errorResult(`There is no asset '${args.id}'`);
        // The asset's own tenant is the condition, not the caller's scope: a
        // platform administrator who is looking at another tenant's asset
        // reads that tenant's workflow, and nobody else's.
        //
        // The workflow lives in the database rather than on disk — it is a
        // document that came with the asset, not a file that was uploaded —
        // so it is read here as the document it is.
        const row = await db
          .prepare('SELECT workflow_json FROM assets WHERE id = ? AND tenant_id = ?')
          .get(String(asset.id), String(asset.tenant_id));
        const workflow = row && row.workflow_json ? String(row.workflow_json) : null;
        // An asset with no workflow is not a failure — it is an asset with no
        // workflow. Saying so is what lets the model ask a different
        // question instead of assuming the tool is broken.
        if (!workflow) return errorResult('This asset has no workflow');
        // The workflow is a document, and the document is what the tool
        // answers with. Most of them are JSON, and a JSON document the model
        // has to parse out of a string is a document the model will ask
        // about badly — so it is parsed here when it can be.
        //
        // It does not have to be JSON. The HTTP door serves the bytes as
        // they came (`application/octet-stream` when they are not JSON),
        // and a workflow that is not JSON is still the asset's history. So
        // the answer carries the text either way, and says which it is.
        let parsed = null;
        try {
          parsed = JSON.parse(workflow);
        } catch {
          parsed = null;
        }
        return jsonResult({
          id: asset.id,
          title: asset.title,
          source_tool: asset.source_tool,
          is_json: parsed !== null,
          workflow: parsed === null ? workflow : parsed,
        });
      } catch (error) {
        return errorResult(error.message);
      }
    },
  );

  registerReadTool(
    'list_categories',
    {
      title: catalogueFor('list_categories').title,
      description: catalogueFor('list_categories').description,
      inputSchema: {},
    },
    async () => {
      try {
        const categoryWhere = [];
        const categoryParams = [];
        if (!isAllTenants(scope)) {
          categoryWhere.push('c.tenant_id = ?');
          categoryParams.push(scope.tenantId);
        }
        // The WHERE clause is built before the statement, not inside it: a
        // condition that only exists at runtime cannot be audited.
        const categoryWhereSql = categoryWhere.length
          ? `WHERE ${categoryWhere.join(' AND ')}`
          : '';
        const rows = await db
          .prepare(
            `SELECT c.id, c.name, c.slug, c.parent_id, c.description, c.sort_order, c.created_at
               FROM categories c ${categoryWhereSql}
              ORDER BY c.sort_order ASC, c.name ASC -- tenant`,
          )
          .all(...categoryParams);
        return jsonResult({ items: rows.map(toCategory) });
      } catch (error) {
        return errorResult(error.message);
      }
    },
  );

  registerReadTool(
    'list_tags',
    {
      title: catalogueFor('list_tags').title,
      description: catalogueFor('list_tags').description,
      inputSchema: {},
    },
    async () => {
      try {
        const tagWhere = [];
        const tagParams = [];
        if (!isAllTenants(scope)) {
          tagWhere.push('t.tenant_id = ?');
          tagParams.push(scope.tenantId);
        }
        const tagWhereSql = tagWhere.length ? `WHERE ${tagWhere.join(' AND ')}` : '';
        const rows = await db
          .prepare(
            `SELECT t.id, t.name, t.slug, t.color, t.usage_count, t.created_at
               FROM tags t ${tagWhereSql}
              ORDER BY t.usage_count DESC, t.name ASC -- tenant`,
          )
          .all(...tagParams);
        return jsonResult({ items: rows.map(toTag) });
      } catch (error) {
        return errorResult(error.message);
      }
    },
  );

  registerReadTool(
    'get_library_stats',
    {
      title: catalogueFor('get_library_stats').title,
      description: catalogueFor('get_library_stats').description,
      inputSchema: {},
    },
    async () => {
      try {
        const assetWhere = [];
        const assetParams = [];
        if (!isAllTenants(scope)) {
          assetWhere.push('a.tenant_id = ?');
          assetParams.push(scope.tenantId);
        }
        // The statistics describe the **library**, and an asset in the trash
        // is not in the library. Every other read hides it — `list_assets`
        // does, the HTTP list does — so a count that included it would tell
        // the client the library is bigger than it is, and would go *up*
        // every time somebody deleted something.
        assetWhere.push("a.status != 'deleted'");
        const whereSql = assetWhere.length ? `WHERE ${assetWhere.join(' AND ')}` : '';
        const total = await db
          .prepare(`SELECT COUNT(*) AS c FROM assets a ${whereSql} -- tenant`)
          .get(...assetParams);
        const byType = await db
          .prepare(
            `SELECT a.asset_type AS k, COUNT(*) AS c FROM assets a ${whereSql} GROUP BY a.asset_type -- tenant`,
          )
          .all(...assetParams);
        const byStatus = await db
          .prepare(
            `SELECT a.status AS k, COUNT(*) AS c FROM assets a ${whereSql} GROUP BY a.status -- tenant`,
          )
          .all(...assetParams);
        return jsonResult({
          total: Number(total.c),
          by_type: Object.fromEntries(byType.map((row) => [row.k, Number(row.c)])),
          by_status: Object.fromEntries(byStatus.map((row) => [row.k, Number(row.c)])),
          tenant: principal.tenant ? principal.tenant.id : null,
        });
      } catch (error) {
        return errorResult(error.message);
      }
    },
  );

  // --- Write, delete and restore -------------------------------------------
  //
  // The tools that change things live in `mcp-write-tools.js`. They are
  // registered from the same catalogue and behind the same gate as the
  // reads above — the split is where the code lives, not how it is decided.
  registerWriteTools({ server, mayUse, catalogueFor, scope, principal, db });

  // --- Organise ------------------------------------------------------------
  //
  // The tools that shape the library's shape — the categories and the tags.
  // They live in `mcp-organize-tools.js`, behind the same catalogue and the
  // same gate.
  registerOrganizeTools({ server, mayUse, catalogueFor, scope, principal, db });
  registerManagementTools({ server, mayUse, catalogueFor, scope, principal, db });

  return server;
}

module.exports = {
  createMcpServer,
  jsonResult,
  errorResult,
};
