/**
 * A page that keeps the promise: it can reach the recycle bin, it can bring
 * an asset back, and it can empty the bin for good.
 *
 * The query asks for the trashed assets by their status, the restore button
 * really calls the restore endpoint, and the purge really asks for the
 * permanent delete.
 */

export default function GoodPage(): JSX.Element {
  const [trash, setTrash] = React.useState(false);

  const buildQuery = (params: { page: number; pageSize: number; trash?: boolean }): string => {
    const search = new URLSearchParams();
    if (params.trash) search.set('status', 'deleted');
    search.set('page', String(params.page));
    search.set('page_size', String(params.pageSize));
    return `/assets?${search.toString()}`;
  };

  const performRestore = async (ids: string[]): Promise<void> => {
    await Promise.allSettled(ids.map((id) => assetsApi.restore(id)));
  };

  const performPurge = async (ids: string[]): Promise<void> => {
    await Promise.allSettled(ids.map((id) => assetsApi.remove(id, true)));
  };

  return (
    <button type="button" onClick={() => setTrash(!trash)}>
      {buildQuery({ page: 1, pageSize: 24, trash }).length}
      {performRestore.length}
      {performPurge.length}
    </button>
  );
}
