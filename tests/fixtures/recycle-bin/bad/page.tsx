/**
 * A page that breaks the promise in every way.
 *
 * It never asks for the trashed assets, it never restores one, and it never
 * erases one for good — the text still says the deleted assets can be
 * recovered, which is the lie the rule exists to catch.
 */

export default function BadPage(): JSX.Element {
  const buildQuery = (params: { page: number; pageSize: number }): string => {
    const search = new URLSearchParams();
    search.set('page', String(params.page));
    search.set('page_size', String(params.pageSize));
    return `/assets?${search.toString()}`;
  };

  const performDelete = async (ids: string[]): Promise<void> => {
    // 没有 `true` —— 这是移进回收站，不是彻底删除。
    await Promise.allSettled(ids.map((id) => assetsApi.remove(id)));
  };

  return (
    <button type="button" onClick={() => buildQuery({ page: 1, pageSize: 24 })}>
      {performDelete.length}
    </button>
  );
}
