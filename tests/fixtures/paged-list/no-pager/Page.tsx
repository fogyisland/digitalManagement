import { Table } from 'antd';
import { platformApi } from '@/api/platform';

export default function Page(): JSX.Element {
  const load = async (): Promise<void> => {
    const response = await platformApi.requests({
      limit: 50,
      offset: pageToOffset(page, 50),
    });
  };
  // 没有 pagination：读者只看得到第一页。
  return <Table dataSource={[]} />;
}
