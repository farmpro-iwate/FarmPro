import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { runWithFarm } from './farmContext';
import { syncCalf, deleteSyncedCalf, listSyncedCalves } from './calfSyncStore';
import { syncCattleRecord, listSyncedCattleRecords } from './cattleRecordSyncStore';
let root: string;
const prior = process.env.FARMPRO_DATA_DIR;
before(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(),'farmpro-promotion-'));
  process.env.FARMPRO_DATA_DIR = root;
});
after(async () => {
  if (prior === undefined) delete process.env.FARMPRO_DATA_DIR;
  else process.env.FARMPRO_DATA_DIR = prior;
  await fs.rm(root,{recursive:true,force:true});
});
const uid = 'aaaa1111-1111-4111-8111-111111111111';
const calf = {id:'manual-calf:source',animalUid:uid,calfNumber:'1234',name:'source',
  identificationNumber:'1234567890',birthday:'2026-01-01'};
const cow = {id:'idn:1234567890',animalUid:uid,earTag:'1234',name:'source',
  identificationNumber:'1234567890',birthday:'2026-01-01'};
const create = {ifNoneMatch:'*'};
test('verified source, immutable link, no duplicate cattle and no source deletion', async () => {
  await runWithFarm('promotion-source-fixture', async () => {
    const original = await syncCalf(calf.id,calf,create);
    await assert.rejects(syncCattleRecord(cow.id,cow,create),/ANIMAL_PROMOTION_CONFLICT/);
    await assert.rejects(syncCattleRecord(cow.id,{...cow,sourceCalfSyncId:'manual-calf:wrong'},create),/ANIMAL_PROMOTION_SOURCE_REQUIRED/);
    await assert.rejects(syncCattleRecord(cow.id,{...cow,animalUid:'bbbb2222-2222-4222-8222-222222222222',sourceCalfSyncId:calf.id},create),/ANIMAL_PROMOTION_SOURCE_REQUIRED/);
    const saved = await syncCattleRecord(cow.id,{...cow,sourceCalfSyncId:calf.id},create);
    assert.equal(saved.sourceCalfSyncId,calf.id);
    const {sourceCalfSyncId: _source,...oldClient} = saved;
    const edited = await syncCattleRecord(cow.id,{...oldClient,note:'edited'},{ifMatch:JSON.stringify(saved.cloudUpdatedAt)});
    assert.equal(edited.sourceCalfSyncId,calf.id);
    await assert.rejects(syncCattleRecord(cow.id,{...edited,sourceCalfSyncId:'manual-calf:wrong'},{ifMatch:JSON.stringify(edited.cloudUpdatedAt)}),/ANIMAL_PROMOTION_CONFLICT/);
    await assert.rejects(syncCattleRecord('idn:other',{...cow,id:'idn:other',sourceCalfSyncId:calf.id},create));
    await assert.rejects(deleteSyncedCalf(calf.id,{ifMatch:JSON.stringify(original.cloudUpdatedAt)}),/ANIMAL_PROMOTION_CONFLICT/);
    assert.deepEqual(await listSyncedCalves(),JSON.parse(JSON.stringify([original])));
    assert.deepEqual(await listSyncedCattleRecords(),JSON.parse(JSON.stringify([edited])));
  });
});
test('offline order and farm isolation: source first, then retry target', async () => {
  await runWithFarm('promotion-other-fixture',async () => {
    await syncCalf(calf.id,calf,create);
  });
  await runWithFarm('promotion-offline-fixture',async () => {
    await assert.rejects(syncCattleRecord(cow.id,{...cow,sourceCalfSyncId:calf.id},create),/ANIMAL_PROMOTION_SOURCE_REQUIRED/);
    await syncCalf(calf.id,{...calf,managementStatus:'牛台帳へ移行済み'},create);
    const saved = await syncCattleRecord(cow.id,{...cow,sourceCalfSyncId:calf.id},create);
    assert.equal(saved.sourceCalfSyncId,calf.id);
  });
});
test('concurrent direct creation in separate ledgers cannot claim one UID twice', async () => {
  await runWithFarm('promotion-race-fixture',async () => {
    const results = await Promise.allSettled([syncCalf(calf.id,calf,create),
      syncCattleRecord(cow.id,{...cow,identificationNumber:'1234567891'},create)]);
    assert.equal(results.filter(r=>r.status==='fulfilled').length,1);
    assert.equal((await listSyncedCalves()).length+(await listSyncedCattleRecords()).length,1);
  });
});

test('completed source cannot return to active, even before the destination arrives', async () => {
  await runWithFarm('promotion-status-fixture',async () => {
    const source = await syncCalf(calf.id,{...calf,managementStatus:'牛台帳へ移行済み'},create);
    const before = await listSyncedCalves();
    await assert.rejects(syncCalf(calf.id,{...source,managementStatus:'育成中'},{ifMatch:JSON.stringify(source.cloudUpdatedAt)}),/ANIMAL_PROMOTION_CONFLICT/);
    await assert.rejects(deleteSyncedCalf(calf.id,{ifMatch:JSON.stringify(source.cloudUpdatedAt)}),/ANIMAL_PROMOTION_CONFLICT/);
    assert.deepEqual(await listSyncedCalves(),before);
    await syncCattleRecord(cow.id,{...cow,sourceCalfSyncId:calf.id},create);
  });
});
test('sold or deceased calf cannot become a new promoted cow',async () => {
  for (const [index,status] of ['販売済み','死亡・その他'].entries()) {
    await runWithFarm('promotion-ineligible-'+index,async () => {
      await syncCalf(calf.id,{...calf,managementStatus:status},create);
      await assert.rejects(syncCattleRecord(cow.id,{...cow,sourceCalfSyncId:calf.id},create),/ANIMAL_PROMOTION_CONFLICT/);
    });
  }
});
