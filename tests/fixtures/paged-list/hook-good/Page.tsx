import { Table } from 'antd';
import { useApi } from '@/api/hooks';

export default function Page(): JSX.Element {
  const [page, setPage] = useState(1);
  const trail = useApi(`/audit?limit=50&offset=${pageToOffset(page, 50)}`);
  void trail;
  return <Table dataSource={[]} pagination={{ current: page, total: 0, onChange: setPage }} />;
}
