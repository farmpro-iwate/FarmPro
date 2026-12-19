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
};

const fileName = 'feed-inventory-sync.json';
const validRevision = (...values: (string | undefined)[]) =>
  values.find(value => Boolean(value) && Number.isFinite(Date.parse(value!))) ?? '1970-01-01T00:00:00.000Z';

function normalizeRecord(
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
    const records = await readJson<SyncedFeedInventoryRecord[]>(fileName, []);
    return records
      .map((record) => normalizeRecord(record, record))
      .sort((a, b) =>
        String(b.cloudUpdatedAt ?? '').localeCompare(String(a.cloudUpdatedAt ?? '')),
      );
  });
}

export async function syncFeedInventory(
  id: string,
  input: SyncedFeedInventoryRecord,
) {
  if (!id.trim()) throw new Error('INVALID_FEED_INVENTORY_ID');

  // A PUT and a DELETE must not both read the same old array and lose one
  // another's changes. Serialize the read-modify-write within the farm.
  return withFarmRequest(currentFarmId() || 'farm-demo', async () => {
    const records = await readJson<SyncedFeedInventoryRecord[]>(fileName, []);
    const index = records.findIndex((record) => String(record.id) === id);
    const existing = index >= 0 ? records[index] : undefined;
    const previousRevision = existing ? Date.parse(validRevision(existing.cloudUpdatedAt,
      existing.deletedAt, existing.updatedAt, existing.createdAt)) : 0;
    const now = new Date(Math.max(Date.now(), previousRevision + 1)).toISOString();
    const synced = normalizeRecord({ ...input, id,
      createdAt: input.createdAt ?? existing?.createdAt ?? now,
      updatedAt: input.updatedAt ?? existing?.updatedAt ?? now,
      cloudUpdatedAt: now,
    }, existing);

    if (index >= 0) records[index] = synced;
    else records.push(synced);

    await writeJson(fileName, records);
    return synced;
  });
}
