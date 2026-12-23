import { useEffect, useState } from 'react';
import { getAuthToken, getStoredAuthUser } from './authClient';
import { captureFeedQrSession, feedQrAccess } from './feedQrApi';

export function useFeedQrAccess() {
  const user = getStoredAuthUser(), token = getAuthToken();
  const key = user?.active && user.plan !== 'free' && token ? JSON.stringify([user.id,user.farmId,user.plan,user.role,token]) : '';
  const [allowed, setAllowed] = useState('');
  useEffect(() => {
    if (!key) return;
    const controller = new AbortController();
    try {
      const session = captureFeedQrSession();
      void feedQrAccess(session, controller.signal).then(ok => { if (!controller.signal.aborted) setAllowed(ok ? key : ''); }).catch(() => {
        if (!controller.signal.aborted) setAllowed('');
      });
    } catch { setAllowed(''); }
    return () => controller.abort();
  }, [key]);
  return { available: !!key && allowed === key, owner: user?.role === 'owner' };
}
