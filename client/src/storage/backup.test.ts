import { FARM_PRO_DB_VERSION, FARM_PRO_STORE_NAMES, openFarmProDatabase } from './db';
import 'fake-indexeddb/auto';

Object.defineProperty(globalThis, 'window', {
  value: globalThis,
  writable: true,
});

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createFarmProBackup, serializeFarmProBackup } from './backup';
import { clearStore, saveRecord, saveRecordPreservingTimestamps, getAllRecords } from './repository';

describe('FarmPro backup export', () => {
  beforeEach(async () => {
    window.localStorage.clear();
    window.localStorage.setItem('farmpro.authUser', JSON.stringify({
      id: 'backup-test-user', farmId: 'backup-test-farm', active: true, plan: 'free',
    }));
    await clearStore('cattle');
    await clearStore('metadata');
  });

  it('全ストアを含むバックアップを作成する', async () => {
    await saveRecord('cattle', {
      id: 'cow-1',
      name: '繁殖牛A',
    });

    const backup = await createFarmProBackup('1.6.0');

    expect(backup.format).toBe('farmpro-backup');
    expect(backup.schemaVersion).toBe(FARM_PRO_DB_VERSION);
    expect(backup.appVersion).toBe('1.6.0');
    expect(backup.exportedAt).toBeTruthy();
    expect(backup.stores.cattle).toHaveLength(1);
    expect(backup.stores.cattle[0].id).toBe('cow-1');
    expect(backup.stores.metadata).toEqual([]);
  });

  it('子牛・分娩・販売・治療・経費を原本のまま一括保存し変更しない', async () => {
    const fixture = {
      calves: { id: 91, calfNumber: 'TEMP-fixture', calvingId: 'birth-fixture' },
      calvings: { id: 'birth-fixture', calfId: '91' },
      sales: { id: 'sale-fixture', calfId: '91', amount: 700000 },
      treatments: { id: 92, targetCalfId: '91', memo: '治療記録' },
      expenses: { id: 93, calfId: '91', amount: 1200 },
    };
    for (const store of Object.keys(fixture) as (keyof typeof fixture)[]) {
      await clearStore(store);
      await saveRecordPreservingTimestamps(store, fixture[store]);
    }
    const db = await openFarmProDatabase();
    const transactionSpy = vi.spyOn(db, 'transaction');
    const before = await Promise.all((Object.keys(fixture) as (keyof typeof fixture)[])
      .map(store => getAllRecords(store)));
    transactionSpy.mockClear();
    const backup = await createFarmProBackup('1.6.0');
    const readCalls = transactionSpy.mock.calls.filter(([, mode]) => mode === 'readonly');
    expect(readCalls).toHaveLength(1);
    expect([...readCalls[0][0] as string[]]).toEqual(FARM_PRO_STORE_NAMES);
    for (const store of Object.keys(fixture) as (keyof typeof fixture)[]) {
      expect(backup.stores[store]).toEqual([expect.objectContaining(fixture[store])]);
    }
    expect(await Promise.all((Object.keys(fixture) as (keyof typeof fixture)[])
      .map(store => getAllRecords(store)))).toEqual(before);
    transactionSpy.mockRestore();
  });

  it('ログイン農場を確認できない場合はバックアップを開始しない', async () => {
    window.localStorage.clear();
    await expect(createFarmProBackup('1.6.0')).rejects.toThrow('農場とログイン状態');
  });

  it('バックアップをJSON文字列へ変換する', async () => {
    const backup = await createFarmProBackup('1.6.0');
    const json = serializeFarmProBackup(backup);
    const parsed = JSON.parse(json);

    expect(parsed.format).toBe('farmpro-backup');
    expect(parsed.appVersion).toBe('1.6.0');
    expect(parsed.stores).toBeTruthy();
  });
});
