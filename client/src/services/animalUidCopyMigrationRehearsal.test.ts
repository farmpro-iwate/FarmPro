// @vitest-environment node
// An isolated file-backed migration rehearsal, NOT a production migration writer.
// No network, real farm files, live IndexedDB or migration API is accessed.
import { mkdtemp, readFile, writeFile, rename, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { prepareAnimalUidShadowRehearsal, type ShadowRehearsalState } from './animalUidShadowRehearsal';
import { planAnimalUidMigration } from './animalUidMigrationPlan';
import { assertAnimalUidWrite } from './animalUidIdentity';
import { validateAnimalUidWrite } from '../../../server/src/animalUidWriteGuard';
import { resolveHistorySaleCalf, resolveHistoryCalvingCow } from './legacyHistoryAnimal';
import { resolveCalvingChild } from './calvingAnimalLink';
import { resolveSaleAnimal } from './saleAnimalLink';
import { sumPortableFeedCosts } from './feedAllocationIdentity';

const farmId = 'synthetic-copy-rehearsal';
const at = '2026-01-01T00:00:00.000Z';
const sources = ['pc', 'phone', 'cloud'] as const;
const ledgers = ['calves', 'cattle'] as const;
const uidA = '11111111-1111-4111-8111-111111111111';
const uidB = '22222222-2222-4222-8222-222222222222';
const uidC = '33333333-3333-4333-8333-333333333333';
const syncA = 'calving:synthetic-a', syncB = 'manual-calf:synthetic-b', syncC = 'idn:0000000003';
const selected = [
  {ledger:'calves' as const,syncId:syncA,proposedUid:uidA},
  {ledger:'calves' as const,syncId:syncB,proposedUid:uidB},
  {ledger:'cattle' as const,syncId:syncC,proposedUid:uidC},
];
function fixture(): ShadowRehearsalState {
  const snapshots = sources.map(source => {
    const cloud = source === 'cloud';
    const pc = source === 'pc';
    const base = {createdAt:at,updatedAt:at,cloudUpdatedAt:at};
    return {source,farmId,capturedAt:'2026-01-02T00:00:00.000Z',complete:true,payloadScope:'full-raw-records' as const,
      calves:[
        {...base,id:cloud?syncA:pc?14:2,...(cloud?{}:{syncRecordId:syncA,cloudSyncPending:false}),
          identificationNumber:'0000000001',birthday:'2025-01-01',calfNumber:'0001',name:'Fixture A',calvingId:'synthetic-a',
          milkEndDate:'2025-04-01',milkAmount:2},
        {...base,id:cloud?syncB:pc?2:14,...(cloud?{}:{syncRecordId:syncB,cloudSyncPending:false}),
          identificationNumber:'0000000002',birthday:'2025-02-01',calfNumber:'0002',name:'Fixture B',milkAmount:5},
      ],
      cattle:[{...base,id:cloud?syncC:3,...(cloud?{}:{syncId:syncC,cloudSyncPending:false}),
        identificationNumber:'0000000003',birthday:'2020-01-01',earTag:'0003',name:'Fixture C'}],
    };
  });
  const histories = Object.fromEntries(snapshots.map(s => [s.source,{
    sales:[{id:'sale',targetType:'子牛',calfId:String(s.calves[0].id),targetNumber:'0001',targetName:'Fixture A',
      birthday:'2025-01-01',saleDate:'2026-01-01',status:'販売済み',amount:500000,settlement:{total:480000}}],
    calvings:[{id:'synthetic-a',cowId:'0003',cowName:'Fixture C',cattleId:String(s.cattle[0].id),
      calfId:String(s.calves[0].id),registeredToCalfLedger:true,actualCalvingDate:'2025-01-01'}],
    breeding:[],treatments:[],expenses:[{id:'expense',amount:1200}],
    feedInventory:[{id:'stock',transactionType:'出庫',transactionDate:'2026-01-01',quantity:10,
      costing:{allocations:[{animalType:'calf',animalId:String(s.calves[0].id),earTag:'0001',animalName:'Fixture A',allocatedCost:800}]}}],
    activityRecords:[{id:'activity',activityType:'animal',animalKind:'calf',animalId:String(s.calves[1].id),
      animalSyncId:syncB,animalIdentificationNumber:'0000000002',animalName:'Fixture B',animalBirthday:'2025-02-01'}],
    vaccines:[],blvTests:[],feedingAlertActions:[{id:'alert',calfId:String(s.calves[1].id),calfSyncRecordId:syncB}],
    fatteningTransitions:[],schedules:[],feedings:[],photos:[],futureUnknownStore:[{id:'future',data:{keep:true}}],
  }])) as unknown as ShadowRehearsalState['histories'];
  return {scope:'synthetic-shadow-rehearsal-only',farmId,snapshots,histories,shadow:[]};
}
const bytes = (s: unknown) => JSON.stringify(s);
// All writes are to one newly-created temporary fixture bundle, never to app data.
// A single rename models an atomic bundle replacement, not a distributed commit.
async function withCopy(run: (copy: string, original: string, s: ShadowRehearsalState) => Promise<void>) {
  const folder = await mkdtemp(join(tmpdir(),'farmpro-uid-copy-test-'));
  try {
    const s = fixture(), original = join(folder,'original.json'), copy = join(folder,'copy.json');
    await writeFile(original,bytes(s),{flag:'wx'}); await writeFile(copy,bytes(s),{flag:'wx'});
    await run(copy,original,s);
    expect(await readFile(original,'utf8')).toBe(bytes(s));
  } finally { await rm(folder,{recursive:true,force:true}); }
}
function candidate(s: ShadowRehearsalState) {
  const plan=prepareAnimalUidShadowRehearsal(s,selected), staged=plan.apply(s);
  for (const source of sources) {
    if (plan.previewExtendedHistory(staged,source).requiresReview) throw new Error('review required');
  }
  return {...structuredClone(s),snapshots:s.snapshots.map(snapshot=>({...snapshot,
    calves:plan.preview(staged,snapshot.source,'calves'),
    cattle:plan.preview(staged,snapshot.source,'cattle'),
  }))};
}
async function replaceCopy(path: string, before: string, after: string, interrupt = false) {
  const current=await readFile(path,'utf8');
  if (current===after) return;
  if (current!==before) throw new Error('stale copy');
  await writeFile(path+'.next',after);
  if (interrupt) throw new Error('interrupted before rename');
  // Test harness has a single writer; no claim of distributed locking.
  if (await readFile(path,'utf8')!==before) throw new Error('stale copy');
  await rename(path+'.next',path);
}
describe('UID legacy ledger materialization on isolated copies',()=>{
  it('persists all three copies with UID-only changes and reopens them without changing histories',async()=>{
    await withCopy(async(copy,_original,s)=>{
      const after=candidate(s);
      await replaceCopy(copy,bytes(s),bytes(after));
      const reopened=JSON.parse(await readFile(copy,'utf8')) as ShadowRehearsalState;
      expect(reopened.histories).toEqual(s.histories);
      for(const source of sources){
        const old=s.snapshots.find(x=>x.source===source)!, next=reopened.snapshots.find(x=>x.source===source)!;
        for(const ledger of ledgers){
          expect(next[ledger].map(({animalUid,...r})=>r)).toEqual(old[ledger]);
        }
        expect(next.calves.map(r=>r.animalUid)).toEqual([uidA,uidB]);
        expect(next.cattle.map(r=>r.animalUid)).toEqual([uidC]);
        expect(next.calves.map(r=>r.milkAmount)).toEqual([2,5]);
        if(source!=='cloud'){
          const h=reopened.histories[source];
          expect(resolveHistorySaleCalf(h.sales[0],next.calves)?.animalUid).toBe(uidA);
          expect(resolveHistoryCalvingCow(h.calvings[0],next.cattle)?.animalUid).toBe(uidC);
          expect(resolveCalvingChild(h.calvings[0],next.calves)?.animalUid).toBe(uidA);
          expect(resolveSaleAnimal({...h.sales[0],targetAnimalUid:uidA,targetAnimalSyncId:syncA,targetAnimalKind:'calf'},next.calves,'calf')?.animalUid).toBe(uidA);
          expect(sumPortableFeedCosts(h.feedInventory as any,next.calves,'calf',String(next.calves[0].id),'0001')).toBe(800);
        }
      }
      // The production migration planner independently sees all three groups as consistent.
      expect(planAnimalUidMigration(farmId,reopened.snapshots).groups.map(g=>g.status)).toEqual(['consistent-uid','consistent-uid','consistent-uid']);
      await replaceCopy(copy,bytes(s),bytes(after));
      expect(await readFile(copy,'utf8')).toBe(bytes(after));
      await replaceCopy(copy,bytes(after),bytes(s));
      expect(await readFile(copy,'utf8')).toBe(bytes(s));
    });
  });
  it('interruption before replacement leaves byte-identical original and permits exact retry',async()=>{
    await withCopy(async(copy,_original,s)=>{
      const after=bytes(candidate(s));
      await expect(replaceCopy(copy,bytes(s),after,true)).rejects.toThrow('interrupted');
      expect(await readFile(copy,'utf8')).toBe(bytes(s));
      await replaceCopy(copy,bytes(s),after);
      expect(await readFile(copy,'utf8')).toBe(after);
    });
  });
  it('stale data blocks both application and rollback rather than losing new records',async()=>{
    await withCopy(async(copy,_original,s)=>{
      const after=candidate(s);
      const edited=structuredClone(s);edited.snapshots[0].calves[0].name='new edit';
      await writeFile(copy,bytes(edited));
      await expect(replaceCopy(copy,bytes(s),bytes(after))).rejects.toThrow('stale copy');
      expect(await readFile(copy,'utf8')).toBe(bytes(edited));
      const changed=structuredClone(after);changed.snapshots[0].calves[0].name='after migration edit';
      await writeFile(copy,bytes(changed));
      await expect(replaceCopy(copy,bytes(after),bytes(s))).rejects.toThrow('stale copy');
      expect(await readFile(copy,'utf8')).toBe(bytes(changed));
    });
  });
  it('holds legacy numeric-only history before producing a migrated copy',async()=>{
    await withCopy(async(copy,_original,s)=>{
      const ambiguous=structuredClone(s);
      (ambiguous.histories.phone.feedingAlertActions[0] as Record<string,unknown>).calfSyncRecordId=undefined;
      delete (ambiguous.histories.phone.feedingAlertActions[0] as Record<string,unknown>).calfSyncRecordId;
      expect(()=>candidate(ambiguous)).toThrow('review required');
      expect(await readFile(copy,'utf8')).toBe(bytes(s));
    });
  });
  it('does not enable normal client or server writes to attach a UID to a legacy row',()=>{
    const prior={id:'legacy'}, proposed={...prior,animalUid:uidA};
    expect(()=>assertAnimalUidWrite([prior],proposed,prior)).toThrow();
    expect(()=>validateAnimalUidWrite([prior],proposed,prior,{createOnly:false,expectedRevision:at})).toThrow('ANIMAL_UID_REVIEW_REQUIRED');
  });
});
