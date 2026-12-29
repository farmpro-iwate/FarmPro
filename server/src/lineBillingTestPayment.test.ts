import test from 'node:test';
import assert from 'node:assert/strict';
import {createLineTestPayment,readLineTestPaymentConfig} from './lineBillingTestPayment';
const origin='https://farmpro-line-billing-test-example.onrender.com';
const config={origin,recipient:'fixture@example.test',secret:'sk_test_fixture',prices:{standard:'price_fixtureA',pro:'price_fixtureB'}};
const intent={id:'a'.repeat(64),email:'fixture@example.test',method:'card',plan:'standard'} as const;
test('disabled by default; live key and missing isolated preview fail closed',()=>{
 assert.equal(readLineTestPaymentConfig({}),null);
 assert.throws(()=>readLineTestPaymentConfig({FARMPRO_LINE_BILLING_TEST_PAYMENTS:'true'}),/ISOLATION_REQUIRED/);
});
test('bank simulation sends zero provider requests and cannot use another recipient',async()=>{
 const original=globalThis.fetch;
 globalThis.fetch=async()=>{throw Error('unexpected network');};
 try{
  const result=await createLineTestPayment(config,{...intent,method:'bank'});
  assert.deepEqual(result,{method:'bank',testOnly:true,receipt:intent.id,amount:33000});
  await assert.rejects(createLineTestPayment(config,{...intent,email:'other@example.test'}),/ISOLATION_REQUIRED/);
  await assert.rejects(createLineTestPayment({...config,secret:'sk_live_fixture'},intent),/ISOLATION_REQUIRED/);
 }finally{globalThis.fetch=original;}
});
test('Stripe test checkout uses server price, identity, idempotency and validates test result',async()=>{
 const original=globalThis.fetch;let calls=0;
 globalThis.fetch=async(url,init)=>{
  calls++;
  if(String(url).includes('/prices/'))return Response.json({id:config.prices.standard,livemode:false,active:true,currency:'jpy',unit_amount:2750,recurring:{interval:'month',interval_count:1}});
  const o=init!;const body=o.body as URLSearchParams;
  assert.equal(body.get('line_items[0][price]'),config.prices.standard);
  assert.equal(body.get('customer_email'),intent.email);assert.equal(body.get('client_reference_id'),intent.id);
  assert.equal((o.headers as Record<string,string>)['Idempotency-Key'],'farmpro-line-test-'+intent.id);
  return Response.json({id:'cs_test_fixture',livemode:false,client_reference_id:intent.id,mode:'subscription',url:'https://checkout.stripe.com/c/pay/cs_test_fixture'});
 };
 try{assert.equal((await createLineTestPayment(config,intent)).method,'card');assert.equal(calls,2);}
 finally{globalThis.fetch=original;}
});
test('wrong test price or live checkout response rejected before returning redirect',async()=>{
 const original=globalThis.fetch;let calls=0;
 globalThis.fetch=async()=>{calls++;return Response.json({id:config.prices.standard,livemode:false,active:true,currency:'jpy',unit_amount:1,recurring:{interval:'month',interval_count:1}});};
 try{await assert.rejects(createLineTestPayment(config,intent),/PRICE_INVALID/);assert.equal(calls,1);}
 finally{globalThis.fetch=original;}
});
test('test payment confirmation retrieves provider data; rejects unpaid, other intention, price, or email',async()=>{
 const {verifyLineTestCheckout}=await import('./lineBillingTestPayment');
 const original=globalThis.fetch;
 const good={id:'cs_test_fixture',livemode:false,mode:'subscription',client_reference_id:intent.id,metadata:{farmpro_line_test_intent:intent.id},
 status:'complete',payment_status:'paid',currency:'jpy',amount_total:2750,customer_details:{email:intent.email},
 subscription:'sub_fixture',line_items:{has_more:false,data:[{quantity:1,price:{id:config.prices.standard}}]}};
 try{
  globalThis.fetch=async()=>Response.json(good);
  assert.deepEqual(await verifyLineTestCheckout(config,intent,good.id),{testOnly:true,verified:true,amount:2750});
  for(const override of [{payment_status:'unpaid'},{client_reference_id:'wrong'},{livemode:true},{customer_details:{email:'other@example.test'}},{amount_total:1}]){
   globalThis.fetch=async()=>Response.json({...good,...override});
   await assert.rejects(verifyLineTestCheckout(config,intent,good.id),/CHECKOUT_INVALID/);
  }
 }finally{globalThis.fetch=original;}
});
