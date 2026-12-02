import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import { clearStore, getAllRecords, saveRecord } from '../storage/repository';
import { createExpense, emptyExpenseInput, recordToInput, updateExpense, deleteExpense } from './expensesApi';
import { getMonthlyBalance } from './monthlyBalanceApi';

describe('occurrence-date and unpriced expenses', () => {
  beforeEach(async () => {
    await clearStore('expenses');
    await clearStore('sales');
  });

  it('saves unknown amount and later updates the same expense without another row', async () => {
    const record = await createExpense({
      ...emptyExpenseInput, occurrenceDate: '2026-12-02', category: '飼料費',
      description: '配合飼料購入', amount: '',
    });
    expect(record.amount).toBe('');
    expect(record.paymentDate).toBe('2026-12-02');
    const first = await getMonthlyBalance();
    expect(first.rows[0].expenseAmountPendingCount).toBe(1);
    expect(first.rows[0].expenseTotalAmount).toBe(0);
    await updateExpense(record.id, { ...recordToInput(record), amount: '50000' });
    const saved = await getAllRecords('expenses');
    expect(saved).toHaveLength(1);
    expect(saved[0].amount).toBe('50000');
    const final = await getMonthlyBalance();
    expect(final.rows[0].yearMonth).toBe('2026-12');
    expect(final.rows[0].expenseTotalAmount).toBe(50000);
    expect(final.rows[0].expenseAmountPendingCount).toBe(0);
  });

  it('moves an edited occurrence date into the right month for new and legacy reports', async () => {
    const original = await createExpense({
      ...emptyExpenseInput, occurrenceDate: '2026-11-30', category: '飼料費',
      description: '日付訂正対象', amount: '1000',
    });
    await updateExpense(original.id, {
      ...recordToInput(original), occurrenceDate: '2026-12-02',
    });
    const saved = (await getAllRecords('expenses'))[0];
    expect(saved.paymentDate).toBe('2026-12-02');
    expect(saved.occurrenceDate).toBe('2026-12-02');
    const result = await getMonthlyBalance();
    expect(result.rows.map(row => row.yearMonth)).toEqual(['2026-12']);
    expect(result.rows[0].expenseTotalAmount).toBe(1000);
  });

  it('blocks deletion of inventory-linked expenses while retaining records', async () => {
    await saveRecord('expenses', {
      id: 'feed-expense-1', sourceFeedInventoryId: 'feed-1',
      paymentDate: '2026-12-02', occurrenceDate: '2026-12-02',
      category: '飼料費', description: '飼料購入', vendor: 'JA',
      amount: '', paymentMethod: '', target: '農場全体', memo: '',
      createdAt: '', updatedAt: '',
    });
    await expect(deleteExpense('feed-expense-1')).rejects.toThrow('単独で削除');
    expect(await getAllRecords('expenses')).toHaveLength(1);
  });

  it('keeps legacy payment date and historical amount unchanged when read', async () => {
    await saveRecord('expenses', {
      id: 'legacy-expense', paymentDate: '2026-11-08', category: '医薬品費',
      description: '過去の記録', vendor: 'JA', amount: '12000',
      paymentMethod: '銀行振込', target: '農場全体', memo: '',
      createdAt: '', updatedAt: '',
    });
    const before = await getAllRecords('expenses');
    const balance = await getMonthlyBalance();
    expect(balance.rows[0].yearMonth).toBe('2026-11');
    expect(balance.rows[0].expenseTotalAmount).toBe(12000);
    expect(await getAllRecords('expenses')).toEqual(before);
  });
});
