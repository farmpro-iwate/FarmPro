import assert from 'node:assert/strict';
import {before,after,test} from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {runWithFarm} from './farmContext';
import {syncCalving,listSyncedCalvings,type SyncedCalvingRecord} from './calvingSyncStore';
const prior=process.env.FARMPRO_DATA_DIR;
let root:string;
before(async()=>{root=await fs.mkdtemp(path.join(os.tmpdir(),'farmpro-calving-links-'));process.env.FARMPRO_DATA_DIR=root;});
after(async()=>{if(prior===undefined)delete process.env.FARMPRO_DATA_DIR;else process.env.FARMPRO_DATA_DIR=prior;await fs.rm(root,{recursive:true,force:true});});
const uid='aaaa1111-1111-4111-8111-111111111111',child='bbbb2222-2222-4222-8222-222222222222';
const record:SyncedCalvingRecord={id:'birth-1',cowId:'1234',cowName:'fixture',targetAnimalUid:uid,targetAnimalSyncId:'idn:1234567890',targetAnimalKind:'cattle',actualCalvingDate:'2026-12-18',registeredToCalfLedger:false,updatedAt:'2026-12-18T00:00:00Z'};
async function seed(farm:string){
 const dir=path.join(root,'farms',farm);await fs.mkdir(dir,{recursive:true});
 await fs.writeFile(path.join(dir,'cattle-record-sync.json'),JSON.stringify([{id:record.targetAnimalSyncId,animalUid:uid}]));
 await fs.writeFile(path.join(dir,'calves-sync.json'),JSON.stringify([{id:'calving:birth-1',animalUid:child,calvingId:'birth-1'}]));
}
test('two-farm isolation, verified mother and child, conditional edits and deletion',async()=>{
 await seed('other-calving');
 await runWithFarm('main-calving',async()=>{
  await assert.rejects(syncCalving(record.id,record,{ifNoneMatch:'*'}),/SOURCE_PENDING/);
  await seed('main-calving');
  const first=await syncCalving(record.id,{...record,cattleId:'66'},{ifNoneMatch:'*'});
  assert.equal(first.cattleId,'');
  const linked={...record,registeredToCalfLedger:true,calfAnimalUid:child,calfSyncRecordId:'calving:birth-1',calfId:'99',updatedAt:'2026-12-18T01:00:00Z'};
  await assert.rejects(syncCalving(record.id,{...linked,calfAnimalUid:uid},{ifMatch:JSON.stringify(first.cloudUpdatedAt)}),/LINK_CONFLICT/);
  const saved=await syncCalving(record.id,linked,{ifMatch:JSON.stringify(first.cloudUpdatedAt)});
  assert.equal(saved.calfId,'');assert.equal(saved.calfAnimalUid,child);
  const replay=await syncCalving(record.id,linked,{ifMatch:JSON.stringify(first.cloudUpdatedAt)});
  assert.equal(replay.cloudUpdatedAt,saved.cloudUpdatedAt);
  const before=await listSyncedCalvings();
  await assert.rejects(syncCalving(record.id,{...linked,memo:'stale'},{ifMatch:JSON.stringify(first.cloudUpdatedAt)}),/SYNC_CONFLICT/);
  await assert.rejects(syncCalving(record.id,{...linked,cowId:'9999'},{ifMatch:JSON.stringify(saved.cloudUpdatedAt)}),/LINK_CONFLICT/);
  await assert.rejects(syncCalving(record.id,{...linked,registeredToCalfLedger:false},{ifMatch:JSON.stringify(saved.cloudUpdatedAt)}),/LINK_CONFLICT/);
  assert.deepEqual(await listSyncedCalvings(),before);
  await syncCalving(record.id,{id:record.id,deletedAt:'2026-12-18T02:00:00Z',updatedAt:'2026-12-18T02:00:00Z'},{ifMatch:JSON.stringify(saved.cloudUpdatedAt)});
  await assert.rejects(syncCalving(record.id,linked,{ifMatch:JSON.stringify(saved.cloudUpdatedAt)}),/DELETED/);
 });
});
