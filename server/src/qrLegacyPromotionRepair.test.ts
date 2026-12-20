import assert from 'node:assert/strict';
import { test } from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { legacyPromotionProof, runQrLegacyPromotionRepair } from './qrLegacyPromotionRepair';
import type { SyncedCattleRecord } from './cattleRecordSyncStore';
import type { SyncedCalfRecord } from './calfSyncStore';
import { projectQrAnimals, isUnambiguous } from './qrCloudAnimals';

test('reviewed one-animal preview and exact revision apply preserve all other rows and QR identity',async()=>{
 const root = await fs.mkdtemp(path.join(os.tmpdir(),'qr-legacy-repair-'));
 const prior = process.env.FARMPRO_DATA_DIR; process.env.FARMPRO_DATA_DIR=root;
 const farmId='test-farm-qr-repair';
 const folder=path.join(root,'farms',farmId);
 await fs.mkdir(folder,{recursive:true});
 const promotedAt='2026-10-01T00:00:00.000Z';
 const cow:SyncedCattleRecord={ id:'idn:1234567890',earTag:'9990',identificationNumber:'1234567890',
  name:'試験育成牛',birthday:'2026-01-01',sex:'雌',stage:'育成牛',acquisitionMethod:'retained',
  createdAt:'2026-10-01T00:00:00.100Z',updatedAt:promotedAt,cloudUpdatedAt:promotedAt,note:'保存済み' };
 const calf:SyncedCalfRecord={id:'local-calf:99',calfNumber:'9990',identificationNumber:'1234567890',name:'試験育成牛',
  birthday:'2026-01-01',sex:'雌',managementStatus:'育成中',createdAt:'2026-01-01T00:00:00.000Z',
  updatedAt:'2026-01-02T00:00:00.000Z',cloudUpdatedAt:'2026-01-02T00:00:00.000Z',note:'子牛時代のメモ',currentWeight:220};
 const other:SyncedCalfRecord={...calf,id:'local-calf:100',calfNumber:'9991',identificationNumber:'1234567891',name:'別の牛'};
 const sales=[{id:'sale:test',targetNumber:'9990',status:'取消'}];
 const write=(name:string,value:unknown)=>fs.writeFile(path.join(folder,name),JSON.stringify(value),'utf8');
 const read=(name:string)=>fs.readFile(path.join(folder,name),'utf8');
 const env={FARMPRO_QR_PILOT_FARM_ID:farmId,FARMPRO_QR_PILOT_UNTIL:'2099-01-01T00:00:00.000Z'};
 const proof=legacyPromotionProof(farmId,cow,calf,promotedAt);
 const execute=(mode:'preview'|'apply',revision?:string,p=proof)=>runQrLegacyPromotionRepair({...env,
  FARMPRO_QR_LEGACY_PROMOTION_REPAIR:JSON.stringify({mode,proof:p,promotedAt,...(revision?{revision}:{})})});
 try {
  await write('cattle-record-sync.json',[cow]);await write('calves-sync.json',[calf,other]);await write('sales-sync.json',sales);
  const originals=await Promise.all(['cattle-record-sync.json','calves-sync.json','sales-sync.json'].map(read));
  assert.deepEqual(await runQrLegacyPromotionRepair(env),{status:'disabled'});
  assert.deepEqual(await execute('preview',undefined,'0'.repeat(64)),{status:'not-confirmed'});
  const first=await execute('preview');assert.equal(first.status,'preview');assert.match(first.revision!,/^[a-f0-9]{64}$/);
  assert.deepEqual(await Promise.all(['cattle-record-sync.json','calves-sync.json','sales-sync.json'].map(read)),originals);
  assert.deepEqual(await fs.readdir(folder).then(x=>x.sort()),['calves-sync.json','cattle-record-sync.json','sales-sync.json']);
  await write('calves-sync.json',[{...calf,note:'新しい編集'},other]);
  assert.deepEqual(await execute('apply',first.revision),{status:'stale-preview'});
  assert.equal(JSON.parse(await read('calves-sync.json'))[0].managementStatus,'育成中');
  await write('calves-sync.json',[calf,other,{...other,id:'local-calf:101',identificationNumber:calf.identificationNumber}]);
  assert.deepEqual(await execute('preview'),{status:'not-confirmed'});
  await write('calves-sync.json',[calf,other]);
  await write('sales-sync.json',[{...sales[0],status:'販売済み'}]);
  assert.deepEqual(await execute('preview'),{status:'not-confirmed'});
  await write('sales-sync.json',sales);
  const before=projectQrAnimals([cow],[calf,other],sales as never);
  assert.equal(isUnambiguous(before[0],before),false);
  const preview=await execute('preview');assert.equal(preview.status,'preview');
  const results=await Promise.all([execute('apply',preview.revision),execute('apply',preview.revision)]);
  assert.deepEqual(results.map(x=>x.status).sort(),['already-applied','applied']);
  const updated:SyncedCalfRecord[]=JSON.parse(await read('calves-sync.json'));
  assert.equal(updated[0].managementStatus,'牛台帳へ移行済み');assert.equal(updated[0].promotedAt,promotedAt);
  assert.deepEqual({...updated[0],managementStatus:calf.managementStatus,promotedAt:undefined,
    updatedAt:calf.updatedAt,cloudUpdatedAt:calf.cloudUpdatedAt},{...calf,promotedAt:undefined});
  assert.deepEqual(updated[1],other);
  assert.equal(await read('cattle-record-sync.json'),originals[0]);assert.equal(await read('sales-sync.json'),originals[2]);
  const after=projectQrAnimals([cow],updated,sales as never);
  assert.equal(after[0].id,before[0].id); assert.equal(isUnambiguous(after[0],after),true); assert.equal(after[1].active,false);
 } finally {
  if(prior===undefined)delete process.env.FARMPRO_DATA_DIR;else process.env.FARMPRO_DATA_DIR=prior;
  await fs.rm(root,{recursive:true,force:true});
 }
});
