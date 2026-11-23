import { useEffect, useState } from 'react';
import { categoriesApi } from '@/api/categories';

export default function BareExempt(): JSX.Element {
  const [categories, setCategories] = useState<string[]>([]);

  useEffect(() => {
    categoriesApi
      .tree()
      .then((tree) => setCategories(tree.map((node) => node.name)))
      .catch((error: unknown) => {
        // swallowed-failure: allow
        console.warn('[bare-exempt] category load failed:', error);
      });
  }, []);

  return <div>{categories.length}</div>;
}
