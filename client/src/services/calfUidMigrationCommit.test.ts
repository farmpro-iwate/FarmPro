import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import { clearStore, getAllRecords, saveRecord } from '../storage/repository';
import { commitReviewedCalfUids, type UidMigrationSnapshot } from './calfUidMigrationCommit';

const uid = '11111111-1111-4111-8111-111111111111';
const approval = async (): Promise<UidMigrationSnapshot> => ({
  calves: await getAllRecords('calves'),
  calvings: await getAllRecords('calvings'),
  sales: await getAllRecords('sales'),
});

describe('explicit atomic calf UID migration', () => {
  beforeEach(async () => {
    await clearStore('calves');
    await clearStore('calvings');
    await clearStore('sales');
  });

  it('commits confirmed reciprocal links in one transaction without touching other fields', async () => {
    await saveRecord('calves', {
      id: 2, calfNumber: '5755', calvingId: 'birth-5755',
      syncRecordId: `manual-calf:${uid}`, milkEndDate: '2026-11-28',
    });
    await saveRecord('calvings', { id: 'birth-5755', calfId: '2' });
    await saveRecord('sales', {
      id: 'sale-5755', targetType: '子牛', calfId: '2',
      calvingId: 'birth-5755', targetNumber: '5755', salePrice: '600000',
    });
    const before = await approval();
    await expect(commitReviewedCalfUids({
      confirmed: true, expectedSnapshot: before,
      calfIds: [2], calvingIds: ['birth-5755'], saleIds: ['sale-5755'],
    })).resolves.toEqual({ calves: 1, calvings: 1, sales: 1 });
    const after = await approval();
    expect(after.calves[0]).toEqual({ ...before.calves[0], animalUid: uid });
    expect(after.calvings[0]).toEqual({ ...before.calvings[0], animalUid: uid });
    expect(after.sales[0]).toEqual({ ...before.sales[0], animalUid: uid });
  });

  it('rejects an unverified legacy calf and atomically leaves all stores unchanged', async () => {
    await saveRecord('calves', { id: 14, calfNumber: '仮-1111', syncRecordId: 'calving:shared', calvingId: 'shared' });
    await saveRecord('calvings', { id: 'shared', calfId: '14' });
    const before = await approval();
    await expect(commitReviewedCalfUids({
      confirmed: true, expectedSnapshot: before,
      calfIds: [14], calvingIds: ['shared'], saleIds: [],
    })).rejects.toThrow('データは変更していません');
    expect(await approval()).toEqual(before);
  });

  it('refuses a stale approval when a calf was edited after review', async () => {
    await saveRecord('calves', { id: 2, calfNumber: '5755', syncRecordId: `manual-calf:${uid}` });
    const before = await approval();
    await saveRecord('calves', { ...before.calves[0], calfNumber: '5756' });
    const changed = await approval();
    await expect(commitReviewedCalfUids({
      confirmed: true, expectedSnapshot: before, calfIds: [2], calvingIds: [], saleIds: [],
    })).rejects.toThrow('データは変更していません');
    expect(await approval()).toEqual(changed);
  });

  it('will not approve a sale of 5755 when its birth is reused by provisional calf 1111', async () => {
    await saveRecord('calves', { id: 2, calfNumber: '5755', syncRecordId: `manual-calf:${uid}`,
      calvingId: 'shared' });
    await saveRecord('calves', { id: 14, calfNumber: '仮-1111', calvingId: 'shared' });
    await saveRecord('calvings', { id: 'shared', calfId: '2' });
    await saveRecord('sales', { id: 'sale-5755', targetType: '子牛', calfId: '2',
      calvingId: 'shared', targetNumber: '5755' });
    const before = await approval();
    await expect(commitReviewedCalfUids({
      confirmed: true, expectedSnapshot: before, calfIds: [2], calvingIds: [], saleIds: ['sale-5755'],
    })).rejects.toThrow('データは変更していません');
    expect(await approval()).toEqual(before);
  });

  it('rejects duplicate approval IDs and requires explicit consent', async () => {
    const before = await approval();
    await expect(commitReviewedCalfUids({
      confirmed: true, expectedSnapshot: before, calfIds: [2, 2], calvingIds: [], saleIds: [],
    })).rejects.toThrow('重複');
    await expect(commitReviewedCalfUids({
      confirmed: false, expectedSnapshot: before, calfIds: [], calvingIds: [], saleIds: [],
    } as never)).rejects.toThrow('明示的');
  });
});
