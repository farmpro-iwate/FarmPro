import {readLineBillingPreviewConfig} from './lineBillingPreviewConfig';
import type {LineTestPaymentIntent} from './lineBillingVerification';
const priceId=/^price_[A-Za-z0-9]+$/;
type Config={origin:string;secret:string;prices:Record<'standard'|'pro',string>;recipient:string};
export const LINE_TEST_OFFERS={standard:{card:2750,bank:33000},pro:{card:5500,bank:66000}} as const;
/** Only a separately enabled isolated service may contact Stripe in test mode. */
export function readLineTestPaymentConfig(env:NodeJS.ProcessEnv=process.env):Config|null{
 if(env.FARMPRO_LINE_BILLING_TEST_PAYMENTS!=='true')return null;
 const preview=readLineBillingPreviewConfig(env);
 const secret=env.FARMPRO_LINE_BILLING_STRIPE_TEST_SECRET?.trim()||'';
 const standard=env.FARMPRO_LINE_BILLING_STANDARD_TEST_PRICE_ID?.trim()||'';
 const pro=env.FARMPRO_LINE_BILLING_PRO_TEST_PRICE_ID?.trim()||'';
 if(!preview||!/^sk_test_[A-Za-z0-9_]+$/.test(secret)||!priceId.test(standard)||!priceId.test(pro)||standard===pro)
   throw Error('LINE_TEST_PAYMENT_ISOLATION_REQUIRED');
 return {origin:preview.origin,recipient:preview.recipient,secret,prices:{standard,pro}};
}
export type TestPaymentResult={method:'bank';testOnly:true;receipt:string;amount:number}|{method:'card';testOnly:true;checkoutUrl:string;amount:number};
export async function createLineTestPayment(config:Config,intent:LineTestPaymentIntent):Promise<TestPaymentResult>{
 if(!/^sk_test_[A-Za-z0-9_]+$/.test(config.secret)||intent.email!==config.recipient||
    !/^[a-f0-9]{64}$/.test(intent.id)||!['card','bank'].includes(intent.method)||!['standard','pro'].includes(intent.plan))
   throw Error('LINE_TEST_PAYMENT_ISOLATION_REQUIRED');
 const amount=LINE_TEST_OFFERS[intent.plan][intent.method];
 // No real bank instructions, mail, ledger or plan activation.
 if(intent.method==='bank')return {method:'bank',testOnly:true,receipt:intent.id,amount};
 const price=config.prices[intent.plan];
 if(!priceId.test(price))throw Error('LINE_TEST_PRICE_INVALID');
 const headers={Authorization:'Bearer '+config.secret};
 const r=await fetch('https://api.stripe.com/v1/prices/'+price,{headers,signal:AbortSignal.timeout(10000)});
 if(!r.ok)throw Error('LINE_TEST_PRICE_UNAVAILABLE');
 const value=await r.json();
 if(value.id!==price||value.livemode!==false||value.active!==true||value.currency!=='jpy'||
    value.unit_amount!==amount||value.recurring?.interval!=='month'||value.recurring?.interval_count!==1)
   throw Error('LINE_TEST_PRICE_INVALID');
 const form=new URLSearchParams({
  mode:'subscription','line_items[0][price]':price,'line_items[0][quantity]':'1',
  customer_email:intent.email,client_reference_id:intent.id,
  'metadata[farmpro_line_test_intent]':intent.id,'subscription_data[metadata][farmpro_line_test_intent]':intent.id,
  success_url:config.origin+'/account/line-billing?payment=test-return&session_id={CHECKOUT_SESSION_ID}',
  cancel_url:config.origin+'/account/line-billing?payment=test-cancel',
 });
 const result=await fetch('https://api.stripe.com/v1/checkout/sessions',{method:'POST',
  headers:{...headers,'Content-Type':'application/x-www-form-urlencoded','Idempotency-Key':'farmpro-line-test-'+intent.id},
  body:form,signal:AbortSignal.timeout(10000)});
 if(!result.ok)throw Error('LINE_TEST_CHECKOUT_UNAVAILABLE');
 const session=await result.json();
 if(session.livemode!==false||typeof session.id!=='string'||!session.id.startsWith('cs_test_')||
   session.client_reference_id!==intent.id||session.mode!=='subscription'||typeof session.url!=='string')
   throw Error('LINE_TEST_CHECKOUT_INVALID');
 const url=new URL(session.url);
 if(url.origin!=='https://checkout.stripe.com'||url.username||url.password||!url.pathname.includes('/cs_test_'))
   throw Error('LINE_TEST_CHECKOUT_INVALID');
 return {method:'card',testOnly:true,checkoutUrl:url.toString(),amount};
}


/** A browser return is not proof of payment. Retrieve and check the provider
 * object against the server-reserved intent. No application entitlement write. */
export async function verifyLineTestCheckout(config:Config,intent:LineTestPaymentIntent,sessionId:string){
 if(!/^sk_test_[A-Za-z0-9_]+$/.test(config.secret)||intent.email!==config.recipient||
    intent.method!=='card'||!/^cs_test_[A-Za-z0-9_]+$/.test(sessionId))
    throw Error('LINE_TEST_CHECKOUT_INVALID');
 const r=await fetch('https://api.stripe.com/v1/checkout/sessions/'+sessionId+'?expand%5B%5D=line_items',
   {headers:{Authorization:'Bearer '+config.secret},signal:AbortSignal.timeout(10000)});
 if(!r.ok)throw Error('LINE_TEST_CHECKOUT_UNAVAILABLE');
 const x=await r.json(), amount=LINE_TEST_OFFERS[intent.plan].card, items=x.line_items;
 if(x.id!==sessionId||x.livemode!==false||x.mode!=='subscription'||x.client_reference_id!==intent.id||
    x.metadata?.farmpro_line_test_intent!==intent.id||x.status!=='complete'||x.payment_status!=='paid'||
    x.currency!=='jpy'||x.amount_total!==amount||x.customer_details?.email?.toLowerCase()!==intent.email||
    typeof x.subscription!=='string'||!/^sub_[A-Za-z0-9_]+$/.test(x.subscription)||
    items?.has_more!==false||items?.data?.length!==1||items.data[0].quantity!==1||
    items.data[0].price?.id!==config.prices[intent.plan])
    throw Error('LINE_TEST_CHECKOUT_INVALID');
 return {testOnly:true as const,verified:true as const,amount};
}
