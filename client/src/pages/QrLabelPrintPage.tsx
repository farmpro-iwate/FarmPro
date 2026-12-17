import { useEffect, useMemo, useRef, useState } from 'react';
import { Alert, Box, Button, CircularProgress, FormControlLabel, MenuItem, Paper, Stack, Switch, TextField, Typography } from '@mui/material';
import { Link as RouterLink } from 'react-router-dom';
import { getAuthToken, getStoredAuthUser } from '../services/authClient';
import { getCattleList } from '../services/api';
import { getCalfList } from '../services/calfApi';
import { canIssueQrForThisDevice } from '../utils/qrLabelReadiness';
import type { QrServerAnimal } from '../utils/qrPenIdentity';
import { buildFarmProQrLabelUrl } from '../utils/qrLabelPayload';
import { createFarmProQrMatrix, qrMatrixToSvgPath } from '../utils/qrCodeMatrix';

type Kind = 'pen' | 'cattle' | 'calf';
type Subject = { kind: Kind; id: string; label: string; tag?: string; name?: string; deviceReady: boolean; identity?: QrServerAnimal };
type PenList = { pens: { id: string; name: string }[] };
type AnimalRecord = { id: number; earTag?: string; calfNumber?: string; name: string; birthday: string; sex: string; identificationNumber?: string };

const isRealTag = (value?: string) => Boolean(value && !value.startsWith('TEMP-'));
function printableSubject(s: Subject, showTag: boolean, showName: boolean) {
  if (s.kind === 'pen') return s.label;
  return [showTag && isRealTag(s.tag) ? `耳標 ${s.tag}` : '',
    showName ? s.name || '' : ''].filter(Boolean).join('　') || '個体QR';
}

/** A one-shot label: raw token is kept only in component memory, never in storage or logs. */
export function QrLabelPrintPage() {
  const [kind, setKind] = useState<Kind>('pen');
  const [subjects, setSubjects] = useState<Subject[]>([]);
  const [selectedId, setSelectedId] = useState('');
  const [showTag, setShowTag] = useState(true);
  const [showName, setShowName] = useState(true);
  const [token, setToken] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [loading, setLoading] = useState(false);
  const request = useRef<AbortController | null>(null);
  const actor = getStoredAuthUser();
  const canIssue = actor?.role === 'owner' && actor.plan !== 'free';

  useEffect(() => () => request.current?.abort(), []);
  useEffect(() => {
    const controller = new AbortController();
    request.current?.abort();
    request.current = controller;
    setToken('');
    setSelectedId('');
    setSubjects([]);
    setError('');
    setNotice('');
    const auth = getAuthToken();
    const user = getStoredAuthUser();
    if (!auth || !user || user.plan === 'free') return;
    setLoading(true);
    const route = kind === 'pen' ? '/api/qr-management/pens'
      : kind === 'cattle' ? '/api/cattle' : '/api/calves';
    void (async () => {
      const response = await fetch(route, {
        headers: { Authorization: `Bearer ${auth}` },
        cache: 'no-store', signal: controller.signal,
      });
      if (!response.ok) throw new Error('発行対象の一覧を確認できませんでした。');
      const raw: unknown = await response.json();
      // Issuance is unsafe when the current device cannot identify the same
      // physical animal that the server would later resolve from the QR.
      const deviceCattle = kind === 'cattle' ? await getCattleList() : [];
      const deviceCalves = kind === 'calf' ? await getCalfList() : [];
      const list: Subject[] = kind === 'pen'
        ? ((raw as PenList).pens || []).map(p => ({ kind, id: p.id, label: p.name, deviceReady: true }))
        : ((Array.isArray(raw) ? raw : []) as AnimalRecord[]).map(p => ({
          kind, id: String(p.id), label: p.name,
          tag: kind === 'cattle' ? p.earTag : p.calfNumber, name: p.name,
          identity: { id: p.id, kind: kind as 'cattle' | 'calf',
            earTag: kind === 'cattle' ? p.earTag || '' : p.calfNumber || '',
            identificationNumber: p.identificationNumber,
            name: p.name, birthday: p.birthday, sex: p.sex },
          deviceReady: canIssueQrForThisDevice({
            id: p.id, kind: kind as 'cattle' | 'calf',
            earTag: kind === 'cattle' ? p.earTag || '' : p.calfNumber || '',
            identificationNumber: p.identificationNumber,
            name: p.name, birthday: p.birthday, sex: p.sex,
          }, deviceCattle, deviceCalves),
        }));
      const current = getStoredAuthUser();
      if (getAuthToken() !== auth || current?.id !== user.id || current.farmId !== user.farmId)
        throw new Error('ログイン先の農場が変わりました。開き直してください。');
      if (!controller.signal.aborted) setSubjects(list.filter(p => p.id && p.label));
    })().catch(e => { if (!controller.signal.aborted) setError(e instanceof Error ? e.message : '取得できませんでした。'); })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [kind]);

  const chosen = subjects.find(s => s.id === selectedId);
  const chosenReady = Boolean(chosen?.deviceReady);
  const url = useMemo(() => {
    try { return token ? buildFarmProQrLabelUrl(token) : ''; }
    catch { return ''; }
  }, [token]);
  const path = useMemo(() => {
    try { return url ? qrMatrixToSvgPath(createFarmProQrMatrix(url)) : ''; }
    catch { return ''; }
  }, [url]);

  async function issue() {
    if (!chosen || !chosenReady || !canIssue || loading) return;
    const auth = getAuthToken();
    const user = getStoredAuthUser();
    if (!auth || !user) return;
    setToken('');
    setLoading(true);
    setError('');
    setNotice('');
    try {
      // A preflight result can become stale while this screen is open.
      // Re-read the current device ledger before rotating the old QR.
      if (chosen.kind !== 'pen') {
        if (!chosen.identity) throw new Error('個体情報を確認できません。対象を選び直してください。');
        const cattle = chosen.kind === 'cattle' ? await getCattleList() : [];
        const calves = chosen.kind === 'calf' ? await getCalfList() : [];
        if (!canIssueQrForThisDevice(chosen.identity, cattle, calves))
          throw new Error('台帳の個体情報が変わりました。発行せず、対象を選び直してください。');
      }
      const currentBeforeIssue = getStoredAuthUser();
      if (getAuthToken() !== auth || currentBeforeIssue?.id !== user.id || currentBeforeIssue.farmId !== user.farmId)
        throw new Error('ログイン先の農場が変わりました。発行を中止しました。');
      const response = await fetch('/api/qr-management/labels/rotate', {
        method: 'POST', cache: 'no-store', redirect: 'error',
        headers: { Authorization: `Bearer ${auth}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ kind: chosen.kind, recordId: chosen.id }),
      });
      if (!response.ok) throw new Error(response.status === 403
        ? '有効なQR追加契約と代表者権限が必要です。'
        : 'QRを発行できませんでした。台帳と契約をご確認ください。');
      const body = await response.json() as { token?: string };
      const current = getStoredAuthUser();
      if (getAuthToken() !== auth || current?.id !== user.id || current.farmId !== user.farmId)
        throw new Error('ログイン先の農場が変わりました。QRは表示できません。');
      const nextToken = body.token || '';
      // Never show or print a QR that cannot be encoded by this offline renderer.
      createFarmProQrMatrix(buildFarmProQrLabelUrl(nextToken));
      setToken(nextToken);
      setNotice('QRを発行しました。印刷した後、この画面を閉じると再表示できません。');
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '発行できませんでした。');
    } finally { setLoading(false); }
  }

  async function revoke() {
    if (!chosen || !canIssue || loading) return;
    const auth = getAuthToken();
    if (!auth) return;
    setToken('');
    setLoading(true);
    setError('');
    setNotice('');
    try {
      const response = await fetch('/api/qr-management/labels/revoke', {
        method: 'POST', cache: 'no-store', redirect: 'error',
        headers: { Authorization: `Bearer ${auth}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ kind: chosen.kind, recordId: chosen.id }),
      });
      if (!response.ok) throw new Error('QRを失効できませんでした。');
      setNotice('この対象のQRを失効しました。以前のラベルは破棄してください。');
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'QRを失効できませんでした。');
    } finally { setLoading(false); }
  }

  return (
    <Box sx={{ maxWidth: 760, mx: 'auto', '& .qr-print-only': { display: 'none' },
      '@media print': {
        '& .qr-controls': { display: 'none !important' },
        '& .qr-label': { boxShadow: 'none', border: '1px solid #333', breakInside: 'avoid', width: '85mm', mx: 'auto' },
        '& .qr-print-only': { display: 'block' },
      },
    }}>
      <Stack spacing={2} className="qr-controls">
        <Typography variant="h5" fontWeight={900}>QRラベル発行・印刷</Typography>
        <Alert severity="warning">再発行すると以前のQRは使えなくなります。新しいQRはこの画面で一度だけ表示します。印刷前に対象を確認してください。</Alert>
        {!canIssue && <Alert severity="info">QR発行にはStandard・ProのQR追加契約と農場代表者の権限が必要です。</Alert>}
        <TextField select label="QRの種類" value={kind} disabled={loading} onChange={e => { setKind(e.target.value as Kind); setToken(''); }} fullWidth>
          <MenuItem value="pen">牛房QR</MenuItem>
          <MenuItem value="cattle">牛台帳・個体QR</MenuItem>
          <MenuItem value="calf">子牛台帳・個体QR</MenuItem>
        </TextField>
        <TextField select label="発行対象" value={selectedId} onChange={e => { setSelectedId(e.target.value); setToken(''); }}
          fullWidth disabled={loading || !subjects.length}>
          {subjects.map(s => <MenuItem key={s.id} value={s.id}>{s.kind === 'pen' ? s.label : `${isRealTag(s.tag) ? s.tag + '　' : ''}${s.name}`}</MenuItem>)}
        </TextField>
        {kind !== 'pen' && chosen && !chosenReady && <Alert severity="warning">
          この端末の台帳とサーバーの個体情報が一致しません。耳標・個体識別番号・名号・生年月日と同期状態を確認してください。誤った個体のQR発行を防ぐため、発行を停止しています。
        </Alert>}
        {kind !== 'pen' && <Stack>
          <FormControlLabel control={<Switch checked={showTag} onChange={(_, value) => setShowTag(value)} />} label="耳標番号をラベルに表示" />
          <FormControlLabel control={<Switch checked={showName} onChange={(_, value) => setShowName(value)} />} label="名号をラベルに表示" />
        </Stack>}
        <Button disabled={!canIssue || !chosen || !chosenReady || loading} variant="contained" size="large" onClick={() => void issue()}>
          新しいQRを発行（旧QRは失効）
        </Button>
        <Button disabled={!canIssue || !chosen || loading} variant="outlined" color="error" onClick={() => void revoke()}>
          この対象のQRを失効
        </Button>
        {loading && <CircularProgress size={22} />}
        {error && <Alert severity="error">{error}</Alert>}
        {notice && <Alert severity="success">{notice}</Alert>}
      </Stack>
      {chosen && path && (
        <Paper className="qr-label" sx={{ my: 3, p: 3, textAlign: 'center' }}>
          <Typography fontWeight={900} sx={{ mb: 1 }}>繁殖Farm Pro</Typography>
          <Typography fontWeight={800} sx={{ mb: 1 }}>{printableSubject(chosen, showTag, showName)}</Typography>
          <svg viewBox="0 0 49 49" xmlns="http://www.w3.org/2000/svg"
            aria-label="Farm Pro QRコード" role="img" style={{ width: '100%', maxWidth: 270, background: '#fff' }}>
            <path d={path} fill="#000" />
          </svg>
          <Typography fontSize={11}>QRを読み取るとFarm Proが開きます</Typography>
          <Box className="qr-controls" sx={{ mt: 2 }}>
            <Button variant="contained" onClick={() => window.print()}>このラベルを印刷</Button>
          </Box>
        </Paper>
      )}
      <Box className="qr-controls">
        <Button component={RouterLink} to="/qr-management" variant="outlined">牛房管理へ戻る</Button>
      <Button component={RouterLink} to="/" variant="outlined">ホームへ戻る</Button>
      </Box>
    </Box>
  );
}
export default QrLabelPrintPage;
