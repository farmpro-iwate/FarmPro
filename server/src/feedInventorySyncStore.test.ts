import assert from 'node:assert/strict';
import { before, after, test } from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { runWithFarm } from './farmContext';
import { readJson, writeJson } from './jsonStore';
import { listSyncedFeedInventory, syncFeedInventory, type SyncedFeedInventoryRecord } from './feedInventorySyncStore';

const oldRoot = process.env.FARMPRO_DATA_DIR;
let root: string;
before(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'feed-inventory-receive-'));
  process.env.FARMPRO_DATA_DIR = root;
});
after(async () => {
  if (oldRoot === undefined) delete process.env.FARMPRO_DATA_DIR;
  else process.env.FARMPRO_DATA_DIR = oldRoot;
  await fs.rm(root, { recursive: true, force: true });
});

test('GET preserves original persisted revision and never rewrites a legacy row', async () => {
  await runWithFarm('feed-revision-fixture', async () => {
    const rows: SyncedFeedInventoryRecord[] = [
      { id: 'existing', transactionType: '出庫', quantity: '20', cloudUpdatedAt: '2026-01-01T09:00:00.000Z' },
      { id: 'legacy', updatedAt: '2026-01-02T09:00:00.000Z' },
      { id: 'tombstone', deletedAt: '2026-01-03T09:00:00.000Z' },
    ];
    await writeJson('feed-inventory-sync.json', rows);
    const first = await listSyncedFeedInventory();
    const second = await listSyncedFeedInventory();
    assert.deepEqual(first, second);
    assert.equal(first.find(r => r.id === 'existing')?.cloudUpdatedAt, rows[0].cloudUpdatedAt);
    assert.equal(first.find(r => r.id === 'legacy')?.cloudUpdatedAt, rows[1].updatedAt);
    assert.equal(first.find(r => r.id === 'tombstone')?.cloudUpdatedAt, rows[2].deletedAt);
    assert.deepEqual(await readJson<SyncedFeedInventoryRecord[]>('feed-inventory-sync.json', []), rows);
  });
});

test('write advances only its own revision, while simultaneous same-farm writes preserve every distinct record', async () => {
  await runWithFarm('feed-concurrency-fixture', async () => {
    const base = await syncFeedInventory('base', { id: 'base', quantity: '1' });
    const results = await Promise.all(Array.from({ length: 16 }, (_, i) =>
      syncFeedInventory('row-' + i, { id: 'row-' + i, quantity: String(i) })));
    const list = await listSyncedFeedInventory();
    assert.equal(list.length, 17);
    assert.equal(list.find(row => row.id === 'base')?.cloudUpdatedAt, base.cloudUpdatedAt);
    for (const result of results) assert.equal(list.find(row => row.id === result.id)?.cloudUpdatedAt, result.cloudUpdatedAt);
    const updated = await syncFeedInventory('base', { id: 'base', quantity: '2', cloudUpdatedAt: '1900-01-01T00:00:00Z' });
    assert.ok(Date.parse(updated.cloudUpdatedAt!) > Date.parse(base.cloudUpdatedAt!));
    assert.equal((await listSyncedFeedInventory()).find(row => row.id === 'base')?.quantity, '2');
  });
});

test('other farms receive none of these stock records', async () => {
  await runWithFarm('feed-other-fixture', async () => {
    assert.deepEqual(await listSyncedFeedInventory(), []);
    await syncFeedInventory('base', { id: 'base', quantity: '99' });
    assert.equal((await listSyncedFeedInventory())[0].quantity, '99');
  });
  await runWithFarm('feed-concurrency-fixture', async () => {
    assert.equal((await listSyncedFeedInventory()).find(row => row.id === 'base')?.quantity, '2');
  });
});
