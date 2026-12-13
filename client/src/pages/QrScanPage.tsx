import { useEffect, useState } from 'react';
import { Alert, Button, CircularProgress, Stack, Typography } from '@mui/material';
import { Link as RouterLink, useNavigate } from 'react-router-dom';
import { getAuthToken, getStoredAuthUser } from '../services/authClient';

const TOKEN_PATTERN = /^fpqr1_[A-Za-z0-9_-]{43}$/;

/**
 * The QR link puts the opaque token in the URL fragment, not the URL query.
 * Fragments are not sent to HTTP servers as part of navigation requests.
 * Clear it before resolving to avoid lingering in browser history/address bar.
 */
export function QrScanPage() {
  const navigate = useNavigate();
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(true);

  useEffect(() => {
    let cancelled = false;
    async function resolve() {
      const hash = window.location.hash;
      const token = hash.startsWith('#token=') ? hash.slice(7) : hash.slice(1);
      window.history.replaceState(window.history.state, '', window.location.pathname + window.location.search);
      if (!TOKEN_PATTERN.test(token)) throw new Error('QRコードの形式が正しくありません。');
      const user = getStoredAuthUser();
      const authToken = getAuthToken();
      if (!user || !authToken) throw new Error('Farm ProへログインしてからQRを読み取ってください。');
      const response = await fetch('/api/qr-management/resolve', {
        method: 'POST',
        headers: { Authorization: `Bearer ${authToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ token }), cache: 'no-store', redirect: 'error',
      });
      if (!response.ok) {
        if (response.status === 403) throw new Error('QR管理オプションの契約を確認できません。');
        if (response.status === 404) throw new Error('このQRコードは失効したか、登録されていません。');
        throw new Error('QRコードを確認できませんでした。');
      }
      const result = await response.json() as { penId?: unknown };
      if (typeof result.penId !== 'string' || !/^[0-9a-f-]{36}$/i.test(result.penId)) {
        throw new Error('QRコードの照合結果が正しくありません。');
      }
      const current = getStoredAuthUser();
      if (getAuthToken() !== authToken || current?.id !== user.id || current.farmId !== user.farmId) {
        throw new Error('ログイン先の農場が変更されました。');
      }
      if (!cancelled) navigate(`/qr-management/pens/${result.penId}`, { replace: true });
    }
    void resolve().catch(error => {
      if (!cancelled) setMessage(error instanceof Error ? error.message : 'QRコードの読み取りに失敗しました。');
    }).finally(() => {
      if (!cancelled) setBusy(false);
    });
    return () => { cancelled = true; };
  }, [navigate]);

  return (
    <Stack spacing={2} sx={{ maxWidth: 800, mx: 'auto' }}>
      <Typography variant="h5" fontWeight={900}>牛房QRの読み取り</Typography>
      {busy && <Stack direction="row" spacing={1} alignItems="center"><CircularProgress size={24} /><Typography>QRの利用権限と牛房を確認中</Typography></Stack>}
      {message && <Alert severity="warning">{message}</Alert>}
      <Button component={RouterLink} to="/" variant="outlined">ホームへ戻る</Button>
    </Stack>
  );
}
