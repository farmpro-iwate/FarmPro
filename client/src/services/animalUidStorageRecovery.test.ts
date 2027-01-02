// @vitest-environment node
// Isolated protocol prototype: real IndexedDB transaction API (fake-indexeddb
// implementation) and temporary server files, no application entry point.
// Not a production writer, auth gate, multi-process lock or distributed commit.
import { IDBFactory } from 'fake-indexeddb';
import { mkdtemp, readFile, writeFile, rename, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { isDeepStrictEqual as equal } from 'node:util';
import { describe, expect, it } from 'vitest';
import { prepareAnimalUidShadowRehearsal, type ShadowRehearsalState } from './animalUidShadowRehearsal';
import { validateAnimalUidWrite } from '../../../server/src/animalUidWriteGuard';

type Row=Record<string,unknown>&{id:string|number};
type Stores=Record<string,Row[]>;
type Source='pc'|'phone'|'cloud';
const sources=['cloud','pc','phone'] as const;
const names=['activityRecords','blvTests','breedings','calvings','calves','cattle','expenses','fatteningTransitions','feedInventory','feedingAlertActions','feedingGuide','feedings','masters','metadata','photos','sales','schedules','settings','supplyInventory','treatments','vaccines'];
const uid='11111111-1111-4111-8111-111111111111';
const sync='idn:0000000001', at='2026-01-01T00:00:00.000Z';
const farmId='synthetic-storage-recovery';
const snapshots=sources.map(source=>({source,farmId,capturedAt:'2026-01-02T00:00:00.000Z',complete:true,payloadScope:'full-raw-records' as const,
  cattle:[{id:source==='cloud'?sync:source==='pc'?1:9,...(source==='cloud'?{}:{syncId:sync,cloudSyncPending:false}),
    name:'Fixture',identificationNumber:'0000000001',earTag:'0001',birthday:'2020-01-01',createdAt:at,updatedAt:at,cloudUpdatedAt:at}],
  calves:[]}));
const histories=Object.fromEntries(sources.map(source=>[source,Object.fromEntries(
  [...names.filter(n=>n!=='cattle'&&n!=='calves'),'breeding'].map(n=>[n,n==='expenses'?[{id:'e',amount:1200}]:n==='feedInventory'?
  [{id:'i',quantity:15,amount:3854}]:n==='sales'?[{id:'s',targetType:'成牛',amount:500000}]:[]]))])) as unknown as ShadowRehearsalState['histories'];
const original:ShadowRehearsalState={scope:'synthetic-shadow-rehearsal-only',farmId,snapshots,histories,shadow:[]};
function proposal(){
  const p=prepareAnimalUidShadowRehearsal(original,[{ledger:'cattle',syncId:sync,proposedUid:uid}]), staged=p.apply(original);
  const before={} as Record<Source,Stores>, after={} as Record<Source,Stores>;
  for(const source of sources){
    const s=snapshots.find(x=>x.source===source)!;
    before[source]=Object.fromEntries(names.map(n=>[n,n==='cattle'?s.cattle:n==='calves'?s.calves:histories[source][n]])) as Stores;
    after[source]={...structuredClone(before[source]),cattle:p.preview(staged,source,'cattle') as Row[]};
  }
  return {op:'synthetic-operation-1',farmId,before,after};
}
type Journal=ReturnType<typeof proposal>;
const fail=()=>new Error('stale or invalid isolated state');
function open(factory:InstanceType<typeof IDBFactory>,name:string):Promise<IDBDatabase>{
  return new Promise((resolve,reject)=>{
    const r=factory.open(name,1);r.onupgradeneeded=()=>names.forEach(n=>r.result.createObjectStore(n,{keyPath:'id'}));
    r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error);
  });
}
function transact(db:IDBDatabase,mode:IDBTransactionMode,fn:(tx:IDBTransaction,current:Stores)=>void):Promise<void>{
  return new Promise((resolve,reject)=>{
    const tx=db.transaction(names,mode);const current={} as Stores;let left=names.length;let reason:unknown;
    tx.oncomplete=()=>resolve();tx.onabort=()=>reject(reason||tx.error||fail());tx.onerror=()=>{};
    for(const n of names){
      const req=tx.objectStore(n).getAll();
      req.onsuccess=()=>{current[n]=req.result;if(--left===0){try{fn(tx,current);}catch(e){reason=e;tx.abort();}}};
    }
  });
}
async function readDb(db:IDBDatabase){
  let value:Stores|undefined;await transact(db,'readonly',(_tx,current)=>{value=current;});return value!;
}
async function seed(db:IDBDatabase,value:Stores){
  await transact(db,'readwrite',(tx)=>{for(const n of names)for(const r of value[n])tx.objectStore(n).add(r);});
}
async function changeDb(db:IDBDatabase,from:Stores,to:Stores,interrupt=false){
  await transact(db,'readwrite',(tx,current)=>{
    if(equal(current,to))return;
    if(!equal(current,from))throw fail();
    for(const ledger of ['cattle','calves'])for(const row of to[ledger]){
      const old=from[ledger].find(r=>r.id===row.id);
      if(!old)throw fail();
      if(!equal(old,row))tx.objectStore(ledger).put(row);
    }
    if(interrupt)throw new Error('device transaction interrupted');
  });
}
async function save(path:string,value:unknown){
  await writeFile(path+'.next',JSON.stringify(value),{mode:0o600});await rename(path+'.next',path);
}
async function withFixture(run:(h:{
  journal:Journal; get:(s:Source)=>Promise<Stores>; reopen:(s:'pc'|'phone')=>Promise<void>;
  apply:(direction:'forward'|'rollback',stopAfter?:Source,abortDevice?:Source)=>Promise<void>;
  edit:(s:Source)=>Promise<void>; journalExists:()=>Promise<boolean>;
})=>Promise<void>){
  const folder=await mkdtemp(join(tmpdir(),'farmpro-uid-storage-'));
  const cloud=join(folder,'cloud.json'), log=join(folder,'intent.json');
  const factory=new IDBFactory();const db={pc:await open(factory,'synthetic-pc'),phone:await open(factory,'synthetic-phone')};
  const journal=proposal();
  const get=(s:Source)=>s==='cloud'?readFile(cloud,'utf8').then(x=>JSON.parse(x) as Stores):readDb(db[s]);
  const reopen=async(s:'pc'|'phone')=>{db[s].close();db[s]=await open(factory,'synthetic-'+s);};
  const journalExists=()=>readFile(log,'utf8').then(()=>true,()=>false);
  try{
    await seed(db.pc,journal.before.pc);await seed(db.phone,journal.before.phone);await save(cloud,journal.before.cloud);
    // All operations are serial in this harness. Durable intent is written
    // first, before any participant write. A restart reconstructs progress
    // from exact whole-store before/after states instead of trusting an ACK.
    const apply=async(direction:'forward'|'rollback',stopAfter?:Source,abortDevice?:Source)=>{
      let intent:Journal;
      if(await journalExists()) intent=JSON.parse(await readFile(log,'utf8'));
      else{
        if(direction!=='forward')throw fail();
        for(const s of sources)if(!equal(await get(s),journal.before[s]))throw fail();
        await save(log,journal);intent=JSON.parse(await readFile(log,'utf8'));
      }
      if(!equal(intent,journal))throw fail();
      const from=direction==='forward'?intent.before:intent.after,to=direction==='forward'?intent.after:intent.before;
      for(const s of sources){const value=await get(s);if(!equal(value,from[s])&&!equal(value,to[s]))throw fail();}
      for(const s of sources){
        if(s==='cloud'){
          const value=await get(s);if(!equal(value,from[s])&&!equal(value,to[s]))throw fail();
          if(!equal(value,to[s]))await save(cloud,to[s]);
        }else await changeDb(db[s],from[s],to[s],abortDevice===s);
        if(stopAfter===s)throw new Error('interrupted after '+s);
      }
    };
    const edit=async(s:Source)=>{
      if(s==='cloud'){const v=await get(s);v.expenses.push({id:'new',amount:50});await save(cloud,v);}
      else await transact(db[s],'readwrite',tx=>{tx.objectStore('expenses').add({id:'new',amount:50});});
    };
    await run({journal,get,reopen,apply,edit,journalExists});
  }finally{db.pc.close();db.phone.close();await rm(folder,{recursive:true,force:true});}
}
describe('synthetic separate-storage UID recovery protocol',()=>{
  it('recovers after cloud commit before either device; reopens and retries without duplicates',async()=>{
    await withFixture(async h=>{
      await expect(h.apply('forward','cloud')).rejects.toThrow('interrupted');
      expect(await h.journalExists()).toBe(true);
      expect(await h.get('cloud')).toEqual(h.journal.after.cloud);
      expect(await h.get('pc')).toEqual(h.journal.before.pc);
      await h.reopen('pc');await h.reopen('phone');
      await h.apply('forward');await h.apply('forward');
      for(const s of sources)expect(await h.get(s)).toEqual(h.journal.after[s]);
      // A legacy writer without revision still cannot overwrite the new UID.
      const row=h.journal.after.cloud.cattle[0] as {id:string;animalUid:string};
      expect(()=>validateAnimalUidWrite([row],{id:row.id},row,{createOnly:false})).toThrow('ANIMAL_UID_PRECONDITION_REQUIRED');
    });
  });
  it('aborts the entire device transaction, then retries from durable intent',async()=>{
    await withFixture(async h=>{
      await expect(h.apply('forward',undefined,'pc')).rejects.toThrow('device transaction interrupted');
      expect(await h.get('pc')).toEqual(h.journal.before.pc);
      expect(await h.get('phone')).toEqual(h.journal.before.phone);
      expect(await h.get('cloud')).toEqual(h.journal.after.cloud);
      await h.reopen('pc');await h.apply('forward');
      for(const s of sources)expect(await h.get(s)).toEqual(h.journal.after[s]);
    });
  });
  it('rolls back only exact partial states, preserving all 21 stores',async()=>{
    await withFixture(async h=>{
      await expect(h.apply('forward','pc')).rejects.toThrow('interrupted');
      await expect(h.apply('rollback','cloud')).rejects.toThrow('interrupted');
      await h.reopen('pc');await h.apply('rollback');await h.apply('rollback');
      for(const s of sources)expect(await h.get(s)).toEqual(h.journal.before[s]);
    });
  });
  it('refuses stale preflight without writing intent or any participant',async()=>{
    await withFixture(async h=>{
      await h.edit('phone');const changed=await h.get('phone');
      await expect(h.apply('forward')).rejects.toThrow('stale');
      expect(await h.journalExists()).toBe(false);
      expect(await h.get('phone')).toEqual(changed);
      for(const s of ['cloud','pc'] as const)expect(await h.get(s)).toEqual(h.journal.before[s]);
    });
  });
  it('holds resume and rollback if an intervening ordinary edit exists',async()=>{
    await withFixture(async h=>{
      await expect(h.apply('forward','pc')).rejects.toThrow('interrupted');
      await h.edit('phone');const changed=await h.get('phone');
      await expect(h.apply('forward')).rejects.toThrow('stale');
      await expect(h.apply('rollback')).rejects.toThrow('stale');
      expect(await h.get('phone')).toEqual(changed);
      for(const s of ['cloud','pc'] as const)expect(await h.get(s)).toEqual(h.journal.after[s]);
    });
  });
});
