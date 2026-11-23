import { Table } from 'antd';
import { platformApi } from '@/api/platform';

export default function Page(): JSX.Element {
  const load = async (): Promise<void> => {
    // 少了 offset：永远要第一页。
    const response = await platformApi.accounts({ limit: 50 });
  };
  return <Table dataSource={[]} pagination={{ current: 1, total: 0 }} />;
}
