/* @vitest-environment jsdom */
import 'fake-indexeddb/auto';
import { webcrypto, createHash } from 'node:crypto';
import { beforeEach, afterEach, it, expect, vi } from 'vitest';
import { createFarmProBackup } from '../storage/backup';
import { openFarmProDatabase,FARM_PRO_STORE_NAMES } from '../storage/db';
import { repairSourceHash,exactRepairStores } from './reviewedDeviceRepairPlan';
import { executeIsolatedDeviceUidMigration } from './animalUidDeviceExecution';
const farmId='synthetic-uid-execution-device',ownerId='test-owner';
const time='2026-01-01T00:00:00.000Z',revision='2026-01-01T00:00:00.001Z';
const calf={id:2,syncRecordId:'manual-calf:fixture',identificationNumber:'0000000001',birthday:'2025-01-01',cloudUpdatedAt:time};
const cow={id:2,syncId:'idn:0000000002',identificationNumber:'0000000002',birthday:'2020-01-01',cloudUpdatedAt:time};
const changes=[
  {ledger:'calves-sync.json',syncId:calf.syncRecordId,expectedRevision:time,revision,animalUid:'11111111-1111-4111-8111-111111111111'},
  {ledger:'cattle-record-sync.json',syncId:cow.syncId,expectedRevision:time,revision,animalUid:'22222222-2222-4222-8222-222222222222'},
];
const hash=(s:string)=>createHash('sha256').update(s).digest('hex');
const auth={id:ownerId,farmId,farmName:'Fixture',role:'owner',active:true,plan:'standard'};
const backup=()=>createFarmProBackup('test');
async function put(store:string,row:object){
  const db=await openFarmProDatabase();
  await new Promise<void>((resolve,reject)=>{const tx=db.transaction(store,'readwrite');tx.oncomplete=()=>resolve();tx.onabort=()=>reject(tx.error);tx.objectStore(store).put(row);});
}
async function receipt(overrides:Record<string,unknown>={}){
  const source=await repairSourceHash((await backup()).stores);
  return JSON.stringify({format:'farmpro-uid-execution-receipt-v1',farmId,ownerId,operationId:'fixture',phase:'committed',
    approvalSha256:'a'.repeat(64),sourceSha256:{pc:source,phone:source},changes,...overrides});
}
const apply=(raw:string)=>executeIsolatedDeviceUidMigration(raw,hash(raw),'pc',true);
beforeEach(async()=>{
  vi.stubGlobal('crypto',webcrypto);
  window.localStorage.clear();window.localStorage.setItem('farmpro.authUser',JSON.stringify(auth));window.localStorage.setItem('farmpro.authToken','fixture-token');
  const db=await openFarmProDatabase();
  await new Promise<void>((resolve,reject)=>{const tx=db.transaction(FARM_PRO_STORE_NAMES,'readwrite');tx.oncomplete=()=>resolve();tx.onabort=()=>reject(tx.error);
    for(const name of FARM_PRO_STORE_NAMES)tx.objectStore(name).clear();
    tx.objectStore('calves').put(calf);tx.objectStore('cattle').put(cow);
    tx.objectStore('sales').put({id:'sale',calfId:2,amount:500000});
    tx.objectStore('feedInventory').put({id:'feed',quantity:15,amount:3854});
    tx.objectStore('calvings').put({id:'birth',cowId:2});
  });
});
afterEach(()=>{vi.restoreAllMocks();vi.unstubAllGlobals();});
it('atomic approved update preserves 21-store contents except selected fields and receipt marker; replay never overwrites edits',async()=>{
  const before=await backup(),raw=await receipt();
  expect(await apply(raw)).toEqual({status:'applied',changes:2});
  const after=await backup();
  expect(after.stores.calves).toEqual([{...calf,animalUid:changes[0].animalUid,cloudUpdatedAt:revision}]);
  expect(after.stores.cattle).toEqual([{...cow,animalUid:changes[1].animalUid,cloudUpdatedAt:revision}]);
  for(const name of FARM_PRO_STORE_NAMES.filter(s=>!['calves','cattle','metadata'].includes(s)))expect(after.stores[name]).toEqual(before.stores[name]);
  expect(JSON.parse(window.localStorage.getItem('farmpro.isolatedUidArchive.'+farmId+'.fixture.pc')!).stores).toEqual(before.stores);
  await put('calves',{...after.stores.calves[0],name:'later edit'});
  expect(await apply(raw)).toEqual({status:'already-applied',changes:0});
  expect((await backup()).stores.calves[0].name).toBe('later edit');
});
it('rejects stale full-store source and unconfirmed or altered receipt',async()=>{
  const raw=await receipt();await put('sales',{id:'sale',amount:1});
  const before=exactRepairStores((await backup()).stores);
  await expect(apply(raw)).rejects.toThrow('CONFLICT');
  await expect(executeIsolatedDeviceUidMigration(raw,'0'.repeat(64),'pc',true)).rejects.toThrow('CONFLICT');
  await expect(executeIsolatedDeviceUidMigration(raw,hash(raw),'pc',false)).rejects.toThrow('CONFLICT');
  expect(exactRepairStores((await backup()).stores)).toBe(before);
});
it('rejects wrong owner, non-synthetic farm, pending writes, and duplicate official identity',async()=>{
  await expect(apply(await receipt({ownerId:'other'}))).rejects.toThrow('CONFLICT');
  await expect(apply(await receipt({farmId:'ordinary-farm'}))).rejects.toThrow('CONFLICT');
  await put('feedInventory',{id:'pending',cloudSyncPending:true});
  await expect(apply(await receipt())).rejects.toThrow('未送信');
  await put('feedInventory',{id:'pending',cloudSyncPending:false});
  await put('cattle',{...cow,id:3,identificationNumber:calf.identificationNumber});
  await expect(apply(await receipt())).rejects.toThrow('CONFLICT');
  expect((await backup()).stores.calves[0]).toEqual(calf);
});
it('failed second ledger write rolls back first and marker; same receipt can retry',async()=>{
  const raw=await receipt(),before=exactRepairStores((await backup()).stores);
  const original=IDBObjectStore.prototype.put;
  const mock=vi.spyOn(IDBObjectStore.prototype,'put').mockImplementation(function(this:IDBObjectStore,...args:Parameters<IDBObjectStore['put']>){
    if(this.name==='cattle')throw Error('injected');
    return original.apply(this,args);
  });
  await expect(apply(raw)).rejects.toThrow('injected');
  expect(exactRepairStores((await backup()).stores)).toBe(before);
  mock.mockRestore();
  expect(await apply(raw)).toEqual({status:'applied',changes:2});
});

it('local isolated actual server receipt to device adapter', async()=>{
  const fs=await import('node:fs/promises'), path=await import('node:path'), os=await import('node:os');
  const {runWithFarm}=await import('../../../server/src/farmContext');
  const {executeIsolatedAnimalUidMigration}=await import('../../../server/src/animalUidExecution');
  const root=await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()),'farmpro-uid-execution-'));
  const env=['FARMPRO_DATA_DIR','FARMPRO_ANIMAL_UID_EXECUTION_ISOLATED','FARMPRO_ANIMAL_UID_EXECUTION_FARM'] as const, previous=env.map(k=>process.env[k]);
  process.env[env[0]]=root;process.env[env[1]]='true';process.env[env[2]]=farmId;
  try {
    const dir=path.join(root,'farms',farmId);await fs.mkdir(dir,{recursive:true});
    await fs.writeFile(path.join(root,'farmpro-uid-execution-isolated.json'),JSON.stringify({format:'farmpro-uid-execution-isolated-v1',farmId}));
    const rows={'calves-sync.json':JSON.stringify([{...calf,id:calf.syncRecordId}]),'cattle-record-sync.json':JSON.stringify([{...cow,id:cow.syncId}])};
    for(const [name,raw] of Object.entries(rows))await fs.writeFile(path.join(dir,name),raw);
    const source=await repairSourceHash((await backup()).stores);
    const approval=JSON.stringify({format:'farmpro-uid-execution-approval-v1',farmId,ownerId,operationId:'fixture',sourceSha256:{pc:source,phone:source},
      cloudManifest:Object.fromEntries(Object.entries(rows).map(([name,raw])=>[name,hash(raw)])),
      selections:changes.map(({revision,...c})=>c)});
    await fs.writeFile(path.join(dir,'animal-uid-execution-approval.json'),approval,{mode:0o600});
    const result=await runWithFarm(farmId,()=>executeIsolatedAnimalUidMigration({farmId,ownerId,operationId:'fixture',approvalSha256:hash(approval),action:'commit'}));
    expect(result.phase).toBe('committed');expect(await apply(JSON.stringify(result))).toEqual({status:'applied',changes:2});
    const after=await backup();
    expect(after.stores.calves[0].animalUid).toBe(result.changes[0].animalUid);
    expect(after.stores.cattle[0].cloudUpdatedAt).toBe(result.changes[1].revision);
  } finally {
    for(const [i,k] of env.entries()){if(previous[i]===undefined)delete process.env[k];else process.env[k]=previous[i];}
    await fs.rm(root,{recursive:true,force:true});
  }
});

it('authenticated cloud receipt converges two isolated device databases after one device transaction fails',async()=>{
  const fs=await import('node:fs/promises'),path=await import('node:path'),os=await import('node:os');
  const {IDBFactory}=await import('fake-indexeddb');
  const {createToken}=await import('../../../server/src/authStore');
  const {executeAuthorizedIsolatedUidMigration}=await import('../../../server/src/animalUidExecution');
  const root=await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()),'farmpro-uid-execution-'));
  const env=['FARMPRO_DATA_DIR','FARMPRO_ANIMAL_UID_EXECUTION_ISOLATED','FARMPRO_ANIMAL_UID_EXECUTION_FARM'] as const,previous=env.map(k=>process.env[k]);
  process.env[env[0]]=root;process.env[env[1]]='true';process.env[env[2]]=farmId;
  const pcDB=await openFarmProDatabase(),pcBefore=await backup();
  const originalFactory=Object.getOwnPropertyDescriptor(window,'indexedDB');
  try{
    const dir=path.join(root,'farms',farmId);await fs.mkdir(dir,{recursive:true});
    const owner={...auth,email:'owner@example.invalid',name:'Fixture',role:'owner' as const,plan:'standard' as const};
    await fs.writeFile(path.join(root,'users.json'),JSON.stringify([owner]));
    const token=createToken(owner);window.localStorage.setItem('farmpro.authToken',token);
    await fs.writeFile(path.join(root,'farmpro-uid-execution-isolated.json'),JSON.stringify({format:'farmpro-uid-execution-isolated-v1',farmId}));
    const cloud={'calves-sync.json':JSON.stringify([{...calf,id:calf.syncRecordId}]),'cattle-record-sync.json':JSON.stringify([{...cow,id:cow.syncId}]),
      'sales-sync.json':'[{"id":"sale","amount":500000}]','feed-inventory-sync.json':'[{"id":"feed","quantity":15,"amount":3854}]'};
    for(const [name,raw] of Object.entries(cloud))await fs.writeFile(path.join(dir,name),raw);
    // Separate IDB factory and module-local connection, analogous to a different browser.
    Object.defineProperty(window,'indexedDB',{configurable:true,value:new IDBFactory()});
    vi.resetModules();
    const phoneStorage=await import('../storage/db'),phoneBackup=await import('../storage/backup');
    const phoneAdapter=await import('./animalUidDeviceExecution');
    const phoneDB=await phoneStorage.openFarmProDatabase();
    expect(phoneDB).not.toBe(pcDB);
    await new Promise<void>((resolve,reject)=>{
      const tx=phoneDB.transaction(FARM_PRO_STORE_NAMES,'readwrite');tx.oncomplete=()=>resolve();tx.onabort=()=>reject(tx.error);
      for(const name of FARM_PRO_STORE_NAMES)for(const row of pcBefore.stores[name]){
        const changed=name==='calves'?{...row,id:77}:name==='cattle'?{...row,id:99}:name==='sales'?{...row,calfId:77}:name==='calvings'?{...row,cowId:99}:row;
        tx.objectStore(name).put(changed);
      }
    });
    const phoneBefore=await phoneBackup.createFarmProBackup('test');
    const approval=JSON.stringify({format:'farmpro-uid-execution-approval-v1',farmId,ownerId,operationId:'two-devices',sourceSha256:{
      pc:await repairSourceHash(pcBefore.stores),phone:await repairSourceHash(phoneBefore.stores)},
      cloudManifest:Object.fromEntries(Object.entries(cloud).map(([name,raw])=>[name,hash(raw)])),
      selections:changes.map(({revision,...c})=>c)});
    await fs.writeFile(path.join(dir,'animal-uid-execution-approval.json'),approval,{mode:0o600});
    const result=await executeAuthorizedIsolatedUidMigration({token,confirmed:true,farmId,operationId:'two-devices',approvalSha256:hash(approval),action:'commit',
      deviceExports:{pc:JSON.stringify(pcBefore),phone:JSON.stringify(phoneBefore)}});
    const raw=JSON.stringify(result),sha=hash(raw);
    const original=IDBObjectStore.prototype.put;
    const failed=vi.spyOn(IDBObjectStore.prototype,'put').mockImplementation(function(this:IDBObjectStore,...args:Parameters<IDBObjectStore['put']>){
      if(this.name==='cattle')throw Error('phone interrupted');return original.apply(this,args);
    });
    try{
      await expect(phoneAdapter.executeIsolatedDeviceUidMigration(raw,sha,'phone',true)).rejects.toThrow('phone interrupted');
      expect(exactRepairStores((await phoneBackup.createFarmProBackup('test')).stores)).toBe(exactRepairStores(phoneBefore.stores));
    }finally{failed.mockRestore();}
    if(originalFactory)Object.defineProperty(window,'indexedDB',originalFactory);
    expect(await executeIsolatedDeviceUidMigration(raw,sha,'pc',true)).toEqual({status:'applied',changes:2});
    const pcAfter=await backup();
    expect(await phoneAdapter.executeIsolatedDeviceUidMigration(raw,sha,'phone',true)).toEqual({status:'applied',changes:2});
    const phoneAfter=await phoneBackup.createFarmProBackup('test');
    for(const name of ['calves','cattle'] as const){
      expect(pcAfter.stores[name][0].animalUid).toBe(phoneAfter.stores[name][0].animalUid);
      expect(pcAfter.stores[name][0].cloudUpdatedAt).toBe(phoneAfter.stores[name][0].cloudUpdatedAt);
      expect(pcAfter.stores[name][0].id).not.toBe(phoneAfter.stores[name][0].id);
    }
    for(const name of FARM_PRO_STORE_NAMES.filter(x=>!['calves','cattle','metadata'].includes(x))){
      expect(pcAfter.stores[name]).toEqual(pcBefore.stores[name]);
      expect(phoneAfter.stores[name]).toEqual(phoneBefore.stores[name]);
    }
    expect(await phoneAdapter.executeIsolatedDeviceUidMigration(raw,sha,'phone',true)).toEqual({status:'already-applied',changes:0});
    phoneDB.close();
  }finally{
    if(originalFactory)Object.defineProperty(window,'indexedDB',originalFactory);
    for(const [i,k] of env.entries()){if(previous[i]===undefined)delete process.env[k];else process.env[k]=previous[i];}
    await fs.rm(root,{recursive:true,force:true});
  }
});
