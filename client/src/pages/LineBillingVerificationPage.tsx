import {useState,useRef} from 'react';
import {Alert,Button,Card,CardContent,Stack,TextField,Typography} from '@mui/material';
import {useSearchParams} from 'react-router-dom';
import {getStoredAuthUser} from '../services/authClient';
import {startLineBillingVerification,sendLineBillingEmail,verifyLineBillingEmail} from '../services/lineBillingVerificationApi';

// Unmounted until the dedicated callback, logout and isolated acceptance
// are connected. This page does not start a subscription or collect payment.
type Step='reauth'|'email'|'code'|'complete';
export default function LineBillingVerificationPage(){
 const [params]=useSearchParams();
 const [step,setStep]=useState<Step>(()=>params.get('reauth')==='ok'?'email':'reauth');
 const [error,setError]=useState(params.get('reauth')==='failed'?'本人確認を完了できませんでした。もう一度お試しください。':'');
 const [email,setEmail]=useState(''),[code,setCode]=useState(''),[verified,setVerified]=useState('');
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
   {step==='reauth'&&<Button variant="contained" disabled={busy} onClick={()=>void act(async()=>window.location.assign(await startLineBillingVerification()))}>LINEで本人確認する</Button>}
   {step==='email'&&<form onSubmit={e=>{e.preventDefault();void act(async()=>{await sendLineBillingEmail(email.trim());setStep('code');});}}>
    <Stack spacing={2}><TextField type="email" label="請求先メールアドレス" value={email} onChange={e=>setEmail(e.target.value)} required disabled={busy}/>
    <Button type="submit" variant="contained" disabled={busy||!email.trim()}>確認コードを送信</Button></Stack>
   </form>}
   {step==='code'&&<form onSubmit={e=>{e.preventDefault();void act(async()=>{setVerified(await verifyLineBillingEmail(code));setCode('');setStep('complete');});}}>
    <Stack spacing={2}><Typography>メールに届いた6桁の確認コードを入力してください。</Typography><TextField label="確認コード" value={code} onChange={e=>setCode(e.target.value)} inputProps={{inputMode:'numeric',maxLength:6,autoComplete:'one-time-code'}} required disabled={busy}/>
    <Button type="submit" variant="contained" disabled={busy||!/^\d{6}$/.test(code)}>確認する</Button></Stack>
   </form>}
   {step==='complete'&&<Alert severity="success">請求先メールを確認しました：{verified}</Alert>}
   {(step==='email'||step==='code')&&<Button disabled={busy} onClick={()=>{setCode('');setEmail('');setError('');setStep('reauth');}}>本人確認からやり直す</Button>}
  </Stack>
 </CardContent></Card>;
}
