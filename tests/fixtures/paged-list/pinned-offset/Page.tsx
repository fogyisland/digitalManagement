import { Table } from 'antd';
import { platformApi } from '@/api/platform';

export default function Page(): JSX.Element {
  const load = async (): Promise<void> => {
    // offset 写死成 0：翻页器在，但翻不动。
    const response = await platformApi.accounts({ limit: 50, offset: 0 });
  };
  return <Table dataSource={[]} pagination={{ current: 1, total: 0 }} />;
}
