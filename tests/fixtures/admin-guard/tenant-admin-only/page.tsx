/**
 * A guard that asks about the tenant administrator alone — one problem.
 *
 * This is the shape `Users.tsx` had: the router let the platform
 * administrator through, and the page then turned it away with a panel
 * that said the account has no permission here.
 */
export function Example({ currentUser }: { currentUser: { role: string } | null }) {
  if (currentUser && currentUser.role !== 'admin') {
    return <div>当前账号没有访问用户管理的权限。</div>;
  }
  return <div>用户列表</div>;
}
