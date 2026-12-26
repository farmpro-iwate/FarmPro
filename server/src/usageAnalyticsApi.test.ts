import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {createUsageApi,readUsageConfig,classifyUsageAccounts,UsageApiError,type UsageConfig} from './usageAnalyticsApi';
import {UsageAnalyticsStore} from './usageAnalyticsStore';
const env={FARMPRO_USAGE_ANALYTICS_SECRET:'fixture-distinct-secret-0123456789012345',
  FARMPRO_USAGE_REVIEWED_IDS:'real',FARMPRO_USAGE_EXCLUDED_IDS:'test',
  FARMPRO_USAGE_ANALYTICS_ENABLED:'true',FARMPRO_USAGE_NOTICE_VERSION:'1'};
const user={id:'real',operator:false}, admin={id:'operator',operator:true};
const rows=[
  {id:'real',farmId:'f1',active:true,plan:'free'},
  {id:'test',farmId:'f2',active:true,plan:'free'},
  {id:'unknown',farmId:'f3',active:true,plan:'free'},
  {id:'operator',farmId:'f4',active:true,plan:'free',email:'operator@example.invalid'},
];
const operator=(email:string)=>email==='operator@example.invalid';
const error=(status:number)=>(e:unknown)=>e instanceof UsageApiError && e.status===status;
async function fixture(config:UsageConfig|null, fn:(a:ReturnType<typeof createUsageApi>,dir:string)=>Promise<void>){
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'usage-api-'));
  try {
    const dir=path.join(await fs.realpath(root),'usage-analytics');
    await fn(createUsageApi({config,store:new UsageAnalyticsStore(dir),
      roster:async()=>classifyUsageAccounts(rows,config!,operator),now:()=>Date.parse('2026-12-23T00:00:00Z')}),dir);
  } finally {await fs.rm(root,{recursive:true,force:true});}
}
test('missing config, unannounced version, and overlapping registry are fail-closed',()=>{
  assert.equal(readUsageConfig({}),null);
  assert.equal(readUsageConfig({...env,FARMPRO_USAGE_REVIEWED_IDS:'real,test'}),null);
  assert.equal(readUsageConfig({...env,FARMPRO_USAGE_NOTICE_VERSION:'0'})?.enabled,false);
  assert.equal(readUsageConfig({...env,FARMPRO_AUTH_SECRET:env.FARMPRO_USAGE_ANALYTICS_SECRET}),null);
});
test('test, operator, and unreviewed accounts never eligible; unknown free is explicit',()=>{
  const c=classifyUsageAccounts(rows,readUsageConfig(env)!,operator);
  assert.deepEqual([...c.eligible],['real']);
  assert.equal(c.unknownFree,1);
  assert.equal(c.accounts.filter(a=>a.excluded).length,3);
  assert.throws(()=>classifyUsageAccounts([...rows,rows[0]],readUsageConfig(env)!,operator));
  // A LINE-only account has no email. Empty operator configuration must not
  // turn it into an operator or exclude it if otherwise reviewed.
  assert.deepEqual([...classifyUsageAccounts([rows[0]],readUsageConfig(env)!,e=>e==='').eligible],['real']);
});
test('unauthenticated and unauthorized calls rejected and no file created',()=>fixture(readUsageConfig(env),async(a,dir)=>{
  await assert.rejects(a.status(null),error(401));
  await assert.rejects(a.summary(user,7),error(403));
  await assert.rejects(a.consent({id:'test',operator:false},{enabled:true,version:1}),error(403));
  await assert.rejects(a.consent({id:'unknown',operator:false},{enabled:true,version:1}),error(403));
  await assert.rejects(fs.stat(dir),{code:'ENOENT'});
}));
test('no consent, forged target or detail rejected; valid consent and event only; revocation blocks old generation',()=>fixture(readUsageConfig(env),async(a)=>{
  assert.equal((await a.status(user)).enabled,false);
  await assert.rejects(a.consent(user,{enabled:true,version:1,userId:'test'}),error(400));
  const c=await a.consent(user,{enabled:true,version:1});
  await assert.rejects(a.event(user,{generation:c.generation,event:{kind:'record',detail:'fixture'}}),error(400));
  await assert.rejects(a.event(user,{generation:c.generation,event:{kind:'record'},userId:'test'}),error(400));
  assert.deepEqual(await a.event(user,{generation:c.generation,event:{kind:'snapshot',hasCattle:true,atLimit:false}}),{accepted:true});
  const s=await a.summary(admin,7);
  assert.equal(s.metrics.freeRegistered.value,null);
  assert.equal(s.unknownFree,1);
  assert.equal(s.metrics.cattleRegistered.value,1);
  assert.ok(!JSON.stringify(s).includes('f1'));
  await a.consent(user,{enabled:false,version:1});
  await assert.rejects(a.event(user,{generation:c.generation,event:{kind:'record'}}),error(409));
}));
test('feature flag OFF rejects new grants, accepts revoke, reports unmeasured',()=>fixture(readUsageConfig({...env,FARMPRO_USAGE_ANALYTICS_ENABLED:'false'}),async(a,dir)=>{
  await assert.rejects(a.consent(user,{enabled:true,version:1}),error(503));
  assert.equal((await a.consent(user,{enabled:false,version:1})).enabled,false);
  assert.equal((await a.summary(admin,7)).metrics.freeRegistered.value,null);
  await assert.rejects(fs.stat(dir),{code:'ENOENT'});
}));

test('consent-only reception requires published notice; accepts only eligible explicit opt-in without measurement',()=>fixture(readUsageConfig({...env,FARMPRO_USAGE_ANALYTICS_ENABLED:'false',FARMPRO_USAGE_CONSENT_RECEPTION_ENABLED:'true'}),async(a,dir)=>{
  const unannounced=readUsageConfig({...env,FARMPRO_USAGE_ANALYTICS_ENABLED:'false',FARMPRO_USAGE_CONSENT_RECEPTION_ENABLED:'true',FARMPRO_USAGE_NOTICE_VERSION:'0'});
  assert.equal(unannounced?.consentReception,false);
  assert.deepEqual(await a.status(user),{available:false,consentAvailable:true,enabled:false,version:1,generation:null});
  const first=await a.summary(admin,7);
  assert.equal('consentReceptionCount' in first && first.consentReceptionCount,0);
  assert.ok(Object.values(first.metrics).every(m=>m.status==='unmeasured'));
  await assert.rejects(fs.stat(dir),{code:'ENOENT'});
  await assert.rejects(a.consent({id:'test',operator:false},{enabled:true,version:1}),error(403));
  await assert.rejects(a.consent({id:'unknown',operator:false},{enabled:true,version:1}),error(403));
  const grant=await a.consent(user,{enabled:true,version:1});
  assert.equal(grant.enabled,true);
  assert.equal(grant.generation,null);
  assert.equal((await a.status(user)).generation,null);
  await assert.rejects(a.event(user,{generation:'22222222-2222-4222-8222-222222222222',event:{kind:'record'}}),error(503));
  const raw=JSON.parse(await fs.readFile(path.join(dir,'usage-v1.json'),'utf8'));
  assert.equal(raw.startDay,null);
  assert.equal(raw.coverageStartDay,undefined);
  assert.ok(Object.values(raw.states).every((v:any)=>v.views.length===0 && v.recordDay===undefined && v.snapshot===undefined && v.conversionDays===undefined));
  const accepted=await a.summary(admin,7);
  assert.equal('consentReceptionCount' in accepted && accepted.consentReceptionCount,1);
  assert.ok(Object.values(accepted.metrics).every(m=>m.status==='unmeasured'));
  await a.consent(user,{enabled:false,version:1});
  assert.equal((await a.status(user)).enabled,false);
  const revoked=await a.summary(admin,7);
  assert.equal('consentReceptionCount' in revoked && revoked.consentReceptionCount,0);
}));
