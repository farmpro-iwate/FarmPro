import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import {createToken,type AuthUser} from '../authStore';
import {usageAnalyticsRouter} from './usageAnalytics';

test('HTTP analytics route: read-only auth, operator isolation, strict consent and no other data writes',async()=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'usage-http-'));
  const settings: Record<string,string> = {
    FARMPRO_DATA_DIR:await fs.realpath(root),
    FARMPRO_AUTH_SECRET:'fixture-auth-secret-not-production',
    FARMPRO_OPERATOR_EMAILS:'operator@example.invalid',
    FARMPRO_USAGE_ANALYTICS_SECRET:'fixture-analytics-secret-not-production-123456',
    FARMPRO_USAGE_REVIEWED_IDS:'real',
    FARMPRO_USAGE_EXCLUDED_IDS:'test',
    FARMPRO_USAGE_NOTICE_VERSION:'1',
    FARMPRO_USAGE_ANALYTICS_ENABLED:'false',
    FARMPRO_USAGE_CONSENT_RECEPTION_ENABLED:'false',
  };
  const previous=Object.fromEntries(Object.keys(settings).map(key=>[key,process.env[key]]));
  for(const [key,value] of Object.entries(settings)) process.env[key]=value;
  const users:AuthUser[]=['real','test','operator','newcomer'].map(id=>({
    id,farmId:'farm-'+id,farmName:'Fixture',name:'Fixture',email:id+'@example.invalid',
    role:'owner',active:true,plan:'free',
  }));
  const original=JSON.stringify(users.map(u=>({...u,passwordSalt:'fixture',passwordHash:'fixture'})));
  const app=express();
  app.use('/api/usage-analytics',usageAnalyticsRouter);
  const server=app.listen(0,'127.0.0.1');
  try{
    await fs.writeFile(path.join(root,'users.json'),original,{mode:0o600});
    await new Promise<void>((resolve,reject)=>{
      if(server.listening) resolve();
      else {server.once('listening',resolve);server.once('error',reject);}
    });
    const address=server.address();
    assert.ok(address && typeof address!=='string');
    const base='http://127.0.0.1:'+address.port+'/api/usage-analytics';
    const request=(route:string,index:number|null,body?:unknown)=>fetch(base+route,{
      method:body===undefined?'GET':'POST',
      headers:{...(index===null?{}:{Authorization:'Bearer '+createToken(users[index])}),
        ...(body===undefined?{}:{'Content-Type':'application/json'})},
      body:body===undefined?undefined:JSON.stringify(body),
      signal:AbortSignal.timeout(5000),
    });
    assert.equal((await request('/consent',null)).status,401);
    assert.equal((await request('/summary',0)).status,403);
    assert.equal((await request('/consent',0,{enabled:true,version:1})).status,503);
    assert.deepEqual(await fs.readdir(root),['users.json']);
    // Classify with collection still OFF. This creates only an independent
    // roster file, not consent or observations. Ordinary users cannot edit it.
    assert.equal((await request('/roster',0)).status,403);
    assert.equal((await request('/roster',0,{accountId:'newcomer',kind:'general',expected:'unreviewed'})).status,403);
    assert.equal((await request('/roster',2,{accountId:'operator',kind:'general',expected:'test'})).status,403);
    assert.equal((await request('/roster',2,{accountId:'test',kind:'general',expected:'test'})).status,403);
    assert.equal((await request('/roster',2,{accountId:'nonexistent',kind:'general',expected:'unreviewed'})).status,403);
    assert.equal((await request('/roster',2,{accountId:'newcomer',kind:'general',expected:'unreviewed',farmName:'private'})).status,400);
    assert.deepEqual(await fs.readdir(root),['users.json']);
    const entries=await (await request('/roster',2)).json() as {entries:{accountId:string;kind:string;locked:boolean}[]};
    assert.deepEqual(entries.entries.find(e=>e.accountId==='newcomer'),{accountId:'newcomer',kind:'unreviewed',locked:false});
    const change=(kind:string,expected:string)=>request('/roster',2,{accountId:'newcomer',kind,expected});
    assert.equal((await change('test','unreviewed')).status,200);
    const dir=path.join(root,'usage-analytics');
    assert.deepEqual(await fs.readdir(dir),['roster-v1.json']);
    assert.equal((await request('/consent',3,{enabled:true,version:1})).status,503);
    process.env.FARMPRO_USAGE_CONSENT_RECEPTION_ENABLED='true';
    const receipt=await request('/consent',0,{enabled:true,version:1});
    assert.equal(receipt.status,200);
    assert.equal((await receipt.json() as {generation:unknown}).generation,null);
    const receiptStatus=await (await request('/consent',0)).json() as {available:boolean;consentAvailable:boolean;enabled:boolean;generation:unknown};
    assert.deepEqual(receiptStatus,{available:false,consentAvailable:true,enabled:true,version:1,generation:null});
    assert.equal((await request('/event',0,{generation:'22222222-2222-4222-8222-222222222222',event:{kind:'record'}})).status,503);
    const receiptSummary=await (await request('/summary?periodDays=7',2)).json() as {consentReceptionCount:number;available:boolean;metrics:Record<string,{status:string}>};
    assert.equal(receiptSummary.consentReceptionCount,1);
    assert.equal(receiptSummary.available,false);
    assert.ok(Object.values(receiptSummary.metrics).every(m=>m.status==='unmeasured'));
    assert.equal((await request('/consent',0,{enabled:false,version:1})).status,200);
    process.env.FARMPRO_USAGE_CONSENT_RECEPTION_ENABLED='false';
    process.env.FARMPRO_USAGE_ANALYTICS_ENABLED='true';
    assert.equal((await request('/consent',1,{enabled:true,version:1})).status,403);
    let response=await request('/consent',0,{enabled:true,version:1});
    assert.equal(response.status,200);
    const grant=await response.json() as {generation:string};
    assert.equal((await request('/event',0,{generation:grant.generation,event:{kind:'snapshot',hasCattle:true,atLimit:false}})).status,200);
    assert.equal((await request('/event',0,{generation:grant.generation,event:{kind:'record',recordContent:'fixture'}})).status,400);
    response=await request('/summary?periodDays=7',2);
    assert.equal(response.status,200);
    const summary=await response.json() as {metrics:{freeRegistered:{value:number},cattleRegistered:{value:number}}};
    assert.equal(summary.metrics.freeRegistered.value,1);
    assert.equal(summary.metrics.cattleRegistered.value,1);
    assert.equal(response.headers.get('cache-control'),'no-store, no-cache, must-revalidate');
    const beforeClassification=JSON.parse(await fs.readFile(path.join(dir,'usage-v1.json'),'utf8'));
    assert.equal((await change('general','test')).status,200);
    assert.equal((await change('unreviewed','test')).status,409);
    assert.equal((await request('/event',3,{generation:grant.generation,event:{kind:'record'}})).status,409);
    const newGrant=await (await request('/consent',3,{enabled:true,version:1})).json() as {generation:string};
    assert.equal((await request('/event',3,{generation:newGrant.generation,event:{kind:'record'}})).status,200);
    const afterGeneral=await (await request('/summary?periodDays=7',2)).json() as typeof summary;
    assert.equal(afterGeneral.metrics.freeRegistered.value,2);
    // A stale conditional update or in-flight event cannot survive exclusion.
    const race=await Promise.all([change('test','general'),change('unreviewed','general')]);
    assert.deepEqual(race.map(r=>r.status).sort(),[200,409]);
    assert.equal((await request('/event',3,{generation:newGrant.generation,event:{kind:'record'}})).status,403);
    const current=await (await request('/roster',2)).json() as typeof entries;
    const kind=current.entries.find(e=>e.accountId==='newcomer')!.kind;
    assert.equal((await change('general',kind)).status,200);
    assert.equal((await request('/event',3,{generation:newGrant.generation,event:{kind:'record'}})).status,409);
    const raw=JSON.parse(await fs.readFile(path.join(dir,'usage-v1.json'),'utf8'));
    assert.deepEqual(raw.states,beforeClassification.states);
    assert.equal(raw.coverageStartDay,beforeClassification.coverageStartDay);
    assert.equal(raw.startDay,beforeClassification.startDay);
    assert.equal((await change('unreviewed','general')).status,200);
    const unknown=await (await request('/summary?periodDays=7',2)).json() as typeof summary & {unknownFree:number};
    assert.equal(unknown.metrics.freeRegistered.value,null);
    assert.equal(unknown.unknownFree,1);
    const rosterRaw=await fs.readFile(path.join(dir,'roster-v1.json'),'utf8');
    assert.ok(!rosterRaw.includes('newcomer')&&!rosterRaw.includes('farm-')&&!rosterRaw.includes('@'));
    assert.equal((await request('/consent',0,{enabled:false,version:1})).status,200);
    assert.equal((await request('/event',0,{generation:grant.generation,event:{kind:'record'}})).status,409);
    assert.equal(await fs.readFile(path.join(root,'users.json'),'utf8'),original);
    assert.deepEqual((await fs.readdir(root)).sort(),['usage-analytics','users.json']);
  }finally{
    await new Promise<void>((resolve,reject)=>server.close(e=>e?reject(e):resolve()));
    for(const [key,value] of Object.entries(previous)){
      if(value===undefined) delete process.env[key]; else process.env[key]=value;
    }
    await fs.rm(root,{recursive:true,force:true});
  }
});
