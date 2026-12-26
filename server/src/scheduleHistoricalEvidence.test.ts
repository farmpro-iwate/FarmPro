import assert from 'node:assert/strict';
import { test } from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { runWithFarm } from './farmContext';
import { syncSchedule, listSyncedSchedules, syncHistoricalEvidence } from './scheduleSyncStore';
import { completedScheduleIds } from './shared/scheduleCompletion';

test('historical evidence cloud patch is revision guarded, exclusive and farm scoped',async()=>{
  const old=process.env.FARMPRO_DATA_DIR;
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'farmpro-history-'));
  process.env.FARMPRO_DATA_DIR=root;
  try {
    await runWithFarm('schedule-history-test',async()=>{
      const a=await syncSchedule('schedule:1',{id:'schedule:1',title:'削蹄',targetNumber:'1234',status:'未完了',dueDate:'2026-12-22',note:'右後肢'});
      const b=await syncSchedule('schedule:2',{...a,id:'schedule:2'});
      const read=await listSyncedSchedules();
      assert.equal(read.find(row=>row.id===a.id)?.cloudUpdatedAt,a.cloudUpdatedAt);
      const ref={action:'hoof' as const,recordKey:'treatment:9',date:'2026-12-20',dueDate:a.dueDate!,note:a.note!};
      const results=await Promise.allSettled([syncHistoricalEvidence(a.id,a.cloudUpdatedAt!,ref),syncHistoricalEvidence(b.id,b.cloudUpdatedAt!,ref)]);
      assert.equal(results.filter(r=>r.status==='fulfilled').length,1);
      const rows=await listSyncedSchedules();
      const winner=rows.find(row=>row.historicalEvidence)!;
      assert.equal(winner.status,'未完了');
      assert.equal(winner.note,'右後肢');
      const ledger={cattle:[{earTag:'1234'}],calves:[]};
      assert.deepEqual([...completedScheduleIds(rows,ledger,{treatments:[{id:'treatment:9',recordType:'削蹄',treatmentDate:ref.date,targetNumber:'1234'}]},'2026-12-24')],[winner.id]);
      await assert.rejects(syncHistoricalEvidence(winner.id,(winner.id===a.id?a:b).cloudUpdatedAt!,null),/SCHEDULE_CONFLICT/);
      const cleared=await syncHistoricalEvidence(winner.id,winner.cloudUpdatedAt!,null);
      assert.equal(cleared.historicalEvidence,null);
      const relinked=await syncHistoricalEvidence(winner.id,cleared.cloudUpdatedAt!,ref);
      const edited=await syncSchedule(winner.id,{...relinked,title:'治療'});
      assert.equal(edited.historicalEvidence,null);
    });
    await runWithFarm('other-schedule-history-test',async()=>assert.equal((await listSyncedSchedules()).length,0));
  } finally {if(old===undefined)delete process.env.FARMPRO_DATA_DIR;else process.env.FARMPRO_DATA_DIR=old;await fs.rm(root,{recursive:true,force:true});}
});
