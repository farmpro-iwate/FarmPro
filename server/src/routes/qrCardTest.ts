import { Router, type Request, type Response } from 'express';
import { createQrCardTestCheckout, createQrCardTestPortal, processQrCardTestEvent, qrCardTestConfig, verifyQrTestSignature,
  createQrCardLiveCheckout, createQrCardLivePortal, processQrCardLiveEvent, qrCardLiveConfig } from '../qrStripeCardTest';
export const qrCardTestRouter=Router();
qrCardTestRouter.post(['/test-checkout','/live-checkout'],async(req,res)=>{
  const live=req.path==='/live-checkout';
  res.set('Cache-Control','no-store');
  const actor=res.locals.authUser;
  if(!actor?.active){res.status(401).json({code:'QR_LOGIN_REQUIRED'});return;}
  const input=req.body;
  if(!input||typeof input!=='object'||Array.isArray(input)||Object.keys(input).length!==2||
     input.confirmedAmountJpy!==880||input.acceptTerms!==true){
    res.status(400).json({code:'QR_CARD_INVALID_REQUEST'});return;
  }
  try{res.json(await (live?createQrCardLiveCheckout(actor):createQrCardTestCheckout(actor)));}
  catch(error){
    const code=error instanceof Error?error.message:'';
    const reasons:Record<string,[number,string]>={
      QR_CARD_LIVE_DISABLED:[403,'QRカード月払いの受付は準備中です。'],
      QR_CARD_TEST_DISABLED:[403,'QRカード決済は試験環境でのみ利用できます。'],
      QR_CARD_OWNER_REQUIRED:[403,'対象の農場代表者と契約状態を確認してください。'],
      QR_CONTRACT_REVIEW_REQUIRED:[409,'既存のQR契約または申込を確認してください。'],
      QR_CONTRACT_ALREADY_EXISTS:[409,'QR契約が存在します。二重申込はできません。'],
      QR_CARD_CHECKOUT_REVIEW:[409,'前回の決済状態を確認中です。新たな申込みをせず運営者へご確認ください。'],
      QR_CARD_PRICE_MISMATCH:[503,'QR料金の設定を確認できません。'],
    };
    const msg=reasons[code]||[503,'QRの決済を確認できませんでした。時間をおいて再確認してください。'];
    res.status(msg[0]).json({code:reasons[code]?code:'QR_CARD_UNAVAILABLE',message:msg[1]});
  }
});
qrCardTestRouter.post(['/test-portal','/live-portal'],async(req,res)=>{
  const live=req.path==='/live-portal';
  res.set('Cache-Control','no-store');
  const actor=res.locals.authUser;
  if(!actor?.active){res.status(401).json({code:'QR_LOGIN_REQUIRED'});return;}
  if(!req.body||typeof req.body!=='object'||Array.isArray(req.body)||Object.keys(req.body).length!==0){
    res.status(400).json({code:'QR_CARD_INVALID_REQUEST'});return;
  }
  try{res.json(await (live?createQrCardLivePortal(actor):createQrCardTestPortal(actor)));}
  catch(error){
    const code=error instanceof Error?error.message:'';
    const reasons:Record<string,[number,string]>={
      QR_CARD_PORTAL_DISABLED:[403,'QR契約管理の設定を確認してください。'],
      QR_CARD_OWNER_REQUIRED:[403,'対象の農場代表者と契約状態を確認してください。'],
      QR_CARD_PORTAL_REVIEW:[409,'QR契約を確認できません。契約状況を更新するか運営者へご確認ください。'],
    };
    const msg=reasons[code]||[503,'QR契約管理を開けませんでした。時間をおいて再確認してください。'];
    res.status(msg[0]).json({code:reasons[code]?code:'QR_CARD_UNAVAILABLE',message:msg[1]});
  }
});
/** Registered before JSON parsing and auth, with its own exact test secret. */
export async function qrCardTestWebhook(req:Request,res:Response){
  return handleWebhook(req,res,false);
}
export async function qrCardLiveWebhook(req:Request,res:Response){
  return handleWebhook(req,res,true);
}
async function handleWebhook(req:Request,res:Response,live:boolean){
  // No target farm is trusted until the raw event signature has been verified.
  const c=live?qrCardLiveConfig('webhook-config-check'):qrCardTestConfig();
  if(!c){res.status(503).json({received:false});return;}
  if(!Buffer.isBuffer(req.body)||!verifyQrTestSignature(req.body,req.header('stripe-signature')||'',c.secret)){
    res.status(400).json({received:false});return;
  }
  let event:unknown;
  try{event=JSON.parse(req.body.toString('utf8'));}catch{res.status(400).json({received:false});return;}
  try{
    const outcome=await (live?processQrCardLiveEvent(event):processQrCardTestEvent(event));
    res.json({received:true,outcome});
  }catch {
    // Do not log provider responses, customer details, secrets or card data.
    // Stripe can retry; no unverified entitlement is granted.
    res.status(503).json({received:false});
  }
}
