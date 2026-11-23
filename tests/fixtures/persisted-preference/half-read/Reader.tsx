import { useAppStore } from '@/stores/appStore';

export default function Reader(): JSX.Element {
  const collapsed = useAppStore((s) => s.sidebarCollapsed);
  // theme 存了，但没人读。
  return <div>{collapsed ? '收起' : '展开'}</div>;
}
