import { Table } from 'antd';
import { assetsApi } from '@/api/assets';

export default function Page(): JSX.Element {
  const load = async (): Promise<void> => {
    // 资产库是另一套分页（page / page_size），这条规则不管它。
    const response = await assetsApi.list({ keyword: 'x' });
  };
  return <Table dataSource={[]} />;
}
