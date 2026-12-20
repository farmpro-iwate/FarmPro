import assert from 'node:assert/strict';
import {test} from 'node:test';
import {loadCanceledQrSandboxFixture} from './qrStripeSandboxRestore';
const origin='https://farmpro-qr-stripe-test-20261220.onrender.com', farm='farm-qr-stripe-sandbox-20261220';
const config={RENDER_EXTERNAL_URL:origin,FARMPRO_DATA_DIR:'/tmp/farmpro-qr-stripe-isolated-20261220',
 FARMPRO_QR_STRIPE_TEST_ENABLED:'true',FARMPRO_QR_STRIPE_TEST_FARM_ID:farm,FARMPRO_QR_STRIPE_TEST_KEY:'sk_test_Fixture',
 FARMPRO_QR_STRIPE_TEST_WEBHOOK_SECRET:'whsec_Fixture',FARMPRO_QR_STRIPE_TEST_PRICE_ID:'price_Fixture',FARMPRO_QR_STRIPE_TEST_RETURN_ORIGIN:origin};
const meta={user_id:'33333333-3333-4333-8333-333333333333',qr_test_attempt:'44444444-4444-4444-8444-444444444444',
 farmpro_product:'qr_management',farmpro_product_version:'1',farm_id:farm,billing_period:'monthly'};
function fixture(){
 const sub={id:'sub_Test',customer:'cus_Test',livemode:false,status:'canceled',canceled_at:10000,metadata:meta,
  items:{has_more:false,data:[{quantity:1,price:{id:'price_Fixture',livemode:false,unit_amount:880,currency:'jpy',tax_behavior:'inclusive',recurring:{interval:'month',interval_count:1}}}]}};
 const session={id:'cs_test_Test',customer:sub.customer,subscription:sub.id,livemode:false,mode:'subscription',status:'complete',payment_status:'paid',
  client_reference_id:meta.user_id,currency:'jpy',amount_total:880,created:2001,expires_at:9200,metadata:meta,payment_method_types:['card'],success_url:origin+'/settings?qrCardTest=returned'};
 const customers=[{id:sub.customer,livemode:false,email:'qr-sandbox@example.com',metadata:meta}];
 const events=[{id:'evt_Cancel',livemode:false,type:'customer.subscription.deleted',data:{object:{...sub}}}];
 const calls:string[]=[];
 const mock:typeof fetch=async (input,init)=>{
  const u=new URL(String(input));assert.equal(u.origin,'https://api.stripe.com');assert.equal(init?.method,'GET');assert.equal(new Headers(init.headers).get('Authorization'),'Bearer sk_test_Fixture');
  calls.push(u.pathname);
  const data=(rows:unknown[])=>({object:'list',has_more:false,data:rows});
  const r= u.pathname==='/v1/subscriptions/sub_Test'?sub:u.pathname==='/v1/checkout/sessions'?data([session]):u.pathname==='/v1/customers'?data(customers):u.pathname==='/v1/events'?data(events):null;
  assert(r);return new Response(JSON.stringify(r));
 };return {sub,session,customers,events,calls,mock};
}
test('only authentic test-mode canceled contract data can seed an unpaid access ledger',async()=>{
 const f=fixture(),r=await loadCanceledQrSandboxFixture('sub_Test',config,f.mock);
 assert.equal(r.userId,meta.user_id);assert.equal(r.event.id,'evt_Cancel');assert.equal(r.ledger.attempts[0].stage,'open');
 assert.equal(r.ledger.attempts[0].createdAt,2000);assert.equal(f.calls.length,4);
});
test('restore fails closed for wrong identity, live or active state, or another checkout customer',async()=>{
 const f=fixture();await assert.rejects(loadCanceledQrSandboxFixture('sub_Test',{...config,FARMPRO_QR_STRIPE_TEST_KEY:'sk_live_Forbidden'},f.mock));assert.equal(f.calls.length,0);
 f.sub.status='active';await assert.rejects(loadCanceledQrSandboxFixture('sub_Test',config,f.mock));f.sub.status='canceled';
 f.session.customer='cus_Other';await assert.rejects(loadCanceledQrSandboxFixture('sub_Test',config,f.mock));f.session.customer=f.sub.customer;
 f.customers.push({...f.customers[0],id:'cus_NewAttempt'});await assert.rejects(loadCanceledQrSandboxFixture('sub_Test',config,f.mock));f.customers.pop();
 f.events.length=0;await assert.rejects(loadCanceledQrSandboxFixture('sub_Test',config,f.mock));
});
