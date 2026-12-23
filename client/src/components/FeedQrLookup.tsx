import { useEffect, useState } from 'react';
import { Alert, Button, Paper, Stack, Typography } from '@mui/material';
import { useNavigate } from 'react-router-dom';
import type { FeedQrSelection } from '../services/feedQrApi';
import { assertFeedQrSession, stageFeedQrDraft } from '../services/feedQrApi';
import { getAllRecords } from '../storage/repository';
import type { FeedInventoryRecord } from '../services/feedInventoryApi';
import { weightInventoryByFeed, rollInventoryByFeed, countInventoryByFeed } from '../utils/feedInventorySummary';

export function FeedQrLookup({ selection }: { selection: FeedQrSelection }) {
  const navigate = useNavigate();
  const [rows, setRows] = useState<FeedInventoryRecord[] | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    let active = true; setRows(null); setError('');
    void getAllRecords<FeedInventoryRecord>('feedInventory').then(all => {
      assertFeedQrSession(selection.session);
      if (active) setRows(all.filter(row => row.feedName === selection.feed.name));
    }).catch(() => {if(active)setError('端末内の在庫を確認できません。');});
    return () => {active=false;};
  }, [selection]);
  function next(direction: 'in'|'out') {
    try {
      const draftId = stageFeedQrDraft(selection, direction);
      navigate('/feed-inventory/new?source=feed-qr'+(direction==='out'?'&mode=use':''), { replace:true, state:{feedQrDraftId:draftId} });
    } catch (e) {setError(e instanceof Error?e.message:'QRを読み直してください。');}
  }
  try { assertFeedQrSession(selection.session); } catch { return <Alert severity="warning">ログイン先が変わりました。QRを読み直してください。</Alert>; }
  const amounts = rows ? [
    ...weightInventoryByFeed(rows).map(r=>({unit:'kg',amount:r.quantityKg})),
    ...rollInventoryByFeed(rows).map(r=>({unit:'ロール',amount:r.quantity})),
    ...countInventoryByFeed(rows).map(r=>({unit:r.unit,amount:r.quantity})),
  ] : [];
  return <Paper variant="outlined" sx={{p:2}}>
    <Stack spacing={2}>
      <Typography variant="h5" fontWeight={900}>{selection.feed.name}</Typography>
      <Typography variant="body2" color="text.secondary">現在庫（この端末の最終同期データ）</Typography>
      {rows === null ? <Typography>在庫確認中…</Typography> : amounts.length ? amounts.map(r =>
        <Typography key={r.unit} variant="h6" fontWeight={800}>{r.amount.toLocaleString('ja-JP')}{r.unit}</Typography>) : <Typography>在庫記録はありません</Typography>}
      {error && <Alert severity="warning">{error}</Alert>}
      <Alert severity="info">対象の飼料を確認してください。読み取りでは在庫は変更されません。</Alert>
      <Button variant="contained" size="large" onClick={()=>next('in')}>入庫する</Button>
      <Button variant="outlined" size="large" onClick={()=>next('out')}>使用・出庫する</Button>
    </Stack>
  </Paper>;
}
