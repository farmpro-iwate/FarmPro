import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import { clearStore, getAllRecords } from '../storage/repository';
import { createSupplyMovement, type SupplyInput } from './supplyInventoryApi';

const purchase: SupplyInput = {
  kind: '医薬品',
  action: '購入',
  date: '2026-12-04',
  itemName: '試験用薬品',
  lotNumber: 'LOT-1',
  quantity: 2,
  unit: '本',
  expiryDate: '',
  supplier: '架空の取引先',
  storageLocation: '薬品庫',
  donorCow: '',
  sire: '',
  grade: '',
  cowEarTag: '',
  unitPrice: 0,
  amount: 0,
  amountKnown: false,
  paymentMethod: '',
  purchaseReference: 'INVOICE-FREE-SAFETY',
  note: '',
};

describe('Free unpriced medicine and embryo purchases', () => {
  beforeEach(async () => {
    window.localStorage.clear();
    window.localStorage.setItem('farmpro.authUser', JSON.stringify({
      id: 'free-supply-user', farmId: 'free-supply-unpriced-fixture',
      name: 'Fixture', farmName: 'Supply fixture', role: 'owner',
      active: true, plan: 'free',
    }));
    for (const store of ['supplyInventory', 'expenses', 'metadata'] as const) await clearStore(store);
  });

  it.each(['医薬品', '受精卵'] as const)('%s can create an unpriced purchase and one linked expense', async kind => {
    const input = { ...purchase, kind, unit: kind === '受精卵' ? '個' : '本' };
    const id = await createSupplyMovement(input, true);
    const movements = await getAllRecords('supplyInventory');
    const expenses = await getAllRecords('expenses');
    expect(movements).toHaveLength(1);
    expect(movements[0].id).toBe(id);
    expect(movements[0].amountKnown).toBe(false);
    expect(expenses).toHaveLength(1);
    expect(expenses[0].amount).toBe('');
    expect(expenses[0].paymentMethod).toBe('');
    expect(expenses[0].sourceSupplyMovementId).toBe(id);
    await expect(createSupplyMovement(input, true)).rejects.toThrow('二重登録');
    expect(await getAllRecords('supplyInventory')).toHaveLength(1);
    expect(await getAllRecords('expenses')).toHaveLength(1);
  });

  it('distinguishes known zero from an unknown amount', async () => {
    await createSupplyMovement({
      ...purchase, amountKnown: true, purchaseReference: 'EXPLICIT-ZERO',
    }, true);
    const expenses = await getAllRecords('expenses');
    expect(expenses).toHaveLength(1);
    expect(expenses[0].amount).toBe('0');
  });
});
