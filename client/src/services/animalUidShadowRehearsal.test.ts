import { describe, expect, it } from 'vitest';
import { IDBFactory } from 'fake-indexeddb';
import { prepareAnimalUidShadowRehearsal, type ShadowRehearsalState } from './animalUidShadowRehearsal';
import { resolveHistorySaleCalf, resolveHistoryCalvingCow, resolveLegacyHistoryAnimal } from './legacyHistoryAnimal';
import { resolveCalvingChild } from './calvingAnimalLink';
import { resolveSaleAnimal } from './saleAnimalLink';
import { resolveBoundBreedingCow } from './breedingAnimalLink';
import { resolveTreatmentAnimalLink } from './treatmentAnimalLink';
import { expenseAnimalMatchForLedger } from './expenseAnimalLink';
import { sumPortableFeedCosts } from './feedAllocationIdentity';

const farmId='synthetic-shadow-farm', at='2026-01-01T00:00:00.000Z', capturedAt='2026-01-02T00:00:00.000Z';
const calfSync='calving:synthetic-calving', cowSync='idn:0000000002';
const calfUid='11111111-1111-4111-8111-111111111111', cowUid='22222222-2222-4222-8222-222222222222';
const chosen=[{ledger:'calves' as const,syncId:calfSync,proposedUid:calfUid},{ledger:'cattle' as const,syncId:cowSync,proposedUid:cowUid}];
const base={createdAt:at,updatedAt:at,cloudUpdatedAt:at};
function fixture():ShadowRehearsalState {
  const snapshots=(['pc','phone','cloud'] as const).map((source,i)=>({
    source,farmId,complete:true,capturedAt,payloadScope:'full-raw-records' as const,
    calves:[{...base,id:source==='cloud'?calfSync:i===0?14:2,
      ...(source!=='cloud'?{syncRecordId:calfSync}:{}),identificationNumber:'0000000001',
      birthday:'2025-01-01',calfNumber:'0001',name:'架空子牛',calvingId:'synthetic-calving'}],
    cattle:[{...base,id:source==='cloud'?cowSync:i===0?3:14,
      ...(source!=='cloud'?{syncId:cowSync,cloudSyncPending:false}:{}),identificationNumber:'0000000002',
      birthday:'2020-01-01',earTag:'0002',name:'架空母牛'}],
  }));
  const histories=Object.fromEntries(snapshots.map(s=>[s.source,{
    sales:[{id:'sale-1',targetType:'子牛',calfId:String(s.calves[0].id),targetNumber:'0001',targetName:'架空子牛',
      birthday:'2025-01-01',saleDate:'2026-01-01',status:'販売済み',amount:500000,settlement:{total:480000}}],
    calvings:[{id:'synthetic-calving',cowId:'0002',cowName:'架空母牛',cattleId:String(s.cattle[0].id),
      calfId:String(s.calves[0].id),registeredToCalfLedger:true,actualCalvingDate:'2025-01-01'}],
    breeding:[{id:'b1',cowEarTag:'0002',cowName:'架空母牛',breedingDate:'2025-01-01'}],
    treatments:[{id:'t1',targetType:'成牛',targetNumber:'0002',targetName:'架空母牛',dose:2}],
    expenses:[{id:'e1',animalType:'cattle',animalId:String(s.cattle[0].id),animalEarTag:'0002',amount:1200}],
    feedInventory:[{id:'f1',transactionType:'出庫',transactionDate:'2026-01-01',costing:{allocations:[
      {animalType:'calf',animalId:String(s.calves[0].id),earTag:'0001',animalName:'架空子牛',allocatedCost:800}]}}],
    activityRecords:[{id:'a1',animalId:s.calves[0].id,animalSyncId:calfSync,note:'架空の活動'}],
    vaccines:[{id:'v1',animalId:s.cattle[0].id,animalSyncId:cowSync,cost:500}],
    futureUnknownStore:[{id:'future-1',arbitrary:{history:[1,2,3]}}],
  }])) as unknown as ShadowRehearsalState['histories'];
  return {scope:'synthetic-shadow-rehearsal-only',farmId,snapshots,histories,shadow:[]};
}
const row=(s:ShadowRehearsalState, source:'pc'|'phone'|'cloud'='pc', ledger:'calves'|'cattle'='calves')=>
  s.snapshots.find(x=>x.source===source)![ledger][0];
const prepare=(s:ShadowRehearsalState)=>prepareAnimalUidShadowRehearsal(s,chosen);
describe('separate shadow sidecar rehearsal: no live migration',()=>{
  it('stages 2 candidates across all three independent replicas, preserves originals and restores exact inputs',()=>{
    const s=fixture(), original=structuredClone(s), p=prepare(s), next=p.apply(s);
    expect(p.groupCount).toBe(2);expect(p.aliasCount).toBe(6);expect(p.canWriteProduction).toBe(false);
    expect(next.snapshots).toEqual(original.snapshots);expect(next.histories).toEqual(original.histories);
    expect(s).toEqual(original);expect(next.shadow).toHaveLength(6);
    expect(new Set(next.shadow.filter(a=>a.ledger==='calves').map(a=>a.proposedUid))).toEqual(new Set([calfUid]));
    expect(row(next).animalUid).toBeUndefined();
    const preview=p.preview(next,'pc','calves');expect(preview[0]).toMatchObject({id:14,animalUid:calfUid});
    preview[0].name='changed preview';expect(row(next).name).toBe('架空子牛');
    expect(p.restore(next)).toEqual(original);
    expect(p.restore(original)).toEqual(original);
    expect(p.apply(next)).toEqual(next);
  });
  it.each([0,1,2,3,4,5])('aborts safely at sidecar entry %s and retry is complete', n=>{
    const s=fixture(), before=structuredClone(s),p=prepare(s);
    expect(()=>p.apply(s,n)).toThrow();expect(s).toEqual(before);
    expect(p.apply(s).shadow).toHaveLength(6);
  });
  it('does not allow data changes between planning and application or restore',()=>{
    const s=fixture(),p=prepare(s),next=p.apply(s);
    const changed=structuredClone(s);row(changed).name='intervening update';
    expect(()=>p.apply(changed)).toThrow();
    const edited=structuredClone(next);(edited.histories.pc.sales[0] as any).amount=123;
    expect(()=>p.restore(edited)).toThrow();expect(edited.histories.pc.sales[0].amount).toBe(123);
    expect(()=>p.preview(edited,'pc','calves')).toThrow();
  });
  it('preserves old history and costs; preview portable links resolve despite PC/phone numeric collisions',()=>{
    const s=fixture(),p=prepare(s),next=p.apply(s);
    for(const src of ['pc','phone'] as const){
      const original=s.snapshots.find(x=>x.source===src)!,h=s.histories[src];
      const calves=p.preview(next,src,'calves'), cattle=p.preview(next,src,'cattle');
      const before=resolveHistorySaleCalf(h.sales[0],original.calves);
      expect(resolveHistorySaleCalf(h.sales[0],calves)?.id).toBe(before?.id);
      expect(resolveHistoryCalvingCow(h.calvings[0],cattle)?.id).toBe(original.cattle[0].id);
      expect(resolveCalvingChild(h.calvings[0],calves)?.id).toBe(original.calves[0].id);
      expect(resolveLegacyHistoryAnimal(cattle,'cattle',h.breeding[0].cowEarTag,h.breeding[0].cowName)?.id).toBe(original.cattle[0].id);
      expect(expenseAnimalMatchForLedger(h.expenses[0],cattle,'cattle',String(original.cattle[0].id),'0002')).toBe('match');
      expect(sumPortableFeedCosts(h.feedInventory as any,calves,'calf',String(original.calves[0].id),'0001')).toBe(800);
      const saleLink={...h.sales[0],targetAnimalUid:calfUid,targetAnimalSyncId:calfSync,targetAnimalKind:'calf'};
      expect(resolveSaleAnimal(saleLink,calves,'calf')?.id).toBe(original.calves[0].id);
      const cowLink={targetAnimalUid:cowUid,targetAnimalSyncId:cowSync,targetAnimalKind:'cattle'};
      expect(resolveBoundBreedingCow(cowLink,cattle)?.id).toBe(original.cattle[0].id);
      expect(resolveTreatmentAnimalLink(cowLink,{calves,cattle})?.animal.id).toBe(original.cattle[0].id);
      expect(resolveTreatmentAnimalLink({...cowLink,targetAnimalSyncId:calfSync},{calves,cattle})).toBeNull();
      expect(next.histories[src]).toEqual(h);
    }
    expect(p.restore(next)).toEqual(s);
  });
  it.each(['revision','business','pending','deleted','duplicate','promotion','unknown-field','timestamp-after-capture'] as const)('rejects %s during preflight', reason=>{
    const s=fixture(), r=row(s);
    if(reason==='revision')r.cloudUpdatedAt='2026-01-01T00:00:01.000Z';
    if(reason==='business')r.name='other';
    if(reason==='pending')r.cloudSyncPending=true;
    if(reason==='deleted')r.deletedAt=at;
    if(reason==='duplicate'){const a=s.snapshots.find(x=>x.source==='cloud')!;a.calves=[...a.calves,{...a.calves[0],id:'other-record',deletedAt:at}];}
    if(reason==='promotion')r.promotedCattleId=3;
    if(reason==='unknown-field')r.newBusinessField='changed';
    if(reason==='timestamp-after-capture')for(const x of s.snapshots)x.calves[0].cloudUpdatedAt='2027-01-01T00:00:00.000Z';
    expect(()=>prepare(s)).toThrow();expect(s.shadow).toEqual([]);
  });
  it('never merges promotion rows or resurrects deleted cloud duplicates',()=>{
    const s=fixture();
    for(const x of s.snapshots){x.cattle[0].identificationNumber='0000000001';x.cattle[0].birthday='2025-01-01';}
    expect(()=>prepare(s)).toThrow();
    const d=fixture(),cloud=d.snapshots.find(x=>x.source==='cloud')!;
    cloud.calves=[...cloud.calves,{...cloud.calves[0],id:'manual-calf:tombstone',deletedAt:at}];
    expect(()=>prepare(d)).toThrow();expect(cloud.calves[1].deletedAt).toBe(at);
  });
  it('rejects weak reference, missing history store and foreign farm',()=>{
    const s=fixture();(s.histories.pc.sales[0] as any).calfId='999';
    expect(()=>prepare(s)).toThrow();
    const m=fixture();delete (m.histories.pc as any).vaccines;expect(()=>prepare(m)).toThrow();
    const f=fixture();f.farmId='real-farm';expect(()=>prepare(f)).toThrow();
    const other=fixture();other.snapshots[0].farmId='synthetic-other';expect(()=>prepare(other)).toThrow();
  });
  it('rejects reused proposed UIDs and existing UIDs, including tombstones',()=>{
    const s=fixture();expect(()=>prepareAnimalUidShadowRehearsal(s,[chosen[0],{...chosen[1],proposedUid:calfUid}])).toThrow();
    expect(()=>prepareAnimalUidShadowRehearsal(s,[chosen[0],chosen[0]])).toThrow();
    const a=s.snapshots.find(x=>x.source==='cloud')!;
    a.cattle=[...a.cattle,{...a.cattle[0],id:'idn:0000000009',identificationNumber:'0000000009',animalUid:calfUid,deletedAt:at}];
    expect(()=>prepare(s)).toThrow();
  });
  it('proves isolated IndexedDB sidecar transaction abort, commit and removal without touching original stores',async()=>{
    const s=fixture(),p=prepare(s),next=p.apply(s),factory=new IDBFactory();
    const db=await new Promise<IDBDatabase>((resolve,reject)=>{
      const q=factory.open('synthetic-shadow-transaction-test',1);
      q.onupgradeneeded=()=>{q.result.createObjectStore('original');q.result.createObjectStore('shadow');};
      q.onsuccess=()=>resolve(q.result);q.onerror=()=>reject(q.error);
    });
    function txDone(t:IDBTransaction){return new Promise<void>((resolve,reject)=>{t.oncomplete=()=>resolve();t.onabort=()=>reject(t.error??new Error('aborted'));t.onerror=()=>reject(t.error);});}
    function all(store:string){return new Promise<unknown[]>((resolve,reject)=>{const q=db.transaction(store).objectStore(store).getAll();q.onsuccess=()=>resolve(q.result);q.onerror=()=>reject(q.error);});}
    try {
      let t=db.transaction('original','readwrite'), done=txDone(t);t.objectStore('original').put(s,'snapshot');await done;
      t=db.transaction('shadow','readwrite');done=txDone(t);t.objectStore('shadow').put(next.shadow[0],0);t.objectStore('shadow').put(next.shadow[1],1);t.abort();
      await expect(done).rejects.toThrow();expect(await all('shadow')).toEqual([]);expect(await all('original')).toEqual([s]);
      t=db.transaction('shadow','readwrite');done=txDone(t);next.shadow.forEach((alias,i)=>t.objectStore('shadow').put(alias,i));await done;
      expect(await all('shadow')).toEqual(next.shadow);expect(await all('original')).toEqual([s]);
      t=db.transaction('shadow','readwrite');done=txDone(t);next.shadow.forEach((_,i)=>t.objectStore('shadow').delete(i));await done;
      expect(await all('shadow')).toEqual([]);expect(await all('original')).toEqual([s]);expect(p.restore(next)).toEqual(s);
    } finally {db.close();}
  });
});

describe('extended history through guarded shadow proposal',()=>{
  it('previews a real-shaped activity reference only after applying, with no changes to any history',()=>{
    const s=fixture();
    for(const source of ['pc','phone','cloud'] as const) {
      Object.assign(row(s,source),{milkEndDate:'2025-04-01',weaningDate:'2025-05-01',motherSeparationDate:'2025-04-15',feedingMethod:'混合哺育',milkAmount:2});
      const h=s.histories[source] as unknown as Record<string,Record<string,unknown>[]>;
      h.activityRecords=[{id:'a1',activityType:'animal',animalKind:'calf',animalId:String(row(s,source).id),
        animalSyncId:calfSync,animalIdentificationNumber:'0000000001',animalEarTag:'0001',animalName:'架空子牛',animalBirthday:'2025-01-01'}];
      h.vaccines=[{id:'v1',targetType:'成牛',targetNumber:'0000000002',targetName:'架空母牛',vaccineCost:'500'}];
      h.blvTests=[];h.feedingAlertActions=[];h.fatteningTransitions=[];h.schedules=[];h.feedings=[];
    }
    const original=structuredClone(s),p=prepare(s);
    expect(()=>p.previewExtendedHistory(s,'pc')).toThrow();
    const staged=p.apply(s);
    for(const src of ['pc','phone','cloud'] as const) {
      const report=p.previewExtendedHistory(staged,src);
      expect(report.requiresReview).toBe(false);
      expect(report.findings.map(f=>f.animalUid)).toEqual([calfUid,cowUid]);
      expect(p.preview(staged,src,'calves')[0]).toMatchObject({animalUid:calfUid,milkEndDate:'2025-04-01',weaningDate:'2025-05-01',motherSeparationDate:'2025-04-15',feedingMethod:'混合哺育',milkAmount:2});
    }
    expect(staged.histories).toEqual(original.histories);
    expect(p.restore(staged)).toEqual(original);
    const changed=structuredClone(staged);(changed.histories.phone.activityRecords[0] as any).animalName='different';
    expect(()=>p.previewExtendedHistory(changed,'phone')).toThrow();
  });
});
