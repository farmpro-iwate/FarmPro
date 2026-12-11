import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { clearStore, getAllRecords, saveRecordPreservingTimestamps } from '../storage/repository';
import { openFarmProDatabase } from '../storage/db';
import { readLocalAnimalIdentitySnapshot } from './localAnimalIdentitySnapshot';

vi.mock('./authClient', () => ({
  getStoredAuthUser: () => {
    const value = window.localStorage.getItem('farmpro.authUser');
    return value ? JSON.parse(value) : null;
  },
}));

function setFarm(farmId: string) {
  window.localStorage.setItem('farmpro.authUser', JSON.stringify({
    id: 'fixture-user', farmId, active: true, plan: 'free',
  }));
}

describe('Issue #947 farm-scoped read-only animal snapshot', () => {
  beforeEach(async () => {
    window.localStorage.clear();
    setFarm('fixture-farm-a');
    await clearStore('calves');
    await clearStore('cattle');
  });

  it('reads original calf and cattle rows, not sales, finance or notes; does not write back', async () => {
    await saveRecordPreservingTimestamps('calves', {
      id: 14, calfNumber: '6967', calvingId: 'birth-1',
      salePrice: 900000, note: 'sensitive',
    });
    await saveRecordPreservingTimestamps('cattle', {
      id: 14, earTag: '1111', note: 'private',
    });
    const beforeCalves = await getAllRecords('calves');
    const beforeCattle = await getAllRecords('cattle');
    const report = await readLocalAnimalIdentitySnapshot('pc');
    expect(report.rawCounts).toEqual({ calves: 1, cattle: 1 });
    expect(report.snapshot.calves).toEqual([{ id: 14, calfNumber: '6967', calvingId: 'birth-1' }]);
    expect(report.snapshot.cattle).toEqual([{ id: 14, earTag: '1111' }]);
    expect(JSON.stringify(report)).not.toContain('900000');
    expect(JSON.stringify(report)).not.toContain('sensitive');
    expect(await getAllRecords('calves')).toEqual(beforeCalves);
    expect(await getAllRecords('cattle')).toEqual(beforeCattle);
  });

  it('does not silently merge two calf rows referring to the same calving', async () => {
    await saveRecordPreservingTimestamps('calves', { id: 1, calfNumber: '1001', calvingId: 'birth-X' });
    await saveRecordPreservingTimestamps('calves', { id: 2, calfNumber: '1002', calvingId: 'birth-X' });
    const report = await readLocalAnimalIdentitySnapshot('phone');
    expect(report.rawCounts.calves).toBe(2);
    expect(report.snapshot.calves).toHaveLength(2);
  });

  it('never opens another farm\'s data and does not create a missing farm database', async () => {
    await saveRecordPreservingTimestamps('calves', { id: 77, calfNumber: 'private-a' });
    setFarm('fixture-farm-absent');
    await expect(readLocalAnimalIdentitySnapshot('phone')).rejects.toThrow('既存の農場データベース');
    setFarm('fixture-farm-a');
    expect((await getAllRecords('calves')).map(row => row.id)).toContain(77);
  });

  it('refuses inactive session before opening IndexedDB', async () => {
    window.localStorage.clear();
    await expect(readLocalAnimalIdentitySnapshot('pc')).rejects.toThrow('農場とログイン状態');
  });

  it('rejects source labels other than PC or phone', async () => {
    await expect(readLocalAnimalIdentitySnapshot('cloud' as never)).rejects.toThrow('取得元');
  });

  it('opens existing scoped database without any schema changes', async () => {
    const db = await openFarmProDatabase();
    const version = db.version;
    const report = await readLocalAnimalIdentitySnapshot('pc');
    expect(report.rawCounts).toEqual({ calves: 0, cattle: 0 });
    expect(db.version).toBe(version);
  });
});
