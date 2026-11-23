/**
 * A page that swallows the failure — one problem.
 *
 * The categories request failed; `categoriesState.error` holds the reason
 * and nobody ever reads it. The list is flattened to `[]`, so the dropdown
 * renders as an ordinary empty dropdown: the failure looks like "this
 * tenant has no categories".
 */
export default function BadPage(): JSX.Element {
  const categoriesState = useApi<Category[]>('/categories');
  const categories = flattenCategories(categoriesState.data);

  return (
    <div>
      <Select options={categories.map((c) => ({ value: c.id, label: c.name }))} />
    </div>
  );
}
