import { useEffect, useRef, useState } from 'react';
import { Alert, Box, Button, Chip, CircularProgress, Dialog, DialogActions, DialogContent, DialogTitle,
  MenuItem, Paper, Stack, TextField, Typography } from '@mui/material';
import { Link as RouterLink, useLocation } from 'react-router-dom';
import { assertFeedQrSession, captureFeedQrSession, getFeedQrLabels, printFeedQr, revokeFeedQr,
  type FeedQrLabel, type FeedQrSession } from '../services/feedQrApi';
import { buildFeedQrLabelUrl } from '../utils/feedQrPayload';
import { createFarmProQrMatrix, qrMatrixToSvgPath } from '../utils/qrCodeMatrix';
import { FeedQrBatchLabelsPage } from './FeedQrBatchLabelsPage';

export function FeedQrLabelsPage() {
  const location = useLocation();
  if (new URLSearchParams(location.search).get('batch') === '1') return <FeedQrBatchLabelsPage key={location.key}/>;
  return <FeedQrLabelScreen key={location.key}/>;
}

function FeedQrLabelScreen() {
  const [session, setSession] = useState<FeedQrSession | null>(null);
  const [labels, setLabels] = useState<FeedQrLabel[]>([]);
  const [selectedId, setSelectedId] = useState('');
  const [path, setPath] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [revoke, setRevoke] = useState(false);
  const version = useRef(0);
  const selected = labels.find(r => r.id === selectedId);
  const [reload, setReload] = useState(0);
  useEffect(() => {
    const ticket = ++version.current;
    const controller = new AbortController();
    setBusy(true); setError(''); setNotice(''); setPath(''); setSession(null); setLabels([]); setSelectedId('');
    void (async () => {
      try {
        const current = captureFeedQrSession();
        if (current.role !== 'owner') throw new Error('飼料QRの発行は農場代表者のみ利用できます。');
        const rows = await getFeedQrLabels(current, controller.signal);
        if (ticket !== version.current) return;
        assertFeedQrSession(current);
        setSession(current); setLabels(rows);
      } catch (e) { if (ticket === version.current) setError(e instanceof Error ? e.message : 'QR一覧の確認に失敗しました。'); }
      finally { if (ticket === version.current) setBusy(false); }
    })();
    return () => { version.current++; controller.abort(); };
  }, [reload]);
  function isCurrent() {
    try { if (!session) return false; assertFeedQrSession(session); return session.role === 'owner'; }
    catch { return false; }
  }
  async function mutate(action: 'print'|'revoke') {
    if (busy || !selected || !session || !isCurrent()) return;
    const ticket = ++version.current;
    const target = selected;
    setRevoke(false); setBusy(true); setError(''); setNotice(''); setPath('');
    try {
      if (action === 'revoke') await revokeFeedQr(session, target);
      else {
        const token = await printFeedQr(session, target);
        const labelPath = qrMatrixToSvgPath(createFarmProQrMatrix(buildFeedQrLabelUrl(token, window.location.origin)));
        if (ticket === version.current) setPath(labelPath);
      }
      const next = await getFeedQrLabels(session);
      if (ticket !== version.current) return;
      const current = next.find(r => r.id === target.id && r.createdAt === target.createdAt && r.name === target.name);
      if (!current || current.issued !== (action === 'print')) throw new Error('QR発行状態が変わりました。一覧を確認し直してください。');
      setLabels(next);
      setNotice(action === 'print' ? 'QRを表示しました。保管場所に掲示するラベルを印刷してください。' : 'QRを無効にしました。古いラベルは破棄してください。');
    } catch (e) {
      if (ticket === version.current) { setPath(''); setLabels([]); setSelectedId(''); setError(e instanceof Error ? e.message : 'QRの処理結果を確認できません。'); }
    } finally { if (ticket === version.current) setBusy(false); }
  }
  if (session && !isCurrent()) return <Alert severity="warning">ログイン先が変わりました。画面を開き直してください。</Alert>;
  return <Box sx={{maxWidth:760,mx:'auto','@media print':{
    '& .qr-controls':{display:'none !important'},
    '& .qr-label':{boxShadow:'none',border:'1px solid #333',breakInside:'avoid',width:'85mm',mx:'auto'}
  }}}>
    <Stack spacing={2} className="qr-controls">
      <Typography variant="h5" fontWeight={900}>飼料QR発行・印刷</Typography>
      <Alert severity="info">飼料マスターごとにQRを発行します。保管場所に掲示し、スマホ標準カメラで読み取れます。既存のQR管理オプションに含まれます。</Alert>
      <Button component={RouterLink} to="/feed-inventory/qr-labels?batch=1" variant="contained" size="large" disabled={busy}>一覧でまとめて印刷</Button>
      {busy && <CircularProgress size={24}/>}
      {error && <Alert severity="error">{error}</Alert>}
      {!busy && session && !labels.length && <Alert severity="warning">照合できる有効な飼料マスターがありません。マスター登録と同期状態を確認してください。</Alert>}
      {labels.length > 0 && <TextField select fullWidth label="発行対象の飼料" value={selectedId} disabled={busy}
        onChange={e => {setSelectedId(e.target.value);setPath('');setNotice('');setError('');}}>
        <MenuItem value="">選択してください</MenuItem>
        {labels.map(r => <MenuItem value={r.id} key={r.id}>{r.name}</MenuItem>)}
      </TextField>}
      {selected && <Chip label={selected.issued?'発行済み':'未発行'} color={selected.issued?'success':'default'} sx={{alignSelf:'flex-start'}}/>}
      {selected && !path && <Button variant="contained" size="large" disabled={busy || !isCurrent()}
        onClick={() => void mutate('print')}>{selected.issued?'QRを再表示する':'QRを発行する'}</Button>}
      {notice && <Alert severity="success">{notice}</Alert>}
    </Stack>
    {selected && path && isCurrent() && !busy && <Paper variant="outlined" className="qr-label" sx={{my:2,p:3,textAlign:'center'}}>
      <Typography fontWeight={900}>繁殖Farm Pro　飼料管理</Typography>
      <Typography variant="h6" fontWeight={900} sx={{my:1,overflowWrap:'anywhere'}}>{selected.name}</Typography>
      <svg viewBox="0 0 49 49" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="飼料QRコード"
        style={{width:'100%',maxWidth:270,background:'#fff'}}><path d={path} fill="#000"/></svg>
      <Typography variant="body2">読み取り → 入庫・出庫</Typography>
      <Stack className="qr-controls" spacing={1} sx={{mt:2}}>
        <Button variant="contained" onClick={() => {if(isCurrent()) window.print();}}>このラベルを印刷</Button>
        <Typography variant="body2" color="text.secondary">ラミネート等で汚れを防ぎ、対象飼料の保管場所に掲示してください。名称を変更した場合は旧QRが使えなくなるため、QRを新たに発行してください。</Typography>
      </Stack>
    </Paper>}
    <Stack spacing={1} className="qr-controls" sx={{mt:2}}>
      {selected?.issued && <Button color="error" variant="outlined" disabled={busy || !isCurrent()} onClick={() => setRevoke(true)}>QRを無効にする</Button>}
      <Button disabled={busy} variant="outlined" onClick={() => setReload(v=>v+1)}>発行状態を更新</Button>
      <Button component={RouterLink} to="/masters" variant="outlined">マスター登録へ戻る</Button>
      <Button component={RouterLink} to="/feed-inventory" variant="outlined">飼料在庫へ戻る</Button>
    </Stack>
    <Dialog open={revoke} onClose={() => setRevoke(false)} className="qr-controls">
      <DialogTitle>飼料QRを無効にしますか？</DialogTitle>
      <DialogContent><Alert severity="warning">この飼料の発行済みQRが使用できなくなります。飼料マスター・在庫は削除されません。</Alert></DialogContent>
      <DialogActions><Button onClick={() => setRevoke(false)}>キャンセル</Button><Button color="error" disabled={busy} onClick={() => void mutate('revoke')}>無効にする</Button></DialogActions>
    </Dialog>
  </Box>;
}
