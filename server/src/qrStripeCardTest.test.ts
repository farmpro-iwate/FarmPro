import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';
import { once } from 'node:events';
import express from 'express';
import type { AuthUser } from './authStore';
import { runWithFarm } from './farmContext';
import { QR_CONTRACT_FILE } from './qrContractLedger';
import { applyForQrBank } from './qrBankTransferStore';
import { allowsQrManagement } from './qrManagementAccess';
import { createQrCardTestCheckout, createQrCardTestPortal, processQrCardTestEvent, qrCardTestConfig, verifyQrTestSignature, qrCardLiveConfig, liveCheckoutEnabled, createQrCardCheckoutCore, processQrCardEventCore, hasQrCardAccessCore, reconcileQrCardRenewalCore, createQrCardPortalCore } from './qrStripeCardTest';
import { getQrContractOverview } from './qrContractOverview';
import { stripePortalRouter } from './routes/stripePortal';
import { qrCardTestWebhook } from './routes/qrCardTest';
import { qrPenRouter } from './routes/qrPen';

const owner:AuthUser={id:'33333333-3333-4333-8333-333333333333',farmId:'qr-card-isolated',
 farmName:'試験農場',name:'試験代表者',email:'qr-test@example.invalid',role:'owner',active:true,plan:'standard'};
const secret='whsec_QrTestFixture';
const envKeys=['FARMPRO_DATA_DIR','FARMPRO_QR_STRIPE_TEST_ENABLED','FARMPRO_QR_STRIPE_TEST_FARM_ID','FARMPRO_QR_STRIPE_TEST_KEY',
 'FARMPRO_QR_STRIPE_TEST_PORTAL_CONFIGURATION_ID','FARMPRO_QR_STRIPE_TEST_WEBHOOK_SECRET','FARMPRO_QR_STRIPE_TEST_PRICE_ID','FARMPRO_QR_STRIPE_TEST_RETURN_ORIGIN',
 'FARMPRO_QR_ADDON_ACCESS_ENABLED','FARMPRO_QR_PILOT_FARM_ID','FARMPRO_QR_PILOT_UNTIL'];
let liveMode=false,failStop=false;
let saved:Record<string,string|undefined>,root:string,now:number;
const realFetch=globalThis.fetch;
let calls:{route:string;method:string;key:string|null;form:URLSearchParams}[];
let customers:Record<string,Record<string,any>>,sessions:Record<string,Record<string,any>>,subscriptions:Record<string,Record<string,any>>;
let idem:Map<string,Record<string,any>>,loseSession:boolean,priceAmount:number;
let outstandingInvoiceStatus:string|null,invoiceLookupFails:boolean;
let portalConfig:Record<string,any>,portalUrl:string;
const portalId='bpc_QrTestFixture';
const portal=()=>within(()=>createQrCardTestPortal(owner,now));
const price=()=>({id:'price_QrMonthlyFixture',livemode:liveMode,active:true,currency:'jpy',unit_amount:priceAmount,
  type:'recurring',billing_scheme:'per_unit',tax_behavior:'inclusive',recurring:{interval:'month',interval_count:1}});
const ledgerPath=()=>path.join(root,'farms',owner.farmId,QR_CONTRACT_FILE);
const within=<T>(fn:()=>T)=>runWithFarm(owner.farmId,fn);
const ok=(obj:unknown)=>new Response(JSON.stringify(obj),{status:200,headers:{'content-type':'application/json'}});
function metadata(form:URLSearchParams,prefix='metadata'){
 const m:Record<string,string>={};
 for(const [key,value] of form){if(key.startsWith(prefix+'[')&&key.endsWith(']'))m[key.slice(prefix.length+1,-1)]=value;}
 return m;
}
function latestSession(){const rows=Object.values(sessions);return rows[rows.length-1]!;}
function latestAttempt(){return fs.readFile(ledgerPath(),'utf8').then(raw=>((rows:any[])=>rows[rows.length-1])(JSON.parse(raw).attempts));}
const access=(actor=owner,ms=now*1000)=>runWithFarm(actor.farmId,()=>allowsQrManagement(actor,process.env,ms));
const checkout=()=>within(()=>createQrCardTestCheckout(owner,now));
const fakeFetch:typeof fetch=async(input,init)=>{
 const u=new URL(String(input));assert.equal(u.origin,'https://api.stripe.com');
 const h=new Headers(init?.headers);assert.equal(h.get('Authorization'),liveMode?'Bearer rk_live_QrFixture':'Bearer sk_test_QrFixture');
 assert.equal(h.get('Stripe-Version'),'2024-06-20');assert.equal(init?.redirect,'error');
 const route=u.pathname.slice('/v1/'.length);
 const method=init?.method||'GET';const key=h.get('Idempotency-Key');
 const form=new URLSearchParams(init?.body instanceof URLSearchParams?init.body.toString():'');
 calls.push({route,method,key,form});
 if(route==='prices/price_QrMonthlyFixture')return ok(price());
 if(method==='POST'&&key&&idem.has(key))return ok(idem.get(key));
 if(route==='customers'&&method==='POST'){
  assert(key&&key.endsWith('-customer'));const id='cus_QrFixture'+(Object.keys(customers).length+1);
  const data={id,livemode:liveMode,metadata:metadata(form)};customers[id]=data;idem.set(key,data);return ok(data);
 }
 if(route==='checkout/sessions'&&method==='POST'){
  assert(key&&key.endsWith('-checkout'));
  assert.equal(form.get('mode'),'subscription');assert.equal(form.get('payment_method_types[0]'),'card');
  assert.equal(form.get('line_items[0][quantity]'),'1');assert.equal(form.get('line_items[0][price]'),price().id);
  assert.equal(form.get('automatic_tax[enabled]'),'false');assert.equal(form.get('allow_promotion_codes'),'false');
  assert.equal(form.get('success_url'),liveMode?'https://app.farmpro-app.jp/qr-contract?checkout=returned':'https://isolated.example.invalid/settings?qrCardTest=returned');
  const m=metadata(form);assert.deepEqual(metadata(form,'subscription_data[metadata]'),m);
  assert.deepEqual(customers[form.get('customer')!].metadata,m);
  const id=(liveMode?'cs_live_QrFixture':'cs_test_QrFixture')+(Object.keys(sessions).length+1);
  const data={id,livemode:liveMode,mode:'subscription',customer:form.get('customer'),client_reference_id:form.get('client_reference_id'),
    currency:'jpy',amount_total:880,expires_at:Number(form.get('expires_at')),payment_method_types:['card'],
    metadata:m,status:'open',payment_status:'unpaid',subscription:null,url:'https://checkout.stripe.com/c/pay/'+id};
  sessions[id]=data;idem.set(key,data);
  if(loseSession){loseSession=false;throw new Error('simulated lost response');}
  return ok(data);
 }
 if(route.startsWith('checkout/sessions/')&&method==='GET')return ok(sessions[route.split('/')[2]]);
 if(route.startsWith('customers/'))return ok(customers[route.split('/')[1]]);
 if(route.startsWith('subscriptions/')&&method==='POST'){
  assert(liveMode);assert.equal(form.get('cancel_at_period_end'),'true');assert.equal(form.get('proration_behavior'),'none');
  if(failStop)return new Response('',{status:503});
  const sub=subscriptions[route.split('/')[1]];sub.cancel_at_period_end=true;return ok(sub);
 }
 if(route.endsWith('/expire')&&method==='POST'){
  assert(liveMode);const session=sessions[route.split('/')[2]];session.status='expired';session.url=null;return ok(session);
 }
 if(route.startsWith('subscriptions/')){assert.equal(u.searchParams.get('expand[]'),'latest_invoice');return ok(subscriptions[route.split('/')[1]]);}
 if(route==='subscriptions'){
  assert.equal(u.searchParams.get('status'),'all');assert.equal(u.searchParams.get('limit'),'100');
  return ok({object:'list',has_more:false,data:Object.values(subscriptions).filter(x=>x.customer===u.searchParams.get('customer'))});
 }
 if(route==='billing_portal/configurations/'+portalId)return ok(portalConfig);
 if(route==='billing_portal/sessions'&&method==='POST'){
  assert.equal(form.get('configuration'),portalId);
  assert.equal(form.get('return_url'),liveMode?'https://app.farmpro-app.jp/qr-contract?portal=returned':'https://isolated.example.invalid/qr-contract?portal=returned');
  assert.equal(form.get('locale'),'ja');assert.equal(form.get('customer'),latestSession().customer);
  return ok({customer:form.get('customer'),configuration:portalId,livemode:liveMode,url:portalUrl});
 }
 if(route==='invoices'){
  assert(subscriptions[u.searchParams.get('subscription')!]);assert.equal(u.searchParams.get('limit'),'1');
  const status=u.searchParams.get('status');assert(['draft','open','uncollectible'].includes(status!));
  if(invoiceLookupFails)return new Response('',{status:503});
  return ok({object:'list',has_more:false,data:status===outstandingInvoiceStatus?[{id:'in_Unsettled'}]:[]});
 }
 throw Error('unexpected Stripe route: '+route);
};
function complete(s=latestSession()){
 const subId='sub_QrFixture'+(Object.keys(subscriptions).length+1);
 Object.assign(s,{status:'complete',payment_status:'paid',subscription:subId,url:null});
 const sub={id:subId,customer:s.customer,livemode:liveMode,currency:'jpy',collection_method:'charge_automatically',
  metadata:s.metadata,cancel_at_period_end:false,status:'active',items:{has_more:false,data:[{quantity:1,price:price()}]},
  latest_invoice:{livemode:liveMode,customer:s.customer,subscription:subId,currency:'jpy',status:'paid',paid:true,
    amount_paid:880,amount_due:880,amount_remaining:0},current_period_end:now+30*86400};
 subscriptions[subId]=sub;return sub;
}
const event=(type:string,obj:Record<string,any>,id='evt_QrFixture')=>({id,type,livemode:liveMode,created:now,data:{object:obj}});
const dispatch=(e:unknown,at=now)=>processQrCardTestEvent(e,at,async()=>owner);
const signature=(raw:Buffer,t=now)=>'t='+t+',v1='+crypto.createHmac('sha256',secret).update(String(t)+'.').update(raw).digest('hex');
beforeEach(async()=>{
 liveMode=false;failStop=false;
 root=await fs.mkdtemp(path.join(os.tmpdir(),'qr-card-test-'));
 saved=Object.fromEntries(envKeys.map(k=>[k,process.env[k]]));now=Math.floor(Date.now()/1000);
 Object.assign(process.env,{FARMPRO_DATA_DIR:root,FARMPRO_QR_STRIPE_TEST_ENABLED:'true',FARMPRO_QR_STRIPE_TEST_FARM_ID:owner.farmId,
  FARMPRO_QR_STRIPE_TEST_KEY:'sk_test_QrFixture',FARMPRO_QR_STRIPE_TEST_WEBHOOK_SECRET:secret,
  FARMPRO_QR_STRIPE_TEST_PRICE_ID:'price_QrMonthlyFixture',FARMPRO_QR_STRIPE_TEST_RETURN_ORIGIN:'https://isolated.example.invalid'});
 for(const key of ['FARMPRO_QR_ADDON_ACCESS_ENABLED','FARMPRO_QR_PILOT_FARM_ID','FARMPRO_QR_PILOT_UNTIL'])delete process.env[key];
 calls=[];customers={};sessions={};subscriptions={};idem=new Map();loseSession=false;priceAmount=880;
 outstandingInvoiceStatus=null;invoiceLookupFails=false;
 delete process.env.FARMPRO_QR_STRIPE_TEST_PORTAL_CONFIGURATION_ID;
 portalConfig={id:portalId,active:true,livemode:liveMode,is_default:false,metadata:{farmpro_product:'qr_management'},login_page:{enabled:false},
   features:{subscription_cancel:{enabled:true,mode:'at_period_end',proration_behavior:'none'},subscription_update:{enabled:false},
   customer_update:{enabled:false},payment_method_update:{enabled:true},invoice_history:{enabled:true}}};
 portalUrl='https://billing.stripe.com/p/session/test_fixture';
 globalThis.fetch=fakeFetch;
});
afterEach(async()=>{
 globalThis.fetch=realFetch;
 for(const k of envKeys){if(saved[k]===undefined)delete process.env[k];else process.env[k]=saved[k];}
 await fs.rm(root,{recursive:true,force:true});
});
test('only isolated test configuration, exact monthly price and eligible farm can start checkout',async()=>{
 process.env.FARMPRO_QR_STRIPE_TEST_KEY='sk_live_Forbidden';
 assert.equal(qrCardTestConfig(),null);await assert.rejects(checkout(),/TEST_DISABLED/);assert.equal(calls.length,0);
 process.env.FARMPRO_QR_STRIPE_TEST_KEY='sk_test_QrFixture';
 process.env.FARMPRO_QR_STRIPE_TEST_RETURN_ORIGIN='https://app.farmpro-app.jp';
 assert.equal(qrCardTestConfig(),null);
 process.env.FARMPRO_QR_STRIPE_TEST_RETURN_ORIGIN='https://isolated.example.invalid';
 for(const a of [{...owner,plan:'free' as const},{...owner,role:'member' as const},{...owner,farmId:'other'}])
  await assert.rejects(within(()=>createQrCardTestCheckout(a,now)),/OWNER_REQUIRED/);
 assert.equal(calls.length,0);
 priceAmount=881;await assert.rejects(checkout(),/PRICE_MISMATCH/);
 await assert.rejects(fs.stat(ledgerPath()),{code:'ENOENT'});
});
test('reservation persists before calls; retries and parallel clicks reuse same customer/session; no access before payment',async()=>{
 loseSession=true;await assert.rejects(checkout(),/simulated lost response/);
 let a=await latestAttempt();assert.equal(a.stage,'reserved');assert(a.customerId);assert.equal(a.sessionId,undefined);
 assert.equal(await access(),false);
 const [x,y]=await Promise.all([checkout(),checkout()]);assert.equal(x.url,y.url);assert.equal(x.amountJpy,880);assert.equal(x.testMode,true);
 assert.equal(Object.keys(customers).length,1);assert.equal(Object.keys(sessions).length,1);
 assert.equal(new Set(calls.filter(c=>c.route==='checkout/sessions'&&c.method==='POST').map(c=>c.key)).size,1);
 a=await latestAttempt();assert.equal(a.stage,'open');
 await assert.rejects(within(()=>applyForQrBank(owner,new Date(now*1000))),/REVIEW_REQUIRED/);
 assert.equal(await access(),false);
});
test('only Stripe-confirmed expired checkout can be replaced; completed or unknown checkout cannot be duplicated',async()=>{
 await checkout();const s=latestSession();
 now=s.expires_at;await assert.rejects(checkout(),/CHECKOUT_REVIEW/);
 s.status='expired';const next=await checkout();assert.equal(next.testMode,true);
 assert.equal(Object.keys(sessions).length,2);
 const raw=JSON.parse(await fs.readFile(ledgerPath(),'utf8'));assert.equal(raw.attempts[0].stage,'expired');
 const completed=latestSession();complete(completed);
 await assert.rejects(checkout(),/CHECKOUT_REVIEW/);
 assert.equal(Object.keys(sessions).length,2);
});
test('signed-notification processing verifies provider session, customer, price and paid latest invoice; duplicate/late events use current state',async()=>{
 await checkout();const s=latestSession();const sub=complete(s);
 const e=event('checkout.session.completed',s);
 const original=await fs.readFile(ledgerPath(),'utf8');
 sub.items.data[0].price.unit_amount=1;await assert.rejects(dispatch(e),/SUBSCRIPTION_MISMATCH/);
 assert.equal(await fs.readFile(ledgerPath(),'utf8'),original);assert.equal(await access(),false);
 sub.items.data[0].price=price();
 assert.equal(await dispatch({...e,data:{object:{...s,customer:'cus_Wrong'}}}).catch(()=> 'rejected'),'rejected');
 assert.equal(await dispatch(e),'applied');assert.equal(await access(),true);
 const activated=await fs.readFile(ledgerPath(),'utf8');
 assert.equal(await dispatch(e),'duplicate');assert.equal(await fs.readFile(ledgerPath(),'utf8'),activated);
 assert.equal(await access({...owner,plan:'free'}),false);assert.equal(await access({...owner,id:'wrong'}),false);
 process.env.FARMPRO_QR_ADDON_ACCESS_ENABLED='true';delete process.env.FARMPRO_QR_STRIPE_TEST_ENABLED;
 assert.equal(await access(),false);process.env.FARMPRO_QR_STRIPE_TEST_ENABLED='true';
 assert.equal(await access(owner,sub.current_period_end*1000),false);
 // Renewal event, then cancellation scheduled, then payment failure.
 now+=29*86400;sub.current_period_end=now+30*86400;sub.cancel_at_period_end=true;
 const invoice={...sub.latest_invoice,subscription_details:{metadata:s.metadata}};
 assert.equal(await dispatch(event('invoice.paid',invoice,'evt_QrRenewal')),'applied');assert.equal(await access(),true);
 assert.equal((await latestAttempt()).cancelAtPeriodEnd,true);
 sub.status='past_due';sub.latest_invoice={...sub.latest_invoice,paid:false,status:'open',amount_paid:0};
 assert.equal(await dispatch(event('invoice.payment_failed',{...invoice},'evt_QrFailed')),'applied');
 assert.equal(await access(),false);
 // A delayed completion cannot activate an unpaid subscription.
 assert.equal(await dispatch(e),'duplicate');assert.equal(await access(),false);
 sub.status='canceled';assert.equal(await dispatch(event('customer.subscription.deleted',sub,'evt_QrCancel')),'duplicate');
 assert.equal(await access(),false);await assert.rejects(checkout(),/CHECKOUT_REVIEW/);
});
test('settled cancellation permits one new checkout; prior events cannot change its access',async()=>{
 await checkout();const previous=latestSession();const sub=complete(previous);
 const completeEvent=event('checkout.session.completed',previous,'evt_FirstPaid');
 await dispatch(completeEvent);assert.equal(await access(),true);
 sub.cancel_at_period_end=true;await dispatch(event('customer.subscription.updated',sub,'evt_Scheduled'));
 await assert.rejects(checkout(),/ALREADY_EXISTS/);
 sub.status='past_due';await dispatch(event('customer.subscription.updated',sub,'evt_Failed'));
 await assert.rejects(checkout(),/ALREADY_EXISTS/);assert.equal(await access(),false);
 sub.status='canceled';await dispatch(event('customer.subscription.deleted',sub,'evt_Closed'));
 const before=await fs.readFile(ledgerPath(),'utf8');
 // All unsettled states and unavailable Stripe data are fail-closed, even
 // when the most recent invoice is paid.
 for(const status of ['draft','open','uncollectible']){
  outstandingInvoiceStatus=status;await assert.rejects(checkout(),/CHECKOUT_REVIEW/);
  assert.equal(await fs.readFile(ledgerPath(),'utf8'),before);
 }
 outstandingInvoiceStatus=null;invoiceLookupFails=true;
 await assert.rejects(checkout(),/STRIPE_UNAVAILABLE/);
 assert.equal(await fs.readFile(ledgerPath(),'utf8'),before);invoiceLookupFails=false;
 const correctCustomer=sub.customer;sub.customer='cus_Wrong';
 await assert.rejects(checkout(),/SUBSCRIPTION_MISMATCH/);sub.customer=correctCustomer;
 assert.equal(Object.keys(sessions).length,1);
 // The previous checkout need not wait for its old two-hour expiry once the
 // provider has confirmed a final, settled cancellation.
 const [x,y]=await Promise.all([checkout(),checkout()]);assert.equal(x.url,y.url);
 assert.equal(Object.keys(sessions).length,2);assert.equal(Object.keys(customers).length,2);
 const raw=JSON.parse(await fs.readFile(ledgerPath(),'utf8'));
 assert.equal(raw.attempts[0].stage,'closed');assert.equal(raw.attempts[0].closedAt,now);
 assert.equal(raw.attempts[0].subscriptionId,sub.id);assert.equal(raw.attempts[1].stage,'open');
 assert.equal(await access(),false);
 assert.equal(await dispatch(completeEvent),'ignored');assert.equal(await access(),false);
 const next=latestSession();complete(next);await dispatch(event('checkout.session.completed',next,'evt_Repaid'));
 assert.equal(await access(),true);
 const activated=await fs.readFile(ledgerPath(),'utf8');
 assert.equal(await dispatch(event('customer.subscription.deleted',sub,'evt_OldCancel')),'ignored');
 assert.equal(await dispatch(completeEvent),'ignored');assert.equal(await fs.readFile(ledgerPath(),'utf8'),activated);
 assert.equal(await access(),true);await assert.rejects(checkout(),/ALREADY_EXISTS/);
});
test('closed marker survives a failed new price check; retries keep the old contract inert',async()=>{
 await checkout();const s=latestSession();const sub=complete(s);
 const e=event('checkout.session.completed',s,'evt_OldPaid');await dispatch(e);
 sub.status='canceled';await dispatch(event('customer.subscription.deleted',sub,'evt_Closed'));
 priceAmount=881;await assert.rejects(checkout(),/PRICE_MISMATCH/);
 assert.equal((await latestAttempt()).stage,'closed');assert.equal(await access(),false);
 assert.equal(await dispatch(e),'ignored');assert.equal(await access(),false);
 priceAmount=880;loseSession=true;await assert.rejects(checkout(),/lost response/);
 const x=await checkout();assert(x.url);assert.equal(Object.keys(sessions).length,2);
 assert.equal((await latestAttempt()).stage,'open');assert.equal(await access(),false);
});
test('bank application blocks Stripe checkout before network; signature binds exact raw bytes and timestamp',async()=>{
 await within(()=>applyForQrBank(owner,new Date(now*1000)));
 await assert.rejects(checkout(),/REVIEW_REQUIRED/);assert.equal(calls.length,0);
 const raw=Buffer.from('{"fixture":true}');
 assert.equal(verifyQrTestSignature(raw,signature(raw),secret,now),true);
 assert.equal(verifyQrTestSignature(Buffer.from('{"fixture":false}'),signature(raw),secret,now),false);
 assert.equal(verifyQrTestSignature(raw,signature(raw,now-301),secret,now),false);
});
test('HTTP checkout and dedicated raw webhook, invalid signatures never call Stripe or grant entitlement',async()=>{
 const users=JSON.stringify([{...owner,passwordHash:'fixture',passwordSalt:'fixture'}]);
 await fs.writeFile(path.join(root,'users.json'),users);
 await fs.writeFile(path.join(root,'stripeSubscriptions.json'),'[{"id":"base-sub"}]');
 await fs.writeFile(path.join(root,'bank-transfer-applications.json'),'[{"id":"base-bank"}]');
 const app=express();
 app.post('/api/stripe/qr-test-webhook',express.raw({type:'application/json'}),qrCardTestWebhook);
 app.use(express.json());
 app.use('/api/billing',(req,res,next)=>{if(req.header('X-Test-Actor')==='owner'){
   res.locals.authUser=owner;runWithFarm(owner.farmId,next);
 }else next();},stripePortalRouter);
 const server=app.listen(0,'127.0.0.1');await once(server,'listening');
 const addr=server.address();assert(addr&&typeof addr!=='string');
 const origin='http://127.0.0.1:'+addr.port;
 const post=(url:string,body:unknown,headers:Record<string,string>={})=>realFetch(origin+url,{
   method:'POST',headers:{'content-type':'application/json',...headers},body:JSON.stringify(body)});
 try{
  const p='/api/billing/qr-card/test-checkout';
  const overview='/api/billing/qr-contract';
  assert.equal((await realFetch(origin+overview)).status,401);
  const status=await realFetch(origin+overview,{headers:{'X-Test-Actor':'owner'}});
  assert.equal(status.status,200);assert.equal(status.headers.get('cache-control'),'no-store');
  assert.equal((await status.json()).status,'none');assert.equal(calls.length,0);
  assert.equal((await post(p,{confirmedAmountJpy:880,acceptTerms:true})).status,401);
  assert.equal((await post(p,{confirmedAmountJpy:1,acceptTerms:true},{'X-Test-Actor':'owner'})).status,400);
  const res=await post(p,{confirmedAmountJpy:880,acceptTerms:true},{'X-Test-Actor':'owner'});assert.equal(res.status,200);
  const response=await res.json();assert.equal(response.testMode,true);
  const s=latestSession();complete(s);const e=event('checkout.session.completed',s,'evt_HttpFixture');
  const before=calls.length;
  assert.equal((await post('/api/stripe/qr-test-webhook',e,{'stripe-signature':'t=1,v1=invalid'})).status,400);
  assert.equal(calls.length,before);assert.equal(await access(),false);
  const sig=signature(Buffer.from(JSON.stringify(e)),Math.floor(Date.now()/1000));
  const webhook=await post('/api/stripe/qr-test-webhook',e,{'stripe-signature':sig});
  assert.equal(webhook.status,200);assert.equal((await webhook.json()).outcome,'applied');
  assert.equal(await access(),true);
  const active=await realFetch(origin+overview,{headers:{'X-Test-Actor':'owner'}});
  assert.equal((await active.json()).access,true);
  const portalPath='/api/billing/qr-card/test-portal';
  assert.equal((await post(portalPath,{})).status,401);
  assert.equal((await post(portalPath,{customer:'cus_Wrong'},{'X-Test-Actor':'owner'})).status,400);
  assert.equal((await post(portalPath,{},{'X-Test-Actor':'owner'})).status,403);
  process.env.FARMPRO_QR_STRIPE_TEST_PORTAL_CONFIGURATION_ID=portalId;
  const managed=await post(portalPath,{},{'X-Test-Actor':'owner'});assert.equal(managed.status,200);
  assert.equal(managed.headers.get('cache-control'),'no-store');assert.equal((await managed.json()).testMode,true);
  assert.equal(await fs.readFile(path.join(root,'users.json'),'utf8'),users);
  assert.equal(await fs.readFile(path.join(root,'stripeSubscriptions.json'),'utf8'),'[{"id":"base-sub"}]');
  assert.equal(await fs.readFile(path.join(root,'bank-transfer-applications.json'),'utf8'),'[{"id":"base-bank"}]');
 }finally{server.closeAllConnections();await new Promise<void>(r=>server.close(()=>r()));}
});

test('contract overview is read-only, test-only, owner/farm scoped and tracks verified access',async()=>{
 const overview=()=>within(()=>getQrContractOverview(owner,process.env,now*1000));
 let status=await overview();
 assert.equal(status.visible,true);assert.equal(status.testMode,true);assert.equal(status.status,'none');
 assert.equal(status.canStartCard,true);assert.equal(status.canApplyBank,false);assert.equal(calls.length,0);
 await assert.rejects(fs.stat(ledgerPath()),{code:'ENOENT'});
 await checkout();status=await overview();assert.equal(status.status,'checkout_pending');assert.equal(status.access,false);
 const s=latestSession();const sub=complete(s);await dispatch(event('checkout.session.completed',s));
 const before=await fs.readFile(ledgerPath(),'utf8');const count=calls.length;
 status=await overview();assert.equal(status.status,'active');assert.equal(status.access,true);assert.equal(status.canStartCard,false);
 assert.equal(status.expiresAt,new Date(sub.current_period_end*1000).toISOString());
 assert.equal(calls.length,count);assert.equal(await fs.readFile(ledgerPath(),'utf8'),before);
 assert.equal((await within(()=>getQrContractOverview({...owner,plan:'free'}))).visible,false);
 assert.equal((await within(()=>getQrContractOverview({...owner,farmId:'other'}))).visible,false);
 delete process.env.FARMPRO_QR_STRIPE_TEST_ENABLED;process.env.FARMPRO_QR_ADDON_ACCESS_ENABLED='true';
 status=await overview();assert.equal(status.testMode,false);assert.equal(status.access,false);assert.equal(status.canApplyBank,false);
});

test('QR-only portal: explicit test configuration, isolated customer, no local mutation, recovery of failed card payments',async()=>{
 await assert.rejects(portal(),/PORTAL_DISABLED/);assert.equal(calls.length,0);
 process.env.FARMPRO_QR_STRIPE_TEST_PORTAL_CONFIGURATION_ID=portalId;
 await assert.rejects(portal(),/PORTAL_REVIEW/);assert.equal(calls.length,0);
 await checkout();const s=latestSession();const sub=complete(s);
 await dispatch(event('checkout.session.completed',s));
 const before=await fs.readFile(ledgerPath(),'utf8');
 const count=calls.length;
 await assert.rejects(within(()=>createQrCardTestPortal({...owner,role:'member'},now)),/OWNER_REQUIRED/);
 await assert.rejects(within(()=>createQrCardTestPortal({...owner,id:'44444444-4444-4444-8444-444444444444'},now)),/PORTAL_REVIEW/);
 assert.equal(calls.length,count);
 assert.equal((await within(()=>getQrContractOverview(owner,process.env,now*1000))).canManageCard,true);
 const result=await portal();assert.equal(result.url,portalUrl);assert.equal(result.testMode,true);
 assert.equal(result.cancellationMode,'at_period_end');
 assert.equal(await fs.readFile(ledgerPath(),'utf8'),before);assert.equal(await access(),true);
 sub.status='past_due';await dispatch(event('customer.subscription.updated',sub,'evt_PortalFailed'));
 assert.equal(await access(),false);
 assert.equal((await within(()=>getQrContractOverview(owner,process.env,now*1000))).canManageCard,true);
 await portal();assert.equal(await access(),false);
 sub.status='canceled';await dispatch(event('customer.subscription.deleted',sub,'evt_PortalCanceled'));
 await assert.rejects(portal(),/PORTAL_REVIEW/);
});
test('portal denies unsafe configuration, shared customer, wrong price, live key and external response URL',async()=>{
 process.env.FARMPRO_QR_STRIPE_TEST_PORTAL_CONFIGURATION_ID=portalId;
 await checkout();const s=latestSession();const sub=complete(s);await dispatch(event('checkout.session.completed',s));
 const before=await fs.readFile(ledgerPath(),'utf8');
 const count=()=>calls.filter(x=>x.route==='billing_portal/sessions').length;
 const original=structuredClone(portalConfig);
 for(const modify of [
   (c:any)=>{c.livemode=true},(c:any)=>{c.is_default=true},(c:any)=>{c.metadata={}},(c:any)=>{c.features.subscription_pause={enabled:true}},(c:any)=>{c.login_page.enabled=true},
   (c:any)=>{c.features.subscription_update.enabled=true},(c:any)=>{c.features.subscription_cancel.mode='immediately'},
   (c:any)=>{c.features.subscription_cancel.proration_behavior='create_prorations'},(c:any)=>{c.features.payment_method_update.enabled=false},
 ]){
  portalConfig=structuredClone(original);modify(portalConfig);await assert.rejects(portal(),/PORTAL_DISABLED/);
 }
 portalConfig=original;
 subscriptions.sub_Other={...sub,id:'sub_Other'};await assert.rejects(portal(),/PORTAL_REVIEW/);delete subscriptions.sub_Other;
 sub.items.data[0].price={...price(),unit_amount:1650};await assert.rejects(portal(),/SUBSCRIPTION_MISMATCH/);
 sub.items.data[0].price=price();
 process.env.FARMPRO_QR_STRIPE_TEST_KEY='sk_live_Forbidden';await assert.rejects(portal(),/PORTAL_DISABLED/);
 process.env.FARMPRO_QR_STRIPE_TEST_KEY='sk_test_QrFixture';assert.equal(count(),0);
 portalUrl='https://billing.stripe.com.evil.example/p/session/test';await assert.rejects(portal(),/PORTAL_REVIEW/);assert.equal(count(),1);
 assert.equal(await fs.readFile(ledgerPath(),'utf8'),before);
});

test('scheduled period end stops actual QR HTTP routes at the exact millisecond, even without a webhook; preserves records',async t=>{
 await checkout();const session=latestSession();const subscription=complete(session);
 await dispatch(event('checkout.session.completed',session,'evt_ExpiryPaid'));
 subscription.cancel_at_period_end=true;
 await dispatch(event('customer.subscription.updated',subscription,'evt_ExpiryScheduled'));
 const expires=subscription.current_period_end*1000;
 let virtualNow=expires-1;
 t.mock.method(Date,'now',()=>virtualNow);
 const farmDir=path.dirname(ledgerPath());
 const fixtures:Record<string,string>={
  [path.join(root,'users.json')]:JSON.stringify([{...owner,passwordHash:'test-only',passwordSalt:'test-only'}]),
  [path.join(root,'stripeSubscriptions.json')]:'[{"id":"base-subscription"}]',
  [path.join(farmDir,'cattle-record-sync.json')]:JSON.stringify([{id:'ear:9001',earTag:'9001',identificationNumber:'official-9001',name:'試験牛',birthday:'2020-01-01',sex:'雌'}]),
  [path.join(farmDir,'calves-sync.json')]:'[]',
 };
 for(const [file,contents] of Object.entries(fixtures))await fs.writeFile(file,contents);
 const app=express();app.use(express.json());
 app.use((_req,res,next)=>{res.locals.authUser=owner;runWithFarm(owner.farmId,next);});
 app.use('/api/billing',stripePortalRouter);app.use('/api/qr-management',qrPenRouter);
 const server=app.listen(0,'127.0.0.1');await once(server,'listening');
 const addr=server.address();assert(addr&&typeof addr!=='string');
 const origin='http://127.0.0.1:'+addr.port;
 const request=(url:string,body?:unknown)=>realFetch(origin+url,body===undefined?undefined:{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)});
 const base='/api/qr-management',overview='/api/billing/qr-contract';
 try{
  const before=await (await request(overview)).json();
  assert.equal(before.status,'active');assert.equal(before.access,true);assert.equal(before.endsAtPeriodEnd,true);
  assert.equal(before.expiresAt,new Date(expires).toISOString());
  assert.deepEqual(await (await request(base+'/access')).json(),{available:true});
  const create=await request(base+'/pens',{name:'期限試験牛房',expectedRevision:0});assert.equal(create.status,201);
  const penId=(await create.json()).pens[0].id;
  const issue=await request(base+'/labels/issue',{kind:'pen',recordId:penId});assert.equal(issue.status,201);
  const token=(await issue.json()).token;
  assert.equal((await request(base+'/resolve',{token})).status,200);
  assert.equal((await request(base+'/pens/management')).status,200);
  const original=Object.fromEntries(await Promise.all([ledgerPath(),path.join(farmDir,'qr-pen-roster.json'),path.join(farmDir,'qr-tokens.json'),...Object.keys(fixtures)].map(async file=>[file,await fs.readFile(file,'utf8')])));
  const verifyStopped=async()=>{
   const view=await (await request(overview)).json();assert.equal(view.access,false);
   assert.deepEqual(await (await request(base+'/access')).json(),{available:false});
   for(const [url,body] of [[base+'/pens/management',undefined],[base+'/labels/issued',undefined],[base+'/resolve',{token}],[base+'/labels/rotate',{kind:'pen',recordId:penId}],[base+'/labels/batch-print',{subjects:[{kind:'pen',recordId:penId,issued:true}],mode:'print'}],[base+'/pens',{name:'拒否される牛房',expectedRevision:1}]] as const){
    assert.equal((await request(url,body)).status,403,url);
   }
  };
  const providerCalls=calls.length;
  virtualNow=expires;await verifyStopped();
  virtualNow=expires+1;await verifyStopped();
  assert.equal(calls.length,providerCalls,'expiry must not depend on Stripe or a webhook');
  for(const [file,contents] of Object.entries(original))assert.equal(await fs.readFile(file,'utf8'),contents,file);
  // A delayed provider cancellation confirms the end, without reviving access.
  now=Math.floor(virtualNow/1000);subscription.status='canceled';
  await dispatch(event('customer.subscription.deleted',subscription,'evt_ExpiryEnded'));
  await verifyStopped();
  for(const [file,contents] of Object.entries(original))if(file!==ledgerPath())assert.equal(await fs.readFile(file,'utf8'),contents,file);
  assert.equal(owner.plan,'standard');
 }finally{server.closeAllConnections();await new Promise<void>(resolve=>server.close(()=>resolve()));}
});

const liveEnv = {
 NODE_ENV:'production',RENDER_EXTERNAL_URL:'https://farmpro-app.onrender.com',
 FARMPRO_ALLOWED_ORIGIN:'https://app.farmpro-app.jp',FARMPRO_DATA_DIR:'/var/data/farmpro',
 FARMPRO_QR_STRIPE_LIVE_ENABLED:'true',FARMPRO_QR_STRIPE_LIVE_KEY:'rk_live_QrFixture',
 FARMPRO_QR_STRIPE_LIVE_WEBHOOK_SECRET:'whsec_LiveQrFixture',
 FARMPRO_QR_STRIPE_LIVE_PRICE_ID:'price_QrMonthlyFixture',FARMPRO_QR_STRIPE_LIVE_PORTAL_CONFIGURATION_ID:portalId,
 STRIPE_SECRET_KEY:'sk_live_BaseFixture',STRIPE_WEBHOOK_SECRET:'whsec_BaseFixture',
};
test('live configuration is locked to production and separate credentials; new sales default off',()=>{
 const c=qrCardLiveConfig(owner.farmId,liveEnv);assert(c?.live);
 assert.equal(liveCheckoutEnabled(liveEnv),false);
 assert(liveCheckoutEnabled({...liveEnv,FARMPRO_QR_ADDON_ACCESS_ENABLED:'true',FARMPRO_QR_STRIPE_LIVE_CHECKOUT_ENABLED:'true'}));
 for(const override of [{NODE_ENV:'test'},{RENDER_EXTERNAL_URL:'https://other.onrender.com'},
  {FARMPRO_DATA_DIR:'/tmp'},{FARMPRO_QR_STRIPE_TEST_ENABLED:'true'},
  {FARMPRO_QR_STRIPE_LIVE_KEY:'sk_test_Fixture'},{FARMPRO_QR_STRIPE_LIVE_KEY:liveEnv.STRIPE_SECRET_KEY},
  {FARMPRO_QR_STRIPE_LIVE_WEBHOOK_SECRET:liveEnv.STRIPE_WEBHOOK_SECRET}]){
   assert.equal(qrCardLiveConfig(owner.farmId,{...liveEnv,...override}),null);
 }
 assert.equal(calls.length,0);
});
test('live QR lifecycle verifies paid state, mode separation, and durable Free renewal-stop retry',async()=>{
 const c=qrCardLiveConfig(owner.farmId,liveEnv)!;
 liveMode=true;portalConfig.livemode=true;
 const free={...owner,plan:'free' as const};
 const buy=()=>within(()=>createQrCardCheckoutCore(c,owner,now));
 const [first,second]=await Promise.all([buy(),buy()]);
 assert.equal(first.testMode,false);assert.equal(first.url,second.url);assert.equal(Object.keys(sessions).length,1);
 assert.equal(await within(()=>hasQrCardAccessCore(c,owner,now*1000)),false);
 const session=latestSession(),sub=complete(session);
 assert(session.metadata.qr_live_attempt);assert.equal(session.metadata.qr_test_attempt,undefined);
 assert.equal(await fs.readFile(ledgerPath(),'utf8').then(s=>JSON.parse(s).paymentSource),'stripe-card-live');
 const e=event('checkout.session.completed',session);
 await assert.rejects(processQrCardEventCore(c,{...e,livemode:false},now,async()=>owner),/MISMATCH/);
 assert.equal(await processQrCardEventCore(c,e,now,async()=>owner),'applied');
 assert.equal(await within(()=>hasQrCardAccessCore(c,owner,now*1000)),true);
 assert.equal(await access(),false);
 assert.equal((await within(()=>createQrCardPortalCore(c,portalId,owner,now))).testMode,false);
 await assert.rejects(within(()=>applyForQrBank(owner,new Date(now*1000))),/REVIEW_REQUIRED/);
 await assert.rejects(buy(),/ALREADY_EXISTS/);
 // Free never has access or new checkout; even a failed stop is persisted.
 assert.equal(await within(()=>hasQrCardAccessCore(c,free,now*1000)),false);
 await assert.rejects(within(()=>createQrCardCheckoutCore(c,free,now)),/OWNER_REQUIRED/);
 failStop=true;
 await assert.rejects(within(()=>reconcileQrCardRenewalCore(c,now,async()=>free)),/STRIPE_UNAVAILABLE/);
 assert.equal((await latestAttempt()).stopRenewal,true);assert.equal(sub.cancel_at_period_end,false);
 failStop=false;
 // Retry even when upgraded again, because stop intent must not disappear.
 await within(()=>reconcileQrCardRenewalCore(c,now,async()=>owner));
 assert.equal(sub.cancel_at_period_end,true);
 assert.equal((await latestAttempt()).cancelAtPeriodEnd,true);
 await assert.rejects(within(()=>createQrCardPortalCore(c,portalId,owner,now)),/REVIEW/);
 const writes=calls.filter(x=>x.method==='POST'&&x.route.startsWith('subscriptions/'));
 assert.equal(writes.length,2);assert(writes.every(x=>x.route==='subscriptions/'+sub.id));
 // No provider call for another farm's ledger.
 await runWithFarm('other-farm',()=>assert.rejects(reconcileQrCardRenewalCore(c,now,async()=>free),/REVIEW/));
});
test('downgrade expires an already opened live checkout instead of issuing another',async()=>{
 const c=qrCardLiveConfig(owner.farmId,liveEnv)!;liveMode=true;
 await within(()=>createQrCardCheckoutCore(c,owner,now));
 await within(()=>reconcileQrCardRenewalCore(c,now,async()=>({...owner,plan:'free'})));
 assert.equal(latestSession().status,'expired');assert.equal(Object.keys(sessions).length,1);
 assert.equal((await latestAttempt()).stopRenewal,true);
});

test('withdrawal preview blocks an unsettled QR ledger and does not modify base account data',async()=>{
 const {previewAccountWithdrawal}=await import('./accountWithdrawalStore');
 const free={...owner,plan:'free' as const,passwordSalt:'fixture',passwordHash:'fixture'};
 const users=JSON.stringify([free]);
 await fs.writeFile(path.join(root,'users.json'),users);
 const available=await previewAccountWithdrawal(free,free.id);
 assert.equal(available.eligible,true);
 const c=qrCardLiveConfig(owner.farmId,liveEnv)!;liveMode=true;
 await within(()=>createQrCardCheckoutCore(c,owner,now));
 const unpaid=await previewAccountWithdrawal(free,free.id);
 assert.equal(unpaid.eligible,false);assert.match(unpaid.reason,/QR管理/);assert.equal(unpaid.token,null);
 const session=latestSession();complete(session);
 await processQrCardEventCore(c,event('checkout.session.completed',session),now,async()=>owner);
 const active=await previewAccountWithdrawal(free,free.id);
 assert.equal(active.eligible,false);assert.match(active.reason,/QR管理/);
 assert.equal(await fs.readFile(path.join(root,'users.json'),'utf8'),users);
});
