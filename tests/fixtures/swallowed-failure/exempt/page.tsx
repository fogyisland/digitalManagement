import { useEffect, useState } from 'react';
import { categoriesApi } from '@/api/categories';

export default function Exempt(): JSX.Element {
  const [categories, setCategories] = useState<string[]>([]);

  useEffect(() => {
    categoriesApi
      .tree()
      .then((tree) => setCategories(tree.map((node) => node.name)))
      .catch((error: unknown) => {
        // swallowed-failure: allow the uploader's category list is a
        // convenience — the file uploads fine without one.
        console.warn('[exempt] category load failed:', error);
      });
  }, []);

  return <div>{categories.length}</div>;
}
