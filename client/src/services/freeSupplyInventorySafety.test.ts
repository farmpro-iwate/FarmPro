import 'fake-indexeddb/auto';

import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import { clearStore, getAllRecords } from '../storage/repository';
import { createSupplyMovement, getSupplyBatches, type SupplyInput, type SupplyMovement } from './supplyInventoryApi';

function input(overrides: Partial<SupplyInput> = {}): SupplyInput {
  return {
    kind: '医薬品', action: '購入', date: '2026-12-03',
    itemName: 'テスト薬品', lotNumber: 'L-001', quantity: 3, unit: '本',
    expiryDate: '', supplier: '架空の取引先', storageLocation: '倉庫',
    donorCow: '', sire: '', grade: '', cowEarTag: '',
    unitPrice: 1000, amount: 3000, paymentMethod: '',
    note: '', purchaseReference: 'INVOICE-001', ...overrides,
  };
}

describe('Free supply inventory and purchase expense safety', () => {
  let fetchSpy: ReturnType<typeof vi.fn>;

  beforeEach(async () => {
    vi.restoreAllMocks();
    window.localStorage.clear();
    window.localStorage.setItem('farmpro.authUser', JSON.stringify({
      id: 'free-inventory-user', farmId: 'free-supply-safety-fixture',
      name: 'Free tester', farmName: 'Free inventory farm',
      role: 'owner', active: true, plan: 'free',
    }));
    for (const store of ['supplyInventory', 'expenses', 'metadata'] as const) {
      await clearStore(store);
    }
    fetchSpy = vi.fn(() => Promise.reject(new Error('Free must not call cloud')));
    vi.stubGlobal('fetch', fetchSpy);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('posts stock and expense exactly once for an invoice line', async () => {
    const createdId = await createSupplyMovement(input(), true);
    const movements = await getAllRecords<SupplyMovement>('supplyInventory');
    const expenses = await getAllRecords<{id: string; sourceSupplyMovementId?: string; amount?: string}>('expenses');
    expect(movements.map(row => row.id)).toContain(createdId);
    expect(expenses.filter(row => row.sourceSupplyMovementId === createdId)).toHaveLength(1);
    expect(expenses.find(row => row.sourceSupplyMovementId === createdId)?.amount).toBe('3000');

    await expect(createSupplyMovement(input({ amount: 3100 }), true)).rejects.toThrow('二重登録');
    expect(await getAllRecords('supplyInventory')).toHaveLength(1);
    expect(await getAllRecords('expenses')).toHaveLength(1);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('rejects stock use beyond available balance without recording a movement or expense', async () => {
    await createSupplyMovement(input({ purchaseReference: 'INVOICE-002', quantity: 2, amount: 2000 }), false);
    await expect(createSupplyMovement(input({
      action: '使用', quantity: 3, amount: 0, unitPrice: 0,
      purchaseReference: '',
    }), false)).rejects.toThrow('在庫数を超える');
    const rows = await getAllRecords<SupplyMovement>('supplyInventory');
    expect(rows).toHaveLength(1);
    expect(getSupplyBatches(rows, '医薬品')[0]?.balance).toBe(2);
    expect(await getAllRecords('expenses')).toHaveLength(0);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('allows unknown purchase amount without forcing an expense entry', async () => {
    await createSupplyMovement(input({
      itemName: '受精卵A', kind: '受精卵', lotNumber: 'ET-001',
      quantity: 1, unit: '個', unitPrice: 0, amount: 0,
      purchaseReference: 'INVOICE-UNKNOWN',
    }), false);
    expect(await getAllRecords('supplyInventory')).toHaveLength(1);
    expect(await getAllRecords('expenses')).toHaveLength(0);
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});
