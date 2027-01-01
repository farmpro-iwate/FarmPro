import { Router, json, type Request, type Response } from 'express';
import {
  beginLineBillingReauthentication, completeLineBillingReauthentication,
  issueLineBillingEmailCode, confirmLineBillingEmail, revokeLineBillingSession, reserveLineTestPayment, readReservedLineTestPayment,
  type LineTestPaymentIntent,
} from '../lineBillingVerification';
import type { TestPaymentResult } from '../lineBillingTestPayment';
import type { LineLoginConfig } from '../lineLoginOAuth';

// Mounted only by the dedicated isolated billing preview gate.
// The adapter never starts a contract or payment.
const ROUTE = '/api/auth/line/billing';
const COOKIE = '__Secure-farmpro-line-billing';
const COOKIE_OPTIONS = { secure: true, httpOnly: true, sameSite: 'lax' as const, path: ROUTE };
const COOKIE_AGE = 10 * 60 * 1000;
const hex = (v: unknown): v is string => typeof v === 'string' && /^[a-f0-9]{64}$/.test(v);
function bearer(req: Request): string | undefined {
  const value = req.get('authorization') || '';
  return /^Bearer [A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(value) ? value.slice(7) : undefined;
}
function cookie(req: Request): string | undefined {
  const matches = (req.get('cookie') || '').split(';').map(v => v.trim()).filter(v => v.startsWith(COOKIE+'='));
  if (matches.length !== 1) return undefined;
  const v = matches[0].slice(COOKIE.length+1);
  return hex(v) ? v : undefined;
}
function exactBody(req: Request, keys: string[]): boolean {
  return Boolean(req.body && typeof req.body === 'object' && !Array.isArray(req.body) &&
    Object.keys(req.body).sort().join(',') === [...keys].sort().join(','));
}
function error(res: Response, status: number, message: string) {
  res.status(status).json({message});
}
function safeFailure(res: Response, cause: unknown) {
  const code = cause instanceof Error ? cause.message : '';
  if (['BILLING_SESSION_INVALID','BILLING_SESSION_REVOKED','BILLING_OWNER_UNAVAILABLE'].includes(code))
    return error(res,401,'ログインを確認して、もう一度お試しください。');
  if (code==='BILLING_EMAIL_RATE_LIMIT') return error(res,429,'時間をおいてから、もう一度本人確認を行ってください。');
  if (['BILLING_EMAIL_INVALID','BILLING_EMAIL_UNAVAILABLE','BILLING_CODE_INVALID','BILLING_CODE_UNAVAILABLE','BILLING_REAUTH_REQUIRED','BILLING_PAYMENT_INVALID','BILLING_PAYMENT_ALREADY_RESERVED'].includes(code))
    return error(res,400,'入力内容または本人確認の状態を確認してください。');
  return error(res,503,'現在、確認処理を完了できません。時間をおいてお試しください。');
}
const BILLING_CALLBACK_DIAGNOSTICS = new Set([
  'BILLING_CALLBACK_PROVIDER_ERROR','BILLING_CALLBACK_STATE_INVALID','BILLING_CALLBACK_CODE_INVALID','BILLING_CALLBACK_COOKIE_MISSING',
  'BILLING_REAUTH_INVALID','BILLING_OWNER_UNAVAILABLE','LINE_TOKEN_EXCHANGE_FAILED','LINE_ID_TOKEN_MISSING',
  'LINE_ID_TOKEN_INVALID','LINE_ID_TOKEN_CLAIMS_INVALID','LINE_REAUTHENTICATION_NOT_FRESH','LINE_INVALID_PKCE',
  'LINE_REAUTH_AUTH_TIME_MISSING','LINE_REAUTH_AUTH_TIME_INVALID','LINE_REAUTH_AUTH_TIME_STALE','LINE_REAUTH_AUTH_TIME_FUTURE',
  'BILLING_STORE_INVALID','WITHDRAWAL_STORAGE_UNAVAILABLE',
]);
export function lineBillingCallbackDiagnostic(cause: unknown): string {
  const code=cause instanceof Error?cause.message:'';
  return BILLING_CALLBACK_DIAGNOSTICS.has(code)?code:'UNCLASSIFIED';
}
type Options = {
  origin: string;
  config: LineLoginConfig;
  // Only an injected, dedicated server-side adapter may see an issued code.
  sendCode: (address: string, code: string) => Promise<void>;
  testPayment?: (intent:LineTestPaymentIntent)=>Promise<TestPaymentResult>;
  verifyTestCheckout?: (intent:LineTestPaymentIntent,sessionId:string)=>Promise<{testOnly:true;verified:true;amount:number}>;
};
export function createLineBillingVerificationRouter(options: Options) {
  const origin = new URL(options.origin);
  if(origin.protocol!=='https:' || origin.origin!==options.origin || options.config.redirectUri!==options.origin+ROUTE+'/callback' ||
    !options.config.clientId || !options.config.clientSecret || typeof options.sendCode!=='function')
    throw new Error('LINE_BILLING_HTTP_CONFIG_INVALID');
  const router=Router();
  router.use((_req,res,next)=>{
    res.set({'Cache-Control':'no-store','Pragma':'no-cache','Referrer-Policy':'no-referrer','X-Content-Type-Options':'nosniff'});
    next();
  });
  router.post('*',(req,res,next)=>{
    // Same-origin request + explicit bearer. Never allow cookie-only mutation.
    if(req.get('origin')!==options.origin || !req.is('application/json')) return error(res,403,'操作を確認できません。');
    if(!bearer(req)) return error(res,401,'ログインが必要です。');
    next();
  },json({limit:'4kb',strict:true}));
  router.post('/start',async(req,res)=>{
    if(!exactBody(req,[])) return error(res,400,'入力内容を確認してください。');
    try{
      const challenge=await beginLineBillingReauthentication(options.config,bearer(req)!);
      res.cookie(COOKIE,challenge.browserSecret,{...COOKIE_OPTIONS,maxAge:COOKIE_AGE});
      res.json({authorizationUrl:challenge.authorizationUrl});
    }catch(e){safeFailure(res,e);}
  });
  router.get('/callback',async(req,res)=>{
    const destination=options.origin+'/account/line-billing';
    const state=req.query.state,code=req.query.code,secret=cookie(req);
    try{
      if(req.query.error!==undefined)throw new Error('BILLING_CALLBACK_PROVIDER_ERROR');
      if(!hex(state))throw new Error('BILLING_CALLBACK_STATE_INVALID');
      if(typeof code!=='string'||!code||code.length>2048)throw new Error('BILLING_CALLBACK_CODE_INVALID');
      if(!secret)throw new Error('BILLING_CALLBACK_COOKIE_MISSING');
      await completeLineBillingReauthentication(options.config,state,secret,code);
      res.cookie(COOKIE,secret,{...COOKIE_OPTIONS,maxAge:COOKIE_AGE});
      res.redirect(303,destination+'?reauth=ok');
    }catch(cause){
      // Preview-only allowlisted diagnostics; never include provider responses, URLs,
      // identifiers, cookies, authorization codes, tokens or arbitrary error messages.
      if(process.env.FARMPRO_LINE_BILLING_PREVIEW==='true')
        console.warn('LINE billing reauthentication failed',{code:lineBillingCallbackDiagnostic(cause)});
      res.clearCookie(COOKIE,COOKIE_OPTIONS);
      res.redirect(303,destination+'?reauth=failed');
    }
  });
  router.post('/email/start',async(req,res)=>{
    const secret=cookie(req);
    if(!secret||!exactBody(req,['email'])||typeof req.body.email!=='string')return error(res,400,'本人確認からやり直してください。');
    try{
      const issued=await issueLineBillingEmailCode(bearer(req)!,secret,req.body.email);
      try{await options.sendCode(issued.email,issued.code);}
      catch{
        // Do not report success or leak mail adapter/provider details. The
        // challenge is invalidated, but its rate-limit event remains.
        await revokeLineBillingSession(bearer(req)!);
        res.clearCookie(COOKIE,COOKIE_OPTIONS);
        return error(res,503,'確認メールを送信できませんでした。再ログインしてから時間をおいてお試しください。');
      }
      res.cookie(COOKIE,secret,{...COOKIE_OPTIONS,maxAge:COOKIE_AGE});
      res.json({sent:true});
    }catch(e){safeFailure(res,e);}
  });
  router.post('/email/confirm',async(req,res)=>{
    const secret=cookie(req);
    if(!secret||!exactBody(req,['code'])||typeof req.body.code!=='string')return error(res,400,'入力内容を確認してください。');
    try{
      const result=await confirmLineBillingEmail(bearer(req)!,secret,req.body.code);
      if (options.testPayment) res.cookie(COOKIE,secret,{...COOKIE_OPTIONS,maxAge:15*60*1000});
      else res.clearCookie(COOKIE,COOKIE_OPTIONS);
      res.json({verified:true,email:result.email,verifiedAt:result.verifiedAt,...(options.testPayment?{testPaymentAvailable:true}:{})});
    }catch(e){safeFailure(res,e);}
  });
  router.post('/payment/test',async(req,res)=>{
    if(!options.testPayment)return error(res,404,'試験決済は利用できません。');
    const secret=cookie(req),{method,plan}=req.body||{};
    if(!secret||!exactBody(req,['method','plan'])||!['card','bank'].includes(method)||!['standard','pro'].includes(plan))
      return error(res,400,'本人確認と申込内容をご確認ください。');
    try{
      const token=bearer(req)!;
      const intent=await reserveLineTestPayment(token,secret,{method,plan});
      const result=await options.testPayment(intent);
      // Never disclose a delayed response to a revoked session.
      const current=await readReservedLineTestPayment(token,secret);
      if(current.id!==intent.id)throw Error('BILLING_REAUTH_REQUIRED');
      res.json(result);
    }catch(e){safeFailure(res,e);}
  });
  router.post('/payment/test/verify',async(req,res)=>{
    if(!options.verifyTestCheckout)return error(res,404,'試験決済は利用できません。');
    const secret=cookie(req),id=req.body?.sessionId;
    if(!secret||!exactBody(req,['sessionId'])||typeof id!=='string'||!/^cs_test_[A-Za-z0-9_]+$/.test(id))
      return error(res,400,'試験決済を確認できません。');
    try{
      const token=bearer(req)!;
      const intent=await readReservedLineTestPayment(token,secret);
      const result=await options.verifyTestCheckout(intent,id);
      const current=await readReservedLineTestPayment(token,secret);
      if(current.id!==intent.id)throw Error('BILLING_REAUTH_REQUIRED');
      res.json(result);
    }catch(e){safeFailure(res,e);}
  });
  router.post('/logout',async(req,res)=>{
    if(!exactBody(req,[]))return error(res,400,'入力内容を確認してください。');
    try{
      await revokeLineBillingSession(bearer(req)!);
      res.clearCookie(COOKIE,COOKIE_OPTIONS);
      res.json({revoked:true});
    }catch(e){res.clearCookie(COOKIE,COOKIE_OPTIONS);safeFailure(res,e);}
  });
  // Prevent JSON parser failures from exposing stack traces or request content.
  router.use((err:unknown,_req:Request,res:Response,_next:unknown)=>{void err;error(res,400,'入力内容を確認してください。');});
  return router;
}
