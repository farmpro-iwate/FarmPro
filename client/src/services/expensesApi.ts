import {observeUsageSave} from './usageAnalyticsTracking';
import {bindExpenseAnimal,retainExpenseAnimal,localizeExpenseAnimal,localizeReceivedExpenseAnimal,hasExpenseAnimalLink,sameExpenseAnimalLink,expenseAnimalMatchForLedger,expenseWire,expenseSourceKey} from './expenseAnimalLink';
import {sameAnimalSyncRecord} from './animalRecordSyncSafety';
import type { SaleRecord } from './salesApi';
﻿import {
  deleteRecord,
  getAllRecords,
  getRecordById,
  saveRecord,
} from '../storage/repository';
import { getCurrentFarmProPlanId } from '../plans/current-plan';
import { getFarmProPlan } from '../plans/policy';
import { getAuthToken, getStoredAuthUser } from './authClient';
import { hasPendingSupplyLinkedRecord, queueSupplyLinkedRecord } from './supplyInventoryLinkedSync';
import { openFarmProDatabase } from '../storage/db';
import { syncSupplyInventorySafely } from './supplyInventorySync';

export type ExpenseCategory =
  | '飼料費'
  | '敷料費'
  | '医薬品費'
  | '診療費'
  | '種付け・繁殖費'
  | '購入牛費'
  | '水道光熱費'
  | '燃料費'
  | '修繕費'
  | '機械・資材費'
  | '車両費'
  | '保険料'
  | '手数料'
  | '消耗品費'
  | 'その他';

export type PaymentMethod =
  | '現金'
  | '口座振替'
  | '銀行振込'
  | 'クレジットカード'
  | 'JA精算'
  | '請求書払い'
  | 'その他';

export type ExpenseAnimalType = 'cattle' | 'calf';
export type ExpenseSourceType = 'treatment' | 'breeding' | 'vaccine' | 'manual' | 'feed-purchase';

export type ExpenseRecord = {
  id: string;
  /** Stable cloud key; the local IndexedDB key may differ between devices. */
  syncRecordId?: string;
  cloudSyncPending?: boolean;
  cloudUpdatedAt?: string;
  /** Server-projected settlement ownership; never inferred from the memo. */
  settlementSaleId?: string;
  settlementNumber?: string;
  settlementExpenseKind?: 'created' | 'linked';
  paymentDate: string;
  category: string;
  expenseCategoryMasterId?: number;
  description: string;
  vendor: string;
  vendorMasterId?: number;
  amount: string;
  paymentMethod: string;
  target: string;
  animalType?: ExpenseAnimalType;
  animalUid?:string;animalSyncId?:string;
  animalId?: string;
  animalEarTag?: string;
  animalName?: string;
  sourceType?: ExpenseSourceType;
  sourceId?: string;
  sourceDetail?: string;
  sourceSupplyMovementId?: string;
  sourceSupplyPurchaseReference?: string;
  memo: string;
  createdAt: string;
  updatedAt: string;
};

type SyncedExpenseRecord = ExpenseRecord & {
  syncRecordId?: string;
  cloudUpdatedAt?: string;
  cloudSyncPending?: boolean;
  deletedAt?: string;
  /** Local-only proof that this browser owns an initial, unacknowledged save. */
  expenseRetryOrigin?: ExpenseRetryOrigin;
};

type ExpenseRetryOrigin = { version: 1; farmId: string; userId: string; ownerId: string };
export type ExpenseSyncContext = {
  farmId: string | null; userId: string | null; token: string | null; cloudEnabled: boolean;
};
type ExpenseRetryContext = ExpenseSyncContext & ExpenseRetryOrigin;

type CloudExpenseRecord = Omit<Partial<SyncedExpenseRecord>, 'id'> & {
  id: string;
  cloudUpdatedAt?: string;
};

export type ExpenseInput = Omit<
  ExpenseRecord,
  'id' | 'createdAt' | 'updatedAt' | 'cloudUpdatedAt'
> & {expectedExpenseRevision?:string;expectedExpenseUpdatedAt?:string};

export type SourceLinkedExpenseInput = ExpenseInput & {
  sourceType: ExpenseSourceType;
  sourceId: string;
};

export type AnimalExpenseTotals = {
  medical: number;
  breeding: number;
  other: number;
  nonFeedTotal: number;
  /** Exact cloud expense IDs included in this calculation, not historical inference. */
  includedExpenseIds?: string[];
  includedExpenseAmounts?: Record<string, number>;
};

export const expenseCategoryOptions: ExpenseCategory[] = [
  '飼料費',
  '敷料費',
  '医薬品費',
  '診療費',
  '種付け・繁殖費',
  '購入牛費',
  '水道光熱費',
  '燃料費',
  '修繕費',
  '機械・資材費',
  '車両費',
  '保険料',
  '手数料',
  '消耗品費',
  'その他',
];

export const paymentMethodOptions: PaymentMethod[] = [
  '現金',
  '口座振替',
  '銀行振込',
  'クレジットカード',
  'JA精算',
  '請求書払い',
  'その他',
];

export const emptyExpenseInput: ExpenseInput = {
  paymentDate: '',
  category: '',
  expenseCategoryMasterId: undefined,
  description: '',
  vendor: '',
  vendorMasterId: undefined,
  amount: '',
  paymentMethod: '',
  target: '',
  animalType: undefined,
  animalId: undefined,
  animalEarTag: undefined,
  animalName: undefined,
  sourceType: undefined,
  sourceId: undefined,
  sourceDetail: undefined,
  memo: '',
};

function shouldUseCloudSync() {
  return getFarmProPlan(getCurrentFarmProPlanId()).multiDeviceSync;
}

export const EXPENSE_SYNC_STATUS_EVENT = 'farmpro:expense-sync-status';
const expenseSyncWork = new Map<string, Promise<void>>();
const expenseRetries = new Map<string, { promise: Promise<number>; requestedAgain: boolean }>();

export function canRetryUnsentExpensesOnPage(pathname: string): boolean {
  return !/\/(?:device-sync|backups?)(?:\/|$)/.test(pathname) &&
    !/^\/sales\/[^/]+\/settlement(?:\/|$)/.test(pathname);
}

export function expenseSyncContext(): ExpenseSyncContext {
  const user = getStoredAuthUser();
  return { farmId: user?.farmId ?? null, userId: user?.id ?? null,
    token: getAuthToken(), cloudEnabled: shouldUseCloudSync() };
}

export function assertExpenseSyncContext(expected: ExpenseSyncContext): void {
  const current = expenseSyncContext();
  if (current.farmId !== expected.farmId || current.userId !== expected.userId ||
      current.token !== expected.token || current.cloudEnabled !== expected.cloudEnabled) {
    throw new Error('ログインまたは農場の情報が変わったため、経費の同期を中止しました。');
  }
}

function expenseRetryOwner(farmId: string, create = false): string | null {
  try {
    const key = `farmpro.expenseRetryOwner.${encodeURIComponent(farmId)}`;
    let owner = window.localStorage.getItem(key);
    if (!owner && create) {
      owner = createExpenseId();
      window.localStorage.setItem(key, owner);
    }
    return owner || null;
  } catch { return null; }
}

function newExpenseRetryOrigin(context: ExpenseSyncContext): ExpenseRetryOrigin | undefined {
  if (!context.cloudEnabled || !context.token || !context.farmId || !context.userId) return;
  const ownerId = expenseRetryOwner(context.farmId, true);
  return ownerId ? { version: 1, farmId: context.farmId, userId: context.userId, ownerId } : undefined;
}

function assertExpenseRetryContext(context: ExpenseRetryContext): void {
  assertExpenseSyncContext(context);
  if (expenseRetryOwner(context.farmId) !== context.ownerId ||
      !canRetryUnsentExpensesOnPage(window.location?.pathname || '')) {
    throw new Error('経費の同期状態が変わったため、送信待ち記録を保持しました。');
  }
}

// Serialize reads, saves and retries so delayed replies cannot undo a later deletion.
async function withExpenseSync<T>(action: (context: ExpenseSyncContext) => Promise<T>): Promise<T> {
  const context = expenseSyncContext();
  const key = `farmpro:expense-record-sync:${encodeURIComponent(context.farmId || 'anonymous')}`;
  const run = () => { assertExpenseSyncContext(context); return action(context); };
  if (navigator.locks?.request) return navigator.locks.request(key, run);
  const previous = expenseSyncWork.get(key) ?? Promise.resolve();
  const work = previous.then(run);
  const settled = work.then(() => undefined, () => undefined);
  expenseSyncWork.set(key, settled);
  try { return await work; }
  finally { if (expenseSyncWork.get(key) === settled) expenseSyncWork.delete(key); }
}

function expenseCloudId(record: SyncedExpenseRecord): string {
  return record.syncRecordId || `expense:${record.id}`;
}

export function deletedFeedPurchaseMarkerId(sourceId: string): string {
  return `deleted-feed-purchase-expense:${encodeURIComponent(sourceId)}`;
}

// Keep a local deletion receipt even on Free, so reopening the purchase cannot
// silently recreate a deliberately removed expense. The stock entry is untouched.
async function removeLocalExpense(record: SyncedExpenseRecord, context: ExpenseSyncContext, removeRecord = true): Promise<void> {
  if (record.sourceType !== 'feed-purchase' || !record.sourceId) {
    if (removeRecord) await deleteRecord('expenses', record.id);
    return;
  }
  assertExpenseSyncContext(context);
  const db = await openFarmProDatabase();
  assertExpenseSyncContext(context);
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(['expenses', 'metadata'], 'readwrite');
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error ?? new Error('経費の削除を保存できませんでした。'));
    const now = new Date().toISOString();
    const metadata = tx.objectStore('metadata');
    const markerId = deletedFeedPurchaseMarkerId(record.sourceId!);
    const marker = metadata.get(markerId);
    marker.onsuccess = () => {
      if (!marker.result) metadata.add({ id: markerId,
        sourceId: record.sourceId, expenseSyncRecordId: expenseCloudId(record),
        deletedAt: now, createdAt: now, updatedAt: now });
    };
    if (removeRecord) tx.objectStore('expenses').delete(record.id);
  });
  assertExpenseSyncContext(context);
}


type PendingExpenseDeletion = {
  id: string;
  expenseSyncDeletePending: true;
  record: SyncedExpenseRecord;
  createdAt: string;
  updatedAt: string;
};

function freeExpenseDeletionId(record: SyncedExpenseRecord): string {
  return 'pending-expense-deletion:' + encodeURIComponent(expenseCloudId(record));
}

async function pendingExpenseDeletions(context: ExpenseSyncContext): Promise<PendingExpenseDeletion[]> {
  assertExpenseSyncContext(context);
  const rows = await getAllRecords<PendingExpenseDeletion>('metadata');
  assertExpenseSyncContext(context);
  return rows.filter(row => String(row.id).startsWith('pending-expense-deletion:') && row.expenseSyncDeletePending === true);
}

/** Keep the user's Free local deletion separate from a later explicit, conditional cloud deletion. */
async function recordFreeExpenseDeletion(record: SyncedExpenseRecord, context: ExpenseSyncContext) {
  const db = await openFarmProDatabase();
  assertExpenseSyncContext(context);
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(['expenses', 'metadata'], 'readwrite');
    const expenses = tx.objectStore('expenses'), metadata = tx.objectStore('metadata');
    const current = expenses.get(record.id);
    const receipt = metadata.get(freeExpenseDeletionId(record));
    const queue = metadata.get(supplyExpenseQueueId(record));
    let error: unknown;
    const commit = () => {
      if ([current, receipt, queue].some(request => request.readyState !== 'done')) return;
      try {
        assertExpenseSyncContext(context);
        if (receipt.result || queue.result || !sameAnimalSyncRecord(current.result, record)) throw new Error('経費が変更されています。');
        const now = new Date().toISOString();
        metadata.add({ id: freeExpenseDeletionId(record), expenseSyncDeletePending: true, record, createdAt: now, updatedAt: now });
        if (record.sourceType === 'feed-purchase' && record.sourceId) {
          const markerId = deletedFeedPurchaseMarkerId(record.sourceId);
          const marker = metadata.get(markerId);
          marker.onsuccess = () => {
            if (!marker.result) metadata.add({ id: markerId, sourceId: record.sourceId, expenseSyncRecordId: expenseCloudId(record),
              deletedAt: now, createdAt: now, updatedAt: now });
          };
        }
        expenses.delete(record.id);
      } catch (cause) { error = cause; tx.abort(); }
    };
    current.onsuccess = commit; receipt.onsuccess = commit; queue.onsuccess = commit;
    tx.oncomplete = () => { try { assertExpenseSyncContext(context); resolve(); } catch (cause) { reject(cause); } };
    tx.onabort = () => reject(error ?? tx.error ?? new Error('端末の削除を保存できませんでした。'));
  });
}

async function confirmFreeExpenseDeletion(receipt: PendingExpenseDeletion, context: ExpenseSyncContext) {
  if (!context.cloudEnabled || !context.token) throw new Error('クラウドの削除確認には同期可能なプランとログインが必要です。');
  const record = receipt.record;
  if (!record || receipt.id !== freeExpenseDeletionId(record) || !record.cloudUpdatedAt) throw new Error('削除記録を確認できません。');
  const cloudRows = await requestExpenseSync<CloudExpenseRecord[]>('/api/expenses/record-sync', {
    headers: { Authorization: 'Bearer ' + context.token }, cache: 'no-store',
  });
  assertExpenseSyncContext(context);
  if (!Array.isArray(cloudRows)) throw new Error('クラウドの経費記録を確認できません。');
  const matches = cloudRows.filter(row => row?.id === expenseCloudId(record));
  if (matches.length !== 1) throw new Error('クラウドの経費を特定できません。削除は保留しました。');
  const cloud = matches[0];
  if (!cloud.deletedAt) {
    if (cloud.settlementSaleId || cloud.cloudUpdatedAt !== record.cloudUpdatedAt || !sameExpenseAnimalLink(record, cloud)) {
      throw new Error('クラウドの経費が変更または精算されています。削除は保留しました。');
    }
    const [latestReceipt, local] = await Promise.all([getRecordById<PendingExpenseDeletion>('metadata', receipt.id), getRecordById('expenses', record.id)]);
    assertExpenseSyncContext(context);
    if (local || !sameAnimalSyncRecord(latestReceipt, receipt)) throw new Error('端末の削除記録が変更されています。');
    await syncExpenseDeletionToCloud(record, context);
  }
  assertExpenseSyncContext(context);
  const db = await openFarmProDatabase();
  assertExpenseSyncContext(context);
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(['expenses','metadata'], 'readwrite');
    const metadata = tx.objectStore('metadata'), current = metadata.get(receipt.id);
    const local = tx.objectStore('expenses').get(record.id);
    let error: unknown;
    const finish = () => {
      if (current.readyState !== 'done' || local.readyState !== 'done') return;
      try {
        assertExpenseSyncContext(context);
        if (local.result || !sameAnimalSyncRecord(current.result, receipt)) throw new Error('端末の削除記録が変更されています。');
        metadata.delete(receipt.id);
      } catch (cause) { error = cause; tx.abort(); }
    };
    current.onsuccess = finish; local.onsuccess = finish;
    tx.oncomplete = () => { try { assertExpenseSyncContext(context); resolve(); } catch (cause) { reject(cause); } };
    tx.onabort = () => reject(error ?? tx.error ?? new Error('クラウドの削除確認を保持しました。'));
  });
}

function supplyExpenseQueueId(record: SyncedExpenseRecord): string {
  return `supply-linked-sync:expenses:${encodeURIComponent(expenseCloudId(record))}`;
}

function stableExpenseValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stableExpenseValue);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value as Record<string, unknown>)
    .sort(([a], [b]) => a.localeCompare(b)).map(([key, entry]) => [key, stableExpenseValue(entry)]));
}

function sameExpenseContent(left: SyncedExpenseRecord | CloudExpenseRecord,
  right: SyncedExpenseRecord | CloudExpenseRecord): boolean {
  const content = (record: SyncedExpenseRecord | CloudExpenseRecord) => {
    const { id: _id, syncRecordId: _syncId, cloudUpdatedAt: _cloudAt,
      cloudSyncPending: _pending, expenseRetryOrigin: _origin, ...fields } = record;
    // Match the server's empty defaults, without treating a blank payment method as cash.
    return stableExpenseValue({ paymentDate: '', category: '', description: '', vendor: '', amount: '',
      paymentMethod: '', target: '', memo: '', ...expenseWire(fields) });
  };
  return JSON.stringify(content(left)) === JSON.stringify(content(right));
}

function isOwnedUnsentExpense(record: SyncedExpenseRecord, context: ExpenseRetryContext): boolean {
  const origin = record.expenseRetryOrigin;
  return record.cloudSyncPending === true && !record.cloudUpdatedAt && !record.deletedAt &&
    !record.settlementSaleId && record.syncRecordId === `expense:${record.id}` &&
    !record.sourceSupplyMovementId && !record.sourceSupplyPurchaseReference &&
    origin?.version === 1 && origin.farmId === context.farmId &&
    origin.userId === context.userId && origin.ownerId === context.ownerId;
}

/** Compare and acknowledge in one transaction; never recreate a removed or re-edited row. */
async function checkPendingExpense(
  record: SyncedExpenseRecord, context: ExpenseSyncContext,
  synced?: CloudExpenseRecord, retryContext?: ExpenseRetryContext,
): Promise<boolean> {
  const checkContext = () => retryContext ? assertExpenseRetryContext(retryContext) : assertExpenseSyncContext(context);
  checkContext();
  const db = await openFarmProDatabase();
  checkContext();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(['expenses', 'metadata'], synced ? 'readwrite' : 'readonly');
    const current = tx.objectStore('expenses').get(record.id);
    const linked = tx.objectStore('metadata').get(supplyExpenseQueueId(record));
    let accepted = false;
    let failure: unknown;
    let remaining = 2;
    const ready = () => {
      if (--remaining !== 0) return;
      try {
        checkContext();
        const latest = current.result as SyncedExpenseRecord | undefined;
        if (!latest || linked.result || latest.cloudSyncPending !== true ||
            expenseCloudId(latest) !== expenseCloudId(record) || latest.cloudUpdatedAt !== record.cloudUpdatedAt ||
            JSON.stringify(latest.expenseRetryOrigin) !== JSON.stringify(record.expenseRetryOrigin) ||
            !sameExpenseContent(latest, record) || (retryContext && !isOwnedUnsentExpense(latest, retryContext))) return;
        if (synced) {
          if (synced.id !== expenseCloudId(record) || !synced.cloudUpdatedAt ||
              Number.isNaN(Date.parse(synced.cloudUpdatedAt))) return;
          const { expenseRetryOrigin: _origin, ...acknowledged } = latest;
          tx.objectStore('expenses').put({ ...acknowledged, syncRecordId: synced.id,
            cloudUpdatedAt: synced.cloudUpdatedAt, cloudSyncPending: false });
        }
        accepted = true;
      } catch (error) { failure = error; tx.abort(); }
    };
    current.onsuccess = ready;
    linked.onsuccess = ready;
    tx.oncomplete = () => resolve(accepted);
    tx.onabort = () => reject(failure || tx.error || new Error('経費の同期結果を保存できませんでした。'));
  });
}

function createExpenseId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }

  return `expense-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

function parseTimestamp(value?: string) {
  if (!value) return Number.NaN;
  return Date.parse(value);
}

function cloudRecordIsNewer(
  cloud: CloudExpenseRecord,
  local: SyncedExpenseRecord,
) {
  const cloudTime = parseTimestamp(cloud.cloudUpdatedAt);
  const localCloudTime = parseTimestamp(local.cloudUpdatedAt);
  if (Number.isNaN(cloudTime)) return false;
  if (Number.isNaN(localCloudTime)) return true;
  return cloudTime > localCloudTime;
}

async function readSyncError(response: Response) {
  try {
    const body = await response.json() as { message?: string };
    return body.message || `経費記録のクラウド同期に失敗しました（${response.status}）`;
  } catch {
    return `経費記録のクラウド同期に失敗しました（${response.status}）`;
  }
}

async function requestExpenseSync<T>(path: string, init: RequestInit, readBody = true): Promise<T> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 12000);
  try {
    const response = await fetch(path, { ...init, signal: controller.signal });
    if (!response.ok) throw new Error(await readSyncError(response));
    return readBody ? await response.json() as T : undefined as T;
  } finally { clearTimeout(timeout); }
}

async function syncExpenseRecordToCloud(
  record: SyncedExpenseRecord,
  context: ExpenseSyncContext,
  createOnly = false,
): Promise<CloudExpenseRecord | null> {
  assertExpenseSyncContext(context);
  if (!context.cloudEnabled || !context.token) return null;

  const syncRecordId = expenseCloudId(record);
  const payload=expenseWire(record);
  const synced = await requestExpenseSync<CloudExpenseRecord>(`/api/expenses/record-sync/${encodeURIComponent(syncRecordId)}`, {
    method: 'PUT',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${context.token}`,
      ...(record.cloudUpdatedAt&&!createOnly ? {'If-Match':JSON.stringify(record.cloudUpdatedAt)} : {'If-None-Match':'*'}),
    },
    body: JSON.stringify({ ...payload, id: syncRecordId, syncRecordId }),
  });

  assertExpenseSyncContext(context);
  return synced;
}

async function syncExpenseDeletionToCloud(record:SyncedExpenseRecord, context: ExpenseSyncContext) {
  assertExpenseSyncContext(context);
  if (!context.cloudEnabled) return;
  if (!context.token) throw new Error('経費の登録状況を確認するため、ログインして通信できる状態で削除してください。');

  const syncRecordId=expenseCloudId(record);
  let revision=record.cloudUpdatedAt;
  if(!revision){
    const rows=await requestExpenseSync<CloudExpenseRecord[]>('/api/expenses/record-sync',{headers:{Authorization:`Bearer ${context.token}`},cache:'no-store'});
    const matches=rows.filter(row=>row.id===syncRecordId);
    if(matches.length>1)throw new Error('経費の同期IDが重複しています。');
    if(matches[0]?.deletedAt)return;
    if(matches[0]&&!sameExpenseContent(record,matches[0]))throw new Error('経費が別端末で更新されています。');
    revision=matches[0]?.cloudUpdatedAt;
  }
  assertExpenseSyncContext(context);
  await requestExpenseSync<void>(`/api/expenses/record-sync/${encodeURIComponent(syncRecordId)}`, {
    method:'DELETE',headers:{Authorization:`Bearer ${context.token}`,...(revision?{'If-Match':JSON.stringify(revision)}:{'If-None-Match':'*'})},
  },false);

  assertExpenseSyncContext(context);
}

async function syncExpenseAfterLocalSave(record: SyncedExpenseRecord, context: ExpenseSyncContext) {
  try {
    if (!context.cloudEnabled || !context.token || !await checkPendingExpense(record, context)) return;
    const synced = await syncExpenseRecordToCloud(record, context);
    if (!synced?.cloudUpdatedAt || !sameExpenseContent(record,synced)) return;
    await checkPendingExpense(record, context, synced);
  } catch (error) {
    console.warn('経費記録は端末内に保存しましたが、クラウド同期に失敗しました。', error);
  }
}

function localIdFromSyncId(syncId: string) {
  return syncId.startsWith('expense:')
    ? syncId.slice('expense:'.length)
    : syncId;
}

function normalizeCloudExpense(
  record: CloudExpenseRecord,
  localId: string,
): SyncedExpenseRecord {
  return {
    id: localId,
    paymentDate: String(record.paymentDate || ''),
    category: String(record.category || ''),
    expenseCategoryMasterId: record.expenseCategoryMasterId,
    description: String(record.description || ''),
    vendor: String(record.vendor || ''),
    vendorMasterId: record.vendorMasterId,
    amount: String(record.amount || ''),
    paymentMethod: String(record.paymentMethod ?? ''),
    target: String(record.target || ''),
    animalType: record.animalType,
    animalId: record.animalId ? String(record.animalId) : undefined,
    animalUid:record.animalUid,animalSyncId:record.animalSyncId,
    animalEarTag: record.animalEarTag ? String(record.animalEarTag) : undefined,
    animalName: record.animalName ? String(record.animalName) : undefined,
    sourceType: record.sourceType,
    sourceId: record.sourceId ? String(record.sourceId) : undefined,
    sourceDetail: record.sourceDetail ? String(record.sourceDetail) : undefined,
    sourceSupplyMovementId: record.sourceSupplyMovementId,
    sourceSupplyPurchaseReference: record.sourceSupplyPurchaseReference,
    memo: String(record.memo || ''),
    createdAt: String(record.createdAt || ''),
    updatedAt: String(record.updatedAt || ''),
    syncRecordId: String(record.id),
    cloudUpdatedAt: record.cloudUpdatedAt,
    cloudSyncPending: false,
    settlementSaleId: record.settlementSaleId,
    settlementNumber: record.settlementNumber,
    settlementExpenseKind: record.settlementExpenseKind,
  };
}

async function pullExpenseChangesFromCloud(context: ExpenseSyncContext) {
  assertExpenseSyncContext(context);
  if (!context.cloudEnabled || !context.token) return 0;
  if ((await pendingExpenseDeletions(context)).length) {
    throw new Error('端末で削除済みの経費がクラウドで未確認です。経費管理で削除を確認してください。');
  }

  const cloudRecords = await requestExpenseSync<CloudExpenseRecord[]>('/api/expenses/record-sync', {
    headers: { Authorization: `Bearer ${context.token}` },
    cache: 'no-store',
  });
  assertExpenseSyncContext(context);
  if (!Array.isArray(cloudRecords)||cloudRecords.some(row=>!row||typeof row.id!=='string'||!row.id)||new Set(cloudRecords.map(row=>row.id)).size!==cloudRecords.length) throw new Error('経費の取得結果を確認できませんでした。');
  const localRecords = await getAllRecords<SyncedExpenseRecord>('expenses');
  const [calves,cattle]=await expenseAnimalRows();
  const sales = cloudRecords.some(row=>row.settlementSaleId&&row.settlementExpenseKind==='created')
    ? await getAllRecords<SaleRecord & { deletedAt?: string; cloudSyncPending?: boolean }>('sales') : [];
  assertExpenseSyncContext(context);
  const localById = new Map(localRecords.map((record) => [record.id, record]));
  const localBySyncId = new Map<string, SyncedExpenseRecord>();

  for (const item of localRecords) {
    const key=expenseCloudId(item);if(localBySyncId.has(key))throw new Error('端末の経費同期IDが重複しています。');
    localBySyncId.set(key,item);
  }

  let applied = 0;

  for (const cloud of cloudRecords) {
    const syncId = String(cloud.id || '').trim();
    if (!syncId) continue;
    if (await hasPendingSupplyLinkedRecord('expenses', syncId)) continue;
    assertExpenseSyncContext(context);

    const local = localBySyncId.get(syncId);
    if(local&&hasExpenseAnimalLink(local)&&!sameExpenseAnimalLink(local,cloud))throw new Error('経費の対象牛が一致しません。');

    if (cloud.deletedAt) {
      if (!local) {
        if (cloud.sourceType === 'feed-purchase' && cloud.sourceId) {
          await removeLocalExpense(normalizeCloudExpense(cloud, localIdFromSyncId(syncId)), context, false);
        }
        continue;
      }
      if (local.cloudSyncPending) continue;
      if (!cloudRecordIsNewer(cloud, local)) continue;

      if(!await expenseUnchanged(local,context))continue;
      await removeLocalExpense({ ...local,
        sourceType: cloud.sourceType ?? local.sourceType,
        sourceId: cloud.sourceId ?? local.sourceId }, context);
      localBySyncId.delete(syncId);
      applied += 1;
      continue;
    }

    if (local) {
      if (local.cloudSyncPending) {
        if (cloud.settlementSaleId) {
          throw new Error('精算済み経費に端末内の未同期変更があります。既存データを保持して利益の確認を保留しました。');
        }
        continue;
      }
      if (!cloudRecordIsNewer(cloud, local)) continue;

      const saved=localizeReceivedExpenseAnimal(normalizeCloudExpense(cloud,local.id),local,calves,cattle);
      if(!await commitExpense(context,local,saved))continue;
      localBySyncId.set(syncId, saved);
      applied += 1;
      continue;
    }

    const localId = localIdFromSyncId(syncId);
    if (!localId) continue;
    if (localById.has(localId)) {
      throw new Error('経費の同期IDが既存データと一致しません。既存経費は変更していません。');
    }

    const source=expenseSourceKey(cloud);
    if(source&&localRecords.some(row=>row.cloudSyncPending&&expenseSourceKey(row)===source&&expenseCloudId(row)!==syncId))throw new Error('同じ元記録の経費に未同期の変更があります。二重計上を避けるため確認してください。');
    const saved=localizeReceivedExpenseAnimal(normalizeCloudExpense(cloud,localId),undefined,calves,cattle,sales);
    if(!await commitExpense(context,undefined,saved))continue;
    localBySyncId.set(syncId, saved);
    localById.set(localId, saved);
    applied += 1;
  }

  return applied;
}

export function recordToInput(record: ExpenseRecord): ExpenseInput {
  return {
    expectedExpenseRevision:record.cloudUpdatedAt,expectedExpenseUpdatedAt:record.updatedAt,
    paymentDate: record.paymentDate || '',
    category: record.category || '',
    expenseCategoryMasterId: record.expenseCategoryMasterId,
    description: record.description || '',
    vendor: record.vendor || '',
    vendorMasterId: record.vendorMasterId,
    amount: record.amount || '',
    paymentMethod: record.paymentMethod ?? '',
    target: record.target || '',
    animalType: record.animalType,
    animalId: record.animalId,
    animalUid:record.animalUid,animalSyncId:record.animalSyncId,
    animalEarTag: record.animalEarTag,
    animalName: record.animalName,
    sourceType: record.sourceType,
    sourceId: record.sourceId,
    sourceDetail: record.sourceDetail,
    memo: record.memo || '',
  };
}

export async function getExpensesList(options: { requireCloudSync?: boolean; onPendingDeletion?: (records: ExpenseRecord[]) => void } = {}): Promise<ExpenseRecord[]> {
  return withExpenseSync(async (context) => {
    if (options.requireCloudSync && shouldUseCloudSync() && !getAuthToken()) {
      throw new Error('販売精算の確認にはログインが必要です。');
    }
    try {
      await pullExpenseChangesFromCloud(context);
    } catch (error) {
      if (options.requireCloudSync) throw error;
      console.warn('経費記録のクラウド取り込みをスキップしました。', error);
    }

    assertExpenseSyncContext(context);
    const records = await getAllRecords<ExpenseRecord>('expenses');
    assertExpenseSyncContext(context);
    if (options.onPendingDeletion) {
      const pending = context.cloudEnabled ? await pendingExpenseDeletions(context) : [];
      options.onPendingDeletion(pending.map(row => row.record));
    }
    const [calves,cattle]=await expenseAnimalRows();
    return records.filter(row=>!(row as SyncedExpenseRecord).deletedAt).map(row=>localizeExpenseAnimal(row,calves,cattle));
  });
}

/** Refresh and serialize an explicitly reviewed purchase action with ordinary
 * expense saves. The caller must not invoke another lock-taking expense API. */
export async function withFreshExpenseRecords<T>(
  expectedContext: ExpenseSyncContext,
  action: (records: ExpenseRecord[]) => Promise<T>,
): Promise<T> {
  return withExpenseSync(async (context) => {
    assertExpenseSyncContext(expectedContext);
    if (context.cloudEnabled && !context.token) {
      throw new Error('経費の登録状況を確認するため、ログインして通信できる状態で操作してください。');
    }
    await pullExpenseChangesFromCloud(context);
    assertExpenseSyncContext(expectedContext);
    const records = await getAllRecords<ExpenseRecord>('expenses');
    assertExpenseSyncContext(expectedContext);
    const result = await action(records);
    assertExpenseSyncContext(expectedContext);
    return result;
  });
}

export async function getAnimalExpenseTotals(
  animalType: ExpenseAnimalType,
  animalId: string,
  animalEarTag?: string,
): Promise<AnimalExpenseTotals> {
  const records = await getExpensesList();
  const [calves,cattle]=await expenseAnimalRows();
  const rows=animalType==='calf'?calves:cattle;
  const candidates=rows.filter(row=>String(row.id)===String(animalId));
  const animal=candidates.length===1?candidates[0]:undefined;
  const tag=animalEarTag||String((animal as {calfNumber?:string;earTag?:string}|undefined)?.calfNumber||(animal as {earTag?:string}|undefined)?.earTag||'');
  const linked=records.filter(record=>{
    const amount=Number(record.amount);
    // The same scope as the live production-cost reduction below.
    if (!Number.isFinite(amount) || amount <= 0 || record.category === '飼料費' ||
        record.settlementExpenseKind === 'created' ||
        (!record.settlementSaleId && /^販売精算\s+/.test(record.memo || ''))) return false;
    const result=expenseAnimalMatchForLedger(record,rows,animalType,String(animalId),tag);
    if(result==='uncertain')throw new Error('個体との紐付けを確認できない経費があります。生産費は要確認です。');
    return result==='match';
  });

  return linked.reduce<AnimalExpenseTotals>((totals, record) => {
    const amount = Number(record.amount);
    if (!Number.isFinite(amount) || amount <= 0 || record.category === '飼料費' ||
        record.settlementExpenseKind === 'created' ||
        (!record.settlementSaleId && /^販売精算\s+/.test(record.memo || ''))) return totals;

    totals.nonFeedTotal += amount;
    totals.includedExpenseIds!.push(record.syncRecordId || `expense:${record.id}`);
    totals.includedExpenseAmounts![record.syncRecordId || `expense:${record.id}`] = amount;
    if (record.category === '診療費' || record.category === '医薬品費') {
      totals.medical += amount;
    } else if (record.category === '種付け・繁殖費') {
      totals.breeding += amount;
    } else {
      totals.other += amount;
    }
    return totals;
  }, { medical: 0, breeding: 0, other: 0, nonFeedTotal: 0, includedExpenseIds: [], includedExpenseAmounts: Object.create(null) });
}

export async function getExpense(id: string): Promise<ExpenseRecord> {
  const record = await getRecordById<ExpenseRecord>('expenses', id);

  if (!record) {
    throw new Error('経費記録を取得できませんでした。');
  }

  const [calves,cattle]=await expenseAnimalRows();return localizeExpenseAnimal(record,calves,cattle);
}

export async function createExpense(
  input: ExpenseInput,
): Promise<ExpenseRecord> {
  return observeUsageSave(async () => {
  return withExpenseSync(context=>createExpenseInternal(input,context));
  });
}
async function createExpenseInternal(input:ExpenseInput,context:ExpenseSyncContext):Promise<ExpenseRecord>{
    const {expectedExpenseRevision:_rev,expectedExpenseUpdatedAt:_at,...fields}=input;
    const [calves,cattle]=await expenseAnimalRows();
    const bound=bindExpenseAnimal(fields,calves,cattle);
    const source=expenseSourceKey(bound);
    if(source&&(await getAllRecords<SyncedExpenseRecord>('expenses')).some(row=>!row.deletedAt&&expenseSourceKey(row)===source))throw new Error('同じ元記録の経費が登録済みです。');
    assertExpenseSyncContext(context);
    const now = new Date().toISOString();
    const id = createExpenseId();

    const saved = await saveRecord<SyncedExpenseRecord>('expenses', {
      id,
      ...bound,
      syncRecordId: `expense:${id}`,
      cloudSyncPending: context.cloudEnabled,
      expenseRetryOrigin: newExpenseRetryOrigin(context),
      createdAt: now,
      updatedAt: now,
    });

    assertExpenseSyncContext(context);
    await syncExpenseAfterLocalSave(saved, context);
    return await getRecordById<SyncedExpenseRecord>('expenses',saved.id)??saved;
}

export async function retryPendingExpenseSync(ids: string[]): Promise<number> {
  return withExpenseSync(async (context) => {
    if (!context.cloudEnabled || !context.token) return 0;
    let completed = 0;
    for (const id of new Set(ids)) {
      const record = await getRecordById<SyncedExpenseRecord>('expenses', id);
      if (!record?.cloudSyncPending || record.syncRecordId !== `expense:${id}`) continue;
      if (await hasPendingSupplyLinkedRecord('expenses', record.syncRecordId)) continue;
      await syncExpenseAfterLocalSave(record, context);
      const updated = await getRecordById<SyncedExpenseRecord>('expenses', id);
      if (updated && !updated.cloudSyncPending) completed += 1;
    }
    return completed;
  });
}

/** Resume initial uploads only; reads used by cost/settlement calculations never write to the cloud. */
export async function retryUnsentExpenses(): Promise<number> {
  if (!canRetryUnsentExpensesOnPage(window.location?.pathname || '') || navigator.onLine === false) return 0;
  const auth = expenseSyncContext();
  if (!auth.cloudEnabled || !auth.token || !auth.farmId || !auth.userId) return 0;
  const ownerId = expenseRetryOwner(auth.farmId);
  if (!ownerId) return 0;
  const context: ExpenseRetryContext = { ...auth, version: 1, farmId: auth.farmId, userId: auth.userId, ownerId };
  const key = `${context.farmId}:${context.userId}:${ownerId}`;
  const active = expenseRetries.get(key);
  if (active) { active.requestedAgain = true; return active.promise; }
  const retry = { promise: Promise.resolve(0), requestedAgain: false };
  const run = () => withExpenseSync(async () => {
    let attempted = false;
    let completed = 0;
    try {
      assertExpenseRetryContext(context);
      if ((await pendingExpenseDeletions(context)).length) return 0;
      const records = await getAllRecords<SyncedExpenseRecord>('expenses');
      assertExpenseRetryContext(context);
      const pending: SyncedExpenseRecord[] = [];
      for (const record of records) {
        if (isOwnedUnsentExpense(record, context) && await checkPendingExpense(record, context, undefined, context)) {
          pending.push(record);
        }
      }
      if (!pending.length) return 0;
      assertExpenseRetryContext(context);
      attempted = true;
      const cloudRecords = await requestExpenseSync<CloudExpenseRecord[]>('/api/expenses/record-sync', {
        headers: { Authorization: `Bearer ${context.token}` }, cache: 'no-store',
      });
      assertExpenseRetryContext(context);
      if (!Array.isArray(cloudRecords) || cloudRecords.some(row => !row || typeof row.id !== 'string' || !row.id)) {
        throw new Error('経費の取得結果を確認できませんでした。');
      }
      for (const record of pending) {
        assertExpenseRetryContext(context);
        if (!await checkPendingExpense(record, context, undefined, context)) continue;
        const matches = cloudRecords.filter(cloud => cloud.id === expenseCloudId(record));
        if (matches.length > 1) continue;
        let synced: CloudExpenseRecord | undefined = matches[0];
        if (synced && (synced.deletedAt || synced.settlementSaleId || !sameExpenseContent(record, synced))) continue;
        if (!synced) {
          try {
            // The server checks absence inside its farm write lock, including tombstones and source duplicates.
            assertExpenseRetryContext(context);
            synced = await syncExpenseRecordToCloud(record, context, true) ?? undefined;
          } catch {
            assertExpenseRetryContext(context);
            continue;
          }
        }
        assertExpenseRetryContext(context);
        if (synced && !synced.deletedAt && !synced.settlementSaleId && sameExpenseContent(record, synced) &&
            await checkPendingExpense(record, context, synced, context)) completed += 1;
      }
      return completed;
    } catch (error) {
      console.warn('未送信の経費を端末に保持し、同期確認を保留しました。', error);
      return completed;
    } finally {
      // One notification per attempted batch; the receiving list performs GET only.
      if (attempted) {
        try {
          assertExpenseRetryContext(context);
          window.dispatchEvent(new Event(EXPENSE_SYNC_STATUS_EVENT));
        } catch { /* A different account/page must not receive an old sync result. */ }
      }
    }
  }).catch(() => 0);
  retry.promise = (async () => {
    let completed = await run();
    // A reconnect while the old request is failing gets one fresh attempt, without polling.
    if (retry.requestedAgain) completed += await run();
    return completed;
  })();
  expenseRetries.set(key, retry);
  try { return await retry.promise; }
  finally { if (expenseRetries.get(key) === retry) expenseRetries.delete(key); }
}

/** Keep edits to an unsent inventory purchase expense and its retry together. */
async function savePendingSupplyExpense(record: SyncedExpenseRecord, context: ExpenseSyncContext, deleted = false): Promise<void> {
  assertExpenseSyncContext(context);
  const db = await openFarmProDatabase();
  assertExpenseSyncContext(context);
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(['expenses', 'metadata'], 'readwrite');
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error ?? new Error('在庫購入経費の変更を保存できませんでした。'));
    const expenses = tx.objectStore('expenses');
    if (deleted) expenses.delete(record.id);
    else expenses.put(record);
    queueSupplyLinkedRecord(tx, 'expenses', record,
      record.sourceSupplyMovementId ? [record.sourceSupplyMovementId] : [], deleted);
  });
  assertExpenseSyncContext(context);
  await syncSupplyInventorySafely();
  assertExpenseSyncContext(context);
}

export async function updateExpense(
  id: string,
  input: ExpenseInput,
): Promise<ExpenseRecord> {
  return observeUsageSave(async () => {
  return withExpenseSync(context=>updateExpenseInternal(id,input,context));
  });
}
async function updateExpenseInternal(id:string,input:ExpenseInput,context:ExpenseSyncContext):Promise<ExpenseRecord>{
    const existing = await getRecordById<SyncedExpenseRecord>('expenses', id);
    assertExpenseSyncContext(context);

    if (!existing) {
      throw new Error('経費記録を更新できませんでした。');
    }
    if (existing.settlementSaleId) {
      throw new Error('精算確定済みの経費は変更できません。販売精算の内容を確認してください。');
    }

    if(input.expectedExpenseRevision!==undefined&&input.expectedExpenseRevision!==existing.cloudUpdatedAt||input.expectedExpenseUpdatedAt!==undefined&&input.expectedExpenseUpdatedAt!==existing.updatedAt)throw new Error('経費が変更されています。画面を開き直してください。');
    const {expectedExpenseRevision:_rev,expectedExpenseUpdatedAt:_at,...fields}=input;
    const [calves,cattle]=await expenseAnimalRows();
    const bound=retainExpenseAnimal(existing,fields,calves,cattle);
    const next: SyncedExpenseRecord = {
      ...existing,
      ...bound,
      id,
      syncRecordId: existing.syncRecordId || `expense:${id}`,
      // A Free edit is not acknowledged by the retained cloud revision.
      cloudSyncPending: context.cloudEnabled || Boolean(existing.cloudUpdatedAt) || existing.cloudSyncPending === true,
      updatedAt: new Date().toISOString(),
    };
    const linkedPending = await hasPendingSupplyLinkedRecord('expenses', next.syncRecordId!);
    assertExpenseSyncContext(context);
    if (linkedPending || (existing.sourceSupplyMovementId && existing.cloudSyncPending)) {
      await savePendingSupplyExpense(next, context);
      const saved = await getRecordById<SyncedExpenseRecord>('expenses', id);
      assertExpenseSyncContext(context);
      return saved ?? next;
    }
    // A different device may have finalized this expense since the last pull.
    // Obtain server acceptance before changing a previously synced local record.
    if (context.cloudEnabled && (existing.cloudUpdatedAt ||
        (existing.syncRecordId && existing.cloudSyncPending !== true))) {
      const synced = await syncExpenseRecordToCloud(next, context);
      assertExpenseSyncContext(context);
      if (!synced) throw new Error('経費の登録状況を確認するため、ログインして通信できる状態で保存してください。');
      const { expenseRetryOrigin: _origin, ...acknowledged } = next;
      if(synced.id!==expenseCloudId(next)||!synced.cloudUpdatedAt||!sameExpenseContent(next,synced))throw new Error('経費の保存結果を確認できません。');
      const saved={...acknowledged,syncRecordId:synced.id,cloudUpdatedAt:synced.cloudUpdatedAt,cloudSyncPending:false};
      if(!await commitExpense(context,existing,saved))throw new Error('端末の経費が変更されています。');
      return saved;
    }
    next.expenseRetryOrigin = newExpenseRetryOrigin(context);
    if(!await commitExpense(context,existing,next))throw new Error('端末の経費が変更されています。');
    const saved=next;

    assertExpenseSyncContext(context);
    await syncExpenseAfterLocalSave(saved, context);
    return await getRecordById<SyncedExpenseRecord>('expenses',saved.id)??saved;
}

export async function upsertExpenseBySource(
  input: SourceLinkedExpenseInput,
): Promise<ExpenseRecord> {
  return withExpenseSync(async context=>{
    const sourceId=input.sourceId.trim();
    if(!sourceId)throw new Error('元記録IDがないため経費を登録できませんでした。');
    const normalized={...input,sourceId,sourceDetail:input.sourceDetail?.trim()||undefined};
    if(context.cloudEnabled&&context.token&&navigator.onLine!==false){
      try{await pullExpenseChangesFromCloud(context);}catch(error){
        assertExpenseSyncContext(context);
        if(!(error instanceof TypeError)&&!(error instanceof Error&&error.name==='AbortError'))throw error;
        // Offline initial writes remain pending; create-only server delivery cannot overwrite another device.
      }
    }
    const rows=await getAllRecords<SyncedExpenseRecord>('expenses');
    const matches=rows.filter(row=>!row.deletedAt&&expenseSourceKey(row)===expenseSourceKey(normalized));
    if(matches.length>1)throw new Error('同じ元記録の経費が複数あります。既存記録を確認してください。');
    if(matches.length===1){
      const old=matches[0];
      if(old.settlementSaleId)throw new Error('精算済み経費は変更できません。');
      if(old.sourceDetail==='pregnancy-check'||old.sourceDetail?.startsWith('pregnancy-check:'))return old; // the expense ledger owns later diagnosis amount edits
      // Never add a shared animal ID to an existing historical expense without reviewed migration.
      const update=hasExpenseAnimalLink(old)?{...normalized,animalType:old.animalType,animalUid:old.animalUid,animalSyncId:old.animalSyncId,animalEarTag:old.animalEarTag,animalName:old.animalName,animalId:old.animalId}:{...normalized,animalUid:undefined,animalSyncId:undefined};
      return updateExpenseInternal(old.id,update,context);
    }
    return createExpenseInternal(normalized,context);
  });
}

export async function deleteExpenseBySource(
  sourceType: ExpenseSourceType,
  sourceId: string,
  category: string,
  sourceDetail?: string,
): Promise<void> {
  return withExpenseSync(async context=>{
    const normalizedSourceId=sourceId.trim();
    if(!normalizedSourceId)return;
    if(context.cloudEnabled&&context.token&&navigator.onLine!==false){
      try{await pullExpenseChangesFromCloud(context);}catch(error){
        assertExpenseSyncContext(context);
        if(!(error instanceof TypeError)&&!(error instanceof Error&&error.name==='AbortError'))throw error;
      }
    }
    const records=await getAllRecords<SyncedExpenseRecord>('expenses');
    const matches=records.filter(row=>!row.deletedAt&&row.sourceType===sourceType&&row.sourceId===normalizedSourceId&&row.category===category&&(row.sourceDetail?.trim()||'')===(sourceDetail?.trim()||''));
    if(matches.length>1)throw new Error('同じ元記録の経費が複数あります。自動削除せず確認してください。');
    if(matches.length===1)await deleteExpenseInternal(matches[0].id,context);
  });
}
export async function deleteExpense(id:string,options:{confirmPendingCloudDeletion?:boolean}={}):Promise<void>{return withExpenseSync(context=>deleteExpenseInternal(id,context,options.confirmPendingCloudDeletion===true));}
async function deleteExpenseInternal(id:string,context:ExpenseSyncContext,confirmPendingCloudDeletion=false):Promise<void>{
    const existing = await getRecordById<SyncedExpenseRecord>('expenses', id);
    assertExpenseSyncContext(context);
    const receipts = (await pendingExpenseDeletions(context)).filter(row => row.record?.id === id);
    if (receipts.length) {
      if (existing || receipts.length !== 1) throw new Error('端末の経費削除記録が重複しています。削除を保留しました。');
      if (context.cloudEnabled) {
        if (!confirmPendingCloudDeletion) throw new Error('クラウド側の削除を明示的に確認してください。');
        await confirmFreeExpenseDeletion(receipts[0], context);
      }
      return;
    }
    if (!existing) return;
    if (existing?.settlementSaleId) {
      throw new Error('精算確定済みの経費は削除できません。販売精算の内容を確認してください。');
    }
    if (existing.cloudUpdatedAt && !context.cloudEnabled) {
      // A reviewed purchase expense is linked to stock on both devices. Keep the
      // existing record until its linked deletion can be confirmed while syncing.
      if (existing.sourceType === 'feed-purchase') {
        throw new Error('クラウドに保存済みの飼料購入経費です。同期を利用できるプランで登録状況を確認してから削除してください。');
      }
      await recordFreeExpenseDeletion(existing, context);
      return;
    }
    const syncRecordId = existing?.syncRecordId || `expense:${id}`;
    if (existing && (await hasPendingSupplyLinkedRecord('expenses', syncRecordId) ||
        (existing.sourceSupplyMovementId && existing.cloudSyncPending))) {
      await savePendingSupplyExpense(existing, context, true);
      return;
    }
    // A timed-out initial PUT may already exist remotely. Confirm its tombstone before local removal.
    await syncExpenseDeletionToCloud(existing, context);
    assertExpenseSyncContext(context);
    if(!await expenseUnchanged(existing,context))throw new Error('端末の経費が変更されています。');
    await removeLocalExpense(existing, context);
}

async function expenseAnimalRows(){return Promise.all([getAllRecords('calves'),getAllRecords('cattle')]);}
async function expenseUnchanged(expected:SyncedExpenseRecord,context:ExpenseSyncContext){
 assertExpenseSyncContext(context);const current=await getRecordById<SyncedExpenseRecord>('expenses',expected.id);assertExpenseSyncContext(context);
 return sameAnimalSyncRecord(current,expected);
}
async function commitExpense(context:ExpenseSyncContext,expected:SyncedExpenseRecord|undefined,next:SyncedExpenseRecord):Promise<boolean>{
 assertExpenseSyncContext(context);const db=await openFarmProDatabase();assertExpenseSyncContext(context);
 return new Promise((resolve,reject)=>{
  const tx=db.transaction(['expenses','metadata'],'readwrite'),store=tx.objectStore('expenses');
  const read=store.get(next.id),queue=tx.objectStore('metadata').get(supplyExpenseQueueId(next)),receipt=tx.objectStore('metadata').get(freeExpenseDeletionId(next));let changed=false;
  const commit=()=>{if(read.readyState!=='done'||queue.readyState!=='done'||receipt.readyState!=='done')return;
    try{assertExpenseSyncContext(context);if(queue.result||receipt.result||!sameAnimalSyncRecord(read.result,expected))return;
      store.put(next);changed=true;
    }catch{tx.abort();}
  };
  read.onsuccess=commit;queue.onsuccess=commit;receipt.onsuccess=commit;
  tx.oncomplete=()=>{try{assertExpenseSyncContext(context);resolve(changed);}catch(error){reject(error);}};
  tx.onabort=()=>reject(tx.error||new Error('経費の保存を中止しました。'));
 });
}
