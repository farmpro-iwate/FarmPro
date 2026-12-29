import {useState,useRef} from 'react';
import {Alert,Button,Card,CardContent,Stack,TextField,Typography,MenuItem} from '@mui/material';
import {useSearchParams} from 'react-router-dom';
import {getStoredAuthUser} from '../services/authClient';
import {startLineBillingVerification,sendLineBillingEmail,verifyLineBillingEmail,startLineTestPayment,verifyLineTestPayment,type LineTestPaymentChoice} from '../services/lineBillingVerificationApi';

// Reachable only through the isolated preview availability gate.
// This page does not start a subscription or collect payment.
type Step='reauth'|'email'|'code'|'complete';
export default function LineBillingVerificationPage(){
 const [params]=useSearchParams();
 const [step,setStep]=useState<Step>(()=>params.get('reauth')==='ok'?'email':'reauth');
 const [error,setError]=useState(params.get('reauth')==='failed'?'本人確認を完了できませんでした。もう一度お試しください。':'');
 const [email,setEmail]=useState(''),[code,setCode]=useState(''),[verified,setVerified]=useState('');
 const [paymentAvailable,setPaymentAvailable]=useState(false),[plan,setPlan]=useState<LineTestPaymentChoice['plan']>('standard');
 const [bankResult,setBankResult]=useState<number|null>(null),[cardResult,setCardResult]=useState<number|null>(null);
 const [busy,setBusy]=useState(false),pending=useRef(false);
 const user=getStoredAuthUser();
 if(user?.loginMethod!=='line'||user.role!=='owner'||!user.active)return <Alert severity="warning">LINEでログインし直してください。</Alert>;
 const act=async(task:()=>Promise<void>)=>{
  if(pending.current)return;
  pending.current=true;setBusy(true);setError('');
  try{await task();}catch(e){setError(e instanceof Error?e.message:'確認処理を完了できません。');}
  finally{pending.current=false;setBusy(false);}
 };
 return <Card sx={{maxWidth:600,mx:'auto'}}><CardContent>
  <Stack spacing={2}>
   <Typography variant="h5" fontWeight={700}>本人確認・請求先メール</Typography>
   <Typography color="text.secondary">有料プランの申込み前にLINE本人確認と請求先メールを確認します。ここでは契約や請求は発生しません。</Typography>
   {error&&<Alert severity="error">{error}</Alert>}
   {params.get('payment')==='test-return'&&<Stack spacing={1}>
    {cardResult===null?<><Alert severity="info">Stripe試験画面から戻りました。支払結果を確認してください。</Alert>
     <Button disabled={busy} onClick={()=>void act(async()=>setCardResult(await verifyLineTestPayment(params.get('session_id')||'')))}>試験決済の結果を確認する</Button></>:
     <Alert severity="success">Stripeの試験支払を確認しました（{cardResult.toLocaleString('ja-JP')}円）。実契約は開始していません。</Alert>}
   </Stack>}
   {step==='reauth'&&<Button variant="contained" disabled={busy} onClick={()=>void act(async()=>window.location.assign(await startLineBillingVerification()))}>LINEで本人確認する</Button>}
   {step==='email'&&<form onSubmit={e=>{e.preventDefault();void act(async()=>{await sendLineBillingEmail(email.trim());setStep('code');});}}>
    <Stack spacing={2}><TextField type="email" label="請求先メールアドレス" value={email} onChange={e=>setEmail(e.target.value)} required disabled={busy}/>
    <Button type="submit" variant="contained" disabled={busy||!email.trim()}>確認コードを送信</Button></Stack>
   </form>}
   {step==='code'&&<form onSubmit={e=>{e.preventDefault();void act(async()=>{const result=await verifyLineBillingEmail(code);setVerified(result.email);setPaymentAvailable(result.testPaymentAvailable);setCode('');setStep('complete');});}}>
    <Stack spacing={2}><Typography>メールに届いた6桁の確認コードを入力してください。</Typography><TextField label="確認コード" value={code} onChange={e=>setCode(e.target.value)} inputProps={{inputMode:'numeric',maxLength:6,autoComplete:'one-time-code'}} required disabled={busy}/>
    <Button type="submit" variant="contained" disabled={busy||!/^\d{6}$/.test(code)}>確認する</Button></Stack>
   </form>}
   {step==='complete'&&<Alert severity="success">請求先メールを確認しました：{verified}</Alert>}
   {step==='complete'&&paymentAvailable&&<Stack spacing={2}>
     <Alert severity="info">試験専用：実際の請求・契約・銀行振込は発生しません。Stripeのテストカードのみを使用してください。</Alert>
     <TextField select label="試験プラン" value={plan} disabled={busy||bankResult!==null} onChange={e=>setPlan(e.target.value as LineTestPaymentChoice['plan'])}>
       <MenuItem value="standard">Standard</MenuItem><MenuItem value="pro">Pro</MenuItem>
     </TextField>
     <Button disabled={busy||bankResult!==null} onClick={()=>void act(async()=>{const r=await startLineTestPayment({method:'card',plan});if(r.method==='card')window.location.assign(r.checkoutUrl);})}>カード払いを試験する</Button>
     <Button disabled={busy||bankResult!==null} onClick={()=>void act(async()=>{const r=await startLineTestPayment({method:'bank',plan});if(r.method==='bank')setBankResult(r.amount);})}>銀行振込を試験する</Button>
     {bankResult!==null&&<Alert severity="success">試験用申込を確認しました（{bankResult.toLocaleString('ja-JP')}円）。振込は不要です。</Alert>}
   </Stack>}
   {(step==='email'||step==='code')&&<Button disabled={busy} onClick={()=>{setCode('');setEmail('');setError('');setStep('reauth');}}>本人確認からやり直す</Button>}
  </Stack>
 </CardContent></Card>;
}
