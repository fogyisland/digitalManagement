import { Table } from 'antd';
import { platformApi } from '@/api/platform';

export default function Page(): JSX.Element {
  const [page, setPage] = useState(1);
  const load = async (): Promise<void> => {
    const response = await platformApi.accounts({
      limit: 50,
      offset: pageToOffset(page, 50),
    });
  };
  return <Table dataSource={[]} pagination={{ current: page, total: 0, onChange: setPage }} />;
}
