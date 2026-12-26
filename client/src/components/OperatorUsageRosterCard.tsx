import {useEffect,useRef,useState} from 'react';
import {Alert,Button,Card,CardContent,Stack,TextField,Typography} from '@mui/material';
import {getUsageRoster,setUsageClassification,type UsageClassification,type UsageRosterEntry} from '../services/usageAnalyticsClient';

type User={id:string;farmName:string;name:string;email:string;active:boolean};
const label=(kind:UsageClassification)=>kind==='general'?'一般（集計対象）':kind==='test'?'テスト（集計除外）':'未確認（集計除外）';
export function OperatorUsageRosterCard({accountId,users,onChanged}:{accountId:string;users:User[];onChanged:()=>void}){
  const [entries,setEntries]=useState<UsageRosterEntry[]|null>(null);
  const [target,setTarget]=useState('');
  const [kind,setKind]=useState<UsageClassification>('unreviewed');
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');
  const [message,setMessage]=useState('');
  const current=useRef<AbortController|null>(null);
  useEffect(()=>()=>{current.current?.abort();current.current=null;},[accountId]);
  const selected=entries?.find(e=>e.accountId===target&&users.some(u=>u.id===target));
  const sorted=(entries??[]).flatMap(entry=>{
    const user=users.find(u=>u.id===entry.accountId);
    return user?[{entry,user}]:[];
  }).sort((a,b)=>Number(b.entry.kind==='unreviewed')-Number(a.entry.kind==='unreviewed'));
  const load=async()=>{
    if(current.current)return;
    const ctrl=new AbortController();current.current=ctrl;setBusy(true);setError('');setMessage('');
    try{
      const next=await getUsageRoster(accountId,ctrl.signal);
      if(!ctrl.signal.aborted){setEntries(next);setTarget('');setKind('unreviewed');}
    }catch{
      if(!ctrl.signal.aborted){setEntries(null);setTarget('');setError('集計区分を取得できません。再確認してください。');}
    }finally{if(current.current===ctrl){current.current=null;setBusy(false);}}
  };
  const save=async()=>{
    if(current.current||!selected||selected.locked||kind===selected.kind)return;
    const ctrl=new AbortController();current.current=ctrl;setBusy(true);setError('');setMessage('');
    try{
      const next=await setUsageClassification(accountId,target,kind,selected.kind,ctrl.signal);
      if(ctrl.signal.aborted)return;
      const actual=next.find(e=>e.accountId===target);
      setEntries(next);setTarget('');setKind('unreviewed');
      if(actual?.kind===kind)setMessage('集計区分を変更しました。集計を更新してください。');
      else setError('集計区分の変更を確認できません。再確認してください。');
    }catch{
      if(!ctrl.signal.aborted){setEntries(null);setTarget('');setError('変更結果を確認できません。集計区分を再確認してください。');}
    }finally{
      if(current.current===ctrl){current.current=null;setBusy(false);onChanged();}
    }
  };
  return <Card variant="outlined"><CardContent><Stack spacing={1.5}>
    <Typography variant="h6" fontWeight={800}>利用状況の集計区分</Typography>
    <Typography variant="body2">一般利用者と確認したアカウントだけを集計対象にします。テスト・未確認は集計から除外します。一般に変更しても、本人の同意がなければ計測しません。</Typography>
    <Button variant="outlined" disabled={busy} onClick={()=>void load()}>集計区分を確認</Button>
    {error&&<Alert severity="warning">{error}</Alert>}
    {message&&<Alert severity="success">{message}</Alert>}
    {entries&&<>
      <Typography variant="body2">未確認：{entries.filter(x=>x.kind==='unreviewed').length}件</Typography>
      {sorted.length!==entries.length&&<Alert severity="info">利用者一覧に未反映のアカウントがあります。ページを再読み込みしてください。</Alert>}
      <TextField select label="区分を変更する利用者" SelectProps={{native:true}} InputLabelProps={{shrink:true}}
        size="small" value={selected?target:''} disabled={busy} onChange={e=>{
          const value=e.target.value;
          setTarget(value);setKind(entries.find(x=>x.accountId===value)?.kind??'unreviewed');setMessage('');setError('');
        }}>
        <option value="">利用者を選択</option>
        {sorted.map(({entry,user})=><option key={entry.accountId} value={entry.accountId}>
          {[user.farmName,user.name,user.email].filter(Boolean).join(' / ')} — {entry.locked&&entry.kind==='test'?'集計除外（固定）':label(entry.kind)}{!user.active?'・停止中':''}
        </option>)}
      </TextField>
      {selected&&<>
        <Typography variant="body2">現在：{selected.locked&&selected.kind==='test'?'集計除外（固定）':label(selected.kind)}</Typography>
        {selected.locked?<Alert severity="info">運営者・デモ等の固定区分は変更できません。</Alert>:<>
          <TextField select label="変更後の集計区分" SelectProps={{native:true}} InputLabelProps={{shrink:true}}
            size="small" value={kind} disabled={busy} onChange={e=>{
              const value=e.target.value;
              if(value==='general'||value==='test'||value==='unreviewed')setKind(value);
            }}>
            <option value="general">一般（集計対象）</option>
            <option value="test">テスト（集計除外）</option>
            <option value="unreviewed">未確認（集計除外）</option>
          </TextField>
          <Alert severity="warning">区分変更時はその利用者の過去の計測情報と同意を削除します。一般へ戻した場合も改めて本人の同意が必要です。アカウント、契約、記録、端末データは変更しません。</Alert>
          <Button variant="contained" disabled={busy||kind===selected.kind} onClick={()=>void save()}>集計区分を保存</Button>
        </>}
      </>}
    </>}
  </Stack></CardContent></Card>;
}
