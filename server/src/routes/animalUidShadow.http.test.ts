import assert from 'node:assert/strict';
import { after,before,test } from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { once } from 'node:events';
import type { Server } from 'node:http';
import express from 'express';
import { createPasswordHash,createToken,type AuthUser,type FarmProUser } from '../authStore';
import { animalUidMigrationRouter } from './animalUidMigration';
import { shadowCloudHistoryFiles } from '../shared/animalUidShadowProtocol';
const envKeys=['FARMPRO_DATA_DIR','FARMPRO_AUTH_SECRET','NODE_ENV','FARMPRO_ANIMAL_UID_SHADOW_ISOLATED','FARMPRO_ANIMAL_UID_SHADOW_TEST_FARM'] as const;
const previous=Object.fromEntries(envKeys.map(k=>[k,process.env[k]]));
const farm='synthetic-uid-http',other='synthetic-uid-other',at='2026-01-01T00:00:00.000Z';
const op='11111111-1111-4111-8111-111111111111',clearOp='22222222-2222-4222-8222-222222222222',uid='33333333-3333-4333-8333-333333333333';
let root='',origin='',server:Server,tokens:string[]=[];
const cattle=[{id:'idn:0000000002',identificationNumber:'0000000002',earTag:'0002',name:'Fixture cow',birthday:'2020-01-01',createdAt:at,updatedAt:at,cloudUpdatedAt:at}];
const calves=[{id:'calving:fixture',calvingId:'fixture',identificationNumber:'0000000001',calfNumber:'0001',name:'Fixture calf',birthday:'2025-01-01',createdAt:at,updatedAt:at,cloudUpdatedAt:at,milkAmount:2,milkEndDate:'2025-03-01'}];
const file=(name:string,f=farm)=>path.join(root,'farms',f,name);
const sidecar='animal-uid-shadow-rehearsal-v1.json',marker='animal-uid-shadow-isolation.json';
const write=(name:string,value:unknown,f=farm)=>fs.writeFile(file(name,f),JSON.stringify(value));
const originals=async()=>Promise.all(['cattle-record-sync.json','calves-sync.json','sales-sync.json'].map(n=>fs.readFile(file(n),'utf8')));
async function seed() {
  await fs.rm(file('calves-sync.json'),{force:true});
  await write('cattle-record-sync.json',cattle);await write('calves-sync.json',calves);
  for(const name of Object.values(shadowCloudHistoryFiles))await write(name,[]);
  await write('sales-sync.json',[{id:'sale',amount:500000,settlement:{total:480000}}]);
  await write(marker,{version:1,scope:'synthetic-shadow-isolation',farmId:farm});
  await fs.rm(file(sidecar),{force:true});
}
before(async()=>{
  root=await fs.mkdtemp(path.join(os.tmpdir(),'farmpro-shadow-http-'));
  process.env.FARMPRO_DATA_DIR=root;process.env.FARMPRO_AUTH_SECRET='fixture-shadow-secret';
  process.env.NODE_ENV='test';process.env.FARMPRO_ANIMAL_UID_SHADOW_ISOLATED='true';process.env.FARMPRO_ANIMAL_UID_SHADOW_TEST_FARM=farm;
  const credentials=createPasswordHash('fixture-shadow-password');
  const users:FarmProUser[]=[
    {id:'owner',farmId:farm,plan:'standard' as const,role:'owner' as const},
    {id:'other-owner',farmId:other,plan:'pro' as const,role:'owner' as const},
    {id:'member',farmId:farm,plan:'pro' as const,role:'member' as const},
    {id:'free',farmId:farm,plan:'free' as const,role:'owner' as const},
  ].map(user=>({...user,farmName:'Fixture',name:'Fixture',email:user.id+'@example.invalid',active:true,...credentials}));
  await fs.writeFile(path.join(root,'users.json'),JSON.stringify(users));
  tokens=users.map(u=>createToken(u as AuthUser));
  await fs.mkdir(file('',farm),{recursive:true});await fs.mkdir(file('',other),{recursive:true});await seed();
  const app=express();app.use(express.json());app.use('/api/animal-uid-migration',animalUidMigrationRouter);
  server=app.listen(0,'127.0.0.1');await once(server,'listening');
  const address=server.address();assert(address&&typeof address!=='string');origin='http://127.0.0.1:'+address.port;
});
after(async()=>{
  server?.closeAllConnections();if(server)await new Promise<void>((resolve,reject)=>server.close(e=>e?reject(e):resolve()));
  for(const k of envKeys){if(previous[k]===undefined)delete process.env[k];else process.env[k]=previous[k];}
  if(root)await fs.rm(root,{recursive:true,force:true});
});
const call=(body?:unknown,user=0)=>fetch(origin+'/api/animal-uid-migration/shadow',{
  method:body===undefined?'GET':'POST',headers:{'Content-Type':'application/json',...(user<0?{}:{Authorization:'Bearer '+tokens[user]})},
  ...(body===undefined?{}:{body:JSON.stringify(body)})});
async function status(){const r=await call();assert.equal(r.status,200);return r.json() as Promise<any>;}
const proposal=(cloudDigest:string)=>({action:'stage',expectedGeneration:0,manifest:{operationId:op,cloudDigest,
  entries:[{ledger:'calves',syncId:'calving:fixture',proposedUid:uid,revision:at}]}});
const clear={action:'clear',expectedGeneration:1,operationId:clearOp,targetOperationId:op};
test('default OFF and explicit fixture/authorization boundary; no sidecar creation',async()=>{
  await seed();delete process.env.FARMPRO_ANIMAL_UID_SHADOW_ISOLATED;assert.equal((await call()).status,404);
  process.env.FARMPRO_ANIMAL_UID_SHADOW_ISOLATED='true';
  assert.equal((await call(undefined,-1)).status,401);
  for(const user of [1,2,3])assert.equal((await call(undefined,user)).status,403);
  await fs.rm(file(marker));assert.equal((await call()).status,403);await seed();
  assert.equal((await status()).generation,0);await assert.rejects(fs.access(file(sidecar)),{code:'ENOENT'});
});
test('authenticated HTTP stage, exact lost ACK retry, restart read and clear preserve source bytes',async()=>{
  await seed();const before=await originals(),s=await status(),p=proposal(s.cloudDigest);
  const r=await call(p);assert.equal(r.status,200);const saved=await r.json() as any;
  assert.equal(saved.generation,1);assert.equal(saved.current,true);
  assert.deepEqual(await (await call(p)).json(),saved);assert.deepEqual(await status(),saved);
  const bytes=await fs.readFile(file(sidecar),'utf8');
  const inconsistent=structuredClone(p);inconsistent.manifest.entries[0].proposedUid=clearOp;
  assert.equal((await call(inconsistent)).status,409);assert.equal(await fs.readFile(file(sidecar),'utf8'),bytes);
  const cleared=await call(clear);assert.equal(cleared.status,200);const receipt=await cleared.json();
  assert.deepEqual(await (await call(clear)).json(),receipt);
  assert.equal((await call({...clear,targetOperationId:uid})).status,409);
  assert.equal((await call(p)).status,409);assert.deepEqual(await originals(),before);
});
test('full cloud snapshot compare rejects intervening edits and stale mappings',async()=>{
  await seed();const s=await status(),p=proposal(s.cloudDigest);
  await write('calves-sync.json',[{...calves[0],milkAmount:3}]);assert.equal((await call(p)).status,409);
  const changed=await originals();assert.equal((await call(proposal((await status()).cloudDigest))).status,200);
  await write('cattle-record-sync.json',[{...cattle[0],name:'Changed'}]);
  assert.equal((await status()).current,false);assert.equal((await call(clear)).status,200);
  assert.equal((await originals())[1],changed[1]);
});
test('rejects duplicate, deleted, promoted and existing UID candidates, even with fresh cloud fingerprint',async()=>{
  for(const rows of [[{...calves[0],deletedAt:at}],[{...calves[0],promotedAt:at}],[{...calves[0],animalUid:uid}],
    [calves[0],{...calves[0],id:'calving:other',deletedAt:at}],[{...calves[0],cloudUpdatedAt:'2026-01-02T00:00:00.000Z'}]]) {
    await seed();await write('calves-sync.json',rows);const before=await originals();
    assert.equal((await call(proposal((await status()).cloudDigest))).status,409);assert.deepEqual(await originals(),before);
    await assert.rejects(fs.access(file(sidecar)),{code:'ENOENT'});
  }
});
test('concurrent competing proposals produce one winner; stale revision cannot overwrite it',async()=>{
  await seed();const s=await status(),p=proposal(s.cloudDigest),q=structuredClone(p);q.manifest.operationId=clearOp;
  const replies=await Promise.all([call(p),call(q)]);assert.deepEqual(replies.map(r=>r.status).sort(),[200,409]);
  assert.equal((await status()).generation,1);
});
test('missing, corrupt or symlinked ledger fails closed without touching sidecar',async()=>{
  await seed();await fs.rm(file('calves-sync.json'));assert.equal((await call()).status,409);
  await fs.writeFile(file('calves-sync.json'),'invalid');assert.equal((await call()).status,503);
  await fs.rm(file('calves-sync.json'));await fs.symlink(file('cattle-record-sync.json'),file('calves-sync.json'));
  assert.equal((await call()).status,503);await assert.rejects(fs.access(file(sidecar)),{code:'ENOENT'});
});

test('rejects a concurrent edit of a history or financial bundle even when animal ledgers are unchanged',async()=>{
  await seed();const p=proposal((await status()).cloudDigest);
  await write('sales-sync.json',[{id:'sale',amount:500001}]);assert.equal((await call(p)).status,409);
  const fresh=proposal((await status()).cloudDigest);await write('settlement-sync.json',[{settlement:{saleId:'sale',amount:500001},expenses:[]}]);
  assert.equal((await call(fresh)).status,409);
  await fs.rm(file('vaccines-sync.json'));assert.equal((await call()).status,409);
  await assert.rejects(fs.access(file(sidecar)),{code:'ENOENT'});
});
