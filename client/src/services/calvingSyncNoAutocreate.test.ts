import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import { clearStore, getAllRecords, saveRecord } from '../storage/repository';
import { fetchCalvings, getCalfRecoveryCandidates, registerCalvingToCalfLedger } from './calvingsApi';

describe('synchronization branch: calving reads must not recreate calves', () => {
  beforeEach(async () => {
    await clearStore('calvings');
    await clearStore('calves');
  });

  it('leaves both stores untouched when viewing unregistered calvings', async () => {
    await saveRecord('calvings', {
      id: 'calving-unregistered', cowId: '0476', cowName: 'なおこ',
      actualCalvingDate: '2026-11-11', registeredToCalfLedger: false,
    });
    const before = await getAllRecords('calvings');
    expect((await fetchCalvings())).toHaveLength(1);
    expect((await fetchCalvings())).toHaveLength(1);
    expect(await getAllRecords('calves')).toHaveLength(0);
    expect(await getAllRecords('calvings')).toEqual(before);
  });

  it('shows missing linked calf as a recovery candidate but does not recreate it', async () => {
    await saveRecord('calvings', {
      id: 'calving-stale', cowId: '0254', cowName: 'おと',
      actualCalvingDate: '2026-08-29', registeredToCalfLedger: true,
      calfId: '17',
    });
    const before = await getAllRecords('calvings');
    const candidates = await getCalfRecoveryCandidates();
    expect(candidates.map(item => item.calvingId)).toEqual(['calving-stale']);
    await fetchCalvings();
    expect(await getAllRecords('calves')).toHaveLength(0);
    expect(await getAllRecords('calvings')).toEqual(before);
  });

  it('refuses explicit duplicate registration when a linked calf already exists but flag is false', async () => {
    await saveRecord('calvings', {
      id: 'calving-linked', cowId: '0476', cowName: 'なおこ',
      actualCalvingDate: '2026-11-11', registeredToCalfLedger: false,
    });
    await saveRecord('calves', {
      id: 10, calfNumber: 'example', birthday: '2026-08-29',
      calvingId: 'calving-linked',
    });
    await expect(registerCalvingToCalfLedger('calving-linked')).rejects.toThrow('分娩IDを参照する子牛');
    expect(await getAllRecords('calves')).toHaveLength(1);
  });
});
