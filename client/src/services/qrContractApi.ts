import { getAuthToken, getStoredAuthUser } from './authClient';

export type QrContractOverview={
  visible:boolean;testMode:boolean;
  status:'none'|'active'|'checkout_pending'|'pending_payment'|'ended'|'review'|'pilot';
  access:boolean;payment:'card'|'bank'|null;expiresAt:string|null;dueAt:string|null;
  endsAtPeriodEnd:boolean;applicationId:string|null;
  canStartCard:boolean;canApplyBank:boolean;canCancelBank:boolean;
  amounts:{monthly:880;yearly:9680};
};
export function captureQrContractSession(){
  const token=getAuthToken(),user=getStoredAuthUser();
  if(!token||!user?.id||!user.farmId)throw Error('ログインを確認してください。');
  return {token,userId:user.id,farmId:user.farmId};
}
export type QrSession=ReturnType<typeof captureQrContractSession>;
export function isQrContractSessionCurrent(s:QrSession){
  const user=getStoredAuthUser();
  return getAuthToken()===s.token&&user?.id===s.userId&&user.farmId===s.farmId;
}
async function request(s:QrSession,path:string,body?:object,signal?:AbortSignal){
  if(!isQrContractSessionCurrent(s))throw Error('ログインが変わりました。画面を開き直してください。');
  const r=await fetch('/api/billing/'+path,{method:body?'POST':'GET',
    headers:{Authorization:'Bearer '+s.token,...(body?{'Content-Type':'application/json'}:{})},
    ...(body?{body:JSON.stringify(body)}:{}),cache:'no-store',redirect:'error',signal});
  const data=await r.json().catch(()=>null);
  if(!isQrContractSessionCurrent(s))throw Error('ログインが変わりました。画面を開き直してください。');
  if(!r.ok||!data)throw Error(data?.message||'QR契約を確認できません。時間をおいて再確認してください。');
  return data;
}
export async function getQrContractOverview(s:QrSession,signal?:AbortSignal):Promise<QrContractOverview>{
  const d=await request(s,'qr-contract',undefined,signal);
  if(typeof d.visible!=='boolean'||typeof d.access!=='boolean'||typeof d.testMode!=='boolean'||
    !['none','active','checkout_pending','pending_payment','ended','review','pilot'].includes(d.status)||
    d.amounts?.monthly!==880||d.amounts?.yearly!==9680)throw Error('QR契約の状態を確認できません。');
  return d;
}
export async function startQrTestCard(s:QrSession){
  const data=await request(s,'qr-card/test-checkout',{confirmedAmountJpy:880,acceptTerms:true});
  const url=new URL(data.url);
  if(data.testMode!==true||data.amountJpy!==880||url.protocol!=='https:'||
    url.hostname!=='checkout.stripe.com'||url.port||url.username||url.password)
    throw Error('安全な試験決済先を確認できません。');
  if(!isQrContractSessionCurrent(s))throw Error('ログインが変わりました。');
  window.location.assign(url.href);
}
export async function applyQrBank(s:QrSession){
  await request(s,'qr-bank/applications',{confirmedAmountJpy:9680,acceptTerms:true});
}
export async function cancelQrBank(s:QrSession,id:string){
  if(!/^[a-zA-Z0-9_-]{1,128}$/.test(id))throw Error('対象の申込を確認してください。');
  await request(s,'qr-bank/applications/'+encodeURIComponent(id)+'/cancel',{confirmCancel:true});
}
