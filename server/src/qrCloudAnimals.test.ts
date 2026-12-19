import assert from 'node:assert/strict';
import { test } from 'node:test';
import { projectQrAnimals, isUnambiguous } from './qrCloudAnimals';
import type { SyncedCattleRecord } from './cattleRecordSyncStore';
import type { SyncedCalfRecord } from './calfSyncStore';
const cow: SyncedCattleRecord = {id:'ear:1111',earTag:'1111',identificationNumber:'1234567890',name:'試験牛',birthday:'2020-01-01',sex:'雌',createdAt:'2026-01-01'};
const calf: SyncedCalfRecord = {id:'manual-calf:test',calfNumber:'2222',identificationNumber:'1234567891',name:'試験子牛',birthday:'2026-01-01',sex:'雄',managementStatus:'育成中'};
test('stable cloud identity survives local legacy ID differences, but never physical changes',()=>{
  const rows=projectQrAnimals([cow],[calf],[]);
  assert.ok(rows.every(r=>r.active && isUnambiguous(r,rows)));
  assert.equal(projectQrAnimals([{...cow,legacyId:987}],[calf],[])[0].id,rows[0].id);
  assert.notEqual(projectQrAnimals([{...cow,name:'別の牛'}],[],[])[0].id,rows[0].id);
  assert.notEqual(projectQrAnimals([{...cow,createdAt:'2026-01-02'}],[],[])[0].id,rows[0].id);
});
test('duplicate stable key, physical tag, temporary calf, sale and promotion fail closed',()=>{
  const duplicate=projectQrAnimals([cow,{...cow,id:'ear:another'}],[],[]);
  assert.ok(duplicate.every(r=>!isUnambiguous(r,duplicate)));
  const rows=projectQrAnimals([cow],[{...calf,calfNumber:'TEMP-2222',identificationNumber:''}],[]);
  assert.equal(isUnambiguous(rows[1],rows),false);
  assert.equal(projectQrAnimals([cow],[],[{id:'sale:test',targetType:'成牛',targetNumber:'1111',status:'販売済み'}])[0].active,false);
  assert.equal(projectQrAnimals([],[{...calf,promotedCattleId:1}],[])[0].active,false);
  assert.equal(projectQrAnimals([{...cow,deletedAt:'2026-12-19'}],[],[])[0].active,false);
});
