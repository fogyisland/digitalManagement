import { useEffect, useState } from 'react';
import { settingsApi } from '@/api/settings';

export default function Silent(): JSX.Element {
  const [accessDomain, setAccessDomain] = useState('');

  useEffect(() => {
    void settingsApi
      .get()
      .then((settings) => setAccessDomain(settings.access_domain))
      .catch(() => {
        // Nothing at all happens here. The reader sees "not set" and cannot
        // tell it apart from a failed read — the failure is not even in the
        // console.
      });
  }, []);

  return <div>{accessDomain || '未设置（按请求推导）'}</div>;
}
