import assert from 'node:assert/strict';
import { test } from 'node:test';
import { completedScheduleIds, historicalScheduleCandidates, isPendingSchedule, resolveScheduleAnimal } from './scheduleCompletion';

const today = '2026-12-24';
const calf = { id: 89, calfNumber: '8765', name: '現在の名号', birthday: '2026-07-21',
  animalUid: '12345678-1234-4123-8123-123456789abc', syncRecordId: 'manual-calf:89' };
const cow = { id: 55, earTag: '1234', name: '母牛', birthday: '2020-01-01' };
const ledger = { calves: [calf], cattle: [cow] };
const plan = (title: string, id = 1, targetNumber = '8765') => ({ id, title, targetNumber, targetName: '旧名号', status: '未完了', dueDate: '2026-12-22' });
const treatment = (recordType: string, treatmentDate = '2026-12-22') => ({ id: 9, recordType, treatmentDate, progress: '回復', targetNumber: '8765', targetName: '現在の名号' });

test('castration already performed hides the plan, even early/late; delete/correct reopens without changing source', () => {
  const schedules = [plan('去勢')];
  const before = JSON.stringify(schedules);
  for (const date of ['2026-12-20','2026-12-22','2026-12-23']) {
    assert.deepEqual([...completedScheduleIds(schedules, ledger, { treatments: [treatment('去勢', date)] }, today)], ['1']);
  }
  for (const records of [[], [treatment('削蹄')], [{ ...treatment('去勢'), deletedAt: today }], [treatment('去勢','2026-12-25')], [treatment('去勢','2026-01-01')]]) {
    assert.equal(completedScheduleIds(schedules, ledger, { treatments: records }, today).size, 0);
  }
  assert.equal(JSON.stringify(schedules), before);
});

test('no name-only match, different ear number, ambiguous tags, mismatching portable ID or unavailable ledger', () => {
  const rows = [plan('去勢')];
  const t = treatment('去勢');
  for (const record of [{ ...t, targetNumber: '9999' }, { ...t, targetNumber: '' }, { ...t, targetAnimalUid: '12345678-1234-4123-8123-123456789abd' },
    { ...t, targetBirthday: '2025-07-21' }, { ...t, sourceScheduleId: 'schedule:2' }]) {
    assert.equal(completedScheduleIds(rows, ledger, { treatments: [record] }, today).size, 0);
  }
  assert.equal(completedScheduleIds(rows, { ...ledger, cattle: [{ ...cow, earTag: '8765' }] }, { treatments: [t] }, today).size, 0);
  assert.equal(completedScheduleIds(rows, { ...ledger, unavailable: ['cattle'] }, { treatments: [t] }, today).size, 0);
  assert.equal(resolveScheduleAnimal({ targetNumber: '仮-0721' }, { ...ledger, calves: [{ ...calf, calfNumber: '仮-0721' }] }), undefined);
});

test('portable treatment link verifies UID and sync ID including formal ear sync IDs', () => {
  const linked = { ...treatment('去勢'), targetAnimalUid: calf.animalUid, targetAnimalSyncId: calf.syncRecordId, targetAnimalKind: 'calf' };
  assert.equal(completedScheduleIds([plan('去勢')], ledger, { treatments: [linked] }, today).size, 1);
  assert.equal(completedScheduleIds([plan('去勢')], ledger, { treatments: [{ ...linked, targetAnimalSyncId: 'manual-calf:wrong' }] }, today).size, 0);
  const adult = { ...cow, animalUid: calf.animalUid, syncId: 'ear:1234' };
  assert.equal(resolveScheduleAnimal({ targetNumber: '1234', targetAnimalUid: adult.animalUid, targetAnimalSyncId: adult.syncId, targetAnimalKind: 'cattle' },
    { cattle: [adult], calves: [] })?.animal, adult);
});

test('repeatable procedures require same date and exactly one plan and execution unless explicitly linked', () => {
  const p = plan('削蹄');
  const t = treatment('削蹄');
  assert.equal(completedScheduleIds([p], ledger, { treatments: [t] }, today).size, 1);
  assert.equal(completedScheduleIds([p], ledger, { treatments: [treatment('削蹄','2026-12-23')] }, today).size, 0);
  assert.equal(completedScheduleIds([p, plan('削蹄',2)], ledger, { treatments: [t] }, today).size, 0);
  assert.equal(completedScheduleIds([p], ledger, { treatments: [t,{ ...t, id: 2 }] }, today).size, 0);
  assert.equal(completedScheduleIds([{ ...p, note: '右後肢' }], ledger, { treatments: [t] }, today).size, 0);
  assert.deepEqual([...completedScheduleIds([p, plan('削蹄',2)], ledger,
    { treatments: [{ ...t, treatmentDate: today, sourceScheduleId: 'schedule:1' }] }, today)], ['1']);
  assert.equal(completedScheduleIds([{ ...p, synchronizationProgramId: 'program' }], ledger, { treatments: [t] }, today).size, 0);
  assert.equal(completedScheduleIds([plan('去勢後の経過確認')], ledger, { treatments: [treatment('去勢')] }, today).size, 0);
});

test('other execution sources use the same action and identity policy', () => {
  const schedules = [plan('ワクチン接種',1),plan('妊娠鑑定',2,'1234'),plan('人工授精',3,'1234'),plan('離乳',4),plan('出荷',5),
    plan('発情確認',6,'1234'),plan('受精卵移植',7,'1234'),plan('分娩予定',8,'1234')];
  const evidence = {
    vaccines: [{ id: 1, targetNumber: '8765', vaccineName: '試験', status: '接種済み', vaccinationDate: '2026-12-22' }],
    breedings: [{ id: 2, cowEarTag: '1234', pregnancyResult: '受胎', pregnancyCheckDate: '2026-12-22', inseminationDate: '2026-12-22',
      heatDate: '2026-12-22', transferDate: '2026-12-22' }],
    sales: [{ id: 3, targetNumber: '8765', status: '販売済み', shippingDate: '2026-12-22' }],
    calvings: [{ id: 4, cowEarTag: '1234', actualCalvingDate: '2026-12-22' }],
  };
  assert.deepEqual([...completedScheduleIds(schedules, { ...ledger, calves: [{ ...calf, weaningStatus: '離乳済み', weaningDate: today }] }, evidence, today)],
    ['1','2','3','4','5','6','7','8']);
  assert.equal(completedScheduleIds(schedules, ledger, {
    vaccines: [{ ...evidence.vaccines[0], status: '接種予定' }],
    breedings: [{ ...evidence.breedings[0], pregnancyResult: '未鑑定', inseminationDate: '', heatDate: '', transferDate: '' }],
    sales: [{ ...evidence.sales[0], status: '出荷予定' }],
  }, today).size, 0);
});
test('terminal and deleted schedules are never pending', () => {
  for (const status of ['完了','中止','取消','取消済み','キャンセル','停止']) assert.equal(isPendingSchedule({ status }),false);
  assert.equal(isPendingSchedule({ status: '未完了' }),true);
  assert.equal(isPendingSchedule({ status: '未完了', deletedAt: today }),false);
});

test('action-specific breeding references complete only the intended plan and preserve other operations', () => {
  const plans = [plan('発情確認', 1, '1234'), plan('発情確認', 2, '1234'), plan('人工授精', 3, '1234')];
  const row = { cowEarTag: '1234', heatDate: today, heatScheduleId: 'schedule:1',
    inseminationDate: '2026-12-22', sourceScheduleId: 'synchronization-step' };
  assert.deepEqual([...completedScheduleIds(plans, ledger, { breedings: [row] }, today)], ['1', '3']);
  assert.deepEqual([...completedScheduleIds(plans, ledger, { breedings: [{ ...row, heatDate: '' }] }, today)], ['3']);
});

test('confirmed shipment is complete before settlement; cancellation and future shipment do not complete', () => {
  for (const status of ['出荷済み','販売済み','出荷予定','取消']) {
    const sales = [{targetNumber:'8765',status,shippingDate:'2026-12-22'}];
    assert.equal(completedScheduleIds([plan('出荷')], ledger, { sales }, today).size,
      ['出荷済み','販売済み'].includes(status) ? 1 : 0);
  }
});

test('linked calving on another day uses explicitly verified cowId, not arbitrary legacy cowId', () => {
  const plans = [plan('分娩予定', 1, '1234'), plan('分娩予定', 2, '1234')];
  const record = {cowId:'1234',cowName:'母牛',actualCalvingDate:today,sourceScheduleId:'schedule:1'};
  assert.deepEqual([...completedScheduleIds(plans,ledger,{calvings:[record]},today)],['1']);
  assert.equal(completedScheduleIds(plans,ledger,{calvings:[{...record,cowId:'9999'}]},today).size,0);
  assert.equal(completedScheduleIds(plans,ledger,{calvings:[{...record,sourceScheduleId:''}]},today).size,0);
});

test('insemination, ET, diagnosis and shipping link independently across different actual dates',()=>{
  const plans=[plan('種付',1,'1234'),plan('受精卵移植',2,'1234'),plan('妊娠鑑定',3,'1234'),plan('出荷',4),plan('種付',5,'1234')];
  const breedings=[
    {cowEarTag:'1234',inseminationDate:today,inseminationScheduleId:'schedule:1',pregnancyCheckDate:today,pregnancyResult:'受胎',pregnancyScheduleId:'schedule:3'},
    {cowEarTag:'1234',transferDate:today,transferScheduleId:'schedule:2'},
  ];
  const sales=[{targetNumber:'8765',shippingDate:today,status:'出荷済み',sourceScheduleId:'schedule:4'}];
  assert.deepEqual([...completedScheduleIds(plans,ledger,{breedings,sales},today)],['1','2','3','4']);
  assert.deepEqual([...completedScheduleIds(plans,ledger,{breedings:[{...breedings[0],pregnancyResult:'未鑑定'}, {...breedings[1],breedingStatus:'中止'}],sales:[{...sales[0],status:'取消'}]},today)],['1']);
});

test('explicit historical reconciliation is date- and record-specific and reopens on correction or deletion',()=>{
  const p={...plan('削蹄'),note:'右後肢'};
  const t={...treatment('削蹄','2026-12-20'),syncRecordId:'treatment:9'};
  const e={treatments:[t]};
  const candidate=historicalScheduleCandidates(p,[p],ledger,e,today);
  assert.equal(candidate.length,1);
  const attached={...p,historicalEvidence:candidate[0].reference};
  assert.deepEqual([...completedScheduleIds([attached],ledger,e,today)],['1']);
  // local numeric ID versus server portable sync id produce identical result
  const cloud={...t,id:'treatment:9',syncRecordId:undefined};
  assert.equal(completedScheduleIds([attached],ledger,{treatments:[cloud]},today).size,1);
  for(const bad of [{...t,deletedAt:today},{...t,treatmentDate:today},{...t,recordType:'去勢'},{...t,targetNumber:'9999'},{...t,sourceScheduleId:'schedule:8'}]) {
    assert.equal(completedScheduleIds([attached],ledger,{treatments:[bad]},today).size,0);
  }
  assert.equal(completedScheduleIds([attached],ledger,{treatments:[]},today).size,0);
  assert.equal(completedScheduleIds([{...attached,note:'左後肢'}],ledger,e,today).size,0);
  assert.equal(completedScheduleIds([{...attached,dueDate:'2026-12-23'}],ledger,e,today).size,0);
  assert.equal(completedScheduleIds([{...attached,historicalEvidence:null}],ledger,e,today).size,0);
});
test('historical reconciliation rejects other plans, duplicate records, mismatched targets and future actuals',()=>{
  const p=plan('削蹄'), t=treatment('削蹄','2026-12-20');
  const reference=historicalScheduleCandidates(p,[p],ledger,{treatments:[t]},today)[0].reference;
  const other={...p,id:2,historicalEvidence:reference};
  assert.equal(historicalScheduleCandidates(p,[p,other],ledger,{treatments:[t]},today).length,0);
  assert.equal(completedScheduleIds([{...p,historicalEvidence:reference},other],ledger,{treatments:[t]},today).size,0);
  assert.equal(historicalScheduleCandidates(p,[p,{...p,id:3,dueDate:t.treatmentDate}],ledger,{treatments:[t]},today).length,0);
  assert.equal(historicalScheduleCandidates(p,[p],ledger,{treatments:[t,t]},today).length,0);
  assert.equal(historicalScheduleCandidates(p,[p],ledger,{treatments:[{...t,targetNumber:'9999'},{...t,id:8,treatmentDate:'2026-12-25'}]},today).length,0);
});
