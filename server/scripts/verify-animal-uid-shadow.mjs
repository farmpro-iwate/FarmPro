import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {createRequire} from 'node:module';
import express from 'express';
import {createPasswordHash,createToken} from '../src/authStore.ts';
import {animalUidMigrationRouter} from '../src/routes/animalUidMigration.ts';
import {shadowCloudHistoryFiles} from '../src/shared/animalUidShadowProtocol.ts';
const requireClient=createRequire(new URL('../../client/package.json',import.meta.url));
const {IDBFactory}=requireClient('fake-indexeddb');
const farmId='synthetic-local-http-e2e',at='2026-01-01T00:00:00.000Z',capture='2026-01-02T00:00:00.000Z';
const op='11111111-1111-4111-8111-111111111111',uid='22222222-2222-4222-8222-222222222222',clear='33333333-3333-4333-8333-333333333333';
const root=await fs.mkdtemp(path.join(os.tmpdir(),'farmpro-shadow-e2e-'));let server,db;const originalFetch=globalThis.fetch;
try{
  process.env.FARMPRO_DATA_DIR=root;process.env.FARMPRO_AUTH_SECRET='synthetic-only-e2e-auth';
  process.env.FARMPRO_ANIMAL_UID_SHADOW_ISOLATED='true';process.env.FARMPRO_ANIMAL_UID_SHADOW_TEST_FARM=farmId;process.env.NODE_ENV='test';
  const user={id:'fixture-owner',farmId,farmName:'Synthetic',name:'Fixture',email:'synthetic@example.invalid',role:'owner',plan:'standard',active:true,...createPasswordHash('synthetic-test-only')};
  await fs.writeFile(path.join(root,'users.json'),JSON.stringify([user]));
  const dir=path.join(root,'farms',farmId);await fs.mkdir(dir,{recursive:true});
  const snapshots=['pc','phone','cloud'].map((source,i)=>({source,farmId,complete:true,payloadScope:'full-raw-records',capturedAt:capture,
    cattle:[{id:source==='cloud'?'idn:0000000001':i+1,...(source==='cloud'?{}:{syncId:'idn:0000000001',cloudSyncPending:false}),
      identificationNumber:'0000000001',earTag:'0001',name:'Fixture cow',birthday:'2020-01-01',createdAt:at,updatedAt:at,cloudUpdatedAt:at}],calves:[]}));
  const histories=Object.fromEntries(snapshots.map(s=>[s.source,{
    ...Object.fromEntries(Object.keys(shadowCloudHistoryFiles).map(k=>[k,[]])),photos:[],
    expenses:[{id:'expense',amount:1200}],feedInventory:[{id:'stock',quantity:8,totalPrice:800}]}]));
  const review={scope:'synthetic-shadow-rehearsal-only',farmId,snapshots,histories,shadow:[]};
  const files={'animal-uid-shadow-isolation.json':{version:1,scope:'synthetic-shadow-isolation',farmId},
    'cattle-record-sync.json':snapshots[2].cattle,'calves-sync.json':snapshots[2].calves,
    ...Object.fromEntries(Object.entries(shadowCloudHistoryFiles).map(([k,name])=>[name,histories.cloud[k]]))};
  for(const [name,value] of Object.entries(files))await fs.writeFile(path.join(dir,name),JSON.stringify(value));
  const bytes=async()=>Promise.all(Object.keys(files).map(name=>fs.readFile(path.join(dir,name),'utf8')));const initial=await bytes();
  const app=express();app.use(express.json());app.use('/api/animal-uid-migration',animalUidMigrationRouter);
  server=app.listen(0,'127.0.0.1');await once(server,'listening');
  const origin='http://127.0.0.1:'+server.address().port;
  globalThis.fetch=(url,init)=>originalFetch(origin+url,init);
  const storage=new Map([['farmpro.authToken',createToken(user)],['farmpro.authUser',JSON.stringify(user)]]);
  globalThis.window={indexedDB:new IDBFactory(),localStorage:{getItem:k=>storage.get(k)??null,setItem:(k,v)=>storage.set(k,v),removeItem:k=>storage.delete(k)}};
  const {openFarmProDatabase}=await import('../../client/src/storage/db.ts');
  const api=await import('../../client/src/services/animalUidShadowSync.ts');
  db=await openFarmProDatabase();
  const stores=['cattle','calves','sales','calvings','breedings','treatments','expenses','feedInventory','activityRecords','vaccines','blvTests','feedingAlertActions','fatteningTransitions','schedules','feedings','photos'];
  await new Promise((resolve,reject)=>{const tx=db.transaction(stores,'readwrite');tx.oncomplete=resolve;tx.onabort=()=>reject(tx.error);
    for(const store of stores){const rows=store==='cattle'||store==='calves'?snapshots[0][store]:histories.pc[store==='breedings'?'breeding':store];for(const row of rows)tx.objectStore(store).put(row);}});
  const read=store=>new Promise((resolve,reject)=>{const req=db.transaction(store,'readonly').objectStore(store).getAll();req.onsuccess=()=>resolve(req.result);req.onerror=()=>reject(req.error);});
  const local=await Promise.all(stores.map(read));
  const args={review,selected:[{ledger:'cattle',syncId:'idn:0000000001',proposedUid:uid}],source:'pc',operationId:op,expectedGeneration:0};
  const result=await api.stageAnimalUidShadow(args);assert.equal(result.deviceSaved,true);assert.equal(result.receipt.generation,1);
  assert.equal((await read('metadata')).find(r=>r.id==='animal-uid-shadow-rehearsal-v1').entries[0].proposedUid,uid);
  assert.equal((await api.stageAnimalUidShadow(args)).receipt.generation,1);
  assert.equal((await api.getAnimalUidShadowStatus(farmId)).current,true);
  assert.equal((await api.clearAnimalUidShadow({farmId,expectedGeneration:1,operationId:clear,targetOperationId:op})).deviceCleared,true);
  assert.equal((await read('metadata')).find(r=>r.id==='animal-uid-shadow-rehearsal-v1'),undefined);
  assert.deepEqual(await Promise.all(stores.map(read)),local);assert.deepEqual(await bytes(),initial);
  console.log('PASS: actual client auth + FarmPro DB schema + HTTP router + server file store; stage, retry, status, clear; originals identical.');
} finally{
  db?.close();server?.closeAllConnections();if(server)await new Promise(resolve=>server.close(resolve));
  globalThis.fetch=originalFetch;await fs.rm(root,{recursive:true,force:true});
}
