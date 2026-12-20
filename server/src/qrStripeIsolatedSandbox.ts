import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
const origin='https://farmpro-qr-stripe-test-20261220.onrender.com';
const farm='farm-qr-stripe-sandbox-20261220',email='qr-sandbox@example.com';
const dataDir='/tmp/farmpro-qr-stripe-isolated-20261220';
const fail=()=>{throw Error('QR_PORTAL_ACCEPTANCE_REVIEW');};
const id=(v:unknown,p:RegExp):v is string=>typeof v==='string'&&p.test(v);
const integer=(v:unknown):v is number=>typeof v==='number'&&Number.isSafeInteger(v)&&v>0;
const record=(v:unknown):Record<string,any>|null=>v&&typeof v==='object'&&!Array.isArray(v)?v as Record<string,any>:null;
function list(v:unknown){const r=record(v);if(!r||r.object!=='list'||r.has_more!==false||!Array.isArray(r.data)||!r.data.every(record))return fail();return r.data as Record<string,any>[];}
if(process.env.RENDER_EXTERNAL_URL!==origin||process.env.FARMPRO_ALLOWED_ORIGIN!==origin||
 process.env.NODE_ENV!=='production'||process.env.FARMPRO_DATA_DIR!==dataDir||
 process.env.FARMPRO_QR_STRIPE_TEST_FARM_ID!==farm||process.env.FARMPRO_QR_STRIPE_TEST_RETURN_ORIGIN!==origin||
 process.env.FARMPRO_QR_STRIPE_TEST_PORTAL_ACCEPTANCE!=='true'||
 process.env.FARMPRO_QR_ADDON_ACCESS_ENABLED==='true'||process.env.FARMPRO_QR_BANK_APPLICATION_ENABLED==='true'||
 process.env.STRIPE_SECRET_KEY||process.env.FARMPRO_STRIPE_SECRET_KEY||process.env.STRIPE_WEBHOOK_SECRET||
 process.env.RESEND_API_KEY||process.env.OPENAI_API_KEY||process.env.FARMPRO_LINE_SIGNUP_PRODUCTION==='true')fail();
const {qrCardTestConfig,processQrCardTestEvent,qrCardTestContractView}=await import('./qrStripeCardTest');
const cfg=qrCardTestConfig();
if(!cfg||!id(cfg.key,/^sk_test_[A-Za-z0-9_]+$/))throw Error('QR_PORTAL_ACCEPTANCE_ISOLATION');
const c=cfg;
const anchor=process.env.FARMPRO_QR_SANDBOX_RESTORE_SUBSCRIPTION;
if(!id(anchor,/^sub_[A-Za-z0-9]+$/))fail();
const api=async(route:string,form?:URLSearchParams,key='farmpro-qr-portal-acceptance-20261220-v1')=>{
 const r=await fetch('https://api.stripe.com/v1/'+route,{method:form?'POST':'GET',redirect:'error',signal:AbortSignal.timeout(20000),
 headers:{Authorization:'Bearer '+c.key,'Stripe-Version':'2024-06-20',...(form?{'Content-Type':'application/x-www-form-urlencoded','Idempotency-Key':key}:{})},
 ...(form?{body:form}:{})});
 if(!r.ok)throw Error('QR_PORTAL_ACCEPTANCE_STRIPE_'+r.status+'_'+route.split('?')[0].split('/')[0]);
 return record(await r.json())||fail();
};
const customers=list(await api('customers?'+new URLSearchParams({email,limit:'100'})));
if(customers.length!==2)fail();
const rows=await Promise.all(customers.map(async customer=>{
 const m=record(customer.metadata);
 if(!m||!id(customer.id,/^cus_[A-Za-z0-9]+$/)||customer.livemode!==false||customer.email!==email||
    m.farmpro_product!=='qr_management'||m.farmpro_product_version!=='1'||m.farm_id!==farm||m.billing_period!=='monthly'||
    !id(m.user_id,/^[0-9a-f-]{36}$/i)||!id(m.qr_test_attempt,/^[0-9a-f-]{36}$/i))return fail();
 const match=(v:unknown)=>{const x=record(v);return !!x&&Object.keys(m).every(k=>x[k]===m[k]);};
 const subs=list(await api('subscriptions?'+new URLSearchParams({customer:customer.id,status:'all',limit:'100'})));
 if(subs.length!==1)return fail();const sub=subs[0];
 if(!id(sub.id,/^sub_[A-Za-z0-9]+$/)||sub.customer!==customer.id||sub.livemode!==false||!match(sub.metadata)||
    sub.currency!=='jpy'||sub.collection_method!=='charge_automatically'||typeof sub.cancel_at_period_end!=='boolean')return fail();
 const items=record(sub.items),price=record(items?.data?.[0]?.price);
 if(!items||items.has_more!==false||!Array.isArray(items.data)||items.data.length!==1||items.data[0]?.quantity!==1||
  !price||price.id!==c.priceId||price.livemode!==false||price.unit_amount!==880||price.currency!=='jpy'||
  price.billing_scheme!=='per_unit'||price.tax_behavior!=='inclusive'||price.recurring?.interval!=='month'||price.recurring?.interval_count!==1)return fail();
 const sessions=list(await api('checkout/sessions?'+new URLSearchParams({subscription:sub.id,limit:'2'})));
 if(sessions.length!==1)return fail();const s=sessions[0];
 if(!id(s.id,/^cs_test_[A-Za-z0-9]+$/)||s.livemode!==false||s.customer!==customer.id||s.subscription!==sub.id||
  s.mode!=='subscription'||s.status!=='complete'||s.payment_status!=='paid'||s.client_reference_id!==m.user_id||
  s.currency!=='jpy'||s.amount_total!==880||!integer(s.expires_at)||!integer(s.created)||
  s.expires_at-7200<=0||s.created<s.expires_at-7200||s.created>=s.expires_at||
  !Array.isArray(s.payment_method_types)||s.payment_method_types.length!==1||s.payment_method_types[0]!=='card'||!match(s.metadata)||
  s.success_url!==origin+'/settings?qrCardTest=returned')return fail();
 const type=sub.id===anchor?'customer.subscription.deleted':'checkout.session.completed';
 const start=type==='customer.subscription.deleted'?sub.canceled_at:s.created;
 if(!integer(start))return fail();
 const events=list(await api('events?'+new URLSearchParams({type,'created[gte]':String(start-300),limit:'100'})));
 const selected=events.filter(e=>e.livemode===false&&id(e.id,/^evt_[A-Za-z0-9]+$/)&&e.type===type&&
  e.data?.object?.id===(sub.id===anchor?sub.id:s.id)&&e.data.object.customer===customer.id&&match(e.data.object.metadata));
 if(selected.length!==1)return fail();
 return {sub,m,event:selected[0],attempt:{id:m.qr_test_attempt,userId:m.user_id,email,priceId:c.priceId,origin,
   createdAt:s.expires_at-7200,checkoutExpiresAt:s.expires_at,stage:'open',customerId:customer.id,sessionId:s.id}};
}));
rows.sort((a,b)=>a.attempt.createdAt-b.attempt.createdAt);
const [old,next]=rows;
if(old.sub.id!==anchor||old.sub.status!=='canceled'||!integer(old.sub.canceled_at)||
 old.sub.canceled_at>next.attempt.createdAt||old.m.user_id!==next.m.user_id||old.m.qr_test_attempt===next.m.qr_test_attempt||
 !['active','past_due','unpaid','canceled'].includes(next.sub.status))fail();
const ledger={version:1,farmId:farm,paymentSource:'stripe-card-test',livemode:false,attempts:[
 {...old.attempt,stage:'closed',closedAt:old.sub.canceled_at,subscriptionId:old.sub.id,paidThrough:null,cancelAtPeriodEnd:old.sub.cancel_at_period_end,lastEventId:old.event.id},
 next.attempt]};
const password=process.env.FARMPRO_QR_TEST_FIXTURE_PASSWORD;
if(!password||password.length<16)throw Error('QR_PORTAL_ACCEPTANCE_PASSWORD');
process.env.FARMPRO_AUTH_SECRET ||= crypto.randomBytes(48).toString('hex');
const {createPasswordHash,updateUserPasswordById,findActiveUserById}=await import('./authStore');
const {writeJson}=await import('./jsonStore');
const {runWithFarm}=await import('./farmContext');
const {QR_CONTRACT_FILE,readQrLedger}=await import('./qrContractLedger');
let users:unknown;
try{users=JSON.parse(await fs.readFile(path.join(dataDir,'users.json'),'utf8'));}
catch(e){if((e as NodeJS.ErrnoException).code!=='ENOENT')throw e;}
if(users===undefined){
 await writeJson('users.json',[{id:next.m.user_id,farmId:farm,farmName:'QR決済試験農場（架空）',name:'試験利用者',email,
  ...createPasswordHash(password),role:'owner',plan:'standard',active:true}]);
}else{
 if(!Array.isArray(users)||users.length!==1||users[0].id!==next.m.user_id||users[0].email!==email||
  users[0].farmId!==farm||users[0].role!=='owner'||users[0].plan!=='standard')fail();
 await updateUserPasswordById(next.m.user_id,password);
}
const raw=await runWithFarm(farm,readQrLedger);
if(raw===undefined)await runWithFarm(farm,()=>writeJson(QR_CONTRACT_FILE,ledger));
else {
 const a=record(raw)?.attempts;
 if(!Array.isArray(a)||a.length!==2||a[0]?.id!==old.attempt.id||a[1]?.id!==next.attempt.id||
   a[0]?.subscriptionId!==old.sub.id||a[1]?.subscriptionId!==next.sub.id)fail();
}
const outcome=await processQrCardTestEvent(next.event);
if(!['applied','duplicate'].includes(outcome))fail();
const actor=await findActiveUserById(next.m.user_id);if(!actor)throw Error('QR_PORTAL_ACCEPTANCE_OWNER');
const state=await runWithFarm(farm,async()=>qrCardTestContractView(actor,await readQrLedger()));
if(!state||!['active','review'].includes(state.status))throw Error('QR_PORTAL_ACCEPTANCE_REVIEW');
console.log('QR portal sandbox: verified previous cancellation and latest subscription; access='+state.status);
// Provision only one dedicated sandbox configuration. Never modify existing
// configurations, never set a default, and never use a live API key.
const configs=list(await api('billing_portal/configurations?active=true&limit=100'));
const own=configs.filter(v=>v.metadata?.farmpro_product==='qr_management'&&v.metadata?.farmpro_acceptance==='20261220');
if(own.length>1)fail();
// Stripe's first configuration can become the automatic default. Preserve it;
// select a separate explicitly bound, non-default QR configuration instead.
const dedicated=configs.filter(v=>v.metadata?.farmpro_product==='qr_management'&&v.metadata?.farmpro_acceptance==='20261220-portal');
if(dedicated.length>1)fail();
const portal=dedicated[0]||(own[0]?.is_default===false?own[0]:await api('billing_portal/configurations',new URLSearchParams({
 'business_profile[headline]':'FarmPro QR管理（試験専用）',
 'features[customer_update][enabled]':'false','features[invoice_history][enabled]':'true',
 'features[payment_method_update][enabled]':'true','features[subscription_cancel][enabled]':'true',
 'features[subscription_cancel][mode]':'at_period_end','features[subscription_cancel][proration_behavior]':'none',
 'features[subscription_update][enabled]':'false','login_page[enabled]':'false',
 'metadata[farmpro_product]':'qr_management','metadata[farmpro_acceptance]':'20261220-portal',
}),'farmpro-qr-portal-acceptance-20261220-dedicated-v1'));
const f=portal.features;
const featureOK=f?.payment_method_update?.enabled===true&&f?.invoice_history?.enabled===true&&f?.subscription_cancel?.enabled===true&&
f?.subscription_cancel?.mode==='at_period_end'&&f?.subscription_cancel?.proration_behavior==='none'&&f?.subscription_update?.enabled===false&&
f?.subscription_pause?.enabled!==true&&f?.customer_update?.enabled===false;
if(!id(portal.id,/^bpc_[A-Za-z0-9]+$/)||portal.livemode!==false||portal.is_default!==false||portal.active!==true||
 portal.metadata?.farmpro_product!=='qr_management'||!['20261220','20261220-portal'].includes(portal.metadata?.farmpro_acceptance)||!featureOK||portal.login_page?.enabled!==false){
 console.log('QR portal configuration guard: test='+String(portal.livemode===false)+' active='+String(portal.active===true)+' nonDefault='+String(portal.is_default===false)+' features='+String(featureOK)+' loginDisabled='+String(portal.login_page?.enabled===false));
 fail();
}
process.env.FARMPRO_QR_STRIPE_TEST_PORTAL_CONFIGURATION_ID=portal.id;
console.log('QR portal sandbox: dedicated test configuration ready');
await import('./app');
