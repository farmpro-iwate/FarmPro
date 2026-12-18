import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { CattleInput } from '../types/cattle';
import { clearStore, getAllRecords, saveRecordPreservingTimestamps } from '../storage/repository';
import { openFarmProDatabase } from '../storage/db';
import { createCattle, pullNewerCattleRecordsFromCloud } from '../services/api';
import { getCurrentFarmProPlanId, setCurrentFarmProPlanId } from './current-plan';
import { shouldShowFreeBreedingFemaleLimitNotice } from '../utils/freeBreedingFemaleLimitNotice';

const fixture = vi.hoisted(() => ({
  farmId: 'fixture-create-cattle-farm',
  plan: 'free' as 'free' | 'standard',
}));

vi.mock('../services/authClient', () => ({
  getStoredAuthUser: () => ({
    id: 'fixture-create-cattle-user',
    farmId: fixture.farmId,
    plan: fixture.plan,
  }),
  getAuthToken: () => 'fixture-token-no-real-account',
}));
vi.mock('../services/cattleRecordSyncApi', async importOriginal => ({
  ...await importOriginal<typeof import('../services/cattleRecordSyncApi')>(),
  // Disallow network writes in this test. Paid createCattle must keep the
  // local row when cloud synchronization cannot be reached.
  fetchSyncedCattleRecords: vi.fn(async () => { throw new Error('test-only cloud disabled'); }),
  pushCattleRecordToSyncStore: vi.fn(async () => { throw new Error('No network allowed in this test'); }),
}));

const input = (id: number): CattleInput => ({
  earTag: `TEST-${id}`,
  identificationNumber: '',
  name: `架空繁殖牛${id}`,
  birthday: '2021-02-01',
  sex: '雌',
  sire: '', dam: '', parity: 0, blvStatus: '', note: '', stage: '繁殖牛',
});

beforeEach(async () => {
  fixture.plan = 'free';
  window.localStorage.clear();
  setCurrentFarmProPlanId('free');
  expect(getCurrentFarmProPlanId()).toBe('free');
  await clearStore('cattle');
  await clearStore('breedings');
});

describe('actual createCattle registration at Free 10-head boundary', () => {
  it('rejects Free 11th; preserves history and registers 11th locally under test-only Standard plan', async () => {
    for (let id = 1; id <= 9; id += 1) await createCattle(input(id));
    const nine = await getAllRecords<{ id: number; sex: string }>('cattle');
    expect(nine).toHaveLength(9);
    expect(shouldShowFreeBreedingFemaleLimitNotice(getCurrentFarmProPlanId(), nine)).toBe(false);

    await createCattle(input(10));
    const ten = await getAllRecords<{ id: number; sex: string }>('cattle');
    expect(ten).toHaveLength(10);
    expect(shouldShowFreeBreedingFemaleLimitNotice(getCurrentFarmProPlanId(), ten)).toBe(true);

    const history = {
      id: 'fixture-breeding-1', cattleId: 1, date: '2026-11-20', type: '人工授精',
    };
    await saveRecordPreservingTimestamps('breedings', history);
    await expect(createCattle(input(11))).rejects.toThrow('10頭まで登録できます');
    expect(await getAllRecords('cattle')).toEqual(ten);
    const historyBefore = await getAllRecords('breedings');

    // Exercise the real DEV plan selector, preserving the same account/farm ID.
    // It is NOT a paid upgrade and does not contact a subscription backend.
    const originalFarmId = fixture.farmId;
    const databaseBefore = await openFarmProDatabase();
    const databaseNameBefore = databaseBefore.name;
    expect(databaseNameBefore).toContain('fixture-create-cattle-farm');
    setCurrentFarmProPlanId('standard');
    expect(getCurrentFarmProPlanId()).toBe('standard');
    expect(fixture.farmId).toBe(originalFarmId);
    expect(fixture.plan).toBe('free');
    // A plan-only change must not move IndexedDB to another farm or wipe it.
    const databaseAfter = await openFarmProDatabase();
    expect(databaseAfter.name).toBe(databaseNameBefore);
    expect(await getAllRecords('cattle')).toEqual(ten);
    expect(await getAllRecords('breedings')).toEqual(historyBefore);
    expect(shouldShowFreeBreedingFemaleLimitNotice(getCurrentFarmProPlanId(), ten)).toBe(false);

    // A Standard list refresh attempts cloud reception. A failed sync must not
    // change the ten local cows or the historical breeding record. The fixture
    // rejects cloud access before any request can reach production.
    await expect(pullNewerCattleRecordsFromCloud()).rejects.toThrow('test-only cloud disabled');
    expect(await getAllRecords('cattle')).toEqual(ten);
    expect(await getAllRecords('breedings')).toEqual(historyBefore);
    const saved = await createCattle(input(11));
    expect(saved.name).toBe('架空繁殖牛11');
    const eleven = await getAllRecords<{ id: number; sex: string }>('cattle');
    expect(eleven).toHaveLength(11);
    for (const original of ten) {
      expect(eleven.find(row => row.id === original.id)).toEqual(original);
    }
    expect(await getAllRecords('breedings')).toEqual(historyBefore);
  });

  it('keeps growing heifers outside the Free breeding quota', async () => {
    // Nine breeding females and one growing heifer must not exhaust the quota.
    for (let id = 1; id <= 9; id += 1) await createCattle(input(id));
    const growing = { ...input(90), stage: '育成牛' as const };
    await createCattle(growing);
    const mixed = await getAllRecords<{ id: number; sex: string; stage?: string }>('cattle');
    expect(mixed).toHaveLength(10);
    expect(shouldShowFreeBreedingFemaleLimitNotice(getCurrentFarmProPlanId(), mixed)).toBe(false);

    await createCattle(input(10));
    const atLimit = await getAllRecords<{ id: number; sex: string; stage?: string }>('cattle');
    expect(atLimit).toHaveLength(11);
    expect(shouldShowFreeBreedingFemaleLimitNotice(getCurrentFarmProPlanId(), atLimit)).toBe(true);
    await expect(createCattle(input(11))).rejects.toThrow('10頭まで登録できます');

    // Adding a growing heifer is independent of breeding-female quota.
    await createCattle({ ...input(91), stage: '育成牛' });
    const withAnotherGrowing = await getAllRecords<{ id: number; sex: string; stage?: string }>('cattle');
    expect(withAnotherGrowing).toHaveLength(12);
    expect(shouldShowFreeBreedingFemaleLimitNotice(getCurrentFarmProPlanId(), withAnotherGrowing)).toBe(true);
  });

  it('accepts Standard breeding female number 50 but rejects number 51 without deleting records', async () => {
    setCurrentFarmProPlanId('standard');
    // Seed synthetic records to minimize network-mocked registration calls.
    for (let id = 1; id <= 49; id += 1) {
      await saveRecordPreservingTimestamps('cattle', {
        id,
        ...input(id),
      });
    }
    const before = await getAllRecords('cattle');
    expect(before).toHaveLength(49);
    const saved = await createCattle(input(50));
    expect(saved.name).toBe('架空繁殖牛50');
    const atLimit = await getAllRecords('cattle');
    expect(atLimit).toHaveLength(50);
    await expect(createCattle(input(51))).rejects.toThrow('50頭まで登録できます');
    expect(await getAllRecords('cattle')).toEqual(atLimit);
  });

});
