/**
 * A navigation menu item whose key names nothing — one violation.
 *
 * antd's `<Menu>` takes its items as objects whose `key` *is* the route:
 * the sidebar navigates with `navigate(key)`. A menu key that carries a path
 * the router does not serve is therefore a menu entry that leads to the
 * application's own "not found" page — and the menu still looks like a
 * working menu, which is what made this shape invisible to the link lint
 * until the lint learned to read it.
 */
export function Example() {
  const items = [
    { key: '/assets', icon: null, label: '资产库' },
  ];
  return <Menu items={items} />;
}
