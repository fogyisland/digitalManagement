/**
 * A guard that asks about the platform administrator alone — no problem.
 *
 * Some pages belong to the platform layer alone: the tenant list is the
 * platform administrator's business, and a tenant administrator has no
 * part in it. Asking about `superadmin` on its own is right there.
 */
export function Example({ currentUser }: { currentUser: { role: string } | null }) {
  if (currentUser && currentUser.role !== 'superadmin') {
    return <div>只有平台管理员能看见租户列表。</div>;
  }
  return <div>租户列表</div>;
}
