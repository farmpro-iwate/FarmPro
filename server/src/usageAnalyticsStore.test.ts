import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {UsageAnalyticsStore,usageKey,jstDay} from './usageAnalyticsStore';
const secret = 'fixture-secret-not-for-production-123456';
const key = usageKey(secret,'fixture-account');
const id = '22222222-2222-4222-8222-222222222222';
async function fixture(fn: (s: UsageAnalyticsStore, directory: string)=>Promise<void>) {
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'analytics-'));
  try {
    const dir=path.join(await fs.realpath(root),'usage-analytics');
    await fn(new UsageAnalyticsStore(dir),dir);
  } finally {await fs.rm(root,{recursive:true,force:true});}
}
test('JST day boundary',()=>{
  assert.equal(jstDay(Date.parse('2026-12-22T15:00:00Z')),jstDay(Date.parse('2026-12-23T14:59:59Z')));
  assert.notEqual(jstDay(Date.parse('2026-12-22T14:59:59Z')),jstDay(Date.parse('2026-12-22T15:00:00Z')));
});
test('default OFF creates no file, rejected grant and event create no file',()=>fixture(async(s,dir)=>{
  assert.deepEqual(await s.status(key),{enabled:false,version:1,generation:null});
  await assert.rejects(s.consent(key,true,100,false));
  assert.equal(await s.record(key,{kind:'record'},100,id,true),false);
  await assert.rejects(fs.stat(dir),{code:'ENOENT'});
}));
test('consent persists, parallel views deduplicate, revoke physically removes observations',()=>fixture(async(s,dir)=>{
  const grant=await s.consent(key,true,100,true);
  assert.ok(grant.generation);
  const restored=new UsageAnalyticsStore(dir);
  assert.equal((await restored.status(key)).generation,grant.generation);
  await Promise.all(Array.from({length:12},()=>restored.record(key,{kind:'standard-view',id},100,grant.generation!,true)));
  const raw=await fs.readFile(path.join(dir,'usage-v1.json'),'utf8');
  assert.equal(JSON.parse(raw).states[key].views.length,1);
  assert.ok(!raw.includes('fixture-account'));
  await restored.consent(key,false,100,false);
  assert.equal(await restored.record(key,{kind:'record'},100,grant.generation!,true),false);
  assert.deepEqual(JSON.parse(await fs.readFile(path.join(dir,'usage-v1.json'),'utf8')).states,{});
  const again=await restored.consent(key,true,101,true);
  assert.notEqual(again.generation,grant.generation);
  assert.equal(await restored.record(key,{kind:'record'},101,grant.generation!,true),false);
}));
test('prohibited payload and corrupt store fail closed rather than report zero',()=>fixture(async(s,dir)=>{
  const grant=await s.consent(key,true,100,true);
  await assert.rejects(s.record(key,{kind:'record',detail:'fixture'},100,grant.generation!,true));
  const file=path.join(dir,'usage-v1.json');
  await fs.writeFile(file,'{bad');
  await assert.rejects(s.status(key));
  await assert.rejects(s.summary([],100,7));
  assert.equal(await fs.readFile(file,'utf8'),'{bad');
}));
test('roster cleanup and retention delete stored observations',()=>fixture(async(s,dir)=>{
  const grant=await s.consent(key,true,100,true);
  await s.record(key,{kind:'record'},100,grant.generation!,true);
  await s.summary([{key,plan:'free',active:true,excluded:false}],190,7);
  const file=path.join(dir,'usage-v1.json');
  assert.equal(JSON.parse(await fs.readFile(file,'utf8')).states[key].recordDay,undefined);
  await s.summary([],190,7);
  assert.deepEqual(JSON.parse(await fs.readFile(file,'utf8')).states,{});
}));
test('symlink directory rejected without writing into target',()=>fixture(async(s,dir)=>{
  const target=path.join(path.dirname(dir),'unrelated');
  await fs.mkdir(target,{mode:0o700});
  await fs.symlink(target,dir);
  await assert.rejects(s.consent(key,true,100,true));
  assert.deepEqual(await fs.readdir(target),[]);
}));
test('invalid period and duplicate roster cannot delete existing consent',()=>fixture(async(s)=>{
  await s.consent(key,true,100,true);
  const a={key,plan:'free' as const,active:true,excluded:false};
  await assert.rejects(s.summary([],100,0));
  await assert.rejects(s.summary([a,a],100,7));
  assert.equal((await s.status(key)).enabled,true);
}));

test('server-only conversion requires consent, deduplicates users and is removed on revoke/expiry',()=>fixture(async(s,dir)=>{
  const paid={key,plan:'standard' as const,active:true,excluded:false};
  assert.equal(await s.recordConversion(key,100,true),false);
  await s.consent(key,true,100,true);
  assert.equal(await s.recordConversion(key,99,true),false);
  assert.equal(await s.recordConversion(key,100,false),false);
  assert.equal(await s.recordConversion(key,101,true),true);
  await s.recordConversion(key,101,true);
  await s.recordConversion(key,103,true);
  const summary=await s.summary([paid],103,7);
  assert.deepEqual(summary.metrics.standardConversions,{status:'measured',value:1});
  const raw=JSON.parse(await fs.readFile(path.join(dir,'usage-v1.json'),'utf8'));
  assert.deepEqual(raw.states[key].conversionDays,[101,103]);
  assert.deepEqual((await s.summary([paid],111,7)).metrics.standardConversions,{status:'unmeasured',value:null});
  await s.consent(key,false,111,false);
  assert.deepEqual((await s.summary([paid],111,90)).metrics.standardConversions,{status:'unmeasured',value:null});
}));
test('excluded or withdrawn account cannot contribute to conversions',()=>fixture(async(s)=>{
  await s.consent(key,true,100,true);
  await s.recordConversion(key,100,true);
  assert.deepEqual((await s.summary([{key,plan:'standard',active:true,excluded:true}],100,7)).metrics.standardConversions,{status:'unmeasured',value:null});
  assert.equal((await s.status(key)).enabled,false);
}));

test('scheduled expiry works while disabled without operator or an account roster',()=>fixture(async(s,dir)=>{
  await s.maintain(100,false,true);
  await assert.rejects(fs.stat(dir),{code:'ENOENT'});
  const grant=await s.consent(key,true,100,true);
  await s.record(key,{kind:'record'},100,grant.generation!,true);
  await s.record(key,{kind:'standard-view',id},100,grant.generation!,true);
  await s.recordConversion(key,100,true);
  await s.maintain(190,false,true,async()=>{throw Error('unavailable roster');});
  const raw=JSON.parse(await fs.readFile(path.join(dir,'usage-v1.json'),'utf8'));
  assert.equal(raw.states[key].recordDay,undefined);
  assert.deepEqual(raw.states[key].views,[]);
  assert.deepEqual(raw.states[key].conversionDays,[]);
  assert.equal(raw.coverageStartDay,null);
  assert.equal((await s.status(key)).enabled,true);
}));
test('complete validated roster cleanup removes withdrawn/excluded accounts; invalid roster cannot delete',()=>fixture(async(s)=>{
  await s.consent(key,true,100,true);
  const a={key,plan:'free' as const,active:true,excluded:false};
  await s.maintain(101,true,false,async()=>[a,a]);
  assert.equal((await s.status(key)).enabled,true);
  await s.maintain(101,true,false,async()=>[]);
  assert.equal((await s.status(key)).enabled,false);
}));
test('restart and pause break coverage; gap never appears as zero until a new complete period',()=>fixture(async(s)=>{
  await s.consent(key,true,100,true);
  const a={key,plan:'free' as const,active:true,excluded:false};
  for(let day=101;day<=106;day++) await s.maintain(day,true,false);
  assert.equal((await s.summary([a],106,7)).metrics.recordedLast7Days.value,0);
  await s.maintain(106,true,true);
  const restart=await s.summary([a],106,7);
  assert.equal(restart.coverageStartDay,107);
  assert.equal(restart.metrics.recordedLast7Days.value,null);
  assert.equal(restart.metrics.standardViews.value,null);
  await s.maintain(107,false,false);
  await s.maintain(108,true,false);
  assert.equal((await s.summary([a],108,7)).coverageStartDay,109);
  for(let day=109;day<=115;day++)await s.maintain(day,true,false);
  assert.equal((await s.summary([a],115,7)).metrics.recordedLast7Days.value,0);
  assert.equal((await s.summary([a],118,7)).metrics.recordedLast7Days.value,null);
  await s.maintain(118,true,false);
  assert.equal((await s.summary([a],118,7)).coverageStartDay,119);
}));

test('advance consent has no measurement start or coverage; activation starts without counting prior days',()=>fixture(async(s,dir)=>{
  const a={key,plan:'free' as const,active:true,excluded:false};
  const grant=await s.consent(key,true,100,true,false);
  assert.equal(await s.countConsentingFree([a],100),1);
  assert.equal(await s.countConsentingFree([{...a,excluded:true}],100),0);
  await s.maintain(108,false,true,async()=>[a]);
  const before=JSON.parse(await fs.readFile(path.join(dir,'usage-v1.json'),'utf8'));
  assert.equal(before.startDay,null);
  assert.equal(before.coverageStartDay,null);
  assert.equal(before.lastActiveDay,undefined);
  assert.deepEqual(before.states[key].views,[]);
  assert.equal(before.states[key].recordDay,undefined);
  await s.maintain(109,true,true,async()=>[a]);
  const after=await s.summary([a],109,7);
  assert.equal(after.startDay,109);
  assert.equal(after.coverageStartDay,110);
  assert.equal(after.metrics.recordedLast7Days.value,null);
  assert.equal(after.metrics.standardViews.value,null);
  assert.equal(await s.record(key,{kind:'record'},109,grant.generation!,true),true);
  await s.consent(key,false,109,false,false);
  assert.equal(await s.countConsentingFree([a],109),0);
}));
test('advance consent is removable while paused, including withdrawn and excluded accounts',()=>fixture(async(s,dir)=>{
  await s.consent(key,true,100,true,false);
  await s.maintain(101,false,false,async()=>[]);
  assert.equal((await s.status(key)).enabled,false);
  const after=JSON.parse(await fs.readFile(path.join(dir,'usage-v1.json'),'utf8'));
  assert.equal(after.startDay,null);
  assert.deepEqual(after.states,{});
}));
