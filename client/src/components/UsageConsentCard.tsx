import {useEffect,useRef,useState} from 'react';
import {Alert,Button,Card,CardContent,Checkbox,FormControlLabel,Stack,Typography} from '@mui/material';
import {getUsageConsent,setUsageConsent} from '../services/usageAnalyticsClient';
import type {UsageConsent} from '../services/usageAnalyticsResponse';

/** Independent setting; never a part of farm settings Save or registration.
 * No consent mutation during mount, even when collection is enabled.
 */
export function UsageConsentCard({accountId}:{accountId:string}) {
  const [status,setStatus]=useState<UsageConsent|null>(null);
  const [checked,setChecked]=useState(false);
  const [busy,setBusy]=useState(false);
  const [loading,setLoading]=useState(true);
  const [error,setError]=useState('');
  const [message,setMessage]=useState('');
  const [revision,setRevision]=useState(0);
  const mutation=useRef<AbortController|null>(null);
  useEffect(()=>{
    const controller=new AbortController();
    setStatus(null);setChecked(false);setLoading(true);setError('');setMessage('');
    void getUsageConsent(accountId,controller.signal).then(value=>{
      if(!controller.signal.aborted) setStatus(value);
    }).catch(()=>{
      if(!controller.signal.aborted) setError('現在の同意状況を確認できません。設定は変更していません。');
    }).finally(()=>{
      if(!controller.signal.aborted) setLoading(false);
    });
    return ()=>{controller.abort();mutation.current?.abort();mutation.current=null;};
  },[accountId,revision]);
  const consentAvailable=status?.consentAvailable??status?.available??false;
  const change=async(enabled:boolean)=>{
    if(mutation.current || busy || loading || (enabled && (!status || !consentAvailable || status.enabled || !checked))) return;
    const controller=new AbortController();
    mutation.current=controller;setBusy(true);setError('');setMessage('');
    try{
      const next=await setUsageConsent(accountId,enabled,controller.signal);
      if(controller.signal.aborted) return;
      setStatus(next);setChecked(false);
      if(next.enabled===enabled) setMessage(enabled?'利用状況の集計へのご協力を受け付けました。':'同意を取り消しました。');
      else setError('同意の変更を確認できません。現在の状態をご確認ください。');
    }catch{
      if(!controller.signal.aborted){
        // An uncertain POST result cannot be represented as a successful opt-out.
        setStatus(null);setChecked(false);
        setError('変更結果を確認できません。再確認してから操作してください。');
      }
    }finally{
      if(mutation.current===controller){mutation.current=null;setBusy(false);}
    }
  };
  return <Card variant="outlined"><CardContent><Stack spacing={1.5}>
    <Typography variant="h6" fontWeight={800}>利用状況の集計への協力（任意）</Typography>
    <Typography variant="body2">操作性とStandard版のご案内方法の改善を目的に、Free版の利用状況を集計します。協力しなくても機能・料金に影響ありません。</Typography>
    <Typography variant="body2" component="div">
      <ul style={{margin:'4px 0',paddingLeft:24}}>
        <li>牛を1頭以上登録しているか、繁殖雌牛の登録上限に達したか（具体的な頭数は送信しません）</li>
        <li>記録保存に成功した日、Standard案内の閲覧回数・利用者数</li>
        <li>重複集計を防ぐための計測専用識別情報、同意状況</li>
      </ul>
    </Typography>
    <Typography variant="body2" color="text.secondary">Free登録数は既存アカウント情報から集計します。同意した利用者がFreeからStandardへ移行した場合は、確認できた移行日だけを計測します。牛の個体情報、農場の経営情報、記録内容はこの計測で収集しません。観測情報は90日を目安に定期削除します。同意はいつでも取り消せます。同意取消や集計区分の変更時は同意・計測情報を削除します。運営者による集計区分の設定だけでは同意したことにはなりません。</Typography>
    <Typography fontWeight={700} aria-live="polite">現在の同意：{loading?'確認中':status?(status.enabled?'同意済み':'未同意'):'確認できません'}</Typography>
    {status && !status.available && <Alert severity="info">{consentAvailable?'同意受付中です。利用状況の計測はまだ開始していません。開始後も同意した場合だけ計測されます。':'計測は準備中・停止中、または計測対象外です。新規同意は受け付けていません。'}</Alert>}
    {error && <Alert severity="warning">{error}</Alert>}
    {message && <Alert severity="success">{message}</Alert>}
    {status && consentAvailable && !status.enabled && <>
      <FormControlLabel control={<Checkbox checked={checked} disabled={busy} onChange={e=>setChecked(e.target.checked)}/>} label="説明を確認し、任意の利用状況集計に協力します"/>
      <Button variant="contained" disabled={busy||!checked} onClick={()=>void change(true)}>同意して協力する</Button>
    </>}
    {status?.enabled && <Button variant="outlined" disabled={busy} onClick={()=>void change(false)}>同意を取り消す</Button>}
    {!loading && !status && <Button variant="outlined" disabled={busy} onClick={()=>void change(false)}>同意取消をリクエスト</Button>}
    <Button variant="text" disabled={loading||busy} onClick={()=>setRevision(v=>v+1)}>同意状況を再確認</Button>
  </Stack></CardContent></Card>;
}
