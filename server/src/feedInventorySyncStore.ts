import { guardRecordMutation, storedRecordRevision, nextRecordRevision, type RecordRevisionConditions } from './recordRevisionGuard';
import { readJson, writeJson } from './jsonStore';
import { currentFarmId } from './farmContext';
import { withFarmRequest } from './farmRequestGate';

export type SyncedFeedInventoryRecord = {
  id: string;
  transactionDate?: string;
  feedName?: string;
  transactionType?: string;
  quantity?: string;
  unit?: string;
  unitPrice?: string;
  totalPrice?: string;
  supplier?: string;
  memo?: string;
  createdAt?: string;
  updatedAt?: string;
  cloudUpdatedAt?: string;
  deletedAt?: string;
  bagWeightKg?: string;
  totalWeightKg?: string;
  taxExcludedPrice?: string;
  costing?: FeedCostingSnapshot;
  pairFeedingId?: string;
  pairOperation?: string;
  pairDigest?: string;
};

import { inventoryFile as fileName, recoverFeedingPair } from './feedingPairJournal';
import type { FeedCostingSnapshot } from './feedingPairCost';
const validRevision = (...values: (string | undefined)[]) =>
  values.find(value => Boolean(value) && Number.isFinite(Date.parse(value!))) ?? '1970-01-01T00:00:00.000Z';

export function normalizeInventoryRecord(
  input: SyncedFeedInventoryRecord,
  existing?: SyncedFeedInventoryRecord,
): SyncedFeedInventoryRecord {
  return {
    ...existing,
    ...input,
    id: String(input.id || existing?.id || ''),
    transactionDate: input.transactionDate ?? existing?.transactionDate ?? '',
    feedName: input.feedName ?? existing?.feedName ?? '',
    transactionType: input.transactionType ?? existing?.transactionType ?? '入庫',
    quantity: input.quantity ?? existing?.quantity ?? '',
    unit: input.unit ?? existing?.unit ?? 'kg',
    unitPrice: input.unitPrice ?? existing?.unitPrice ?? '',
    totalPrice: input.totalPrice ?? existing?.totalPrice ?? '',
    supplier: input.supplier ?? existing?.supplier ?? '',
    memo: input.memo ?? existing?.memo ?? '',
    createdAt: input.createdAt ?? existing?.createdAt ?? '',
    updatedAt: input.updatedAt ?? existing?.updatedAt ?? '',
    deletedAt: input.deletedAt ?? existing?.deletedAt,
    cloudUpdatedAt: validRevision(input.cloudUpdatedAt, existing?.cloudUpdatedAt, input.deletedAt, existing?.deletedAt,
      input.updatedAt, existing?.updatedAt, input.createdAt, existing?.createdAt),
  };
}

export async function listSyncedFeedInventory() {
  return withFarmRequest(currentFarmId() || 'farm-demo', async () => {
    await recoverFeedingPair();
    const records = await readJson<SyncedFeedInventoryRecord[]>(fileName, []);
    return records
      .map((record) => normalizeInventoryRecord(record, record))
      .sort((a, b) =>
        String(b.cloudUpdatedAt ?? '').localeCompare(String(a.cloudUpdatedAt ?? '')),
      );
  });
}

export async function syncFeedInventory(
  id: string,
  input: SyncedFeedInventoryRecord,
  conditions: RecordRevisionConditions = {},
) {
  if (!id.trim()) throw new Error('INVALID_FEED_INVENTORY_ID');

  // A PUT and a DELETE must not both read the same old array and lose one
  // another's changes. Serialize the read-modify-write within the farm.
  return withFarmRequest(currentFarmId() || 'farm-demo', async () => {
    await recoverFeedingPair();
    const records = await readJson<SyncedFeedInventoryRecord[]>(fileName, []);
    const index = records.findIndex((record) => String(record.id) === id);
    const existing = index >= 0 ? records[index] : undefined;
    if (existing?.pairOperation || input.pairOperation || input.pairDigest || input.pairFeedingId) throw new Error('RECORD_REVISION_CONFLICT');
    const now = nextRecordRevision(existing);
    const synced = normalizeInventoryRecord({ ...input, id,
      createdAt: input.createdAt ?? existing?.createdAt ?? now,
      updatedAt: input.updatedAt ?? existing?.updatedAt ?? now,
      cloudUpdatedAt: now,
    }, existing);

    const unchanged = guardRecordMutation(existing, { ...synced, deletedAt: input.deletedAt }, conditions);
    if (unchanged) return { ...unchanged, cloudUpdatedAt: storedRecordRevision(unchanged) };
    if (index >= 0) records[index] = synced;
    else records.push(synced);

    await writeJson(fileName, records);
    return synced;
  });
}
