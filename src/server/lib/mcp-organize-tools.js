'use strict';

/**
 * MCP 那扇门里**整理库**的工具：分类和标签的增、改、删。
 *
 * ## 为什么这些另立一个文件
 *
 * MCP 的工具分三半：一半是**看**（`mcp-tools.js`），一半是**改资产**
 * （`mcp-write-tools.js`），这一半是**整理**——给库添上分类和标签，或者
 * 撤下来。
 *
 * 分开的理由还是**后果**。改资产会动文件、动状态、动回收站；整理只动两行
 * 目录数据，但目录数据是**界面读的东西**：界面上每个资产旁边那个分类
 * 标签，底下就是这两张表。一个 AI 客户端把分类删错了，界面上当场就看得出来。
 *
 * 而且这一半的规则比资产那半多：**slug 是身份**（两个分类不能同名），
**删除要先解绑**（先摘掉资产和子分类的引用，再删行）。规则多���一份文件
 * 放得下，而且值得单独看一遍。
 *
 * ## 语义要跟 HTTP 那扇门一模一样
 *
 * `POST /api/v1/categories`、`PUT /api/v1/categories/:id`、
 * `DELETE /api/v1/categories/:id`——以及标签的那三扇——才是真正在写库
 * 的地方。这里的工具是那几扇门的**同一个动作**，不是一份��似的实现：
 *
 *   - 写入落在**一个具体的租户**里（`resolveWriteTenant`）；
 *   - 名字过一遍 `slugify`，slug 是身份，重了要报错；
 *   - 改名要同时改 slug；标签只有名字真变了才改 slug；
 *   - 删分类前先把资产的 `category_id` 和子分类的 `parent_id` 摘成 NULL；
 *   - 删标签前先把 `asset_tags` 里的关联删掉；
 *   - 审计动作的名字和 HTTP 那扇门一样：`category.*` 和 `tag.*`。
 *
 * 两扇门改的是同一个库，所以改出来的东西必须长得一样——不然一个用 HTTP
 * 读东西的客户端看不见 AI 客户端做了什么。
 *
 * ## 为什么改名要小心
 *
 * slug 是身份的来源。分类的 slug 被别的表引用（虽然本库里主要是名字，
 * 但接口对外暴露的 slug 是稳定标识），所以改名字要连带改 slug，而且要
 * 一次改完——中间状态会让并发的两个客户端看到两个不同的分类。
 */

const z = require('zod/v4');
const { nanoid } = require('nanoid');
const { toCategory, toTag } = require('./dto');
const { slugify, parsePositiveInt } = require('./util');
const { resolveWriteTenant } = require('./tenant');
const { databaseErrorBody } = require('./error-response');
const { jsonResult, errorResult, auditChange } = require('./mcp-write-tools');

/**
 * The message a duplicate slug earns.
 *
 * The driver says which value was taken, and the model can read the message
 * and try another name. So the reason is published; the schema behind it is
 * not.
 *
 * @param {unknown} error the driver's error
 * @returns {string}
 */
function duplicateMessage(error) {
  const body = databaseErrorBody(error, 'The value could not be saved');
  return body && body.detail ? body.detail : 'The value could not be saved';
}

/**
 * Register the tools that organise the library.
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
function registerOrganizeTools({ server, mayUse, catalogueFor, scope, principal, db }) {
  // --- Categories -----------------------------------------------------------

  if (mayUse('create_category')) {
    server.registerTool(
      'create_category',
      {
        title: catalogueFor('create_category').title,
        description: catalogueFor('create_category').description,
        inputSchema: {
          name: z.string().describe('分类名称'),
          parent_id: z.string().optional().describe('父分类 id'),
          description: z.string().optional().describe('分类描述'),
          sort_order: z.number().int().optional().describe('排序，越小越靠前'),
        },
      },
      async (args) => {
        try {
          if (!args.name) return errorResult('Give the category a name');
          const id = nanoid();
          // A write lands in one concrete tenant — see `resolveWriteTenant`.
          const tenantId = await resolveWriteTenant(db, scope);
          try {
            await db
              .prepare(
                'INSERT INTO categories (id, tenant_id, name, slug, parent_id, description, sort_order) VALUES (?, ?, ?, ?, ?, ?, ?)',
              )
              .run(
                id,
                tenantId,
                String(args.name),
                slugify(args.name),
                args.parent_id || null,
                args.description || null,
                parsePositiveInt(args.sort_order, 0, 1e6),
              );
          } catch (error) {
            // A duplicate slug is the caller's mistake, and the driver says
            // which value was taken. Anything else is the server's, and its
            // message names the schema — so it is not published.
            return errorResult(duplicateMessage(error));
          }
          const row = await db
            .prepare('SELECT * FROM categories WHERE id = ? AND tenant_id = ?')
            .get(id, tenantId);
          await auditChange(db, principal, {
            action: 'category.created',
            resourceType: 'category',
            resourceId: id,
            details: { name: String(args.name) },
          });
          return jsonResult(toCategory(row));
        } catch (error) {
          return errorResult(error.message);
        }
      },
    );
  }

  if (mayUse('update_category')) {
    server.registerTool(
      'update_category',
      {
        title: catalogueFor('update_category').title,
        description: catalogueFor('update_category').description,
        inputSchema: {
          id: z.string().describe('分类 id'),
          name: z.string().optional().describe('新名称'),
          parent_id: z.string().optional().describe('新父分类 id'),
          description: z.string().optional().describe('新描述'),
          sort_order: z.number().int().optional().describe('新排序'),
        },
      },
      async (args) => {
        try {
          // A write lands in one concrete tenant — see `resolveWriteTenant`.
          const tenantId = await resolveWriteTenant(db, scope);
          const category = await db
            .prepare('SELECT * FROM categories WHERE id = ? AND tenant_id = ?')
            .get(args.id, tenantId);
          if (!category) return errorResult(`There is no category '${args.id}'`);
          const { name, parent_id, description, sort_order } = args;
          // The name and the slug go together: the slug is derived from the
          // name, so a rename that left the slug behind would leave two
          // identities for one category.
          //
          // The other fields keep their value when they are not given — a
          // rename that says nothing about the description must not wipe it.
          await db
            .prepare(
              `UPDATE categories SET name = COALESCE(?, name), slug = COALESCE(?, slug), parent_id = ?,
               description = ?, sort_order = COALESCE(?, sort_order) WHERE id = ? AND tenant_id = ?`,
            )
            .run(
              name || null,
              name ? slugify(name) : null,
              parent_id !== undefined ? parent_id : category.parent_id,
              description !== undefined ? description : category.description,
              sort_order === undefined || sort_order === null
                ? null
                : parsePositiveInt(sort_order, 0, 1e6),
              category.id,
              tenantId,
            );
          const row = await db
            .prepare('SELECT * FROM categories WHERE id = ? AND tenant_id = ?')
            .get(category.id, tenantId);
          await auditChange(db, principal, {
            action: 'category.updated',
            resourceType: 'category',
            resourceId: category.id,
            details: { name: row ? row.name : category.name },
          });
          return jsonResult(toCategory(row));
        } catch (error) {
          return errorResult(error.message);
        }
      },
    );
  }

  if (mayUse('delete_category')) {
    server.registerTool(
      'delete_category',
      {
        title: catalogueFor('delete_category').title,
        description: catalogueFor('delete_category').description,
        inputSchema: {
          id: z.string().describe('分类 id'),
        },
      },
      async (args) => {
        try {
          const tenantId = await resolveWriteTenant(db, scope);
          const category = await db
            .prepare('SELECT * FROM categories WHERE id = ? AND tenant_id = ?')
            .get(args.id, tenantId);
          if (!category) return errorResult(`There is no category '${args.id}'`);
          // Detach the category from its assets and children instead of
          // leaving dangling references behind. A category that is gone but
          // still named by an asset is a row the interface cannot render.
          // Detach the category from its assets and children instead of
          // leaving dangling references behind. A category that is gone but
          // still named by an asset is a row the interface cannot render.
          await db
            .prepare('UPDATE assets SET category_id = NULL WHERE tenant_id = ? AND category_id = ?')
            .run(tenantId, category.id);
          await db
            .prepare('UPDATE categories SET parent_id = NULL WHERE tenant_id = ? AND parent_id = ?')
            .run(tenantId, category.id);
          await db
            .prepare('DELETE FROM categories WHERE id = ? AND tenant_id = ?')
            .run(category.id, tenantId);
          await auditChange(db, principal, {
            action: 'category.deleted',
            resourceType: 'category',
            resourceId: category.id,
            details: { name: category.name },
          });
          return jsonResult({ deleted: category.id });
        } catch (error) {
          return errorResult(error.message);
        }
      },
    );
  }

  // --- Tags -----------------------------------------------------------------

  if (mayUse('create_tag')) {
    server.registerTool(
      'create_tag',
      {
        title: catalogueFor('create_tag').title,
        description: catalogueFor('create_tag').description,
        inputSchema: {
          name: z.string().describe('标签名称'),
          color: z.string().optional().describe('颜色，比如 #ff0000'),
          description: z.string().optional().describe('标签描述'),
        },
      },
      async (args) => {
        try {
          if (!args.name) return errorResult('Give the tag a name');
          const id = nanoid();
          const tenantId = await resolveWriteTenant(db, scope);
          try {
            await db
              .prepare(
                'INSERT INTO tags (id, tenant_id, name, slug, color, description) VALUES (?, ?, ?, ?, ?, ?)',
              )
              .run(
                id,
                tenantId,
                String(args.name),
                slugify(args.name),
                args.color || null,
                args.description || null,
              );
          } catch (error) {
            return errorResult(duplicateMessage(error));
          }
          const row = await db
            .prepare('SELECT * FROM tags WHERE id = ? AND tenant_id = ?')
            .get(id, tenantId);
          await auditChange(db, principal, {
            action: 'tag.created',
            resourceType: 'tag',
            resourceId: id,
            details: { name: String(args.name) },
          });
          return jsonResult(toTag(row));
        } catch (error) {
          return errorResult(error.message);
        }
      },
    );
  }

  if (mayUse('update_tag')) {
    server.registerTool(
      'update_tag',
      {
        title: catalogueFor('update_tag').title,
        description: catalogueFor('update_tag').description,
        inputSchema: {
          id: z.string().describe('标签 id'),
          name: z.string().optional().describe('新名称'),
          color: z.string().optional().describe('新颜色'),
          description: z.string().optional().describe('新描述'),
        },
      },
      async (args) => {
        try {
          const tenantId = await resolveWriteTenant(db, scope);
          const tag = await db
            .prepare('SELECT * FROM tags WHERE id = ? AND tenant_id = ?')
            .get(args.id, tenantId);
          if (!tag) return errorResult(`There is no tag '${args.id}'`);
          const { name, color, description } = args;
          // The slug follows the name, but only when the name really
          // changed: rewriting the slug on every edit would change the
          // identity of a tag nobody renamed.
          if (name !== undefined && name !== null && String(name) !== tag.name) {
            try {
              await db
                .prepare('UPDATE tags SET name = ?, slug = ? WHERE id = ? AND tenant_id = ?')
                .run(String(name), slugify(name), tag.id, tenantId);
            } catch (error) {
              return errorResult(duplicateMessage(error));
            }
          }
          if (color !== undefined) {
            await db
              .prepare('UPDATE tags SET color = ? WHERE id = ? AND tenant_id = ?')
              .run(color || null, tag.id, tenantId);
          }
          if (description !== undefined) {
            await db
              .prepare('UPDATE tags SET description = ? WHERE id = ? AND tenant_id = ?')
              .run(description || null, tag.id, tenantId);
          }
          const row = await db
            .prepare('SELECT * FROM tags WHERE id = ? AND tenant_id = ?')
            .get(tag.id, tenantId);
          await auditChange(db, principal, {
            action: 'tag.updated',
            resourceType: 'tag',
            resourceId: tag.id,
            details: { name: row ? row.name : tag.name },
          });
          return jsonResult(toTag(row));
        } catch (error) {
          return errorResult(error.message);
        }
      },
    );
  }

  if (mayUse('delete_tag')) {
    server.registerTool(
      'delete_tag',
      {
        title: catalogueFor('delete_tag').title,
        description: catalogueFor('delete_tag').description,
        inputSchema: {
          id: z.string().describe('标签 id'),
        },
      },
      async (args) => {
        try {
          const tenantId = await resolveWriteTenant(db, scope);
          const tag = await db
            .prepare('SELECT * FROM tags WHERE id = ? AND tenant_id = ?')
            .get(args.id, tenantId);
          if (!tag) return errorResult(`There is no tag '${args.id}'`);
          // The links go first: an `asset_tags` row pointing at a tag that
          // is gone is a row that names nothing.
          // The links go first: an `asset_tags` row pointing at a tag that
          // is gone is a row that names nothing.
          await db
            .prepare('DELETE FROM asset_tags WHERE tenant_id = ? AND tag_id = ?')
            .run(tenantId, tag.id);
          await db.prepare('DELETE FROM tags WHERE id = ? AND tenant_id = ?').run(tag.id, tenantId);
          await auditChange(db, principal, {
            action: 'tag.deleted',
            resourceType: 'tag',
            resourceId: tag.id,
            details: { name: tag.name },
          });
          return jsonResult({ deleted: tag.id });
        } catch (error) {
          return errorResult(error.message);
        }
      },
    );
  }
}

module.exports = {
  registerOrganizeTools,
};
