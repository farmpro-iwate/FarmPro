import assert from 'node:assert/strict';
import { before, after, test } from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { runWithFarm } from './farmContext';
import { listSyncedCalves, syncCalf } from './calfSyncStore';

const oldDataDir = process.env.FARMPRO_DATA_DIR;
let dir = '';
before(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'farmpro-calf-uid-'));
  process.env.FARMPRO_DATA_DIR = dir;
});
after(async () => {
  if (oldDataDir === undefined) delete process.env.FARMPRO_DATA_DIR;
  else process.env.FARMPRO_DATA_DIR = oldDataDir;
  if (dir) await fs.rm(dir, { recursive: true, force: true });
});

const uid1 = '11111111-1111-4111-8111-111111111111';
const uid2 = '22222222-2222-4222-8222-222222222222';
const input = (id: string) => ({
  id, calfNumber: 'TEST-UID', birthday: '2026-01-01',
  updatedAt: '2026-12-03T00:00:00.000Z',
});

test('new calf cloud record can keep a unique UUID without rekeying sync id', async () => {
  await runWithFarm('calf-uid-create', async () => {
    const saved = await syncCalf('manual-calf:new', { ...input('manual-calf:new'), animalUid: uid1 },
      { ifNoneMatch: '*' });
    assert.equal(saved.animalUid, uid1);
    assert.equal(saved.id, 'manual-calf:new');
    assert.equal((await listSyncedCalves())[0].animalUid, uid1);
  });
});

test('duplicate UID across different cloud calf records is refused without changes', async () => {
  await runWithFarm('calf-uid-duplicate', async () => {
    await syncCalf('manual-calf:a', { ...input('manual-calf:a'), animalUid: uid1 }, { ifNoneMatch: '*' });
    const before = await listSyncedCalves();
    await assert.rejects(syncCalf('manual-calf:b', { ...input('manual-calf:b'), animalUid: uid1 },
      { ifNoneMatch: '*' }), /CALF_ANIMAL_UID_CONFLICT/);
    assert.deepEqual(await listSyncedCalves(), before);
  });
});

test('UID cannot be switched after adoption; old client omission preserves UID', async () => {
  await runWithFarm('calf-uid-immutable', async () => {
    const initial = await syncCalf('manual-calf:a', { ...input('manual-calf:a'), animalUid: uid1 },
      { ifNoneMatch: '*' });
    const before = await listSyncedCalves();
    await assert.rejects(syncCalf(initial.id, { ...initial, animalUid: uid2 },
      { ifMatch: initial.cloudUpdatedAt }), /CALF_ANIMAL_UID_CONFLICT/);
    assert.deepEqual(await listSyncedCalves(), before);
    const updated = await syncCalf(initial.id, { ...input(initial.id), name: 'Old client edit' },
      { ifMatch: initial.cloudUpdatedAt });
    assert.equal(updated.animalUid, uid1);
  });
});

test('existing legacy calf requires revision condition before adopting a new UID', async () => {
  await runWithFarm('calf-uid-adoption', async () => {
    const first = await syncCalf('calving:legacy', input('calving:legacy'));
    await assert.rejects(syncCalf(first.id, { ...first, animalUid: uid1 }),
      /CALF_ANIMAL_UID_PRECONDITION_REQUIRED/);
    const saved = await syncCalf(first.id, { ...first, animalUid: uid1 },
      { ifMatch: first.cloudUpdatedAt });
    assert.equal(saved.animalUid, uid1);
    await assert.rejects(syncCalf(first.id, { ...first, animalUid: uid2 },
      { ifMatch: first.cloudUpdatedAt }), /CALF_ANIMAL_UID_CONFLICT/);
  });
});

test('invalid UUID is refused for new calf and no record is created', async () => {
  await runWithFarm('calf-uid-invalid', async () => {
    await assert.rejects(syncCalf('manual-calf:bad', { ...input('manual-calf:bad'), animalUid: 'calving:123' },
      { ifNoneMatch: '*' }), /CALF_ANIMAL_UID_INVALID/);
    assert.deepEqual(await listSyncedCalves(), []);
  });
});

test('new different cloud sync key cannot create a second calf 6892 with the same formal tag', async () => {
  await runWithFarm('calf-key-duplicate-tag', async () => {
    await syncCalf('calving:original', { ...input('calving:original'), calfNumber: '6892' },
      { ifNoneMatch: '*' });
    const before = await listSyncedCalves();
    await assert.rejects(
      syncCalf('calving:new', { ...input('calving:new'), calfNumber: '6892' },
        { ifNoneMatch: '*' }),
      /CALF_SYNC_IDENTITY_COLLISION/,
    );
    assert.deepEqual(await listSyncedCalves(), before);
  });
});

test('new different sync key cannot create a second calf linked to same calving', async () => {
  await runWithFarm('calf-key-duplicate-calving', async () => {
    await syncCalf('manual-calf:a',
      { ...input('manual-calf:a'), calfNumber: '6001', calvingId: 'birth-1' },
      { ifNoneMatch: '*' });
    const before = await listSyncedCalves();
    await assert.rejects(
      syncCalf('manual-calf:b',
        { ...input('manual-calf:b'), calfNumber: '6002', calvingId: 'birth-1' },
        { ifNoneMatch: '*' }),
      /CALF_SYNC_IDENTITY_COLLISION/,
    );
    assert.deepEqual(await listSyncedCalves(), before);
  });
});

test('legacy records sharing a tag stay editable but cannot create new conflicts', async () => {
  await runWithFarm('calf-existing-duplicate-tag', async () => {
    const first = await syncCalf('manual-calf:a',
      { ...input('manual-calf:a'), calfNumber: '6892' }, { ifNoneMatch: '*' });
    // Simulate pre-existing duplicate history. Never delete or merge this row.
    const { readJson, writeJson } = await import('./jsonStore');
    const rows = await readJson('calves-sync.json', []);
    await writeJson('calves-sync.json', [
      ...rows, { ...first, id: 'manual-calf:legacy', animalUid: undefined,
        calfNumber: '6892', cloudUpdatedAt: '2026-11-01T00:00:00.000Z' },
    ]);
    const edited = await syncCalf(first.id,
      { ...first, name: 'Legitimate note correction' }, { ifMatch: first.cloudUpdatedAt });
    assert.equal(edited.name, 'Legitimate note correction');
    assert.equal((await listSyncedCalves()).length, 2);
    await assert.rejects(syncCalf('manual-calf:third',
      { ...input('manual-calf:third'), calfNumber: '6892' }, { ifNoneMatch: '*' }),
      /CALF_SYNC_IDENTITY_COLLISION/);
  });
});

test('new calf with different tag and calving remains allowed', async () => {
  await runWithFarm('calf-key-distinct', async () => {
    await syncCalf('manual-calf:a', { ...input('manual-calf:a'), calfNumber: '6892' }, { ifNoneMatch: '*' });
    await syncCalf('manual-calf:b', { ...input('manual-calf:b'), calfNumber: '6967' }, { ifNoneMatch: '*' });
    assert.equal((await listSyncedCalves()).length, 2);
  });
});
