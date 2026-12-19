import 'fake-indexeddb/auto';
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import { openFarmProDatabase } from '../storage/db';
import { assertAnimalSyncContext, getAnimalSyncContext } from './animalRecordSyncSafety';
import { getMarketBenchmarkSnapshot, saveMarketBenchmark } from './marketBenchmarkApi';
import { marketGroupId, type MarketBenchmarkInput } from '../utils/marketComparison';

vi.mock('../storage/db', () => ({ openFarmProDatabase: vi.fn() }));
vi.mock('./animalRecordSyncSafety', () => ({ getAnimalSyncContext: vi.fn(), assertAnimalSyncContext: vi.fn() }));
const context = { farmId: 'farm', userId: 'user', token: 'token', cloudEnabled: false, planId: 'free' };
const input: MarketBenchmarkInput = { date: '2025-10-01', market: '検証市場', sex: '去勢',
  averageYen: 700000, overallAverageYen: 650000, taxBasis: '税込', source: '検証用資料', confirmedSaleKeys: [] };
let db: IDBDatabase;
async function put(store: string, value: unknown) {
  const tx = db.transaction(store, 'readwrite'); tx.objectStore(store).put(value);
  await new Promise<void>((resolve, reject) => { tx.oncomplete = () => resolve(); tx.onerror = reject; });
}
async function read(store: string) {
  const tx = db.transaction(store, 'readonly');
  const req = tx.objectStore(store).getAll();
  return new Promise<unknown[]>((resolve, reject) => { tx.oncomplete = () => resolve(req.result); tx.onerror = reject; });
}
beforeEach(async () => {
  vi.resetAllMocks();
  const req = indexedDB.open('market-fixture-' + Math.random(), 1);
  req.onupgradeneeded = () => ['settings', 'sales'].forEach(s => req.result.createObjectStore(s, { keyPath: 'id' }));
  db = await new Promise((resolve, reject) => { req.onsuccess = () => resolve(req.result); req.onerror = reject; });
  vi.mocked(openFarmProDatabase).mockResolvedValue(db);
  vi.mocked(getAnimalSyncContext).mockReturnValue(context);
  await put('settings', { id: 'other-setting', value: 'keep' });
  await put('sales', { id: 'sale', salePrice: 800000 });
});
afterEach(() => db.close());
describe('farm-local market reference storage', () => {
  it('creates and revises only its own settings record; sales and other settings remain unchanged', async () => {
    const fetch = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('network forbidden'));
    try {
      const one = await saveMarketBenchmark(input, null, context);
      expect(one).toMatchObject({ id: marketGroupId(input), farmId: 'farm', revision: 1 });
      expect(await getMarketBenchmarkSnapshot()).toMatchObject({ references: [one], invalidCount: 0 });
      const revised = await saveMarketBenchmark({ ...input, averageYen: 710000 }, 1, context);
      expect(revised).toMatchObject({ revision: 2, averageYen: 710000, createdAt: one.createdAt });
      expect(await read('sales')).toEqual([{ id: 'sale', salePrice: 800000 }]);
      expect(await read('settings')).toContainEqual({ id: 'other-setting', value: 'keep' });
      expect(fetch).not.toHaveBeenCalled();
    } finally { fetch.mockRestore(); }
  });
  it('saves without a source and retains existing source metadata when edited', async () => {
    const { source, ...withoutSource } = input;
    const one = await saveMarketBenchmark(withoutSource, null, context);
    expect(one.source).toBe('');
    expect(await getMarketBenchmarkSnapshot()).toMatchObject({ references: [one], invalidCount: 0 });
    const legacy = await saveMarketBenchmark(input, 1, context);
    const revised = await saveMarketBenchmark({ ...withoutSource, averageYen: 710000 }, 2, context);
    expect(revised).toMatchObject({ id: legacy.id, revision: 3, source, averageYen: 710000 });
    expect((await getMarketBenchmarkSnapshot()).references).toEqual([revised]);
  });
  it('adds weight to a price reference without losing price or source and preserves weight on legacy price edits', async () => {
    const original = await saveMarketBenchmark(input, null, context);
    const revised = await saveMarketBenchmark({ ...input, averageWeightKg: 310.5, overallAverageWeightKg: 300 }, original.revision, context);
    expect(revised).toMatchObject({ averageYen: input.averageYen, source: input.source, averageWeightKg: 310.5, overallAverageWeightKg: 300 });
    const legacy = await saveMarketBenchmark({ ...input, averageYen: 720000 }, revised.revision, context);
    expect(legacy).toMatchObject({ averageYen: 720000, averageWeightKg: 310.5, overallAverageWeightKg: 300 });
    expect((await getMarketBenchmarkSnapshot()).references).toEqual([legacy]);
  });
  it('does not create two records from concurrent first saves', async () => {
    const results = await Promise.allSettled([
      saveMarketBenchmark(input, null, context), saveMarketBenchmark(input, null, context),
    ]);
    expect(results.filter(r => r.status === 'fulfilled')).toHaveLength(1);
    expect(results.filter(r => r.status === 'rejected')).toHaveLength(1);
    const snapshot = await getMarketBenchmarkSnapshot();
    expect(snapshot.references).toHaveLength(1);
    expect(snapshot.references[0].revision).toBe(1);
  });
  it('rejects stale revisions and preserves the newer data', async () => {
    const saved = await saveMarketBenchmark(input, null, context);
    await expect(saveMarketBenchmark({ ...input, averageYen: 1 }, null, context)).rejects.toThrow('別の画面');
    expect((await getMarketBenchmarkSnapshot()).references).toEqual([saved]);
  });
  it('refuses invalid and foreign reference records and does not overwrite them', async () => {
    const foreign = { ...input, id: marketGroupId(input), farmId: 'other-farm', revision: 1 };
    await put('settings', foreign);
    expect(await getMarketBenchmarkSnapshot()).toMatchObject({ references: [], invalidCount: 1 });
    await expect(saveMarketBenchmark(input, 1, context)).rejects.toThrow('上書きしません');
    expect(await read('settings')).toContainEqual(foreign);
  });
  it('aborts before write if the farm changes during the transaction', async () => {
    vi.mocked(assertAnimalSyncContext).mockImplementationOnce(() => {}).mockImplementationOnce(() => {})
      .mockImplementationOnce(() => { throw new Error('farm changed'); });
    await expect(saveMarketBenchmark(input, null, context)).rejects.toThrow('farm changed');
    expect(await read('settings')).toEqual([{ id: 'other-setting', value: 'keep' }]);
  });
});
