import { openFarmProDatabase } from '../storage/db';
import type { Breeding } from '../types/breeding';
import type { ExpenseRecord } from './expensesApi';

// Link expenses to the exact breeding record, never to a cow name/ear tag.
const linkedExpenseId = (breedingId: string | number) => `pregnancy-check:${String(breedingId)}`;
type PregnancyBreeding = Breeding & { pregnancyCheckCost?: string };
type LinkedExpense = ExpenseRecord & { sourceType?: string; sourceRecordId?: string };

export async function savePregnancyCheckWithExpense(
  breedingId: string | number,
  input: { pregnancyCheckDate: string; pregnancyResult: string; recheckExpectedDate: string; note: string; pregnancyCheckCost: string },
): Promise<void> {
  const amountText = input.pregnancyCheckCost.trim();
  if (amountText && (!/^\d+$/.test(amountText) || !Number.isSafeInteger(Number(amountText)))) {
    throw new Error('鑑定費用は0以上の整数（円）で入力してください。');
  }
  if (amountText && !input.pregnancyCheckDate) {
    throw new Error('鑑定費用を登録するときは、鑑定実施日を入力してください。');
  }
  const db = await openFarmProDatabase();
  const key = linkedExpenseId(breedingId);
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(['breedings', 'expenses'], 'readwrite');
    const breeds = tx.objectStore('breedings');
    const expenses = tx.objectStore('expenses');
    const breedingRequest = breeds.get(breedingId);
    const expenseRequest = expenses.get(key);
    const existingExpensesRequest = expenses.getAll();
    const now = new Date().toISOString();
    let failed = false;
    const fail = (message: string) => {
      if (failed) return;
      failed = true;
      try { tx.abort(); } catch { /* already finished */ }
      reject(new Error(message));
    };
    tx.oncomplete = () => resolve();
    tx.onabort = () => { if (!failed) reject(tx.error ?? new Error('妊娠鑑定と経費の保存を中断しました。')); };
    tx.onerror = () => { /* onabort returns the transaction error */ };
    let breeding: PregnancyBreeding | undefined;
    let expense: LinkedExpense | undefined;
    let existingExpenses: LinkedExpense[] = [];
    let loaded = 0;
    const commitWhenReady = () => {
      loaded += 1;
      if (loaded !== 3 || failed) return;
      if (!breeding) return fail('対象の繁殖記録が見つかりません。');
      if (expense && (expense.sourceType !== 'pregnancy-check' || expense.sourceRecordId !== String(breedingId))) {
        return fail('経費記録IDが重複しています。既存の記録を変更せず保存を中止しました。');
      }
      // Older manually entered diagnosis charges have no source link. Never
      // silently add another expense for a potentially matching record.
      if (!expense && amountText && Number(amountText) > 0) {
        const cowLabels = [breeding.cowEarTag, breeding.cowName].map((v) => String(v || '').trim()).filter(Boolean);
        const possiblyDuplicate = existingExpenses.some((row) =>
          row.id !== key &&
          row.paymentDate === input.pregnancyCheckDate &&
          cowLabels.some((label) => String(row.target || '').includes(label)) &&
          /妊娠鑑定|妊鑑/.test(String(row.description || '') + ' ' + String(row.memo || ''))
        );
        if (possiblyDuplicate) return fail('同じ牛・鑑定日の妊娠鑑定費用が経費に登録されている可能性があります。二重計上防止のため保存を中止しました。経費一覧を確認してください。');
      }
      breeds.put({
        ...breeding,
        pregnancyCheckDate: input.pregnancyCheckDate,
        pregnancyResult: input.pregnancyResult,
        recheckExpectedDate: input.recheckExpectedDate,
        note: input.note,
        pregnancyCheckCost: amountText,
        updatedAt: now,
      });
      if (amountText && Number(amountText) > 0) {
        const row: LinkedExpense = {
          id: key,
          paymentDate: input.pregnancyCheckDate,
          category: '診療費',
          description: '妊娠鑑定',
          vendor: expense?.vendor || '',
          amount: amountText,
          paymentMethod: expense?.paymentMethod || '',
          target: breeding.cowEarTag || breeding.cowName || '',
          memo: expense?.memo || '',
          createdAt: expense?.createdAt || now,
          updatedAt: now,
          sourceType: 'pregnancy-check',
          sourceRecordId: String(breedingId),
        };
        expenses.put({ ...expense, ...row });
      } else if (expense) {
        expenses.delete(key);
      }
    };
    breedingRequest.onsuccess = () => {
      breeding = breedingRequest.result as PregnancyBreeding | undefined;
      commitWhenReady();
    };
    expenseRequest.onsuccess = () => {
      expense = expenseRequest.result as LinkedExpense | undefined;
      commitWhenReady();
    };
    existingExpensesRequest.onsuccess = () => {
      existingExpenses = existingExpensesRequest.result as LinkedExpense[];
      commitWhenReady();
    };
  });
}
