import { useEffect, useRef, useState } from 'react';
import { Alert, Box, Button, CircularProgress, Dialog, DialogActions, DialogContent, DialogTitle,
  FormControlLabel, Radio, RadioGroup, Stack, TextField, Typography } from '@mui/material';
import { getQrPenManagementSnapshot, isQrPenSessionCurrent, moveQrManagementAnimal, qrCandidateKey,
  type QrPenManagementSnapshot, type QrPenSession, type QrPlacementCandidate } from '../services/qrPenManagementApi';

type Props = {
  penId: string;
  penName: string;
  session: QrPenSession;
  onClose: () => void;
  onSaved: () => void;
};
const clean = (value: string) => value.normalize('NFKC').trim().toLocaleLowerCase('ja-JP');
const real = (value: string) => value && !/^TEMP-/i.test(value) ? value : '';
function label(animal: QrPlacementCandidate) {
  return [real(animal.earTag) ? '耳標 ' + animal.earTag : real(animal.identificationNumber) ? '個体識別番号 ' + animal.identificationNumber : '耳標未装着',
    animal.name].filter(Boolean).join('　');
}
function currentPen(snapshot: QrPenManagementSnapshot, animal: QrPlacementCandidate) {
  return animal.fromPenId === null ? '未配置' : snapshot.pens.find(p=>p.id===animal.fromPenId)?.name || '確認不能';
}
function currentSession(expected: QrPenSession, actual?: QrPenSession) {
  return expected.role === 'owner' && isQrPenSessionCurrent(expected) &&
    (!actual || actual.role === 'owner' && actual.userId === expected.userId && actual.farmId === expected.farmId &&
      actual.token === expected.token && actual.plan === expected.plan);
}

/** Opened on a scanned destination pen. It reuses the normal, revision-checked
 * move API. No QR scan, search, selection or confirmation preview saves data. */
export function QrPenMoveDialog({penId,penName,session,onClose,onSaved}: Props) {
  const [snapshot,setSnapshot]=useState<QrPenManagementSnapshot|null>(null);
  const [loading,setLoading]=useState(true);
  const [error,setError]=useState('');
  const [query,setQuery]=useState('');
  const [selectedKey,setSelectedKey]=useState('');
  const [review,setReview]=useState(false);
  const [saving,setSaving]=useState(false);
  const [reload,setReload]=useState(0);
  const busy=useRef(false);
  const mounted=useRef(false);

  useEffect(()=>{
    mounted.current=true;
    return ()=>{mounted.current=false;};
  },[]);
  useEffect(()=>{
    const controller=new AbortController();
    setSnapshot(null);setSelectedKey('');setQuery('');setReview(false);setError('');setLoading(true);
    async function load() {
      if (!currentSession(session)) throw new Error('ログイン先の農場が変わりました。画面を開き直してください。');
      const next=await getQrPenManagementSnapshot(controller.signal);
      if(controller.signal.aborted)return;
      if(!currentSession(session,next.session) || !next.pens.some(p=>p.id===penId && p.name===penName))
        throw new Error('牛房またはログイン先が変わりました。画面を開き直してください。');
      setSnapshot(next);
    }
    void load().catch(cause=>{
      if(!controller.signal.aborted)setError(cause instanceof Error?cause.message:'個体一覧を確認できませんでした。');
    }).finally(()=>{if(!controller.signal.aborted)setLoading(false);});
    return ()=>controller.abort();
  },[penId,penName,session,reload]);
  useEffect(()=>{
    const check=()=>{
      if(!currentSession(session)){
        setSnapshot(null);setReview(false);setSelectedKey('');
        setError('ログイン先の農場が変わりました。画面を開き直してください。');
      }
    };
    window.addEventListener('storage',check);window.addEventListener('focus',check);
    return ()=>{window.removeEventListener('storage',check);window.removeEventListener('focus',check);};
  },[session]);

  const available=(snapshot?.animals||[]).filter(a=>a.canPlace && a.active && a.fromPenId!==penId);
  const filtered=available.filter(a=>!clean(query) || [a.name,real(a.earTag)||'',real(a.identificationNumber)||'']
    .some(value=>clean(value).includes(clean(query))));
  const selected=filtered.find(a=>qrCandidateKey(a)===selectedKey);
  const ready=Boolean(snapshot && currentSession(session,snapshot.session) && selected && !loading && !saving && !error);

  async function save() {
    if(!ready||!review||!snapshot||!selected||busy.current||!currentSession(session,snapshot.session))return;
    busy.current=true;setSaving(true);setError('');
    try {
      await moveQrManagementAnimal(snapshot,selected,penId);
      if(!mounted.current)return;
      if(!currentSession(session,snapshot.session))throw new Error('ログイン先が変わりました。移動結果は最新の一覧でご確認ください。');
      onSaved();
    } catch(cause) {
      if(!mounted.current)return;
      // A failed or ambiguous write cannot be retried from a stale snapshot.
      setSnapshot(null);setSelectedKey('');setReview(false);
      setError(cause instanceof Error?cause.message:'保存結果を確認できませんでした。最新の一覧をご確認ください。');
    } finally {
      busy.current=false;
      if(mounted.current)setSaving(false);
    }
  }
  return <Dialog open fullWidth maxWidth="sm" onClose={()=>{if(!busy.current)onClose();}} aria-labelledby="qr-pen-move-title">
    <DialogTitle id="qr-pen-move-title">{review?'配置・移動を確認':'牛を配置・移動'}</DialogTitle>
    <DialogContent>
      <Stack spacing={1.5}>
        <Typography fontWeight={800}>移動先：{penName}</Typography>
        {loading&&<Stack direction="row" alignItems="center" spacing={1}><CircularProgress size={22}/><Typography>個体一覧を確認中…</Typography></Stack>}
        {error&&<Alert severity="warning">{error}</Alert>}
        {!loading&&error&&currentSession(session)&&<Button variant="outlined" disabled={saving} onClick={()=>setReload(n=>n+1)}>最新の個体一覧を確認する</Button>}
        {snapshot && !error && !loading && (review&&selected ?
          <Box sx={{p:1.5,bgcolor:'action.hover',borderRadius:1}}>
            <Typography fontWeight={800}>{label(selected)}</Typography>
            <Typography variant="body2">生年月日：{selected.birthday} ／ {selected.sex}</Typography>
            <Typography sx={{mt:1}}>現在：{currentPen(snapshot,selected)}</Typography>
            <Typography fontWeight={800}>変更後：{penName}</Typography>
          </Box> : <>
            <TextField autoFocus fullWidth label="耳標番号・名号で検索" value={query}
              onChange={e=>{setQuery(e.target.value);setSelectedKey('');}} disabled={saving}/>
            {!available.length?<Alert severity="info">この牛房に配置・移動できる個体がいません。</Alert>:
              !filtered.length?<Typography color="text.secondary">該当する牛が見つかりません。</Typography>:
              <RadioGroup aria-label="移動する個体" value={selectedKey} onChange={(_,v)=>setSelectedKey(v)} sx={{maxHeight:'45vh',overflowY:'auto',flexWrap:'nowrap',gap:0.5}}>
                {filtered.map(a=><FormControlLabel key={qrCandidateKey(a)} value={qrCandidateKey(a)} disabled={saving}
                  control={<Radio/>} sx={{m:0,p:0.5,flexShrink:0,border:1,borderColor:'divider',borderRadius:1,alignItems:'center'}}
                  label={<Box component="span" sx={{py:0.5,display:'block'}}><Typography component="span" display="block" fontWeight={700}>{label(a)}</Typography>
                    <Typography component="span" display="block" variant="body2" color="text.secondary">{a.kind==='calf'?'子牛':a.stage==='育成牛'?'育成牛':'繁殖牛'} ／ 現在：{currentPen(snapshot,a)}</Typography></Box>}/>)}
              </RadioGroup>}
          </>)}
      </Stack>
    </DialogContent>
    <DialogActions sx={{p:2,flexWrap:'wrap'}}>
      <Button disabled={saving} onClick={review?()=>setReview(false):onClose}>{review?'選び直す':'取り消し'}</Button>
      {review?<Button variant="contained" disabled={!ready} onClick={()=>void save()}>{saving?'保存中…':'確認して移動'}</Button>:
        <Button variant="contained" disabled={!ready} onClick={()=>{if(ready)setReview(true);}}>移動内容を確認</Button>}
    </DialogActions>
  </Dialog>;
}
