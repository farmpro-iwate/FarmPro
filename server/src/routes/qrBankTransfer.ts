import { Router, type Request, type Response } from 'express';
import { requireOperator } from '../operatorAccess';
import { findActiveUserById } from '../authStore';
import { safeId } from '../accountLifecycle';
import { configuredQrBankDestination } from '../qrBankInstructions';
import { QR_ADDON_JPY } from '../qrCheckoutPreflight';
import { applyForQrBank, getOwnQrBankApplication, cancelPendingQrBank,
  confirmQrBankPayment, listQrBankApplications } from '../qrBankTransferStore';

export const qrBankTransferRouter=Router();
qrBankTransferRouter.use((_req,res,next)=>{
  res.set('Cache-Control','no-store');
  if (!res.locals.authUser?.active) {res.status(401).json({code:'QR_LOGIN_REQUIRED'});return;}
  // Do not solicit payments unless BOTH public entitlement and bank intake
  // are explicitly enabled after production acceptance.
  if (process.env.FARMPRO_QR_ADDON_ACCESS_ENABLED!=='true' ||
      process.env.FARMPRO_QR_BANK_APPLICATION_ENABLED!=='true') {
    res.status(403).json({code:'QR_BANK_NOT_LIVE',message:'QR銀行振込のお申し込みは準備中です。'});return;
  }
  next();
});
function exactBody(req:Request, fields:Record<string,unknown>) {
  const v=req.body;
  return v && typeof v==='object' && !Array.isArray(v) &&
    Object.keys(v).length===Object.keys(fields).length &&
    Object.entries(fields).every(([key,value])=>v[key]===value);
}
function fail(res:Response,error:unknown) {
  const code=error instanceof Error?error.message:'';
  const messages:Record<string,[number,string]>={
    QR_BANK_OWNER_REQUIRED:[403,'Standard・Proの農場代表者と登録メールを確認してください。'],
    QR_CONTRACT_REVIEW_REQUIRED:[409,'既存のQR契約・申込を確認してください。'],
    QR_CONTRACT_ALREADY_ACTIVE:[409,'有効なQR契約があります。二重申込はできません。'],
    QR_BANK_APPLICATION_NOT_FOUND:[404,'対象のQR申込が見つかりません。'],
    QR_BANK_NOT_PENDING:[409,'この申込は入金待ちではありません。'],
    QR_BANK_INVALID_CONFIRMATION:[400,'入金額・対象の申込を確認してください。'],
  };
  const response=messages[code] || [503,'QR契約の状態を確認できません。時間をおいて再確認してください。'];
  res.status(response[0]).json({code:messages[code]?code:'QR_BANK_UNAVAILABLE',message:response[1]});
}
qrBankTransferRouter.get('/application',async(_req,res)=>{
  try {res.json({application:await getOwnQrBankApplication(res.locals.authUser!)});}
  catch(e){fail(res,e);}
});
qrBankTransferRouter.post('/applications',async(req,res)=>{
  if(!exactBody(req,{confirmedAmountJpy:QR_ADDON_JPY.yearly,acceptTerms:true})){
    res.status(400).json({code:'QR_BANK_INVALID_REQUEST'});return;
  }
  if(!configuredQrBankDestination()){
    res.status(503).json({code:'QR_BANK_CONFIGURATION_REQUIRED',message:'QR銀行振込の受付設定を確認中です。まだお振込みなさらないでください。'});return;
  }
  try{
    const result=await applyForQrBank(res.locals.authUser!);
    res.status(result.created?201:200).json(result);
  }catch(e){fail(res,e);}
});
qrBankTransferRouter.post('/applications/:id/cancel',async(req,res)=>{
  if(!safeId(req.params.id)||!exactBody(req,{confirmCancel:true})){
    res.status(400).json({code:'QR_BANK_INVALID_REQUEST'});return;
  }
  try {res.json({application:await cancelPendingQrBank(res.locals.authUser!,req.params.id)});}
  catch(e){fail(res,e);}
});
qrBankTransferRouter.get('/operator/availability',requireOperator,(_req,res)=>{res.json({available:true});});
qrBankTransferRouter.get('/operator/applications',requireOperator,async(_req,res)=>{
  try {res.json({applications:await listQrBankApplications()});}catch(e){fail(res,e);}
});
qrBankTransferRouter.post('/operator/applications/:farmId/:id/confirm',requireOperator,async(req,res)=>{
  if(!safeId(req.params.farmId)||!safeId(req.params.id)||
     !exactBody(req,{receivedAmountJpy:QR_ADDON_JPY.yearly,confirmReceived:true})){
    res.status(400).json({code:'QR_BANK_INVALID_CONFIRMATION'});return;
  }
  try{
    res.json(await confirmQrBankPayment(req.params.farmId,req.params.id,res.locals.authUser!.id,
      QR_ADDON_JPY.yearly,findActiveUserById));
  }catch(e){fail(res,e);}
});
