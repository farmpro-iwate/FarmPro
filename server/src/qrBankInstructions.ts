import { createHash } from 'node:crypto';
import type { QrBankApplication } from './qrBankTransferStore';

/** Use the same server-side destination settings as the base annual plan.
 * Never read them from request parameters, or return them before a verified
 * own-farm pending application. A missing setup must not solicit payment. */
export function configuredQrBankDestination(env=process.env){
  const value=(key:string)=>env[key]?.trim()||'';
  const destination={
    bankName:value('FARMPRO_BANK_NAME'),branchName:value('FARMPRO_BANK_BRANCH'),
    accountType:value('FARMPRO_BANK_ACCOUNT_TYPE'),accountNumber:value('FARMPRO_BANK_ACCOUNT_NUMBER'),
    accountHolder:value('FARMPRO_BANK_ACCOUNT_HOLDER'),
  };
  const days=Number(value('FARMPRO_BANK_TRANSFER_DUE_DAYS'));
  if(!Object.values(destination).every(v=>v.length>0&&v.length<=160&&!/[\x00-\x1f\x7f]/.test(v))||
     !Number.isSafeInteger(days)||days<1||days>60)return null;
  return destination;
}
export function qrBankDestinationFingerprint(env=process.env){
  const destination=configuredQrBankDestination(env);
  return destination?createHash('sha256').update(JSON.stringify(destination)).digest('hex'):null;
}
export function qrBankPaymentGuide(a:QrBankApplication,env=process.env,now=Date.now()){
  const destination=configuredQrBankDestination(env);
  if(!destination||a.bankDestinationFingerprint!==qrBankDestinationFingerprint(env)||a.status!=='pending_payment'||a.amountJpy!==9680||
     !a.dueAt||!Number.isFinite(Date.parse(a.dueAt))||Date.parse(a.dueAt)<now)return null;
  return {...destination,amountJpy:9680 as const,dueAt:a.dueAt,reference:a.id};
}
