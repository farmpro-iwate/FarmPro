import assert from 'node:assert/strict';
import { before, after, test } from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { runWithFarm } from './farmContext';
import { syncSchedule, listSyncedSchedules } from './scheduleSyncStore';
import { syncBreeding, listBreedings, type BreedingSyncInput } from './breedingStore';
import { completedScheduleIds } from './shared/scheduleCompletion';

const previous = process.env.FARMPRO_DATA_DIR;
let root: string;
before(async()=>{root=await fs.mkdtemp(path.join(os.tmpdir(),'farmpro-schedule-execution-'));process.env.FARMPRO_DATA_DIR=root;});
after(async()=>{if(previous===undefined)delete process.env.FARMPRO_DATA_DIR;else process.env.FARMPRO_DATA_DIR=previous;await fs.rm(root,{recursive:true,force:true});});

test('two-device schedule identity and scoped heat reference survive cloud normalization; correction restores the plan', async()=>{
  await runWithFarm('schedule-execution-fixture',async()=>{
    const cow={id:123,earTag:'9130',name:'fixture',birthday:'2020-01-01',syncId:'ear:9130',animalUid:'12345678-1234-4123-8123-123456789abc'};
    const uid=cow.animalUid;
    const schedule=await syncSchedule('schedule:9',{id:'schedule:9',title:'発情確認',status:'未完了',dueDate:'2026-12-20',targetNumber:'9130',targetName:'fixture',targetAnimalKind:'cattle',targetAnimalUid:uid,targetBirthday:cow.birthday});
    const dir=path.join(root,'farms','schedule-execution-fixture');
    await fs.writeFile(path.join(dir,'cattle-record-sync.json'),JSON.stringify([{id:cow.syncId,animalUid:uid}]));
    const row=await syncBreeding('heat-1',{cowEarTag:'9130',cowName:'fixture',targetAnimalUid:uid,targetAnimalSyncId:cow.syncId,targetAnimalKind:'cattle',heatDate:'2026-12-22',breedingStatus:'発情確認',heatScheduleId:'schedule:9'} as BreedingSyncInput);
    const schedules=await listSyncedSchedules();
    assert.equal(schedules[0].targetAnimalUid,uid);
    assert.equal(schedules[0].targetAnimalKind,'cattle');
    assert.equal(schedules[0].targetBirthday,cow.birthday);
    const ledger={cattle:[cow],calves:[{id:99,calfNumber:'9130'}]};
    assert.deepEqual([...completedScheduleIds(schedules,ledger,{breedings:await listBreedings()},'2026-12-24')],[schedule.id]);
    await syncBreeding(row.id,{...row,heatDate:''});
    assert.equal(completedScheduleIds(schedules,ledger,{breedings:await listBreedings()},'2026-12-24').size,0);
    assert.equal((await listSyncedSchedules())[0].status,'未完了');
  });
  await runWithFarm('other-fixture',async()=>{
    assert.equal((await listSyncedSchedules()).length,0);
    assert.equal((await listBreedings()).length,0);
  });
});
