import 'fake-indexeddb/auto';
Object.defineProperty(globalThis, 'window', { value: globalThis, writable: true });
import { beforeEach, describe, expect, it } from 'vitest';
import { clearStore, getAllRecords, saveRecord } from '../storage/repository';
import { createFeedInventory, updateFeedInventory, deleteFeedInventory, type FeedInventoryInput } from './feedInventoryApi';

const example: FeedInventoryInput = {
  transactionDate: '2026-12-02',
  feedName: '配合飼料',
  transactionType: '入庫',
  quantity: '20',
  unit: '袋',
  unitPrice: '',
  totalPrice: '',
  supplier: 'JA',
  memo: '',
};

describe('feed purchases linked to expenses', () => {
  beforeEach(async () => {
    await clearStore('feedInventory');
    await clearStore('expenses');
  });

  it('creates exactly one unpriced expense and retains feed stock', async () => {
    const created = await createFeedInventory(example, true);
    const feed = await getAllRecords('feedInventory');
    const expenses = await getAllRecords('expenses');
    expect(feed).toHaveLength(1);
    expect(feed[0].id).toBe(created.id);
    expect(expenses).toHaveLength(1);
    expect(expenses[0].amount).toBe('');
    expect(expenses[0].occurrenceDate).toBe('2026-12-02');
    expect(expenses[0].sourceFeedInventoryId).toBe(created.id);
    expect(expenses[0].paymentMethod).toBe('');
  });

  it('updates same linked expense when a missing amount is supplied later', async () => {
    const created = await createFeedInventory(example, true);
    await updateFeedInventory(created.id, { ...example, totalPrice: '50000' });
    const expenses = await getAllRecords('expenses');
    expect(expenses).toHaveLength(1);
    expect(expenses[0].amount).toBe('50000');
    expect(expenses[0].id).toBe('feed-expense-' + created.id);
  });

  it('preserves a price corrected directly in expense management', async () => {
    const created = await createFeedInventory(example, true);
    const expenses = await getAllRecords('expenses');
    await saveRecord('expenses', { ...expenses[0], amount: '50000' });
    await updateFeedInventory(created.id, { ...example, memo: '確認済み' });
    const after = await getAllRecords('expenses');
    expect(after).toHaveLength(1);
    expect(after[0].amount).toBe('50000');
    await expect(updateFeedInventory(created.id, { ...example, totalPrice: '60000' })).rejects.toThrow('経費側で金額');
    expect((await getAllRecords('expenses'))[0].amount).toBe('50000');
  });

  it('blocks conflicting date edits after the linked expense amount was finalized elsewhere', async () => {
    const created = await createFeedInventory(example, true);
    const expenses = await getAllRecords('expenses');
    await saveRecord('expenses', { ...expenses[0], amount: '50000' });
    await expect(updateFeedInventory(created.id, {
      ...example, transactionDate: '2026-11-30',
    })).rejects.toThrow('経費側で金額');
    expect((await getAllRecords('feedInventory'))[0].transactionDate).toBe('2026-12-02');
    expect((await getAllRecords('expenses'))[0].occurrenceDate).toBe('2026-12-02');
  });

  it('blocks a repeated purchase reference without adding stock or expense', async () => {
    const first = { ...example, purchaseReference: 'invoice-123-line-1' };
    await createFeedInventory(first, true);
    await expect(createFeedInventory(first, true)).rejects.toThrow('二重登録');
    expect(await getAllRecords('feedInventory')).toHaveLength(1);
    expect(await getAllRecords('expenses')).toHaveLength(1);
    await createFeedInventory({ ...first, purchaseReference: 'invoice-123-line-2' }, true);
    expect(await getAllRecords('feedInventory')).toHaveLength(2);
    expect(await getAllRecords('expenses')).toHaveLength(2);
  });

  it('blocks identical unreferenced feed purchase even without expense posting', async () => {
    await createFeedInventory(example, false);
    await expect(createFeedInventory(example, true)).rejects.toThrow('別の購入なら');
    expect(await getAllRecords('feedInventory')).toHaveLength(1);
    expect(await getAllRecords('expenses')).toHaveLength(0);
    await createFeedInventory({ ...example, purchaseReference: 'other-purchase' }, true);
    expect(await getAllRecords('feedInventory')).toHaveLength(2);
    expect(await getAllRecords('expenses')).toHaveLength(1);
  });

  it('rejects deletion of feed row when an expense is attached', async () => {
    const created = await createFeedInventory(example, true);
    await expect(deleteFeedInventory(created.id)).rejects.toThrow('経費連動済み');
    expect(await getAllRecords('feedInventory')).toHaveLength(1);
    expect(await getAllRecords('expenses')).toHaveLength(1);
  });

  it('rejects linking expenses for outgoing feed movements without any write', async () => {
    await expect(createFeedInventory({ ...example, transactionType: '出庫' }, true)).rejects.toThrow('入庫');
    expect(await getAllRecords('feedInventory')).toHaveLength(0);
    expect(await getAllRecords('expenses')).toHaveLength(0);
  });
});
