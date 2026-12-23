import assert from 'node:assert/strict';
import { before, after, test } from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { runWithFarm } from './farmContext';
import { readJson, writeJson } from './jsonStore';
import { listSyncedMasterRecords, syncMasterRecord, tombstoneMasterRecord, type SyncedMasterRecord } from './masterRecordSyncStore';

const oldRoot = process.env.FARMPRO_DATA_DIR;
let root: string;
before(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'master-receive-'));
  process.env.FARMPRO_DATA_DIR = root;
});
after(async () => {
  if (oldRoot === undefined) delete process.env.FARMPRO_DATA_DIR;
  else process.env.FARMPRO_DATA_DIR = oldRoot;
  await fs.rm(root, { recursive: true, force: true });
});
const old = '2026-01-01T09:00:00.000Z';
const master = (id: string, name: string, extra: Partial<SyncedMasterRecord> = {}): SyncedMasterRecord =>
  ({ id, name, category: 'feed', active: true, createdAt: old, updatedAt: old, cloudUpdatedAt: old, ...extra });

test('master GET is stable and retains original persisted dates without writing', async () => {
  await runWithFarm('master-stable-fixture', async () => {
    const rows = [master('old', 'old'), master('legacy', 'legacy', { cloudUpdatedAt: undefined })];
    await writeJson('master-record-sync.json', rows);
    const first = await listSyncedMasterRecords();
    assert.deepEqual(await listSyncedMasterRecords(), first);
    assert.ok(first.every(row => row.cloudUpdatedAt === old));
    assert.deepEqual(await readJson<SyncedMasterRecord[]>('master-record-sync.json', []), JSON.parse(JSON.stringify(rows)));
  });
});

test('same-farm concurrent creates, edit and tombstone never lose distinct acknowledged rows', async () => {
  await runWithFarm('master-concurrency-fixture', async () => {
    const original = await syncMasterRecord('original', master('original','original'));
    await Promise.all([
      ...Array.from({ length: 16 }, (_, i) => syncMasterRecord('row-' + i, master('row-' + i, 'feed-' + i))),
      tombstoneMasterRecord('original'),
    ]);
    const rows = await listSyncedMasterRecords();
    assert.equal(rows.length, 17);
    const deleted = rows.find(row => row.id === 'original')!;
    assert.ok(deleted.deletedAt);
    assert.ok(Date.parse(deleted.cloudUpdatedAt!) > Date.parse(original.cloudUpdatedAt!));
    const edited = await syncMasterRecord('row-1', master('row-1','feed-1', { code: 'X' }));
    assert.equal((await listSyncedMasterRecords()).find(row => row.id === 'row-1')?.code, 'X');
    assert.equal((await listSyncedMasterRecords()).find(row => row.id === 'row-1')?.cloudUpdatedAt, edited.cloudUpdatedAt);
  });
});

test('create-only recovery refuses existing IDs, same-name rows and tombstones without changing bytes', async () => {
  await runWithFarm('master-recovery-fixture', async () => {
    await syncMasterRecord('saved', master('saved','same name', { note: 'existing' }));
    await syncMasterRecord('deleted', master('deleted','old deleted'));
    await tombstoneMasterRecord('deleted');
    const before = await readJson<SyncedMasterRecord[]>('master-record-sync.json', []);
    for (const candidate of [master('saved','new name'), master('different','SAME NAME'),
      master('deleted','new name'), master('different','old deleted')]) {
      await assert.rejects(syncMasterRecord(candidate.id, candidate, { createOnly: true }), /MASTER_RECOVERY_CONFLICT/);
    }
    await assert.rejects(syncMasterRecord('unverified', master('unverified','unverified',{cloudUpdatedAt:undefined}), {createOnly:true}), /INVALID_MASTER_RECOVERY/);
    assert.deepEqual(await readJson<SyncedMasterRecord[]>('master-record-sync.json', []), before);
    const recovered = await syncMasterRecord('missing', master('missing','new feed'), { createOnly: true });
    assert.equal(recovered.id, 'missing');
    assert.equal((await listSyncedMasterRecords()).length, 3);
    const after = await readJson<SyncedMasterRecord[]>('master-record-sync.json', []);
    assert.deepEqual(after.slice(0, 2), before);
  });
});

test('two simultaneous create-only attempts cannot overwrite the first arrival', async () => {
  await runWithFarm('master-race-fixture', async () => {
    const results = await Promise.allSettled([
      syncMasterRecord('missing', master('missing','new feed',{note:'first'}), {createOnly:true}),
      syncMasterRecord('missing', master('missing','new feed',{note:'second'}), {createOnly:true}),
    ]);
    assert.equal(results.filter(row => row.status === 'fulfilled').length, 1);
    assert.equal(results.filter(row => row.status === 'rejected').length, 1);
    const rows = await listSyncedMasterRecords();
    assert.equal(rows.length,1);
    assert.equal(rows[0].note,'first');
  });
  await runWithFarm('master-other-fixture', async () => {
    assert.deepEqual(await listSyncedMasterRecords(),[]);
  });
});


test('JAN remains separate from existing code, survives old-client omissions, and is farm isolated', async () => {
  const barcode = '4901234567894';
  await runWithFarm('master-jan-fixture', async () => {
    const first = await syncMasterRecord('first', master('first', '配合飼料', { barcode, code: 'FEED-1' }));
    assert.equal(first.barcode, barcode);
    const edited = await syncMasterRecord('first', master('first', '配合飼料', { code: 'FEED-2' }));
    assert.equal(edited.barcode, barcode);
    assert.equal(edited.code, 'FEED-2');
    const before = await listSyncedMasterRecords();
    await assert.rejects(syncMasterRecord('bad', master('bad', 'invalid', { barcode: '4901234567890' })), /INVALID_FEED_BARCODE/);
    await assert.rejects(syncMasterRecord('medicine', master('medicine', '薬', { barcode, category: 'medicine' })), /INVALID_FEED_BARCODE/);
    await assert.rejects(syncMasterRecord('other', master('other', '別飼料', { barcode })), /DUPLICATED_FEED_BARCODE/);
    assert.deepEqual(await listSyncedMasterRecords(), before);
  });
  await runWithFarm('master-jan-other-farm', async () => {
    const second = await syncMasterRecord('other', master('other', '別農場', { barcode }));
    assert.equal(second.barcode, barcode);
  });
  await runWithFarm('master-jan-fixture', async () => {
    await syncMasterRecord('first', master('first', '配合飼料', { barcode: '' }));
    assert.equal((await listSyncedMasterRecords())[0].barcode, '');
    await syncMasterRecord('other', master('other', '別飼料', { barcode }));
    assert.equal((await listSyncedMasterRecords()).length, 2);
  });
});
test('concurrent JAN registration with different names has exactly one cloud winner', async () => {
  await runWithFarm('master-jan-race-fixture', async () => {
    const barcode = '00000017';
    const results = await Promise.allSettled([
      syncMasterRecord('a', master('a', 'A', { barcode })),
      syncMasterRecord('b', master('b', 'B', { barcode })),
    ]);
    assert.equal(results.filter(row => row.status === 'fulfilled').length, 1);
    assert.equal((await listSyncedMasterRecords()).length, 1);
  });
});

test('manufacturer Code 39 is stored separately from JAN and duplicate registration fails closed', async () => {
  await runWithFarm('master-code39-fixture', async () => {
    const barcode='CODE39:322248';
    await syncMasterRecord('p1', master('p1','maker feed',{barcode,code:'INTERNAL'}));
    const edited=await syncMasterRecord('p1',master('p1','maker feed',{code:'CHANGED'}));
    assert.equal(edited.barcode,barcode);
    assert.equal(edited.code,'CHANGED');
    await assert.rejects(syncMasterRecord('p2',master('p2','another maker',{barcode})),/DUPLICATED_FEED_BARCODE/);
    await assert.rejects(syncMasterRecord('p3',master('p3','raw',{barcode:'322248'})),/INVALID_FEED_BARCODE/);
    await syncMasterRecord('p4',master('p4','JAN',{barcode:'00000017'}));
    await syncMasterRecord('p5',master('p5','manufacturer number',{barcode:'CODE39:00000017'}));
    assert.equal((await listSyncedMasterRecords()).length,3);
  });
  await runWithFarm('master-code39-other', async () => {
    assert.equal((await syncMasterRecord('other',master('other','other',{barcode:'CODE39:322248'}))).barcode,'CODE39:322248');
  });
});
