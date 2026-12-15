import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { clearStore, getAllRecords, saveRecordPreservingTimestamps } from '../storage/repository';
import { canRegisterBreedingFemale } from '../plans/policy';
import { shouldShowFreeBreedingFemaleLimitNotice } from '../utils/freeBreedingFemaleLimitNotice';

const fixture = vi.hoisted(() => ({
  user: { id: 'fixture-free-upgrade-user', farmId: 'fixture-free-upgrade-farm', plan: 'free' as 'free' | 'standard' },
}));

vi.mock('../services/authClient', () => ({
  getStoredAuthUser: () => fixture.user,
}));

const cattle = (id: number) => ({
  id, earTag: `fixture-${id}`, identificationNumber: `90000000${String(id).padStart(2, '0')}`,
  name: `試験牛${id}`, sex: '雌', birthday: '2020-01-01',
  createdAt: '2026-12-01T00:00:00.000Z', updatedAt: '2026-12-01T00:00:00.000Z',
});

beforeEach(async () => {
  fixture.user.plan = 'free';
  window.localStorage.clear();
  await clearStore('cattle');
  await clearStore('breedings');
});

describe('test-only Free to Standard local record preservation contract', () => {
  it('keeps all 10 original cows and breeding history when the fixture plan changes', async () => {
    for (let id = 1; id <= 10; id += 1) {
      await saveRecordPreservingTimestamps('cattle', cattle(id));
    }
    const history = {
      id: 501, cattleId: 1, type: '人工授精', date: '2026-11-20',
      createdAt: '2026-11-20T00:00:00.000Z', updatedAt: '2026-11-20T00:00:00.000Z',
    };
    await saveRecordPreservingTimestamps('breedings', history);

    const before = await getAllRecords<typeof history>('breedings');
    const original = await getAllRecords<ReturnType<typeof cattle>>('cattle');
    expect(original).toHaveLength(10);
    expect(shouldShowFreeBreedingFemaleLimitNotice(fixture.user.plan, original)).toBe(true);
    expect(canRegisterBreedingFemale(fixture.user.plan, original.length)).toBe(false);

    // Change only the test fixture's plan; do not send a payment request or
    // touch real customer data. The farm ID must remain unchanged.
    fixture.user.plan = 'standard';
    expect(shouldShowFreeBreedingFemaleLimitNotice(fixture.user.plan, original)).toBe(false);
    expect(canRegisterBreedingFemale(fixture.user.plan, original.length)).toBe(true);

    // This checks local data retention, not cloud migration or a real paid upgrade.
    const after = await getAllRecords<typeof history>('breedings');
    const retained = await getAllRecords<ReturnType<typeof cattle>>('cattle');
    expect(retained).toEqual(original);
    expect(after).toEqual(before);
    expect(after).toEqual([history]);

    // Separate contract check that Standard permits an eleventh cow. This is
    // not an end-to-end registration or cloud synchronization test.
    expect(canRegisterBreedingFemale(fixture.user.plan, retained.length)).toBe(true);
  });
});
