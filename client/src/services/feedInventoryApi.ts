import { validStocktakeIndividualAllocation } from './stocktakeIndividualValidation';
import {observeUsageSave} from './usageAnalyticsTracking';
import { FeedCostUnconfirmedError, sumPortableFeedCosts, type FeedIdentityAnimal } from './feedAllocationIdentity';
﻿import {
  deleteRecord,
  getAllRecords,
  getRecordById,
  saveRecord,
  saveRecordPreservingTimestamps,
} from '../storage/repository';
import { openFarmProDatabase } from '../storage/db';
import { getCurrentFarmProPlanId } from '../plans/current-plan';
import { getFarmProPlan } from '../plans/policy';
import type { FarmTaxRate } from '../types/settings';
import { getAuthToken, getStoredAuthUser } from './authClient';
import { linkedFeedingEnabled, isManagedLinkedFeeding, linkedFeedingOwner, assertLinkedFeedingOwner, receiveLinkedFeedings, isLinkedFreeDelete, allocateLinkedFeeding, repriceLinkedFeeding } from './linkedFeedingCommit';
import {
  allocateByWeight,
  calculateMovingAverageCost,
  feedCostQuantity,
  feedInventoryUncertainNames,
  planFeedValuationRecovery,
  planAutomaticFeedValuationRecovery,
  type FeedCostingSnapshot,
} from './feedCostAllocation';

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

export type FeedInventorySourceType =
  | 'purchased'
  | 'homegrown';

export type FeedInventoryRecord = {
  id: string;
  transactionDate: string;
  feedName: string;
  transactionType: string;
  quantity: string;
  unit: string;
  bagWeightKg: string;
  totalWeightKg: string;
  unitPrice: string;
  totalPrice: string;
  supplier: string;
  sourceType?: FeedInventorySourceType;
  taxRate?: FarmTaxRate;
  taxExcludedPrice?: string;
  taxAmount?: string;
  memo: string;
  costing?: FeedCostingSnapshot;
  createdAt: string;
  updatedAt: string;
};

type SyncedFeedInventoryRecord = FeedInventoryRecord & {
  syncRecordId?: string;
  cloudUpdatedAt?: string;
  cloudSyncPending?: boolean;
  deletedAt?: string;
  pairOperation?: string;
  pairFeedingId?: string;
};

type CloudFeedInventoryRecord = Omit<Partial<SyncedFeedInventoryRecord>, 'id'> & {
  id: string;
  cloudUpdatedAt?: string;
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
  bagWeightKg: '',
  totalWeightKg: '',
  unitPrice: '',
  totalPrice: '',
  supplier: '',
  sourceType: 'purchased',
  taxExcludedPrice: '',
  taxAmount: '',
  memo: '',
};

function normalizeTaxRate(value: unknown): FarmTaxRate | undefined {
  return value === '10' || value === '8' || value === '0' ? value : undefined;
}

function shouldUseCloudSync() {
  return getFarmProPlan(getCurrentFarmProPlanId()).multiDeviceSync;
}

function createLocalRecordId() {
  if (typeof globalThis.crypto?.randomUUID === 'function') {
    return globalThis.crypto.randomUUID();
  }

  if (typeof globalThis.crypto?.getRandomValues === 'function') {
    const bytes = new Uint8Array(16);
    globalThis.crypto.getRandomValues(bytes);
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    const hex = Array.from(bytes, (value) => value.toString(16).padStart(2, '0')).join('');
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
  }

  return `feed-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

function parseTimestamp(value?: string) {
  if (!value) return Number.NaN;
  return Date.parse(value);
}

function cloudRecordIsNewer(
  cloud: CloudFeedInventoryRecord,
  local: SyncedFeedInventoryRecord,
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
    return body.message || `飼料在庫記録のクラウド同期に失敗しました（${response.status}）`;
  } catch {
    return `飼料在庫記録のクラウド同期に失敗しました（${response.status}）`;
  }
}

async function syncFeedInventoryRecordToCloud(
  record: SyncedFeedInventoryRecord,
): Promise<CloudFeedInventoryRecord | null> {
  if (isManagedLinkedFeeding(record) || !shouldUseCloudSync()) return null;

  const token = getAuthToken();
  if (!token) return null;

  const syncRecordId = record.syncRecordId || `feed-inventory:${record.id}`;
  const response = await fetch(
    `/api/feed-inventory/record-sync/${encodeURIComponent(syncRecordId)}`,
    {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
        ...(record.id.startsWith('qr-') && !record.cloudUpdatedAt ? {'If-None-Match':'*'} : {}),
      },
      body: JSON.stringify({ ...record, id: syncRecordId, syncRecordId }),
    },
  );

  if (!response.ok) throw new Error(await readSyncError(response));
  return response.json() as Promise<CloudFeedInventoryRecord>;
}

async function syncFeedInventoryDeletionToCloud(syncRecordId: string) {
  if (!shouldUseCloudSync()) return;

  const token = getAuthToken();
  if (!token) return;

  const response = await fetch(
    `/api/feed-inventory/record-sync/${encodeURIComponent(syncRecordId)}`,
    {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${token}` },
    },
  );

  if (!response.ok) throw new Error(await readSyncError(response));
}

async function syncFeedInventoryAfterLocalSave(record: SyncedFeedInventoryRecord, requireOwner?: () => void) {
  try {
    requireOwner?.();
    const synced = await syncFeedInventoryRecordToCloud(record);
    requireOwner?.();
    if (!synced?.cloudUpdatedAt) return;

    await saveRecordPreservingTimestamps<SyncedFeedInventoryRecord>(
      'feedInventory',
      {
        ...record,
        syncRecordId:
          synced.id || record.syncRecordId || `feed-inventory:${record.id}`,
        cloudUpdatedAt: synced.cloudUpdatedAt,
        cloudSyncPending: false,
      },
    );
  } catch (error) {
    console.warn(
      '飼料在庫記録は端末内に保存しましたが、クラウド同期に失敗しました。',
      error,
    );
  }
}


export async function syncLinkedFeedInventoryRecord(id: string): Promise<void> {
  const record = await getRecordById<SyncedFeedInventoryRecord>('feedInventory', id);
  if (!record || isManagedLinkedFeeding(record)) return;
  await syncFeedInventoryAfterLocalSave(record);
}

export async function syncLinkedFeedInventoryDeletion(syncRecordId: string): Promise<void> {
  try {
    await syncFeedInventoryDeletionToCloud(syncRecordId);
  } catch (error) {
    console.warn(
      '飼料給与に連動した在庫出庫は端末内から削除しましたが、クラウド削除同期に失敗しました。',
      error,
    );
  }
}

function localIdFromSyncId(syncId: string) {
  return syncId.startsWith('feed-inventory:')
    ? syncId.slice('feed-inventory:'.length)
    : syncId;
}

function normalizeCloudFeedInventory(
  record: CloudFeedInventoryRecord,
  localId: string,
): SyncedFeedInventoryRecord {
  return {
    id: localId,
    transactionDate: String(record.transactionDate || ''),
    feedName: String(record.feedName || ''),
    transactionType: String(record.transactionType || '入庫'),
    quantity: String(record.quantity || ''),
    unit: String(record.unit || 'kg'),
    bagWeightKg: String(record.bagWeightKg || ''),
    totalWeightKg: String(record.totalWeightKg || ''),
    unitPrice: String(record.unitPrice || ''),
    totalPrice: String(record.totalPrice || ''),
    supplier: String(record.supplier || ''),
    sourceType: record.sourceType === 'homegrown' ? 'homegrown' : 'purchased',
    taxRate: normalizeTaxRate(record.taxRate),
    taxExcludedPrice: String(record.taxExcludedPrice || ''),
    taxAmount: String(record.taxAmount || ''),
    memo: String(record.memo || ''),
    costing: record.costing,
    createdAt: String(record.createdAt || ''),
    updatedAt: String(record.updatedAt || ''),
    syncRecordId: String(record.id),
    cloudUpdatedAt: record.cloudUpdatedAt,
    cloudSyncPending: false,
  };
}

// Legacy list responses could carry the read time in place of the stored
// record revision. Only repair a confirmed, identical movement's metadata.
// Canonicalize nested costing object keys without changing array order.
function canonicalFeedBusinessValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalFeedBusinessValue);
  if (value !== null && typeof value === 'object') {
    const object = value as Record<string, unknown>;
    return Object.fromEntries(Object.keys(object).sort().map(key =>
      [key, canonicalFeedBusinessValue(object[key])]));
  }
  return value;
}

function canRepairFeedRevision(cloud: CloudFeedInventoryRecord, local: SyncedFeedInventoryRecord) {
  if (local.cloudSyncPending !== false || local.deletedAt || cloud.deletedAt ||
      local.pairOperation || cloud.pairOperation || local.pairFeedingId || cloud.pairFeedingId ||
      !local.syncRecordId || local.syncRecordId !== cloud.id.trim()) return false;
  const cloudTime = parseTimestamp(cloud.cloudUpdatedAt);
  const localTime = parseTimestamp(local.cloudUpdatedAt);
  if (!Number.isFinite(cloudTime) || !Number.isFinite(localTime) || cloudTime >= localTime ||
      !Number.isFinite(parseTimestamp(local.createdAt)) || !Number.isFinite(parseTimestamp(local.updatedAt))) return false;
  const business = (record: CloudFeedInventoryRecord) => {
    const { id, syncRecordId, cloudUpdatedAt, cloudSyncPending, ...fields } =
      normalizeCloudFeedInventory(record, local.id);
    return JSON.stringify(canonicalFeedBusinessValue(fields));
  };
  return business(local) === business(cloud);
}

async function pullFeedInventoryChangesFromCloud() {
  if (!shouldUseCloudSync()) return 0;

  const token = getAuthToken();
  if (!token) return 0;
  const user = getStoredAuthUser();
  const assertOwner = () => {
    const current = getStoredAuthUser();
    if (!user?.farmId || !user.id || current?.farmId !== user.farmId ||
        current.id !== user.id || getAuthToken() !== token || !shouldUseCloudSync()) {
      throw new Error('農場・ログイン情報が変わったため、飼料在庫の取り込みを中止しました。');
    }
  };
  assertOwner();
  if (linkedFeedingEnabled()) await receiveLinkedFeedings(linkedFeedingOwner());
  assertOwner();

  const response = await fetch('/api/feed-inventory/record-sync', {
    headers: { Authorization: `Bearer ${token}` },
    cache: 'no-store',
  });
  assertOwner();
  if (!response.ok) throw new Error(await readSyncError(response));

  const cloudRecords = await response.json() as CloudFeedInventoryRecord[];
  assertOwner();
  if (!Array.isArray(cloudRecords)) throw new Error('飼料在庫の同期データを確認できません。');
  if (!linkedFeedingEnabled() && cloudRecords.some(isManagedLinkedFeeding)) await receiveLinkedFeedings(linkedFeedingOwner());
  assertOwner();
  const remoteIds = new Set<string>();
  for (const row of cloudRecords) {
    if (!row || typeof row.id !== 'string' || !row.id.trim() || remoteIds.has(row.id.trim())) {
      throw new Error('飼料在庫の同期IDが重複または不正です。');
    }
    remoteIds.add(row.id.trim());
  }

  // Read the current rows and apply the received changes in the same
  // transaction. A concurrent save must not be overwritten by a stale GET.
  const database = await openFarmProDatabase();
  assertOwner();
  return new Promise<number>((resolve, reject) => {
    const transaction = database.transaction(['feedInventory','metadata'], 'readwrite');
    const store = transaction.objectStore('feedInventory');
    const request = store.getAll() as IDBRequest<SyncedFeedInventoryRecord[]>;
    const meta=transaction.objectStore('metadata').getAll();
    let completed=0;
    let applied = 0;
    let failure: unknown;
    transaction.oncomplete = () => {
      try { assertOwner(); resolve(applied); }
      catch (error) { reject(error); }
    };
    transaction.onabort = () => reject(failure ?? transaction.error ?? new Error('飼料在庫の取り込みを中止しました。'));
    transaction.onerror = () => { failure ??= transaction.error; };

    const receive = () => {
      try {
        if(++completed!==2)return;
        assertOwner();
        const protectedIds=new Set(meta.result.filter(isLinkedFreeDelete).map(row=>row.inventorySyncId));
        const localBySyncId = new Map<string, SyncedFeedInventoryRecord>();
        const occupied = new Set(request.result.map(row => String(row.id)));
        for (const row of request.result) {
          const syncId = row.syncRecordId || `feed-inventory:${row.id}`;
          if (localBySyncId.has(syncId) && remoteIds.has(syncId)) {
            throw new Error('端末内の飼料在庫の同期IDが重複しています。');
          }
          localBySyncId.set(syncId, row);
        }

        for (const cloud of cloudRecords) {
          if (protectedIds.has(cloud.id) || isManagedLinkedFeeding(cloud)) continue;
          const syncId = cloud.id.trim();
          const local = localBySyncId.get(syncId);
          if (isManagedLinkedFeeding(local)) continue;
          if (local?.cloudSyncPending) continue;
          if (local && !cloudRecordIsNewer(cloud, local)) {
            if (canRepairFeedRevision(cloud, local)) {
              store.put({ ...local, cloudUpdatedAt: cloud.cloudUpdatedAt });
              applied += 1;
            }
            continue;
          }
          if (cloud.deletedAt) {
            if (local) { store.delete(local.id); applied += 1; }
            continue;
          }
          let localId = local?.id || localIdFromSyncId(syncId);
          if (!localId) throw new Error('飼料在庫の同期IDが不正です。');
          // A cloud ID and another record's local ID can collide after a
          // restore. Do not replace the unrelated row; reserve a fresh key.
          if (!local && occupied.has(localId)) {
            const base = `received:${syncId}`;
            localId = base;
            for (let suffix = 1; occupied.has(localId); suffix++) localId = `${base}:${suffix}`;
          }
          store.put(normalizeCloudFeedInventory({ ...cloud, id: syncId }, localId));
          occupied.add(localId);
          applied += 1;
        }
      } catch (error) {
        failure = error;
        transaction.abort();
      }
    };
    request.onsuccess=receive;meta.onsuccess=receive;
  });
}

function normalizeLegacyManualCosting(costing?: FeedCostingSnapshot) {
  if (
    !costing ||
    costing.valuationIssue ||
    costing.allocationMethod !== 'manual' ||
    costing.targetType !== 'calfGroup' ||
    costing.allocations.length === 0
  ) {
    return costing;
  }

  const totalWeight = costing.allocations.reduce(
    (sum, item) => sum + Math.max(0, Number(item.weight) || 0),
    0,
  );
  if (totalWeight <= 0) return costing;

  return {
    ...costing,
    allocationMethod: 'calfAgeWeighted' as const,
    allocations: allocateByWeight(
      costing.allocations.map((item) => ({ ...item, weight: Math.max(0, Number(item.weight) || 0) })),
      costing.usedQuantity,
      costing.usedCost,
    ),
    calculatedAt: new Date().toISOString(),
  };
}

async function normalizeLegacyManualCostingRecords() {
  const records = await getAllRecords<SyncedFeedInventoryRecord>('feedInventory');
  const normalized: SyncedFeedInventoryRecord[] = [];
  const uncertain = feedInventoryUncertainNames(records);

  for (const record of records) {
    if (uncertain.has(String(record.feedName || '').trim())) { normalized.push(record); continue; }
    // A paid read must not turn an unconfirmed Free edit into an upload.
    if ((isManagedLinkedFeeding(record)) || (shouldUseCloudSync() && record.cloudSyncPending === true)) {
      normalized.push(record);
      continue;
    }
    const costing = normalizeLegacyManualCosting(record.costing);
    if (costing === record.costing) {
      normalized.push(record);
      continue;
    }

    const saved = await saveRecord<SyncedFeedInventoryRecord>('feedInventory', {
      ...record,
      costing,
      syncRecordId: record.syncRecordId || `feed-inventory:${record.id}`,
      cloudSyncPending: shouldUseCloudSync() || Boolean(record.cloudUpdatedAt) || record.cloudSyncPending === true,
      updatedAt: new Date().toISOString(),
    });
    await syncFeedInventoryAfterLocalSave(saved);
    normalized.push(saved);
  }

  return normalized;
}

function compareFeedRows(a: FeedInventoryRecord, b: FeedInventoryRecord) {
  const dateCompare = String(a.transactionDate || '').localeCompare(String(b.transactionDate || ''));
  if (dateCompare !== 0) return dateCompare;
  return String(a.createdAt || '').localeCompare(String(b.createdAt || ''));
}

function recalculateCostingToAverage(costing: FeedCostingSnapshot, averageUnitCost: number) {
  const usedCost = costing.usedQuantity * averageUnitCost;
  return {
    ...costing,
    averageUnitCost,
    usedCost,
    allocations: costing.allocations.map((item) => ({
      ...item,
      allocatedCost: item.allocatedQuantity * averageUnitCost,
    })),
    actualIntake: costing.actualIntake
      ? {
          ...costing.actualIntake,
          averageUnitCost,
          totalCost: costing.actualIntake.totalQuantity * averageUnitCost,
          items: costing.actualIntake.items.map((item) => ({
            ...item,
            actualCost: item.actualQuantity * averageUnitCost,
          })),
        }
      : undefined,
    calculatedAt: new Date().toISOString(),
  };
}

async function reconcileTaxAdjustedOutboundCosts(records: SyncedFeedInventoryRecord[], onIncomplete?:(message:string)=>void) {
  const hasTaxExcludedPurchase = new Set(
    records
      .filter((row) => row.transactionType === '入庫' && Number(row.taxExcludedPrice || 0) > 0)
      .map((row) => row.feedName.trim()),
  );
  if (hasTaxExcludedPurchase.size === 0 && !records.some(row=>isManagedLinkedFeeding(row))) return records;

  const protect = linkedFeedingEnabled() || records.some(isManagedLinkedFeeding);
  const ordered = [...records].sort((a,b)=>compareFeedRows(a,b) ||
    (protect?String(a.syncRecordId||'feed-inventory:'+a.id).localeCompare(String(b.syncRecordId||'feed-inventory:'+b.id)):0));
  const working: SyncedFeedInventoryRecord[] = [];
  const changed = new Map<string, SyncedFeedInventoryRecord>();
  const blocked = new Set<string>();
  const uncertain = feedInventoryUncertainNames(records);
  const block=(name:string)=>{blocked.add(name);};

  for (const record of ordered) {
    const name=record.feedName.trim();
    if(uncertain.has(name)){working.push(record);continue;}
    if(protect&&blocked.has(name)){working.push(record);continue;}
    if(protect&&shouldUseCloudSync()&&record.cloudSyncPending){block(name);working.push(record);continue;}
    if (
      (isManagedLinkedFeeding(record) && !shouldUseCloudSync()) ||
      (shouldUseCloudSync() && record.cloudSyncPending === true) ||
      record.transactionType !== '出庫' ||
      !record.costing ||
      (!hasTaxExcludedPurchase.has(record.feedName.trim()) && !(isManagedLinkedFeeding(record)))
    ) {
      working.push(record);
      continue;
    }

    const normalizedUsage = feedCostQuantity(record);
    if (normalizedUsage.quantity <= 0) {
      working.push(record);
      continue;
    }

    const movingAverage = calculateMovingAverageCost(
      working,
      record.feedName,
      normalizedUsage.costUnit,
      record.transactionDate,
    );
    if (movingAverage.averageUnitCost <= 0) {
      if(isManagedLinkedFeeding(record)&&shouldUseCloudSync())block(name);
      working.push(record);
      continue;
    }

    const expectedUsedCost = record.costing.usedQuantity * movingAverage.averageUnitCost;
    const managed=isManagedLinkedFeeding(record);
    const alreadyCorrect =
      Math.abs(Number(record.costing.averageUnitCost || 0) - movingAverage.averageUnitCost) < (managed?0.000001:0.005) &&
      Math.abs(Number(record.costing.usedCost || 0) - expectedUsedCost) < (managed?0.000001:0.5);

    if (alreadyCorrect) {
      working.push(record);
      continue;
    }

    const costing = recalculateCostingToAverage(record.costing, movingAverage.averageUnitCost);
    if(isManagedLinkedFeeding(record)){
      // A local-only or pending stock change cannot authorize a derived cloud mutation.
      if(working.some(row=>row.feedName.trim()===record.feedName.trim() && (row.cloudSyncPending || !row.cloudUpdatedAt))){
        block(name);working.push(record);continue;
      }
      try{
        const saved=await repriceLinkedFeeding(linkedFeedingOwner(),record,costing) as SyncedFeedInventoryRecord;
        changed.set(saved.id,saved);working.push(saved);
      }catch(error){console.warn('給与連動原価の再計算を確認できませんでした。',error);block(name);working.push(record);}
      continue;
    }
    const saved = await saveRecord<SyncedFeedInventoryRecord>('feedInventory', {
      ...record,
      unitPrice: String(movingAverage.averageUnitCost),
      totalPrice: String(costing.usedCost),
      costing,
      syncRecordId: record.syncRecordId || `feed-inventory:${record.id}`,
      cloudSyncPending: shouldUseCloudSync() || Boolean(record.cloudUpdatedAt) || record.cloudSyncPending === true,
      updatedAt: new Date().toISOString(),
    });
    await syncFeedInventoryAfterLocalSave(saved);
    changed.set(saved.id, saved);
    working.push(saved);
  }

  if(blocked.size)onIncomplete?.('飼料の原価再計算が確認待ちです。同期状況を確認してから再表示してください。');
  return records.map((record) => changed.get(record.id) || record);
}

export function recordToInput(
  record: FeedInventoryRecord,
): FeedInventoryInput {
  return {
    transactionDate: record.transactionDate || '',
    feedName: record.feedName || '',
    transactionType: record.transactionType || '入庫',
    quantity: record.quantity || '',
    unit: record.unit || 'kg',
    bagWeightKg: record.bagWeightKg || '',
    totalWeightKg: record.totalWeightKg || '',
    unitPrice: record.unitPrice || '',
    totalPrice: record.totalPrice || '',
    supplier: record.supplier || '',
    sourceType: record.sourceType === 'homegrown' ? 'homegrown' : 'purchased',
    taxRate: normalizeTaxRate(record.taxRate),
    taxExcludedPrice: record.taxExcludedPrice || '',
    taxAmount: record.taxAmount || '',
    memo: record.memo || '',
    costing: record.costing,
  };
}

export async function getFeedInventoryList(onReceiveError?: (message: string) => void): Promise<
  FeedInventoryRecord[]
> {
  try {
    await pullFeedInventoryChangesFromCloud();
  } catch (error) {
    console.warn('飼料在庫記録のクラウド取り込みをスキップしました。', error);
    onReceiveError?.('飼料在庫の同期を確認できませんでした。端末の記録を表示しています。');
    // Do not automatically recalculate and upload costs from an incomplete
    // cloud read. Preserve local records until the next successful receipt.
    return getAllRecords<SyncedFeedInventoryRecord>('feedInventory');
  }

  if((await getAllRecords('metadata')).some(isLinkedFreeDelete)){
    onReceiveError?.('Free期間に削除した給与の確認が必要です。飼料給与一覧で確認するまで、連動原価の再計算を保留します。');
    return getAllRecords<SyncedFeedInventoryRecord>('feedInventory');
  }
  const normalized = await normalizeLegacyManualCostingRecords();
  return reconcileTaxAdjustedOutboundCosts(normalized,onReceiveError);
}

export async function getAnimalFeedCostTotal(
  animalType: 'calf' | 'cattle',
  animalId: string,
  expectedEarTag = '',
): Promise<number> {
  const targetId = String(animalId || '').trim();
  if (!targetId) return 0;

  let incomplete='';
  const records = await getFeedInventoryList(message=>{incomplete=message;});
  if((linkedFeedingEnabled()||records.some(isManagedLinkedFeeding))&&incomplete)throw new Error(incomplete);
  // Keep the original device-only Free calculation unchanged. Records with
  // cloud history remain protected even after a downgrade to Free.
  const portable = shouldUseCloudSync() || records.some(row => {
    const synced = row as SyncedFeedInventoryRecord;
    return Boolean(synced.cloudUpdatedAt || synced.cloudSyncPending);
  });
  // Also detect stale concurrent snapshots after receipt, without rewriting
  // any historical cost. Hold the affected feed's aggregate conservatively.
  const uncertain = feedInventoryUncertainNames(records);
  const costRecords = records.filter(record => !(record as SyncedFeedInventoryRecord).deletedAt).map(record =>
    record.transactionType === '出庫' && record.costing && uncertain.has(String(record.feedName || '').trim())
      ? { ...record, costing: { ...record.costing, valuationIssue: record.costing.valuationIssue ?? 'cost-balance' as const } }
      : record);
  if (portable) {
    const animals = await getAllRecords<FeedIdentityAnimal>(animalType === 'calf' ? 'calves' : 'cattle');
    return sumPortableFeedCosts(costRecords, animals, animalType, targetId, expectedEarTag);
  }
  return costRecords.reduce((total, record) => {
    if (record.transactionType !== '出庫' || !record.costing) return total;

    const allocatedCost = record.costing.allocations.reduce((sum, item) => {
      if (
        item.animalType !== animalType ||
        String(item.animalId || '').trim() !== targetId
      ) {
        return sum;
      }

      if (record.costing?.valuationIssue) throw new FeedCostUnconfirmedError();
      const cost = Number(item.allocatedCost);
      return sum + (Number.isFinite(cost) ? cost : 0);
    }, 0);

    return total + allocatedCost;
  }, 0);
}

export async function getFeedInventory(
  id: string,
): Promise<FeedInventoryRecord> {
  const record = await getRecordById<SyncedFeedInventoryRecord>(
    'feedInventory',
    id,
  );

  if (!record) {
    throw new Error('飼料在庫記録を取得できませんでした。');
  }

  if ((isManagedLinkedFeeding(record)) || (shouldUseCloudSync() && record.cloudSyncPending === true)) return record;
  // An incomplete valuation is not permission to rewrite historical allocations.
  if (feedInventoryUncertainNames(await getAllRecords<SyncedFeedInventoryRecord>('feedInventory')).has(String(record.feedName || '').trim())) return record;
  const costing = normalizeLegacyManualCosting(record.costing);
  if (costing === record.costing) return record;

  const saved = await saveRecord<SyncedFeedInventoryRecord>('feedInventory', {
    ...record,
    costing,
    syncRecordId: record.syncRecordId || `feed-inventory:${record.id}`,
    cloudSyncPending: shouldUseCloudSync() || Boolean(record.cloudUpdatedAt) || record.cloudSyncPending === true,
    updatedAt: new Date().toISOString(),
  });
  await syncFeedInventoryAfterLocalSave(saved);
  return saved;
}

export async function createFeedInventory(
  input: FeedInventoryInput,
  expectedOwner?: { farmId: string; userId: string },
  operationId?: string,
): Promise<FeedInventoryRecord> {
  return observeUsageSave(async () => {
  let requireOwner: (() => void) | undefined;
  if (expectedOwner) {
    const { farmId, userId } = expectedOwner;
    const token = getAuthToken();
    requireOwner = () => {
      const current = getStoredAuthUser();
      if (!farmId || current?.farmId !== farmId || (current?.id || '') !== userId || getAuthToken() !== token) {
        throw new Error('ログイン中の農場または利用者が変わりました。画面を開き直してください。');
      }
    };
    requireOwner();
  }
  // QR retries retain their existing idempotent path; this covers new ordinary receipts.
  const automatic = operationId ? undefined : await prepareAutomaticReceiptRecovery(undefined,input);
  const assertOwner = () => { requireOwner?.(); automatic?.requireOwner(); };
  assertOwner();
  const now = new Date().toISOString();
  const id = operationId ? 'qr-' + operationId : createLocalRecordId();
  const initial: SyncedFeedInventoryRecord = {
    id, ...input, ...(input.transactionType === '出庫' && input.costing?.valuationIssue ? { unitPrice: '', totalPrice: '' } : {}), syncRecordId: `feed-inventory:${id}`,
    cloudSyncPending: shouldUseCloudSync(), createdAt:now, updatedAt:now,
  };
  let saved: SyncedFeedInventoryRecord;
  if (operationId) {
    if (!expectedOwner || !/^[a-f0-9]{32}$/.test(operationId)) throw new Error('QR登録情報が不正です。');
    const database=await openFarmProDatabase();
    assertOwner();
    saved=await new Promise<SyncedFeedInventoryRecord>((resolve,reject)=>{
      const transaction=database.transaction('feedInventory','readwrite'), store=transaction.objectStore('feedInventory');
      let failure:unknown, result=initial;
      transaction.oncomplete=()=>resolve(result);
      transaction.onabort=()=>reject(failure ?? transaction.error);
      const req=store.getAll() as IDBRequest<SyncedFeedInventoryRecord[]>;
      req.onsuccess=()=>{
        try {
          assertOwner();
          const receipt=req.result.find(r=>r.id===id);
          if (receipt) {
            if (receipt.deletedAt || receipt.feedName!==input.feedName || receipt.quantity!==input.quantity ||
                receipt.unit!==input.unit || receipt.transactionType!==input.transactionType || receipt.transactionDate!==input.transactionDate)
              throw new Error('このQR登録は既に処理されています。在庫一覧で確認してください。');
            result=receipt;return;
          }
          if(req.result.some(r=>r.cloudSyncPending && r.id.startsWith('qr-')))
            throw new Error('同期未確認のQR登録があります。既存記録の同期を確認してから登録してください。');
          store.add(initial);
        } catch(err){failure=err;transaction.abort();}
      };
    });
    if(!saved.cloudSyncPending) return saved;
  } else {
    saved=await saveRecord<SyncedFeedInventoryRecord>('feedInventory',initial);
  }

  // An account change after the local save must leave this record pending in
  // its original farm instead of sending or acknowledging it for another one.
  await syncFeedInventoryAfterLocalSave(saved, assertOwner);
  if(automatic){
    try{await completeAutomaticReceiptRecovery(automatic,saved);}catch(error){
      console.warn('使用金額の自動確認を保留しました。',error);
    }
  }
  return saved;
  });
}

/** Confirm an existing receipt without creating another inventory row. */
export async function confirmQrInventorySync(id: string, requireOwner: () => void) {
  requireOwner();
  let record = await getRecordById<SyncedFeedInventoryRecord>('feedInventory', id);
  requireOwner();
  if (!record || record.deletedAt || !shouldUseCloudSync()) throw new Error('QR登録の保存先を確認できません。');
  if (record.cloudSyncPending) {
    // Receive first: a previous request may have committed before the response was lost.
    await pullFeedInventoryChangesFromCloud();
    requireOwner();
    record = await getRecordById<SyncedFeedInventoryRecord>('feedInventory', id);
    requireOwner();
    if (!record || record.deletedAt) throw new Error('QR登録の同期先を確認できません。');
    if (record.cloudSyncPending) await syncFeedInventoryAfterLocalSave(record, requireOwner);
  }
  requireOwner();
  const receipt = await getRecordById<SyncedFeedInventoryRecord>('feedInventory', id);
  requireOwner();
  if (!receipt || receipt.deletedAt || receipt.cloudSyncPending || !receipt.cloudUpdatedAt)
    throw new Error('端末に保存済みです。再登録せず、「同期を再確認」を押してください。');
}

export async function listPendingQrInventory() {
  return (await getAllRecords<SyncedFeedInventoryRecord>('feedInventory')).filter(r=>r.id.startsWith('qr-') && r.cloudSyncPending && !r.deletedAt);
}

export async function updateFeedInventory(
  id: string,
  input: FeedInventoryInput,
): Promise<FeedInventoryRecord> {
  return observeUsageSave(async () => {
  const existing = await getRecordById<SyncedFeedInventoryRecord>(
    'feedInventory',
    id,
  );

  if (!existing) {
    throw new Error('飼料在庫記録を更新できませんでした。');
  }

  if (isManagedLinkedFeeding(existing)) throw new Error('連動した給与記録の編集から変更してください。');
  const automatic = await prepareAutomaticReceiptRecovery(existing,input);
  automatic?.requireOwner();
  const saved = await saveRecord<SyncedFeedInventoryRecord>('feedInventory', {
    ...existing,
    ...input,
    ...(existing.costing?.valuationIssue && input.transactionType === '出庫'
      ? { unitPrice: '', totalPrice: '', costing: { ...existing.costing, ...input.costing, valuationIssue: existing.costing.valuationIssue } } : {}),
    id,
    syncRecordId: existing.syncRecordId || `feed-inventory:${id}`,
    // Keep Free edits protected from receive after returning to a paid plan.
    cloudSyncPending: shouldUseCloudSync() || Boolean(existing.cloudUpdatedAt) || existing.cloudSyncPending === true,
    updatedAt: new Date().toISOString(),
  });

  await syncFeedInventoryAfterLocalSave(saved,automatic?.requireOwner);
  if(automatic){
    // The receipt has already been saved. A failed derived operation must not
    // turn that success into a request to enter the receipt again.
    try{await completeAutomaticReceiptRecovery(automatic,saved);}catch(error){
      console.warn('使用金額の自動確認を保留しました。',error);
    }
  }
  return saved;
  });
}

export async function updateFeedInventoryCosting(
  id: string,
  costing: FeedCostingSnapshot,
): Promise<FeedInventoryRecord> {
  return observeUsageSave(async () => {
  const existing = await getRecordById<SyncedFeedInventoryRecord>(
    'feedInventory',
    id,
  );

  if (!existing || existing.transactionType !== '出庫') {
    throw new Error('原価按分を更新できませんでした。');
  }

  if (isManagedLinkedFeeding(existing)) {
    if (!shouldUseCloudSync() || !getAuthToken()) throw new Error('連動済み原価の変更にはクラウドの確認が必要です。');
    return await allocateLinkedFeeding(linkedFeedingOwner(),id,costing,existing) as SyncedFeedInventoryRecord;
  }
  const saved = await saveRecord<SyncedFeedInventoryRecord>('feedInventory', {
    ...existing,
    costing: existing.costing?.valuationIssue ? { ...costing, valuationIssue: existing.costing.valuationIssue } : costing,
    id,
    syncRecordId: existing.syncRecordId || `feed-inventory:${id}`,
    cloudSyncPending: shouldUseCloudSync() || Boolean(existing.cloudUpdatedAt) || existing.cloudSyncPending === true,
    updatedAt: new Date().toISOString(),
  });

  await syncFeedInventoryAfterLocalSave(saved);
  return saved;
  });
}

export async function deleteFeedInventory(
  id: string,
): Promise<void> {
  const current = await getRecordById<SyncedFeedInventoryRecord>(
    'feedInventory',
    id,
  );
  if (isManagedLinkedFeeding(current)) throw new Error('連動した給与記録の削除から変更してください。');
  const syncRecordId = current?.syncRecordId || `feed-inventory:${id}`;

  await deleteRecord('feedInventory', id);

  try {
    await syncFeedInventoryDeletionToCloud(syncRecordId);
  } catch (error) {
    console.warn(
      '飼料在庫記録は端末内から削除しましたが、クラウド削除同期に失敗しました。',
      error,
    );
  }
}

export function stocktakeLedgerVersion(rows: FeedInventoryRecord[], feedName: string, monthEnd: string) {
  return (rows as SyncedFeedInventoryRecord[]).filter(r=>!r.deletedAt && r.feedName.trim()===feedName && r.transactionDate<=monthEnd)
    .map(r=>({id:r.syncRecordId || 'feed-inventory:'+r.id, revision:r.cloudUpdatedAt || r.updatedAt})).sort((a,b)=>a.id.localeCompare(b.id));
}

export function assertStocktakeLedgerReady(rows: FeedInventoryRecord[], feedName: string, monthEnd: string) {
  const feedRows=(rows as SyncedFeedInventoryRecord[]).filter(r=>!r.deletedAt && r.feedName.trim()===feedName);
  if(feedRows.some(r=>!/^\d{4}-\d{2}-\d{2}$/.test(r.transactionDate || '')))
    throw new Error('日付を確認できない在庫記録があります。在庫履歴の日付を確認してください。');
  if(shouldUseCloudSync() && feedRows.some(r=>r.transactionDate<=monthEnd && (!r.cloudUpdatedAt || r.cloudSyncPending)))
    throw new Error('この飼料にクラウド同期未確認の在庫記録があります。同期状況を確認してください。');
}

export function prepareStocktakeCommit(inputs: FeedInventoryInput[], rows: FeedInventoryRecord[], feedName:string, monthEnd:string, unit:string, actual:number) {
  assertStocktakeLedgerReady(rows,feedName,monthEnd);
  if (!validStocktakeIndividualAllocation(inputs)) throw new Error('個体別配分と牛群別配分の使用量・原価を確認してください。');
  const operationId = Array.from(crypto.getRandomValues(new Uint8Array(16)), v=>v.toString(16).padStart(2,'0')).join('');
  if ((rows as SyncedFeedInventoryRecord[]).some(r=>r.cloudSyncPending)) throw new Error('同期未確認の在庫記録があります。棚卸を確定できません。');
  const now = new Date().toISOString();
  return {operationId,feedName,monthEnd,unit,actual,expected:stocktakeLedgerVersion(rows,feedName,monthEnd),
    rows:inputs.map(input=>({...input,...(input.costing?.valuationIssue ? {unitPrice:'',totalPrice:''}:{}),id:'feed-inventory:stocktake-'+operationId+'-'+input.costing?.targetType,createdAt:now,updatedAt:now}))};
}

/** A definite no-write response for this operation; network and unknown failures remain retryable. */
export class StocktakeRecheckRequired extends Error {}

export async function commitStocktake(batch: ReturnType<typeof prepareStocktakeCommit>, requireOwner:()=>void) {
  requireOwner();
  if (shouldUseCloudSync()) {
    const token = getAuthToken();
    if (!token) throw new Error('ログインを確認してください。');
    const response = await fetch('/api/feed-inventory/stocktake-commit',{method:'POST',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},body:JSON.stringify(batch)});
    requireOwner();
    if (!response.ok) {
      if (response.status === 409) {
        const body = await response.clone().json().catch(() => null) as {code?: string; message?: string} | null;
        if (body && ['STOCKTAKE_LEDGER_CHANGED','STOCKTAKE_QUANTITY_MISMATCH','STOCKTAKE_UNDATED_RECORD'].includes(body.code || ''))
          throw new StocktakeRecheckRequired(body.message || '最新の在庫記録を読み込み、棚卸を確認し直してください。');
      }
      throw new Error(await readSyncError(response));
    }
    await pullFeedInventoryChangesFromCloud();
    requireOwner();
    const local = await getAllRecords<SyncedFeedInventoryRecord>('feedInventory');
    requireOwner();
    if (!batch.rows.every(r=>local.some(l=>l.syncRecordId===r.id && !l.cloudSyncPending && l.cloudUpdatedAt)))
      throw new Error('棚卸の保存結果を確認できません。同じ確定処理を再試行してください。');
    return;
  }
  // Free uses one IndexedDB transaction, never a per-group save loop.
  const database = await openFarmProDatabase();
  requireOwner();
  await new Promise<void>((resolve,reject)=>{
    const transaction=database.transaction('feedInventory','readwrite'), store=transaction.objectStore('feedInventory');
    let failure: unknown;
    transaction.oncomplete=()=>resolve();
    transaction.onabort=()=>reject(failure ?? transaction.error ?? new Error('棚卸を保存できません。'));
    const req=store.getAll() as IDBRequest<SyncedFeedInventoryRecord[]>;
    req.onsuccess=()=>{
      try {
        requireOwner();
        const saved=batch.rows.map(r=>({...r,id:r.id.slice('feed-inventory:'.length),syncRecordId:r.id,cloudSyncPending:false}));
        const existing=saved.filter(r=>req.result.some(l=>l.id===r.id));
        if (existing.length===saved.length && existing.every(r=>req.result.some(l=>l.id===r.id && l.updatedAt===r.updatedAt))) return;
        if (existing.length || JSON.stringify(stocktakeLedgerVersion(req.result,batch.feedName,batch.monthEnd))!==JSON.stringify(batch.expected))
          throw new Error('帳簿在庫が変更されました。確認し直してください。');
        for(const row of saved) store.add(row);
      } catch(err){failure=err;transaction.abort();}
    };
  });
  requireOwner();
}

type ValuationRecoveryPreview = {
  feedName:string;unit:string;expected:Array<{id:string;revision:string}>;
  changes:Array<{id:string;usedCost:number;averageUnitCost:number}>;
  automatic?:boolean;automaticToken?:string|null;localRows:SyncedFeedInventoryRecord[];owner?:ReturnType<typeof linkedFeedingOwner>;dbName:string;plan:string;identity:string;
};
function recoveryRows(rows:FeedInventoryRecord[],name:string) {
  return (rows as SyncedFeedInventoryRecord[]).filter(r=>!r.deletedAt&&r.feedName.trim()===name.trim());
}
function reviewRecovery(rows:SyncedFeedInventoryRecord[],name:string,unit:string,cloud:boolean,automatic=false){
  if(rows.some(r=>r.cloudSyncPending||(cloud&&!r.cloudUpdatedAt)||(!cloud&&(r.cloudUpdatedAt||isManagedLinkedFeeding(r)))))
    throw new Error('同期未確認の記録があります。原価を再確定できません。');
  const plan=(automatic?planAutomaticFeedValuationRecovery:planFeedValuationRecovery)(rows,name,unit);
  return plan.map(({id,costing})=>({id:cloud?(rows.find(r=>r.id===id)?.syncRecordId||'feed-inventory:'+id):id,
    usedCost:costing.usedCost,averageUnitCost:costing.averageUnitCost}));
}
function recoveryIdentity(){const u=getStoredAuthUser();return JSON.stringify([u?.farmId??'',u?.id??'']);}
// Do not run legacy cost normalization/repricing when validating an automatic write.
async function readRecoveryLedger(name:string,requireOwner:()=>void){
  requireOwner();await pullFeedInventoryChangesFromCloud();requireOwner();
  if((await getAllRecords('metadata')).some(isLinkedFreeDelete))throw new Error('同期未確認の記録があります。');
  const rows=recoveryRows(await getAllRecords<SyncedFeedInventoryRecord>('feedInventory'),name);
  requireOwner();return rows;
}
const receiptEvidence=['transactionDate','quantity','unit','bagWeightKg','totalWeightKg','unitPrice','totalPrice','taxExcludedPrice','taxAmount','taxRate','sourceType'] as const;
async function prepareAutomaticReceiptRecovery(existing:SyncedFeedInventoryRecord|undefined,input:FeedInventoryInput){
  if(input.transactionType!=='入庫'||(existing&&(existing.transactionType!=='入庫'||existing.feedName!==input.feedName||
    feedCostQuantity(existing).costUnit!==feedCostQuantity(input).costUnit||
    !receiptEvidence.some(k=>existing[k]!==input[k]))))return;
  const identity=recoveryIdentity(),token=getAuthToken(),plan=getCurrentFarmProPlanId(),cloud=shouldUseCloudSync();
  const db=await openFarmProDatabase();
  const requireOwner=()=>{
    if(identity!==recoveryIdentity()||token!==getAuthToken()||plan!==getCurrentFarmProPlanId())
      throw new Error('農場またはログイン情報が変わりました。');
  };
  requireOwner();
  const before=recoveryRows(await getAllRecords<SyncedFeedInventoryRecord>('feedInventory'),input.feedName);
  requireOwner();
  const unit=feedCostQuantity(input).costUnit;
  if(existing&&!before.some(r=>r.id===existing.id&&JSON.stringify(r)===JSON.stringify(existing)))return;
  const flagged=before.filter(r=>r.transactionType==='出庫'&&r.costing?.valuationIssue&&feedCostQuantity(r).costUnit===unit);
  if(!flagged.length||flagged.some(r=>input.transactionDate>=r.transactionDate))return;
  // Do not implicitly confirm an already recoverable ledger on an unrelated edit.
  try{if(planFeedValuationRecovery(before,input.feedName,unit).length)return;}catch{/* historical evidence was incomplete */}
  return {identity,token,plan,cloud,dbName:db.name,before,unit,requireOwner};
}
async function completeAutomaticReceiptRecovery(context:NonNullable<Awaited<ReturnType<typeof prepareAutomaticReceiptRecovery>>>,saved:SyncedFeedInventoryRecord){
  const {requireOwner,cloud,dbName,before,unit,identity,plan,token}=context;
  requireOwner();
  if((await openFarmProDatabase()).name!==dbName)throw new Error('保存先が変わりました。');
  const ack=await getRecordById<SyncedFeedInventoryRecord>('feedInventory',saved.id);
  requireOwner();
  if(!ack||ack.updatedAt!==saved.updatedAt||ack.cloudSyncPending||(cloud&&!ack.cloudUpdatedAt))return;
  if(receiptEvidence.some(k=>ack[k]!==saved[k]))return;
  const owner=cloud?linkedFeedingOwner():undefined;
  const rows=await readRecoveryLedger(saved.feedName,requireOwner);
  if((await openFarmProDatabase()).name!==dbName)return;
  const current=rows.find(r=>r.id===saved.id);
  if(!current||JSON.stringify(current)!==JSON.stringify(ack))return;
  const others=(rs:SyncedFeedInventoryRecord[])=>rs.filter(r=>r.id!==saved.id).sort((a,b)=>a.id.localeCompare(b.id));
  if(JSON.stringify(others(rows))!==JSON.stringify(others(before)))return;
  const changes=reviewRecovery(rows,saved.feedName,unit,cloud,true);
  if(!changes.length)return;
  await confirmFeedValuationRecovery({feedName:saved.feedName,unit,changes,
    expected:stocktakeLedgerVersion(rows,saved.feedName,'9999-12-31'),localRows:rows,owner,dbName,plan,identity,automatic:true,automaticToken:token});
}
export async function previewFeedValuationRecovery(feedName:string,unit:string):Promise<ValuationRecoveryPreview>{
  const cloud=shouldUseCloudSync(),owner=cloud?linkedFeedingOwner():undefined;
  const identity=recoveryIdentity(),db=await openFarmProDatabase(),plan=getCurrentFarmProPlanId();let warning='';
  const rows=recoveryRows(await getFeedInventoryList(m=>warning=m),feedName);
  if(owner)assertLinkedFeedingOwner(owner);
  if(warning || identity!==recoveryIdentity() || db.name!==(await openFarmProDatabase()).name || plan!==getCurrentFarmProPlanId())throw new Error(warning||'農場または保存先が変わりました。');
  const changes=reviewRecovery(rows,feedName,unit,cloud);
  if(!changes.length)throw new Error('再確定できる未確定原価がありません。過去の入出庫と原価を確認してください。');
  return {feedName,unit,expected:stocktakeLedgerVersion(rows,feedName,'9999-12-31'),changes,localRows:rows,owner,dbName:db.name,plan,identity};
}
export async function confirmFeedValuationRecovery(preview:ValuationRecoveryPreview){
  const {owner,feedName,unit,expected,changes}=preview;
  const requireOwner=()=>{if(owner)assertLinkedFeedingOwner(owner);if(preview.plan!==getCurrentFarmProPlanId()||preview.identity!==recoveryIdentity()||(preview.automatic&&preview.automaticToken!==getAuthToken()))throw new Error('利用プランまたはログイン情報が変更されました。');};
  requireOwner();
  const db=await openFarmProDatabase();requireOwner();
  if(db.name!==preview.dbName)throw new Error('農場が変更されました。');
  if(owner){
    let warning='';
    const fresh=preview.automatic?await readRecoveryLedger(feedName,requireOwner):recoveryRows(await getFeedInventoryList(m=>warning=m),feedName);requireOwner();
    if(warning||(preview.automatic&&JSON.stringify(fresh)!==JSON.stringify(preview.localRows))||JSON.stringify(stocktakeLedgerVersion(fresh,feedName,'9999-12-31'))!==JSON.stringify(expected)||
      JSON.stringify(reviewRecovery(fresh,feedName,unit,true,preview.automatic))!==JSON.stringify(changes))throw new Error('帳簿が変更されました。再確認してください。');
    const response=await fetch('/api/feed-inventory/valuation-recovery',{method:'POST',
      headers:{Authorization:'Bearer '+owner.token,'Content-Type':'application/json'},body:JSON.stringify({feedName,unit,expected,changes})});
    requireOwner();if(!response.ok)throw new Error(await readSyncError(response));
    let incomplete='';const received=preview.automatic?await readRecoveryLedger(feedName,requireOwner):await getFeedInventoryList(m=>incomplete=m);requireOwner();
    if(incomplete||!changes.every(c=>received.some(row=>(row as SyncedFeedInventoryRecord).syncRecordId===c.id&&
      !row.costing?.valuationIssue&&row.costing?.usedCost===c.usedCost)))throw new Error('再確定結果を確認できません。在庫を再表示して確認してください。');
    return;
  }
  // Free: read and write the reviewed ledger in the same IndexedDB transaction.
  await new Promise<void>((resolve,reject)=>{
    const tx=db.transaction(['feedInventory','metadata'],'readwrite'),store=tx.objectStore('feedInventory'),req=store.getAll(),meta=tx.objectStore('metadata').getAll();
    let reads=0,failure:unknown;tx.oncomplete=()=>resolve();tx.onabort=()=>reject(failure??tx.error);
    const ready=()=>{try{
      if(++reads!==2)return;
      requireOwner();if(meta.result.some(isLinkedFreeDelete))throw new Error('同期未確認の記録があります。');
      const fresh=recoveryRows(req.result,feedName);
      if(JSON.stringify(fresh)!==JSON.stringify(preview.localRows)||
        JSON.stringify(reviewRecovery(fresh,feedName,unit,false,preview.automatic))!==JSON.stringify(changes))throw new Error('帳簿が変更されました。再確認してください。');
      const now=new Date().toISOString();
      for(const change of planFeedValuationRecovery(fresh,feedName,unit)){
        const row=fresh.find(r=>r.id===change.id)!;
        store.put({...row,costing:{...change.costing,calculatedAt:now},unitPrice:String(change.costing.averageUnitCost),
          totalPrice:String(change.costing.usedCost),updatedAt:now});
      }
    }catch(error){failure=error;tx.abort();}};
    req.onsuccess=ready;meta.onsuccess=ready;
  });
}
