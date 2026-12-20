import { useEffect, useRef, useState } from 'react';
import { Link as RouterLink } from 'react-router-dom';
import { Alert, Button, Card, CardContent, Checkbox, Chip, CircularProgress, Dialog,
  DialogActions, DialogContent, DialogTitle, FormControlLabel, Stack, TextField, Typography } from '@mui/material';
import { captureQrContractSession, isQrContractSessionCurrent, getQrOperatorBankApplications, confirmQrOperatorBankReceipt,
  type QrOperatorBankApplication, type QrSession } from '../services/qrContractApi';

const statuses:Record<QrOperatorBankApplication['status'],string>={
  pending_payment:'入金待ち',active:'契約中',cancelled:'取消済み',expired:'期限切れ',
};
const formatDate=(v:string|null|undefined)=>{
  if(!v||!Number.isFinite(Date.parse(v)))return '未設定';
  return new Intl.DateTimeFormat('ja-JP',{timeZone:'Asia/Tokyo',year:'numeric',month:'long',day:'numeric'}).format(new Date(v));
};
function rowStatus(a:QrOperatorBankApplication){
  return a.status==='expired'&&a.confirmedAt?'契約終了':statuses[a.status];
}

export function OperatorQrBankTransfersPage(){
  const [session,setSession]=useState<QrSession|null>(null);
  const [rows,setRows]=useState<QrOperatorBankApplication[]>([]);
  const [loading,setLoading]=useState(true);
  const [busy,setBusy]=useState(false);
  const [loaded,setLoaded]=useState(false);
  const [error,setError]=useState('');
  const [message,setMessage]=useState('');
  const [showAll,setShowAll]=useState(false);
  const [revision,setRevision]=useState(0);
  const [selected,setSelected]=useState<QrOperatorBankApplication|null>(null);
  const [amount,setAmount]=useState('');
  const [checked,setChecked]=useState(false);
  const lock=useRef(false);
  const mounted=useRef(true);
  useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;};},[]);
  useEffect(()=>{
    const controller=new AbortController();
    setLoaded(false);setLoading(true);setRows([]);setSelected(null);setSession(null);
    try{
      const s=captureQrContractSession();
      setSession(s);
      void getQrOperatorBankApplications(s,controller.signal).then(data=>{
        if(!controller.signal.aborted&&isQrContractSessionCurrent(s)){setRows(data);setLoaded(true);}
      }).catch(e=>{
        if(!controller.signal.aborted)setError(e instanceof Error?e.message:'申込一覧を確認できません。');
      }).finally(()=>{if(!controller.signal.aborted)setLoading(false);});
    }catch(e){setError(e instanceof Error?e.message:'ログインを確認してください。');setLoading(false);}
    return()=>controller.abort();
  },[revision]);
  // Ignore a stale result after another farm/account signs in, including a change in another tab.
  useEffect(()=>{
    const check=()=>{
      if(session&&!isQrContractSessionCurrent(session)){
        setRows([]);setLoaded(false);setSelected(null);setError('ログインが変わりました。画面を開き直してください。');
      }
    };
    window.addEventListener('storage',check);
    window.addEventListener('focus',check);
    return()=>{window.removeEventListener('storage',check);window.removeEventListener('focus',check);};
  },[session]);
  const current=loaded&&!!session&&isQrContractSessionCurrent(session);
  const pending=current?rows.filter(a=>a.status==='pending_payment'):[];
  const displayed=current?(showAll?rows:pending):[];
  function begin(a:QrOperatorBankApplication){
    if(!current||busy||a.status!=='pending_payment')return;
    setAmount('');setChecked(false);setError('');setMessage('');setSelected(a);
  }
  function refresh(){
    if(lock.current)return;
    setError('');setMessage('');setRevision(v=>v+1);
  }
  async function confirm(){
    if(lock.current||!current||!session||!selected||!checked||amount.trim()!=='9680')return;
    lock.current=true;setBusy(true);setError('');setMessage('');
    try{
      const result=await confirmQrOperatorBankReceipt(session,selected,Number(amount));
      if(!mounted.current||!isQrContractSessionCurrent(session))return;
      setMessage(result.alreadyActive?'この申込みの入金は確認済みです。利用期限は変更していません。':
        `${result.application.farmName}のQR管理を有効にしました。利用期限：${formatDate(result.application.expiresAt)}`);
      setSelected(null);setRevision(v=>v+1);
    }catch(e){
      if(mounted.current&&isQrContractSessionCurrent(session)){
        setError(e instanceof Error?e.message:'入金確認の結果が不明です。再操作せず一覧をご確認ください。');
        setSelected(null);setRevision(v=>v+1);
      }
    }finally{
      lock.current=false;
      if(mounted.current)setBusy(false);
    }
  }
  return <Stack spacing={2} sx={{width:'100%',maxWidth:900,mx:'auto'}}>
    <Alert severity="warning">試験専用・架空データです。実際の振込は行わないでください。</Alert>
    <Typography variant="h5" fontWeight={800}>QR銀行振込申込管理</Typography>
    <Typography color="text.secondary">QR管理 年払い（9,680円・税込）の申込みと入金確認</Typography>
    {error&&<Alert severity="warning">{error}</Alert>}
    {message&&current&&<Alert severity="success">{message}</Alert>}
    <Stack direction={{xs:'column',sm:'row'}} spacing={1}>
      <Button variant="outlined" onClick={refresh} disabled={loading||busy}>最新の一覧を読み込む</Button>
      <Button component={RouterLink} to="/operator/bank-transfers" disabled={busy}>本体の銀行振込申込管理へ</Button>
    </Stack>
    {loading&&<Stack direction="row" spacing={1} alignItems="center"><CircularProgress size={20}/><Typography>申込みを確認しています…</Typography></Stack>}
    {current&&<>
      <Stack direction={{xs:'column',sm:'row'}} spacing={1}>
        <Button variant={!showAll?'contained':'outlined'} onClick={()=>setShowAll(false)} disabled={busy}>入金待ち（{pending.length}件）</Button>
        <Button variant={showAll?'contained':'outlined'} onClick={()=>setShowAll(true)} disabled={busy}>すべて（{rows.length}件）</Button>
      </Stack>
      {!displayed.length&&<Alert severity="info">{showAll?'QR銀行振込の申込みはありません。':'入金待ちの申込みはありません。'}</Alert>}
      {displayed.map(a=><Card key={a.farmId+':'+a.id} variant="outlined">
        <CardContent><Stack spacing={1}>
          <Stack direction="row" justifyContent="space-between" alignItems="flex-start" spacing={1}>
            <Typography variant="h6" fontWeight={800} sx={{overflowWrap:'anywhere'}}>{a.farmName}</Typography>
            <Chip size="small" label={rowStatus(a)} color={a.status==='active'?'success':a.status==='pending_payment'?'warning':'default'}/>
          </Stack>
          <Typography>代表者：{a.name}</Typography>
          <Typography sx={{overflowWrap:'anywhere'}}>登録メール：{a.email}</Typography>
          <Typography>申込日：{formatDate(a.createdAt)}</Typography>
          {a.status==='pending_payment'&&<Typography>入金期限：{formatDate(a.dueAt)}</Typography>}
          {a.confirmedAt&&<Typography>入金確認日：{formatDate(a.confirmedAt)}</Typography>}
          {a.expiresAt&&<Typography>利用期限：{formatDate(a.expiresAt)}</Typography>}
          <Typography fontWeight={700}>年額：9,680円（税込）</Typography>
          <Typography variant="caption" color="text.secondary" sx={{overflowWrap:'anywhere'}}>受付番号：{a.id}</Typography>
          {a.status==='pending_payment'&&<Button variant="contained" onClick={()=>begin(a)} disabled={busy}>入金確認</Button>}
        </Stack></CardContent>
      </Card>)}
    </>}
    <Dialog open={!!selected&&current} onClose={()=>{if(!busy)setSelected(null);}} fullWidth maxWidth="xs" aria-labelledby="qr-bank-confirm-title">
      <DialogTitle id="qr-bank-confirm-title">入金を確認して有効化</DialogTitle>
      <DialogContent>
        {selected&&<Stack spacing={2} sx={{pt:1}}>
          <Typography fontWeight={800}>{selected.farmName} ／ {selected.name}</Typography>
          <Typography sx={{overflowWrap:'anywhere'}}>{selected.email}</Typography>
          <Typography>QR年払い：9,680円（税込）</Typography>
          <Alert severity="info">実際のご入金を確認してください。確認日から1年間、QR管理だけが有効になります。本体プランは変更されません。</Alert>
          <TextField label="実際の入金額（円）" inputProps={{inputMode:'numeric',pattern:'[0-9]*'}} value={amount}
            disabled={busy} autoComplete="off" onChange={e=>setAmount(e.target.value)} error={amount!==''&&amount.trim()!=='9680'}
            helperText={amount!==''&&amount.trim()!=='9680'?'9,680円の入金が確認できない場合は処理できません。':'入金明細の金額を入力してください。'} fullWidth/>
          <FormControlLabel control={<Checkbox checked={checked} disabled={busy} onChange={e=>setChecked(e.target.checked)}/>}
            label="振込名義・対象の申込み・入金額を照合しました"/>
        </Stack>}
      </DialogContent>
      <DialogActions>
        <Button disabled={busy} onClick={()=>setSelected(null)}>戻る</Button>
        <Button variant="contained" onClick={confirm} disabled={busy||!checked||amount.trim()!=='9680'||!current}>
          {busy?'処理中…':'入金確認・1年間有効化'}
        </Button>
      </DialogActions>
    </Dialog>
  </Stack>;
}
