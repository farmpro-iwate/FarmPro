import { describe, expect, it } from 'vitest';
import { previewExtendedAnimalHistory } from './animalUidExtendedHistoryPreview';

const calfUid='11111111-1111-4111-8111-111111111111', cowUid='22222222-2222-4222-8222-222222222222';
const calfSync='calving:synthetic-calving', cowSync='idn:0000000002';
const empty=()=>({activityRecords:[],vaccines:[],blvTests:[],feedingAlertActions:[],fatteningTransitions:[],schedules:[],feedings:[]} as Record<string,Record<string,unknown>[]>);
function fixture(source:'pc'|'phone'|'cloud'='pc') {
  const calf={id:source==='cloud'?calfSync:source==='pc'?14:2,syncRecordId:calfSync,animalUid:calfUid,
    identificationNumber:'0000000001',calfNumber:'0001',name:'架空子牛',birthday:'2025-01-01'};
  const cow={id:source==='cloud'?cowSync:source==='pc'?3:14,syncId:cowSync,animalUid:cowUid,
    identificationNumber:'0000000002',earTag:'0002',name:'架空母牛',birthday:'2020-01-01'};
  const histories=empty();
  histories.activityRecords=[{id:'a',activityType:'animal',animalKind:'calf',animalId:source==='cloud'?'999':String(calf.id),
    animalSyncId:calfSync,animalIdentificationNumber:'0000000001',animalEarTag:'0001',animalName:'架空子牛',animalBirthday:'2025-01-01',
    title:'ミルク終了',note:'原記録維持'}];
  histories.vaccines=[{id:'v',targetType:'子牛',targetNumber:'0000000001',targetName:'架空子牛',vaccineCost:'500'}];
  histories.blvTests=[{id:'b',cowEarTag:'0000000002',cowName:'架空母牛',result:'negative'}];
  histories.fatteningTransitions=[{id:'f',targetNumber:'0000000002',targetName:'架空母牛'}];
  histories.schedules=[{id:'s',targetNumber:'0002',targetName:'架空母牛',targetAnimalKind:'cattle',
    targetAnimalUid:cowUid,targetAnimalSyncId:cowSync,targetBirthday:'2020-01-01'}];
  histories.feedingAlertActions=[{id:'alert',calfId:String(calf.id),calfName:'架空子牛',actionType:'確認'}];
  histories.feedings=[{id:'feed',target:'子牛群',totalPrice:'800'}];
  return {source,cattle:[cow] as Record<string,unknown>[],calves:[calf] as Record<string,unknown>[],histories,selected:new Set([calfUid,cowUid])};
}
const result=(x:ReturnType<typeof fixture>, store:string)=>previewExtendedAnimalHistory(x).findings.find(f=>f.store===store);
describe('extended history preview, synthetic read-only',()=>{
  it.each(['pc','phone','cloud'] as const)('resolves corroborated links by UID, preserves all original data: %s',source=>{
    const x=fixture(source),before=structuredClone(x), p=previewExtendedAnimalHistory(x);
    expect(p.canWrite).toBe(false);expect(p.missingStores).toEqual([]);expect(p.requiresReview).toBe(true);
    expect(p.findings.filter(f=>f.status==='shadow-linked').map(f=>[f.store,f.animalUid])).toEqual([
      ['activityRecords',calfUid],['vaccines',calfUid],['blvTests',cowUid],['fatteningTransitions',cowUid],['schedules',cowUid]]);
    expect(result(x,'feedingAlertActions')).toMatchObject({status:'needs-review',reason:'sender-local-calf-id'});
    expect(result(x,'feedings')).toMatchObject({status:'needs-review',reason:'unstructured-feeding-target'});expect(x).toEqual(before);
  });
  it.each(['pc','phone','cloud'] as const)('recognizes portable feeding link, never sender-local ID: %s',source=>{
    const x=fixture(source);
    Object.assign(x.histories.feedingAlertActions[0], {calfId:'999', calfAnimalUid:calfUid, calfSyncRecordId:calfSync});
    expect(result(x,'feedingAlertActions')).toMatchObject({status:'shadow-linked',animalUid:calfUid});
    x.histories.feedingAlertActions[0].calfAnimalUid=cowUid;
    expect(result(x,'feedingAlertActions')?.status).toBe('needs-review');
  });
  it.each(['0001','TEMP-0001','14',''] )('never attaches vaccine by short/temporary/local number %s',number=>{
    const x=fixture();x.histories.vaccines[0].targetNumber=number;expect(result(x,'vaccines')?.status).toBe('needs-review');
  });
  it.each(['animalSyncId','animalIdentificationNumber','animalBirthday','animalEarTag','animalName','animalId'] as const)('blocks conflicting activity evidence: %s',field=>{
    const x=fixture();x.histories.activityRecords[0][field]='wrong';expect(result(x,'activityRecords')?.status).toBe('needs-review');
  });
  it('blocks local ID-only activity and local-only sync ID',()=>{
    const x=fixture();x.histories.activityRecords=[{activityType:'animal',animalKind:'calf',animalId:'14',animalName:'架空子牛'}];
    expect(result(x,'activityRecords')?.status).toBe('needs-review');
    x.histories.activityRecords[0].animalSyncId='local-calf:14';
    expect(result(x,'activityRecords')?.status).toBe('needs-review');
  });
  it('does not interpret cloud sender-local ID as a portable ID',()=>{
    const x=fixture('cloud');x.histories.activityRecords[0].animalId='3';
    expect(result(x,'activityRecords')?.animalUid).toBe(calfUid);
    delete x.histories.activityRecords[0].animalSyncId;delete x.histories.activityRecords[0].animalIdentificationNumber;
    expect(result(x,'activityRecords')?.status).toBe('needs-review');
  });
  it('blocks same official number on an unrelated deleted row or another ledger',()=>{
    const x=fixture();x.cattle.push({id:99,identificationNumber:'0000000001',deletedAt:'2026-01-01'});
    expect(result(x,'vaccines')?.status).toBe('needs-review');
    expect(result(x,'activityRecords')?.status).toBe('needs-review');
  });
  it('blocks UID reuse and duplicate local record numbers',()=>{
    const x=fixture();x.cattle.push({id:99,animalUid:calfUid});expect(result(x,'vaccines')?.status).toBe('needs-review');
    const y=fixture();y.calves.push({id:14});expect(result(y,'vaccines')?.status).toBe('needs-review');
  });
  it.each(['deletedAt','promotedAt','promotedCattleId','sourceCalfId','sourceCalfSyncId','cloudSyncPending'])('holds a selected row if %s is present',key=>{
    const x=fixture();x.calves[0][key]=key==='cloudSyncPending'?true:'2026-01-01';expect(result(x,'vaccines')?.status).toBe('needs-review');
  });
  it('does not link a history to an animal outside the selected shadow set',()=>{
    const x=fixture();x.selected.delete(calfUid);expect(result(x,'vaccines')?.status).toBe('needs-review');
  });
  it('does not link a number without historical corroboration or a contradictory name',()=>{
    const x=fixture();delete x.histories.vaccines[0].targetName;expect(result(x,'vaccines')?.status).toBe('needs-review');
    x.histories.vaccines[0].targetName='別の牛';expect(result(x,'vaccines')?.status).toBe('needs-review');
  });
  it('blocks schedule with contradictory UID even when stable ID matches',()=>{
    const x=fixture();x.histories.schedules[0].targetAnimalUid=calfUid;expect(result(x,'schedules')?.status).toBe('needs-review');
  });
  it('blocks unrecognized portable fields instead of ignoring them',()=>{
    const x=fixture();x.histories.vaccines[0].targetAnimalUid=cowUid;expect(result(x,'vaccines')?.status).toBe('needs-review');
  });
  it('leaves farm activity and schedule templates unlinked',()=>{
    const x=fixture();x.histories.activityRecords=[{activityType:'farm',title:'清掃'}];
    x.histories.schedules=[{recordType:'synchronization-program-template',templateName:'架空'}];
    expect(result(x,'activityRecords')?.status).toBe('not-individual');expect(result(x,'schedules')?.status).toBe('not-individual');
  });
  it('keeps missing store, deleted and pending evidence visible',()=>{
    const x=fixture();delete x.histories.vaccines;x.histories.blvTests[0].deletedAt='2026-01-01';
    x.histories.activityRecords[0].activityRecordSyncBlocked=true;
    const p=previewExtendedAnimalHistory(x);expect(p.missingStores).toEqual(['vaccines']);expect(p.requiresReview).toBe(true);
    expect(result(x,'activityRecords')?.status).toBe('needs-review');expect(result(x,'blvTests')?.status).toBe('deleted');
  });
});
