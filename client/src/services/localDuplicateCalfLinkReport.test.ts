import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { clearStore, getAllRecords, saveRecordPreservingTimestamps } from '../storage/repository';
import { readLocalDuplicateCalfLinkReport } from './localAnimalIdentitySnapshot';

vi.mock('./authClient', () => ({
  getStoredAuthUser: () => {
    const value = window.localStorage.getItem('farmpro.authUser');
    return value ? JSON.parse(value) : null;
  },
}));

describe('Issue #947 local duplicate link review never changes originals', () => {
  beforeEach(async () => {
    window.localStorage.clear();
    window.localStorage.setItem('farmpro.authUser', JSON.stringify({
      id: 'fixture-user', farmId: 'fixture-farm-dup-review', active: true, plan: 'free',
    }));
    for (const store of ['calves', 'calvings', 'sales', 'treatments', 'feedingAlertActions',
      'feedings', 'activityRecords', 'expenses', 'vaccines'] as const) {
      await clearStore(store);
    }
  });

  it('counts explicit local calf references for two originals, without mutation or private fields', async () => {
    await saveRecordPreservingTimestamps('calves', { id: 12, calfNumber: 'TEMP-c1',
      calvingId: 'c1', birthday: '2026-11-11', memo: 'sensitive calf memo' });
    await saveRecordPreservingTimestamps('calves', { id: 15, calfNumber: 'TEMP-c1',
      calvingId: 'c1', birthday: '2026-11-11' });
    await saveRecordPreservingTimestamps('calvings', { id: 'c1', actualCalvingDate: '2026-11-11' });
    await saveRecordPreservingTimestamps('sales', { id: 's1', targetType: '子牛',
      calfId: '15', calvingId: 'c1', salePrice: '999999' });
    await saveRecordPreservingTimestamps('treatments', { id: 't1', targetCalfId: '12',
      targetNumber: 'TEMP-c1', note: 'private medicine' });
    await saveRecordPreservingTimestamps('expenses', { id: 'e1', calvingId: 'c1', amount: 100000 });
    const before = await Promise.all(['calves','calvings','sales','treatments','expenses'].map(
      store => getAllRecords(store as 'calves' | 'calvings' | 'sales' | 'treatments' | 'expenses')));
    const report = await readLocalDuplicateCalfLinkReport('pc');
    expect(report.originalCalves).toBe(2);
    expect(report.groups).toHaveLength(1);
    expect(report.groups[0].candidates.map(x => x.directLinkTotal)).toEqual([1, 1]);
    expect(report.groups[0].unresolvedRecords).toBe(1);
    expect(report.canDeleteOrMerge).toBe(false);
    for (const secret of ['999999','100000','private medicine','sensitive calf memo','TEMP-c1','"12"','"15"']) {
      expect(JSON.stringify(report)).not.toContain(secret);
    }
    const after = await Promise.all(['calves','calvings','sales','treatments','expenses'].map(
      store => getAllRecords(store as 'calves' | 'calvings' | 'sales' | 'treatments' | 'expenses')));
    expect(after).toEqual(before);
  });

  it('rejects unauthenticated attempts before reading records', async () => {
    window.localStorage.clear();
    await expect(readLocalDuplicateCalfLinkReport('pc')).rejects.toThrow('農場とログイン状態');
  });
});
