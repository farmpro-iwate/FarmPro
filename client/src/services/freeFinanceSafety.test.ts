import 'fake-indexeddb/auto';

import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import { clearStore, getAllRecords } from '../storage/repository';
import { createSale, deleteSale, emptySaleInput, getSale, getSalesList, updateSale } from './salesApi';
import { emptyExpenseInput, getExpensesList, upsertExpenseBySource } from './expensesApi';

describe('Free local sale and source-linked expense safety', () => {
  let fetchSpy: ReturnType<typeof vi.fn>;

  beforeEach(async () => {
    vi.restoreAllMocks();
    window.localStorage.clear();
    window.localStorage.setItem('farmpro.authUser', JSON.stringify({
      id: 'free-finance-fixture-user', farmId: 'free-finance-safety-fixture',
      name: 'Fixture', farmName: 'Free finance fixture',
      role: 'owner', active: true, plan: 'free',
    }));
    await clearStore('sales');
    await clearStore('expenses');
    await clearStore('metadata');
    fetchSpy = vi.fn(() => Promise.reject(new Error('Free may not call cloud')));
    vi.stubGlobal('fetch', fetchSpy);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('creates, edits, reloads, and deletes a sale locally with no cloud calls', async () => {
    const created = await createSale({
      ...emptySaleInput, targetType: '子牛', targetNumber: 'FREE-SALE-1',
      status: '出荷予定', shippingPlanDate: '2026-12-10',
    });
    await updateSale(created.id, {
      ...emptySaleInput, targetType: '子牛', targetNumber: 'FREE-SALE-1',
      status: '販売済み', saleDate: '2026-12-11', salePrice: '350000',
    });
    const reloaded = await getSale(created.id);
    expect(reloaded.salePrice).toBe('350000');
    expect((await getSalesList()).filter(s => s.targetNumber === 'FREE-SALE-1')).toHaveLength(1);
    await deleteSale(created.id);
    expect((await getAllRecords('sales')).filter(s => s.targetNumber === 'FREE-SALE-1')).toHaveLength(0);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('repeated upsert from the same source updates the cost rather than double-counting', async () => {
    const input = {
      ...emptyExpenseInput,
      sourceType: 'feed-purchase' as const, sourceId: 'fixture-purchase-1',
      category: '飼料費', description: 'テスト飼料', paymentDate: '2026-12-02',
      amount: '1000', paymentMethod: '', target: '農場全体',
    };
    const created = await upsertExpenseBySource(input);
    const updated = await upsertExpenseBySource({ ...input, amount: '1200' });
    const matches = (await getExpensesList()).filter(
      e => e.sourceType === 'feed-purchase' && e.sourceId === 'fixture-purchase-1',
    );
    expect(updated.id).toBe(created.id);
    expect(matches).toHaveLength(1);
    expect(matches[0].amount).toBe('1200');
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});
