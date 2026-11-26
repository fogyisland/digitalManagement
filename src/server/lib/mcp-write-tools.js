'use strict';

/**
 * MCP 那扇门里**会改东西**的工具。
 *
 * ## 为什么这些另立一个文件
 *
 * MCP 的工具分两半：一半是**看**（列出资产、读详情、列出分类和标签、看统计），
 * 一半是**改**（上传、改字段、删除、复原）。
 *
 * 读的工具是给模型找东西用的，改的工具是给模型动手用的——它们的差别不只是
 * 权限，是**后果**。改的那一半要问「能不能做」、要写审计、要在失败时把理由
 * 说给模型听。放在一个文件里，改的那一半挤出了五百行的门槛，而门槛就在
 * 契约护栏里。
 *
 * 所以按**后果**分：看的在 `mcp-tools.js`，改的在这里。
 *
 * ## 门槛不是随便定的
 *
 * 那一半被拆出去，不是因为它长，而是因为**改东西的工具值得单独看一遍**。
 * 一个 AI 客户端删掉了什么、写了哪条审计、失败时说了什么——这些是这个文件
 * 的全部内容。把它和「列出分类」放在一起，那些代码就会在读的时候被跳过。
 *
 * ## 为什么调用方一个都不用改
 *
 * `mcp-tools.js` 把这里的函数**原样再导出**一遍。`createMcpServer` 还是从
 * 同一个地方拿东西，接口没有变。
 */

const z = require('zod/v4');
const { getConfig } = require('../config');
const { toAsset } = require('./dto');
const {
  findAssetById,
  processUpload,
  updateAsset,
  softDeleteAsset,
  restoreAsset,
  permanentlyDeleteAsset,
} = require('./assets');
const { resolveWriteTenant } = require('./tenant');
const { fetchRemoteFile } = require('./net');
const { writeAudit } = require('./audit');

/**
 * A tool result holding a JSON payload.
 *
 * @param {unknown} payload
 * @returns {{content: Array<{type: string, text: string}>}}
 */
function jsonResult(payload) {
  return { content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }] };
}

/**
 * A tool result that reports a failure to the client.
 *
 * A tool that fails answers with the reason rather than an exception, so the
 * model can read what went wrong and try again.
 *
 * @param {string} message
 * @returns {{isError: boolean, content: Array<{type: string, text: string}>}}
 */
function errorResult(message) {
  return { isError: true, content: [{ type: 'text', text: String(message) }] };
}

/**
 * Write one change into the audit trail.
 *
 * ## Why the MCP door needs this
 *
 * The HTTP door writes a trail entry for every change it makes. The MCP
 * door changed the same things — an upload, an edit, a delete — and wrote
 * nothing.
 *
 * That gap is not visible from the outside. The change happens, the client
 * gets its answer, the interface shows the asset is gone. There is no
 * failure to notice; there is only a missing record. And this is the door
 * an AI client talks to: one that deletes things without a person deciding
 * to, uploads without a person naming the file, and runs on a schedule
 * nobody watches. A tenant administrator asking "who deleted this asset?"
 * got an answer for the HTTP door and nothing at all for this one.
 *
 * The action names are the ones the HTTP door uses — the same change has to
 * read the same way in the trail whichever door made it.
 *
 * The tenant comes from the scope the change was made in, and the account
 * from the principal — so an entry cannot end up in a tenant the change did
 * not happen in, and it names who made it.
 *
 * @param {object} db
 * @param {{scope: object, user: object}} principal
 * @param {{action: string, resourceType: string, resourceId?: string, details?: object}} entry
 * @returns {Promise<void>}
 */
async function auditChange(db, principal, entry) {
  const scope = principal.scope;
  await writeAudit(db, {
    tenantId: scope && scope.tenantId ? scope.tenantId : null,
    userId: principal.user ? principal.user.id : null,
    ...entry,
  });
}

/**
 * Register the tools that change things.
 *
 * A tool the account may not use is not registered at all, so it does not
 * appear in the tool list and cannot be called.
 *
 * @param {object} params
 * @param {import('@modelcontextprotocol/sdk/server/mcp.js').McpServer} params.server
 * @param {(name: string) => boolean} params.mayUse
 * @param {(name: string) => {title: string, description: string}} params.catalogueFor
 * @param {{tenantId: string, isSuperadmin: boolean}} params.scope
 * @param {{user: object}} params.principal
 * @param {object} params.db
 * @returns {void}
 */
function registerWriteTools({ server, mayUse, catalogueFor, scope, principal, db }) {
  // --- Write ----------------------------------------------------------------

  if (mayUse('upload_asset')) {
    server.registerTool(
      'upload_asset',
      {
        title: catalogueFor('upload_asset').title,
        description: catalogueFor('upload_asset').description,
        inputSchema: {
          filename: z.string().describe('文件名，带扩展名'),
          mime_type: z.string().optional().describe('MIME 类型，默认按文件名推断'),
          content_base64: z.string().optional().describe('文件内容的 base64'),
          url: z.string().optional().describe('文件地址，由服务器下载'),
          title: z.string().optional().describe('标题'),
          description: z.string().optional().describe('描述'),
          category_id: z.string().optional().describe('分类 id'),
          tag_names: z.string().optional().describe('标签名，逗号分隔'),
          source_tool: z.string().optional().describe('来源工具名'),
          prompt: z.string().optional().describe('生成提示词'),
        },
      },
      async (args) => {
        try {
          if (!args.content_base64 && !args.url) {
            return errorResult('Give either content_base64 or url');
          }
          let file;
          if (args.content_base64) {
            const buffer = Buffer.from(args.content_base64, 'base64');
            if (!buffer.length) return errorResult('The content is empty');
            file = {
              buffer,
              originalname: args.filename,
              mimetype: args.mime_type || 'application/octet-stream',
              size: buffer.length,
            };
          } else {
            file = await fetchRemoteFile(args.url, getConfig().maxFileSize);
            if (args.filename) file.originalname = args.filename;
          }
          // A write lands in one concrete tenant. A platform administrator's
          // token reaches every tenant until the request narrows it with
          // `X-Tenant`, and a write that names no tenant would leave an
          // orphan row that no tenant administrator can read or delete.
          const tenantId = await resolveWriteTenant(db, scope);
          const result = await processUpload({
            db,
            storageDir: getConfig().storageDir,
            file,
            ownerId: principal.user.id,
            source: 'mcp',
            extra: {
              source_tool: args.source_tool || 'mcp',
              prompt: args.prompt || null,
              title: args.title || null,
              description: args.description || null,
              category_id: args.category_id || null,
              tag_names: args.tag_names || null,
            },
            tenantId,
          });
          await auditChange(db, principal, {
            action: 'asset.created',
            resourceType: 'asset',
            resourceId: result.asset.id,
            details: {
              title: result.asset.title,
              source: 'mcp',
              duplicate: Boolean(result.duplicate),
            },
          });
          return jsonResult({ duplicate: result.duplicate, asset: toAsset(result.asset) });
        } catch (error) {
          return errorResult(error.message);
        }
      },
    );

    server.registerTool(
      'update_asset',
      {
        title: catalogueFor('update_asset').title,
        description: catalogueFor('update_asset').description,
        inputSchema: {
          id: z.string().describe('资产 id'),
          title: z.string().optional().describe('新标题'),
          description: z.string().optional().describe('新描述'),
          category_id: z.string().optional().describe('新分类 id'),
          tag_names: z.string().optional().describe('新标签名，逗号分隔'),
          status: z.enum(['ready', 'processing', 'failed']).optional().describe('新状态'),
          // The metadata is free-form — the parameters the file was produced
          // with. It is a record, so it is typed as one: any JSON value the
          // client wants to record.
          metadata: z.record(z.string(), z.unknown()).optional().describe('产出这张图时用到的参数'),
        },
      },
      async (args) => {
        try {
          const asset = await findAssetById(db, scope, args.id);
          if (!asset) return errorResult(`There is no asset '${args.id}'`);
          const updated = await updateAsset(db, scope, asset, {
            title: args.title,
            description: args.description,
            category_id: args.category_id,
            tag_names: args.tag_names,
            status: args.status,
            metadata: args.metadata,
          });
          await auditChange(db, principal, {
            action: 'asset.updated',
            resourceType: 'asset',
            resourceId: asset.id,
            details: { title: updated.title },
          });
          return jsonResult(toAsset(updated));
        } catch (error) {
          return errorResult(error.message);
        }
      },
    );
  }

  // --- Delete ---------------------------------------------------------------

  if (mayUse('delete_asset')) {
    server.registerTool(
      'delete_asset',
      {
        title: catalogueFor('delete_asset').title,
        description: catalogueFor('delete_asset').description,
        inputSchema: {
          id: z.string().describe('资产 id'),
          permanent: z.boolean().optional().describe('是否彻底删除，默认否'),
        },
      },
      async (args) => {
        try {
          const asset = await findAssetById(db, scope, args.id);
          if (!asset) return errorResult(`There is no asset '${args.id}'`);
          if (args.permanent) {
            await permanentlyDeleteAsset(db, getConfig().storageDir, scope, asset);
            await auditChange(db, principal, {
              action: 'asset.deleted',
              resourceType: 'asset',
              resourceId: asset.id,
              details: { title: asset.title, permanent: true },
            });
            return jsonResult({ deleted: asset.id, permanent: true });
          }
          const updated = await softDeleteAsset(db, scope, asset);
          await auditChange(db, principal, {
            action: 'asset.deleted',
            resourceType: 'asset',
            resourceId: asset.id,
            details: { title: asset.title, permanent: false },
          });
          return jsonResult({ deleted: updated.id, permanent: false, asset: toAsset(updated) });
        } catch (error) {
          return errorResult(error.message);
        }
      },
    );
  }

  // --- Restore --------------------------------------------------------------
  //
  // The way back out of the trash.
  //
  // `delete_asset` promises it in its own description: a soft delete keeps
  // the row and the file, "so the asset can be restored". Through HTTP it
  // could be — `POST /assets/:id/restore`. Through MCP there was no tool
  // that did it, so the promise in the tool's own description was one the
  // MCP door could not keep: an asset deleted through MCP was gone for
  // good, while the same asset deleted through HTTP was one call away.
  //
  // The scope is `delete`, the same one the HTTP route asks for — restoring
  // is undoing a deletion, and whoever may delete may undo it.
  if (mayUse('restore_asset')) {
    server.registerTool(
      'restore_asset',
      {
        title: catalogueFor('restore_asset').title,
        description: catalogueFor('restore_asset').description,
        inputSchema: {
          id: z.string().describe('资产 id'),
        },
      },
      async (args) => {
        try {
          const asset = await findAssetById(db, scope, args.id);
          if (!asset) return errorResult(`There is no asset '${args.id}'`);
          // The same refusal the HTTP route gives: an asset that is not in
          // the trash cannot be brought back from it. Restoring an asset
          // that is already live would reset its status to `ready` — which
          // is a change nobody asked for.
          if (asset.status !== 'deleted') {
            return errorResult('The asset is not in the trash');
          }
          const restored = await restoreAsset(db, scope, asset);
          await auditChange(db, principal, {
            action: 'asset.restored',
            resourceType: 'asset',
            resourceId: asset.id,
            details: { title: restored.title },
          });
          return jsonResult({ restored: restored.id, asset: toAsset(restored) });
        } catch (error) {
          return errorResult(error.message);
        }
      },
    );
  }
}

module.exports = {
  registerWriteTools,
  jsonResult,
  errorResult,
  auditChange,
};
