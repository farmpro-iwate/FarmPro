import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {UsageRosterStore,withUsageOperation} from './usageAnalyticsRosterStore';
import {classifyUsageAccounts,createUsageApi,readUsageConfig,UsageApiError} from './usageAnalyticsApi';
import {UsageAnalyticsStore,usageKey} from './usageAnalyticsStore';

const secret='fixture-roster-key-not-production-123456789';
const config=readUsageConfig({FARMPRO_USAGE_ANALYTICS_SECRET:secret,FARMPRO_USAGE_REVIEWED_IDS:'fixed',
  FARMPRO_USAGE_EXCLUDED_IDS:'excluded',FARMPRO_USAGE_ANALYTICS_ENABLED:'true',FARMPRO_USAGE_NOTICE_VERSION:'1'})!;
const rows=['new','fixed','excluded','operator'].map(id=>({id,farmId:'f-'+id,active:true,plan:'free',email:id+'@example.invalid'}));
const operatorEmail=(email:string)=>email==='operator@example.invalid';
const admin={id:'operator',operator:true},user={id:'new',operator:false};
const key=usageKey(secret,user.id);
const status=(n:number)=>(e:unknown)=>e instanceof UsageApiError&&e.status===n;
async function run(fn:(root:string,roster:UsageRosterStore)=>Promise<void>){
  const temp=await fs.mkdtemp(path.join(os.tmpdir(),'usage-roster-test-'));
  const root=await fs.realpath(temp);
  try{await fn(root,new UsageRosterStore(root));}
  finally{await fs.rm(root,{recursive:true,force:true});}
}
test('managed registry is explicit, independent, restart-safe and stores HMAC enum only',()=>run(async(root,roster)=>{
  assert.equal((await roster.read()).size,0);
  assert.equal(classifyUsageAccounts(rows,config,operatorEmail).unknownFree,1);
  assert.deepEqual(await fs.readdir(root),[]);
  await roster.set(key,'general');
  const dir=path.join(root,'usage-analytics');
  assert.deepEqual(await fs.readdir(dir),['roster-v1.json']);
  const persisted=await fs.readFile(path.join(dir,'roster-v1.json'),'utf8');
  assert.deepEqual(JSON.parse(persisted),{version:1,entries:{[key]:'general'}});
  assert.ok(!persisted.includes('new')&&!persisted.includes('example.invalid'));
  const reopened=await new UsageRosterStore(root).read();
  assert.deepEqual([...classifyUsageAccounts(rows,config,operatorEmail,reopened).eligible],['new','fixed']);
  // Pinned reviewed, explicit test and operator remain immutable.
  await roster.set(usageKey(secret,'excluded'),'general');
  await roster.set(usageKey(secret,'operator'),'general');
  assert.deepEqual([...classifyUsageAccounts(rows,config,operatorEmail,await roster.read()).eligible],['new','fixed']);
  await roster.prune(new Set([key]));
  assert.deepEqual([...(await roster.read()).keys()],[key]);
  await roster.set(key,'unreviewed');
  assert.equal((await roster.read()).size,0);
}));
test('registry rejects unsafe directory/file and corrupt formats without resetting classification',()=>run(async(root,roster)=>{
  await roster.set(key,'test');
  const file=path.join(root,'usage-analytics','roster-v1.json');
  await fs.writeFile(file,'{"version":1,"entries":{"raw-id":"general"}}');
  await assert.rejects(roster.read(),/USAGE_ROSTER_UNAVAILABLE/);
  await assert.rejects(roster.set(key,'general'),/USAGE_ROSTER_UNAVAILABLE/);
  assert.equal(await fs.readFile(file,'utf8'),'{"version":1,"entries":{"raw-id":"general"}}');
  const other=path.join(root,'unrelated');
  await fs.writeFile(other,'unchanged');
  await fs.unlink(file);await fs.symlink(other,file);
  await assert.rejects(roster.read());
  assert.equal(await fs.readFile(other,'utf8'),'unchanged');
}));
test('managed classification is operator-only and serialized with grants/events; reclassification destroys old consent',()=>run(async(root,roster)=>{
  const store=new UsageAnalyticsStore(path.join(root,'usage-analytics'));
  const api=createUsageApi({config,store,rosterStore:roster,now:()=>Date.parse('2026-12-24T00:00:00Z'),
    roster:async()=>classifyUsageAccounts(rows,config,operatorEmail,await roster.read())});
  const change=(kind:string,expected:string)=>withUsageOperation(root,()=>api.classify(admin,{accountId:'new',kind,expected}));
  await assert.rejects(api.classifications(user),status(403));
  await assert.rejects(api.classify(user,{accountId:'new',kind:'general',expected:'unreviewed'}),status(403));
  await assert.rejects(api.classify(admin,{accountId:'fixed',kind:'test',expected:'general'}),status(403));
  await assert.rejects(api.consent(user,{enabled:true,version:1}),status(403));
  await change('general','unreviewed');
  assert.equal((await api.status(user)).enabled,false);
  const grant=await withUsageOperation(root,()=>api.consent(user,{enabled:true,version:1}));
  await withUsageOperation(root,()=>api.event(user,{generation:grant.generation,event:{kind:'record'}}));
  const before=await api.summary(admin,7);
  const results=await Promise.allSettled([change('test','general'),
    withUsageOperation(root,()=>api.event(user,{generation:grant.generation,event:{kind:'record'}}))]);
  assert.equal(results[0].status,'fulfilled');assert.equal(results[1].status,'rejected');
  assert.equal((await api.status(user)).enabled,false);
  await change('general','test');
  await assert.rejects(api.event(user,{generation:grant.generation,event:{kind:'record'}}),status(409));
  const after=await api.summary(admin,7);
  assert.equal(after.startDay,before.startDay);
  assert.ok('coverageStartDay' in after && 'coverageStartDay' in before);
  assert.equal(after.coverageStartDay,before.coverageStartDay);
  const newGrant=await api.consent(user,{enabled:true,version:1});
  assert.notEqual(newGrant.generation,grant.generation);
  await change('unreviewed','general');
  assert.equal((await api.summary(admin,7)).metrics.freeRegistered.value,null);
}));
