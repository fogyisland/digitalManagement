import { useEffect, useState } from 'react';
import { settingsApi } from '@/api/settings';

export default function SilentExempt(): JSX.Element {
  const [accessDomain, setAccessDomain] = useState('');

  useEffect(() => {
    void settingsApi
      .get()
      .then((settings) => setAccessDomain(settings.access_domain))
      .catch(() => {
        // swallowed-failure: allow the snippet falls back to the browser's
        // own address, which is right for a client on this machine.
      });
  }, []);

  return <div>{accessDomain || '未设置（按请求推导）'}</div>;
}
