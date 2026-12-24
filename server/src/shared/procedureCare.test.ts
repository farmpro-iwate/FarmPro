import assert from 'node:assert/strict';
import {test} from 'node:test';
import {projectProcedureCare, projectMarketPreparation} from './alertRules';
import {completedScheduleIds} from './scheduleCompletion';
const today='2026-12-24';
const calf={id:'c1',calfNumber:'8765',name:'架空牛',birthday:'2026-04-23'};
const ledger={calves:[calf],cattle:[]};
const base={id:'treatment:1',targetNumber:'8765',targetName:'架空牛',treatmentDate:'2026-12-23',procedureOutcome:'異常なし',progress:''};
test('operation completion is independent of disease outcome for all three procedure types',()=>{
  for(const recordType of ['削蹄','去勢','除角']){
    const row={...base,recordType,procedureOutcome:'異常あり',progress:'治療中'};
    const plan={id:'p',title:recordType,targetNumber:'8765',targetName:'架空牛',dueDate:row.treatmentDate,status:'未完了'};
    assert.deepEqual([...completedScheduleIds([plan],ledger,{treatments:[row]},today)],['p']);
    assert.equal(projectProcedureCare(row,ledger,{treatments:[row]},today)[0]?.kind,'health');
    assert.deepEqual(projectProcedureCare({...row,procedureOutcome:'異常なし',progress:''},ledger,{},today),[]);
    assert.deepEqual(projectProcedureCare({...row,progress:'回復'},ledger,{},today),[]);
    assert.deepEqual(projectProcedureCare({...row,treatmentDate:'2026-12-25'},ledger,{},today),[]);
    assert.deepEqual(projectProcedureCare({...row,deletedAt:today},ledger,{},today),[]);
  }
});
test('market checks distinguish operation from health and do not rewrite old records',()=>{
  const sale={id:'s',status:'出荷予定',targetType:'子牛',targetNumber:'8765',targetName:'架空牛',shippingPlanDate:'2027-01-20'};
  const hoof={...base,recordType:'削蹄',procedurePurpose:'定期削蹄',nextProcedureDate:'2027-02-01'};
  assert.equal(projectMarketPreparation(sale,ledger,{treatments:[hoof]},today),null);
  assert.equal(projectMarketPreparation(sale,ledger,{treatments:[{...hoof,procedureOutcome:'未確認'}]},today)?.title,'蹄の状態確認');
  assert.equal(projectMarketPreparation(sale,ledger,{treatments:[{...hoof,procedureOutcome:'異常あり'}]},today)?.title,'蹄の経過確認');
});
test('next hoof and vaccine dates remain separate; only the right animal/product or explicit link closes them',()=>{
  const hoof={...base,recordType:'削蹄',procedurePurpose:'定期削蹄',nextProcedureDate:today};
  assert.equal(projectProcedureCare(hoof,ledger,{treatments:[hoof]},today)[0]?.kind,'next');
  const actual={...hoof,id:'treatment:2',treatmentDate:today};
  assert.deepEqual(projectProcedureCare(hoof,ledger,{treatments:[actual]},today),[]);
  assert.equal(projectProcedureCare(hoof,ledger,{treatments:[{...actual,targetNumber:'9999'}]},today)[0]?.kind,'next');
  const vaccine={...base,id:'vaccine:1',status:'接種済み',vaccineName:'架空A',vaccinationDate:'2026-12-23',nextDueDate:'2026-12-24'};
  assert.equal(projectProcedureCare(vaccine,ledger,{vaccines:[vaccine]},today,true)[0]?.kind,'next');
  assert.equal(projectProcedureCare(vaccine,ledger,{vaccines:[{...vaccine,id:'vaccine:2',vaccinationDate:today,vaccineName:'架空B'}]},today,true)[0]?.kind,'next');
  const linked={...vaccine,id:'vaccine:3',vaccinationDate:'2026-12-25',priorProcedureReference:'vaccine:1'};
  assert.deepEqual(projectProcedureCare(vaccine,ledger,{vaccines:[linked]},'2026-12-25',true),[]);
  assert.equal(projectProcedureCare({...vaccine,procedureOutcome:'異常あり'},ledger,{},today,true).length,2);
});
