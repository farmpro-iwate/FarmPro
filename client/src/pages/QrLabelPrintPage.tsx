import { useEffect, useMemo, useRef, useState } from 'react';
import { Alert, Box, Button, Chip, CircularProgress, Dialog, DialogActions, DialogContent, DialogTitle, FormControlLabel, MenuItem, Paper, Stack, Switch, TextField, Typography } from '@mui/material';
import { Link as RouterLink, useLocation } from 'react-router-dom';
import { QrBatchLabelPrintPage } from './QrBatchLabelPrintPage';
import { getQrPenManagementSnapshot, isQrPenSessionCurrent, type QrPenManagementSnapshot, type QrPenSession } from '../services/qrPenManagementApi';
import { matchQrLabelTarget, qrLabelReturnPath, type QrLabelTarget } from '../utils/qrLabelTarget';
import { buildFarmProQrLabelUrl } from '../utils/qrLabelPayload';
import { createFarmProQrMatrix, qrMatrixToSvgPath } from '../utils/qrCodeMatrix';

type Kind = 'pen' | 'cattle' | 'calf';
type Category = Kind | 'growing';
type Subject = { kind: Kind; id: string; label: string; tag?: string; name?: string; deviceReady: boolean };
type Action = 'issue' | 'print' | 'rotate' | 'revoke';
const isRealTag = (value?: string) => Boolean(value && !/^TEMP-/i.test(value));
const displaySubject = (s: Subject) => s.kind === 'pen' ? s.label : [isRealTag(s.tag) ? '耳標 ' + s.tag : '', s.name].filter(Boolean).join('　');
function printableSubject(s: Subject, showTag: boolean, showName: boolean) {
  if (s.kind === 'pen') return s.label;
  return [showTag && isRealTag(s.tag) ? '耳標 ' + s.tag : '', showName ? s.name || '' : ''].filter(Boolean).join('　') || '個体QR';
}
function subjectsFor(snapshot: QrPenManagementSnapshot, category: Category, fixedTarget: boolean): Subject[] {
  const kind = category === 'growing' ? 'cattle' : category;
  return kind === 'pen'
    ? snapshot.pens.map(p => ({kind, id:p.id, label:p.name, deviceReady:true}))
    : snapshot.animals.filter(p=>p.kind===kind && (kind!=='cattle'||fixedTarget||
      (category==='growing' ? p.stage==='育成牛' : p.stage!=='育成牛')))
      .map(p=>({kind,id:p.id,label:p.name,tag:p.earTag,name:p.name,deviceReady:p.canPlace}));
}
async function labelRequest(session: QrPenSession, subject: Subject, action: Action | 'status', signal?: AbortSignal) {
  if (!isQrPenSessionCurrent(session) || session.role !== 'owner') throw new Error('ログイン先を確認し、画面を開き直してください。');
  const response = await fetch('/api/qr-management/labels/' + (action==='print'?'batch-print':action), {
    method: 'POST', cache: 'no-store', redirect: 'error', signal,
    headers: {Authorization: 'Bearer ' + session.token, 'Content-Type': 'application/json'},
    body: JSON.stringify(action==='print'?{mode:'print',subjects:[{kind:subject.kind,recordId:subject.id,issued:true}]}:{kind:subject.kind, recordId:subject.id}),
  });
  if (!isQrPenSessionCurrent(session)) throw new Error('ログイン先の農場が変わりました。画面を開き直してください。');
  if (!response.ok) throw new Error(response.status === 403 ? 'QR管理試用版と農場代表者の権限が必要です。' :
    response.status === 409 ? 'すでにQRが発行されています。以前のラベルは引き続き使えます。' :
    'QRの状態を確認できませんでした。');
  const body=await response.json();
  if(!isQrPenSessionCurrent(session))throw new Error('ログイン先の農場が変わりました。');
  if(action==='print'){
    const labels=body?.labels;
    if(!Array.isArray(labels)||labels.length!==1||labels[0]?.kind!==subject.kind||labels[0]?.recordId!==subject.id||typeof labels[0]?.token!=='string')
      throw new Error('QRの再表示結果を確認できませんでした。');
    return labels[0];
  }
  return body;
}

/** A new navigation must not carry the previous label or selected subject. */
export function QrLabelPrintPage() {
  const location = useLocation();
  const target = location.state?.qrLabelTarget as QrLabelTarget | undefined;
  if (new URLSearchParams(location.search).get('batch') === '1') return <QrBatchLabelPrintPage key={location.key}/>;
  return <QrLabelScreen key={location.key} target={target ?? null} />;
}

/** Raw tokens remain only in the current screen's memory, never in storage. */
function QrLabelScreen({ target }: { target: QrLabelTarget | null }) {
  const [category, setCategory] = useState<Category>(target?.kind ?? 'pen');
  const [subjects, setSubjects] = useState<Subject[]>([]);
  const [session, setSession] = useState<QrPenSession | null>(null);
  const [selectedId, setSelectedId] = useState('');
  const [showTag, setShowTag] = useState(true);
  const [showName, setShowName] = useState(true);
  const [token, setToken] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [loading, setLoading] = useState(true);
  const [status, setStatus] = useState<{id:string; issued:boolean} | null>(null);
  const [statusLoading, setStatusLoading] = useState(false);
  const [reload, setReload] = useState(0);
  const [confirmation, setConfirmation] = useState<'rotate' | 'revoke' | null>(null);
  const busy = useRef(false);
  const mounted = useRef(false);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);

  useEffect(() => {
    const controller = new AbortController();
    setToken(''); setSelectedId(''); setSubjects([]); setSession(null);
    setStatus(null); setError(''); setNotice(''); setLoading(true);
    void (async () => {
      const snapshot = await getQrPenManagementSnapshot(controller.signal);
      if (snapshot.session.role !== 'owner') throw new Error('QR発行は農場の代表者のみ利用できます。');
      if (controller.signal.aborted) return;
      setSession(snapshot.session);
      const list = subjectsFor(snapshot, category, Boolean(target)).filter(p => p.id && p.label);
      setSubjects(list);
      if (target) {
        const id = matchQrLabelTarget(target, snapshot);
        if (!id) throw new Error('対象の台帳情報を安全に照合できません。元の画面に戻り、最新の台帳をご確認ください。');
        setSelectedId(id);
      }
    })().catch(e => { if (!controller.signal.aborted) setError(e instanceof Error ? e.message : '取得できませんでした。'); })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [category, target]);

  const chosen = subjects.find(s => s.id === selectedId);
  const chosenReady = Boolean(chosen?.deviceReady);
  const canIssue = Boolean(session && isQrPenSessionCurrent(session) && session.role === 'owner');
  const issued = status?.id === selectedId ? status.issued : null;
  useEffect(() => {
    const controller = new AbortController();
    setStatus(null); setStatusLoading(false);
    if (!chosen || !chosen.deviceReady || !session) return;
    setStatusLoading(true);
    void labelRequest(session, chosen, 'status', controller.signal).then(body => {
      if (typeof body.issued !== 'boolean') throw new Error('QR発行状態を確認できませんでした。');
      if (!controller.signal.aborted) setStatus({id:chosen.id, issued:body.issued});
    }).catch(e => {
      if (!controller.signal.aborted) setError(e instanceof Error ? e.message : 'QRの状態を確認できませんでした。');
    }).finally(() => { if (!controller.signal.aborted) setStatusLoading(false); });
    return () => controller.abort();
  }, [chosen, session, reload]);
  const url = useMemo(() => {
    try { return token ? buildFarmProQrLabelUrl(token) : ''; }
    catch { return ''; }
  }, [token]);
  const path = useMemo(() => {
    try { return url ? qrMatrixToSvgPath(createFarmProQrMatrix(url)) : ''; }
    catch { return ''; }
  }, [url]);

  async function mutate(action: Action) {
    if (!chosen || !chosenReady || !canIssue || !session || busy.current || loading || statusLoading || issued === null ||
        (action === 'issue' ? issued : !issued) || ((action==='rotate'||action==='revoke') && confirmation !== action)) return;
    busy.current = true;
    setConfirmation(null); setLoading(true); setToken(''); setError(''); setNotice('');
    try {
      const snapshot = await getQrPenManagementSnapshot();
      const sameSession = isQrPenSessionCurrent(session) && snapshot.session.token === session.token &&
        snapshot.session.userId === session.userId && snapshot.session.farmId === session.farmId;
      const ready = chosen.kind === 'pen'
        ? snapshot.pens.some(p => p.id === chosen.id && p.name === chosen.label)
        : snapshot.animals.some(p => p.kind === chosen.kind && p.id === chosen.id && p.canPlace);
      if (!mounted.current || !sameSession || !ready || (target && matchQrLabelTarget(target,snapshot) !== chosen.id))
        throw new Error('対象の情報が変わりました。操作せず、画面を開き直してください。');
      const body = await labelRequest(session, chosen, action);
      if (!mounted.current) return;
      if (action === 'revoke') {
        setStatus({id:chosen.id, issued:false});
        setNotice('QRを無効にしました。以前のラベルは破棄してください。');
      } else {
        const nextToken = typeof body.token === 'string' ? body.token : '';
        createFarmProQrMatrix(buildFarmProQrLabelUrl(nextToken));
        setStatus({id:chosen.id, issued:true}); setToken(nextToken);
        setNotice(action==='print'?'QRを表示しました。以前のラベルも引き続き使えます。':'QRを発行しました。この画面で印刷してください。');
      }
    } catch (cause) {
      if (mounted.current) {
        setError(cause instanceof Error ? cause.message : '操作結果を確認できませんでした。');
        setStatus(null); setReload(v => v + 1);
      }
    } finally { busy.current = false; if (mounted.current) setLoading(false); }
  }
  const disabled = !canIssue || !chosenReady || loading || statusLoading || issued === null;
  const back = qrLabelReturnPath(target);

  return (
    <Box sx={{ maxWidth: 760, mx: 'auto', '& .qr-print-only': { display: 'none' },
      '@media print': {
        '& .qr-controls': { display: 'none !important' },
        '& .qr-label': { boxShadow: 'none', border: '1px solid #333', breakInside: 'avoid', width: '85mm', mx: 'auto' },
        '& .qr-print-only': { display: 'block' },
      },
    }}>
      <Stack spacing={2} className="qr-controls">
        <Typography variant="h5" fontWeight={900}>QR発行・印刷</Typography>
        {!target && <>
          <Button component={RouterLink} to="/qr-management/labels?batch=1" variant="contained" size="large" sx={{minHeight:48}}>まとめて発行・印刷</Button>
          <TextField select label="QRの種類" value={category} disabled={loading} onChange={e => { setCategory(e.target.value as Category); setToken(''); }} fullWidth>
            <MenuItem value="pen">牛房QR</MenuItem><MenuItem value="cattle">繁殖牛・個体QR</MenuItem><MenuItem value="growing">育成牛・個体QR</MenuItem><MenuItem value="calf">子牛・個体QR</MenuItem>
          </TextField>
          <TextField select label="発行対象" value={selectedId} onChange={e => {
            setSelectedId(e.target.value); setToken(''); setError(''); setNotice(''); setStatus(null); setConfirmation(null);
          }} fullWidth disabled={loading || !subjects.length}>
            {subjects.map(s => <MenuItem key={s.id} value={s.id}>{displaySubject(s)}</MenuItem>)}
          </TextField>
        </>}
        {target && chosen && <Paper variant="outlined" sx={{p:2}}>
          <Stack direction="row" alignItems="center" justifyContent="space-between" useFlexGap flexWrap="wrap" spacing={1}>
            <Typography variant="h6" fontWeight={900}>{displaySubject(chosen)}</Typography>
            {issued !== null && <Chip label={issued ? '発行済み' : '未発行'} color={issued ? 'success' : 'default'} />}
          </Stack>
        </Paper>}
        {chosen && !chosenReady && <Alert severity="warning">端末とサーバーの個体情報を照合できないため、QRを発行できません。台帳をご確認ください。</Alert>}
        {(loading || statusLoading) && <Stack direction="row" alignItems="center" spacing={1}><CircularProgress size={22} /><Typography>確認中…</Typography></Stack>}
        {error && <Alert severity="error">{error}</Alert>}
        {chosen && issued === null && !loading && !statusLoading && chosenReady &&
          <Button variant="outlined" onClick={() => setReload(v=>v+1)}>発行状態を確認し直す</Button>}
        {chosen && issued === false && <Button disabled={disabled} variant="contained" size="large" sx={{minHeight:48}} onClick={() => void mutate('issue')}>QRを発行する</Button>}
        {chosen && issued === true && !path && <>
          <Button disabled={disabled} variant="contained" size="large" sx={{minHeight:48}} onClick={()=>void mutate('print')}>QRを再表示する</Button>
          <Typography color="text.secondary" variant="body2">以前のラベルはそのまま使えます。従来のQRは印刷用のQRを追加します。</Typography>
        </>}
        {notice && <Alert severity="success">{notice}</Alert>}
      </Stack>
      {chosen && path && canIssue && (
        <Paper className="qr-label" sx={{ my: 2, p: 3, textAlign: 'center' }}>
          <Typography fontWeight={900} sx={{ mb: 1 }}>繁殖Farm Pro</Typography>
          <Typography fontWeight={800} sx={{ mb: 1 }}>{printableSubject(chosen, showTag, showName)}</Typography>
          <svg viewBox="0 0 49 49" xmlns="http://www.w3.org/2000/svg" aria-label="Farm Pro QRコード" role="img"
            style={{ width: '100%', maxWidth: 270, background: '#fff' }}><path d={path} fill="#000" /></svg>
          <Typography fontSize={11}>QRを読み取るとFarm Proが開きます</Typography>
          <Box className="qr-controls" sx={{ mt: 2 }}>
            <Button variant="contained" size="large" onClick={() => window.print()} sx={{minHeight:48}}>このラベルを印刷</Button>
            <Typography color="text.secondary" variant="body2" sx={{mt:1}}>必要な枚数を印刷してください。あとから再表示できます。</Typography>
          </Box>
        </Paper>
      )}
      {chosen && chosenReady && <Stack className="qr-controls" spacing={1} sx={{my:2}}>
        {category !== 'pen' && (issued === false || !!path) && <Box component="details" sx={{color:'text.secondary'}}>
          <Typography component="summary" sx={{cursor:'pointer',py:1}}>ラベル表示設定</Typography>
          <FormControlLabel control={<Switch checked={showTag} onChange={(_, value) => setShowTag(value)} />} label="耳標番号を印刷する" />
          <FormControlLabel control={<Switch checked={showName} onChange={(_, value) => setShowName(value)} />} label="名号を印刷する" />
        </Box>}
        {issued === true && <Box component="details" sx={{color:'text.secondary'}}>
          <Typography component="summary" sx={{cursor:'pointer',py:1}}>ラベルの紛失・交換時の操作</Typography>
          <Stack spacing={1}>
            <Typography variant="body2">紛失や交換のときだけ再発行してください。以前のラベルは使えなくなります。</Typography>
            <Button variant="outlined" disabled={disabled} onClick={() => setConfirmation('rotate')}>QRを再発行する</Button>
            <Button variant="outlined" color="error" disabled={disabled} onClick={() => setConfirmation('revoke')}>QRを無効にする</Button>
          </Stack>
        </Box>}
      </Stack>}
      <Stack direction={{xs:'column',sm:'row'}} spacing={1} className="qr-controls" sx={{mt:2}}>
        <Button disabled={loading && !!chosen} component={RouterLink} to={back} variant="outlined">{back === '/qr-management' ? '牛房管理へ戻る' : 'カルテへ戻る'}</Button>
        <Button disabled={loading && !!chosen} component={RouterLink} to="/" variant="outlined">ホームへ戻る</Button>
      </Stack>
      <Dialog open={!!confirmation} onClose={() => setConfirmation(null)} fullWidth maxWidth="xs" className="qr-controls">
        <DialogTitle>{confirmation === 'rotate' ? 'QRを再発行しますか？' : 'QRを無効にしますか？'}</DialogTitle>
        <DialogContent><Stack spacing={1}>
          <Typography fontWeight={900}>{chosen && displaySubject(chosen)}</Typography>
          <Alert severity="warning">現在使用しているQRラベルは読み取れなくなります。</Alert>
        </Stack></DialogContent>
        <DialogActions>
          <Button onClick={() => setConfirmation(null)}>キャンセル</Button>
          <Button color={confirmation === 'revoke' ? 'error' : 'primary'} variant="contained" disabled={disabled}
            onClick={() => confirmation && void mutate(confirmation)}>{confirmation === 'rotate' ? '再発行する' : '無効にする'}</Button>
        </DialogActions>
      </Dialog>
    </Box>
  );
}
export default QrLabelPrintPage;
