/**
 * 写之前，先问一句「这个角色能不能做这件事」。
 *
 * 两道门，各问一件事：
 *
 *   - **角色**：这个账号的角色够不够格。后端按角色分两级——写要 editor 及
 *     以上，删要 admin 及以上（见 `role-gate.js`）。
 *   - **租户**：写入落到哪。平台管理员没选租户时没有落点，后端会拒
 *     （`TENANT_REQUIRED`）。这是 `useTenantWrite` 问的那件事。
 *
 * 页面之前只问了第二道，于是**角色**这一道没人问：一个 viewer 在界面上
 * 看得见可点的「新建」「删除」，点下去才撞上 403。这个 hook 把两道门合
 * 成一个回答，页面问一次就够。
 *
 * 判定本身不依赖 React，所以护栏能直接验。
 */

import { useAuthStore } from '@/stores/authStore';
import { useTenantWrite } from './useTenantWrite';

/** 角色不够时的说法——按动作分开，因为两件不同的事。 */
export const ROLE_WRITE_HINT = '这个操作需要 editor 及以上的角色。';
export const ROLE_DELETE_HINT = '这个操作需要租户管理员（admin）权限。';

export interface RoleWriteState {
  /** 现在能不能写。 */
  canWrite: boolean;
  /** 现在能不能删。 */
  canDelete: boolean;
  /** 不能写的时候，为什么、怎么办；能写的时候是 null。 */
  hint: string | null;
  /** 不能删的时候，为什么、怎么办；能删的时候是 null。 */
  deleteHint: string | null;
}

/**
 * 把两道门读成一个回答。
 *
 * @returns 能不能写、能不能删，以及各自的说法
 */
export function useRoleWrite(): RoleWriteState {
  const role = useAuthStore((s) => s.user?.role);
  const { canWrite: tenantWritable, hint: tenantHint } = useTenantWrite();
  return roleWriteState(role, tenantWritable, tenantHint);
}

/**
 * 判定本身——不依赖 React，所以能被护栏直接验。
 *
 * 规则：
 *
 *   - 写要 editor 及以上（editor / admin / superadmin）；
 *   - 删要 admin 及以上（admin / superadmin）。
 *
 * 租户那道门（`useTenantWrite`）在这里是**叠加**的：角色够但没选租户，
 * 一样写不了——那是另一个原因，提示也是另一个说法。
 *
 * @param role 当前账号的角色；null 表示没有账号
 * @param tenantWritable 租户那道门的答案（`useTenantWrite().canWrite`）
 * @param tenantHint 租户那道门的说法
 * @returns 能不能写、能不能删，以及各自的说法
 */
export function roleWriteState(
  role: string | null | undefined,
  tenantWritable: boolean,
  tenantHint: string | null = null,
): RoleWriteState {
  const canWriteByRole = role === 'editor' || role === 'admin' || role === 'superadmin';
  const canDeleteByRole = role === 'admin' || role === 'superadmin';

  const canWrite = canWriteByRole && tenantWritable;
  const canDelete = canDeleteByRole && tenantWritable;

  return {
    canWrite,
    canDelete,
    // The tenant comes first: it is the reason the button is dead when the
    // role is fine, and saying "pick a tenant" is what unblocks the person.
    hint: !tenantWritable ? tenantHint : canWriteByRole ? null : ROLE_WRITE_HINT,
    deleteHint: !tenantWritable ? tenantHint : canDeleteByRole ? null : ROLE_DELETE_HINT,
  };
}
