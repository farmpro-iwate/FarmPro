import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearStore, getAllRecords } from '../storage/repository';
import { createExpense, emptyExpenseInput, recordToInput, updateExpense } from './expensesApi';
import { getMonthlyBalance } from './monthlyBalanceApi';

describe('Free expense entry with unknown amount', () => {
  const fixture = {
    ...emptyExpenseInput,
    paymentDate: '2026-12-04',
    category: '飼料費',
    description: '金額未確定の購入',
    amount: '',
  };
  let fetchSpy: ReturnType<typeof vi.fn>;

  beforeEach(async () => {
    vi.restoreAllMocks();
    window.localStorage.clear();
    window.localStorage.setItem('farmpro.authUser', JSON.stringify({
      id: 'free-expense-test-user', farmId: 'free-expense-fixture',
      name: 'Fixture', farmName: 'Free expense fixture',
      role: 'owner', active: true, plan: 'free',
    }));
    await clearStore('expenses');
    await clearStore('sales');
    fetchSpy = vi.fn(() => Promise.reject(new Error('Free must not use cloud')));
    vi.stubGlobal('fetch', fetchSpy);
  });

  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

  it('preserves an unpriced purchase with no payment method and reports it as pending', async () => {
    const created = await createExpense(fixture);
    const saved = await getAllRecords<{id: string; amount: string; paymentMethod: string}>('expenses');
    expect(saved).toHaveLength(1);
    expect(created.paymentMethod).toBe('');
    expect(saved[0].amount).toBe('');
    const monthly = await getMonthlyBalance();
    expect(monthly.rows.find(row => row.yearMonth === '2026-12')?.expenseAmountPendingCount).toBe(1);
    expect(monthly.rows.find(row => row.yearMonth === '2026-12')?.expenseTotalAmount).toBe(0);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('later updates the same record without double counting and distinguishes exact zero', async () => {
    const created = await createExpense(fixture);
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(Date.parse(created.updatedAt) + 1000));
    const updated = await updateExpense(created.id, { ...recordToInput(created), amount: '50000' });
    expect(await getAllRecords('expenses')).toHaveLength(1);
    let monthly = await getMonthlyBalance();
    expect(monthly.rows.find(row => row.yearMonth === '2026-12')?.expenseAmountPendingCount).toBe(0);
    expect(monthly.rows.find(row => row.yearMonth === '2026-12')?.expenseTotalAmount).toBe(50000);
    await expect(updateExpense(created.id, { ...recordToInput(created), amount: '0' })).rejects.toThrow('経費が変更されています');
    await updateExpense(created.id, { ...recordToInput(updated), amount: '0' });
    monthly = await getMonthlyBalance();
    expect(monthly.rows.find(row => row.yearMonth === '2026-12')?.expenseAmountPendingCount).toBe(0);
    expect(await getAllRecords('expenses')).toHaveLength(1);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('does not invent a cash payment method when an unpriced record is edited', async () => {
    const created = await createExpense(fixture);
    const restored = recordToInput(created);
    expect(restored.paymentMethod).toBe('');
    await updateExpense(created.id, { ...restored, amount: '8500' });
    const records = await getAllRecords<{ id: string; paymentMethod: string; amount: string }>('expenses');
    expect(records).toHaveLength(1);
    expect(records[0].paymentMethod).toBe('');
    expect(records[0].amount).toBe('8500');
  });

  it('keeps payment method on legacy records when edited via existing input mapping', async () => {
    const created = await createExpense({ ...fixture, amount: '1200', paymentMethod: 'JA精算' });
    await updateExpense(created.id, { ...recordToInput(created), amount: '1300' });
    const records = await getAllRecords<{id: string; paymentMethod: string}>('expenses');
    expect(records[0].paymentMethod).toBe('JA精算');
  });
});
