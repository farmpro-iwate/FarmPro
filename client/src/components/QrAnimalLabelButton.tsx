import { useEffect, useState } from 'react';
import { Button } from '@mui/material';
import { Link as RouterLink } from 'react-router-dom';
import { getAuthToken, getStoredAuthUser } from '../services/authClient';
import { qrAnimalLabelTarget } from '../utils/qrLabelTarget';

/** Keep existing chart actions intact for every non-pilot account. */
export function QrAnimalLabelButton({ kind, animal }: { kind: 'cattle' | 'calf'; animal: object }) {
  const user = getStoredAuthUser(), token = getAuthToken();
  const sessionKey = user?.active && user.role === 'owner' &&
    (user.plan === 'standard' || user.plan === 'pro') && token
    ? user.id + ':' + user.farmId + ':' + token : '';
  const [allowedSession, setAllowedSession] = useState('');
  useEffect(() => {
    setAllowedSession('');
    if (!sessionKey || !token) return;
    const controller = new AbortController();
    void fetch('/api/qr-management/access', { headers: {Authorization: 'Bearer ' + token},
      cache: 'no-store', redirect: 'error', signal: controller.signal })
      .then(r => r.ok ? r.json() : null).then(r => {
        const now = getStoredAuthUser();
        if (!controller.signal.aborted && r?.available === true && getAuthToken() === token &&
            now?.id === user?.id && now?.farmId === user?.farmId) setAllowedSession(sessionKey);
      }).catch(() => {});
    return () => controller.abort();
  }, [sessionKey, token, user?.id, user?.farmId]);
  const target = qrAnimalLabelTarget(kind, animal);
  if (!target || !sessionKey || allowedSession !== sessionKey) return null;
  return <Button component={RouterLink} to="/qr-management/labels" state={{ qrLabelTarget: target }}
    variant="outlined" className="no-print" sx={{ minHeight: 44 }}>QR発行・印刷</Button>;
}
