import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import { clearStore, getAllRecords, saveRecordPreservingTimestamps } from '../storage/repository';
import { deleteMatchingUnsharedCalf, getAnimalSyncContext } from './animalRecordSyncSafety';

describe('Issue #947 atomic duplicate calf deletion guard', () => {
  beforeEach(async () => {
    window.localStorage.clear();
    window.localStorage.setItem('farmpro.authUser', JSON.stringify({
      id: 'atomic-delete-fixture-user', farmId: 'atomic-delete-fixture-farm', active: true, plan: 'free',
    }));
    await clearStore('calves');
  });

  it('keeps both calves when the same calving is referenced twice', async () => {
    await saveRecordPreservingTimestamps('calves', { id: 81, calvingId: 'birth-a', birthday: '2026-11-11' });
    await saveRecordPreservingTimestamps('calves', { id: 82, calvingId: 'birth-a', birthday: '2026-11-11' });
    const originals = await getAllRecords('calves');
    for (const row of originals) {
      await expect(deleteMatchingUnsharedCalf(getAnimalSyncContext(), row.id, row)).rejects.toThrow('同じ分娩記録');
    }
    expect(await getAllRecords('calves')).toEqual(originals);
  });

  it('rechecks current rows at commit time even when caller read before a duplicate arrived', async () => {
    await saveRecordPreservingTimestamps('calves', { id: 83, calvingId: 'birth-b' });
    const previouslyRead = (await getAllRecords('calves'))[0];
    await saveRecordPreservingTimestamps('calves', { id: 84, calvingId: 'birth-b' });
    await expect(deleteMatchingUnsharedCalf(getAnimalSyncContext(), previouslyRead.id, previouslyRead))
      .rejects.toThrow('同じ分娩記録');
    expect((await getAllRecords('calves')).map(row => row.id)).toEqual([83, 84]);
  });

  it('retains existing safe deletion of an independent calf', async () => {
    await saveRecordPreservingTimestamps('calves', { id: 85, calvingId: 'birth-c' });
    const original = (await getAllRecords('calves'))[0];
    expect(await deleteMatchingUnsharedCalf(getAnimalSyncContext(), original.id, original)).toBe(true);
    expect(await getAllRecords('calves')).toHaveLength(0);
  });

  it('does not delete when the expected calf changed after it was read', async () => {
    await saveRecordPreservingTimestamps('calves', { id: 86, calvingId: 'birth-d', note: 'first' });
    const original = (await getAllRecords('calves'))[0];
    await saveRecordPreservingTimestamps('calves', { ...original, note: 'newer' });
    expect(await deleteMatchingUnsharedCalf(getAnimalSyncContext(), original.id, original)).toBe(false);
    expect((await getAllRecords('calves'))[0].note).toBe('newer');
  });
});
