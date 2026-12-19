import { useEffect, useRef, useState } from 'react';
import { Alert, Button, CircularProgress, Stack, TextField, Typography } from '@mui/material';
import { Link as RouterLink, useNavigate } from 'react-router-dom';
import { getAuthToken, getStoredAuthUser } from '../services/authClient';
import { resolveQrScan } from '../services/qrScanApi';
import { getCattleList } from '../services/api';
import { getCalfList } from '../services/calfApi';
import { resolveQrPenAnimalsForDevice } from '../utils/qrPenIdentity';
import { QrCameraCapture } from '../components/QrCameraCapture';

/**
 * QR scan landing page. The phone's camera app can open the QR URL; in-app
 * camera capture is deliberately a later phase. All access is checked server
 * side, and no scan may write an animal record.
 */
export function QrScanPage() {
  const navigate = useNavigate();
  const initial = useRef<string | null>(null);
  if (initial.current === null) {
    const token = new URLSearchParams(window.location.search).get('token') || '';
    initial.current = token;
    // A bearer-style locator must not remain in browser history or referrers.
    if (token) window.history.replaceState(window.history.state, '', '/qr-management/scan');
  }
  const [raw, setRaw] = useState(initial.current || '');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const started = useRef(false);
  const activeController = useRef<AbortController | null>(null);

  useEffect(() => () => { activeController.current?.abort(); }, []);

  async function openScan(value: string) {
    if (busy) return;
    activeController.current?.abort();
    const controller = new AbortController();
    activeController.current = controller;
    const actor = getStoredAuthUser();
    const token = getAuthToken();
    setBusy(true);
    setError('');
    try {
      const result = await resolveQrScan(value, controller.signal);
      if (controller.signal.aborted) return;
      if (result.kind === 'pen') {
        navigate(`/qr-management/pens/${result.penId}`, { replace: true });
        return;
      }
      const [cattle, calves] = await Promise.all([getCattleList(), getCalfList()]);
      if (controller.signal.aborted) return;
      const current = getStoredAuthUser();
      if (!actor || !token || current?.id !== actor.id || current.farmId !== actor.farmId || getAuthToken() !== token) {
        throw new Error('ログイン先の農場が変わりました。もう一度読み取ってください。');
      }
      // Server record IDs are NOT device IDs. Resolve by a unique, validated
      // physical identity and never open a different animal's local card.
      const matched = resolveQrPenAnimalsForDevice([{
        id: 0,
        kind: result.kind,
        earTag: result.animal.earTag,
        identificationNumber: result.animal.identificationNumber,
        name: result.animal.name,
        birthday: result.animal.birthday,
        sex: result.animal.sex,
      }], cattle, calves);
      if (matched.animals.length !== 1 || matched.unavailableCount) {
        throw new Error('この端末の台帳と個体を安全に照合できません。耳標・個体識別番号と同期状態を確認してください。');
      }
      const animal = matched.animals[0];
      // QR cattle scans land on the existing, guarded activity choices so
      // the worker can register the observed action without extra navigation.
      // Scanning never submits or changes a cattle record.
      navigate(animal.kind === 'cattle' ? `/cattle/${animal.id}?qrAction=record` : `/calves/${animal.id}?qrAction=record`, { replace: true });
    } catch (cause) {
      if (!controller.signal.aborted) {
        setError(cause instanceof Error ? cause.message : 'QRコードを確認できませんでした。');
      }
    } finally {
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  useEffect(() => {
    if (started.current || !initial.current) return;
    started.current = true;
    void openScan(initial.current);
    // Only process the initial QR link once; manual retries use the button.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <Stack spacing={2} sx={{ width: '100%', maxWidth: 700, mx: 'auto' }}>
      <Typography variant="h5" fontWeight={900}>QR管理・読み取り</Typography>
      <Typography>スマートフォンのカメラでFarm ProのQRコードを開くか、QRの内容を貼り付けて確認できます。</Typography>
      <Alert severity="info">QR管理オプションの有効な契約とログインが必要です。読み取りだけでは牛の記録を変更しません。</Alert>
      <QrCameraCapture disabled={busy} onScan={value => { setRaw(value); void openScan(value); }} />
      <TextField
        label="QRコードの内容"
        value={raw}
        onChange={event => setRaw(event.target.value)}
        fullWidth
        multiline
        minRows={2}
        inputProps={{ 'aria-label': 'QRコードの内容' }}
        disabled={busy}
      />
      <Button variant="contained" size="large" disabled={busy || !raw.trim()} onClick={() => void openScan(raw)}>
        {busy ? '確認中...' : 'QRコードを確認'}
      </Button>
      {busy && <Stack direction="row" spacing={1} alignItems="center"><CircularProgress size={20} /><Typography>安全性を確認しています</Typography></Stack>}
      {error && <Alert severity="warning">{error}</Alert>}
      <Button component={RouterLink} to="/qr-management" variant="outlined">牛房管理へ戻る</Button>
      <Button component={RouterLink} to="/" variant="outlined">ホームへ戻る</Button>
    </Stack>
  );
}

export default QrScanPage;
