import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { clearStore, getAllRecords, saveRecordPreservingTimestamps } from '../storage/repository';
import { readLocalAnimalIdentitySnapshot } from './localAnimalIdentitySnapshot';

vi.mock('./authClient', () => ({
  getStoredAuthUser: () => {
    const raw = window.localStorage.getItem('farmpro.authUser');
    return raw ? JSON.parse(raw) : null;
  },
}));

function setUser(farmId = 'fixture-local-readonly') {
  window.localStorage.setItem('farmpro.authUser', JSON.stringify({
    id: 'fixture-user', farmId, active: true, plan: 'free',
  }));
}

describe('Issue #947 readonly local animal identity acquisition', () => {
  beforeEach(async () => {
    window.localStorage.clear();
    setUser();
    await clearStore('calves');
    await clearStore('cattle');
  });

  it('reads original rows without deduplication, modification or leaking finance/notes', async () => {
    const original = {
      id: 14, calfNumber: '6967', calvingId: 'birth-1',
      salePrice: 900000, note: 'sensitive', updatedAt: '2026-10-01T00:00:00.000Z',
    };
    await saveRecordPreservingTimestamps('calves', original);
    await saveRecordPreservingTimestamps('cattle', { id: 14, earTag: '1111', note: 'private' });
    const beforeCalves = await getAllRecords('calves');
    const beforeCattle = await getAllRecords('cattle');

    const result = await readLocalAnimalIdentitySnapshot('pc');
    expect(result.rawCounts).toEqual({ calves: 1, cattle: 1 });
    expect(result.snapshot.calves).toEqual([{ id: 14, calfNumber: '6967', calvingId: 'birth-1' }]);
    expect(result.snapshot.cattle).toEqual([{ id: 14, earTag: '1111' }]);
    expect(JSON.stringify(result)).not.toContain('900000');
    expect(JSON.stringify(result)).not.toContain('sensitive');
    expect(await getAllRecords('calves')).toEqual(beforeCalves);
    expect(await getAllRecords('cattle')).toEqual(beforeCattle);
  });

  it('refuses to read without an active farm login', async () => {
    window.localStorage.clear();
    await expect(readLocalAnimalIdentitySnapshot('phone')).rejects.toThrow('農場とログイン状態');
  });

  it('retains raw local row counts and does not silently deduplicate same calving references', async () => {
    await saveRecordPreservingTimestamps('calves', { id: 1, calfNumber: '1001', calvingId: 'birth-X' });
    await saveRecordPreservingTimestamps('calves', { id: 2, calfNumber: '1002', calvingId: 'birth-X' });
    const result = await readLocalAnimalIdentitySnapshot('phone');
    expect(result.snapshot.calves).toHaveLength(2);
    expect(result.rawCounts.calves).toBe(2);
  });
});
