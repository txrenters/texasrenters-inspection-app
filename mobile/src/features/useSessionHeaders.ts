import { useEffect, useState } from 'react';

import { getSession } from '@/src/auth/session';

/** The session's token as request headers, for a photograph the API serves only to whoever is on the visit. Null until read. */
export function useSessionHeaders(): Record<string, string> | null {
  const [headers, setHeaders] = useState<Record<string, string> | null>(null);
  useEffect(() => {
    let gone = false;
    getSession().then(
      (session) => {
        if (!gone && session) setHeaders({ authorization: `Bearer ${session.accessToken}` });
      },
      () => undefined,
    );
    return () => {
      gone = true;
    };
  }, []);
  return headers;
}
