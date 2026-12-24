import assert from 'node:assert/strict';
import { before, after, test } from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { runWithFarm } from './farmContext';
import { syncSchedule, listSyncedSchedules } from './scheduleSyncStore';
import { syncBreeding, listBreedings, type BreedingSyncInput } from './breedingStore';
import { syncSale, listSyncedSales } from './salesSyncStore';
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


test('scoped insemination, ET, diagnosis and shipment references survive sync without closing the stored plan', async()=>{
  await runWithFarm('work-scope-fixture',async()=>{
    for(const [id,title,targetNumber] of [['1','種付','1234'],['2','受精卵移植','1234'],['3','妊娠鑑定','1234'],['4','出荷','8765']]) {
      await syncSchedule('schedule:'+id,{id:'schedule:'+id,title,targetNumber,dueDate:'2026-12-22',status:'未完了'});
    }
    await syncBreeding('ai-1',{cowEarTag:'1234',cowName:'fixture',inseminationDate:'2026-12-23',inseminationScheduleId:'schedule:1',
      pregnancyCheckDate:'2026-12-23',pregnancyResult:'受胎',pregnancyScheduleId:'schedule:3'} as BreedingSyncInput);
    await syncBreeding('et-1',{cowEarTag:'1234',cowName:'fixture',transferDate:'2026-12-23',transferScheduleId:'schedule:2'} as BreedingSyncInput);
    const sale=await syncSale('sale:ship',{id:'sale:ship',targetType:'子牛',targetNumber:'8765',shippingDate:'2026-12-23',status:'出荷済み',sourceScheduleId:'schedule:4'});
    const ledger={cattle:[{id:5,earTag:'1234',name:'fixture'}],calves:[{id:6,calfNumber:'8765'}]};
    const schedules=await listSyncedSchedules();
    const result=completedScheduleIds(schedules,ledger,{breedings:await listBreedings(),sales:await listSyncedSales()},'2026-12-24');
    assert.deepEqual([...result].sort(),['schedule:1','schedule:2','schedule:3','schedule:4']);
    assert.equal((await listSyncedSales())[0].sourceScheduleId,'schedule:4');
    await syncSale('sale:ship',{...sale,status:'取消'});
    assert.equal(completedScheduleIds(schedules,ledger,{breedings:await listBreedings(),sales:await listSyncedSales()},'2026-12-24').has('schedule:4'),false);
    assert.ok((await listSyncedSchedules()).every(row=>row.status==='未完了'));
  });
});
