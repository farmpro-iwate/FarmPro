import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { AuthUser } from './authStore';
import { findActiveUserById } from './authStore';
import { withFarmRequest } from './farmRequestGate';
import { currentFarmId, runWithFarm } from './farmContext';
import { safeId, runtimeRoot, strictRead } from './accountLifecycle';
import { inFarmQueue, readQrLedger, QR_CONTRACT_FILE } from './qrContractLedger';
import { writeJson } from './jsonStore';
import { QR_ADDON_JPY } from './qrCheckoutPreflight';
import { isStripePortalUrl } from './stripePortalStore';

/** Shared verification engine. Test and live configuration, keys, metadata,
 * idempotency scope and persisted ledgers remain strictly disjoint. */
export type QrCardConfig = { farmId:string; key:string; secret:string; priceId:string; origin:string; live:boolean };
type Config=QrCardConfig;
const LIVE_ORIGIN='https://app.farmpro-app.jp';
const LIVE_RENDER='https://farmpro-app.onrender.com';
const LIVE_ROOT='/var/data/farmpro';
const PRICE=/^price_[A-Za-z0-9]+$/;
const CUSTOMER=/^cus_[A-Za-z0-9]+$/;
const sessionPattern=(live:boolean)=>live?/^cs_live_[A-Za-z0-9]+$/:/^cs_test_[A-Za-z0-9]+$/;
const source=(live:boolean)=>live?'stripe-card-live' as const:'stripe-card-test' as const;
const SUB=/^sub_[A-Za-z0-9]+$/;
const UUID=/^[0-9a-fA-F-]{36}$/;
const amount=QR_ADDON_JPY.monthly;
const record=(v:unknown):Record<string,unknown>|null => v && typeof v==='object' && !Array.isArray(v)?v as Record<string,unknown>:null;
const int=(v:unknown):v is number => typeof v==='number' && Number.isSafeInteger(v) && v>0;
const matches=(v:unknown,pattern:RegExp):v is string => typeof v==='string' && pattern.test(v);
function returnOrigin(value:unknown):string|null {
  if(typeof value!=='string')return null;
  try {
    const u=new URL(value);
    if(u.protocol!=='https:'||u.username||u.password||u.port||u.pathname!=='/'||u.search||u.hash||
       ['app.farmpro-app.jp','farmpro-app.jp','farmpro-app.onrender.com'].includes(u.hostname))return null;
    return u.origin;
  } catch{return null;}
}
export function qrCardTestConfig(env=process.env):Config|null {
  const farmId=env.FARMPRO_QR_STRIPE_TEST_FARM_ID;
  const key=env.FARMPRO_QR_STRIPE_TEST_KEY;
  const secret=env.FARMPRO_QR_STRIPE_TEST_WEBHOOK_SECRET;
  const priceId=env.FARMPRO_QR_STRIPE_TEST_PRICE_ID;
  const origin=returnOrigin(env.FARMPRO_QR_STRIPE_TEST_RETURN_ORIGIN);
  if(env.FARMPRO_QR_STRIPE_TEST_ENABLED!=='true'||env.FARMPRO_QR_STRIPE_LIVE_ENABLED==='true'||
     env.RENDER_EXTERNAL_URL===LIVE_RENDER||!safeId(farmId)||
     !matches(key,/^sk_test_[A-Za-z0-9_]+$/)||!matches(secret,/^whsec_[A-Za-z0-9_]+$/)||
     !matches(priceId,PRICE)||!origin)return null;
  return {farmId,key,secret,priceId,origin,live:false};
}
/** Production identity and storage must match the existing single-instance
 * Render service. A live configuration never reads the test credentials.
 * Separate checkout switch can halt new sales without stopping webhooks. */
export function qrCardLiveConfig(farmId:string,env=process.env):Config|null {
  const key=env.FARMPRO_QR_STRIPE_LIVE_KEY;
  const secret=env.FARMPRO_QR_STRIPE_LIVE_WEBHOOK_SECRET;
  const priceId=env.FARMPRO_QR_STRIPE_LIVE_PRICE_ID;
  const id=env.FARMPRO_QR_STRIPE_LIVE_PORTAL_CONFIGURATION_ID;
  if(env.FARMPRO_QR_STRIPE_LIVE_ENABLED!=='true'||env.FARMPRO_QR_STRIPE_TEST_ENABLED==='true'||
     env.NODE_ENV!=='production'||env.RENDER_EXTERNAL_URL!==LIVE_RENDER||
     env.FARMPRO_ALLOWED_ORIGIN!==LIVE_ORIGIN||env.FARMPRO_DATA_DIR!==LIVE_ROOT||
     !safeId(farmId)||!matches(key,/^(sk|rk)_live_[A-Za-z0-9_]+$/)||
     key===env.STRIPE_SECRET_KEY||!matches(secret,/^whsec_[A-Za-z0-9_]+$/)||
     secret===env.STRIPE_WEBHOOK_SECRET||secret===env.STRIPE_WEBHOOK_TEST_SECRET||
     !matches(priceId,PRICE)||!matches(id,/^bpc_[A-Za-z0-9]+$/))return null;
  return {farmId,key,secret,priceId,origin:LIVE_ORIGIN,live:true};
}
export function liveCheckoutEnabled(env=process.env){
  return env.FARMPRO_QR_ADDON_ACCESS_ENABLED==='true'&&env.FARMPRO_QR_STRIPE_LIVE_CHECKOUT_ENABLED==='true';
}
function attemptField(live:boolean){return live?'qr_live_attempt':'qr_test_attempt';}
function validOrigin(origin:unknown,live:boolean){return typeof origin==='string'&&(live?origin===LIVE_ORIGIN:returnOrigin(origin)===origin);}
function actorConfig(actor:AuthUser,live:boolean,env=process.env){return live?qrCardLiveConfig(actor.farmId,env):qrCardTestConfig(env);}
function eventConfig(input:unknown,live:boolean){
  if(!live)return qrCardTestConfig();
  const obj=record(record(record(input)?.data)?.object);
  const details=record(obj?.subscription_details)||record(record(obj?.parent)?.subscription_details);
  const m=record(details?.metadata)||record(obj?.metadata);
  if(m?.farmpro_product!=='qr_management'||!safeId(m.farm_id))return null;
  return qrCardLiveConfig(m.farm_id);
}
function eligible(a:AuthUser|undefined,c:Config):a is AuthUser {
  return !!a && a.active===true && a.role==='owner' && (a.plan==='standard'||a.plan==='pro') &&
    a.farmId===c.farmId && matches(a.id,UUID) && typeof a.email==='string' &&
    a.email.length<=320 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(a.email);
}
type Stage='reserved'|'open'|'active'|'inactive'|'expired'|'closed';
type Attempt={id:string;userId:string;email:string;priceId:string;origin:string;
  createdAt:number;checkoutExpiresAt:number;stage:Stage;customerId?:string;sessionId?:string;
  subscriptionId?:string;paidThrough?:number|null;cancelAtPeriodEnd?:boolean;lastEventId?:string;closedAt?:number;stopRenewal?:true};
type Ledger={version:1;farmId:string;paymentSource:'stripe-card-test'|'stripe-card-live';livemode:boolean;attempts:Attempt[]};
function validAttempt(v:unknown,live:boolean):v is Attempt {
  const a=record(v);
  if(!a||!matches(a.id,UUID)||!matches(a.userId,UUID)||typeof a.email!=='string'||
     a.email.length>320||!matches(a.priceId,PRICE)||!validOrigin(a.origin,live)||
     !int(a.createdAt)||!int(a.checkoutExpiresAt)||a.checkoutExpiresAt!==a.createdAt+7200||
     !['reserved','open','active','inactive','expired','closed'].includes(String(a.stage)))return false;
  if(a.stopRenewal!==undefined&&(!live||a.stopRenewal!==true))return false;
  if(a.stage==='closed'?(!int(a.closedAt)||a.closedAt<a.createdAt):a.closedAt!==undefined)return false;
  if(a.customerId!==undefined&&!matches(a.customerId,CUSTOMER))return false;
  if(a.stage==='reserved')return a.sessionId===undefined&&a.subscriptionId===undefined&&a.paidThrough===undefined;
  if(!matches(a.customerId,CUSTOMER)||!matches(a.sessionId,sessionPattern(live)))return false;
  if(a.stage==='open'||a.stage==='expired')return a.subscriptionId===undefined&&a.paidThrough===undefined;
  return matches(a.subscriptionId,SUB)&&typeof a.cancelAtPeriodEnd==='boolean'&&
    matches(a.lastEventId,/^evt_[A-Za-z0-9]+$/)&&
    (a.stage==='active'?int(a.paidThrough):a.paidThrough===null);
}
function validLedger(raw:unknown,farmId:string,live:boolean):raw is Ledger {
  const v=record(raw);
  if(!v||v.version!==1||v.farmId!==farmId||v.paymentSource!==source(live)||v.livemode!==live||
     !Array.isArray(v.attempts)||v.attempts.length<1||v.attempts.length>1000)return false;
  const ids=new Set<string>();
  for(let i=0;i<v.attempts.length;i++){
    const a=v.attempts[i];
    if(!validAttempt(a,live)||ids.has(a.id)||(i<v.attempts.length-1&&a.stage!=='expired'&&a.stage!=='closed'))return false;
    ids.add(a.id);
    if(i>0){
      const prior=v.attempts[i-1] as Attempt;
      if(a.createdAt<(prior.stage==='closed'?prior.closedAt!:prior.checkoutExpiresAt))return false;
    }
  }
  return true;
}
const latest=(l:Ledger)=>l.attempts[l.attempts.length-1];
async function save(l:Ledger){
  if(!validLedger(l,currentFarmId(),l.livemode))throw Error('QR_CARD_LEDGER_INVALID');
  await writeJson(QR_CONTRACT_FILE,l);
}
function metadata(a:Attempt,farmId:string,live:boolean) {
  return {farmpro_product:'qr_management',farmpro_product_version:'1',farm_id:farmId,
    user_id:a.userId,billing_period:'monthly',[attemptField(live)]:a.id};
}
function matchesMetadata(v:unknown,a:Attempt,farmId:string,live:boolean){
  const m=record(v);
  return !!m&&Object.entries(metadata(a,farmId,live)).every(([k,value])=>m[k]===value);
}
function formMetadata(form:URLSearchParams,prefix:string,a:Attempt,farmId:string,live:boolean){
  for(const [k,v] of Object.entries(metadata(a,farmId,live)))form.set(prefix+'['+k+']',v);
}
/** Stripe's REST response schema is pinned; newer webhook payloads are identity
 * hints only. Never trust raw webhook payment or subscription state. */
async function api(c:Config,path:string,form?:URLSearchParams,idempotency?:string){
  const response=await fetch('https://api.stripe.com/v1/'+path,{
    method:form?'POST':'GET',redirect:'error',signal:AbortSignal.timeout(12000),
    headers:{Authorization:'Bearer '+c.key,'Stripe-Version':'2024-06-20',
      ...(form?{'Content-Type':'application/x-www-form-urlencoded'}:{}),
      ...(idempotency?{'Idempotency-Key':idempotency}:{})},
    ...(form?{body:form}:{}),
  });
  if(!response.ok)throw Error('QR_CARD_STRIPE_UNAVAILABLE');
  const body=record(await response.json());
  if(!body)throw Error('QR_CARD_STRIPE_UNAVAILABLE');
  return body;
}
function verifyPrice(price:unknown,expected:string,requireActive:boolean,live:boolean){
  const p=record(price),r=record(p?.recurring);
  return !!p&&p.id===expected&&p.livemode===live&&p.currency==='jpy'&&p.unit_amount===amount&&
    p.type==='recurring'&&p.billing_scheme==='per_unit'&&p.tax_behavior==='inclusive'&&
    (!requireActive||p.active===true)&&r?.interval==='month'&&r.interval_count===1;
}
function verifyCustomer(obj:Record<string,unknown>,a:Attempt,farmId:string,live:boolean){
  return matches(obj.id,CUSTOMER)&&(!a.customerId||obj.id===a.customerId)&&
    obj.livemode===live&&obj.deleted!==true&&matchesMetadata(obj.metadata,a,farmId,live);
}
function verifySession(s:Record<string,unknown>,a:Attempt,farmId:string,live:boolean){
  return matches(s.id,sessionPattern(live))&&(!a.sessionId||s.id===a.sessionId)&&
    s.livemode===live&&s.mode==='subscription'&&s.customer===a.customerId&&
    s.client_reference_id===a.userId&&s.currency==='jpy'&&s.amount_total===amount&&
    s.expires_at===a.checkoutExpiresAt&&Array.isArray(s.payment_method_types)&&
    s.payment_method_types.length===1&&s.payment_method_types[0]==='card'&&
    matchesMetadata(s.metadata,a,farmId,live);
}
function checkoutUrl(value:unknown):string|null {
  if(typeof value!=='string')return null;
  try {const u=new URL(value);return u.protocol==='https:'&&u.hostname==='checkout.stripe.com'&&
    !u.username&&!u.password&&!u.port?u.href:null;}catch{return null;}
}
function responseForSession(s:Record<string,unknown>,a:Attempt,now:number,live:boolean){
  const url=checkoutUrl(s.url);
  if(s.status!=='open'||s.payment_status!=='unpaid'||s.subscription!=null||
     a.checkoutExpiresAt<=now||!url)throw Error('QR_CARD_CHECKOUT_REVIEW');
  return {url,testMode:!live,amountJpy:amount,expiresAt:new Date(a.checkoutExpiresAt*1000).toISOString()};
}
/** Reserve first, then do idempotent requests. Never create a second session
 * while a previous charge might exist or the provider outcome is unknown. */
export async function createQrCardTestCheckout(actor:AuthUser,now=Math.floor(Date.now()/1000)){
  const c=qrCardTestConfig();
  if(!c)throw Error('QR_CARD_TEST_DISABLED');
  return createQrCardCheckoutCore(c,actor,now);
}
/** All HTTP callers must go through the validated mode-specific entrypoints. */
export async function createQrCardLiveCheckout(actor:AuthUser,now=Math.floor(Date.now()/1000)){
  const c=actorConfig(actor,true);
  if(!c||!liveCheckoutEnabled())throw Error('QR_CARD_LIVE_DISABLED');
  return createQrCardCheckoutCore(c,actor,now);
}
export async function createQrCardCheckoutCore(c:Config,actor:AuthUser,now:number){
  if(!eligible(actor,c)||actor.farmId!==currentFarmId())throw Error('QR_CARD_OWNER_REQUIRED');
  if(!int(now))throw Error('QR_CARD_CHECKOUT_REVIEW');
  return inFarmQueue(c.farmId,async()=>{
    const raw=await readQrLedger();
    let l:Ledger;
    if(raw===undefined)l={version:1,farmId:c.farmId,paymentSource:source(c.live),livemode:c.live,attempts:[]};
    else if(validLedger(raw,c.farmId,c.live))l=raw;
    else throw Error('QR_CONTRACT_REVIEW_REQUIRED');
    let a=l.attempts.length?latest(l):undefined;
    if(a){
      if(a.userId!==actor.id||a.priceId!==c.priceId||a.origin!==c.origin)throw Error('QR_CARD_CHECKOUT_REVIEW');
      if(a.stopRenewal&&a.stage!=='closed'&&a.stage!=='expired'&&a.stage!=='inactive')throw Error('QR_CARD_CHECKOUT_REVIEW');
      if(a.stage==='active')throw Error('QR_CONTRACT_ALREADY_EXISTS');
      if(a.stage==='inactive'){
        // Inactive also covers failed payment and other recoverable states.
        // Only a fresh Stripe-confirmed terminal cancellation can be replaced.
        await confirmClosedSubscription(c,a,now);
        a.stage='closed';a.closedAt=now;await save(l);
      }
      if(a.stage==='open'){
        const s=await api(c,'checkout/sessions/'+a.sessionId);
        if(!verifySession(s,a,c.farmId,c.live))throw Error('QR_CARD_CHECKOUT_REVIEW');
        if(s.status==='open')return responseForSession(s,a,now,c.live);
        if(s.status!=='expired'||s.payment_status!=='unpaid'||s.subscription!=null||a.checkoutExpiresAt>now)
          throw Error('QR_CARD_CHECKOUT_REVIEW');
        a.stage='expired';await save(l);
      }
    }
    if(!a||a.stage==='expired'||a.stage==='closed'){
      const price=await api(c,'prices/'+c.priceId);
      if(!verifyPrice(price,c.priceId,true,c.live))throw Error('QR_CARD_PRICE_MISMATCH');
      a={id:crypto.randomUUID(),userId:actor.id,email:actor.email,priceId:c.priceId,origin:c.origin,
        createdAt:now,checkoutExpiresAt:now+7200,stage:'reserved'};
      l.attempts.push(a);await save(l);
    }
    // Identical persisted parameters + key, within Stripe's idempotency window.
    if(a.stage!=='reserved'||now<a.createdAt||a.checkoutExpiresAt-now<=1800)throw Error('QR_CARD_CHECKOUT_REVIEW');
    if(!a.customerId){
      const form=new URLSearchParams({email:a.email});
      formMetadata(form,'metadata',a,c.farmId,c.live);
      const customer=await api(c,'customers',form,(c.live?'farmpro-qr-live-':'farmpro-qr-test-')+a.id+'-customer');
      if(!verifyCustomer(customer,a,c.farmId,c.live))throw Error('QR_CARD_CHECKOUT_REVIEW');
      a.customerId=customer.id as string;await save(l);
    }
    const form=new URLSearchParams({mode:'subscription',customer:a.customerId,
      client_reference_id:a.userId,'payment_method_types[0]':'card','line_items[0][price]':a.priceId,
      'line_items[0][quantity]':'1',locale:'ja',expires_at:String(a.checkoutExpiresAt),
      allow_promotion_codes:'false','automatic_tax[enabled]':'false',
      success_url:a.origin+(c.live?'/qr-contract?checkout=returned':'/settings?qrCardTest=returned'),
      cancel_url:a.origin+(c.live?'/qr-contract?checkout=cancelled':'/settings?qrCardTest=cancelled')});
    formMetadata(form,'metadata',a,c.farmId,c.live);formMetadata(form,'subscription_data[metadata]',a,c.farmId,c.live);
    const s=await api(c,'checkout/sessions',form,(c.live?'farmpro-qr-live-':'farmpro-qr-test-')+a.id+'-checkout');
    if(!verifySession(s,a,c.farmId,c.live))throw Error('QR_CARD_CHECKOUT_REVIEW');
    // Persist the session ID before returning a redirect, even if the response
    // is complete or unexpected. Unknown outcome blocks a new charge.
    a.sessionId=s.id as string;a.stage='open';await save(l);
    return responseForSession(s,a,now,c.live);
  });
}
/** Only a complete, paid, current subscription and exact bound customer/price
 * may extend access. The newest verified provider snapshot wins; event
 * timestamps are not treated as ordering or as proof of payment. */
function verifySubscription(s:Record<string,unknown>,a:Attempt,farmId:string,subId:string,now:number,live:boolean){
  if(s.id!==subId||s.customer!==a.customerId||s.livemode!==live||s.currency!=='jpy'||
     s.collection_method!=='charge_automatically'||!matchesMetadata(s.metadata,a,farmId,live)||
     typeof s.cancel_at_period_end!=='boolean')throw Error('QR_CARD_SUBSCRIPTION_MISMATCH');
  const items=record(s.items);
  if(!items||items.has_more!==false||!Array.isArray(items.data)||items.data.length!==1)throw Error('QR_CARD_SUBSCRIPTION_MISMATCH');
  const item=record(items.data[0]);
  if(item?.quantity!==1||!verifyPrice(item.price,a.priceId,false,live))throw Error('QR_CARD_SUBSCRIPTION_MISMATCH');
  if(!['active','trialing','past_due','unpaid','canceled','incomplete','incomplete_expired','paused'].includes(String(s.status)))
    throw Error('QR_CARD_SUBSCRIPTION_MISMATCH');
  if(s.status!=='active')return {stage:'inactive' as const,paidThrough:null,cancelAtPeriodEnd:s.cancel_at_period_end};
  const invoice=record(s.latest_invoice);
  const end=s.current_period_end;
  const paid=!!invoice&&invoice.livemode===live&&invoice.customer===a.customerId&&
    invoice.subscription===subId&&invoice.currency==='jpy'&&invoice.status==='paid'&&invoice.paid===true&&
    invoice.amount_paid===amount&&invoice.amount_due===amount&&int(end)&&end>now&&end<=now+35*86400;
  return paid?{stage:'active' as const,paidThrough:end as number,cancelAtPeriodEnd:s.cancel_at_period_end}:
    {stage:'inactive' as const,paidThrough:null,cancelAtPeriodEnd:s.cancel_at_period_end};
}
/** A canceled subscription cannot resume. Its invoices must also be settled;
 * payment failure, a scheduled cancellation, an unavailable API, or uncertain
 * identity never authorizes another Checkout. Called under the farm queue. */
async function confirmClosedSubscription(c:Config,a:Attempt,now:number){
  if(!a.sessionId||!a.subscriptionId||!a.customerId)throw Error('QR_CARD_CHECKOUT_REVIEW');
  const [session,customer,sub]=await Promise.all([
    api(c,'checkout/sessions/'+a.sessionId),api(c,'customers/'+a.customerId),
    api(c,'subscriptions/'+a.subscriptionId+'?expand%5B%5D=latest_invoice'),
  ]);
  if(!verifySession(session,a,c.farmId,c.live)||session.status!=='complete'||session.payment_status!=='paid'||
     session.subscription!==a.subscriptionId||!verifyCustomer(customer,a,c.farmId,c.live))
    throw Error('QR_CARD_CHECKOUT_REVIEW');
  verifySubscription(sub,a,c.farmId,a.subscriptionId,now,c.live);
  if(sub.status!=='canceled')throw Error('QR_CONTRACT_ALREADY_EXISTS');
  const invoice=record(sub.latest_invoice);
  if(!invoice||invoice.livemode!==c.live||invoice.customer!==a.customerId||
     invoice.subscription!==a.subscriptionId||invoice.currency!=='jpy'||
     !(invoice.status==='void'||(invoice.status==='paid'&&invoice.paid===true&&invoice.amount_remaining===0)))
    throw Error('QR_CARD_CHECKOUT_REVIEW');
  // Latest invoice alone is insufficient: earlier outstanding invoices could
  // still be collected manually after cancellation. Check each unsettled state.
  const lists=await Promise.all(['draft','open','uncollectible'].map(status=>
    api(c,'invoices?'+new URLSearchParams({subscription:a.subscriptionId!,status,limit:'1'}))));
  if(lists.some(list=>list.object!=='list'||list.has_more!==false||!Array.isArray(list.data)||list.data.length!==0))
    throw Error('QR_CARD_CHECKOUT_REVIEW');
}
/** No default or shared portal configuration. QR-only test customer, price
 * and configuration are freshly verified before opening a Stripe session. */
function qrPortalId(env=process.env,live=false){
  const id=live?env.FARMPRO_QR_STRIPE_LIVE_PORTAL_CONFIGURATION_ID:env.FARMPRO_QR_STRIPE_TEST_PORTAL_CONFIGURATION_ID;
  return matches(id,/^bpc_[A-Za-z0-9]+$/)?id:null;
}
export async function createQrCardTestPortal(actor:AuthUser,now=Math.floor(Date.now()/1000)){
  const c=qrCardTestConfig(),id=qrPortalId();
  if(!c||!id)throw Error('QR_CARD_PORTAL_DISABLED');
  return createQrCardPortalCore(c,id,actor,now);
}
export async function createQrCardLivePortal(actor:AuthUser,now=Math.floor(Date.now()/1000)){
  const c=actorConfig(actor,true),id=qrPortalId(process.env,true);
  if(!c||!id)throw Error('QR_CARD_PORTAL_DISABLED');
  return createQrCardPortalCore(c,id,actor,now);
}
export async function createQrCardPortalCore(c:Config,id:string,actor:AuthUser,now:number){
  if(!eligible(actor,c)||actor.farmId!==currentFarmId())throw Error('QR_CARD_OWNER_REQUIRED');
  if(!int(now))throw Error('QR_CARD_PORTAL_REVIEW');
  return inFarmQueue(c.farmId,async()=>{
    const raw=await readQrLedger();
    if(!validLedger(raw,c.farmId,c.live))throw Error('QR_CARD_PORTAL_REVIEW');
    const a=latest(raw);
    if(a.userId!==actor.id||a.priceId!==c.priceId||a.origin!==c.origin||a.stopRenewal||
       !['active','inactive'].includes(a.stage)||!a.customerId||!a.sessionId||!a.subscriptionId)
      throw Error('QR_CARD_PORTAL_REVIEW');
    const [session,customer,sub,list,config]=await Promise.all([
      api(c,'checkout/sessions/'+a.sessionId),api(c,'customers/'+a.customerId),
      api(c,'subscriptions/'+a.subscriptionId+'?expand%5B%5D=latest_invoice'),
      api(c,'subscriptions?'+new URLSearchParams({customer:a.customerId,status:'all',limit:'100'})),
      api(c,'billing_portal/configurations/'+id),
    ]);
    if(!verifySession(session,a,c.farmId,c.live)||session.status!=='complete'||session.payment_status!=='paid'||
       session.subscription!==a.subscriptionId||!verifyCustomer(customer,a,c.farmId,c.live))
      throw Error('QR_CARD_PORTAL_REVIEW');
    verifySubscription(sub,a,c.farmId,a.subscriptionId,now,c.live);
    if(!['active','past_due','unpaid'].includes(String(sub.status)))throw Error('QR_CARD_PORTAL_REVIEW');
    // A portal can expose the whole customer's subscription history.
    const rows=list.data;
    if(list.object!=='list'||list.has_more!==false||!Array.isArray(rows)||rows.length!==1)
      throw Error('QR_CARD_PORTAL_REVIEW');
    const listed=record(rows[0]);
    if(!listed||listed.id!==a.subscriptionId||listed.customer!==a.customerId||
       listed.livemode!==c.live||!matchesMetadata(listed.metadata,a,c.farmId,c.live))
      throw Error('QR_CARD_PORTAL_REVIEW');
    const f=record(config.features),cancel=record(f?.subscription_cancel);
    if(config.id!==id||config.active!==true||config.livemode!==c.live||config.is_default!==false||
       record(config.metadata)?.farmpro_product!=='qr_management'||
       record(config.login_page)?.enabled!==false||
       cancel?.enabled!==true||cancel.mode!=='at_period_end'||cancel.proration_behavior!=='none'||
       record(f?.subscription_pause)?.enabled===true||
       record(f?.subscription_update)?.enabled!==false||record(f?.customer_update)?.enabled!==false||
       record(f?.payment_method_update)?.enabled!==true||record(f?.invoice_history)?.enabled!==true)
      throw Error('QR_CARD_PORTAL_DISABLED');
    const result=await api(c,'billing_portal/sessions',new URLSearchParams({
      customer:a.customerId,configuration:id,return_url:c.origin+'/qr-contract?portal=returned',locale:'ja',
    }));
    if(result.customer!==a.customerId||result.configuration!==id||result.livemode!==c.live||
       !isStripePortalUrl(result.url))throw Error('QR_CARD_PORTAL_REVIEW');
    // Creating a portal session never changes the local ledger. Stripe
    // confirmation and verified webhook processing govern entitlement.
    return {url:result.url,testMode:!c.live,cancellationMode:'at_period_end' as const};
  });
}
const recognized=new Set(['checkout.session.completed','checkout.session.expired',
  'customer.subscription.created','customer.subscription.updated','customer.subscription.deleted',
  'invoice.paid','invoice.payment_failed']);
export function isQrMarkedStripeObject(v:unknown){
  const obj=record(v);
  return record(obj?.metadata)?.farmpro_product==='qr_management'||
    record(record(obj?.subscription_details)?.metadata)?.farmpro_product==='qr_management'||
    record(record(record(obj?.parent)?.subscription_details)?.metadata)?.farmpro_product==='qr_management';
}
function eventTarget(input:unknown,c:Config){
  const e=record(input),obj=record(record(e?.data)?.object);
  if(!e||!obj||typeof e.type!=='string'||!recognized.has(e.type))return null;
  const invoice=e.type.startsWith('invoice.');
  const details=record(obj.subscription_details)||record(record(obj.parent)?.subscription_details);
  const m=record(invoice?details?.metadata:obj.metadata);
  if(m?.farmpro_product!=='qr_management')return null;
  if(e.livemode!==c.live||obj.livemode!==c.live||!matches(e.id,/^evt_[A-Za-z0-9]+$/)||
    m.farmpro_product_version!=='1'||m.farm_id!==c.farmId||m.billing_period!=='monthly'||
    !matches(m.user_id,UUID)||!matches(m[attemptField(c.live)],UUID)||!matches(obj.customer,CUSTOMER))
    throw Error('QR_CARD_EVENT_MISMATCH');
  const checkout=e.type.startsWith('checkout.session.');
  const id=checkout?obj.id:invoice?(obj.subscription||details?.subscription):obj.id;
  if(checkout?!matches(id,sessionPattern(c.live)):!matches(id,SUB))throw Error('QR_CARD_EVENT_MISMATCH');
  return {eventId:e.id,type:e.type,attemptId:m[attemptField(c.live)] as string,userId:m.user_id,customerId:obj.customer,
    sessionId:checkout?id as string:null,subId:checkout?null:id as string};
}
export async function processQrCardTestEvent(input:unknown,now=Math.floor(Date.now()/1000),
  lookup=findActiveUserById):Promise<'ignored'|'pending'|'applied'|'duplicate'>{
  const c=qrCardTestConfig();if(!c)throw Error('QR_CARD_TEST_DISABLED');
  return processQrCardEventCore(c,input,now,lookup);
}
export async function processQrCardLiveEvent(input:unknown,now=Math.floor(Date.now()/1000),lookup=findActiveUserById){
  const c=eventConfig(input,true);
  if(!c){
    const obj=record(record(record(input)?.data)?.object);
    if(!isQrMarkedStripeObject(obj))return 'ignored' as const;
    throw Error('QR_CARD_LIVE_DISABLED');
  }
  return withFarmRequest(c.farmId,()=>processQrCardEventCore(c,input,now,lookup));
}
export async function processQrCardEventCore(c:Config,input:unknown,now:number,lookup=findActiveUserById){
  const event=eventTarget(input,c);if(!event)return 'ignored';
  return inFarmQueue(c.farmId,()=>runWithFarm(c.farmId,async()=>{
    const raw=await readQrLedger();
    if(!validLedger(raw,c.farmId,c.live))throw Error('QR_CARD_CHECKOUT_REVIEW');
    const a=latest(raw);
    // Stale notifications for a confirmed terminal attempt must not touch the
    // newer entitlement (including a delayed paid event for the old contract).
    const archived=raw.attempts.find(old=>old.id===event.attemptId&&
      (old.stage==='expired'||old.stage==='closed')&&old.customerId===event.customerId&&
      old.userId===event.userId&&(!event.sessionId||event.sessionId===old.sessionId)&&
      (!event.subId||event.subId===old.subscriptionId));
    if(archived&&(a.id!==event.attemptId||a.stage==='closed'))return 'ignored';
    if(a.id!==event.attemptId||a.stage==='closed')throw Error('QR_CARD_EVENT_MISMATCH');
    if(a.userId!==event.userId||a.customerId!==event.customerId||a.priceId!==c.priceId||
       (event.sessionId&&event.sessionId!==a.sessionId)||(a.subscriptionId&&event.subId&&a.subscriptionId!==event.subId))
      throw Error('QR_CARD_EVENT_MISMATCH');
    if(!a.sessionId)throw Error('QR_CARD_CHECKOUT_REVIEW');
    const session=await api(c,'checkout/sessions/'+a.sessionId);
    if(!verifySession(session,a,c.farmId,c.live))throw Error('QR_CARD_CHECKOUT_REVIEW');
    if(session.status==='expired'&&session.payment_status==='unpaid'&&session.subscription==null&&
        !a.subscriptionId&&a.checkoutExpiresAt<=now){
      if(a.stage==='expired')return 'duplicate';
      a.stage='expired';await save(raw);return 'applied';
    }
    if(session.status!=='complete'||session.payment_status!=='paid'||!matches(session.subscription,SUB)){
      if(a.stage==='open'&&!a.subscriptionId&&event.type!=='checkout.session.completed')return 'pending';
      throw Error('QR_CARD_CHECKOUT_REVIEW');
    }
    if(a.stage==='expired')throw Error('QR_CARD_CHECKOUT_REVIEW');
    const subId=session.subscription;
    if((a.subscriptionId&&a.subscriptionId!==subId)||(event.subId&&event.subId!==subId))
      throw Error('QR_CARD_SUBSCRIPTION_MISMATCH');
    const customer=await api(c,'customers/'+a.customerId);
    if(!verifyCustomer(customer,a,c.farmId,c.live))throw Error('QR_CARD_SUBSCRIPTION_MISMATCH');
    const sub=await api(c,'subscriptions/'+subId+'?expand%5B%5D=latest_invoice');
    const verified=verifySubscription(sub,a,c.farmId,subId,now,c.live);
    // If the owner downgraded, removed the account or changed farms, deny
    // access. A later verified snapshot can restore access to an eligible owner.
    const actor=await lookup(a.userId);
    if(c.live&&actor?.id===a.userId&&actor.farmId===c.farmId&&actor.plan==='free'&&!a.stopRenewal){
      a.stopRenewal=true;await save(raw);
    }
    const next=eligible(actor||undefined,c)&&actor!.id===a.userId?verified:
      {...verified,stage:'inactive' as const,paidThrough:null};
    if(a.subscriptionId===subId&&a.stage===next.stage&&a.paidThrough===next.paidThrough&&
       a.cancelAtPeriodEnd===next.cancelAtPeriodEnd)return 'duplicate';
    Object.assign(a,next,{subscriptionId:subId,lastEventId:event.eventId});
    await save(raw);return 'applied';
  }));
}
/** Test entitlements cannot become general/public paid entitlements. */
export async function hasQrCardTestAccess(actor:AuthUser,env=process.env,now=Date.now()){
  const c=qrCardTestConfig(env);
  if(!c)return false;
  return hasQrCardAccessCore(c,actor,now);
}
export async function hasQrCardLiveAccess(actor:AuthUser,env=process.env,now=Date.now()){
  const c=actorConfig(actor,true,env);
  if(!c||env.FARMPRO_QR_ADDON_ACCESS_ENABLED!=='true')return false;
  return hasQrCardAccessCore(c,actor,now);
}
export async function hasQrCardAccessCore(c:Config,actor:AuthUser,now:number){
  if(!eligible(actor,c)||currentFarmId()!==c.farmId)return false;
  try{
    const raw=await readQrLedger();
    if(!validLedger(raw,c.farmId,c.live))return false;
    const a=latest(raw);
    return a.userId===actor.id&&a.priceId===c.priceId&&a.origin===c.origin&&
      a.stage==='active'&&int(a.paidThrough)&&a.paidThrough*1000>now;
  }catch{return false;}
}
export function verifyQrTestSignature(raw:Buffer,header:string,secret:string,now=Math.floor(Date.now()/1000)){
  if(!raw.length||!header||!matches(secret,/^whsec_[A-Za-z0-9_]+$/))return false;
  const parts=header.split(',').map(s=>s.trim());
  const timestamps=parts.filter(s=>s.startsWith('t='));
  if(timestamps.length!==1||!/^t=[0-9]+$/.test(timestamps[0]))return false;
  const t=Number(timestamps[0].slice(2));
  if(!int(t)||Math.abs(now-t)>300)return false;
  const expected=crypto.createHmac('sha256',secret).update(String(t)+'.').update(raw).digest();
  return parts.filter(p=>/^v1=[0-9a-fA-F]{64}$/.test(p))
    .some(p=>crypto.timingSafeEqual(Buffer.from(p.slice(3),'hex'),expected));
}

/** Minimal presentation-only status. No Stripe API calls, identifiers or writes. */
export function qrCardTestContractView(actor:AuthUser,raw:unknown,env=process.env,now=Date.now()){
  const c=qrCardTestConfig(env);
  if(!c)return null;
  return qrCardContractViewCore(c,actor,raw,env,now);
}
export function qrCardLiveContractView(actor:AuthUser,raw:unknown,env=process.env,now=Date.now()){
  const c=actorConfig(actor,true,env);
  if(!c||env.FARMPRO_QR_ADDON_ACCESS_ENABLED!=='true')return null;
  return qrCardContractViewCore(c,actor,raw,env,now);
}
function qrCardContractViewCore(c:Config,actor:AuthUser,raw:unknown,env:NodeJS.ProcessEnv,now:number){
  if(!eligible(actor,c)||currentFarmId()!==c.farmId)return null;
  if(raw===undefined)return {status:'none' as const,canRequest:!c.live||liveCheckoutEnabled(env),canManage:false,expiresAt:null,endsAtPeriodEnd:false};
  if(!validLedger(raw,c.farmId,c.live))return null;
  const a=latest(raw);
  if(a.userId!==actor.id||a.priceId!==c.priceId||a.origin!==c.origin)return null;
  const active=a.stage==='active'&&int(a.paidThrough)&&a.paidThrough*1000>now;
  return {
    status:active?'active' as const:
      a.stage==='reserved'||a.stage==='open'?'checkout_pending' as const:
      a.stage==='expired'||a.stage==='closed'?'ended' as const:'review' as const,
    // Inactive does not prove cancellation. The POST still re-verifies terminal
    // status and outstanding invoices before it can create any new charge.
    canRequest:a.stage!=='active'&&(!c.live||liveCheckoutEnabled(env)),
    canManage:!a.stopRenewal&&!!qrPortalId(env,c.live)&&['active','inactive'].includes(a.stage),
    expiresAt:active?new Date(a.paidThrough!*1000).toISOString():null,
    endsAtPeriodEnd:active&&a.cancelAtPeriodEnd===true,
  };
}

/** On a confirmed Free plan, persist intent, then verify the QR-only subscription
 * and stop its next renewal. Repeated attempts (including after restart) cannot
 * resume a canceled subscription. Never cancel a base-plan subscription. */
export async function reconcileQrCardRenewalCore(c:Config,now:number,lookup:(id:string)=>Promise<AuthUser|null>){
  if(!c.live||currentFarmId()!==c.farmId)throw Error('QR_CARD_RENEWAL_REVIEW');
  return inFarmQueue(c.farmId,async()=>{
    const raw=await readQrLedger();
    if(!validLedger(raw,c.farmId,true))return;
    const a=latest(raw);
    if(a.stage==='closed'||a.stage==='expired')return;
    const owner=await lookup(a.userId);
    if(!a.stopRenewal&&!(owner?.id===a.userId&&owner.farmId===c.farmId&&owner.role==='owner'&&owner.plan==='free'))return;
    if(a.priceId!==c.priceId||a.origin!==c.origin)throw Error('QR_CARD_RENEWAL_REVIEW');
    if(!a.stopRenewal){a.stopRenewal=true;await save(raw);}
    // Reserved attempts have never returned a Checkout link. Do not create
    // a new session while Free. Keep an uncertain reservation for manual review.
    if(!a.sessionId||!a.customerId)throw Error('QR_CARD_RENEWAL_REVIEW');
    let session=await api(c,'checkout/sessions/'+a.sessionId);
    if(!verifySession(session,a,c.farmId,true))throw Error('QR_CARD_RENEWAL_REVIEW');
    const customer=await api(c,'customers/'+a.customerId);
    if(!verifyCustomer(customer,a,c.farmId,true))throw Error('QR_CARD_RENEWAL_REVIEW');
    if(session.status==='open'&&!a.subscriptionId){
      session=await api(c,'checkout/sessions/'+a.sessionId+'/expire',new URLSearchParams(),
        'farmpro-qr-live-'+a.id+'-expire-on-free');
      if(!verifySession(session,a,c.farmId,true))throw Error('QR_CARD_RENEWAL_REVIEW');
    }
    if(session.status==='expired'&&session.payment_status==='unpaid'&&session.subscription==null&&!a.subscriptionId){
      if(now>=a.checkoutExpiresAt){a.stage='expired';await save(raw);}
      return;
    }
    if(session.status!=='complete'||session.payment_status!=='paid'||!matches(session.subscription,SUB)||
      (a.subscriptionId&&a.subscriptionId!==session.subscription))throw Error('QR_CARD_RENEWAL_REVIEW');
    const subId=session.subscription;
    const route='subscriptions/'+subId+'?expand%5B%5D=latest_invoice';
    let sub=await api(c,route);
    verifySubscription(sub,a,c.farmId,subId,now,true);
    if(sub.status!=='canceled'&&sub.status!=='incomplete_expired'&&!sub.cancel_at_period_end){
      // Only the verified QR subscription. No proration/additional invoice.
      // Re-read the provider response instead of trusting a local success flag.
      sub=await api(c,'subscriptions/'+subId,new URLSearchParams({
        cancel_at_period_end:'true',proration_behavior:'none','expand[0]':'latest_invoice'
      }));
      verifySubscription(sub,a,c.farmId,subId,now,true);
      if(sub.cancel_at_period_end!==true&&sub.status!=='canceled')throw Error('QR_CARD_RENEWAL_REVIEW');
    }
    // Keep authoritative event identity intact; this reconciler only updates
    // already-bound subscriptions. Checkout completion webhook binds new ones.
    if(a.subscriptionId===subId&&a.lastEventId){
      const next=verifySubscription(sub,a,c.farmId,subId,now,true);
      const eligibleNow=eligible(owner||undefined,c);
      Object.assign(a,eligibleNow?next:{...next,stage:'inactive',paidThrough:null});
      await save(raw);
    }
  });
}
async function strictRenewalOwner(id:string):Promise<AuthUser|null>{
  const users=await strictRead(runtimeRoot(),'users.json');
  if(!Array.isArray(users))throw Error('QR_CARD_RENEWAL_REVIEW');
  const rows=users.filter(row=>row?.id===id);
  if(rows.length!==1)return null;
  const user=rows[0];
  if(!['free','standard','pro',undefined].includes(user.plan))throw Error('QR_CARD_RENEWAL_REVIEW');
  return {...user,plan:user.plan??'free'};
}
export async function reconcileQrCardFreePlan(farmId:string){
  const c=qrCardLiveConfig(farmId);if(!c)return;
  try{await withFarmRequest(farmId,()=>runWithFarm(farmId,()=>reconcileQrCardRenewalCore(c,Math.floor(Date.now()/1000),strictRenewalOwner)));}
  catch{console.error('FarmPro QR: renewal stop requires review; retry scheduled');}
}
let reconciling=false;
/** Scan persisted farm ledgers rather than relying on a user's next login.
 * Failures are retried by the existing server on its next tick. */
export async function reconcileQrCardRenewals(){
  if(!qrCardLiveConfig('renewal-check')||reconciling)return;
  reconciling=true;
  try{
    const dirs=await fs.readdir(path.join(runtimeRoot(),'farms'),{withFileTypes:true});
    for(const dir of dirs){
      if(!dir.isDirectory()||!safeId(dir.name))continue;
      await reconcileQrCardFreePlan(dir.name);
    }
  }catch{console.error('FarmPro QR: renewal reconciliation unavailable; retry scheduled');}
  finally{reconciling=false;}
}
/** Withdrawal holds the lifecycle lock, so never writes here. A live card
 * ledger must be terminal with no unsettled invoices before deletion. */
export async function qrCardWithdrawalSafe(raw:unknown,farmId:string,userId:string,now=Math.floor(Date.now()/1000)){
  if(!validLedger(raw,farmId,true))return false;
  const a=latest(raw);
  if(a.userId!==userId)return false;
  if(a.stage==='expired')return true;
  if(a.stage!=='closed'&&a.stage!=='inactive')return false;
  const c=qrCardLiveConfig(farmId);
  if(!c||a.priceId!==c.priceId||a.origin!==c.origin)return false;
  try{await confirmClosedSubscription(c,a,now);return true;}catch{return false;}
}
