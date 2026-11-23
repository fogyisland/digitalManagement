/**
 * A guard that asks about both administrators — no problem.
 *
 * The platform administrator is at least an administrator: the backend's
 * `adminRequired` and the router's `AdminOnly` both let them through, so
 * the page's own guard must let them through too.
 */
export function Example({ currentUser }: { currentUser: { role: string } | null }) {
  if (currentUser && currentUser.role !== 'admin' && currentUser.role !== 'superadmin') {
    return <div>当前账号没有访问用户管理的权限。</div>;
  }
  return <div>用户列表</div>;
}
