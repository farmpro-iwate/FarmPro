import 'fake-indexeddb/auto';

import { beforeEach, describe, expect, it } from 'vitest';
import { createFarmProBackup, serializeFarmProBackup } from './backup';
import { parseFarmProBackupJson } from './backup-import';
import { restoreFarmProBackup } from './backup-restore';
import { FARM_PRO_STORE_NAMES } from './db';
import { clearStore, getAllRecords, saveRecord } from './repository';
import type { FarmProBackup } from './backup';

const fixtureFarmId = 'free-backup-safety-fixture';

describe('Free offline backup and restore safety', () => {
  beforeEach(async () => {
    window.localStorage.clear();
    window.localStorage.setItem('farmpro.authUser', JSON.stringify({
      id: 'free-backup-user', farmId: fixtureFarmId,
      name: 'Free tester', farmName: 'Backup test farm',
      role: 'owner', active: true, plan: 'free',
    }));
    for (const storeName of FARM_PRO_STORE_NAMES) await clearStore(storeName);
  });

  it('exports and restores related calf and sale records without loss', async () => {
    const calf = { id: 1, calfNumber: 'FREE-BACKUP-1', birthday: '2026-11-11',
      managementStatus: '育成中', createdAt: '2026-11-11T00:00:00Z' };
    const sale = { id: 11, calfId: '1', targetNumber: 'FREE-BACKUP-1',
      targetType: '子牛', status: '精算待ち', amount: 200000 };
    await saveRecord('calves', calf);
    await saveRecord('sales', sale);
    const exported = await createFarmProBackup('free-test');
    const imported = parseFarmProBackupJson(serializeFarmProBackup(exported));
    expect(imported.farm?.id).toBe(fixtureFarmId);
    expect(imported.stores.calves).toHaveLength(1);
    expect(imported.stores.sales).toHaveLength(1);

    await clearStore('calves');
    await clearStore('sales');
    await restoreFarmProBackup(imported);
    expect((await getAllRecords('calves')).map(r => r.calfNumber)).toEqual(['FREE-BACKUP-1']);
    expect((await getAllRecords('sales')).map(r => r.targetNumber)).toEqual(['FREE-BACKUP-1']);
  });

  it('rejects malformed backup before changing any existing record', async () => {
    await saveRecord('calves', { id: 1, calfNumber: 'KEEP-THIS-CALF' });
    const backup = await createFarmProBackup('free-test');
    const invalid = {
      ...backup,
      stores: { ...backup.stores, calves: [{ calfNumber: 'MISSING-ID' }] },
    } as unknown as FarmProBackup;
    await expect(restoreFarmProBackup(invalid)).rejects.toThrow();
    expect((await getAllRecords('calves')).map(r => r.calfNumber)).toEqual(['KEEP-THIS-CALF']);
  });

  it('rolls back all stores if a later record fails during restore', async () => {
    await saveRecord('calves', { id: 1, calfNumber: 'ORIGINAL-CALF' });
    await saveRecord('sales', { id: 3, targetNumber: 'ORIGINAL-SALE' });
    const backup = await createFarmProBackup('free-test');
    const corrupt = {
      ...backup,
      stores: {
        ...backup.stores,
        calves: [{ id: 2, calfNumber: 'SHOULD-ROLL-BACK' }],
        sales: [{ id: 4, targetNumber: 'SHOULD-ROLL-BACK' }, { id: 5, impossible: () => null }],
      },
    } as unknown as FarmProBackup;
    await expect(restoreFarmProBackup(corrupt)).rejects.toThrow();
    expect((await getAllRecords('calves')).map(r => r.calfNumber)).toEqual(['ORIGINAL-CALF']);
    expect((await getAllRecords('sales')).map(r => r.targetNumber)).toEqual(['ORIGINAL-SALE']);
  });
});
