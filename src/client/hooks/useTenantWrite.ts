/**
 * 写入之前，先问一句「现在能写吗」。
 *
 * 平台管理员的账号不属于任何租户：不选租户时，他看到的是**整个平台**，而
 * 写入必须落到**某一个租户**——一行数据总得有个主人。后端会拒这种写入
 * （`TENANT_REQUIRED`），所以前端也得知道这件事：与其把一个注定失败的
 * 按钮摆在那儿，不如把它按住，并告诉人怎么才能写。
 *
 * 规则只有一条：**平台管理员 + 没选租户 = 不能写**。别的账号都有自己
 * 那个租户，写入的落点就是它，不需要多问一句。
 *
 * 租户是谁、选中没选中，都在两个 store 里；这个 hook 只是把这两件事
 * 读成一个「能写 / 不能写」的回答。
 */

import { useAuthStore } from '@/stores/authStore';
import { useTenantStore } from '@/stores/tenantStore';

/** 不能写的时候，告诉人怎么办。 */
export const TENANT_WRITE_HINT = '先在左上角选中一个租户，再写入。';

/**
 * 租户清单取不到的时候，告诉人**那件事**。
 *
 * 清单取不到的时候，「去左上角选一个租户」是**办不到**的建议：那个
 * 下拉框里什么都没有。指出真正坏掉的那一件，人才知道该重试、该看后端，
 * 而不是对着一个空下拉框反复点。
 */
export const TENANT_LIST_FAILED_HINT = '租户清单没有取到，修复后才能写入。请重试租户清单。';

export interface TenantWriteState {
  /** 现在能不能写。 */
  canWrite: boolean;
  /** 不能写的时候，为什么、怎么办；能写的时候是 null。 */
  hint: string | null;
}

/**
 * 判定本身——不依赖 React，所以能被护栏直接验。
 *
 * 规则只有一条：**平台管理员 + 没选租户 = 不能写**。别的账号都有自己
 * 那个租户，写入的落点就是它，不需要多问一句。
 *
 * 清单坏了的时候，理由要说清单——不是「没选租户」。
 *
 * @param isSuperadmin 当前账号是不是平台管理员
 * @param tenantId 当前选中的租户；null 表示没选
 * @param listError 租户清单取回时的失败原因；null 表示清单是好的
 * @returns 能不能写，以及不能写时的说法
 */
export function tenantWriteState(
  isSuperadmin: boolean,
  tenantId: string | null,
  listError: string | null = null,
): TenantWriteState {
  const canWrite = !(isSuperadmin && !tenantId);
  if (canWrite) return { canWrite, hint: null };

  // 清单坏着的时候，坏的是清单——说「去选租户」只会把人送到一个空的
  // 下拉框前面，而那个下拉框正是坏掉的东西本身。
  if (listError) return { canWrite, hint: TENANT_LIST_FAILED_HINT };

  return { canWrite, hint: TENANT_WRITE_HINT };
}

/**
 * @returns 能不能写，以及不能写时的说法
 */
export function useTenantWrite(): TenantWriteState {
  const isSuperadmin = useAuthStore((s) => s.user?.role === 'superadmin');
  const tenantId = useTenantStore((s) => s.tenantId);
  const listError = useTenantStore((s) => s.error);
  return tenantWriteState(isSuperadmin, tenantId, listError);
}
