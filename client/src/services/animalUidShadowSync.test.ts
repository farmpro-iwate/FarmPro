// @vitest-environment node
import { afterEach,beforeEach,describe,expect,it,vi } from 'vitest';
import { IDBFactory } from 'fake-indexeddb';
import { shadowCloudCanonical, type ShadowReceipt, type ShadowManifest } from '../../../server/src/shared/animalUidShadowProtocol';
import type { ShadowRehearsalState } from './animalUidShadowRehearsal';
const auth=vi.hoisted(()=>({user:null as any,token:'fixture-token'}));
vi.mock('./authClient',()=>({getStoredAuthUser:()=>auth.user,getAuthToken:()=>auth.token}));
const farmId='synthetic-uid-sync-fixture',at='2026-01-01T00:00:00.000Z';
const calfUid='11111111-1111-4111-8111-111111111111',cowUid='22222222-2222-4222-8222-222222222222';
const op='33333333-3333-4333-8333-333333333333',clearOp='44444444-4444-4444-8444-444444444444';
const calfSync='calving:fixture',cowSync='idn:0000000002';
const selection=[{ledger:'calves' as const,syncId:calfSync,proposedUid:calfUid},{ledger:'cattle' as const,syncId:cowSync,proposedUid:cowUid}];
const key='animal-uid-shadow-rehearsal-v1';
const stores=['cattle','calves','sales','calvings','breedings','treatments','expenses','feedInventory','activityRecords',
  'vaccines','blvTests','feedingAlertActions','fatteningTransitions','schedules','feedings','photos'];
function fixture():ShadowRehearsalState {
  const snapshots=(['pc','phone','cloud'] as const).map((source,i)=>({
    source,farmId,complete:true,capturedAt:'2026-01-02T00:00:00.000Z',payloadScope:'full-raw-records' as const,
    calves:[{id:source==='cloud'?calfSync:i===0?14:2,...(source==='cloud'?{}:{syncRecordId:calfSync}),
      identificationNumber:'0000000001',birthday:'2025-01-01',calfNumber:'0001',name:'Fixture calf',calvingId:'fixture',
      milkAmount:2,milkEndDate:'2025-04-01',weaningDate:'2025-05-01',motherSeparationDate:'2025-04-15',
      createdAt:at,updatedAt:at,cloudUpdatedAt:at}],
    cattle:[{id:source==='cloud'?cowSync:i===0?3:14,...(source==='cloud'?{}:{syncId:cowSync,cloudSyncPending:false}),
      identificationNumber:'0000000002',birthday:'2020-01-01',earTag:'0002',name:'Fixture cow',
      createdAt:at,updatedAt:at,cloudUpdatedAt:at}],
  }));
  const histories=Object.fromEntries(snapshots.map(s=>[s.source,{
    sales:[],calvings:[],breeding:[],treatments:[],expenses:[{id:'expense',amount:1200}],
    feedInventory:[{id:'stock',quantity:8,totalPrice:800}],activityRecords:[{id:'a',activityType:'animal',animalKind:'calf',
      animalId:String(s.calves[0].id),animalSyncId:calfSync,animalIdentificationNumber:'0000000001',
      animalEarTag:'0001',animalName:'Fixture calf',animalBirthday:'2025-01-01'}],
    vaccines:[],blvTests:[],feedingAlertActions:[],fatteningTransitions:[],schedules:[],feedings:[],photos:[],settlements:[],
  }])) as unknown as ShadowRehearsalState['histories'];
  return {scope:'synthetic-shadow-rehearsal-only',farmId,snapshots,histories,shadow:[]};
}
let api:typeof import('./animalUidShadowSync'),db:IDBDatabase,review:ShadowRehearsalState;
let serverState:ShadowReceipt,cloudDigest:string,afterStage:(()=>Promise<void>)|undefined;
let fetchMock:ReturnType<typeof vi.fn>;
async function put(store:string,row:Record<string,unknown>) {
  await new Promise<void>((resolve,reject)=>{
    const tx=db.transaction(store,'readwrite');tx.objectStore(store).put(row);
    tx.oncomplete=()=>resolve();tx.onabort=()=>reject(tx.error);
  });
}
async function read(store:string):Promise<any[]> {
  return new Promise((resolve,reject)=>{
    const tx=db.transaction(store,'readonly'),r=tx.objectStore(store).getAll();
    r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error);
  });
}
const originals=async()=>Object.fromEntries(await Promise.all(stores.map(async s=>[s,await read(s)])));
async function device(source:'pc'|'phone') {
  // Use the real FarmPro schema/openFarmProDatabase with an independent IDB
  // factory, as two separate browser profiles would have.
  vi.resetModules();
  const map=new Map<string,string>();
  vi.stubGlobal('window',{indexedDB:new IDBFactory(),localStorage:{
    getItem:(k:string)=>map.get(k)??null,setItem:(k:string,v:string)=>map.set(k,v),removeItem:(k:string)=>map.delete(k)}});
  const mod=await import('../storage/db');api=await import('./animalUidShadowSync');db=await mod.openFarmProDatabase();
  const snapshot=review.snapshots.find(s=>s.source===source)!;
  for(const store of stores) {
    const rows=store==='cattle'||store==='calves'?snapshot[store]:review.histories[source][store==='breedings'?'breeding':store];
    for(const row of rows)await put(store,row);
  }
  return {api,db,window:globalThis.window};
}
function stage(source:'pc'|'phone'='pc') {return api.stageAnimalUidShadow({review,selected:selection,source,operationId:op,expectedGeneration:0});}
beforeEach(async()=>{
  auth.user={id:'fixture-owner',farmId,role:'owner',active:true,plan:'standard'};auth.token='fixture-token';
  review=fixture();afterStage=undefined;
  const cloud=review.snapshots.find(s=>s.source==='cloud')!;
  cloudDigest=[...new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(shadowCloudCanonical(cloud.cattle,cloud.calves,review.histories.cloud))))].map(b=>b.toString(16).padStart(2,'0')).join('');
  serverState={version:1,farmId,generation:0,manifest:null,lastOperationId:null};
  fetchMock=vi.fn(async (url:string,init:RequestInit)=>{
    expect(url).toBe('/api/animal-uid-migration/shadow');expect((init.headers as any).Authorization).toBe('Bearer fixture-token');
    if(init.method==='POST') {
      const cmd=JSON.parse(String(init.body));
      if(cmd.action==='stage') {
        const manifest=cmd.manifest as ShadowManifest;
        expect(manifest.cloudDigest).toBe(cloudDigest);
        expect(Object.keys(manifest).sort()).toEqual(['cloudDigest','entries','operationId']);
        expect(manifest.entries.every(e=>Object.keys(e).sort().join(',')==='ledger,proposedUid,revision,syncId')).toBe(true);
        serverState={version:1,farmId,generation:1,manifest,lastOperationId:op};await afterStage?.();
      }else serverState={version:1,farmId,generation:2,manifest:null,lastOperationId:clearOp,lastClearTarget:op};
    }
    return new Response(JSON.stringify({...serverState,cloudDigest,current:true}),{status:200});
  });
  vi.stubGlobal('fetch',fetchMock);await device('pc');
});
afterEach(()=>{db?.close();vi.unstubAllGlobals();});
describe('isolated sidecar using actual scoped FarmPro DB',()=>{
  it('stages/retries/clears only metadata and preserves all original business records',async()=>{
    const before=await originals(),result=await stage();
    expect(result.deviceSaved).toBe(true);expect(result.receipt.generation).toBe(1);
    const metadata=(await read('metadata')).find(r=>r.id===key);
    expect(metadata.entries.map((e:any)=>e.localId)).toEqual([14,3]);
    await stage();expect((await read('metadata')).filter(r=>r.id===key)).toHaveLength(1);
    expect(await originals()).toEqual(before);
    const cleared=await api.clearAnimalUidShadow({farmId,expectedGeneration:1,operationId:clearOp,targetOperationId:op});
    expect(cleared.deviceCleared).toBe(true);expect((await read('metadata')).find(r=>r.id===key)).toBeUndefined();
    expect(await originals()).toEqual(before);
  });
  it('same cloud mapping on independent PC/phone DBs despite numeric collisions',async()=>{
    const pc={api,db,window:globalThis.window};await stage();
    const pcMeta=(await read('metadata')).find(r=>r.id===key);
    const phone=await device('phone');await stage('phone');
    const phoneMeta=(await read('metadata')).find(r=>r.id===key);
    expect(phoneMeta.entries.map((e:any)=>e.localId)).toEqual([2,14]);
    expect(pcMeta.entries.map((e:any)=>e.proposedUid)).toEqual(phoneMeta.entries.map((e:any)=>e.proposedUid));
    expect(phone.db).not.toBe(pc.db);pc.db.close();
  });
  it('denies foreign farm or free/member before requests or metadata writes',async()=>{
    for(const user of [{...auth.user,farmId:'synthetic-other'},{...auth.user,plan:'free'},{...auth.user,role:'member'}]){
      const old=auth.user;auth.user=user;await expect(stage()).rejects.toThrow();auth.user=old;
    }
    expect(fetchMock).not.toHaveBeenCalled();expect((await read('metadata')).find(r=>r.id===key)).toBeUndefined();
  });
  it('local changed data stops before touching remote sidecar',async()=>{
    await put('expenses',{id:'expense',amount:999});const before=await originals();
    await expect(stage()).rejects.toThrow('SHADOW_SOURCE_CHANGED');expect(fetchMock).not.toHaveBeenCalled();
    expect(await originals()).toEqual(before);
  });
  it('local edit during cloud ACK leaves only cloud sidecar and no original rollback',async()=>{
    afterStage=()=>put('expenses',{id:'expense',amount:999});
    await expect(stage()).rejects.toThrow('クラウド試験用対応表は保存済み');
    expect(serverState.manifest?.operationId).toBe(op);
    expect((await read('metadata')).find(r=>r.id===key)).toBeUndefined();
    expect(await read('expenses')).toEqual([{id:'expense',amount:999}]);
    await api.clearAnimalUidShadow({farmId,expectedGeneration:1,operationId:clearOp,targetOperationId:op});
    expect(await read('expenses')).toEqual([{id:'expense',amount:999}]);
  });
  it('account changes during remote return cause fail-closed, no local metadata',async()=>{
    afterStage=async()=>{auth.token='other-token';};
    await expect(stage()).rejects.toThrow();expect((await read('metadata')).find(r=>r.id===key)).toBeUndefined();
  });
  it('missing history store and ambiguous feeding records cannot reach remote',async()=>{
    const history=review.histories.pc as unknown as Record<string,Record<string,unknown>[]>;
    delete history.photos;await expect(stage()).rejects.toThrow();history.photos=[];
    history.feedingAlertActions=[{id:'alert',calfId:'14',calfName:'Fixture calf'}];
    await expect(stage()).rejects.toThrow();expect(fetchMock).not.toHaveBeenCalled();
  });
  it('conflicting local sidecar is never overwritten',async()=>{
    const existing={id:key,version:1,farmId,operationId:clearOp,source:'pc'};await put('metadata',existing);
    await expect(stage()).rejects.toThrow('SHADOW_METADATA_CONFLICT');expect(fetchMock).not.toHaveBeenCalled();
    expect((await read('metadata')).find(r=>r.id===key)).toEqual(existing);
  });
});
