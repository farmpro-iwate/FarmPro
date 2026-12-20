import { useEffect, useRef, useState } from 'react';
import { Link as RouterLink, useLocation } from 'react-router-dom';
import { Alert, Button, Card, CardContent, Dialog, DialogTitle, DialogContent, DialogActions, Stack, Typography } from '@mui/material';
import { applyQrBank, cancelQrBank, captureQrContractSession, getQrContractOverview, isQrContractSessionCurrent,
  startQrTestCard, openQrTestPortal, startQrLiveCard, openQrLivePortal, type QrContractOverview, type QrSession } from '../services/qrContractApi';
import { QR_ADDON_OFFER } from '../plans/qr-addon';

const statusLabel:Record<QrContractOverview['status'],string>={
  none:'未契約',active:'利用中',checkout_pending:'決済確認中',pending_payment:'入金待ち',
  ended:'契約終了',review:'契約状況の確認が必要',pilot:'試用中',
};
function date(value:string|null){
  return value&&Number.isFinite(Date.parse(value))?new Intl.DateTimeFormat('ja-JP',{timeZone:'Asia/Tokyo',year:'numeric',month:'long',day:'numeric'}).format(new Date(value)):null;
}
type Action='card'|'bank'|'cancel'|'portal';
export function QrContractPage(){
  const [snapshot,setSnapshot]=useState<QrContractOverview|null>(null);
  const [session,setSession]=useState<QrSession|null>(null);
  const [error,setError]=useState('');
  const [busy,setBusy]=useState(false);
  const [action,setAction]=useState<Action|null>(null);
  const [refresh,setRefresh]=useState(0);
  const lock=useRef(false);
  const location=useLocation();
  const returned=new URLSearchParams(location.search).get('checkout')==='returned';
  const portalReturned=new URLSearchParams(location.search).get('portal')==='returned';
  useEffect(()=>{
    const ctrl=new AbortController();
    let timer:ReturnType<typeof setTimeout>|undefined;
    setSnapshot(null);setError('');setSession(null);setAction(null);
    try{
      const s=captureQrContractSession();setSession(s);
      const load=(remaining:number)=>void getQrContractOverview(s,ctrl.signal).then(d=>{
        if(ctrl.signal.aborted||!isQrContractSessionCurrent(s))return;
        setSnapshot(d);
        if(d.visible&&remaining>0&&(portalReturned||(returned&&!d.access&&(d.status==='checkout_pending'||d.status==='none')))){
          timer=setTimeout(()=>load(remaining-1),3000);
        }
      }).catch(e=>{if(!ctrl.signal.aborted)setError(e instanceof Error?e.message:'状態を確認できません。');});
      load(4);
    }catch(e){setError(e instanceof Error?e.message:'ログインを確認してください。');}
    return ()=>{ctrl.abort();if(timer!==undefined)clearTimeout(timer);};
  },[refresh,returned,portalReturned]);
  const run=async()=>{
    if(lock.current||!action||!session||!snapshot||!isQrContractSessionCurrent(session))return;
    lock.current=true;setBusy(true);setError('');
    try{
      if(action==='card'&&snapshot.canStartCard)await (snapshot.testMode?startQrTestCard(session):startQrLiveCard(session));
      else if(action==='portal'&&snapshot.canManageCard)await (snapshot.testMode?openQrTestPortal(session):openQrLivePortal(session));
      else if(action==='bank'&&snapshot.canApplyBank)await applyQrBank(session);
      else if(action==='cancel'&&snapshot.canCancelBank&&snapshot.applicationId)await cancelQrBank(session,snapshot.applicationId);
      else throw Error('申込状況を確認してください。');
      setAction(null);setRefresh(v=>v+1);
    }catch(e){setAction(null);setError(e instanceof Error?e.message:'処理結果を確認できませんでした。再申込みの前に契約状況をご確認ください。');}
    finally{lock.current=false;setBusy(false);}
  };
  const data=session&&isQrContractSessionCurrent(session)?snapshot:null;
  return <Stack spacing={2} sx={{maxWidth:760,mx:'auto',width:'100%'}}>
    <Typography variant="h5" fontWeight={800}>QR管理・契約</Typography>
    {error&&<Alert severity="warning">{error}</Alert>}
    {!data&&!error&&<Typography>契約状況を確認しています…</Typography>}
    <Button variant="outlined" disabled={busy} onClick={()=>setRefresh(v=>v+1)}>契約状況を更新</Button>
    {data&&!data.visible&&<Alert severity="info">現在、このアカウントからQR管理を申し込むことはできません。</Alert>}
    {data?.visible&&<>
      {data.testMode&&<Alert severity="warning">テスト専用です。実際の請求は発生しません。</Alert>}
      <Card variant="outlined"><CardContent><Stack spacing={1.5}>
        <Typography color="text.secondary">QR管理の利用状況</Typography>
        <Typography variant="h5" fontWeight={800}>{statusLabel[data.status]}</Typography>
        {data.payment&&<Typography>支払方法：{data.payment==='card'?'カード月払い':'銀行振込年払い'}</Typography>}
        {date(data.expiresAt)&&<Typography>{data.endsAtPeriodEnd?'利用終了日':'利用期限'}：{date(data.expiresAt)}</Typography>}
        {date(data.dueAt)&&<Typography>入金期限：{date(data.dueAt)}</Typography>}
        {data.payment==='card'&&data.access&&!data.endsAtPeriodEnd&&!data.canManageCard&&<Typography variant="body2" color="text.secondary">カード変更・解約手続きの画面は準備中です。</Typography>}
        {data.canManageCard&&<Button variant="outlined" disabled={busy} onClick={()=>setAction('portal')}>{(data.access?'カード変更・解約':data.testMode?'支払方法を確認':'支払方法・解約を確認')+(data.testMode?'（試験）':'')}</Button>}
        {portalReturned&&<Alert severity="info">Stripeでの手続き後の契約状況を確認します。反映に時間がかかる場合は「契約状況を更新」を押してください。</Alert>}
        {data.endsAtPeriodEnd&&<Alert severity="info">解約予約済みです。利用期限まではQR管理を利用できます。</Alert>}
        {returned&&!data.access&&<Alert severity="info">決済の戻り先です。まだ有効化を確認できない場合は、再び支払わず「契約状況を更新」を押してください。</Alert>}
        {data.status==='pending_payment'&&<>
          <Alert severity="info">入金確認後にQR管理を1年間利用できます。すでにお振込み済みの場合は、再度支払わず入金確認をお待ちください。</Alert>
          {data.bankGuide?<Stack spacing={0.75} sx={{p:2,border:1,borderColor:'divider',borderRadius:1}}>
            <Typography variant="h6" fontWeight={800}>お振込先（QR管理年払い）</Typography>
            <Typography fontWeight={800}>振込金額：9,680円（税込）</Typography>
            <Typography>銀行名：{data.bankGuide.bankName}</Typography>
            <Typography>支店名：{data.bankGuide.branchName}</Typography>
            <Typography>口座：{data.bankGuide.accountType} {data.bankGuide.accountNumber}</Typography>
            <Typography>口座名義：{data.bankGuide.accountHolder}</Typography>
            <Typography>振込期限：{date(data.bankGuide.dueAt)}</Typography>
            <Typography variant="body2">登録された代表者名が分かる振込名義でお振込みください。本体料金とは別にお支払いください。</Typography>
            <Typography variant="caption" sx={{overflowWrap:'anywhere'}}>受付番号：{data.bankGuide.reference}</Typography>
          </Stack>:<Alert severity="warning">振込案内を確認できません。運営者からの案内があるまでお振込みなさらないでください。</Alert>}
        </>}
        {data.status==='review'&&<Alert severity="warning">契約状態に不明な点があります。以前の契約・支払いを確認してください。</Alert>}
        {data.access&&<Button variant="contained" component={RouterLink} to="/qr-management">QR管理を開く</Button>}
        {data.canCancelBank&&<Button color="error" variant="outlined" disabled={busy} onClick={()=>setAction('cancel')}>入金前の申込みを取り消す</Button>}
      </Stack></CardContent></Card>
      {(!returned&&!portalReturned&&!data.access&&data.status!=='pending_payment')&&<Card variant="outlined"><CardContent><Stack spacing={2}>
        <Typography variant="h6" fontWeight={800}>申込み</Typography>
        <Stack spacing={1}>
          <Typography fontWeight={700}>カード月払い　{QR_ADDON_OFFER.monthlyTaxIncluded.toLocaleString('ja-JP')}円（税込）/月</Typography>
          <Button variant="contained" disabled={busy||!data.canStartCard} onClick={()=>setAction('card')}>
            {!data.canStartCard?'受付準備中':data.status==='checkout_pending'?'前回の決済を確認':data.status==='review'?'前回契約を確認して再申込み':(data.testMode?'カードで申し込む（試験）':'カードで申し込む')}
          </Button>
        </Stack>
        <Stack spacing={1}>
          <Typography fontWeight={700}>銀行振込年払い　{QR_ADDON_OFFER.yearlyTaxIncluded.toLocaleString('ja-JP')}円（税込）/年</Typography>
          <Button variant="outlined" disabled={busy||!data.canApplyBank} onClick={()=>setAction('bank')}>{data.canApplyBank?'銀行振込で申し込む':'受付準備中'}</Button>
        </Stack>
      </Stack></CardContent></Card>}
      <Typography variant="body2" color="text.secondary">QR管理は本体プランとは別契約です。QR契約を終了しても牛台帳・活動記録は削除されません。</Typography>
    </>}
    {(returned||portalReturned)&&<Button component={RouterLink} to="/qr-contract" replace>契約画面に戻る</Button>}
    <Button component={RouterLink} to="/settings">設定へ戻る</Button>
    <Dialog open={Boolean(action)} onClose={()=>{if(!busy)setAction(null);}} fullWidth maxWidth="xs">
      <DialogTitle>{action==='cancel'?'申込みの取消確認':action==='portal'?'QR契約の管理':'申込内容の確認'}</DialogTitle>
      <DialogContent>
        {action==='portal'?'Stripeでカード情報の変更、または契約期間末での解約を手続きできます。この画面では変更・解約されません。':action==='card'?(data?.testMode?'カード月払い 880円（税込）。Stripeのテスト決済へ進みます。':'カード月払い 880円（税込）。解約されるまで毎月自動更新されます。Stripeの決済画面へ進みます。'):action==='bank'?'銀行振込年払い 9,680円（税込）。入金確認後に1年間利用できます。申込後の画面で振込先と期限を確認してください。':'入金していないことを確認してから、申込みを取り消してください。'}
      </DialogContent>
      <DialogActions><Button disabled={busy} onClick={()=>setAction(null)}>戻る</Button><Button variant="contained" disabled={busy} onClick={run}>{busy?'処理中…':action==='cancel'?'取り消す':'確認して進む'}</Button></DialogActions>
    </Dialog>
  </Stack>;
}
