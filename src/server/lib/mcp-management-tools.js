'use strict';
/**
 * MCP tools for the two administrator layers: `manage` covers accounts and
 * token approvals inside one tenant, `platform` covers tenants and platform
 * reads. Every change writes the HTTP door's audit action.
 */

const z = require('zod/v4');
const bcrypt = require('bcryptjs');
const { getConfig } = require('../config');
const { toUser } = require('./dto');
const { isAllTenants } = require('./tenant');
const { writeAudit } = require('./audit');
const { revokeUserSessions } = require('./auth');
const {
  createTenant,
  updateTenant,
  deleteTenant,
} = require('./tenant-registry');
const {
  listRegistrations,
  decideRegistration,
  applicantOf,
} = require('./tenant-registration');
const { platformStats, listAccounts } = require('./platform');
const { notifyAddress } = require('./mailer');
const {
  listMcpTokenRequests,
  decideMcpToken,
  resolveUserByToken,
} = require('./mcp-token-approval');
const { revokeMcpToken } = require('./mcp-tokens');

/** @param {unknown} payload */
function jsonResult(payload) {
  return { content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }] };
}

/** @param {string} message */
function errorResult(message) {
  return { isError: true, content: [{ type: 'text', text: String(message) }] };
}

/**
 * @param {object} db
 * @param {{scope: object, user: object}} principal
 * @param {{action: string, resourceType: string, resourceId?: string, details?: object}} entry
 */
async function audit(db, principal, entry) {
  await writeAudit(db, {
    tenantId: isAllTenants(principal.scope) ? '*' : principal.scope.tenantId,
    userId: principal.user ? principal.user.id : null,
    ip: null,
    ...entry,
  });
}

/** @param {string} value */
function validPassword(value) {
  const password = String(value || '');
  return password.length >= 6;
}

/**
 * The tenant a write lands in. A tenant administrator is confined to their
 * own tenant; a platform administrator may name one explicitly.
 *
 * @param {{tenantId: string, isSuperadmin: boolean}} scope
 * @param {unknown} tenantId
 * @returns {string|null}
 */
function targetTenant(scope, tenantId) {
  if (isAllTenants(scope)) return tenantId ? String(tenantId) : null;
  return scope.tenantId;
}

/**
 * Register the administrator-only tools.
 *
 * @param {object} params
 * @param {import('@modelcontextprotocol/sdk/server/mcp.js').McpServer} params.server
 * @param {(name: string) => boolean} params.mayUse
 * @param {(name: string) => {title: string, description: string}} params.catalogueFor
 * @param {{tenantId: string, isSuperadmin: boolean}} params.scope
 * @param {{user: object}} params.principal
 * @param {object} params.db
 */
function registerManagementTools({ server, mayUse, catalogueFor, scope, principal, db }) {
  const register = (name, schema, handler) => {
    if (!mayUse(name)) return;
    server.registerTool(
      name,
      {
        title: catalogueFor(name).title,
        description: catalogueFor(name).description,
        inputSchema: schema,
      },
      handler,
    );
  };

  // --- Tenant administrator: users and token approvals --------------------
  register('list_users', {
    keyword: z.string().optional().describe('按用户名、邮箱或显示名筛选'),
    role: z.enum(['admin', 'editor', 'viewer', 'superadmin']).optional(),
    status: z.enum(['active', 'disabled']).optional(),
  }, async (args) => {
    try {
      const conditions = [];
      const params = [];
      const tenantId = isAllTenants(scope)
        ? args.tenant_id ? String(args.tenant_id) : null
        : scope.tenantId;
      if (tenantId) {
        conditions.push('tenant_id = ?');
        // tenant-lint: allow the tenant is the caller's scope or one a platform admin named
        params.push(tenantId);
      }
      if (args.keyword) {
        conditions.push('(username LIKE ? OR email LIKE ? OR display_name LIKE ?)');
        const like = `%${args.keyword}%`;
        // tenant-lint: allow the keyword filter follows the tenant condition
        params.push(like, like, like);
      }
      if (args.role) {
        conditions.push('role = ?');
        // tenant-lint: allow the role filter follows the tenant condition
        params.push(args.role);
      }
      if (args.status) {
        conditions.push('is_active = ?');
        // tenant-lint: allow the status filter follows the tenant condition
        params.push(args.status === 'active' ? 1 : 0);
      }
      const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
      // tenant-lint: allow the account list is narrowed to the caller's tenant above
      const rows = await db
        .prepare(`SELECT * FROM users ${where} ORDER BY id ASC LIMIT 200`)
        .all(...params);
      return jsonResult({ items: rows.map(toUser) });
    } catch (error) {
      return errorResult(error.message);
    }
  });

  register('create_user', {
    username: z.string().min(1).describe('用户名，租户内唯一'),
    password: z.string().min(6).describe('初始密码，至少 6 位'),
    role: z.enum(['admin', 'editor', 'viewer']).describe('租户内角色'),
    email: z.string().optional(),
    display_name: z.string().optional(),
    tenant_id: z.string().optional().describe('仅平台管理员可指定'),
  }, async (args) => {
    try {
      if (!validPassword(args.password)) return errorResult('密码至少需要 6 位');
      const tenantId = targetTenant(scope, args.tenant_id);
      if (!tenantId) return errorResult('平台管理员创建用户时必须指定 tenant_id');
      const inserted = await db
        .prepare('INSERT INTO users (tenant_id, username, email, display_name, password_hash, role, is_active) VALUES (?, ?, ?, ?, ?, ?, 1)')
        .run(
          tenantId,
          args.username.trim(),
          args.email || null,
          args.display_name || null,
          await bcrypt.hash(args.password, 10),
          args.role,
        );
      // tenant-lint: allow the row was just created in the resolved tenant
      const row = await db.prepare('SELECT * FROM users WHERE id = ?').get(Number(inserted.insertId ?? inserted.lastInsertRowid));
      await audit(db, principal, {
        action: 'user.created',
        resourceType: 'user',
        resourceId: String(row.id),
        details: { username: row.username, role: row.role },
      });
      return jsonResult(toUser(row));
    } catch (error) {
      return errorResult(error.message);
    }
  });

  register('update_user', {
    id: z.number().int().describe('用户编号（users.id，整数）'),
    role: z.enum(['admin', 'editor', 'viewer']).optional(),
    status: z.enum(['active', 'disabled']).optional(),
    email: z.string().optional(),
    display_name: z.string().optional(),
  }, async (args) => {
    try {
      const row = await db
        // tenant-lint: allow a tenant administrator's query is scoped to their tenant
        .prepare(isAllTenants(scope) ? 'SELECT * FROM users WHERE id = ?' : 'SELECT * FROM users WHERE id = ? AND tenant_id = ?')
        .get(...(isAllTenants(scope) ? [args.id] : [args.id, scope.tenantId]));
      if (!row) return errorResult('No such user in this tenant');
      if (row.role === 'superadmin') return errorResult('平台管理员账号不能通过租户工具修改');
      if (row.role === 'admin' && ((args.role && args.role !== 'admin') || args.status === 'disabled')) {
        const count = await db
          // tenant-lint: allow the count is confined to the account's tenant
          .prepare("SELECT COUNT(*) AS c FROM users WHERE tenant_id = ? AND role = 'admin' AND is_active = 1")
          .get(row.tenant_id);
        if (Number(count.c) <= 1) return errorResult('租户的最后一个管理员不能降级或停用');
      }
      await db
        .prepare('UPDATE users SET role = COALESCE(?, role), is_active = ?, email = ?, display_name = ? WHERE id = ? AND tenant_id = ?')
        .run(
          args.role || null,
          args.status ? (args.status === 'active' ? 1 : 0) : row.is_active,
          args.email === undefined ? row.email : args.email || null,
          args.display_name === undefined ? row.display_name : args.display_name || null,
          row.id,
          row.tenant_id,
        );
      if (args.role || args.status === 'disabled') await revokeUserSessions(db, row.id);
      // tenant-lint: allow the account was scoped to the caller's tenant above
      const updated = await db.prepare('SELECT * FROM users WHERE id = ?').get(row.id);
      await audit(db, principal, {
        action: 'user.updated',
        resourceType: 'user',
        resourceId: String(row.id),
        details: { role: updated.role, status: updated.is_active ? 'active' : 'disabled' },
      });
      return jsonResult(toUser(updated));
    } catch (error) {
      return errorResult(error.message);
    }
  });

  register('delete_user', {
    id: z.number().int().describe('用户编号'),
  }, async (args) => {
    try {
      if (args.id === principal.user.id) return errorResult('不能删除自己');
      const row = await db
        // tenant-lint: allow a tenant administrator's query is scoped to their tenant
        .prepare(isAllTenants(scope) ? 'SELECT * FROM users WHERE id = ?' : 'SELECT * FROM users WHERE id = ? AND tenant_id = ?')
        .get(...(isAllTenants(scope) ? [args.id] : [args.id, scope.tenantId]));
      if (!row) return errorResult('No such user in this tenant');
      if (row.role === 'superadmin') return errorResult('平台管理员账号不能通过租户工具删除');
      if (row.role === 'admin' && row.is_active) {
        const count = await db
          // tenant-lint: allow the count is confined to the account's tenant
          .prepare("SELECT COUNT(*) AS c FROM users WHERE tenant_id = ? AND role = 'admin' AND is_active = 1")
          .get(row.tenant_id);
        if (Number(count.c) <= 1) return errorResult('租户的最后一个管理员不能删除');
      }
      await db.prepare('DELETE FROM users WHERE id = ? AND tenant_id = ?').run(row.id, row.tenant_id);
      await revokeUserSessions(db, row.id);
      await audit(db, principal, {
        action: 'user.deleted',
        resourceType: 'user',
        resourceId: String(row.id),
        details: { username: row.username },
      });
      return jsonResult({ ok: true, id: row.id });
    } catch (error) {
      return errorResult(error.message);
    }
  });

  register('reset_user_password', {
    id: z.number().int().describe('用户编号'),
    new_password: z.string().min(6).describe('新密码，至少 6 位'),
  }, async (args) => {
    try {
      if (!validPassword(args.new_password)) return errorResult('新密码至少需要 6 位');
      const row = await db
        // tenant-lint: allow a tenant administrator's query is scoped to their tenant
        .prepare(isAllTenants(scope) ? 'SELECT * FROM users WHERE id = ?' : 'SELECT * FROM users WHERE id = ? AND tenant_id = ?')
        .get(...(isAllTenants(scope) ? [args.id] : [args.id, scope.tenantId]));
      if (!row) return errorResult('No such user in this tenant');
      if (row.role === 'superadmin') return errorResult('平台管理员密码不能通过租户工具重置');
      await db.prepare('UPDATE users SET password_hash = ? WHERE id = ? AND tenant_id = ?').run(await bcrypt.hash(args.new_password, 10), row.id, row.tenant_id);
      await revokeUserSessions(db, row.id);
      await audit(db, principal, {
        action: 'user.password_reset',
        resourceType: 'user',
        resourceId: String(row.id),
      });
      return jsonResult({ ok: true, id: row.id });
    } catch (error) {
      return errorResult(error.message);
    }
  });

  register('list_mcp_requests', {
    status: z.enum(['pending', 'approved', 'rejected']).optional(),
  }, async (args) => {
    try {
      return jsonResult({ items: await listMcpTokenRequests(db, scope, args.status) });
    } catch (error) {
      return errorResult(error.message);
    }
  });

  register('approve_mcp_request', {
    id: z.string().describe('申请编号'),
    scopes: z.array(z.enum(['read', 'write', 'delete', 'manage', 'platform'])).optional().describe('批准时可收紧的权限'),
  }, async (args) => {
    try {
      const decision = await decideMcpToken(db, args.id, principal.user, {
        action: 'approve',
        scopes: args.scopes,
        scope,
      });
      if (!decision) return errorResult('No pending application with that id');
      await audit(db, principal, {
        action: 'mcp_token.approved',
        resourceType: 'mcp_token',
        resourceId: decision.id,
      });
      return jsonResult(decision);
    } catch (error) {
      return errorResult(error.message);
    }
  });

  register('reject_mcp_request', {
    id: z.string().describe('申请编号'),
    reason: z.string().optional(),
  }, async (args) => {
    try {
      const decision = await decideMcpToken(db, args.id, principal.user, {
        action: 'reject',
        reason: args.reason,
        scope,
      });
      if (!decision) return errorResult('No pending application with that id');
      await audit(db, principal, {
        action: 'mcp_token.rejected',
        resourceType: 'mcp_token',
        resourceId: decision.id,
      });
      return jsonResult(decision);
    } catch (error) {
      return errorResult(error.message);
    }
  });

  // --- Platform administrator: tenants and platform-wide reads ------------
  register('list_tenants', {}, async () => {
    try {
      // tenant-lint: allow a platform administrator reads every tenant
      const items = await db
        .prepare('SELECT id, name, slug, status, created_at FROM tenants ORDER BY name ASC')
        .all();
      return jsonResult({ items });
    } catch (error) {
      return errorResult(error.message);
    }
  });

  register('create_tenant', {
    name: z.string().min(2).describe('租户名称'),
    slug: z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/).describe('小写 ASCII 标识'),
    id: z.string().optional().describe('可选整数以外的租户 id，默认使用 slug'),
  }, async (args) => {
    try {
      const tenant = await createTenant(db, { name: args.name, slug: args.slug, id: args.id || args.slug, status: 'active' });
      await audit(db, principal, {
        action: 'platform.tenant.created',
        resourceType: 'tenant',
        resourceId: tenant.id,
        details: { name: tenant.name, slug: tenant.slug },
      });
      return jsonResult(tenant);
    } catch (error) {
      return errorResult(error.message);
    }
  });

  register('update_tenant', {
    id: z.string().describe('租户 id'),
    name: z.string().optional(),
    slug: z.string().optional(),
    status: z.enum(['active', 'suspended']).optional(),
  }, async (args) => {
    try {
      const tenant = await updateTenant(db, args.id, {
        ...(args.name ? { name: args.name } : {}),
        ...(args.slug ? { slug: args.slug } : {}),
        ...(args.status ? { status: args.status } : {}),
      });
      await audit(db, principal, {
        action: 'platform.tenant.updated',
        resourceType: 'tenant',
        resourceId: tenant.id,
      });
      return jsonResult(tenant);
    } catch (error) {
      return errorResult(error.message);
    }
  });

  register('delete_tenant', {
    id: z.string().describe('租户 id'),
  }, async (args) => {
    try {
      const result = await deleteTenant(db, args.id, { storageDir: getConfig().storageDir });
      await audit(db, principal, {
        action: 'platform.tenant.deleted',
        resourceType: 'tenant',
        resourceId: result.tenant.id,
        details: { name: result.tenant.name },
      });
      return jsonResult({ ok: true, tenant: result.tenant });
    } catch (error) {
      return errorResult(error.message);
    }
  });

  register('list_tenant_registrations', {
    status: z.enum(['pending', 'approved', 'rejected']).optional(),
  }, async (args) => {
    try {
      return jsonResult({ items: await listRegistrations(db, args.status) });
    } catch (error) {
      return errorResult(error.message);
    }
  });

  const notifyApplicant = async (registration) => {
    const applicant = await applicantOf(db, registration.id);
    if (!applicant) return;
    await notifyAddress(db, applicant.admin_email, {
      subject: registration.status === 'approved' ? '租户注册申请已批准' : '租户注册申请未通过',
      text:
        registration.status === 'approved'
          ? `${registration.name} 已开通，请用申请时的账号密码从租户门登录。`
          : `${registration.name} 未通过：${registration.reject_reason || '未说明原因'}`,
    });
  };

  register('approve_tenant_registration', {
    id: z.string().describe('注册申请编号'),
  }, async (args) => {
    try {
      const decision = await decideRegistration(db, args.id, principal.user, { action: 'approve' });
      if (!decision) return errorResult('No pending registration with that id');
      await notifyApplicant(decision);
      return jsonResult(decision);
    } catch (error) {
      return errorResult(error.message);
    }
  });

  register('reject_tenant_registration', {
    id: z.string().describe('注册申请编号'),
    reason: z.string().optional(),
  }, async (args) => {
    try {
      const decision = await decideRegistration(db, args.id, principal.user, {
        action: 'reject',
        reason: args.reason,
      });
      if (!decision) return errorResult('No pending registration with that id');
      await notifyApplicant(decision);
      return jsonResult(decision);
    } catch (error) {
      return errorResult(error.message);
    }
  });

  register('platform_stats', {}, async () => {
    try {
      return jsonResult(await platformStats(db));
    } catch (error) {
      return errorResult(error.message);
    }
  });

  register('list_platform_accounts', {
    keyword: z.string().optional(),
    role: z.string().optional(),
    status: z.enum(['active', 'disabled']).optional(),
  }, async (args) => {
    try {
      return jsonResult(await listAccounts(db, {
        keyword: args.keyword,
        role: args.role,
        status: args.status,
      }));
    } catch (error) {
      return errorResult(error.message);
    }
  });

  register('resolve_token_binding', {
    token: z.string().describe('已批准的 MCP 令牌明文'),
  }, async (args) => {
    try {
      const bound = await resolveUserByToken(db, args.token);
      if (!bound) return errorResult('No approved token matches that value');
      return jsonResult(bound);
    } catch (error) {
      return errorResult(error.message);
    }
  });
}

module.exports = { registerManagementTools };
