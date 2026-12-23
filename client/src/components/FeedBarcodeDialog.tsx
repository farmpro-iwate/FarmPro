import { useEffect, useRef, useState } from 'react';
import { Alert, Button, Dialog, DialogActions, DialogContent, DialogTitle, MenuItem, Stack, TextField } from '@mui/material';
import { attachFeedBarcode, getMasterListForPageOpen } from '../services/masterApi';
import type { Master } from '../types/master';
import { displayFeedBarcode, isFeedCode39, parseFeedBarcode, parseManualFeedBarcode, resolveFeedBarcode } from '../utils/feedBarcode';
import { FeedBarcodeCamera } from './FeedBarcodeCamera';

export function FeedBarcodeDialog({ onClose, onSelect, onNew, verifyOwner }: {
  verifyOwner: () => boolean;
  onClose: () => void;
  onSelect: (feed: Master, all: Master[]) => void;
  onNew: (code: string, all: Master[]) => void;
}) {
  const [input, setInput] = useState('');
  const [format, setFormat] = useState<'jan' | 'code39'>('jan');
  const [existingId, setExistingId] = useState('');
  const [attaching, setAttaching] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [syncWarning, setSyncWarning] = useState(false);
  const [match, setMatch] = useState<{ feed?: Master; code: string; all: Master[] } | null>(null);
  const request = useRef(0);
  useEffect(() => () => { request.current++; }, []);
  async function lookup(value: string, manual = false) {
    if (!verifyOwner()) return;
    const code = manual ? parseManualFeedBarcode(value, format) : parseFeedBarcode(value);
    setMatch(null); setExistingId(''); setError(''); setSyncWarning(false);
    if (!code) { setError(format === 'jan' ? '正しい8桁または13桁のJANコードを入力してください。メーカー独自コードは形式を切り替えてください。' : '正しいメーカー商品コード（Code 39）を入力してください。'); return; }
    const ticket = ++request.current;
    setFormat(isFeedCode39(code) ? 'code39' : 'jan');
    setInput(displayFeedBarcode(code)); setLoading(true);
    try {
      let offline = false;
      const all = await getMasterListForPageOpen('feed', review => { offline = !!review.error; });
      if (ticket === request.current) setSyncWarning(offline);
      if (ticket !== request.current || !verifyOwner()) return;
      const result = resolveFeedBarcode(code, all);
      if (result.status === 'found') setMatch({ feed: result.feed, code, all });
      else if (result.status === 'missing') setMatch({ code, all });
      else setError(result.status === 'inactive' ? '無効な飼料マスターに登録済みです。マスター管理で確認してください。'
        : 'バーコードまたは飼料名が複数のマスターに登録されています。誤選択を防ぐため処理を中止しました。');
    } catch {
      if (ticket === request.current) setError('飼料マスターを確認できませんでした。もう一度お試しください。');
    } finally { if (ticket === request.current) setLoading(false); }
  }
  const eligible = match && !match.feed ? match.all.filter(feed => feed.active && !feed.barcode &&
    !match.all.some(row => row.id !== feed.id && row.name.trim().toLocaleLowerCase() === feed.name.trim().toLocaleLowerCase())) : [];
  async function attach() {
    const feed = eligible.find(row => String(row.id) === existingId);
    if (!match || !feed || attaching || !verifyOwner()) return;
    setAttaching(true); setError('');
    const ticket = ++request.current;
    try {
      const saved = await attachFeedBarcode(feed.id, feed.name, match.code);
      if (ticket === request.current) onSelect(saved, match.all.map(row => row.id === saved.id ? saved : row));
    } catch (cause) {
      if (ticket === request.current) setError(cause instanceof Error ? cause.message : 'バーコードを登録できませんでした。');
    } finally { if (ticket === request.current) setAttaching(false); }
  }
  return <Dialog open onClose={() => { if (!attaching) onClose(); }} fullWidth maxWidth="sm" PaperProps={{ sx: { m: 1, width: 'calc(100% - 16px)' } }}>
    <DialogTitle>飼料バーコード読み取り</DialogTitle>
    <DialogContent>
      <Stack spacing={2} sx={{ pt: 1 }}>
        <FeedBarcodeCamera disabled={loading || attaching || !!match} onScan={code => void lookup(code)} />
        <TextField select label="コード形式（手入力）" value={format} disabled={loading || attaching}
          onChange={event => { request.current++; setFormat(event.target.value as 'jan' | 'code39'); setMatch(null); setError(''); setExistingId(''); setSyncWarning(false); }} fullWidth>
          <MenuItem value="jan">JAN（8桁・13桁）</MenuItem>
          <MenuItem value="code39">メーカー独自コード（Code 39）</MenuItem>
        </TextField>
        <TextField label={format === 'jan' ? 'JANコード（8桁・13桁）' : 'メーカー商品コード（Code 39）'} value={input} disabled={loading || attaching}
          inputProps={{ inputMode: format === 'jan' ? 'numeric' : 'text', maxLength: format === 'jan' ? 13 : 55 }}
          helperText={format === 'code39' ? '例：322248 または *322248*' : undefined}
          onKeyDown={event => { if (event.key === 'Enter') { event.preventDefault(); if (!loading && !attaching && input.trim()) void lookup(input, true); } }}
          onChange={event => { request.current++; setInput(event.target.value); setMatch(null); setError(''); setSyncWarning(false); }} fullWidth />
        <Button type="button" variant="outlined" onClick={() => void lookup(input, true)} disabled={loading || attaching || !input.trim()}>
          {loading ? '照合中…' : '照合する'}
        </Button>
        {syncWarning && <Alert severity="warning">クラウドを確認できないため、端末内の飼料を照合しました。別端末の登録内容は未確認です。</Alert>}
        {error && <Alert severity="warning">{error}</Alert>}
        {match?.feed && <Alert severity="success">登録済み：{match.feed.name}。商品を確認して選択してください。</Alert>}
        {match && !match.feed && <Alert severity="info">未登録の{isFeedCode39(match.code) ? 'メーカー商品コード' : 'JANコード'}です。既存の飼料に紐付けるか、新しい飼料として登録してください。</Alert>}
        {eligible.length > 0 && <TextField select label="既存の飼料に紐付け" value={existingId}
          onChange={event => setExistingId(event.target.value)} disabled={attaching} fullWidth>
          <MenuItem value="">選択してください</MenuItem>
          {eligible.map(feed => <MenuItem key={feed.id} value={String(feed.id)}>{feed.name}</MenuItem>)}
        </TextField>}
      </Stack>
    </DialogContent>
    <DialogActions sx={{ px: 2, pb: 2, flexWrap: 'wrap' }}>
      <Button type="button" onClick={onClose} disabled={attaching}>キャンセル</Button>
      {match?.feed && <Button type="button" variant="contained" onClick={() => onSelect(match.feed!, match.all)}>この飼料を選択</Button>}
      {match && !match.feed && <>
        {!!existingId && <Button type="button" variant="contained" disabled={attaching} onClick={() => void attach()}>{attaching ? '登録中…' : isFeedCode39(match.code) ? '既存飼料にコードを登録' : '既存飼料にJANを登録'}</Button>}
        <Button type="button" variant={existingId ? 'outlined' : 'contained'} disabled={attaching || !!existingId} onClick={() => onNew(match.code, match.all)}>飼料を新規登録</Button>
      </>}
    </DialogActions>
  </Dialog>;
}
