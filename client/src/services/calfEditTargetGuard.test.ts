import 'fake-indexeddb/auto';

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { clearStore, getAllRecords, saveRecordPreservingTimestamps } from '../storage/repository';
import { getAnimalSyncContext } from './animalRecordSyncSafety';
import { snapshotCalfEditTarget, matchesCalfEditTarget } from './calfEditTargetGuard';
import { getCalf, updateCalfFeedingWeaning } from './calfApi';

function setFixtureUser() {
  window.localStorage.setItem('farmpro.authUser', JSON.stringify({
    id: 'guard-test-user',
    farmId: 'guard-test-fictitious-farm',
    role: 'owner', active: true, plan: 'free',
  }));
  window.localStorage.setItem('farmpro.plan', 'free');
}
function fictitiousCalf(id: number, calfNumber: string, calvingId: string) {
  return {
    id, calfNumber, calvingId, identificationNumber: '',
    name: calfNumber, birthday: '2026-10-11', sex: '雌',
    motherName: '架空母牛', feedingMethod: '人工哺育',
    weaningStatus: '離乳前', weaningDate: '', milkEndDate: '',
    managementStatus: '育成中',
    createdAt: '2026-10-11T00:00:00.000Z',
    updatedAt: '2026-10-11T01:00:00.000Z',
  };
}
const change = {
  feedingMethod: '人工哺育' as const,
  weaningStatus: '離乳済み' as const,
  weaningDate: '2026-11-21',
  weaningWeight: 90, weaningStarterAmount: 1,
  milkAmount: 0, starterAmount: 0,
  milkEndDate: '2026-11-21', motherSeparationDate: '',
};

describe('Issue #947: calf feeding edit identity guard (isolated legacy bridge)', () => {
  beforeEach(async () => {
    vi.restoreAllMocks();
    window.localStorage.clear();
    setFixtureUser();
    await clearStore('calves');
  });

  it('refuses a save when numeric local id now identifies a different calf', async () => {
    await saveRecordPreservingTimestamps('calves', fictitiousCalf(14, 'TEST-6967', 'birth-a'));
    const opened = snapshotCalfEditTarget(await getCalf('14'), getAnimalSyncContext().farmId);
    await saveRecordPreservingTimestamps('calves', fictitiousCalf(14, 'TEST-1111', 'birth-b'));

    await expect(updateCalfFeedingWeaning('14', change, opened))
      .rejects.toThrow('編集開始時と異なる子牛');
    expect((await getCalf('14')).calfNumber).toBe('TEST-1111');
    expect((await getCalf('14')).milkEndDate).toBe('');
    expect(await getAllRecords('calves')).toHaveLength(1);
  });

  it('keeps normal feeding updates working when the calf identity is unchanged', async () => {
    await saveRecordPreservingTimestamps('calves', fictitiousCalf(14, 'TEST-6967', 'birth-a'));
    const opened = snapshotCalfEditTarget(await getCalf('14'), getAnimalSyncContext().farmId);
    await updateCalfFeedingWeaning('14', change, opened);
    const saved = await getCalf('14');
    expect(saved.milkEndDate).toBe('2026-11-21');
    expect(saved.calfNumber).toBe('TEST-6967');
  });

  it('refuses changes made under another farm', () => {
    const opened = snapshotCalfEditTarget(fictitiousCalf(14, 'TEST-6967', 'birth-a'), 'farm-one');
    expect(matchesCalfEditTarget(fictitiousCalf(14, 'TEST-6967', 'birth-a'), 'farm-two', opened))
      .toBe(false);
  });

  it('does not identify a calf with only birthday and unnamed identity fields', () => {
    const anonymous = fictitiousCalf(14, '', '');
    const opened = snapshotCalfEditTarget(anonymous, 'farm-one');
    expect(matchesCalfEditTarget(anonymous, 'farm-one', opened)).toBe(false);
  });
});
