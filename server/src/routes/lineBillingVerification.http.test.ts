import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import { once } from 'node:events';
import { createToken, type AuthUser } from '../authStore';
import { createLineBillingVerificationRouter, lineBillingCallbackDiagnostic } from './lineBillingVerification';
const origin='https://line-isolated.example';
const prefix='/api/auth/line/billing';
const config={clientId:'fake-line',clientSecret:'fake-secret',redirectUri:origin+prefix+'/callback'};
const users=[
 {id:'line-a',farmId:'farm-a',name:'A',farmName:'A',active:true,role:'owner',loginMethod:'line',lineSubject:'subject-a',plan:'free'},
 {id:'line-b',farmId:'farm-b',name:'B',farmName:'B',active:true,role:'owner',loginMethod:'line',lineSubject:'subject-b',plan:'free'},
];
type Adapter={mail:{email:string;code:string}[];fail:boolean;providerCalls:number};
async function fixture(run:(f:{root:string;adapter:Adapter;token:string;other:string;call:(suffix:string,options?:{method?:string;token?:string|null;cookie?:string;origin?:string;body?:unknown})=>Promise<Response>})=>Promise<void>,payments=false){
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'farmpro-line-http-'));
 const prev={dir:process.env.FARMPRO_DATA_DIR,secret:process.env.FARMPRO_AUTH_SECRET};
 const original=globalThis.fetch; const adapter:Adapter={mail:[],fail:false,providerCalls:0};
 process.env.FARMPRO_DATA_DIR=root;process.env.FARMPRO_AUTH_SECRET='fixture-only-secret';
 await fs.writeFile(path.join(root,'users.json'),JSON.stringify(users));
 globalThis.fetch=(async(url,init)=>{
  const params=new URLSearchParams(init?.body as URLSearchParams);
  if(String(url).endsWith('/token')){adapter.providerCalls++;return Response.json({id_token:'mock-token'});}
  assert.ok(String(url).endsWith('/verify'));
  return Response.json({sub:'subject-a',iss:'https://access.line.me',aud:config.clientId,exp:Math.floor(Date.now()/1000)+60,nonce:params.get('nonce'),auth_time:Math.floor(Date.now()/1000)});
 }) as typeof fetch;
 const app=express();app.use(prefix,createLineBillingVerificationRouter({origin,config,sendCode:async(email,code)=>{adapter.mail.push({email,code});if(adapter.fail)throw Error('fixture mail fail');},...(payments?{testPayment:async(intent)=>({method:'bank' as const,testOnly:true as const,receipt:intent.id,amount:33000}),verifyTestCheckout:async()=>({testOnly:true as const,verified:true as const,amount:2750})}:{})}));
 const server=app.listen(0,'127.0.0.1');
 try{
  await once(server,'listening');const address=server.address();assert(address&&typeof address!=='string');
  const token=createToken(users[0] as unknown as AuthUser),other=createToken(users[1] as unknown as AuthUser);
  const call=async(suffix:string,o:{method?:string;token?:string|null;cookie?:string;origin?:string;body?:unknown}={})=>{
   const method=o.method||'POST';const h:Record<string,string>={Origin:o.origin??origin};
   if(o.token!==null)h.Authorization='Bearer '+(o.token??token);
   if(o.cookie)h.Cookie=o.cookie;
   if(method==='POST')h['Content-Type']='application/json';
   return original('http://127.0.0.1:'+address.port+prefix+suffix,{method,headers:h,redirect:'manual',...(method==='POST'?{body:JSON.stringify(o.body??{})}:{})});
  };
  await run({root,adapter,token,other,call});
 }finally{
  server.close();await once(server,'close'); globalThis.fetch=original;
  if(prev.dir===undefined)delete process.env.FARMPRO_DATA_DIR;else process.env.FARMPRO_DATA_DIR=prev.dir;
  if(prev.secret===undefined)delete process.env.FARMPRO_AUTH_SECRET;else process.env.FARMPRO_AUTH_SECRET=prev.secret;
  await fs.rm(root,{recursive:true,force:true});
 }
}
async function start(call:Parameters<Parameters<typeof fixture>[0]>[0]['call']){
 const r=await call('/start');assert.equal(r.status,200);
 assert.equal(r.headers.get('cache-control'),'no-store');
 const h=r.headers.get('set-cookie')!;assert.match(h,/Secure/i);assert.match(h,/HttpOnly/i);assert.match(h,/SameSite=Lax/i);assert.match(h,/Path=\/api\/auth\/line\/billing/i);
 const c=h.split(';')[0];const data=await r.json();assert.deepEqual(Object.keys(data),['authorizationUrl']);
 const state=new URL(data.authorizationUrl).searchParams.get('state')!;
 assert.ok(state);return {cookie:c,state};
}
async function callback(call:Parameters<Parameters<typeof fixture>[0]>[0]['call'],c:{state:string;cookie:string}){
 const r=await call('/callback?state='+c.state+'&code=fixture-code',{method:'GET',cookie:c.cookie});
 assert.equal(r.status,303);assert.equal(r.headers.get('location'),origin+'/account/line-billing?reauth=ok');
 assert.equal(r.headers.get('referrer-policy'),'no-referrer');
}
test('HTTP rejects cross origin, cookie-only, malformed and duplicate-cookie mutations',async()=>fixture(async({call,adapter})=>{
 assert.equal((await call('/start',{origin:'https://evil.example'})).status,403);
 assert.equal((await call('/start',{token:null})).status,401);
 assert.equal((await call('/start',{body:{unexpected:true}})).status,400);
 const c=await start(call);await callback(call,c);
 assert.equal((await call('/email/start',{cookie:c.cookie+'; '+c.cookie,body:{email:'x@example.test'}})).status,400);
 assert.equal(adapter.mail.length,0);
}));
test('HTTP callback, same-session mail confirmation, no code or browser secret leaked in JSON',async()=>fixture(async({call,adapter,other,root})=>{
 const c=await start(call);await callback(call,c);
 const r=await call('/email/start',{cookie:c.cookie,body:{email:'bill@example.test'}});
 assert.equal(r.status,200);assert.deepEqual(await r.json(),{sent:true});assert.equal(adapter.mail.length,1);
 const code=adapter.mail[0].code;
 assert.equal((await call('/email/confirm',{cookie:c.cookie,token:other,body:{code}})).status,400);
 const q=await call('/email/confirm',{cookie:c.cookie,body:{code}});assert.equal(q.status,200);const b=await q.json();assert.equal(b.verified,true);assert.equal(b.email,'bill@example.test');assert.equal(b.code,undefined);
 assert.match(q.headers.get('set-cookie')!,/Expires=/i);
 assert.equal((await call('/email/confirm',{cookie:c.cookie,body:{code}})).status,400);
 assert.deepEqual(JSON.parse(await fs.readFile(path.join(root,'users.json'),'utf8')),users);
}));
test('HTTP logout invalidates pending proof and fixed callbacks reject cross-browser state',async()=>fixture(async({call,adapter})=>{
 const c=await start(call);
 const wrong=await call('/callback?state='+c.state+'&code=x&returnTo=https://evil.example',{method:'GET'});
 assert.equal(wrong.status,303);assert.equal(wrong.headers.get('location'),origin+'/account/line-billing?reauth=failed');assert.equal(adapter.providerCalls,0);
 await callback(call,c);
 const r=await call('/logout',{cookie:c.cookie});assert.equal(r.status,200);assert.deepEqual(await r.json(),{revoked:true});
 assert.equal((await call('/start')).status,401);
 assert.equal((await call('/email/start',{cookie:c.cookie,body:{email:'x@example.test'}})).status,401);
 assert.equal(adapter.mail.length,0);
}));
test('mail failure does not leave a usable challenge or return provider details',async()=>fixture(async({call,adapter})=>{
 const c=await start(call);await callback(call,c);adapter.fail=true;
 const r=await call('/email/start',{cookie:c.cookie,body:{email:'x@example.test'}});
 assert.equal(r.status,503);assert.ok(!(await r.text()).includes('fixture mail fail'));
 assert.equal(adapter.mail.length,1);
 assert.equal((await call('/email/confirm',{cookie:c.cookie,body:{code:adapter.mail[0].code}})).status,401);
}));
test('unsafe or ordinary LINE callback origin is rejected when constructing adapter',()=>{
 const sendCode=async()=>{};
 assert.throws(()=>createLineBillingVerificationRouter({origin:'http://line-isolated.example',config,sendCode}),/CONFIG_INVALID/);
 assert.throws(()=>createLineBillingVerificationRouter({origin,config:{...config,redirectUri:origin+'/api/auth/line/callback'},sendCode}),/CONFIG_INVALID/);
});

test('payment HTTP endpoints require fresh confirmed browser and same session; no payment for disabled adapter',async()=>fixture(async({call,adapter,other,root})=>{
 const choice={method:'bank',plan:'standard'};
 const c=await start(call);await callback(call,c);
 assert.equal((await call('/payment/test',{cookie:c.cookie,body:choice})).status,400);
 const r=await call('/email/start',{cookie:c.cookie,body:{email:'bill@example.test'}});assert.equal(r.status,200);
 const confirmed=await call('/email/confirm',{cookie:c.cookie,body:{code:adapter.mail[0].code}});
 assert.equal((await confirmed.json()).testPaymentAvailable,true);
 assert.equal((await call('/payment/test',{cookie:c.cookie,token:other,body:choice})).status,400);
 assert.equal((await call('/payment/test',{cookie:c.cookie,body:{...choice,email:'tamper@example.test'}})).status,400);
 const a=await (await call('/payment/test',{cookie:c.cookie,body:choice})).json();
 const b=await (await call('/payment/test',{cookie:c.cookie,body:choice})).json();
 assert.equal(a.testOnly,true);assert.equal(a.receipt,b.receipt);
 assert.equal((await call('/payment/test',{cookie:c.cookie,body:{method:'card',plan:'standard'}})).status,400);
 await call('/logout',{cookie:c.cookie});
 assert.equal((await call('/payment/test',{cookie:c.cookie,body:choice})).status,401);
 assert.deepEqual(JSON.parse(await fs.readFile(path.join(root,'users.json'),'utf8')),users);
},true));

test('callback diagnostics allow only fixed failure categories and redact arbitrary provider data',()=>{
 assert.equal(lineBillingCallbackDiagnostic(new Error('LINE_REAUTHENTICATION_NOT_FRESH')),'LINE_REAUTHENTICATION_NOT_FRESH');
 assert.equal(lineBillingCallbackDiagnostic(new Error('BILLING_CALLBACK_COOKIE_MISSING')),'BILLING_CALLBACK_COOKIE_MISSING');
 for(const e of [new Error('provider response: private@example.test fake-code'),new Error('LINE_UNEXPECTED_SECRET'),{message:'LINE_TOKEN_EXCHANGE_FAILED'},null])
   assert.equal(lineBillingCallbackDiagnostic(e),'UNCLASSIFIED');
});
