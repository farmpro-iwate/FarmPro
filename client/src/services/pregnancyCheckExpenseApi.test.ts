// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest';
import 'fake-indexeddb/auto';
import { openFarmProDatabase } from '../storage/db';
import { savePregnancyCheckWithExpense } from './pregnancyCheckExpenseApi';
import { updateBreeding } from './breedingApi';
import { deleteExpense, updateExpense } from './expensesApi';

const BREEDING_ID = 'test-pregnancy-01';
async function get(store: string, id: string): Promise<any> {
  const db = await openFarmProDatabase();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(store, 'readonly');
    const req = tx.objectStore(store).get(id);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}
async function put(store: string, row: Record<string, unknown>) {
  const db = await openFarmProDatabase();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(store, 'readwrite');
    tx.objectStore(store).put(row);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}
const input = (cost: string) => ({
  pregnancyCheckDate: '2026-12-05',
  pregnancyResult: '受胎',
  recheckExpectedDate: '',
  note: 'test',
  pregnancyCheckCost: cost,
});

describe('pregnancy diagnosis expense linkage', () => {
  beforeEach(async () => {
    const db = await openFarmProDatabase();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(['breedings', 'expenses', 'calvings'], 'readwrite');
      tx.objectStore('calvings').clear();
      tx.objectStore('breedings').clear();
      tx.objectStore('expenses').clear();
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    await put('breedings', { id: BREEDING_ID, recordKind: 'standard', cowEarTag: '1234', cowName: 'テスト牛', pregnancyResult: '未鑑定' });
  });
  it('rejects ordinary breeding status changes when a calving is linked only in reverse', async () => {
    await put('calvings', {
      id: 'reverse-calving-01', breedingId: BREEDING_ID,
      actualCalvingDate: '2026-11-11',
    });
    const current = await get('breedings', BREEDING_ID);
    await expect(updateBreeding(BREEDING_ID, {
      ...current, breedingStatus: '受胎',
      breedingMethod: '未選択', cowName: 'テスト牛', cowEarTag: '1234',
    })).rejects.toThrow('分娩記録');
    expect((await get('breedings', BREEDING_ID)).breedingStatus).toBeUndefined();
    expect(await get('calvings', 'reverse-calving-01')).toBeDefined();
  });

  it('prevents a regular breeding edit from changing linked diagnosis fields', async () => {
    await savePregnancyCheckWithExpense(BREEDING_ID, input('1200'));
    const before = await get('breedings', BREEDING_ID);
    await expect(updateBreeding(BREEDING_ID, {
      ...before,
      pregnancyCheckDate: '2026-12-06',
    })).rejects.toThrow('妊娠鑑定');
    expect((await get('breeding' + 's', BREEDING_ID)).pregnancyCheckDate).toBe('2026-12-05');
    expect((await get('expenses', 'pregnancy-check:' + BREEDING_ID)).paymentDate).toBe('2026-12-05');
  });
  it('supports legacy numeric breeding keys without creating a second record', async () => {
    await put('breedings', { id: 12345, recordKind: 'standard', cowEarTag: '5678', cowName: '旧データ', pregnancyResult: '未鑑定' });
    await savePregnancyCheckWithExpense(12345, input('1800'));
    const db = await openFarmProDatabase();
    const requestResult = await new Promise<any>((resolve, reject) => {
      const req = db.transaction('breedings', 'readonly').objectStore('breedings').get(12345);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    expect(requestResult.pregnancyCheckCost).toBe('1800');
    expect((await get('expenses', 'pregnancy-check:12345')).amount).toBe('1800');
    expect(await get('breedings', '12345')).toBeUndefined();
  });
  it('allows empty cost without creating an expense', async () => {
    await savePregnancyCheckWithExpense(BREEDING_ID, input(''));
    expect((await get('breedings', BREEDING_ID)).pregnancyResult).toBe('受胎');
    expect(await get('expenses', 'pregnancy-check:' + BREEDING_ID)).toBeUndefined();
  });
  it('creates one linked expense and updates the same record on repeat/edit', async () => {
    await savePregnancyCheckWithExpense(BREEDING_ID, input('1000'));
    await savePregnancyCheckWithExpense(BREEDING_ID, input('1000'));
    await savePregnancyCheckWithExpense(BREEDING_ID, input('1500'));
    const expense = await get('expenses', 'pregnancy-check:' + BREEDING_ID);
    expect(expense.amount).toBe('1500');
    expect(expense.paymentDate).toBe('2026-12-05');
    expect(expense.sourceRecordId).toBe(BREEDING_ID);
    const db = await openFarmProDatabase();
    const count = await new Promise<number>((resolve, reject) => {
      const req = db.transaction('expenses', 'readonly').objectStore('expenses').count();
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    expect(count).toBe(1);
  });
  it('clearing cost removes only its linked expense and keeps the pregnancy story data', async () => {
    await savePregnancyCheckWithExpense(BREEDING_ID, input('2000'));
    await savePregnancyCheckWithExpense(BREEDING_ID, input(''));
    expect(await get('expenses', 'pregnancy-check:' + BREEDING_ID)).toBeUndefined();
    expect((await get('breedings', BREEDING_ID)).pregnancyCheckDate).toBe('2026-12-05');
  });
  it('rejects invalid cost and preserves existing records', async () => {
    await expect(savePregnancyCheckWithExpense(BREEDING_ID, input('-100'))).rejects.toThrow();
    await expect(savePregnancyCheckWithExpense(BREEDING_ID, input('12.5'))).rejects.toThrow();
    expect((await get('breedings', BREEDING_ID)).pregnancyResult).toBe('未鑑定');
  });
  it('blocks a suspected manually entered diagnosis charge without changing existing records', async () => {
    await put('expenses', {
      id: 'manual-01',
      paymentDate: '2026-12-05',
      category: '診療費',
      description: '妊娠鑑定',
      target: '1234 テスト牛',
      amount: '1000',
    });
    await expect(savePregnancyCheckWithExpense(BREEDING_ID, input('1000')))
      .rejects.toThrow('二重計上防止');
    expect((await get('expenses', 'manual-01')).amount).toBe('1000');
    expect(await get('expenses', 'pregnancy-check:' + BREEDING_ID)).toBeUndefined();
    expect((await get('breedings', BREEDING_ID)).pregnancyResult).toBe('未鑑定');
  });
  it('blocks an edit when a potentially duplicate manual charge was added later', async () => {
    await savePregnancyCheckWithExpense(BREEDING_ID, input('1000'));
    await put('expenses', {
      id: 'manual-02',
      paymentDate: '2026-12-05',
      category: '診療費',
      description: '妊娠鑑定',
      target: '1234 テスト牛',
      amount: '500',
    });
    await expect(savePregnancyCheckWithExpense(BREEDING_ID, input('1200')))
      .rejects.toThrow('二重計上防止');
    expect((await get('expenses', 'pregnancy-check:' + BREEDING_ID)).amount).toBe('1000');
    expect((await get('expenses', 'manual-02')).amount).toBe('500');
  });
  it('preserves calving links and other breeding fields when editing diagnosis costs after calving', async () => {
    const breeding = await get('breedings', BREEDING_ID);
    await put('breedings', {
      ...breeding,
      breedingStatus: '分娩済み',
      calvingId: 'calving-123',
      calvedAt: '2026-11-10',
      embryoInventoryMovementId: 'embryo-movement-123',
      inseminationDate: '2026-02-01',
    });
    await savePregnancyCheckWithExpense(BREEDING_ID, input('1300'));
    const after = await get('breedings', BREEDING_ID);
    expect(after.breedingStatus).toBe('分娩済み');
    expect(after.calvingId).toBe('calving-123');
    expect(after.calvedAt).toBe('2026-11-10');
    expect(after.embryoInventoryMovementId).toBe('embryo-movement-123');
    expect(after.inseminationDate).toBe('2026-02-01');
    expect(after.pregnancyCheckCost).toBe('1300');
    expect((await get('expenses', 'pregnancy-check:' + BREEDING_ID)).amount).toBe('1300');
  });
  it('keeps manual expenses unchanged when diagnosis cost is removed', async () => {
    await savePregnancyCheckWithExpense(BREEDING_ID, input('1000'));
    await put('expenses', { id: 'other-expense', description: '飼料', amount: '2000' });
    await savePregnancyCheckWithExpense(BREEDING_ID, input(''));
    expect(await get('expenses', 'pregnancy-check:' + BREEDING_ID)).toBeUndefined();
    expect((await get('expenses', 'other-expense')).amount).toBe('2000');
  });
  it('rejects direct edits and deletes of diagnosis-linked expenses', async () => {
    await savePregnancyCheckWithExpense(BREEDING_ID, input('1000'));
    const linked = await get('expenses', 'pregnancy-check:' + BREEDING_ID);
    await expect(updateExpense(linked.id, {
      paymentDate: linked.paymentDate,
      category: linked.category,
      description: '書き換え',
      vendor: linked.vendor,
      amount: '9999',
      paymentMethod: '',
      target: linked.target,
      memo: '',
    })).rejects.toThrow('妊娠鑑定');
    await expect(deleteExpense(linked.id)).rejects.toThrow('妊娠鑑定');
    expect((await get('expenses', linked.id)).amount).toBe('1000');
  });
  it('still permits updates and deletes of ordinary expenses', async () => {
    await put('expenses', {
      id: 'ordinary-01', paymentDate: '2026-12-05', category: '診療費',
      description: '一般経費', vendor: '', amount: '2000',
      paymentMethod: '', target: '', memo: '', createdAt: '', updatedAt: '',
    });
    const ordinary = await get('expenses', 'ordinary-01');
    await updateExpense('ordinary-01', {
      paymentDate: ordinary.paymentDate, category: ordinary.category,
      description: ordinary.description, vendor: '', amount: '2200',
      paymentMethod: '', target: '', memo: '',
    });
    expect((await get('expenses', 'ordinary-01')).amount).toBe('2200');
    await deleteExpense('ordinary-01');
    expect(await get('expenses', 'ordinary-01')).toBeUndefined();
  });
  it('does not overwrite a colliding expense from a different source', async () => {
    await put('expenses', { id: 'pregnancy-check:' + BREEDING_ID, description: '既存経費', amount: '9000' });
    await expect(savePregnancyCheckWithExpense(BREEDING_ID, input('1000'))).rejects.toThrow('重複');
    expect((await get('expenses', 'pregnancy-check:' + BREEDING_ID)).amount).toBe('9000');
    expect((await get('breedings', BREEDING_ID)).pregnancyResult).toBe('未鑑定');
  });
});
