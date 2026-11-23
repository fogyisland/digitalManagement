import { Table } from 'antd';
import { useApi } from '@/api/hooks';

export default function Page(): JSX.Element {
  const [page, setPage] = useState(1);
  // The offset never moves — the reader is stuck on the first window.
  const trail = useApi(`/audit?limit=50&offset=0`);
  void trail;
  void page;
  return <Table dataSource={[]} pagination={{ current: page, total: 0, onChange: setPage }} />;
}
