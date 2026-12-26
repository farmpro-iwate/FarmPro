import { parseFarmProQrScan } from '../utils/qrScanPayload';
import { isFeedQrToken } from '../utils/feedQrPayload';
import { resolveFeedQr, previousFeedQrToken, type FeedQrSelection } from '../services/feedQrApi';
import { FeedQrLookup } from '../components/FeedQrLookup';
import { useEffect, useRef, useState } from 'react';
import { Alert, Button, CircularProgress, Stack, TextField, Typography } from '@mui/material';
import { Link as RouterLink, useLocation, useNavigate } from 'react-router-dom';
import { getAuthToken, getStoredAuthUser } from '../services/authClient';
import { resolveQrScan } from '../services/qrScanApi';
import { getAllRecords } from '../storage/repository';
import type { StoredRecord } from '../storage/types';
import type { Cattle } from '../types/cattle';
import type { Calf } from '../types/calf';
import { resolveQrPenAnimalsForDevice } from '../utils/qrPenIdentity';
import { QrCameraCapture } from '../components/QrCameraCapture';

/**
 * QR scan landing page. The phone's camera app can open the QR URL; in-app
 * camera capture is deliberately a later phase. All access is checked server
 * side, and no scan may write an animal record.
 */
export function QrScanPage() {
  const navigate = useNavigate();
  const location = useLocation();
  const initial = useRef(new URLSearchParams(location.search).get('token') || '');
  const continuation = location.state?.resumeFeedQr === true && !initial.current;
  const feedOnly = location.state?.feedOnly === true || continuation;
  const [previousToken] = useState(() => continuation ? previousFeedQrToken() : undefined);
  const [raw, setRaw] = useState(initial.current);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [feed, setFeed] = useState<FeedQrSelection | null>(null);
  const activeController = useRef<AbortController | null>(null);

  useEffect(() => () => { activeController.current?.abort(); }, []);

  async function openScan(value: string) {
    if (activeController.current && !activeController.current.signal.aborted) return;
    activeController.current?.abort();
    const controller = new AbortController();
    activeController.current = controller;
    const actor = getStoredAuthUser();
    const token = getAuthToken();
    setBusy(true);
    setError(''); setFeed(null);
    try {
      const parsed = parseFarmProQrScan(value, window.location.origin);
      if (isFeedQrToken(parsed)) {
        const result = await resolveFeedQr(parsed, controller.signal);
        if (!controller.signal.aborted) {setFeed(result);setRaw('');}
        return;
      }
      if (feedOnly) throw new Error('飼料管理用のQRを読み取ってください。');
      const result = await resolveQrScan(value, controller.signal);
      if (controller.signal.aborted) return;
      const afterResolve = getStoredAuthUser();
      if (!actor || !token || getAuthToken() !== token || afterResolve?.id !== actor.id || afterResolve.farmId !== actor.farmId)
        throw new Error('ログイン先の農場が変わりました。もう一度読み取ってください。');
      if (result.kind === 'pen') {
        navigate(`/qr-management/pens/${result.penId}`, { replace: true });
        return;
      }
      const [cattle, calves] = await Promise.all([getAllRecords<Cattle & StoredRecord>('cattle'), getAllRecords<Calf & StoredRecord>('calves')]);
      if (controller.signal.aborted) return;
      const current = getStoredAuthUser();
      if (!actor || !token || current?.id !== actor.id || current.farmId !== actor.farmId || getAuthToken() !== token) {
        throw new Error('ログイン先の農場が変わりました。もう一度読み取ってください。');
      }
      // Server record IDs are NOT device IDs. Resolve by a unique, validated
      // physical identity and never open a different animal's local card.
      const matched = resolveQrPenAnimalsForDevice([{
        ...result.animal, kind: result.kind,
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
      if (activeController.current === controller) activeController.current = null;
    }
  }

  useEffect(() => {
    const value = initial.current;
    if (!value) return;
    // Defer until after the development StrictMode cleanup/restart, and strip
    // the locator from browser history only after the router captured it.
    if (window.location.pathname === '/qr-management/scan' && window.location.search)
      window.history.replaceState(window.history.state, '', '/qr-management/scan');
    const timer = window.setTimeout(() => void openScan(value), 0);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <Stack spacing={2} sx={{ width: '100%', maxWidth: 700, mx: 'auto' }}>
      <Typography variant="h5" fontWeight={900}>QR管理・読み取り</Typography>
      <Typography>アプリ内カメラでQRを読み取るか、QRの内容を貼り付けて確認できます。</Typography>
      <Alert severity="info">対象農場のQR管理オプションとログインが必要です。読み取りだけでは牛や飼料の記録を変更しません。</Alert>
      {feed && <FeedQrLookup selection={feed}/>}
      {!feed && <QrCameraCapture disabled={busy} feedOnly={feedOnly} autoStart={continuation} previousToken={previousToken} onScan={value => { setRaw(value); void openScan(value); }} />}
      {!feed && <><TextField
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
      </>}
      {feed && <Button onClick={()=>{setFeed(null);setRaw('');setError('');}}>別のQRを読み取る</Button>}
      {busy && <Stack direction="row" spacing={1} alignItems="center"><CircularProgress size={20} /><Typography>安全性を確認しています</Typography></Stack>}
      {error && <Alert severity="warning">{error}</Alert>}
      <Button component={RouterLink} to="/feed-inventory" variant="outlined">飼料在庫へ戻る</Button>
      <Button component={RouterLink} to="/qr-management" variant="outlined">牛房管理へ戻る</Button>
      <Button component={RouterLink} to="/" variant="outlined">ホームへ戻る</Button>
    </Stack>
  );
}

export default QrScanPage;

