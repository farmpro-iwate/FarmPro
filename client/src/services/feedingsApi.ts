import {observeUsageSave} from './usageAnalyticsTracking';
﻿import {
  getAllRecords,
  getRecordById,
  saveRecordPreservingTimestamps,
} from '../storage/repository';
import { openFarmProDatabase } from '../storage/db';
import { getCurrentFarmProPlanId } from '../plans/current-plan';
import { getFarmProPlan } from '../plans/policy';
import { getAuthToken } from './authClient';
import { linkedFeedingEnabled, isManagedLinkedFeeding, linkedFeedingOwner, isLinkedFreeDelete, LINKED_FREE_DELETE_PREFIX, assertLinkedFeedingOwner, linkedFeedingRetryOrigin, sendLinkedFeedingCommit, applyLinkedFeedingCommit, receiveLinkedFeedings, type LinkedFeedingRequest, type LinkedFreeDelete } from './linkedFeedingCommit';
import { outboundValuationBasis, feedCostQuantity, redistributeLinkedAllocation, type FeedCostingSnapshot } from './feedCostAllocation';
import { syncLinkedFeedInventoryDeletion, syncLinkedFeedInventoryRecord } from './feedInventoryApi';

export type FeedingUnit =
  | 'kg'
  | '袋'
  | 'ロール'
  | '束'
  | '個'
  | 'その他';

export type FeedingPurpose =
  | '維持'
  | '増体'
  | '繁殖'
  | '分娩前'
  | '子牛育成'
  | 'その他';

export type FeedingRecord = {
  id: string;
  feedingDate: string;
  target: string;
  feedName: string;
  amount: string;
  unit: string;
  unitPrice: string;
  totalPrice: string;
  purpose: string;
  memo: string;
  createdAt: string;
  updatedAt: string;
};

type SyncedFeedingRecord = FeedingRecord & {
  syncRecordId?: string;
  cloudUpdatedAt?: string;
  cloudSyncPending?: boolean;
  deletedAt?: string;
  pairOperation?: string;
  pairPending?: LinkedFeedingRequest;
  pairRetryOrigin?: string;
};

type CloudFeedingRecord = Omit<Partial<SyncedFeedingRecord>, 'id'> & {
  id: string;
  cloudUpdatedAt?: string;
};

type LinkedFeedInventoryRecord = {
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
  memo: string;
  costing?: FeedCostingSnapshot;
  syncRecordId?: string;
  cloudUpdatedAt?: string;
  cloudSyncPending?: boolean;
  pairOperation?: string;
  pairFeedingId?: string;
  createdAt: string;
  updatedAt: string;
};

export type FeedingInput = Omit<
  FeedingRecord,
  'id' | 'createdAt' | 'updatedAt'
>;

export const feedingUnitOptions: FeedingUnit[] = [
  'kg',
  '袋',
  'ロール',
  '束',
  '個',
  'その他',
];

export const feedingPurposeOptions: FeedingPurpose[] = [
  '維持',
  '増体',
  '繁殖',
  '分娩前',
  '子牛育成',
  'その他',
];

export const emptyFeedingInput: FeedingInput = {
  feedingDate: '',
  target: '',
  feedName: '',
  amount: '',
  unit: 'kg',
  unitPrice: '',
  totalPrice: '',
  purpose: '維持',
  memo: '',
};

function shouldUseCloudSync() {
  return getFarmProPlan(getCurrentFarmProPlanId()).multiDeviceSync;
}

function waitForLinkedTransaction(transaction: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onerror = () =>
      reject(transaction.error ?? new Error('飼料給与と在庫の保存に失敗しました。'));
    transaction.onabort = () =>
      reject(transaction.error ?? new Error('飼料給与と在庫の保存が中断されました。'));
  });
}

function waitForLinkedRequest<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () =>
      reject(request.error ?? new Error('飼料給与と在庫の処理に失敗しました。'));
  });
}

function inventoryLinkMarker(feedingId: string) {
  return `[feeding:${feedingId}]`;
}

function inventoryMemo(record: FeedingRecord) {
  const parts = [
    '飼料給与連動',
    inventoryLinkMarker(record.id),
    `対象:${record.target}`,
  ];

  if (record.purpose) parts.push(`目的:${record.purpose}`);
  if (record.memo) parts.push(`メモ:${record.memo}`);

  return parts.join(' ');
}

async function findLinkedInventoryRecords(
  store: IDBObjectStore,
  feedingId: string,
): Promise<LinkedFeedInventoryRecord[]> {
  const all = await waitForLinkedRequest(
    store.getAll() as IDBRequest<LinkedFeedInventoryRecord[]>,
  );
  const marker = inventoryLinkMarker(feedingId);
  return all.filter((record) => record.memo?.includes(marker));
}

export class LinkedFeedingAllocationConfirmationRequired extends Error {
  constructor(readonly original:string){super('個体別原価が登録済みです。給与量の変更に合わせて原価配賦を変更する確認が必要です。');}
}
async function saveLocalFeedingWithInventory(
  record: SyncedFeedingRecord,
  preserveTimestamps = false,
  syncLinkedInventory = true,
  allocationConfirmation?: string,
): Promise<SyncedFeedingRecord> {
  const tokenAtStart = getAuthToken();
  const originalOwner = syncLinkedInventory && linkedFeedingEnabled() && shouldUseCloudSync() && tokenAtStart ? linkedFeedingOwner() : undefined;
  const database = await openFarmProDatabase();
  const transaction = database.transaction(
    ['feedings', 'feedInventory'],
    'readwrite',
  );
  const feedingStore = transaction.objectStore('feedings');
  const inventoryStore = transaction.objectStore('feedInventory');
  const now = new Date().toISOString();

  const existingFeeding = await waitForLinkedRequest(
    feedingStore.get(record.id) as IDBRequest<SyncedFeedingRecord | undefined>,
  );

  const savedFeeding: SyncedFeedingRecord = {
    ...record,
    createdAt: preserveTimestamps
      ? (record.createdAt || existingFeeding?.createdAt || now)
      : (existingFeeding?.createdAt || record.createdAt || now),
    updatedAt: preserveTimestamps ? (record.updatedAt || now) : now,
  };

  const allInventoryRecords = await waitForLinkedRequest(
    inventoryStore.getAll() as IDBRequest<LinkedFeedInventoryRecord[]>,
  );
  const linkedInventoryRecords = allInventoryRecords.filter((item) =>
    item.memo?.includes(inventoryLinkMarker(savedFeeding.id)),
  );
  const existingInventory = linkedInventoryRecords[0];
  const managed = isManagedLinkedFeeding(existingFeeding) || linkedInventoryRecords.some(isManagedLinkedFeeding);
  const paired = syncLinkedInventory && (linkedFeedingEnabled() || managed) && shouldUseCloudSync() && Boolean(getAuthToken());
  const owner = paired ? (originalOwner ?? linkedFeedingOwner()) : undefined;
  if (paired && getAuthToken() !== tokenAtStart) { transaction.abort(); throw new Error('ログイン情報が変わりました。'); }
  if (owner && database.name !== owner.dbName) { transaction.abort(); throw new Error('農場の保存先が変更されています。'); }
  if (managed && (!syncLinkedInventory || (shouldUseCloudSync() && !paired) || (!paired && existingFeeding?.pairPending))) {
    transaction.abort(); throw new Error('連動済みの給与・在庫を確認してから変更してください。');
  }
  const deterministicInventoryId = `feeding-inventory:${savedFeeding.id}`;

  const latestBagWeight = [...allInventoryRecords]
    .filter((item) =>
      item.feedName.trim() === savedFeeding.feedName.trim() &&
      item.unit === '袋' &&
      Number(item.bagWeightKg || 0) > 0
    )
    .sort((a, b) =>
      String(b.transactionDate || '').localeCompare(String(a.transactionDate || '')) ||
      String(b.createdAt || '').localeCompare(String(a.createdAt || ''))
    )[0]?.bagWeightKg || '';

  const bagWeightKg = savedFeeding.unit === '袋'
    ? (existingInventory?.bagWeightKg || latestBagWeight)
    : '';
  const totalWeightKg = savedFeeding.unit === '袋' && Number(bagWeightKg) > 0
    ? String(Number(savedFeeding.amount || 0) * Number(bagWeightKg))
    : '';

  const quantityInfo = feedCostQuantity({
    quantity: savedFeeding.amount,
    unit: savedFeeding.unit,
    bagWeightKg,
    totalWeightKg,
  });

  const costRows = allInventoryRecords.filter(
    (item) => !linkedInventoryRecords.some((linked) => linked.id === item.id),
  );
  const basis = outboundValuationBasis(costRows,savedFeeding.feedName,quantityInfo.costUnit,savedFeeding.feedingDate,quantityInfo.quantity);
  if(quantityInfo.quantity<=0){transaction.abort();throw new Error('給与量と袋重量を確認してください。');}
  // Never clear an already stored uncertainty through a description-only edit.
  if(existingInventory?.costing?.valuationIssue && !basis.valuationIssue){
    Object.assign(basis,{valuationIssue:existingInventory.costing.valuationIssue,averageUnitCost:0,usedCost:0});
  }
  const {usedQuantity,usedCost,averageUnitCost}=basis;
  let costing: FeedCostingSnapshot = {
    targetType: 'farm',
    allocationMethod: 'none',
    ...basis,
    allocations: [],
    calculatedAt: now,
  };

  if ((paired || managed) && existingInventory?.costing && (existingInventory.costing.allocations?.length || existingInventory.costing.actualIntake)) {
    const old=existingInventory.costing;
    const changed=old.valuationIssue!==costing.valuationIssue || old.costUnit!==costing.costUnit || Math.abs(old.usedQuantity-costing.usedQuantity)>0.000001 ||
        Math.abs(old.usedCost-costing.usedCost)>0.000001 || Math.abs(old.averageUnitCost-costing.averageUnitCost)>0.000001 ||
        existingInventory.quantity!==savedFeeding.amount;
    if(existingInventory.feedName!==savedFeeding.feedName || existingInventory.unit!==savedFeeding.unit ||
       existingInventory.transactionDate!==savedFeeding.feedingDate || (changed && (old.actualIntake || existingInventory.quantity===savedFeeding.amount))){
      transaction.abort();throw new Error('個体別原価が登録済みです。飼料・日付・実際の給与記録を変更する前に原価配賦を確認してください。');
    }
    if(changed){
      const original=JSON.stringify(existingInventory);
      if(allocationConfirmation!==original){transaction.abort();throw new LinkedFeedingAllocationConfirmationRequired(original);}
      try {costing=redistributeLinkedAllocation(old,costing);} catch {transaction.abort();throw new Error('原価配賦を再計算できません。既存の記録を保持しました。');}
    }else Object.assign(costing,old);
  }
  const inventoryId = existingInventory?.id ?? deterministicInventoryId;
  const inventoryRecord: LinkedFeedInventoryRecord = {
    id: inventoryId,
    transactionDate: savedFeeding.feedingDate,
    feedName: savedFeeding.feedName,
    transactionType: '出庫',
    quantity: savedFeeding.amount,
    unit: savedFeeding.unit,
    bagWeightKg,
    totalWeightKg,
    unitPrice: averageUnitCost > 0 ? String(averageUnitCost) : '',
    totalPrice: usedCost > 0 ? String(usedCost) : '',
    supplier: '',
    memo: inventoryMemo(savedFeeding),
    costing,
    syncRecordId: existingInventory?.syncRecordId || `feed-inventory:${inventoryId}`,
    cloudUpdatedAt: existingInventory?.cloudUpdatedAt,
    cloudSyncPending:
      shouldUseCloudSync() ||
      Boolean(existingInventory?.cloudUpdatedAt) ||
      existingInventory?.cloudSyncPending === true,
    createdAt: existingInventory?.createdAt ?? now,
    updatedAt: now,
  };

  if (paired) {
    // Do not replace an unconfirmed operation with a different payload.
    if (existingFeeding?.pairPending || linkedInventoryRecords.length > 1) {
      transaction.abort();
      throw new Error('給与・在庫に未確認の同期があります。給与一覧で確認してください。');
    }
    const id = savedFeeding.syncRecordId || `feeding:${savedFeeding.id}`;
    assertLinkedFeedingOwner(owner!);
    const origin=linkedFeedingRetryOrigin(owner!,true);
    if(!origin){transaction.abort();throw new Error('端末の保存状態を確認してください。');}
    const { pairPending: _pending, pairRetryOrigin: _origin, ...business } = savedFeeding;
    savedFeeding.pairRetryOrigin=origin;
    savedFeeding.pairPending = {
      operationId: crypto.randomUUID(), operation: 'save',
      feeding: { ...business, id },
      inventory: { id: inventoryRecord.syncRecordId! },
      feedingRevision: existingFeeding?.cloudUpdatedAt ?? null,
      inventoryRevision: existingInventory?.cloudUpdatedAt ?? null,
      ...(allocationConfirmation?{allocationAdjustment:'preserve-ratio' as const}:{}),
      expectedCost: basis,
    };
    inventoryRecord.pairOperation = savedFeeding.pairPending.operationId;
    inventoryRecord.pairFeedingId = id;
  } else if (syncLinkedInventory && !shouldUseCloudSync()) {
    // Free edits must never be uploaded by retrying an older paid intent.
    delete savedFeeding.pairPending;
    delete savedFeeding.pairRetryOrigin;
    if(existingFeeding?.pairOperation){
      inventoryRecord.pairOperation=existingFeeding.pairOperation;
      inventoryRecord.pairFeedingId=existingFeeding.syncRecordId||'feeding:'+savedFeeding.id;
    }
  }
  feedingStore.put(savedFeeding);
  inventoryStore.put(inventoryRecord);

  for (const duplicate of linkedInventoryRecords.slice(1)) {
    inventoryStore.delete(duplicate.id);
  }

  await waitForLinkedTransaction(transaction);

  if (paired && owner && savedFeeding.pairPending) {
    try {
      const result = await sendLinkedFeedingCommit(owner, savedFeeding.pairPending);
      await applyLinkedFeedingCommit(owner, savedFeeding.pairPending, result,
        { feeding: savedFeeding.id, inventory: inventoryRecord.id },
        { feeding: savedFeeding, inventory: inventoryRecord });
      const confirmed={...savedFeeding,...result.feeding,id:savedFeeding.id,syncRecordId:result.feeding.id,cloudSyncPending:false};
      delete confirmed.pairPending;delete confirmed.pairRetryOrigin;
      return confirmed;
    } catch (error) {
      console.warn('給与・在庫は端末に連動保存済みです。クラウド確認待ちです。', error);
    }
  } else if (syncLinkedInventory) {
    try {
      await syncLinkedFeedInventoryRecord(inventoryRecord.id);
    } catch (error) {
      console.warn('飼料給与に連動した在庫出庫のクラウド同期をスキップしました。', error);
    }
  }


  return savedFeeding;
}

async function deleteLocalFeedingWithInventory(
  id: string,
  syncLinkedInventory = true,
): Promise<void> {
  const database = await openFarmProDatabase();
  const transaction = database.transaction(
    ['feedings', 'feedInventory','metadata'],
    'readwrite',
  );
  const feedingStore = transaction.objectStore('feedings');
  const inventoryStore = transaction.objectStore('feedInventory');
  const linkedInventoryRecords = await findLinkedInventoryRecords(
    inventoryStore,
    id,
  );

  const current = await waitForLinkedRequest(feedingStore.get(id)) as SyncedFeedingRecord|undefined;
  const managed = isManagedLinkedFeeding(current) || linkedInventoryRecords.some(isManagedLinkedFeeding);
  if (managed && (!syncLinkedInventory || shouldUseCloudSync() || !current || !isManagedLinkedFeeding(current))) {
    transaction.abort(); throw new Error('連動済みの給与・在庫の確認が必要です。');
  }
  if(syncLinkedInventory && !shouldUseCloudSync() && current &&
     (current.pairOperation || current.pairPending)){
    if(linkedInventoryRecords.length!==1){transaction.abort();throw new Error('削除対象の給与と在庫が一致しません。');}
    const feedingSyncId=current.syncRecordId||'feeding:'+id;
    const item=linkedInventoryRecords[0];
    const inventorySyncId=item.syncRecordId||'feed-inventory:'+item.id;
    const now=new Date().toISOString();
    let retryOrigin:string|undefined;
    if(getAuthToken()){
      const owner=linkedFeedingOwner();assertLinkedFeedingOwner(owner);
      if(database.name!==owner.dbName){transaction.abort();throw new Error('農場の保存先が変更されています。');}
      retryOrigin=linkedFeedingRetryOrigin(owner,true);
    }
    const request:LinkedFeedingRequest|undefined=retryOrigin && !current.pairPending && !current.cloudSyncPending && !item.cloudSyncPending && current.cloudUpdatedAt && item.cloudUpdatedAt && current.pairOperation===item.pairOperation ? {
      operationId:crypto.randomUUID(),operation:'delete',feeding:{id:feedingSyncId},inventory:{id:inventorySyncId},feedingRevision:current.cloudUpdatedAt,inventoryRevision:item.cloudUpdatedAt
    }:undefined;
    transaction.objectStore('metadata').put({id:LINKED_FREE_DELETE_PREFIX+feedingSyncId,feedingSyncId,inventorySyncId,cloudSyncDeletePending:true,createdAt:now,updatedAt:now,feedName:current.feedName,feedingDate:current.feedingDate,amount:current.amount,unit:current.unit,request,retryOrigin});
  }
  feedingStore.delete(id);
  for (const inventoryRecord of linkedInventoryRecords) {
    inventoryStore.delete(inventoryRecord.id);
  }

  await waitForLinkedTransaction(transaction);

  if (syncLinkedInventory) {
    for (const inventoryRecord of linkedInventoryRecords) {
      const syncRecordId =
        inventoryRecord.syncRecordId || `feed-inventory:${inventoryRecord.id}`;
      await syncLinkedFeedInventoryDeletion(syncRecordId);
    }
  }
}

function parseTimestamp(value?: string) {
  if (!value) return Number.NaN;
  return Date.parse(value);
}

function cloudRecordIsNewer(
  cloud: CloudFeedingRecord,
  local: SyncedFeedingRecord,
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
    return body.message || `飼料給与記録のクラウド同期に失敗しました（${response.status}）`;
  } catch {
    return `飼料給与記録のクラウド同期に失敗しました（${response.status}）`;
  }
}

async function syncFeedingRecordToCloud(
  record: SyncedFeedingRecord,
): Promise<CloudFeedingRecord | null> {
  if (isManagedLinkedFeeding(record) || !shouldUseCloudSync()) return null;

  const token = getAuthToken();
  if (!token) return null;

  const syncRecordId = record.syncRecordId || `feeding:${record.id}`;
  const response = await fetch(`/api/feedings/record-sync/${encodeURIComponent(syncRecordId)}`, {
    method: 'PUT',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({ ...record, id: syncRecordId, syncRecordId }),
  });

  if (!response.ok) throw new Error(await readSyncError(response));
  return response.json() as Promise<CloudFeedingRecord>;
}

async function syncFeedingDeletionToCloud(syncRecordId: string) {
  if (!shouldUseCloudSync()) return;

  const token = getAuthToken();
  if (!token) return;

  const response = await fetch(`/api/feedings/record-sync/${encodeURIComponent(syncRecordId)}`, {
    method: 'DELETE',
    headers: { Authorization: `Bearer ${token}` },
  });

  if (!response.ok) throw new Error(await readSyncError(response));
}

async function syncFeedingAfterLocalSave(record: SyncedFeedingRecord) {
  try {
    const synced = await syncFeedingRecordToCloud(record);
    if (!synced?.cloudUpdatedAt) return;

    await saveRecordPreservingTimestamps<SyncedFeedingRecord>('feedings', {
      ...record,
      syncRecordId: synced.id || record.syncRecordId || `feeding:${record.id}`,
      cloudUpdatedAt: synced.cloudUpdatedAt,
      cloudSyncPending: false,
    });
  } catch (error) {
    console.warn('飼料給与記録は端末内に保存しましたが、クラウド同期に失敗しました。', error);
  }
}

function localIdFromSyncId(syncId: string) {
  return syncId.startsWith('feeding:')
    ? syncId.slice('feeding:'.length)
    : syncId;
}

function normalizeCloudFeeding(
  record: CloudFeedingRecord,
  localId: string,
): SyncedFeedingRecord {
  return {
    id: localId,
    feedingDate: String(record.feedingDate || ''),
    target: String(record.target || ''),
    feedName: String(record.feedName || ''),
    amount: String(record.amount || ''),
    unit: String(record.unit || 'kg'),
    unitPrice: String(record.unitPrice || ''),
    totalPrice: String(record.totalPrice || ''),
    purpose: String(record.purpose || '維持'),
    memo: String(record.memo || ''),
    createdAt: String(record.createdAt || ''),
    updatedAt: String(record.updatedAt || ''),
    syncRecordId: String(record.id),
    cloudUpdatedAt: record.cloudUpdatedAt,
    cloudSyncPending: false,
  };
}

async function retryPendingPairs() {
  if (!shouldUseCloudSync() || !getAuthToken()) return;
  const records = await getAllRecords<SyncedFeedingRecord>('feedings');
  if (!records.some(row=>row.pairPending)) return;
  const owner = linkedFeedingOwner();
  const inventory = await getAllRecords<LinkedFeedInventoryRecord>('feedInventory');
  for (const feeding of records) {
    const pending = feeding.pairPending;
    if (!pending || !feeding.pairRetryOrigin || feeding.pairRetryOrigin!==linkedFeedingRetryOrigin(owner)) continue;
    const linked = inventory.filter(row => row.syncRecordId === pending.inventory.id);
    if (linked.length !== 1 || (pending.operation !== 'delete' && linked[0].pairOperation !== pending.operationId)) continue;
    try {
      const result = await sendLinkedFeedingCommit(owner, pending);
      await applyLinkedFeedingCommit(owner, pending, result, { feeding: feeding.id, inventory: linked[0].id },
        { feeding, inventory: linked[0] });
    } catch (error) { console.warn('給与・在庫の同期確認待ちです。', error); }
  }
}

async function pullFeedingChangesFromCloud() {
  if (!shouldUseCloudSync()) return 0;

  const token = getAuthToken();
  if (!token) return 0;

  const response = await fetch('/api/feedings/record-sync', {
    headers: { Authorization: `Bearer ${token}` },
    cache: 'no-store',
  });
  if (!response.ok) throw new Error(await readSyncError(response));

  const cloudRecords = await response.json() as CloudFeedingRecord[];
  const localRecords = await getAllRecords<SyncedFeedingRecord>('feedings');
  if (!linkedFeedingEnabled() && cloudRecords.some(isManagedLinkedFeeding)) await receiveLinkedFeedings(linkedFeedingOwner());
  const deletedIds=new Set((await getAllRecords('metadata')).filter(isLinkedFreeDelete).map(row=>row.feedingSyncId));
  const localBySyncId = new Map<string, SyncedFeedingRecord>();

  for (const item of localRecords) {
    localBySyncId.set(item.syncRecordId || `feeding:${item.id}`, item);
  }

  let applied = 0;

  for (const cloud of cloudRecords) {
    const syncId = String(cloud.id || '').trim();
    if (!syncId || deletedIds.has(syncId) || isManagedLinkedFeeding(cloud)) continue;

    const local = localBySyncId.get(syncId);
    if (isManagedLinkedFeeding(local)) continue;

    if (cloud.deletedAt) {
      if (!local) continue;
      if (local.cloudSyncPending) continue;
      if (!cloudRecordIsNewer(cloud, local)) continue;

      await deleteLocalFeedingWithInventory(local.id, false);
      localBySyncId.delete(syncId);
      applied += 1;
      continue;
    }

    if (local) {
      if (local.cloudSyncPending) continue;
      if (!cloudRecordIsNewer(cloud, local)) continue;

      const saved = await saveLocalFeedingWithInventory(
        normalizeCloudFeeding(cloud, local.id),
        true,
        false,
      );
      localBySyncId.set(syncId, saved);
      applied += 1;
      continue;
    }

    const localId = localIdFromSyncId(syncId);
    if (!localId) continue;

    const saved = await saveLocalFeedingWithInventory(
      normalizeCloudFeeding(cloud, localId),
      true,
      false,
    );
    localBySyncId.set(syncId, saved);
    applied += 1;
  }

  return applied;
}

export function recordToInput(record: FeedingRecord): FeedingInput {
  return {
    feedingDate: record.feedingDate || '',
    target: record.target || '',
    feedName: record.feedName || '',
    amount: record.amount || '',
    unit: record.unit || 'kg',
    unitPrice: record.unitPrice || '',
    totalPrice: record.totalPrice || '',
    purpose: record.purpose || '維持',
    memo: record.memo || '',
  };
}

export async function getLinkedFeedingFreeDeletes():Promise<LinkedFreeDelete[]>{
  return (await getAllRecords('metadata')).filter(isLinkedFreeDelete);
}
export async function hasLinkedFeedingFreeDeletes():Promise<boolean>{
  return (await getLinkedFeedingFreeDeletes()).length>0;
}
export function canResolveLinkedFeedingFreeDeletes(){return shouldUseCloudSync()&&Boolean(getAuthToken());}
export async function resolveLinkedFeedingFreeDelete(marker:LinkedFreeDelete,action:'delete'|'restore'){
  if(!canResolveLinkedFeedingFreeDeletes())throw new Error('クラウド同期の利用状態を確認してください。');
  const owner=linkedFeedingOwner();
  const current=(await getLinkedFeedingFreeDeletes()).find(row=>row.id===marker.id);
  if(!current||JSON.stringify(current)!==JSON.stringify(marker))throw new Error('削除確認の状態が変わりました。再確認してください。');
  assertLinkedFeedingOwner(owner);
  if(action==='restore'){await receiveLinkedFeedings(owner,current);return;}
  const request=current.request;
  if(!request||current.retryOrigin!==linkedFeedingRetryOrigin(owner)||request.operation!=='delete'||request.feeding.id!==current.feedingSyncId||request.inventory.id!==current.inventorySyncId||!request.feedingRevision||!request.inventoryRevision)throw new Error('元のクラウド記録を確認できません。クラウド記録を戻してから確認してください。');
  await sendLinkedFeedingCommit(owner,request);
  await receiveLinkedFeedings(owner);
  if((await getLinkedFeedingFreeDeletes()).some(row=>row.id===marker.id))throw new Error('クラウドでの削除結果を確認できません。');
}

export async function getFeedingsList(): Promise<FeedingRecord[]> {
  try {
    await retryPendingPairs();
    if (linkedFeedingEnabled() && shouldUseCloudSync() && getAuthToken()) await receiveLinkedFeedings(linkedFeedingOwner());
    await pullFeedingChangesFromCloud();
  } catch (error) {
    console.warn('飼料給与記録のクラウド取り込みをスキップしました。', error);
  }

  return getAllRecords<FeedingRecord>('feedings');
}

export async function getFeeding(id: string): Promise<FeedingRecord> {
  const record = await getRecordById<FeedingRecord>('feedings', id);

  if (!record) {
    throw new Error('飼料給与記録を取得できませんでした。');
  }

  return record;
}

export async function createFeeding(
  input: FeedingInput,
): Promise<FeedingRecord> {
  return observeUsageSave(async () => {
  const now = new Date().toISOString();
  const id = crypto.randomUUID();

  const saved = await saveLocalFeedingWithInventory({
    id,
    ...input,
    syncRecordId: `feeding:${id}`,
    cloudSyncPending: shouldUseCloudSync(),
    createdAt: now,
    updatedAt: now,
  });

  if (!isManagedLinkedFeeding(saved) && !(linkedFeedingEnabled() && shouldUseCloudSync() && getAuthToken())) await syncFeedingAfterLocalSave(saved);
  return saved;
  });
}

export async function updateFeeding(
  id: string,
  input: FeedingInput,
  allocationConfirmation?:string,
): Promise<FeedingRecord> {
  return observeUsageSave(async () => {
  const existing = await getRecordById<SyncedFeedingRecord>('feedings', id);

  if (!existing) {
    throw new Error('飼料給与記録を更新できませんでした。');
  }

  const saved = await saveLocalFeedingWithInventory({
    ...existing,
    ...input,
    id,
    syncRecordId: existing.syncRecordId || `feeding:${id}`,
    // Keep Free edits protected from receive after returning to a paid plan.
    cloudSyncPending: shouldUseCloudSync() || Boolean(existing.cloudUpdatedAt) || existing.cloudSyncPending === true,
    updatedAt: new Date().toISOString(),
  },false,true,allocationConfirmation);

  if (!isManagedLinkedFeeding(saved) && !(linkedFeedingEnabled() && shouldUseCloudSync() && getAuthToken())) await syncFeedingAfterLocalSave(saved);
  return saved;
  });
}

export async function deleteFeeding(id: string): Promise<void> {
  const existing = await getRecordById<SyncedFeedingRecord>('feedings', id);
  const syncRecordId = existing?.syncRecordId || `feeding:${id}`;

  if ((linkedFeedingEnabled() || isManagedLinkedFeeding(existing)) && shouldUseCloudSync() && getAuthToken()) {
    if (!existing) return;
    const owner = linkedFeedingOwner();
    const db = await openFarmProDatabase();
    if (db.name !== owner.dbName) throw new Error('農場の保存先が変更されています。');
    const tx = db.transaction(['feedings','feedInventory'],'readwrite');
    const f = tx.objectStore('feedings'), i = tx.objectStore('feedInventory');
    const current = await waitForLinkedRequest(f.get(id)) as SyncedFeedingRecord | undefined;
    const linked = await findLinkedInventoryRecords(i,id);
    if (!current || linked.length !== 1 || (current.pairPending && current.pairPending.operation !== 'delete')) {
      tx.abort(); throw new Error('給与・在庫の同期状況を確認してから削除してください。');
    }
    const row = linked[0];
    if (!current.cloudUpdatedAt && !row.cloudUpdatedAt && !current.pairPending) {
      f.delete(id); i.delete(row.id); await waitForLinkedTransaction(tx); return;
    }
    const request: LinkedFeedingRequest = current.pairPending || {
      operationId:crypto.randomUUID(), operation:'delete', feeding:{id:syncRecordId},
      inventory:{id:row.syncRecordId || `feed-inventory:${row.id}`},
      feedingRevision:current.cloudUpdatedAt ?? null, inventoryRevision:row.cloudUpdatedAt ?? null,
    };
    const origin=linkedFeedingRetryOrigin(owner,true);
    if(!origin || (current.pairPending && current.pairRetryOrigin!==origin)){tx.abort();throw new Error('別の端末の未確認記録です。');}
    const saved = {...current, pairPending:request, pairRetryOrigin:origin, cloudSyncPending:true};
    const savedInventory = {...row, cloudSyncPending:true};
    f.put(saved); i.put(savedInventory);
    await waitForLinkedTransaction(tx);
    const result = await sendLinkedFeedingCommit(owner,request);
    await applyLinkedFeedingCommit(owner,request,result,{feeding:id,inventory:row.id},{feeding:saved,inventory:savedInventory});
    return;
  }

  if (isManagedLinkedFeeding(existing) && shouldUseCloudSync()) throw new Error('ログイン情報を確認してから削除してください。');
  await deleteLocalFeedingWithInventory(id);

  try {
    await syncFeedingDeletionToCloud(syncRecordId);
  } catch (error) {
    console.warn('飼料給与記録は端末内から削除しましたが、クラウド削除同期に失敗しました。', error);
  }
}
