import { FARM_PRO_DB_VERSION, FARM_PRO_STORE_NAMES } from './db';
import 'fake-indexeddb/auto';

Object.defineProperty(globalThis, 'window', {
  value: globalThis,
  writable: true,
});

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createFarmProBackup, serializeFarmProBackup } from './backup';
const auth = vi.hoisted(() => ({ user: { id: 'backup-user', farmId: 'backup-farm', farmName: 'Farm', active: true } }));
vi.mock('../services/authClient', () => ({ getStoredAuthUser: () => auth.user }));
import { clearStore, saveRecord } from './repository';

describe('FarmPro backup export', () => {
  beforeEach(async () => {
    auth.user = { id: 'backup-user', farmId: 'backup-farm', farmName: 'Farm', active: true };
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

  it('販売・経費・精算情報を全ストア共通の読み取りトランザクションで取得する', async () => {
    await saveRecord('sales', { id: 'sale-1', salePrice: 765000 });
    await saveRecord('expenses', { id: 'expense-1', amount: 12000 });
    await saveRecord('metadata', { id: 'settlement:sale:sale-1', saleId: 'sale-1' });
    const spy = vi.spyOn(IDBDatabase.prototype, 'transaction');
    try {
      const backup = await createFarmProBackup('test');
      expect(spy).toHaveBeenCalledTimes(1);
      expect(spy).toHaveBeenCalledWith(FARM_PRO_STORE_NAMES, 'readonly');
      expect(backup.stores.sales).toEqual(expect.arrayContaining([expect.objectContaining({ id: 'sale-1', salePrice: 765000 })]));
      expect(backup.stores.expenses).toEqual(expect.arrayContaining([expect.objectContaining({ id: 'expense-1', amount: 12000 })]));
      expect(backup.stores.metadata).toEqual(expect.arrayContaining([expect.objectContaining({ id: 'settlement:sale:sale-1' })]));
    } finally { spy.mockRestore(); }
  });

  it('読み取り中にログイン農場が変わったらバックアップを返さない', async () => {
    const original = IDBDatabase.prototype.transaction;
    const spy = vi.spyOn(IDBDatabase.prototype, 'transaction').mockImplementation(function(this: IDBDatabase, ...args: Parameters<IDBDatabase['transaction']>) {
      const tx = original.apply(this, args);
      auth.user = { ...auth.user, farmId: 'other-farm' };
      return tx;
    });
    try {
      await expect(createFarmProBackup('test')).rejects.toThrow('ログイン農場が変わりました');
    } finally { spy.mockRestore(); }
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
