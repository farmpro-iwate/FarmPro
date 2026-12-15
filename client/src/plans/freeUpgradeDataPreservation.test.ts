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
    for (let id = 1; id <= 9; id += 1) {
      await saveRecordPreservingTimestamps('cattle', cattle(id));
    }
    const nine = await getAllRecords<ReturnType<typeof cattle>>('cattle');
    expect(nine).toHaveLength(9);
    expect(shouldShowFreeBreedingFemaleLimitNotice(fixture.user.plan, nine)).toBe(false);
    expect(canRegisterBreedingFemale(fixture.user.plan, nine.length)).toBe(true);
    await saveRecordPreservingTimestamps('cattle', cattle(10));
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

    // Simulate a successful local eleventh-row write in a disposable database.
    // This is NOT an end-to-end createCattle registration or cloud sync test.
    expect(canRegisterBreedingFemale(fixture.user.plan, retained.length)).toBe(true);
    await saveRecordPreservingTimestamps('cattle', cattle(11));
    const expanded = await getAllRecords<ReturnType<typeof cattle>>('cattle');
    expect(expanded).toHaveLength(11);
    expect(expanded.filter(item => item.sex === '雌')).toHaveLength(11);
    expect(expanded.slice(0, 10)).toEqual(original);
    expect(await getAllRecords<typeof history>('breedings')).toEqual(before);
  });
});
