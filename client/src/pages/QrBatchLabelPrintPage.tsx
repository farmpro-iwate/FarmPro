import { useEffect, useRef, useState } from 'react';
import { Alert, Box, Button, Checkbox, Chip, CircularProgress, Dialog, DialogActions, DialogContent, DialogTitle,
  FormControlLabel, Paper, Stack, Typography } from '@mui/material';
import { Link as RouterLink } from 'react-router-dom';
import { isQrPenSessionCurrent } from '../services/qrPenManagementApi';
import { issueQrBatch, loadQrBatchView, MAX_QR_BATCH, qrBatchKey, qrBatchPages,
  type QrBatchGroup, type QrBatchLabel, type QrBatchSubject, type QrBatchView } from '../services/qrBatchLabels';
import { QR_BATCH_PRINT_STYLE } from '../utils/qrBatchPrintStyle';

const GROUPS: ReadonlyArray<{kind:QrBatchGroup;name:string}>=[
  {kind:'cattle',name:'繁殖牛台帳'},{kind:'growing',name:'育成牛台帳'},{kind:'calf',name:'子牛台帳'},{kind:'pen',name:'牛房'},
];
export function QrBatchLabelPrintPage() {
  const [view,setView]=useState<QrBatchView|null>(null);
  const [selected,setSelected]=useState<Set<string>>(new Set());
  const [labels,setLabels]=useState<QrBatchLabel[]>([]);
  const [loading,setLoading]=useState(true);
  const [issuing,setIssuing]=useState(false);
  const [error,setError]=useState('');
  const [reload,setReload]=useState(0);
  const [refreshRequired,setRefreshRequired]=useState(false);
  const [review,setReview]=useState<'print'|'rotate'|null>(null);
  const [resultMode,setResultMode]=useState<'print'|'rotate'>('print');
  const mounted=useRef(false);
  const busy=useRef(false);
  const mutation=useRef<AbortController|null>(null);
  useEffect(()=>{
    mounted.current=true;
    return ()=>{mounted.current=false;mutation.current?.abort();};
  },[]);
  useEffect(()=>{
    const controller=new AbortController();
    setLoading(true); setView(null); setSelected(new Set()); setError(''); setRefreshRequired(false);
    void loadQrBatchView(controller.signal).then(next=>{
      if(!controller.signal.aborted) setView(next);
    }).catch(e=>{if(!controller.signal.aborted)setError(e instanceof Error?e.message:'一覧を確認できませんでした。');})
    .finally(()=>{if(!controller.signal.aborted)setLoading(false);});
    return ()=>controller.abort();
  },[reload]);
  // Keep the operation from being interrupted while its result is pending.
  useEffect(()=>{
    if (!issuing) return;
    const guard=(e:BeforeUnloadEvent)=>{e.preventDefault();e.returnValue='';};
    window.addEventListener('beforeunload',guard);
    return ()=>window.removeEventListener('beforeunload',guard);
  },[issuing]);

  const current=Boolean(view&&isQrPenSessionCurrent(view.session));
  const available=view?.subjects??[];
  const fresh=available.filter(s=>!view?.issued.has(qrBatchKey(s)));
  const chosen=available.filter(s=>selected.has(qrBatchKey(s)));
  const freshChosen=fresh.filter(s=>selected.has(qrBatchKey(s))).length;
  const issuedCount=chosen.length-freshChosen;
  const ready=current&&!loading&&!issuing&&!refreshRequired;
  const canIssue=ready&&chosen.length>0&&chosen.length<=MAX_QR_BATCH;
  const canRotate=canIssue&&issuedCount===chosen.length;
  const pages=qrBatchPages(labels);
  function toggle(items:readonly QrBatchSubject[], checked:boolean) {
    if(!ready)return;
    setSelected(previous=>{
      const next=new Set(previous);
      for(const s of items){const k=qrBatchKey(s);if(checked)next.add(k);else next.delete(k);}
      return next;
    });
  }
  async function issue() {
    if(!view||!review||!canIssue||(review==='rotate'&&!canRotate)||busy.current)return; 
    const mode=review;
    busy.current=true;
    const controller=new AbortController(); mutation.current=controller;
    setReview(null);setIssuing(true);setError('');
    try{
      const result=await issueQrBatch(view.session,chosen,controller.signal,{issued:view.issued,revision:view.revision,mode});
      if(!mounted.current||controller.signal.aborted)return;
      setResultMode(mode);setLabels(result);
      setSelected(new Set());
      setView({...view,issued:new Set([...view.issued,...result.map(qrBatchKey)])});
    }catch(e){
      if(mounted.current&&!controller.signal.aborted){
        setError((e instanceof Error?e.message:'一括発行の結果を確認できませんでした。')+
          '　発行状態を確認し直してください。');
        setRefreshRequired(true);
      }
    }finally{
      busy.current=false;
      if(mounted.current&&!controller.signal.aborted)setIssuing(false);
    }
  }
  function print(){
    if(view&&isQrPenSessionCurrent(view.session)&&labels.length) window.print();
  }
  return <Box className="qr-batch-print" sx={{maxWidth:1000,mx:'auto'}}>
    <style>{QR_BATCH_PRINT_STYLE}</style>
    <Stack spacing={1.5} className="no-print">
      <Typography variant="h5" fontWeight={900}>QR一括発行・印刷</Typography>
      {loading&&<Stack direction="row" spacing={1} alignItems="center"><CircularProgress size={22}/><Typography>発行対象を確認中…</Typography></Stack>}
      {error&&<Alert severity="error">{error}</Alert>}
      {view&&!current&&<Alert severity="warning">ログイン先を確認し、画面を開き直してください。</Alert>}
      {(!view&&!loading||refreshRequired)&&<Button variant="outlined" disabled={issuing} onClick={()=>setReload(n=>n+1)}>最新の発行状態を確認する</Button>}
      {!labels.length&&view&&current&&<>
        <Typography color="text.secondary">印刷する牛・牛房を選んでください。発行済みのQRも印刷できます。</Typography>
        {view.excludedCount>0&&<Alert severity="warning">{view.excludedCount}件は台帳との照合等ができないため発行対象外です。</Alert>}
        <Paper variant="outlined" sx={{p:1.5}}>
          <Stack direction={{xs:'column',sm:'row'}} spacing={1} justifyContent="space-between" alignItems={{sm:'center'}}>
            <FormControlLabel control={<Checkbox checked={available.length>0&&chosen.length===available.length}
              indeterminate={chosen.length>0&&chosen.length<available.length} disabled={!ready||!available.length}
              onChange={(_,v)=>toggle(available,v)}/>} label="すべて選ぶ"/>
            <FormControlLabel control={<Checkbox checked={fresh.length>0&&freshChosen===fresh.length}
              indeterminate={freshChosen>0&&freshChosen<fresh.length} disabled={!ready||!fresh.length}
              onChange={(_,v)=>toggle(fresh,v)}/>} label="未発行をすべて選ぶ"/>
            <Typography fontWeight={900}>選択 {chosen.length}件 ／ A4 {Math.ceil(chosen.length/6)}枚</Typography>
          </Stack>
        </Paper>
        {GROUPS.map(group=>{
          const rows=view.subjects.filter(s=>s.group===group.kind);
          const count=rows.filter(s=>selected.has(qrBatchKey(s))).length;
          return <Paper key={group.kind} variant="outlined" sx={{p:1.5}}>
            <Stack spacing={0.5}>
              <Stack direction="row" justifyContent="space-between" alignItems="center" flexWrap="wrap">
                <Typography fontWeight={900}>{group.name}（{rows.length}件）</Typography>
                <FormControlLabel control={<Checkbox checked={rows.length>0&&count===rows.length}
                  indeterminate={count>0&&count<rows.length} disabled={!ready||!rows.length}
                  onChange={(_,v)=>toggle(rows,v)}/>} label={group.name+'をすべて選ぶ'}/>
              </Stack>
              {group.kind==='growing'&&Boolean(view.unavailableGrowingCount)&&
                <Alert severity="warning">端末の育成牛のうち{view.unavailableGrowingCount}件は、照合・管理状態により現在QRを発行できません。</Alert>}
              {!rows.length&&<Typography variant="body2" color="text.secondary">対象なし</Typography>}
              <Box sx={{display:'grid',gridTemplateColumns:{xs:'1fr',sm:'repeat(2,minmax(0,1fr))'},gap:0.5}}>
                {rows.map(s=>{
                  const key=qrBatchKey(s),issued=view.issued.has(key);
                  return <Box key={key} sx={{display:'flex',alignItems:'center',justifyContent:'space-between',border:1,borderColor:'divider',borderRadius:1,px:1,minWidth:0}}>
                    <FormControlLabel sx={{m:0,minWidth:0,flex:1,overflowWrap:'anywhere'}}
                      control={<Checkbox checked={selected.has(key)} disabled={!ready} onChange={(_,v)=>toggle([s],v)}/>}
                      label={s.label}/>
                    {issued&&<Chip size="small" label="発行済み"/>}
                  </Box>;
                })}
              </Box>
            </Stack>
          </Paper>;
        })}
        {!available.length&&<Alert severity="info">印刷できる対象はありません。</Alert>}
        {chosen.length>MAX_QR_BATCH&&<Alert severity="warning">一度に発行できるのは500件までです。対象を減らしてください。</Alert>}
        <Button variant="contained" size="large" disabled={!canIssue} onClick={()=>setReview('print')} sx={{minHeight:48}}>
          {issuing?'処理中…':chosen.length+(issuedCount?'件のQRを表示する':'件のQRを発行する')}
        </Button>
        {issuedCount>0&&<Box component="details">
          <Typography component="summary" sx={{cursor:'pointer',color:'text.secondary'}}>紛失・交換のための再発行</Typography>
          <Stack spacing={1} sx={{mt:1}}>
            <Alert severity="warning">再発行すると、選択した対象の古いQRはすべて無効になります。通常の印刷では無効になりません。</Alert>
            {!canRotate&&<Typography variant="body2">発行済みの対象だけを選んでください。</Typography>}
            <Button variant="outlined" color="error" disabled={!canRotate} onClick={()=>setReview('rotate')}>選択したQRを再発行する</Button>
          </Stack>
        </Box>}
        {issuing&&<CircularProgress size={24}/>}
      </>}
      {labels.length>0&&current&&<>
        <Alert severity="success">{labels.length}件のQRを{resultMode==='rotate'?'再発行':'印刷用に表示'}しました（A4 {pages.length}枚）。</Alert>
        <Button variant="contained" size="large" onClick={print} sx={{minHeight:48}}>まとめて印刷する</Button>
        <Typography color="text.secondary">必要な枚数を印刷、またはPDF保存できます。</Typography>
        <Button variant="outlined" onClick={()=>{setLabels([]);setReload(n=>n+1);}}>対象一覧に戻る</Button>
      </>}
      <Stack direction={{xs:'column',sm:'row'}} spacing={1}>
        <Button disabled={issuing} component={RouterLink} to="/qr-management/labels" variant="outlined"
          >1件ずつ発行する</Button>
        <Button disabled={issuing} component={RouterLink} to="/qr-management" variant="outlined"
          >牛房管理へ戻る</Button>
      </Stack>
    </Stack>
    {current&&pages.length>0&&<Box sx={{mt:2,'@media print':{mt:0}}}>
      {pages.map((page,i)=><Box key={i} className="qr-batch-sheet" data-testid="qr-batch-sheet"
        sx={{display:'grid',gridTemplateColumns:{xs:'1fr',sm:'repeat(2,minmax(0,1fr))'},gap:1,mb:2}}>
        {page.map(label=><Paper key={qrBatchKey(label)} variant="outlined" className="qr-batch-label"
          sx={{p:2,textAlign:'center',display:'flex',flexDirection:'column',alignItems:'center',gap:0.5}}>
          <Typography className="qr-batch-brand" fontWeight={900}>繁殖Farm Pro</Typography>
          <Typography className={'qr-batch-name'+(label.label.length>28?' qr-batch-name-long':'')} fontWeight={900}
            sx={{overflowWrap:'anywhere',maxWidth:'100%'}}>{label.label}</Typography>
          <svg className="qr-batch-svg" viewBox="0 0 49 49" role="img" aria-label={label.label+'のQRコード'}
            xmlns="http://www.w3.org/2000/svg" style={{width:'100%',maxWidth:220,background:'#fff'}}><path fill="#000" d={label.path}/></svg>
          <Typography className="qr-batch-caption" variant="caption">QRを読み取るとFarm Proが開きます</Typography>
        </Paper>)}
      </Box>)}
    </Box>}
    <Dialog open={!!review} onClose={()=>setReview(null)} fullWidth maxWidth="xs">
      <DialogTitle>{chosen.length}件のQRを{review==='rotate'?'再発行':issuedCount?'表示':'発行'}しますか？</DialogTitle>
      <DialogContent>
        {review==='rotate'?<Alert severity="warning">選択した{chosen.length}件の古いQRはすべて読み取れなくなります。新しいラベルに貼り替えてください。</Alert>:
          <Typography>{issuedCount?'発行済みQRはそのまま利用できます。従来の再表示できないQRは、古いQRを無効にせず、印刷用のQRを追加で作ります。':'未発行の対象だけを発行します。'} A4用紙に6件ずつ印刷できます。</Typography>}
      </DialogContent>
      <DialogActions><Button onClick={()=>setReview(null)}>キャンセル</Button><Button variant="contained" color={review==='rotate'?'error':'primary'} disabled={!canIssue||(review==='rotate'&&!canRotate)} onClick={()=>void issue()}>{review==='rotate'?'再発行する':issuedCount?'表示する':'発行する'}</Button></DialogActions>
    </Dialog>
  </Box>;
}
