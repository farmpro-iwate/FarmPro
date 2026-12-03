import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { runWithFarm } from './farmContext';
import { writeJson } from './jsonStore';
import { listSyncedSales, syncSale, type SyncedSaleRecord } from './salesSyncStore';

const previousDataDir = process.env.FARMPRO_DATA_DIR;
let root = '';
before(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'farmpro-sale-duplicates-'));
  process.env.FARMPRO_DATA_DIR = root;
});
after(async () => {
  if (previousDataDir === undefined) delete process.env.FARMPRO_DATA_DIR;
  else process.env.FARMPRO_DATA_DIR = previousDataDir;
  if (root) await fs.rm(root, { recursive: true, force: true });
});

const sale = (id: string, overrides: Partial<SyncedSaleRecord> = {}): SyncedSaleRecord => ({
  id, targetType: '子牛', targetNumber: 'TEST-6408', targetName: '検証子牛',
  calfId: 'test-calf-6408', birthday: '2026-02-06', status: '出荷予定',
  shippingPlanDate: '2026-11-18', saleDate: '', salePrice: '', ...overrides,
});

test('parallel distinct IDs for one calf serialize and one is rejected', async () => {
  await runWithFarm('sales-parallel-fixture', async () => {
    const outcomes = await Promise.allSettled([
      syncSale('sale:first', sale('sale:first')),
      syncSale('sale:second', sale('sale:second', { status: '販売済み', saleDate: '2026-11-18', salePrice: '865000' })),
    ]);
    assert.equal(outcomes.filter(x => x.status === 'fulfilled').length, 1);
    assert.equal(outcomes.filter(x => x.status === 'rejected').length, 1);
    assert.match(String((outcomes.find(x => x.status === 'rejected') as PromiseRejectedResult).reason), /SALE_ANIMAL_DUPLICATE/);
    assert.equal((await listSyncedSales()).length, 1);
  });
});

test('identity fallback uses both ear number and birthday; different calves remain allowed', async () => {
  await runWithFarm('sales-fallback-fixture', async () => {
    await syncSale('a', sale('a', { calfId: '' }));
    await assert.rejects(syncSale('b', sale('b', { calfId: 'calf-new' })), /SALE_ANIMAL_DUPLICATE/);
    await syncSale('c', sale('c', { calfId: '', birthday: '2025-02-06' }));
    await syncSale('d', sale('d', { calfId: '', targetNumber: 'TEST-6409' }));
    assert.equal((await listSyncedSales()).length, 3);
  });
});

test('legacy duplicate sale history survives unchanged edits but new activations are blocked', async () => {
  await runWithFarm('sales-existing-duplicates-fixture', async () => {
    const original = sale('old-plan');
    const sold = sale('old-sold', { status: '販売済み', salePrice: '865000', saleDate: '2026-11-18' });
    await writeJson('sales-sync.json', [original, sold]);
    const edited = await syncSale(original.id, { ...original, memo: '検証のための履歴注記' });
    assert.equal(edited.memo, '検証のための履歴注記');
    await assert.rejects(syncSale(original.id, { ...edited, status: '販売済み', saleDate: '2026-11-18', salePrice: '865000' }, {
      ifMatch: JSON.stringify(edited.cloudUpdatedAt),
    }), /SALE_ANIMAL_DUPLICATE/);
    await assert.rejects(syncSale('third', sale('third')), /SALE_ANIMAL_DUPLICATE/);
    assert.equal((await listSyncedSales()).length, 2);
  });
});

test('canceled and deleted records do not block new records; separate farms are independent', async () => {
  await runWithFarm('sales-history-fixture', async () => {
    await syncSale('cancelled', sale('cancelled', { status: '取消' }));
    await syncSale('active', sale('active'));
    await syncSale('another', sale('another', { calfId: 'another-calf', targetNumber: 'OTHER-100' }));
    assert.equal((await listSyncedSales()).length, 3);
  });
  await runWithFarm('sales-another-farm-fixture', async () => {
    await syncSale('other', sale('other'));
    assert.equal((await listSyncedSales()).length, 1);
  });
});


test('sale revision precondition rejects stale edits without changing the stored sale', async () => {
  await runWithFarm('sales-cas-fixture', async () => {
    const first = await syncSale('sale:cas', sale('sale:cas'), { ifNoneMatch: '*' });
    const second = await syncSale('sale:cas', { ...first, memo: 'PC編集' }, {
      ifMatch: JSON.stringify(first.cloudUpdatedAt),
    });
    await assert.rejects(
      syncSale('sale:cas', { ...first, memo: 'スマホの古い編集' }, {
        ifMatch: JSON.stringify(first.cloudUpdatedAt),
      }),
      /SALE_SYNC_PRECONDITION_FAILED/,
    );
    const rows = await listSyncedSales();
    assert.equal(rows.length, 1);
    assert.equal(rows[0].memo, 'PC編集');
    assert.equal(rows[0].cloudUpdatedAt, second.cloudUpdatedAt);
    assert.notEqual(first.cloudUpdatedAt, second.cloudUpdatedAt);
  });
});

test('sale create-only cannot overwrite an existing sale with the same ID', async () => {
  await runWithFarm('sales-create-only-fixture', async () => {
    await syncSale('sale:one', sale('sale:one'), { ifNoneMatch: '*' });
    await assert.rejects(
      syncSale('sale:one', sale('sale:one', { memo: '不正な上書き' }), { ifNoneMatch: '*' }),
      /SALE_SYNC_PRECONDITION_FAILED/,
    );
    assert.equal((await listSyncedSales())[0].memo || '', '');
  });
});

test('sale conditional deletion rejects outdated revision and preserves the record', async () => {
  await runWithFarm('sales-stale-delete-fixture', async () => {
    const initial = await syncSale('sale:delete', sale('sale:delete'), { ifNoneMatch: '*' });
    await syncSale('sale:delete', { ...initial, memo: '他端末の編集' }, {
      ifMatch: JSON.stringify(initial.cloudUpdatedAt),
    });
    await assert.rejects(syncSale('sale:delete', {
      id: 'sale:delete', deletedAt: '2026-12-03T00:00:00Z',
    }, { ifMatch: JSON.stringify(initial.cloudUpdatedAt) }), /SALE_SYNC_PRECONDITION_FAILED/);
    assert.equal((await listSyncedSales())[0].deletedAt, undefined);
  });
});


test('two devices racing to edit the same sale revision cannot both overwrite', async () => {
  await runWithFarm('sales-same-revision-race-fixture', async () => {
    const initial = await syncSale('sale:race', sale('sale:race'), { ifNoneMatch: '*' });
    const outcomes = await Promise.allSettled([
      syncSale('sale:race', { ...initial, memo: 'PC' }, {
        ifMatch: JSON.stringify(initial.cloudUpdatedAt),
      }),
      syncSale('sale:race', { ...initial, memo: 'スマホ' }, {
        ifMatch: JSON.stringify(initial.cloudUpdatedAt),
      }),
    ]);
    assert.equal(outcomes.filter(x => x.status === 'fulfilled').length, 1);
    assert.equal(outcomes.filter(x => x.status === 'rejected').length, 1);
    assert.match(String((outcomes.find(x => x.status === 'rejected') as PromiseRejectedResult).reason),
      /SALE_SYNC_PRECONDITION_FAILED/);
    assert.equal((await listSyncedSales()).length, 1);
  });
});

test('revision-less legacy writer cannot overwrite a cloud-versioned sale', async () => {
  await runWithFarm('sales-legacy-missing-clock-fixture', async () => {
    const first = await syncSale('sale:no-clock', sale('sale:no-clock'), { ifNoneMatch: '*' });
    await assert.rejects(syncSale('sale:no-clock', sale('sale:no-clock', { memo: '古い端末' })),
      /SALE_SYNC_PRECONDITION_FAILED/);
    await assert.rejects(syncSale('sale:no-clock', {
      id: 'sale:no-clock', deletedAt: '2026-12-03T00:00:00Z',
    }), /SALE_SYNC_PRECONDITION_FAILED/);
    assert.equal((await listSyncedSales())[0].cloudUpdatedAt, first.cloudUpdatedAt);
    assert.equal((await listSyncedSales())[0].deletedAt, undefined);
  });
});

test('legacy client carrying current revision can update without header', async () => {
  await runWithFarm('sales-legacy-current-clock-fixture', async () => {
    const first = await syncSale('sale:old-client', sale('sale:old-client'), { ifNoneMatch: '*' });
    const updated = await syncSale('sale:old-client', { ...first, memo: '旧方式から更新' });
    assert.equal(updated.memo, '旧方式から更新');
    assert.notEqual(updated.cloudUpdatedAt, first.cloudUpdatedAt);
  });
});

test('legacy sale payload revision cannot silently overwrite a newer cloud sale', async () => {
  await runWithFarm('sales-legacy-revision-fixture', async () => {
    const first = await syncSale('sale:legacy', sale('sale:legacy'), { ifNoneMatch: '*' });
    const next = await syncSale('sale:legacy', { ...first, memo: 'PCで更新' }, {
      ifMatch: JSON.stringify(first.cloudUpdatedAt),
    });
    await assert.rejects(syncSale('sale:legacy', { ...first, memo: '古い端末の更新' }),
      /SALE_SYNC_PRECONDITION_FAILED/);
    assert.equal((await listSyncedSales())[0].memo, 'PCで更新');
    assert.notEqual(first.cloudUpdatedAt, next.cloudUpdatedAt);
  });
});

