import { openFarmProDatabase } from '../storage/db';
import {
  deleteRecord,
  getAllRecords,
  getRecordById,
  saveRecord,
} from '../storage/repository';

export type FeedInventoryUnit =
  | 'kg'
  | '袋'
  | 'ロール'
  | '束'
  | '個'
  | 'その他';

export type FeedInventoryTransactionType =
  | '入庫'
  | '出庫'
  | '調整';

export type FeedInventoryRecord = {
  id: string;
  transactionDate: string;
  feedName: string;
  transactionType: string;
  quantity: string;
  unit: string;
  unitPrice: string;
  totalPrice: string;
  supplier: string;
  purchaseReference?: string;
  memo: string;
  /** True if this purchase created an expense in the same transaction. */
  expenseRecorded?: boolean;
  createdAt: string;
  updatedAt: string;
};

export type FeedInventoryInput = Omit<
  FeedInventoryRecord,
  'id' | 'createdAt' | 'updatedAt'
>;

export const feedInventoryUnitOptions: FeedInventoryUnit[] = [
  'kg',
  '袋',
  'ロール',
  '束',
  '個',
  'その他',
];

export const feedInventoryTransactionTypeOptions: FeedInventoryTransactionType[] = [
  '入庫',
  '出庫',
  '調整',
];

export const emptyFeedInventoryInput: FeedInventoryInput = {
  transactionDate: '',
  feedName: '',
  transactionType: '入庫',
  quantity: '',
  unit: 'kg',
  unitPrice: '',
  totalPrice: '',
  supplier: '',
  purchaseReference: '',
  memo: '',
};

export function recordToInput(
  record: FeedInventoryRecord,
): FeedInventoryInput {
  return {
    transactionDate: record.transactionDate || '',
    feedName: record.feedName || '',
    transactionType: record.transactionType || '入庫',
    quantity: record.quantity || '',
    unit: record.unit || 'kg',
    unitPrice: record.unitPrice || '',
    totalPrice: record.totalPrice || '',
    supplier: record.supplier || '',
    purchaseReference: record.purchaseReference || '',
    memo: record.memo || '',
  };
}

export async function getFeedInventoryList(): Promise<
  FeedInventoryRecord[]
> {
  return getAllRecords<FeedInventoryRecord>('feedInventory');
}

export async function getFeedInventory(
  id: string,
): Promise<FeedInventoryRecord> {
  const record = await getRecordById<FeedInventoryRecord>(
    'feedInventory',
    id,
  );

  if (!record) {
    throw new Error('飼料在庫記録を取得できませんでした。');
  }

  return record;
}

function linkedFeedExpense(id: string, record: FeedInventoryInput, now: string) {
  return {
    id: 'feed-expense-' + id,
    occurrenceDate: record.transactionDate,
    paymentDate: record.transactionDate, // Compatibility with existing reports
    category: '飼料費',
    description: record.feedName + ' 購入',
    vendor: record.supplier,
    amount: record.totalPrice.trim(),
    paymentMethod: '',
    target: '農場全体',
    memo: '飼料在庫から登録',
    sourceFeedInventoryId: id,
    createdAt: now,
    updatedAt: now,
  };
}

/** Save a purchased feed row and its optional expense atomically. */
export async function createFeedInventory(
  input: FeedInventoryInput, recordExpense = false,
): Promise<FeedInventoryRecord> {
  if (recordExpense && input.transactionType !== '入庫') {
    throw new Error('経費の連動は入庫時だけ選択できます。');
  }
  const db = await openFarmProDatabase();
  const id = crypto.randomUUID();
  const now = new Date().toISOString();
  const record: FeedInventoryRecord = {
    id, ...input, expenseRecorded: recordExpense, createdAt: now, updatedAt: now,
  };
  return new Promise((resolve, reject) => {
    const tx = db.transaction(recordExpense ? ['feedInventory', 'expenses'] : ['feedInventory'], 'readwrite');
    tx.oncomplete = () => resolve(record);
    tx.onerror = () => reject(tx.error || new Error('飼料の登録に失敗しました。'));
    tx.onabort = () => reject(duplicateError || tx.error || new Error('飼料の登録を中止しました。'));
    const feedStore = tx.objectStore('feedInventory');
    let duplicateError: Error | null = null;
    const reference = input.purchaseReference?.trim().toLocaleLowerCase();
    const save = () => {
      feedStore.add(record);
      if (recordExpense) tx.objectStore('expenses').add(linkedFeedExpense(id, input, now));
    };
    if (input.transactionType !== '入庫') {
      save();
    } else {
      const request = feedStore.getAll();
      request.onsuccess = () => {
        const existing = request.result as FeedInventoryRecord[];
        const duplicate = existing.some(item => {
          if (item.transactionType !== '入庫' ||
              item.transactionDate !== input.transactionDate ||
              item.supplier.trim().toLocaleLowerCase() !== input.supplier.trim().toLocaleLowerCase()) return false;
          const savedReference = item.purchaseReference?.trim().toLocaleLowerCase() || '';
          if (reference) return savedReference === reference;
          // An identical entry without an invoice reference is ambiguous.
          // Do not silently add a second stock movement and expense.
          return !savedReference &&
            item.feedName.trim().toLocaleLowerCase() === input.feedName.trim().toLocaleLowerCase() &&
            item.quantity.trim() === input.quantity.trim() &&
            item.unit === input.unit &&
            item.unitPrice.trim() === input.unitPrice.trim() &&
            item.totalPrice.trim() === input.totalPrice.trim();
        });
        if (duplicate) {
          duplicateError = new Error(reference
            ? '同じ購入伝票・明細番号の飼料購入が登録済みです。二重登録を防止しました。'
            : '同じ日付・仕入先・品名・数量・金額の入庫があります。別の購入なら伝票・明細番号を入力してください。');
          tx.abort();
          return;
        }
        save();
      };
    }
  });
}

/** Edits the linked expense in place (same stable ID), never posts a second one. */
export async function updateFeedInventory(
  id: string, input: FeedInventoryInput,
): Promise<FeedInventoryRecord> {
  const db = await openFarmProDatabase();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(['feedInventory', 'expenses'], 'readwrite');
    const feedStore = tx.objectStore('feedInventory');
    const expenseStore = tx.objectStore('expenses');
    let saved: FeedInventoryRecord | undefined;
    let validationError: Error | null = null;
    tx.oncomplete = () => {
      if (saved) resolve(saved);
      else reject(new Error('飼料在庫記録を更新できませんでした。'));
    };
    tx.onerror = () => reject(validationError || tx.error || new Error('更新に失敗しました。'));
    tx.onabort = () => reject(validationError || tx.error || new Error('更新を中止しました。'));
    const req = feedStore.get(id);
    req.onsuccess = () => {
      const existing = req.result as FeedInventoryRecord | undefined;
      if (!existing) { validationError = new Error('飼料在庫記録を取得できませんでした。'); tx.abort(); return; }
      if (existing.expenseRecorded && input.transactionType !== '入庫') {
        validationError = new Error('経費連動済みの入庫は区分を変更できません。'); tx.abort(); return;
      }
      const now = new Date().toISOString();
      saved = { ...existing, ...input, id, expenseRecorded: existing.expenseRecorded,
        createdAt: existing.createdAt, updatedAt: now };
      if (existing.expenseRecorded) {
        const expenseId = 'feed-expense-' + id;
        const expReq = expenseStore.get(expenseId);
        expReq.onsuccess = () => {
          const oldExpense = expReq.result as Record<string, unknown> | undefined;
          if (!oldExpense || oldExpense.sourceFeedInventoryId !== id) {
            validationError = new Error('連動経費が見つかりません。保存せず確認が必要です。');
            tx.abort();
            return;
          }
          // The expense screen may have already finalized a price. Never
          // silently overwrite that amount with a stale feed form value.
          const expenseAmount = String(oldExpense.amount ?? '').trim();
          const previousFeedAmount = String(existing.totalPrice ?? '').trim();
          if (expenseAmount !== previousFeedAmount) {
            if (input.totalPrice.trim() !== previousFeedAmount ||
                input.transactionDate !== existing.transactionDate ||
                input.feedName !== existing.feedName ||
                input.supplier !== existing.supplier) {
              validationError = new Error('経費側で金額が更新されています。関連する金額・発生日・品名・購入先は経費管理で確認してください。');
              tx.abort();
              return;
            }
            // Keep independently finalized expense details unchanged when
            // editing unrelated feed attributes, e.g. a stockroom note.
            feedStore.put(saved);
            return;
          }
          expenseStore.put({ ...oldExpense, occurrenceDate: input.transactionDate,
            paymentDate: input.transactionDate, amount: input.totalPrice.trim(),
            description: input.feedName + ' 購入', vendor: input.supplier, updatedAt: now });
          feedStore.put(saved);
        };
      } else feedStore.put(saved);
    };
  });
}

export async function deleteFeedInventory(
  id: string,
): Promise<void> {
  const existing = await getRecordById<FeedInventoryRecord>('feedInventory', id);
  if (existing?.expenseRecorded) throw new Error('経費連動済みです。削除する前に関連経費を確認してください。');
  await deleteRecord('feedInventory', id);
}
