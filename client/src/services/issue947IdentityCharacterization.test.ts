import 'fake-indexeddb/auto';

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { clearStore, getAllRecords, saveRecordPreservingTimestamps } from '../storage/repository';
import { getCalf, getCalfList, updateCalfFeedingWeaning } from './calfApi';

/**
 * Issue #947: CURRENT-BEHAVIOR CHARACTERIZATION ONLY.
 *
 * These isolated tests deliberately document two unsafe behaviors of the old
 * identity model. They are not the acceptance tests for the proposed animalUid
 * implementation, and a passing test does NOT mean the risks are fixed.
 * Do not execute with a real farm DB or deploy as a fix.
 */
function fixtureUser() {
  window.localStorage.setItem('farmpro.authUser', JSON.stringify({
    id: 'audit-test-user', farmId: 'audit-issue-947-fictitious-farm',
    name: 'Audit Fixture', farmName: 'Fictitious Farm',
    role: 'owner', active: true, plan: 'free',
  }));
  window.localStorage.setItem('farmpro.plan', 'free');
}

function fictitiousCalf(id: number, calfNumber: string, calvingId: string) {
  return {
    id,
    calfNumber,
    identificationNumber: '',
    calvingId,
    name: calfNumber,
    birthday: '2026-10-01',
    sex: '雌',
    motherName: '架空母牛',
    feedingMethod: '人工哺育',
    weaningStatus: '離乳前',
    weaningDate: '',
    milkEndDate: '',
    managementStatus: '育成中',
    createdAt: '2026-10-01T00:00:00.000Z',
    updatedAt: '2026-10-01T01:00:00.000Z',
  };
}

describe('Issue #947: legacy identity collision characterization (not yet fixed)', () => {
  beforeEach(async () => {
    vi.restoreAllMocks();
    window.localStorage.clear();
    fixtureUser();
    await clearStore('calves');
  });

  it('currently returns 4 visible items from 5 retained rows when two share a calvingId', async () => {
    const rows = [
      fictitiousCalf(1, 'TEST-0001', 'birth-a'),
      fictitiousCalf(2, 'TEST-0002', 'birth-b'),
      fictitiousCalf(3, 'TEST-0003', 'birth-c'),
      fictitiousCalf(4, 'TEST-0004', 'birth-d'),
      fictitiousCalf(5, 'TEST-0005', 'birth-d'),
    ];
    for (const row of rows) await saveRecordPreservingTimestamps('calves', row);

    const visible = await getCalfList();
    const stored = await getAllRecords('calves');

    // The records are not deleted, but the legacy deduplication hides one row.
    expect(stored).toHaveLength(5);
    expect(visible).toHaveLength(4);
    expect(visible.filter(row => row.calvingId === 'birth-d')).toHaveLength(1);
  });

  it('currently accepts an old numeric route ID after its underlying animal changes', async () => {
    // The editing UI originally loaded animal A at local id 14.
    const original = fictitiousCalf(14, 'TEST-6967', 'birth-original');
    await saveRecordPreservingTimestamps('calves', original);
    const opened = await getCalf('14');
    expect(opened.calfNumber).toBe('TEST-6967');

    // Simulate a changed local mapping before the user clicks Save.
    // The next row is a different imaginary calf, not a legitimate update.
    const replacement = fictitiousCalf(14, 'TEST-1111', 'birth-replacement');
    await saveRecordPreservingTimestamps('calves', replacement);

    // Existing API receives only the numeric route id and changed feeding
    // fields; it never receives the identity/revision opened by the editor.
    await updateCalfFeedingWeaning('14', {
      feedingMethod: '人工哺育',
      weaningStatus: '離乳済み',
      weaningDate: '2026-11-21',
      weaningWeight: 90,
      weaningStarterAmount: 1,
      milkAmount: 0,
      starterAmount: 0,
      milkEndDate: '2026-11-21',
      motherSeparationDate: '',
    });

    const stored = await getCalf('14');
    // Characterization of current risk, NOT desired behavior:
    expect(stored.calfNumber).toBe('TEST-1111');
    expect(stored.milkEndDate).toBe('2026-11-21');
    expect(stored.calvingId).toBe('birth-replacement');
  });
});
