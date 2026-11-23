import { useEffect, useState } from 'react';
import { categoriesApi } from '@/api/categories';

export default function Bad(): JSX.Element {
  const [categories, setCategories] = useState<string[]>([]);

  useEffect(() => {
    categoriesApi
      .tree()
      .then((tree) => setCategories(tree.map((node) => node.name)))
      .catch((error: unknown) => {
        // The failure goes to the console and nowhere else — the reader
        // sees an empty dropdown and no word about the failure.
        console.warn('[bad] could not load the category tree:', error);
      });
  }, []);

  return <div>{categories.length}</div>;
}
