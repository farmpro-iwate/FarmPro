import { getAuthToken, getStoredAuthUser } from './authClient';

export type QrBankGuide={bankName:string;branchName:string;accountType:string;accountNumber:string;accountHolder:string;
  amountJpy:9680;dueAt:string;reference:string};
export type QrContractOverview={
  visible:boolean;testMode:boolean;
  status:'none'|'active'|'checkout_pending'|'pending_payment'|'ended'|'review'|'pilot';
  access:boolean;payment:'card'|'bank'|null;expiresAt:string|null;dueAt:string|null;
  endsAtPeriodEnd:boolean;applicationId:string|null;
  canStartCard:boolean;canManageCard?:boolean;canApplyBank:boolean;canCancelBank:boolean;
  bankGuide?:QrBankGuide|null;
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
  if(d.bankGuide!=null){
    const g=d.bankGuide;
    if(d.status!=='pending_payment'||d.payment!=='bank'||g.amountJpy!==9680||
       g.reference!==d.applicationId||g.dueAt!==d.dueAt||
       !['bankName','branchName','accountType','accountNumber','accountHolder'].every(k=>typeof g[k]==='string'&&g[k].length>0))
      throw Error('振込案内を確認できません。運営者へご確認ください。');
  }
  return d;
}
export async function startQrTestCard(s:QrSession){return startQrCard(s,true);}
export async function startQrLiveCard(s:QrSession){return startQrCard(s,false);}
async function startQrCard(s:QrSession,testMode:boolean){
  const data=await request(s,testMode?'qr-card/test-checkout':'qr-card/live-checkout',{confirmedAmountJpy:880,acceptTerms:true});
  const url=new URL(data.url);
  if(data.testMode!==testMode||data.amountJpy!==880||url.protocol!=='https:'||
    url.hostname!=='checkout.stripe.com'||url.port||url.username||url.password)
    throw Error('安全な決済先を確認できません。');
  if(!isQrContractSessionCurrent(s))throw Error('ログインが変わりました。');
  window.location.assign(url.href);
}
export async function openQrTestPortal(s:QrSession){return openQrPortal(s,true);}
export async function openQrLivePortal(s:QrSession){return openQrPortal(s,false);}
async function openQrPortal(s:QrSession,testMode:boolean){
  const data=await request(s,testMode?'qr-card/test-portal':'qr-card/live-portal',{});
  const url=new URL(data.url);
  if(data.testMode!==testMode||data.cancellationMode!=='at_period_end'||url.protocol!=='https:'||
     url.hostname!=='billing.stripe.com'||url.port||url.username||url.password||!/^\/p\/session(?:\/|$)/.test(url.pathname))
    throw Error('安全な契約管理先を確認できません。');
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

export interface QrOperatorBankApplication {
  id:string;farmId:string;farmName:string;name:string;email:string;amountJpy:9680;billing:'yearly';
  status:'pending_payment'|'active'|'cancelled'|'expired';
  createdAt:string;dueAt:string|null;confirmedAt?:string;expiresAt?:string;closedAt?:string;
}
function isQrBankApplication(value:unknown):value is QrOperatorBankApplication{
  if(!value||typeof value!=='object'||Array.isArray(value))return false;
  const a=value as Partial<QrOperatorBankApplication>;
  const id=(x:unknown)=>typeof x==='string'&&/^[a-zA-Z0-9_-]{1,128}$/.test(x);
  const timestamp=(x:unknown)=>typeof x==='string'&&Number.isFinite(Date.parse(x));
  return id(a.id)&&id(a.farmId)&&typeof a.farmName==='string'&&typeof a.name==='string'&&
    typeof a.email==='string'&&a.amountJpy===9680&&a.billing==='yearly'&&
    ['pending_payment','active','cancelled','expired'].includes(a.status||'')&&timestamp(a.createdAt)&&
    (a.dueAt===null||timestamp(a.dueAt))&&
    (a.status!=='active'||(timestamp(a.confirmedAt)&&timestamp(a.expiresAt)));
}
export async function getQrOperatorBankApplications(s:QrSession,signal?:AbortSignal):Promise<QrOperatorBankApplication[]>{
  const data=await request(s,'qr-bank/operator/applications',undefined,signal);
  if(!Array.isArray(data.applications)||!data.applications.every(isQrBankApplication))
    throw Error('QR銀行振込の申込一覧を確認できません。');
  return data.applications;
}
export async function confirmQrOperatorBankReceipt(s:QrSession,item:QrOperatorBankApplication,receivedAmountJpy:number){
  if(!isQrBankApplication(item)||item.status!=='pending_payment'||receivedAmountJpy!==9680)
    throw Error('入金額と対象の申込みを確認してください。');
  const data=await request(s,'qr-bank/operator/applications/'+encodeURIComponent(item.farmId)+'/'+encodeURIComponent(item.id)+'/confirm',
    {receivedAmountJpy,confirmReceived:true});
  const result=data.application;
  if(!isQrBankApplication(result)||result.farmId!==item.farmId||result.id!==item.id||
    result.status!=='active'||typeof data.alreadyActive!=='boolean')
    throw Error('処理結果を確認できません。再操作せず一覧を更新してください。');
  return {application:result,alreadyActive:data.alreadyActive as boolean};
}
