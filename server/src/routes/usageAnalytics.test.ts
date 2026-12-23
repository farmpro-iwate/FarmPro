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
  };
  const previous=Object.fromEntries(Object.keys(settings).map(key=>[key,process.env[key]]));
  for(const [key,value] of Object.entries(settings)) process.env[key]=value;
  const users:AuthUser[]=['real','test','operator'].map(id=>({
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
