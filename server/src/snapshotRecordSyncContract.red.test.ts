import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { runWithFarm } from './farmContext';
import { listSyncedSales, syncSale, type SyncedSaleRecord } from './salesSyncStore';
import { listSyncedFeedInventory, syncFeedInventory } from './feedInventorySyncStore';

// Fictional farms and temporary directory only. These deliberately RED
// tests describe the revision contract missing from the current stores.
const previousDataDir = process.env.FARMPRO_DATA_DIR;
let root = '';
before(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'farmpro-revision-contract-'));
  process.env.FARMPRO_DATA_DIR = root;
});
after(async () => {
  if (previousDataDir === undefined) delete process.env.FARMPRO_DATA_DIR;
  else process.env.FARMPRO_DATA_DIR = previousDataDir;
  if (root) await fs.rm(root, { recursive: true, force: true });
});

test('RED: an old PC sale revision must not overwrite a newer phone sale revision', async () => {
  await runWithFarm('fixture-sale-stale-ack', async () => {
    const input: SyncedSaleRecord = {
      id: 'fixture:sale-1', targetType: '子牛', calfId: 'fixture:calf-1',
      targetNumber: 'TEST-0001', birthday: '2026-01-01',
      targetName: '架空子牛', status: '出荷予定', memo: 'original',
    };
    const original = await syncSale(input.id, input);
    // Phone edits the same sale successfully.
    const phone = await syncSale(input.id, { ...original, memo: 'newer-phone-edit' });
    assert.equal((await listSyncedSales())[0].memo, 'newer-phone-edit');
    // Old PC still has its original cloudUpdatedAt and sends a stale edit.
    await assert.rejects(
      syncSale(input.id, { ...original, memo: 'stale-pc-edit', cloudUpdatedAt: original.cloudUpdatedAt }),
      /PRECONDITION_FAILED|REVISION_CONFLICT|STALE_SALE/,
    );
    assert.equal((await listSyncedSales())[0].memo, phone.memo);
  });
});

test('RED: an old PC feed inventory revision must not replace newer phone stock content', async () => {
  await runWithFarm('fixture-feed-stale-ack', async () => {
    const input = {
      id: 'fixture:feed-1', transactionDate: '2026-12-01',
      feedName: '架空飼料', transactionType: '入庫',
      quantity: '10', unit: '袋', memo: 'original',
    };
    const original = await syncFeedInventory(input.id, input);
    const phone = await syncFeedInventory(input.id, { ...original, quantity: '20', memo: 'newer-phone-edit' });
    assert.equal((await listSyncedFeedInventory()).find(row => row.id === input.id)?.quantity, '20');
    await assert.rejects(
      syncFeedInventory(input.id, { ...original, quantity: '5', memo: 'stale-pc-edit', cloudUpdatedAt: original.cloudUpdatedAt }),
      /PRECONDITION_FAILED|REVISION_CONFLICT|STALE_FEED/,
    );
    assert.equal((await listSyncedFeedInventory()).find(row => row.id === input.id)?.quantity, phone.quantity);
  });
});
