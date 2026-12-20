import { qrCardTestConfig } from './qrStripeCardTest';

// Disposable sandbox startup only. Never create, update or delete a Stripe
// object here; reconstruct the previous attempt from Stripe's own records.
const ORIGIN='https://farmpro-qr-stripe-test-20261220.onrender.com';
const FARM='farm-qr-stripe-sandbox-20261220';
const EMAIL='qr-sandbox@example.com';
const uuid=/^[a-f0-9-]{36}$/i;
const isId=(v:unknown,p:RegExp):v is string=>typeof v==='string'&&p.test(v);
const rec=(v:unknown):Record<string,any>|null=>v&&typeof v==='object'&&!Array.isArray(v)?v as Record<string,any>:null;
const fail=()=>{throw Error('QR_SANDBOX_RESTORE_REVIEW');};
const integer=(v:unknown):v is number=>typeof v==='number'&&Number.isSafeInteger(v)&&v>0;
function list(value:unknown):Record<string,any>[] {
 const r=rec(value);if(!r||r.object!=='list'||r.has_more!==false||!Array.isArray(r.data)||!r.data.every(rec))return fail();
 return r.data;
}
export async function loadCanceledQrSandboxFixture(subscriptionId:string,env=process.env,fetcher=fetch){
 const c=qrCardTestConfig(env);
 if(!c||c.origin!==ORIGIN||c.farmId!==FARM||env.RENDER_EXTERNAL_URL!==ORIGIN||
    env.FARMPRO_DATA_DIR!=='/tmp/farmpro-qr-stripe-isolated-20261220'||
    !isId(subscriptionId,/^sub_[A-Za-z0-9]+$/))return fail();
 const get=async(route:string)=>{
  const r=await fetcher('https://api.stripe.com/v1/'+route,{method:'GET',redirect:'error',signal:AbortSignal.timeout(12000),
   headers:{Authorization:'Bearer '+c.key,'Stripe-Version':'2024-06-20'}});
  if(!r.ok)return fail();const v=rec(await r.json());return v||fail();
 };
 const [sub,sessionList,customerList]=await Promise.all([
  get('subscriptions/'+subscriptionId),get('checkout/sessions?'+new URLSearchParams({subscription:subscriptionId,limit:'2'})),
  get('customers?'+new URLSearchParams({email:EMAIL,limit:'100'})),
 ]);
 const sessions=list(sessionList),customers=list(customerList);
 // A later checkout may already exist after a free-service restart. Never
 // resurrect the old attempt as the latest when there is another customer.
 if(sessions.length!==1||customers.length!==1)return fail();
 const s=sessions[0],customer=customers[0],m=rec(sub.metadata);
 if(!m||!isId(m.user_id,uuid)||!isId(m.qr_test_attempt,uuid)||m.farmpro_product!=='qr_management'||
    m.farmpro_product_version!=='1'||m.farm_id!==FARM||m.billing_period!=='monthly')return fail();
 const meta=(v:unknown)=>{const x=rec(v);return !!x&&['user_id','qr_test_attempt','farmpro_product','farmpro_product_version','farm_id','billing_period'].every(k=>x[k]===m[k]);};
 if(sub.livemode!==false||sub.id!==subscriptionId||sub.status!=='canceled'||!integer(sub.canceled_at)||
    !isId(sub.customer,/^cus_[A-Za-z0-9]+$/)||customer.id!==sub.customer||customer.livemode!==false||customer.email!==EMAIL||!meta(customer.metadata)||
    s.livemode!==false||!isId(s.id,/^cs_test_[A-Za-z0-9]+$/)||s.customer!==sub.customer||s.subscription!==sub.id||
    s.mode!=='subscription'||s.status!=='complete'||s.payment_status!=='paid'||s.client_reference_id!==m.user_id||
    s.currency!=='jpy'||s.amount_total!==880||!integer(s.expires_at)||!integer(s.created)||
    s.expires_at-7200<=0||s.created<s.expires_at-7200||s.created>=s.expires_at||
    !Array.isArray(s.payment_method_types)||s.payment_method_types.length!==1||s.payment_method_types[0]!=='card'||!meta(s.metadata)||
    s.success_url!==ORIGIN+'/settings?qrCardTest=returned')return fail();
 const items=rec(sub.items),price=rec(items?.data?.[0]?.price);
 if(!items||items.has_more!==false||!Array.isArray(items.data)||items.data.length!==1||items.data[0]?.quantity!==1||
    !price||price.id!==c.priceId||price.livemode!==false||price.unit_amount!==880||price.currency!=='jpy'||
    price.tax_behavior!=='inclusive'||price.recurring?.interval!=='month'||price.recurring?.interval_count!==1)return fail();
 const events=list(await get('events?'+new URLSearchParams({type:'customer.subscription.deleted','created[gte]':String(sub.canceled_at-300),limit:'100'})));
 const matching=events.filter(e=>e.livemode===false&&e.type==='customer.subscription.deleted'&&isId(e.id,/^evt_[A-Za-z0-9]+$/)&&
   e.data?.object?.id===sub.id&&e.data.object.customer===sub.customer&&e.data.object.livemode===false&&e.data.object.status==='canceled'&&meta(e.data.object.metadata));
 if(matching.length!==1)return fail();
 return {userId:m.user_id as string,event:matching[0],ledger:{version:1,farmId:FARM,paymentSource:'stripe-card-test',livemode:false,attempts:[{
  id:m.qr_test_attempt,userId:m.user_id,email:EMAIL,priceId:c.priceId,origin:ORIGIN,
  createdAt:s.expires_at-7200,checkoutExpiresAt:s.expires_at,stage:'open',customerId:sub.customer,sessionId:s.id,
 }]}};
}
