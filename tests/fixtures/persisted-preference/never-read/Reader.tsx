import { useAppStore } from '@/stores/appStore';

export default function Reader(): JSX.Element {
  // 用了 store，但读的不是那个键——偏好还是没人读。
  const somethingElse = useAppStore((s) => s.somethingElse);
  return <div>{somethingElse}</div>;
}
