import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import { clearStore, getAllRecords, saveRecord } from '../storage/repository';
import { fetchCalvings, registerCalvingToCalfLedger } from './calvingsApi';

describe('calving list is read-only', () => {
  beforeEach(async () => {
    await clearStore('calvings');
    await clearStore('calves');
  });

  it('does not create a calf when an unregistered calving is displayed', async () => {
    await saveRecord('calvings', {
      id: 'calving-test-readonly',
      cowId: '0476',
      cowName: 'なおこ',
      actualCalvingDate: '2026-11-11',
      calfSex: '雄',
      calvingResult: '自然分娩',
      registeredToCalfLedger: false,
    });
    const before = await getAllRecords('calvings');
    const first = await fetchCalvings();
    const second = await fetchCalvings();
    expect(first).toHaveLength(1);
    expect(second).toHaveLength(1);
    expect(first[0].registeredToCalfLedger).toBe(false);
    expect(await getAllRecords('calves')).toHaveLength(0);
    expect(await getAllRecords('calvings')).toEqual(before);
  });

  it('does not repair a stale registered flag or overwrite a calf on list read', async () => {
    await saveRecord('calvings', {
      id: 'calving-flag-only',
      cowId: '0254',
      actualCalvingDate: '2026-08-29',
      registeredToCalfLedger: true,
      calfId: '1001',
    });
    await saveRecord('calves', {
      id: 1001,
      calfNumber: '6967',
      birthday: '2026-08-29',
      recipientCowId: '0254',
      name: '???',
    });
    const calvesBefore = await getAllRecords('calves');
    const calvingsBefore = await getAllRecords('calvings');
    await fetchCalvings();
    expect(await getAllRecords('calves')).toEqual(calvesBefore);
    expect(await getAllRecords('calvings')).toEqual(calvingsBefore);
  });
  it('refuses a stale calfId pointing to another calf without overwriting records', async () => {
    await saveRecord('calvings', {
      id: 'calving-other', cowId: '0476', actualCalvingDate: '2026-11-11',
      calfId: '1001', registeredToCalfLedger: false,
    });
    await saveRecord('calves', {
      id: 1001, calfNumber: '6967', birthday: '2026-08-29', calvingId: 'other-birth',
    });
    const beforeCalves = await getAllRecords('calves');
    const beforeCalvings = await getAllRecords('calvings');
    await expect(registerCalvingToCalfLedger('calving-other')).rejects.toThrow('上書きせず');
    expect(await getAllRecords('calves')).toEqual(beforeCalves);
    expect(await getAllRecords('calvings')).toEqual(beforeCalvings);
  });

  it('refuses to create another calf for the same calvingId even with no stored flag', async () => {
    await saveRecord('calvings', {
      id: 'calving-old', cowId: '0476', actualCalvingDate: '2026-11-11',
      registeredToCalfLedger: false,
    });
    await saveRecord('calves', {
      id: 17, calfNumber: 'old-17', birthday: '2026-08-29',
      calvingId: 'calving-old',
    });
    await expect(registerCalvingToCalfLedger('calving-old')).rejects.toThrow('上書きせず');
    expect(await getAllRecords('calves')).toHaveLength(1);
    expect((await getAllRecords('calvings'))[0].registeredToCalfLedger).toBe(false);
  });

  it('adds a new calf and sets its calving link when no existing calf conflicts', async () => {
    await saveRecord('calvings', {
      id: 'calving-new', cowId: '0476', cowName: 'なおこ',
      actualCalvingDate: '2026-11-11', registeredToCalfLedger: false,
    });
    const created = await registerCalvingToCalfLedger('calving-new');
    expect(created.calf.calvingId).toBe('calving-new');
    expect((await getAllRecords('calves'))).toHaveLength(1);
    expect((await getAllRecords('calvings'))[0].registeredToCalfLedger).toBe(true);
  });

});
