import assert from 'node:assert/strict';
import {test} from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { runWithFarm } from './farmContext';
import { syncBreeding, listBreedings, type BreedingSyncInput } from './breedingStore';
import { appendPregnancyRecheck, restorePreviousPregnancyCheck } from './shared/pregnancyCheckHistory';
import { completedScheduleIds } from './shared/scheduleCompletion';

test('recheck history survives cloud normalization, independent reads, unrelated edit and cancellation',async()=>{
  const old=process.env.FARMPRO_DATA_DIR;
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'farmpro-recheck-'));
  process.env.FARMPRO_DATA_DIR=root;
  try {
    await runWithFarm('recheck-history-test',async()=>{
      const first=await syncBreeding('b1',{cowEarTag:'1234',cowName:'fixture',inseminationDate:'2026-10-01',breedingStatus:'種付実施',
        pregnancyCheckDate:'2026-11-01',pregnancyResult:'再鑑定予定',pregnancyScheduleId:'schedule:1',recheckExpectedDate:'2026-11-15'} as BreedingSyncInput);
      const input={...first,pregnancyCheckDate:'2026-11-16',pregnancyResult:'受胎',recheckExpectedDate:''};
      const saved=await syncBreeding('b1',{...input,...appendPregnancyRecheck(first,input,'recheck-sync','2026-12-24','schedule:2')});
      const [remote]=await listBreedings();
      assert.equal(remote.pregnancyCheckId,'recheck-sync');
      assert.equal(remote.pregnancyCheckHistory?.[0].scheduleId,'schedule:1');
      const plans=[{id:'schedule:1',title:'妊娠鑑定',targetNumber:'1234',status:'未完了',dueDate:'2026-11-01'},
        {id:'schedule:2',title:'再鑑定',targetNumber:'1234',status:'未完了',dueDate:'2026-11-15'}];
      const ledger={cattle:[{earTag:'1234'}],calves:[]};
      assert.deepEqual([...completedScheduleIds(plans,ledger,{breedings:[remote]},'2026-12-24')],['schedule:1','schedule:2']);
      const {pregnancyCheckHistory:_oldClientOmission,...legacy}=saved;
      const edited=await syncBreeding('b1',{...legacy,note:'別端末からの備考修正'});
      assert.deepEqual(edited.pregnancyCheckHistory,remote.pregnancyCheckHistory);
      const restored=await syncBreeding('b1',{...edited,...restorePreviousPregnancyCheck(edited)});
      assert.equal(restored.pregnancyCheckHistory?.length,0);
      assert.deepEqual([...completedScheduleIds(plans,ledger,{breedings:[restored]},'2026-12-24')],['schedule:1']);
    });
    await runWithFarm('other-recheck-test',async()=>assert.equal((await listBreedings()).length,0));
  } finally {if(old===undefined)delete process.env.FARMPRO_DATA_DIR;else process.env.FARMPRO_DATA_DIR=old;await fs.rm(root,{recursive:true,force:true});}
});
