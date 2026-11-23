/**
 * A page that says when a fetch failed — no problem.
 *
 * The error is handed to a `StateBlock`, which renders it and offers a
 * retry. The reader is told.
 */
export default function GoodPage(): JSX.Element {
  const categoriesState = useApi<Category[]>('/categories');

  return (
    <div>
      <StateBlock
        status="error"
        error={categoriesState.error}
        errorFallback="无法加载分类"
        onRetry={() => void categoriesState.reload()}
      />
      {categoriesState.data?.length ?? 0}
    </div>
  );
}
