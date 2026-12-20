import type { AuthUser } from './authStore';
import { currentFarmId } from './farmContext';
import { safeId } from './accountLifecycle';
import { QR_ADDON_JPY } from './qrCheckoutPreflight';
import { readQrLedger } from './qrContractLedger';
import { validQrBankLedger, isActiveQrBankContract } from './qrBankTransferStore';
import { qrCardTestContractView, qrCardLiveContractView } from './qrStripeCardTest';
import { configuredQrBankDestination, qrBankPaymentGuide } from './qrBankInstructions';
import { allowsQrPilot } from './qrPilot';

type Status='none'|'active'|'checkout_pending'|'pending_payment'|'ended'|'review'|'pilot';
export type QrContractOverview={
  visible:boolean; testMode:boolean; status:Status; access:boolean;
  payment:'card'|'bank'|null; expiresAt:string|null; dueAt:string|null;
  endsAtPeriodEnd:boolean; applicationId:string|null;
  canStartCard:boolean; canManageCard:boolean; canApplyBank:boolean; canCancelBank:boolean;
  bankGuide:ReturnType<typeof qrBankPaymentGuide>;
  amounts:typeof QR_ADDON_JPY;
};
const blank=():QrContractOverview=>({visible:false,testMode:false,status:'none',access:false,
  payment:null,expiresAt:null,dueAt:null,endsAtPeriodEnd:false,applicationId:null,
  canStartCard:false,canManageCard:false,canApplyBank:false,canCancelBank:false,bankGuide:null,amounts:QR_ADDON_JPY});

/** Authentication context supplies the farm, never URL/body parameters.
 * No provider network requests or file creation; unknown records fail closed. */
export async function getQrContractOverview(actor:AuthUser|undefined,env=process.env,now=Date.now()):Promise<QrContractOverview>{
  const result=blank();
  const farmId=currentFarmId();
  if(!actor?.active||actor.role!=='owner'||(actor.plan!=='standard'&&actor.plan!=='pro')||
    !safeId(farmId)||actor.farmId!==farmId||!safeId(actor.id))return result;
  const pilot=allowsQrPilot(actor,farmId,env,now);
  const publicEnabled=env.FARMPRO_QR_ADDON_ACCESS_ENABLED==='true';
  const testAllowed=qrCardTestContractView(actor,undefined,env,now)!==null;
  if(!publicEnabled&&env.FARMPRO_QR_CONTRACT_UI_PREVIEW_ENABLED!=='true'&&!testAllowed)return result;
  result.visible=true;
  result.testMode=testAllowed;
  result.access=pilot;
  result.status=pilot?'pilot':'none';
  const bankEnabled=publicEnabled&&env.FARMPRO_QR_BANK_APPLICATION_ENABLED==='true'&&!testAllowed;
  try{
    const raw=await readQrLedger();
    if(testAllowed){
      const card=qrCardTestContractView(actor,raw,env,now);
      if(!card){result.status='review';return result;}
      result.payment=card.status==='none'?null:'card';
      result.status=card.status==='none'&&pilot?'pilot':card.status;
      result.access=pilot||card.status==='active';
      result.expiresAt=card.expiresAt;
      result.endsAtPeriodEnd=card.endsAtPeriodEnd;
      result.canStartCard=card.canRequest&&!pilot;
      result.canManageCard=card.canManage;
      return result;
    }
    const eligibleBank=bankEnabled&&!!configuredQrBankDestination(env)&&typeof actor.email==='string'&&/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(actor.email)&&
      Boolean(actor.name?.trim()&&actor.farmName?.trim());
    if(raw===undefined){
      result.canApplyBank=eligibleBank&&!pilot;
      result.canStartCard=!pilot&&qrCardLiveContractView(actor,undefined,env,now)?.canRequest===true;
      return result;
    }
    if(raw&&typeof raw==='object'&&(raw as {paymentSource?:unknown}).paymentSource==='stripe-card-live'){
      const card=qrCardLiveContractView(actor,raw,env,now);
      result.payment='card';
      if(!card){result.status='review';return result;}
      result.status=card.status;
      result.access=pilot||card.status==='active';
      result.expiresAt=card.expiresAt;
      result.endsAtPeriodEnd=card.endsAtPeriodEnd;
      result.canStartCard=card.canRequest&&!pilot;
      result.canManageCard=card.canManage;
      return result;
    }
    if(!validQrBankLedger(raw,farmId)){result.status='review';return result;}
    const a=raw.applications[raw.applications.length-1];
    if(a.userId!==actor.id){result.status='review';return result;}
    result.payment='bank';
    if(a.status==='active'&&Date.parse(a.expiresAt!)>now){
      result.status=publicEnabled&&isActiveQrBankContract(actor,raw,now)?'active':'review';
      result.access=pilot||result.status==='active';
      result.expiresAt=a.expiresAt!;
    }else if(a.status==='pending_payment'&&(!a.dueAt||Date.parse(a.dueAt)>=now)){
      result.status='pending_payment';
      result.dueAt=a.dueAt;
      result.canCancelBank=bankEnabled;
      if(result.canCancelBank){result.applicationId=a.id;result.bankGuide=qrBankPaymentGuide(a,env,now);}
    }else{
      result.status='ended';
      result.canApplyBank=eligibleBank&&!pilot;
    }
    return result;
  }catch{result.status='review';return result;}
}
