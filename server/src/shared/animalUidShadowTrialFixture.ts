import { shadowCloudHistoryFiles, type ShadowRow } from './animalUidShadowProtocol';

export const trialFarmId='synthetic-animal-uid-device-trial';
export const trialEmail='animal-uid-trial@example.invalid';
export const trialCattleUid='22222222-2222-4222-8222-222222222222';
export const trialCalfUid='11111111-1111-4111-8111-111111111111';
const cowSync='idn:0000000002',calfSync='calving:trial-fixture',at='2026-01-01T00:00:00.000Z';
type Source='pc'|'phone'|'cloud';
export const trialSelections=[
  {ledger:'calves' as const,syncId:calfSync,proposedUid:trialCalfUid},
  {ledger:'cattle' as const,syncId:cowSync,proposedUid:trialCattleUid},
];
export const trialStoreNames=['cattle','calves','sales','calvings','breedings','treatments','expenses','feedInventory',
  'activityRecords','vaccines','blvTests','feedingAlertActions','fatteningTransitions','schedules','feedings','photos'] as const;
export function createTrialReview() {
  const snapshots=(['pc','phone','cloud'] as const).map(source=>({
    source,farmId:trialFarmId,complete:true,capturedAt:'2026-01-02T00:00:00.000Z',payloadScope:'full-raw-records' as const,
    cattle:[{id:source==='cloud'?cowSync:source==='pc'?3:14,...(source==='cloud'?{}:{syncId:cowSync,cloudSyncPending:false}),
      identificationNumber:'0000000002',earTag:'0002',name:'試験母牛',birthday:'2020-01-01',createdAt:at,updatedAt:at,cloudUpdatedAt:at}],
    calves:[{id:source==='cloud'?calfSync:source==='pc'?14:2,...(source==='cloud'?{}:{syncRecordId:calfSync}),
      identificationNumber:'0000000001',calfNumber:'0001',name:'試験子牛',birthday:'2025-01-01',calvingId:'trial-fixture',
      milkAmount:2,milkEndDate:'2025-04-01',weaningDate:'2025-05-01',motherSeparationDate:'2025-04-15',
      feedingMethod:'混合哺育',createdAt:at,updatedAt:at,cloudUpdatedAt:at}],
  }));
  const histories=Object.fromEntries(snapshots.map(s=>{
    const rows:Record<string,ShadowRow[]>={...Object.fromEntries(Object.keys(shadowCloudHistoryFiles).map(k=>[k,[]])),
      photos:[],sales:[{id:'sale-1',targetType:'子牛',calfId:String(s.calves[0].id),targetNumber:'0001',
        targetName:'試験子牛',birthday:'2025-01-01',saleDate:'2026-01-01',status:'販売済み',amount:500000,
        settlement:{total:480000}}],
      calvings:[{id:'trial-fixture',cowId:'0002',cowName:'試験母牛',cattleId:String(s.cattle[0].id),calfId:String(s.calves[0].id),
        registeredToCalfLedger:true,actualCalvingDate:'2025-01-01'}],
      expenses:[{id:'expense',amount:1200}],feedInventory:[{id:'stock',quantity:8,totalPrice:800}],
      activityRecords:[{id:'activity',activityType:'animal',animalKind:'calf',animalId:String(s.calves[0].id),
        animalSyncId:calfSync,animalIdentificationNumber:'0000000001',animalEarTag:'0001',animalName:'試験子牛',
        animalBirthday:'2025-01-01',title:'ミルク終了'}],
      vaccines:[{id:'vaccine',targetType:'成牛',targetNumber:'0000000002',targetName:'試験母牛',vaccineCost:'500'}],
    };
    return [s.source,rows];
  })) as Record<Source,Record<string,ShadowRow[]>&{sales:ShadowRow[];calvings:ShadowRow[]}>;
  return {scope:'synthetic-shadow-rehearsal-only' as const,farmId:trialFarmId,snapshots,histories,shadow:[] as never[]};
}
export function trialDeviceRows(source:'pc'|'phone') {
  const review=createTrialReview(),snapshot=review.snapshots.find(s=>s.source===source)!;
  return Object.fromEntries(trialStoreNames.map(store=>[store,store==='cattle'||store==='calves'?snapshot[store]:
    review.histories[source][store==='breedings'?'breeding':store]])) as Record<typeof trialStoreNames[number],ShadowRow[]>;
}
