import { deleteExpenseBySource, type ExpenseRecord } from '../services/expensesApi';
import { getAllRecords } from '../storage/repository';
import { assertTreatmentSyncContext, deleteTreatment, getTreatmentSyncContext } from '../services/treatmentApi';

export type DeletionContext = ReturnType<typeof getTreatmentSyncContext>;
export const EXPENSE_CLEANUP_ERROR = '治療記録の削除は完了しましたが、関連経費の削除を完了できませんでした。未削除の経費は、再読み込み後も経費一覧に残ります。';

const isRelated = (expense: ExpenseRecord, sourceId: string) =>
  expense.sourceType === 'treatment' &&
  String(expense.sourceId || '') === sourceId &&
  (expense.category === '医薬品費' || expense.category === '診療費') &&
  !(expense.sourceDetail?.trim() || '');

export async function checkRelatedExpenseDeletion(sourceId: string, context: DeletionContext): Promise<void> {
  assertTreatmentSyncContext(context);
  const rejectSettled = (expenses: ExpenseRecord[]) => {
    if (expenses.some(expense => isRelated(expense, sourceId) && expense.settlementSaleId)) {
      throw new Error('精算確定済みの関連経費があるため、治療記録は削除できません。販売精算の内容を確認してください。');
    }
  };
  const local = await getAllRecords<ExpenseRecord>('expenses');
  assertTreatmentSyncContext(context);
  rejectSettled(local);
  if (!context.cloudEnabled) return;
  let current: ExpenseRecord[];
  try {
    if (!context.token) throw new Error('ログインが必要です。');
    const response = await fetch('/api/expenses/record-sync', {
      headers: { Authorization: `Bearer ${context.token}` }, cache: 'no-store',
    });
    if (!response.ok) throw new Error('経費の確認に失敗しました。');
    current = await response.json() as ExpenseRecord[];
    if (!Array.isArray(current) || current.some(expense => !expense || typeof expense !== 'object')) {
      throw new Error('経費の確認結果が不正です。');
    }
  } catch {
    assertTreatmentSyncContext(context);
    throw new Error('関連経費の精算状況を確認できませんでした。治療記録は削除していません。通信状態を確認して、もう一度お試しください。');
  }
  assertTreatmentSyncContext(context);
  rejectSettled(current);
}

export async function deleteRelatedExpenses(sourceId: string, context: DeletionContext): Promise<void> {
  assertTreatmentSyncContext(context);
  await deleteExpenseBySource('treatment', sourceId, '医薬品費');
  assertTreatmentSyncContext(context);
  await deleteExpenseBySource('treatment', sourceId, '診療費');
}

/** The treatment must be removed before attempting expense cleanup; a partial
 * cleanup never triggers another treatment deletion on retry. */
export async function deleteTreatmentSafely(id: number, context: DeletionContext):
  Promise<{ deleted: boolean; cleanupPending: boolean }> {
  const sourceId = String(id);
  await checkRelatedExpenseDeletion(sourceId, context);
  assertTreatmentSyncContext(context);
  await deleteTreatment(id);
  assertTreatmentSyncContext(context);
  try {
    await deleteRelatedExpenses(sourceId, context);
  } catch {
    return { deleted: true, cleanupPending: true };
  }
  return { deleted: true, cleanupPending: false };
}
