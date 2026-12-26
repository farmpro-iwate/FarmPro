import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { once } from 'node:events';
import type { Server } from 'node:http';
import express from 'express';
import { createPasswordHash, createToken, type AuthUser, type FarmProUser } from '../authStore';
import { requireAuth } from '../authMiddleware';
import { feedInventoryRouter } from './feedInventory';
import { feedingsRouter } from './feedings';
import { feedingGuideRouter } from './feedingGuide';
import { schedulesRouter } from './schedules';

const prior = { root:process.env.FARMPRO_DATA_DIR, secret:process.env.FARMPRO_AUTH_SECRET, mode:process.env.NODE_ENV };
let root='',origin='',server:Server,tokens:string[]=[];
const at='2026-12-26T00:00:00.000Z';
const routes=[['feed-inventory',feedInventoryRouter,'quantity'],['feedings',feedingsRouter,'amount'],['feeding-guide',feedingGuideRouter,'starterAmount'],['schedules',schedulesRouter,'title']] as const;
const request=(endpoint:string,method='GET',body?:unknown,headers:Record<string,string>={},session=0)=>
  fetch(origin+'/api/'+endpoint,{method,headers:{'Content-Type':'application/json',Authorization:'Bearer '+tokens[session],...headers},...(body===undefined?{}:{body:JSON.stringify(body)})});
const read=async(endpoint:string,session=0)=>{const r=await request(endpoint,'GET',undefined,{},session);assert.equal(r.status,200);return r.json() as Promise<Array<Record<string,any>>>};
const put=async(endpoint:string,body:unknown,headers:Record<string,string>={},session=0)=>{const r=await request(endpoint,'PUT',body,headers,session);assert.equal(r.status,200,await r.clone().text());return r.json() as Promise<Record<string,any>>};
const condition=(row:Record<string,any>)=>({'If-Match':JSON.stringify(row.cloudUpdatedAt)});
before(async()=>{
 root=await fs.mkdtemp(path.join(os.tmpdir(),'farmpro-revision-http-'));
 Object.assign(process.env,{FARMPRO_DATA_DIR:root,FARMPRO_AUTH_SECRET:'fixture-revision-only',NODE_ENV:'test'});
 const users:FarmProUser[]=['same-farm','same-farm','other-farm'].map((farmId,i)=>({id:'fixture-'+i,farmId,plan:'standard',farmName:'Fixture',name:'Fixture',email:'fixture-'+i+'@example.invalid',role:'owner',active:true,...createPasswordHash('fixture-only')}));
 tokens=users.map(user=>createToken(user as AuthUser));await fs.writeFile(path.join(root,'users.json'),JSON.stringify(users));
 const app=express();app.use(express.json());app.use('/api',requireAuth);
 for(const [name,router] of routes)app.use('/api/'+name,router);
 server=app.listen(0,'127.0.0.1');await once(server,'listening');
 const address=server.address();assert(address&&typeof address!=='string');origin='http://127.0.0.1:'+address.port;
});
after(async()=>{
 server?.closeAllConnections();if(server)await new Promise<void>((resolve,reject)=>server.close(error=>error?reject(error):resolve()));
 for(const [key,value] of [['FARMPRO_DATA_DIR',prior.root],['FARMPRO_AUTH_SECRET',prior.secret],['NODE_ENV',prior.mode]] as const){if(value===undefined)delete process.env[key];else process.env[key]=value;}
 if(root)await fs.rm(root,{recursive:true,force:true});
});
for(const [name,_router,field] of routes){
 test(name+': stable revisions, idempotent retries, same-farm conflicts, tombstones and other farm isolation',async()=>{
  const base=name+'/record-sync',url=base+'/fixture',payload={id:'fixture',createdAt:at,updatedAt:at,[field]:'10'};
  const created=await put(url,payload,{'If-None-Match':'*'});
  const repeated=await put(url,payload,{'If-None-Match':'*'},1);
  assert.deepEqual(repeated,created);
  assert.equal((await read(base,1))[0].cloudUpdatedAt,created.cloudUpdatedAt);
  await new Promise(r=>setTimeout(r,5));
  assert.equal((await read(base,1))[0].cloudUpdatedAt,created.cloudUpdatedAt);
  assert.equal((await request(url,'PUT',{...payload,[field]:'99'},{'If-None-Match':'*'})).status,409);
  const results=await Promise.all([request(url,'PUT',{...payload,[field]:'20'},condition(created)),request(url,'PUT',{...payload,[field]:'30'},condition(created),1)]);
  assert.deepEqual(results.map(r=>r.status).sort(),[200,409]);
  const winner=await results.find(r=>r.status===200)!.json() as Record<string,any>;
  assert.ok(['20','30'].includes(winner[field]));
  assert.equal((await request(url,'DELETE',undefined,condition(created),1)).status,409);
  assert.equal((await request(url,'PUT',{...payload,[field]:'40'},{'If-Match':'bad'})).status,400);
  assert.deepEqual((await read(base))[0],winner);
  const replay=await put(url,{...payload,[field]:winner[field]},condition(created),1);
  assert.deepEqual(replay,winner);
  const custom=await put(url,{...payload,[field]:'99'},{'If-None-Match':'*'},2);
  assert.equal(custom[field],'99');
  const deletion=await request(url,'DELETE',undefined,condition(winner),1);assert.equal(deletion.status,200);
  const tombstone=await deletion.json() as Record<string,any>;assert.ok(tombstone.deletedAt);
  assert.equal((await request(url,'PUT',payload,condition(winner))).status,409);
  assert.equal((await request(url,'PUT',payload)).status,409);
  const deleteReplay=await request(url,'DELETE',undefined,condition(winner));assert.equal(deleteReplay.status,200);
  assert.deepEqual(await deleteReplay.json(),tombstone);
  assert.deepEqual((await read(base))[0],tombstone);
  assert.deepEqual((await read(base,2))[0],custom);
  // The old client can still create and update an unrelated live record;
  // removing that compatibility needs a coordinated client rollout.
  const legacy=base+'/legacy';
  await put(legacy,{...payload,id:'legacy'});
  assert.equal((await put(legacy,{...payload,id:'legacy',[field]:'50'}))[field],'50');
 });
}
