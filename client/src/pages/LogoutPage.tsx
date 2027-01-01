import { useEffect, useRef, useState } from 'react';
import { Alert, Button, Stack, Typography } from '@mui/material';
import { Navigate, Link as RouterLink } from 'react-router-dom';
import { logout } from '../services/authClient';

export function LogoutPage() {
  const pending = useRef<Promise<boolean> | null>(null);
  const [state, setState] = useState<'working' | 'done' | 'unconfirmed'>('working');
  useEffect(() => {
    pending.current ??= logout();
    let mounted = true;
    pending.current.then(ok => { if (mounted) setState(ok ? 'done' : 'unconfirmed'); })
      .catch(() => { if (mounted) setState('unconfirmed'); });
    return () => { mounted = false; };
  }, []);

  if (state === 'done') return <Navigate to="/login" replace />;
  if (state === 'unconfirmed') return (
    <Stack spacing={2} sx={{ p: 2 }}>
      <Alert severity="warning">ログアウトしましたが、端末通知の停止またはLINE本人確認の終了を確認できませんでした。端末の設定からFarmProの通知をオフにし、通信が回復したら再ログインしてください。</Alert>
      <Button component={RouterLink} to="/login" replace>ログイン画面へ</Button>
    </Stack>
  );
  return <Typography sx={{ p: 2 }}>ログアウトしています…</Typography>;
}

export default LogoutPage;
