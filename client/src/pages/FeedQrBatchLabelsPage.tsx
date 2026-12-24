import { useEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { Alert, Box, Button, Checkbox, Chip, CircularProgress, FormControlLabel, Paper, Stack, Typography } from '@mui/material';
import { Link as RouterLink } from 'react-router-dom';
import { assertFeedQrSession, captureFeedQrSession, getFeedQrLabels, type FeedQrLabel, type FeedQrSession } from '../services/feedQrApi';
import { FEED_QR_LABELS_PER_PAGE, MAX_FEED_QR_BATCH, prepareFeedQrBatch, splitFeedQrBatchPages, validateFeedQrBatch,
  type FeedQrBatchLabel } from '../services/feedQrBatchLabels';
import { QR_BATCH_PRINT_STYLE } from '../utils/qrBatchPrintStyle';

export function FeedQrBatchLabelsPage() {
  const [session, setSession] = useState<FeedQrSession | null>(null);
  const [feeds, setFeeds] = useState<FeedQrLabel[]>([]);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [labels, setLabels] = useState<FeedQrBatchLabel[]>([]);
  const [loading, setLoading] = useState(true);
  const [working, setWorking] = useState<'prepare' | 'print' | null>(null);
  const [progress, setProgress] = useState(0);
  const [error, setError] = useState('');
  const [reload, setReload] = useState(0);
  const [refreshRequired, setRefreshRequired] = useState(false);
  const generation = useRef(0);
  const operation = useRef<AbortController | null>(null);

  function isCurrent() {
    try { if (!session) return false; assertFeedQrSession(session); return session.role === 'owner'; }
    catch { return false; }
  }

  useEffect(() => {
    const ticket = ++generation.current;
    const controller = new AbortController();
    setLoading(true); setSession(null); setFeeds([]); setSelected(new Set()); setLabels([]);
    setError(''); setRefreshRequired(false); setWorking(null);
    void (async () => {
      try {
        const current = captureFeedQrSession();
        if (current.role !== 'owner') throw new Error('飼料QRの発行は農場代表者のみ利用できます。');
        const rows = await getFeedQrLabels(current, controller.signal);
        assertFeedQrSession(current);
        if (ticket === generation.current && !controller.signal.aborted) { setSession(current); setFeeds(rows); }
      } catch (e) {
        if (ticket === generation.current && !controller.signal.aborted) {
          setError(e instanceof Error ? e.message : '飼料QR一覧を確認できませんでした。'); setRefreshRequired(true);
        }
      } finally { if (ticket === generation.current && !controller.signal.aborted) setLoading(false); }
    })();
    return () => { generation.current++; controller.abort(); operation.current?.abort(); operation.current = null; };
  }, [reload]);

  // Clear labels when a different tab changes accounts, even without a new render.
  useEffect(() => {
    const check = () => {
      if (!session || isCurrent()) return;
      operation.current?.abort(); operation.current = null;
      generation.current++;
      setLabels([]); setSelected(new Set()); setWorking(null); setRefreshRequired(true);
      setError('ログイン先が変わりました。画面を開き直してください。');
    };
    window.addEventListener('storage', check);
    window.addEventListener('focus', check);
    const beforePrint = () => { if (session && !isCurrent()) flushSync(check); };
    window.addEventListener('beforeprint', beforePrint);
    return () => {
      window.removeEventListener('storage', check);
      window.removeEventListener('focus', check);
      window.removeEventListener('beforeprint', beforePrint);
    };
  }, [session]);

  useEffect(() => {
    if (working !== 'prepare') return;
    const guard = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ''; };
    window.addEventListener('beforeunload', guard);
    return () => window.removeEventListener('beforeunload', guard);
  }, [working]);

  const current = isCurrent();
  const chosen = feeds.filter(feed => selected.has(feed.id));
  const fresh = feeds.filter(feed => !feed.issued);
  const freshChosen = fresh.filter(feed => selected.has(feed.id)).length;
  const ready = current && !loading && !working && !refreshRequired;
  const pages = splitFeedQrBatchPages(labels);

  function toggle(rows: readonly FeedQrLabel[], checked: boolean) {
    if (!ready || operation.current) return;
    setSelected(previous => {
      const next = new Set(previous);
      for (const row of rows) { if (checked) next.add(row.id); else next.delete(row.id); }
      return next;
    });
  }

  async function run(action: 'prepare' | 'print') {
    if (!session || !ready || operation.current || (action === 'prepare' && (!chosen.length || chosen.length > MAX_FEED_QR_BATCH)) ||
        (action === 'print' && !labels.length)) return;
    const controller = new AbortController();
    operation.current = controller;
    const ticket = generation.current;
    setWorking(action); setError(''); setProgress(0);
    if (action === 'prepare') setLabels([]);
    try {
      if (action === 'prepare') {
        const result = await prepareFeedQrBatch(session, chosen, window.location.origin, {
          signal: controller.signal,
          onProgress: completed => { if (ticket === generation.current && !controller.signal.aborted) setProgress(completed); },
        });
        if (ticket !== generation.current || controller.signal.aborted) return;
        assertFeedQrSession(session);
        setLabels(result);
      } else {
        await validateFeedQrBatch(session, labels, controller.signal);
        if (ticket !== generation.current || controller.signal.aborted) return;
        assertFeedQrSession(session);
        window.print();
      }
    } catch (e) {
      if (ticket === generation.current && !controller.signal.aborted) {
        setLabels([]); setSelected(new Set()); setRefreshRequired(true);
        setError((e instanceof Error ? e.message : 'QRの状態を確認できませんでした。') +
          (action === 'prepare' ? ' 一部のQRが発行済みの場合があります。最新の発行状態を確認してから、もう一度選んでください。' :
            ' 最新の発行状態を確認してから、印刷するQRを選び直してください。'));
      }
    } finally {
      if (operation.current === controller) operation.current = null;
      if (ticket === generation.current && !controller.signal.aborted) setWorking(null);
    }
  }

  return <Box className="qr-batch-print" sx={{ maxWidth: 1000, mx: 'auto' }}>
    <style>{QR_BATCH_PRINT_STYLE}</style>
    <Stack spacing={1.5} className="no-print">
      <Typography variant="h5" fontWeight={900}>飼料QR 一覧印刷</Typography>
      {loading && <Stack direction="row" spacing={1} alignItems="center"><CircularProgress size={22}/><Typography>飼料と発行状態を確認中…</Typography></Stack>}
      {error && <Alert severity="error">{error}</Alert>}
      {session && !current && !error && <Alert severity="warning">ログイン先が変わりました。画面を開き直してください。</Alert>}
      {refreshRequired && <Button variant="outlined" disabled={!!working} onClick={() => setReload(n => n + 1)}>最新の発行状態を確認する</Button>}
      {current && !labels.length && <>
        <Typography color="text.secondary">印刷する飼料を選んでください。未発行の飼料はQRを発行し、発行済みの飼料は同じQRを使います。</Typography>
        <Typography variant="body2" color="text.secondary">A4縦の用紙に6件ずつ印刷できます。飼料名も表示されるので、切り分けて保管場所に掲示できます。</Typography>
        <Paper variant="outlined" sx={{ p: 1.5 }}>
          <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1} justifyContent="space-between" alignItems={{ sm: 'center' }}>
            <FormControlLabel control={<Checkbox checked={feeds.length > 0 && chosen.length === feeds.length}
              indeterminate={chosen.length > 0 && chosen.length < feeds.length} disabled={!ready || !feeds.length}
              onChange={(_, value) => toggle(feeds, value)}/>} label="すべて選ぶ"/>
            <FormControlLabel control={<Checkbox checked={fresh.length > 0 && freshChosen === fresh.length}
              indeterminate={freshChosen > 0 && freshChosen < fresh.length} disabled={!ready || !fresh.length}
              onChange={(_, value) => toggle(fresh, value)}/>} label="未発行をすべて選ぶ"/>
            <Typography fontWeight={900}>選択 {chosen.length}件 ／ A4 {Math.ceil(chosen.length / FEED_QR_LABELS_PER_PAGE)}枚</Typography>
          </Stack>
        </Paper>
        <Box sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr', sm: 'repeat(2,minmax(0,1fr))' }, gap: 1 }}>
          {feeds.map(feed => <Paper key={feed.id} variant="outlined" sx={{ display: 'flex', alignItems: 'center', px: 1, minWidth: 0 }}>
            <FormControlLabel sx={{ m: 0, minWidth: 0, flex: 1, overflowWrap: 'anywhere', minHeight: 48 }}
              control={<Checkbox checked={selected.has(feed.id)} disabled={!ready} onChange={(_, value) => toggle([feed], value)}/>}
              label={feed.name}/>
            <Chip size="small" label={feed.issued ? '発行済み' : '未発行'} color={feed.issued ? 'success' : 'default'}/>
          </Paper>)}
        </Box>
        {!feeds.length && !loading && <Alert severity="info">照合できる有効な飼料マスターがありません。マスター登録と同期状態を確認してください。</Alert>}
        {chosen.length > MAX_FEED_QR_BATCH && <Alert severity="warning">一度に印刷できるのは{MAX_FEED_QR_BATCH}件までです。対象を減らしてください。</Alert>}
        <Button variant="contained" size="large" sx={{ minHeight: 48 }} disabled={!ready || !chosen.length || chosen.length > MAX_FEED_QR_BATCH}
          onClick={() => void run('prepare')}>選択した{chosen.length}件のQRを表示する</Button>
      </>}
      {working && <Stack direction="row" spacing={1} alignItems="center" role="status"><CircularProgress size={22}/>
        <Typography>{working === 'prepare' ? `QRを準備中… ${progress}／${chosen.length}件` : '印刷前にQRの状態を確認中…'}</Typography></Stack>}
      {current && labels.length > 0 && <>
        <Alert severity="success">{labels.length}件の飼料QRを印刷用に表示しました（A4 {pages.length}枚）。</Alert>
        <Button variant="contained" size="large" sx={{ minHeight: 48 }} disabled={!ready} onClick={() => void run('print')}>まとめて印刷する</Button>
        <Typography color="text.secondary">印刷画面で用紙をA4・縦向きにしてください。PDFとして保存することもできます。</Typography>
        <Typography variant="body2" color="text.secondary">ラミネート等で汚れを防ぎ、対象飼料の保管場所に掲示してください。</Typography>
        <Button variant="outlined" disabled={!!working} onClick={() => setReload(n => n + 1)}>対象一覧に戻る</Button>
      </>}
      <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1}>
        <Button component={RouterLink} to="/feed-inventory/qr-labels" variant="outlined" disabled={!!working}>1件ずつ発行する</Button>
        <Button component={RouterLink} to="/feed-inventory" variant="outlined" disabled={!!working}>飼料在庫へ戻る</Button>
      </Stack>
    </Stack>
    {current && pages.length > 0 && <Box sx={{ mt: 2, '@media print': { mt: 0 } }}>
      {pages.map((page, index) => <Box key={index} className="qr-batch-sheet" data-testid="feed-qr-batch-sheet"
        sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr', sm: 'repeat(2,minmax(0,1fr))' }, gap: 1, mb: 2 }}>
        {page.map(label => <Paper key={label.feed.id} variant="outlined" className="qr-batch-label"
          sx={{ p: 2, textAlign: 'center', display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 0.5, minWidth: 0 }}>
          <Typography className="qr-batch-brand" fontWeight={900}>繁殖Farm Pro　飼料管理</Typography>
          <Typography className={'qr-batch-name' + (label.feed.name.length > 28 ? ' qr-batch-name-long' : '')}
            fontWeight={900} sx={{ overflowWrap: 'anywhere', maxWidth: '100%' }}>{label.feed.name}</Typography>
          <svg className="qr-batch-svg" viewBox="0 0 49 49" role="img" aria-label={label.feed.name + 'のQRコード'}
            xmlns="http://www.w3.org/2000/svg" style={{ width: '100%', maxWidth: 220, background: '#fff' }}><path fill="#000" d={label.path}/></svg>
          <Typography className="qr-batch-caption" variant="caption">読み取り → 入庫・出庫</Typography>
        </Paper>)}
      </Box>)}
    </Box>}
  </Box>;
}
