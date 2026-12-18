import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { FARM_PRO_DB_VERSION, FARM_PRO_STORE_NAMES, openFarmProDatabase } from './db';
import type { FarmProBackup } from './backup';
import { restoreFarmProBackup } from './backup-restore';
import { getAllRecords, saveRecordPreservingTimestamps } from './repository';

const auth = vi.hoisted(() => ({ plan: 'free' }));
vi.mock('../services/authClient', () => ({
  getStoredAuthUser: () => ({ id: 'test-user', farmId: 'atomic-restore-test-farm', active: true, plan: auth.plan }),
}));
afterEach(() => { auth.plan = 'free'; });

function backup(): FarmProBackup {
  const stores = Object.fromEntries(
    FARM_PRO_STORE_NAMES.map((name) => [name, []]),
  ) as unknown as FarmProBackup['stores'];
  stores.cattle = [{ id: 'new-cow', name: 'new' }];
  stores.supplyInventory = [{ id: 'new-medicine', action: '購入' }];
  return {
    format: 'farmpro-backup', schemaVersion: FARM_PRO_DB_VERSION, appVersion: 'test',
    exportedAt: '2026-10-29T00:00:00.000Z', stores,
  };
}

async function seedExistingData() {
  const db = await openFarmProDatabase();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(FARM_PRO_STORE_NAMES, 'readwrite');
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error);
    for (const name of FARM_PRO_STORE_NAMES) tx.objectStore(name).clear();
    tx.objectStore('cattle').put({ id: 'old-cow', name: 'preserve me' });
    tx.objectStore('supplyInventory').put({ id: 'old-medicine', action: '購入' });
  });
}

describe('atomic backup restore', () => {
  it('rejects duplicate calf primary keys without changing any existing ledger', async () => {
    await seedExistingData();
    const input = backup();
    input.stores.calves = [
      { id: 81, calvingId: 'birth-947', calfNumber: 'TEMP-A' },
      { id: 81, calvingId: 'birth-947', calfNumber: 'TEMP-B' },
    ];
    const beforeCattle = await getAllRecords('cattle');
    const beforeInventory = await getAllRecords('supplyInventory');
    await expect(restoreFarmProBackup(input)).rejects.toThrow('calves に同じ保存ID');
    expect(await getAllRecords('cattle')).toEqual(beforeCattle);
    expect(await getAllRecords('supplyInventory')).toEqual(beforeInventory);
    expect(await getAllRecords('calves')).toEqual([]);
  });

  it('preserves distinct historical calf originals linked to one calving when restoring', async () => {
    await seedExistingData();
    const input = backup();
    input.stores.calves = [
      { id: 81, calvingId: 'birth-947', calfNumber: 'TEMP-A' },
      { id: 82, calvingId: 'birth-947', calfNumber: 'TEMP-B' },
    ];
    await restoreFarmProBackup(input);
    expect((await getAllRecords('calves')).map(row => row.id).sort()).toEqual([81, 82]);
  });

  it('restoring the same backup twice does not append duplicate calf rows', async () => {
    await seedExistingData();
    const input = backup();
    input.stores.calves = [{
      id: 81, calvingId: 'birth-947', calfNumber: 'TEMP-A',
      createdAt: '2026-11-11T00:00:00.000Z', updatedAt: '2026-11-11T00:00:00.000Z',
    }];
    await restoreFarmProBackup(input);
    const once = await getAllRecords('calves');
    await restoreFarmProBackup(input);
    expect(await getAllRecords('calves')).toEqual(once);
  });

  it('rejects another farm backup before opening a destructive transaction', async () => {
    await seedExistingData();
    const otherFarm = backup();
    otherFarm.farm = { id: 'another-farm', name: '別農場' };
    await expect(restoreFarmProBackup(otherFarm)).rejects.toThrow('別の農場');
    expect((await getAllRecords('cattle')).map(row => row.id)).toEqual(['old-cow']);
    expect((await getAllRecords('supplyInventory')).map(row => row.id)).toEqual(['old-medicine']);
  });

  it('allows a verified matching farm backup without losing existing restore behavior', async () => {
    await seedExistingData();
    const ownFarm = backup();
    ownFarm.farm = { id: 'atomic-restore-test-farm', name: '自農場' };
    await restoreFarmProBackup(ownFarm);
    expect((await getAllRecords('cattle')).map(row => row.id)).toEqual(['new-cow']);
  });

  it('replaces all stores together on success', async () => {
    await seedExistingData();
    await restoreFarmProBackup(backup());
    expect((await getAllRecords('cattle')).map(row => row.id)).toEqual(['new-cow']);
    expect((await getAllRecords('supplyInventory')).map(row => row.id)).toEqual(['new-medicine']);
  });

  it.each([
    ['treatments', 'treatmentSyncOrigin', 'treatmentSyncBase'],
    ['breedings', 'breedingSyncOrigin', 'breedingSyncBase'],
    ['blvTests', 'blvSyncOrigin', 'blvSyncBase'],
    ['feedingAlertActions', 'feedingAlertActionSyncOrigin', 'feedingAlertActionSyncBase'],
    ['fatteningTransitions', 'fatteningTransitionSyncOrigin', 'fatteningTransitionSyncBase'],
    ['activityRecords', 'activityRecordSyncOrigin', 'activityRecordSyncBase'],
  ] as const)('restores %s content without adopting its old automatic retry permission', async (storeName, originKey, baseKey) => {
    await seedExistingData();
    const input = backup();
    const record = {
      id: 'pending-record', cloudSyncPending: true, medicineCost: '1200', medicalFee: '3400',
      unknownBusinessField: { note: 'keep this field' },
      createdAt: '2026-11-02T00:00:00.000Z', updatedAt: '2026-11-02T00:01:00.000Z',
      [originKey]: { version: 1, farmId: 'atomic-restore-test-farm', userId: 'test-user', ownerId: 'same-browser' },
      [baseKey]: { version: 1, record: null },
    };
    input.stores[storeName] = [record];
    const { [originKey]: _origin, ...expected } = record;

    await restoreFarmProBackup(input);

    expect(await getAllRecords(storeName)).toEqual([expected]);
    expect(input.stores[storeName]).toEqual([record]);
    expect(record[originKey]).toBeDefined();
  });

  it('復元した子牛の未送信記録は元端末の自動再送権限を継承しない', async () => {
    await seedExistingData();
    const input = backup();
    const original = {
      id: 81, calfNumber: 'TEMP-947', birthday: '2026-11-11',
      syncRecordId: 'manual-calf:restore-947', cloudSyncPending: true,
      animalSyncOrigin: {
        version: 1, farmId: 'atomic-restore-test-farm', userId: 'test-user', ownerId: 'old-device',
      },
      animalSyncBase: null,
      animalSyncAttempt: { id: 'manual-calf:restore-947', calfNumber: 'TEMP-947' },
      createdAt: '2026-11-11T00:00:00.000Z', updatedAt: '2026-11-11T01:00:00.000Z',
    };
    input.stores.calves = [original];
    await restoreFarmProBackup(input);
    const restored = (await getAllRecords('calves'))[0] as typeof original;
    expect(restored).toMatchObject({
      id: 81, calfNumber: 'TEMP-947',
      syncRecordId: 'manual-calf:restore-947',
      cloudSyncPending: true,
      animalSyncBase: null,
      animalSyncAttempt: original.animalSyncAttempt,
      createdAt: original.createdAt,
      updatedAt: original.updatedAt,
    });
    expect(restored).not.toHaveProperty('animalSyncOrigin');
    expect(input.stores.calves[0]).toEqual(original);
  });

  it.each([
    ['cattle', 'animalSyncOrigin'],
    ['calvings', 'calvingPortableSyncOwner'],
    ['expenses', 'expenseRetryOrigin'],
    ['metadata', 'ownerId'],
  ] as const)('retains restored %s records without adopting retry ownership', async (store, ownerKey) => {
    await seedExistingData();
    const input = backup();
    const record = { id: store === 'metadata' ? 'supply-linked-sync:expense-1' : 'pending-record',
      [ownerKey]: 'original-device', cloudSyncPending: true, amount: 12000,
      createdAt: '2026-11-11T00:00:00.000Z', updatedAt: '2026-11-11T01:00:00.000Z' };
    input.stores[store] = [record];
    await restoreFarmProBackup(input);
    const { [ownerKey]: _owner, ...expected } = record;
    expect(await getAllRecords(store)).toEqual([expected]);
    expect(input.stores[store]).toEqual([record]);
  });

  it.each(['sales', 'expenses', 'metadata'] as const)('paid restore protects existing %s outbox and every ledger', async store => {
    await seedExistingData();
    auth.plan = 'standard';
    const record = { id: store === 'metadata' ? 'supply-linked-sync:expense-1' : 'pending-record',
      ...(store !== 'metadata' ? { cloudSyncPending: true } : {}), amount: 12000 };
    await saveRecordPreservingTimestamps(store, record);
    const before = await getAllRecords(store);
    const cattle = await getAllRecords('cattle');
    const inventory = await getAllRecords('supplyInventory');
    await expect(restoreFarmProBackup(backup())).rejects.toThrow('未送信');
    expect(await getAllRecords(store)).toEqual(before);
    expect(await getAllRecords('cattle')).toEqual(cattle);
    expect(await getAllRecords('supplyInventory')).toEqual(inventory);
  });

  it('rolls back every store if a later store fails to write', async () => {
    await seedExistingData();
    const input = backup();
    // IndexedDB cannot clone functions: this forces a failure after cattle has been cleared.
    input.stores.supplyInventory = [{ id: 'uncloneable', callback: () => true }] as never;
    await expect(restoreFarmProBackup(input)).rejects.toThrow();
    expect((await getAllRecords('cattle')).map(row => row.id)).toEqual(['old-cow']);
    expect((await getAllRecords('supplyInventory')).map(row => row.id)).toEqual(['old-medicine']);
  });

  it('rejects v3 backup without touching existing inventory or cattle', async () => {
    await seedExistingData();
    const input = backup();
    input.schemaVersion = 3;
    input.stores.supplyInventory = [];
    await expect(restoreFarmProBackup(input)).rejects.toThrow('在庫を消さない');
    expect((await getAllRecords('cattle')).map(row => row.id)).toEqual(['old-cow']);
    expect((await getAllRecords('supplyInventory')).map(row => row.id)).toEqual(['old-medicine']);
  });

  it('rejects malformed stores before any modification', async () => {
    await seedExistingData();
    const input = backup();
    input.stores.expenses = undefined as never;
    await expect(restoreFarmProBackup(input)).rejects.toThrow('expenses');
    expect((await getAllRecords('cattle')).map(row => row.id)).toEqual(['old-cow']);
  });

  it.each([3, 4])('rejects an old v%s backup without erasing newer activity records or other ledgers', async schemaVersion => {
    await seedExistingData();
    const activity = await saveRecordPreservingTimestamps('activityRecords', {
      id: 'existing-activity', activityType: 'farm', title: '作業を記録', recordDate: '2026-11-03',
    });
    const input = { ...backup(), schemaVersion };
    await expect(restoreFarmProBackup(input)).rejects.toThrow('農場作業・個体の記録を消さない');
    expect(await getAllRecords('activityRecords')).toEqual([activity]);
    expect((await getAllRecords('cattle')).map(row => row.id)).toEqual(['old-cow']);
    expect((await getAllRecords('supplyInventory')).map(row => row.id)).toEqual(['old-medicine']);
  });
});

describe('snapshot preflight inside the replacement transaction', () => {
  it('reads the live local records before writes and aborts all stores on rejection', async () => {
    await seedExistingData();
    await saveRecordPreservingTimestamps('calves', { id:'late-calf', name:'受信前に保存', cloudSyncPending:true });
    const before = await getAllRecords('calves');
    const beforeCattle = await getAllRecords('cattle');
    const beforeInventory = await getAllRecords('supplyInventory');
    await expect(restoreFarmProBackup(backup(), current => {
      expect(current.calves).toEqual(before);
      throw new Error('未送信を保護');
    })).rejects.toThrow('未送信を保護');
    expect(await getAllRecords('calves')).toEqual(before);
    expect(await getAllRecords('cattle')).toEqual(beforeCattle);
    expect(await getAllRecords('supplyInventory')).toEqual(beforeInventory);
  });
});
