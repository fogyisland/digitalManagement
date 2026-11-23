import { useEffect, useState } from 'react';
import { StateBlock } from '@/components/ui';
import { categoriesApi } from '@/api/categories';

export default function Said(): JSX.Element {
  const [categories, setCategories] = useState<string[]>([]);
  const [error, setError] = useState<Error | null>(null);

  useEffect(() => {
    categoriesApi
      .tree()
      .then((tree) => setCategories(tree.map((node) => node.name)))
      .catch((caught: unknown) => {
        // The failure is kept and rendered — the StateBlock says it.
        setError(caught instanceof Error ? caught : new Error(String(caught)));
        console.warn('[said] category load failed:', caught);
      });
  }, []);

  if (error) {
    return <StateBlock status="error" title="分类没加载出来" error={error} />;
  }

  return <div>{categories.length}</div>;
}
