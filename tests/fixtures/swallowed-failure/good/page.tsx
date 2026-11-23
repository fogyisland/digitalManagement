import { useEffect, useState } from 'react';
import { App } from 'antd';
import { categoriesApi } from '@/api/categories';

export default function Good(): JSX.Element {
  const { message } = App.useApp();
  const [categories, setCategories] = useState<string[]>([]);

  useEffect(() => {
    categoriesApi
      .tree()
      .then((tree) => setCategories(tree.map((node) => node.name)))
      .catch((error: unknown) => {
        // The failure is said out loud — the reader is told, not left
        // looking at an empty dropdown.
        message.error('分类没加载出来');
        console.warn('[good] category load failed:', error);
      });
  }, [message]);

  return <div>{categories.length}</div>;
}
