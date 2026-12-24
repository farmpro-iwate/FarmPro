import assert from 'node:assert/strict';
import {test} from 'node:test';
import {appendPregnancyRecheck,canRegisterPregnancyRecheck,newPregnancyExpenseNeeded,pregnancyExpenseDetail,pregnancyHistory,restorePreviousPregnancyCheck} from './pregnancyCheckHistory';
import {completedScheduleIds,historicalScheduleCandidates} from './scheduleCompletion';
const before={id:'b-1',cowEarTag:'1234',inseminationDate:'2026-10-01',breedingStatus:'種付実施',pregnancyCheckDate:'2026-11-01',
  pregnancyResult:'再鑑定予定',pregnancyCheckExpectedDate:'2026-11-01',recheckExpectedDate:'2026-11-15',pregnancyScheduleId:'schedule:1',pregnancyCheckCost:'2000'};
const today='2026-12-24';
const second={pregnancyCheckDate:'2026-11-16',pregnancyResult:'再鑑定予定',recheckExpectedDate:'2026-11-30'};
const third={pregnancyCheckDate:'2026-12-01',pregnancyResult:'受胎',recheckExpectedDate:''};
const plans=[1,2,3].map((id,i)=>({id,title:i?'再鑑定':'妊娠鑑定',status:'未完了',dueDate:['2026-11-01','2026-11-15','2026-11-30'][i],targetNumber:'1234'}));
const ledger={cattle:[{earTag:'1234'}],calves:[]};
test('rechecks retain previous result, each plan, each expense, latest state and cancellation',()=>{
  assert.equal(canRegisterPregnancyRecheck(before),true);
  const b={...before,...second,...appendPregnancyRecheck(before,second,'recheck-two',today,'schedule:2')};
  const c={...b,...third,...appendPregnancyRecheck(b,third,'recheck-three',today,'schedule:3')};
  assert.deepEqual(pregnancyHistory(c).map(e=>[e.date,e.result,e.scheduleId]),[
    ['2026-11-01','再鑑定予定','schedule:1'],['2026-11-16','再鑑定予定','schedule:2']]);
  assert.deepEqual([...completedScheduleIds(plans,ledger,{breedings:[c]},today)],['1','2','3']);
  assert.equal(pregnancyExpenseDetail(before),'pregnancy-check');
  assert.equal(pregnancyExpenseDetail(c),'pregnancy-check:recheck-three');
  assert.equal(newPregnancyExpenseNeeded(b,c),true);
  const restored={...c,...restorePreviousPregnancyCheck(c)};
  assert.deepEqual([...completedScheduleIds(plans,ledger,{breedings:[restored]},today)],['1','2']);
  assert.equal(restored.pregnancyResult,'再鑑定予定');
  assert.equal(newPregnancyExpenseNeeded(c,restored),false);
  assert.equal(newPregnancyExpenseNeeded(c,{...c,pregnancyCheckDate:'2026-12-02'}),false);
  const original={...restored,...restorePreviousPregnancyCheck(restored)};
  assert.equal(original.pregnancyCheckCost,'2000');
  assert.deepEqual([...completedScheduleIds(plans,ledger,{breedings:[original]},today)],['1']);
  assert.equal(pregnancyHistory(original).length,0);
});
test('recheck rejects invalid dates and stale ineligible records',()=>{
  for(const date of ['2026-10-30','2026-11-01','2027-01-01','invalid']) assert.throws(()=>appendPregnancyRecheck(before,{...second,pregnancyCheckDate:date},'recheck-two',today));
  assert.throws(()=>appendPregnancyRecheck({...before,pregnancyResult:'受胎'},second,'recheck-two',today));
  assert.throws(()=>appendPregnancyRecheck(before,{...second,recheckExpectedDate:'2026-11-16'},'recheck-two',today));
});
test('historical explicit attachment remains on the same examination after a recheck',()=>{
  const unlinked={...before,pregnancyScheduleId:''};
  const candidate=historicalScheduleCandidates(plans[0],plans,ledger,{breedings:[unlinked]},today)[0];
  assert.equal(candidate.reference.recordKey,'b-1#pregnancy:initial');
  const p=[{...plans[0],historicalEvidence:candidate.reference},plans[1],plans[2]];
  const after={...unlinked,...second,...appendPregnancyRecheck(unlinked,second,'recheck-two',today,'schedule:2')};
  assert.deepEqual([...completedScheduleIds(p,ledger,{breedings:[after]},today)],['1','2']);
  assert.equal(historicalScheduleCandidates(plans[2],p,ledger,{breedings:[after]},today).length,0);
});

test('portable breeding IDs remain stable across devices in the historical attachment',()=>{
  const unlinked={...before,pregnancyScheduleId:'',id:'local-99',cloudRecordId:'server-1'};
  const ref=historicalScheduleCandidates(plans[0],plans,ledger,{breedings:[unlinked]},today)[0].reference;
  const cloud={...unlinked,id:'server-1',cloudRecordId:undefined};
  assert.equal(ref.recordKey,'server-1#pregnancy:initial');
  assert.equal(completedScheduleIds([{...plans[0],historicalEvidence:ref}],ledger,{breedings:[cloud]},today).size,1);
});
