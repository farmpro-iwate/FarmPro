import assert from 'node:assert/strict';
import { before, after, test } from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { runWithFarm } from './farmContext';
import { syncCalf, listSyncedCalves, deleteSyncedCalf } from './calfSyncStore';
import { syncCattleRecord, listSyncedCattleRecords, deleteSyncedCattleRecord, createSyncedCattleRecordIfAbsent } from './cattleRecordSyncStore';

const previousDir = process.env.FARMPRO_DATA_DIR;
let dir = '';
before(async () => { dir = await fs.mkdtemp(path.join(os.tmpdir(), 'farmpro-uid-contract-')); process.env.FARMPRO_DATA_DIR = dir; });
after(async () => {
  if (previousDir === undefined) delete process.env.FARMPRO_DATA_DIR;
  else process.env.FARMPRO_DATA_DIR = previousDir;
  if (dir) await fs.rm(dir,{recursive:true,force:true});
});
const persisted = <T>(row:T):T => JSON.parse(JSON.stringify(row)) as T;
const uid = 'aaaa1111-1111-4111-8111-111111111111';
const otherUid = 'bbbb2222-2222-4222-8222-222222222222';
const calf = (id:string, tag='1001') => ({id,calfNumber:tag,name:'試験子牛',birthday:'2026-01-01',updatedAt:'2026-12-03T00:00:00.000Z'});
const cow = (id:string, tag='2001') => ({id,earTag:tag,name:'試験牛',birthday:'2024-01-01',updatedAt:'2026-12-03T00:00:00.000Z'});

test('calf: UUID stays immutable through ear-tag change and old-client omission; stale revisions fail', async () => {
  await runWithFarm('uid-calf-immutable', async () => {
    const first = await syncCalf('a',{...calf('a'),animalUid:uid},{ifNoneMatch:'*'});
    const before = await listSyncedCalves();
    await assert.rejects(syncCalf('a',{...first,animalUid:otherUid},{ifMatch:first.cloudUpdatedAt}),/ANIMAL_UID_CONFLICT/);
    await assert.rejects(syncCalf('a',{...calf('a'),name:'old'}),/ANIMAL_UID_PRECONDITION_REQUIRED/);
    assert.deepEqual(await listSyncedCalves(),before);
    const edited = await syncCalf('a',calf('a','1002'),{ifMatch:first.cloudUpdatedAt});
    assert.equal(edited.animalUid,uid);
    assert.equal(edited.calfNumber,'1002');
    await assert.rejects(syncCalf('a',{...calf('a'),name:'stale'},{ifMatch:first.cloudUpdatedAt}),/CALF_SYNC_PRECONDITION_FAILED/);
    assert.deepEqual(await listSyncedCalves(),[persisted(edited)]);
  });
});

test('calf: UID collision including case variant and tombstone is refused', async () => {
  await runWithFarm('uid-calf-duplicate', async () => {
    const first = await syncCalf('a',{...calf('a'),animalUid:uid},{ifNoneMatch:'*'});
    await assert.rejects(syncCalf('b',{...calf('b','1002'),animalUid:uid.toUpperCase()},{ifNoneMatch:'*'}),/ANIMAL_UID_CONFLICT/);
    await assert.rejects(deleteSyncedCalf('a'),/ANIMAL_UID_PRECONDITION_REQUIRED/);
    const deleted = await deleteSyncedCalf('a',{ifMatch:first.cloudUpdatedAt});
    assert.equal(deleted.animalUid,uid);
    await assert.rejects(syncCalf('b',{...calf('b','1002'),animalUid:uid},{ifNoneMatch:'*'}),/ANIMAL_UID_CONFLICT/);
    assert.deepEqual(await listSyncedCalves(),[persisted(deleted)]);
  });
});

test('cattle: UUID retained through tag change, no unversioned updates or deletes', async () => {
  await runWithFarm('uid-cattle-immutable', async () => {
    const first = await syncCattleRecord('a',{...cow('a'),animalUid:uid},{ifNoneMatch:'*'});
    await assert.rejects(syncCattleRecord('a',{...first,animalUid:otherUid},{ifMatch:first.cloudUpdatedAt}),/ANIMAL_UID_CONFLICT/);
    await assert.rejects(syncCattleRecord('a',cow('a','2002')),/ANIMAL_UID_PRECONDITION_REQUIRED/);
    await assert.rejects(deleteSyncedCattleRecord('a'),/ANIMAL_UID_PRECONDITION_REQUIRED/);
    const edited = await syncCattleRecord('a',cow('a','2002'),{ifMatch:first.cloudUpdatedAt});
    assert.equal(edited.animalUid,uid);
    assert.equal(edited.earTag,'2002');
    await assert.rejects(syncCattleRecord('b',{...cow('b','2003'),animalUid:uid.toUpperCase()},{ifNoneMatch:'*'}),/ANIMAL_UID_CONFLICT/);
    assert.deepEqual(await listSyncedCattleRecords(),[persisted(edited)]);
  });
});

test('legacy records need reviewed migration, even if revision matches; normal old edit remains permitted', async () => {
  await runWithFarm('uid-legacy-no-adopt', async () => {
    const a=await syncCalf('a',calf('a'));
    const b=await syncCattleRecord('b',cow('b'));
    await assert.rejects(syncCalf('a',{...a,animalUid:uid},{ifMatch:a.cloudUpdatedAt}),/ANIMAL_UID_REVIEW_REQUIRED/);
    await assert.rejects(syncCattleRecord('b',{...b,animalUid:uid},{ifMatch:b.cloudUpdatedAt}),/ANIMAL_UID_REVIEW_REQUIRED/);
    assert.deepEqual(await listSyncedCalves(),[persisted(a)]);
    assert.deepEqual(await listSyncedCattleRecords(),[persisted(b)]);
    assert.equal((await syncCalf('a',{...a,name:'旧端末の編集'})).name,'旧端末の編集');
    assert.equal((await syncCattleRecord('b',{...b,name:'旧端末の編集'})).name,'旧端末の編集');
  });
});

test('new UID requires explicit create-only and a valid UUID; create-only cattle route also enforces uniqueness', async () => {
  await runWithFarm('uid-create-guard', async () => {
    await assert.rejects(syncCalf('a',{...calf('a'),animalUid:'local-calf:14'},{ifNoneMatch:'*'}),/ANIMAL_UID_INVALID/);
    await assert.rejects(syncCalf('a',{...calf('a'),animalUid:uid}),/ANIMAL_UID_PRECONDITION_REQUIRED/);
    await assert.rejects(syncCattleRecord('a',{...cow('a'),animalUid:uid}),/ANIMAL_UID_PRECONDITION_REQUIRED/);
    assert.deepEqual(await listSyncedCalves(),[]);
    assert.deepEqual(await listSyncedCattleRecords(),[]);
    const first=await createSyncedCattleRecordIfAbsent('idn:1234567890',{...cow('idn:1234567890'),identificationNumber:'1234567890',animalUid:uid});
    await assert.rejects(createSyncedCattleRecordIfAbsent('idn:1234567891',{...cow('idn:1234567891','2002'),identificationNumber:'1234567891',animalUid:uid}),/ANIMAL_UID_CONFLICT/);
    assert.deepEqual(await listSyncedCattleRecords(),[persisted(first)]);
  });
});

test('same UID is scoped to the authenticated farm, not to device numeric IDs', async () => {
  await runWithFarm('uid-farm-one', async () => {
    await syncCattleRecord('14',{...cow('14'),animalUid:uid},{ifNoneMatch:'*'});
    await syncCalf('14',{...calf('14'),animalUid:otherUid},{ifNoneMatch:'*'});
  });
  await runWithFarm('uid-farm-two', async () => {
    assert.deepEqual(await listSyncedCattleRecords(),[]);
    assert.deepEqual(await listSyncedCalves(),[]);
    await syncCattleRecord('14',{...cow('14','9000'),animalUid:uid},{ifNoneMatch:'*'});
  });
  await runWithFarm('uid-farm-one', async () => {
    assert.equal((await listSyncedCattleRecords())[0].earTag,'2001');
    assert.equal((await listSyncedCalves())[0].animalUid,otherUid);
  });
});
