/**
 * A page that hands the error to a child — no problem.
 *
 * The child owns the rendering; the page's job is to make sure the error
 * reaches it. A prop whose name mentions `error` counts.
 */
export default function HandedDownPage(): JSX.Element {
  const categoriesState = useApi<Category[]>('/categories');

  return (
    <LibraryFilters
      categories={categoriesState.data ?? []}
      categoriesError={categoriesState.error}
    />
  );
}
