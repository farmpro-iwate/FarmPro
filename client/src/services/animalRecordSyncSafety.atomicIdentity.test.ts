import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import { clearStore, getAllRecords, saveRecordPreservingTimestamps } from '../storage/repository';
import { assertUniqueCalfIdentity, changeMatchingAnimal, getAnimalSyncContext } from './animalRecordSyncSafety';

type TestCalf = { id: number; calvingId?: string; calfNumber?: string;
  identificationNumber?: string; note?: string; };
async function seed(record: TestCalf) {
  await saveRecordPreservingTimestamps('calves', record);
}
describe('Issue #947 shared atomic identity protection', () => {
  beforeEach(async () => {
    window.localStorage.clear();
    window.localStorage.setItem('farmpro.authUser', JSON.stringify({
      id: 'identity-test-user', farmId: 'identity-test-farm', active: true, plan: 'free',
    }));
    await clearStore('calves');
  });

  it('shares strong identity checks for calving and ET registration without confusing same-day siblings', () => {
    const prior = { id: 1, calvingId: 'calving-one', calfNumber: 'TEMP-ONE', identificationNumber: 'JP100' };
    expect(() => assertUniqueCalfIdentity([prior],
      { id: 2, calvingId: 'calving-two', calfNumber: 'TEMP-TWO', identificationNumber: 'JP100' },
      undefined)).toThrow('個体識別番号');
    expect(() => assertUniqueCalfIdentity([prior],
      { id: 2, calvingId: 'calving-one', calfNumber: 'TEMP-TWO' }, undefined)).toThrow('分娩記録');
    expect(() => assertUniqueCalfIdentity([prior],
      { id: 2, calvingId: 'calving-two', calfNumber: 'TEMP-TWO' }, undefined)).not.toThrow();
  });

  it('allows unchanged identity for legacy duplicates during ordinary editing', () => {
    const a = { id: 1, calvingId: 'calving-one', calfNumber: 'TAG-A' };
    const b = { id: 2, calvingId: 'calving-one', calfNumber: 'TAG-B', note: 'first' };
    expect(() => assertUniqueCalfIdentity([a, b], { ...b, note: 'new' }, b)).not.toThrow();
  });

  it('blocks a second child from the same calving in the actual write transaction', async () => {
    await seed({ id: 1, calvingId: 'birth-1', calfNumber: 'TEMP-1' });
    await expect(changeMatchingAnimal('calves', getAnimalSyncContext(), 2, undefined,
      { id: 2, calvingId: 'birth-1', calfNumber: 'TEMP-2' })).rejects.toThrow('分娩記録');
    expect((await getAllRecords('calves'))).toHaveLength(1);
  });

  it('blocks duplicate official ear tags and identification numbers', async () => {
    await seed({ id: 1, calfNumber: 'TAG-1', identificationNumber: 'IDENT-1' });
    await expect(changeMatchingAnimal('calves', getAnimalSyncContext(), 2, undefined,
      { id: 2, calfNumber: 'TAG-1' })).rejects.toThrow('耳標番号');
    await expect(changeMatchingAnimal('calves', getAnimalSyncContext(), 3, undefined,
      { id: 3, identificationNumber: 'IDENT-1' })).rejects.toThrow('個体識別番号');
    expect(await getAllRecords('calves')).toHaveLength(1);
  });

  it('allows duplicate temporary tags for different births', async () => {
    await seed({ id: 1, calfNumber: 'TEMP-UNKNOWN' });
    expect(await changeMatchingAnimal('calves', getAnimalSyncContext(), 2, undefined,
      { id: 2, calfNumber: 'TEMP-UNKNOWN' })).toBe(true);
    expect(await getAllRecords('calves')).toHaveLength(2);
  });

  it('keeps old duplicate records editable for non-identity changes', async () => {
    await seed({ id: 1, calvingId: 'birth-1', note: 'first' });
    await seed({ id: 2, calvingId: 'birth-1', note: 'second' });
    const old = (await getAllRecords<TestCalf>('calves')).find(row => row.id === 1)!;
    expect(await changeMatchingAnimal('calves', getAnimalSyncContext(), 1, old,
      { ...old, note: 'new text' })).toBe(true);
    expect((await getAllRecords<TestCalf>('calves')).find(row => row.id === 1)?.note).toBe('new text');
  });

  it('rechecks the current original when another tab changed it', async () => {
    await seed({ id: 1, calfNumber: 'TAG-OLD' });
    const old = (await getAllRecords<TestCalf>('calves'))[0];
    await seed({ ...old, calfNumber: 'TAG-NEW' });
    expect(await changeMatchingAnimal('calves', getAnimalSyncContext(), 1, old,
      { ...old, calfNumber: 'TAG-UPDATED' })).toBe(false);
    expect((await getAllRecords<TestCalf>('calves'))[0].calfNumber).toBe('TAG-NEW');
  });
});
